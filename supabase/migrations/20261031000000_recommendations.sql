-- Explicit choices apply to Top stories even when learning from history is off.
create table if not exists public.reduced_topics (
  user_id uuid not null references public.profiles (id) on delete cascade,
  category text not null check (
    category in ('world', 'politics', 'business', 'tech', 'science', 'health', 'sports', 'entertainment', 'climate')
  ),
  created_at timestamptz not null default now(),
  primary key (user_id, category)
);

alter table public.reduced_topics enable row level security;
drop policy if exists "Readers manage their reduced topics" on public.reduced_topics;
create policy "Readers manage their reduced topics" on public.reduced_topics
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Separate browser-deduplicated view counts from opt-in account history.
drop function if exists public.record_article_view(uuid);

create or replace function public.record_article_view(article_id uuid, count_view boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reader uuid := auth.uid();
begin
  if count_view then
    update public.articles a set views_count = a.views_count + 1 where a.id = record_article_view.article_id;
    if not found then return; end if;
  elsif not exists (select 1 from public.articles a where a.id = record_article_view.article_id) then
    return;
  end if;

  if reader is null or exists (
    select 1 from public.user_settings s where s.user_id = reader and not s.personalize_feed
  ) then
    return;
  end if;

  insert into public.reading_history (user_id, article_id)
  values (reader, record_article_view.article_id)
  on conflict on constraint reading_history_pkey do update set read_at = now();

  delete from public.reading_history h
  where h.user_id = reader and h.article_id in (
    select r.article_id from public.reading_history r
    where r.user_id = reader order by r.read_at desc, r.article_id desc offset 200
  );
end;
$$;

revoke execute on function public.record_article_view(uuid, boolean) from public;
grant execute on function public.record_article_view(uuid, boolean) to anon, authenticated;

-- Keep the weights and order of operations in sync with src/lib/ranking.ts.
create or replace function public.for_you_feed(
  as_of timestamptz,
  page_offset integer,
  page_size integer,
  topics text[] default '{}',
  category text default null,
  personalize boolean default false
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with reader as (
    select auth.uid() as id
    where personalize and auth.uid() is not null
      and coalesce((select s.personalize_feed from public.user_settings s where s.user_id = auth.uid()), true)
  ),
  recent as (
    select h.user_id, h.article_id, h.read_at
    from reader r join public.reading_history h on h.user_id = r.id
    where h.read_at <= as_of
    order by h.read_at desc, h.article_id desc limit 50
  ),
  events as (
    select distinct on (coalesce(a.cluster_id, a.id))
      coalesce(a.cluster_id, a.id) as event_id, a.category, a.source_id, a.tags, a.embedding, h.*
    from recent h join public.articles a on a.id = h.article_id
    order by coalesce(a.cluster_id, a.id), h.read_at desc, h.article_id desc
  ),
  history as (
    select e.*,
      power(2::float8, (1 - row_number() over (order by e.read_at desc, e.article_id desc)) / 8.0)
      * case when
        exists (select 1 from public.likes l where l.user_id = e.user_id and l.article_id = e.article_id and l.created_at <= as_of)
        or exists (select 1 from public.bookmarks b where b.user_id = e.user_id and b.article_id = e.article_id and b.created_at <= as_of)
        or exists (select 1 from public.reposts p where p.user_id = e.user_id and p.article_id = e.article_id and p.created_at <= as_of)
        then 2 else 1 end as weight
    from events e
  ),
  interest as (
    -- Multiplying each embedding by its weight gives a weighted direction for cosine similarity.
    select 1 + coalesce(sum(weight), 0) as total,
      extensions.avg(embedding operator(extensions.*) array_fill(weight::real, array[512])::extensions.vector) as embedding
    from history
  ),
  topic_weights as (
    select h.category, sum(weight) as weight from history h group by h.category
  ),
  source_weights as (
    select source_id, sum(weight) as weight from history group by source_id
  ),
  tag_weights as (
    select t.tag, sum(weight) as weight from history h
    cross join lateral (select distinct lower(value) as tag from unnest(h.tags) value where value <> '') t
    group by t.tag
  ),
  candidates as (
    select a.id, coalesce(a.cluster_id, a.id) as event_id, a.category, a.source_id, a.published_at,
      a.tags, a.embedding, a.category = any(topics) as followed, rt.category is not null as reduced,
      (case when rt.category is not null then 0.3 when a.category = any(topics) then 2 else 1 end)
        * (1 + ln(1.0 + a.likes_count + 2.0 * a.reposts_count + 3.0 * a.comments_count + a.views_count / 20.0))
        * (1 + 0.5 * ln(greatest(coalesce(c.sources_count, 1), 1)))
        / power(greatest(extract(epoch from as_of - a.published_at) / 3600, 0) + 2, 1.5) as base
    from public.articles a left join public.story_clusters c on c.id = a.cluster_id
    left join public.reduced_topics rt on for_you_feed.category is null and personalize
      and rt.user_id = (select auth.uid()) and rt.category = a.category and rt.created_at <= as_of
    where a.published_at <= as_of and (for_you_feed.category is null or a.category = for_you_feed.category)
    order by a.published_at desc, a.id desc limit 1000
  ),
  signals as materialized (
    select a.id, a.event_id, a.category, a.published_at, a.followed, a.reduced, a.base,
      h.event_id is not null as seen,
      coalesce(t.weight, 0) / i.total as topic,
      coalesce(s.weight, 0) / i.total as publisher,
      coalesce((select max(w.weight) from unnest(a.tags) as tags(value)
        join tag_weights w on w.tag = lower(tags.value)), 0) / i.total as tag_match,
      case when i.embedding is not null and a.embedding is not null then
        least(1, greatest(0, (1 - (a.embedding operator(extensions.<=>) i.embedding) - 0.2) / 0.4))
        * (i.total - 1) / i.total
      else 0 end as similarity
    from candidates a cross join interest i
    left join history h on h.event_id = a.event_id
    left join topic_weights t on t.category = a.category
    left join source_weights s on s.source_id = a.source_id
  ),
  scored as (
    select signals.*,
      case when seen then -0.75 when reduced then 0
        else least(1.5, greatest(topic, similarity) + 0.35 * publisher + 1.25 * tag_match)
      end as lift,
      case when reduced then 'reduced'
        when seen then 'read'
        when tag_match > 0 then 'tag'
        when similarity > topic then 'similar'
        when topic > 0 then 'topic'
        when publisher > 0 then 'source'
        when followed then 'followed'
        else 'recent' end as recommendation
    from signals
  ),
  winners as (
    select distinct on (event_id) * from scored
    order by event_id, base * (1 + lift) desc, published_at desc, id desc
  ),
  positions as (
    select *, row_number() over (
      partition by winners.category order by base * (1 + lift) desc, published_at desc, id desc
    ) as position_in_topic
    from winners
  ),
  page as (
    select id, published_at, recommendation,
      base * (1 + case when for_you_feed.category is null and lift > 0 and position_in_topic > 2
        then lift / (1 + 0.2 * (position_in_topic - 2)) else lift end) as rank
    from positions
    order by rank desc, published_at desc, id desc
    offset greatest(page_offset, 0) limit least(greatest(page_size, 0), 100)
  )
  select coalesce(jsonb_agg(
    public.article_json(a) || jsonb_build_object('recommendation', page.recommendation)
    order by page.rank desc, page.published_at desc, page.id desc
  ), '[]')
  from page join public.articles a on a.id = page.id
$$;
