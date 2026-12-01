-- ===== 코드 리뷰 알림(알림 종) =====
-- 깃허브 웹훅으로 들어온 리뷰 요청·리뷰·답글·멘션을, 깃허브 계정을 연결한 팀원에게 알림 종으로 알린다.
-- 받는 사람: 그 저장소를 연결한 프로젝트의 팀원 중 깃허브 아이디가 맞는 사람(자기가 한 일은 알리지 않는다).
-- 쓰기는 서버(웹훅, 로그인 없음) 전용 함수로만, 읽기는 본인 것만(팀에서 빠지면 그 프로젝트 알림은 안 보인다).

create table if not exists public.github_notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  repo_id bigint not null references public.project_github_repos(id) on delete cascade,
  pr_number integer not null check (pr_number > 0),
  event text not null check (event in ('review_requested', 'review_submitted', 'comment', 'mention')),
  actor_login text not null check (char_length(actor_login) between 1 and 39),
  title text not null check (char_length(title) <= 300),
  detail text check (char_length(detail) <= 300),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists github_notifications_user_idx on public.github_notifications (user_id, created_at desc);

alter table public.github_notifications enable row level security;
revoke all on table public.github_notifications from public, anon, authenticated;
grant select on table public.github_notifications to authenticated;
drop policy if exists github_notifications_select on public.github_notifications;
create policy github_notifications_select on public.github_notifications for select to authenticated
  using (user_id = auth.uid() and public.is_project_member(project_id));

-- 웹훅이 부른다(서버 권한 전용). 알림을 받은 사용자 id를 돌려준다(서버가 그 사람 화면에만 "바뀌었다"를 보낸다).
-- p_logins: 알릴 깃허브 아이디들. p_actor(한 사람)는 빼고, 같은 프로젝트 팀원인 연결 계정에게만 넣는다. 60일 지난 알림은 함께 지운다.
create or replace function public.add_github_notifications(
  p_owner text, p_repo text, p_pr integer, p_event text, p_actor text, p_title text, p_detail text, p_logins text[]
) returns uuid[] language plpgsql security definer set search_path = public as $$
declare recipients uuid[];
begin
  if p_event not in ('review_requested', 'review_submitted', 'comment', 'mention') then raise exception '알림 종류가 올바르지 않습니다.'; end if;
  delete from public.github_notifications where created_at < now() - interval '60 days';
  with targets as (
    select distinct r.id as repo_id, r.project_id, a.user_id
    from public.project_github_repos r
    join public.members m on m.project_id = r.project_id
    join public.github_accounts a on a.user_id = m.user_id
    where lower(r.owner) = lower(p_owner) and lower(r.repo) = lower(p_repo)
      and lower(a.login) = any (select lower(x) from unnest(coalesce(p_logins, '{}'::text[])) x)
      and lower(a.login) <> lower(coalesce(p_actor, ''))
  ), inserted as (
    insert into public.github_notifications(user_id, project_id, repo_id, pr_number, event, actor_login, title, detail)
    select t.user_id, t.project_id, t.repo_id, p_pr, p_event, left(p_actor, 39), left(coalesce(p_title, ''), 300), left(p_detail, 300)
    from targets t
    returning user_id
  )
  select coalesce(array_agg(distinct user_id), '{}'::uuid[]) into recipients from inserted;
  return recipients;
end $$;
revoke all on function public.add_github_notifications(text, text, integer, text, text, text, text, text[]) from public, anon, authenticated;

-- 읽음 표시: 코드 리뷰 알림('github')을 더한다. 나머지는 2611271200_notification_reads_unify.sql과 같다.
create or replace function public.mark_notifications_read(p_kinds text[], p_refs bigint[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if coalesce(cardinality(p_kinds), 0) <> coalesce(cardinality(p_refs), 0) then raise exception '알림 목록이 올바르지 않습니다.'; end if;
  if coalesce(cardinality(p_kinds), 0) > 200 then raise exception '한 번에 200개까지 표시할 수 있습니다.'; end if;
  if exists (select 1 from unnest(p_kinds) k where k not in ('announcement', 'board_notice', 'github')) then raise exception '알림 종류가 올바르지 않습니다.'; end if;
  insert into public.announcement_reads(announcement_id, user_id)
  select distinct t.r, auth.uid() from unnest(p_kinds, p_refs) as t(k, r)
  join public.announcements a on a.id = t.r
  where t.k = 'announcement'
    and (a.target_all or exists (select 1 from public.members m where m.user_id = auth.uid() and m.project_id = any (a.project_ids)))
  on conflict do nothing;
  insert into public.notification_reads(user_id, kind, ref_id)
  select auth.uid(), t.k, t.r from unnest(p_kinds, p_refs) as t(k, r)
  where t.k = 'board_notice'
  on conflict do nothing;
  update public.github_notifications n set read_at = now()
  from unnest(p_kinds, p_refs) as t(k, r)
  where t.k = 'github' and n.id = t.r and n.user_id = auth.uid() and n.read_at is null;
end $$;
revoke all on function public.mark_notifications_read(text[], bigint[]) from public, anon;
grant execute on function public.mark_notifications_read(text[], bigint[]) to authenticated;
