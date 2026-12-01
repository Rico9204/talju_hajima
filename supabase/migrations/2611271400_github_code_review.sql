-- ===== 깃허브 연동(워크스페이스 코드 리뷰) =====
-- 프로젝트에 깃허브 저장소를 연결하면 팀원이 워크스페이스에서 PR을 보고 리뷰를 남긴다.
-- PR·리뷰 내용은 저장하지 않는다(깃허브가 원본). 여기에는 "어느 프로젝트에 어느 저장소가 연결됐나"와
-- "누가 어느 깃허브 계정을 연결했나(토큰은 서버가 암호화한 값)"만 둔다.

-- 사용자별 깃허브 계정. 토큰은 서버가 AES-GCM으로 암호화해서 넣는다. 앱 계정은 표를 직접 읽거나 쓸 수 없고,
-- 아래 함수로 "내 것"만 다룬다(서버가 로그인한 사용자로 부른다).
create table if not exists public.github_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_user_id bigint not null,
  login text not null check (char_length(login) between 1 and 39),
  access_token_enc text not null,
  access_expires_at timestamptz,
  refresh_token_enc text,
  refresh_expires_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.github_accounts enable row level security;
revoke all on table public.github_accounts from public, anon, authenticated;

create or replace function public.save_my_github_account(
  p_github_user_id bigint, p_login text, p_access_token_enc text, p_access_expires_at timestamptz,
  p_refresh_token_enc text, p_refresh_expires_at timestamptz
) returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if p_github_user_id is null or coalesce(p_login, '') = '' or coalesce(p_access_token_enc, '') = '' then
    raise exception '깃허브 계정 정보가 올바르지 않습니다.';
  end if;
  insert into public.github_accounts(user_id, github_user_id, login, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, updated_at)
  values (auth.uid(), p_github_user_id, p_login, p_access_token_enc, p_access_expires_at, p_refresh_token_enc, p_refresh_expires_at, now())
  on conflict (user_id) do update set
    github_user_id = excluded.github_user_id, login = excluded.login,
    access_token_enc = excluded.access_token_enc, access_expires_at = excluded.access_expires_at,
    refresh_token_enc = excluded.refresh_token_enc, refresh_expires_at = excluded.refresh_expires_at, updated_at = now();
end $$;
revoke all on function public.save_my_github_account(bigint, text, text, timestamptz, text, timestamptz) from public, anon;
grant execute on function public.save_my_github_account(bigint, text, text, timestamptz, text, timestamptz) to authenticated;

create or replace function public.my_github_account()
returns table (github_user_id bigint, login text, access_token_enc text, access_expires_at timestamptz, refresh_token_enc text, refresh_expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.github_user_id, a.login, a.access_token_enc, a.access_expires_at, a.refresh_token_enc, a.refresh_expires_at
  from public.github_accounts a where a.user_id = auth.uid();
$$;
revoke all on function public.my_github_account() from public, anon;
grant execute on function public.my_github_account() to authenticated;

create or replace function public.delete_my_github_account()
returns void language sql security definer set search_path = public as $$
  delete from public.github_accounts where user_id = auth.uid();
$$;
revoke all on function public.delete_my_github_account() from public, anon;
grant execute on function public.delete_my_github_account() to authenticated;

-- 프로젝트에 연결된 저장소. 팀원은 읽고, 연결·해제는 팀장·부팀장만(아래 함수).
-- installation_id: 그 저장소에 설치된 깃허브 앱 번호. 서버가 깃허브에 확인한 값만 넣는다.
create table if not exists public.project_github_repos (
  id bigint generated always as identity primary key,
  project_id text not null references public.projects(id) on delete cascade,
  owner text not null check (owner ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$'),
  repo text not null check (repo ~ '^[A-Za-z0-9._-]{1,100}$'),
  installation_id bigint not null,
  linked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists project_github_repos_unique on public.project_github_repos (project_id, lower(owner), lower(repo));
create index if not exists project_github_repos_repo_idx on public.project_github_repos (lower(owner), lower(repo));

alter table public.project_github_repos enable row level security;
revoke all on table public.project_github_repos from public, anon, authenticated;
grant select on table public.project_github_repos to authenticated;
drop policy if exists project_github_repos_select on public.project_github_repos;
create policy project_github_repos_select on public.project_github_repos for select to authenticated
  using (public.is_project_member(project_id));

create or replace function public.link_project_github_repo(p_project_id text, p_owner text, p_repo text, p_installation_id bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if not public.is_project_manager(p_project_id) then raise exception '팀장 또는 부팀장만 저장소를 연결할 수 있습니다.'; end if;
  if not exists (select 1 from public.projects where id = p_project_id and status = 'active' and approval_status = 'approved') then
    raise exception '진행 중인 프로젝트에만 저장소를 연결할 수 있습니다.';
  end if;
  if p_installation_id is null then raise exception '깃허브 앱이 설치된 저장소만 연결할 수 있습니다.'; end if;
  if exists (select 1 from public.project_github_repos where project_id = p_project_id and lower(owner) = lower(p_owner) and lower(repo) = lower(p_repo)) then
    raise exception '이미 연결된 저장소입니다.';
  end if;
  if (select count(*) from public.project_github_repos where project_id = p_project_id) >= 5 then
    raise exception '저장소는 프로젝트마다 5개까지 연결할 수 있습니다.';
  end if;
  insert into public.project_github_repos(project_id, owner, repo, installation_id, linked_by)
  values (p_project_id, p_owner, p_repo, p_installation_id, auth.uid())
  returning id into new_id;
  return new_id;
end $$;
revoke all on function public.link_project_github_repo(text, text, text, bigint) from public, anon;
grant execute on function public.link_project_github_repo(text, text, text, bigint) to authenticated;

create or replace function public.unlink_project_github_repo(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare pid text;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select project_id into pid from public.project_github_repos where id = p_id;
  if pid is null then raise exception '연결된 저장소를 찾을 수 없습니다.'; end if;
  if not public.is_project_manager(pid) then raise exception '팀장 또는 부팀장만 저장소 연결을 해제할 수 있습니다.'; end if;
  delete from public.project_github_repos where id = p_id;
end $$;
revoke all on function public.unlink_project_github_repo(bigint) from public, anon;
grant execute on function public.unlink_project_github_repo(bigint) to authenticated;

-- 깃허브 웹훅(로그인 없음)이 "이 저장소가 연결된 프로젝트"를 찾을 때. 서버 권한 전용.
create or replace function public.github_repo_project_ids(p_owner text, p_repo text)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct project_id), '{}'::text[])
  from public.project_github_repos where lower(owner) = lower(p_owner) and lower(repo) = lower(p_repo);
$$;
revoke all on function public.github_repo_project_ids(text, text) from public, anon, authenticated;

-- 실시간 채널: github:<프로젝트> (웹훅이 오면 PR 목록·리뷰 화면을 다시 읽으라고 알린다). 팀원만 구독할 수 있다.
create or replace function public.can_access_project_realtime_topic(p_topic text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select
    exists (
      select 1
      from public.members m
      where (
          p_topic ~ '^(presence|collab_presence|chat_messages|chat_tool_events|chat_group_members|message_reads|task_comment_reactions|tasks|schedule_events|files|github):[^:]+$'
          or p_topic ~ '^collab_doc:[^:]+:[0-9]+:[0-9]+:(main|pin)$'
        )
        and m.project_id = split_part(p_topic, ':', 2)
        and m.user_id = auth.uid()
    );
$$;
revoke all on function public.can_access_project_realtime_topic(text) from public;
grant execute on function public.can_access_project_realtime_topic(text) to authenticated;
