-- One bounded rolling window per reader. No questions or answers are persisted.
create table if not exists public.ask_pulse_usage (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  requests timestamptz[] not null default '{}'
);

alter table public.ask_pulse_usage enable row level security;
revoke all on public.ask_pulse_usage from public, anon, authenticated;

-- Reserve before doing any paid work. Zero means success, otherwise return the
-- number of seconds to wait. The row lock serializes tabs and server instances.
create or replace function public.reserve_ask_pulse()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  reader uuid := auth.uid();
  history timestamptz[];
  current_time_utc timestamptz;
  retry_at timestamptz;
begin
  if reader is null then
    raise exception using errcode = 'PT401', message = 'Sign in to ask Pulse.';
  end if;

  insert into public.ask_pulse_usage(user_id) values (reader)
    on conflict (user_id) do nothing;
  select requests into strict history from public.ask_pulse_usage
    where user_id = reader for update;
  current_time_utc := clock_timestamp();
  history := array(
    select t from unnest(history) as t
    where t > current_time_utc - interval '24 hours' order by t desc
  );
  -- Newest first. Both limits must allow the next request.
  retry_at := greatest(history[5] + interval '1 minute', history[30] + interval '24 hours');
  if retry_at > current_time_utc then
    return ceil(extract(epoch from retry_at - current_time_utc))::integer;
  end if;

  update public.ask_pulse_usage set requests = array_prepend(current_time_utc, history)
    where user_id = reader;
  return 0;
end;
$$;

revoke all on function public.reserve_ask_pulse() from public, anon;
grant execute on function public.reserve_ask_pulse() to authenticated;
