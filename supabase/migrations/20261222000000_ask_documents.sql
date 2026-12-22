-- Feed text stays out of article_json and the public article page. The same
-- search also covers articles with their own public body, including older rows.
create or replace function public.ask_body_vector(paragraphs text[])
returns tsvector language sql immutable parallel safe set search_path = ''
as $$
  select to_tsvector('english', left(array_to_string(paragraphs, ' '), 60000))
$$;

create index if not exists articles_ask_body_idx on public.articles
  using gin (public.ask_body_vector(body));

create table if not exists public.ask_documents (
  article_id uuid primary key references public.articles(id) on delete cascade,
  passages text[] not null,
  search_vector tsvector generated always as (public.ask_body_vector(passages)) stored
);
alter table public.ask_documents enable row level security;
revoke all on public.ask_documents from public, anon, authenticated;
create index if not exists ask_documents_search_idx on public.ask_documents using gin (search_vector);

create or replace function public.save_ask_documents(items jsonb)
returns void language sql security definer set search_path = ''
as $$
  insert into public.ask_documents as d (article_id, passages)
  select a.id, i.passages
  from jsonb_to_recordset(items) as i(url text, source_id uuid, passages text[])
  join public.articles a on a.url = i.url and a.source_id = i.source_id
  where cardinality(i.passages) > 0
  on conflict (article_id) do update set passages = excluded.passages
  where d.passages is distinct from excluded.passages
$$;
revoke all on function public.save_ask_documents(jsonb) from public, anon, authenticated;
grant execute on function public.save_ask_documents(jsonb) to service_role;

-- Add body-only hits to hybrid search and fetch relevant passages for known
-- candidates. A selected story must never pull in other events.
create or replace function public.ask_body_matches(
  keywords text[], candidate_ids uuid[], discover boolean
)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with q as (
    select websearch_to_tsquery('english', left(array_to_string(keywords[1:12], ' OR '), 300)) as query
  ), matches as (
    select d.article_id as id, ts_rank(d.search_vector, q.query) as score
    from public.ask_documents d, q
    where discover and d.search_vector @@ q.query
    union all
    select a.id, ts_rank(public.ask_body_vector(a.body), q.query)
    from public.articles a, q
    where discover and public.ask_body_vector(a.body) @@ q.query
  ), extra as (
    select m.id, max(m.score) as score
    from matches m join public.articles a on a.id = m.id
    where a.published_at <= now()
    group by m.id order by max(m.score) desc, max(a.published_at) desc, m.id
    limit 16
  ), candidates as (
    select id, score from extra
    union all
    select d.article_id, 0 from public.ask_documents d
    where d.article_id = any(candidate_ids[1:64])
  )
  select coalesce(jsonb_agg(
    public.article_json(a) || jsonb_build_object('passages', array(
      select left(p.text, 640) from unnest(d.passages) with ordinality as p(text, position)
      order by ts_rank(to_tsvector('english', p.text), q.query) desc nulls last, p.position
      limit 6
    )) order by c.score desc, a.published_at desc, a.id
  ), '[]'::jsonb)
  from (select id, max(score) as score from candidates group by id) c
  join public.articles a on a.id = c.id
  left join public.ask_documents d on d.article_id = a.id
  cross join q
  where a.published_at <= now() and auth.uid() is not null
$$;
revoke all on function public.ask_body_matches(text[], uuid[], boolean) from public, anon;
grant execute on function public.ask_body_matches(text[], uuid[], boolean) to authenticated;
