-- ===== 과제 도우미와 연결 파일 =====
-- 도우미: 주 담당은 아니지만 그 과제를 돕는 팀원. 담당자 권한(상태·세부 업무 수정)은 받지 않고, 누가 도왔는지만 남긴다.
--   추가: 팀장·부팀장·과제 담당자가 아무 팀원이나, 또는 팀원 본인이 "내가 도울게요"로. 담당자는 도우미가 될 수 없다.
--   빼기: 팀장·부팀장·과제 담당자·도우미 본인.
-- 연결 파일: 과제의 결과물을 워크스페이스 파일과 잇는다(같은 프로젝트 파일만). 팀장·부팀장·담당자·도우미가 연결하고 끊는다.
--   파일 버전마다 올린 사람이 남으므로(file_versions.uploaded_by_user_id) 화면이 담당·도움 버전을 구분해 보여 준다.
-- 종료된 프로젝트에서는 바꿀 수 없다. 쓰기는 아래 함수로만(직접 insert·delete 불가).
create table if not exists public.task_helpers (
  task_id bigint not null references public.tasks(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, member_id)
);
create table if not exists public.task_files (
  task_id bigint not null references public.tasks(id) on delete cascade,
  file_id bigint not null references public.files(id) on delete cascade,
  linked_by_member_id uuid references public.members(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (task_id, file_id)
);
create index if not exists task_files_file_idx on public.task_files (file_id);

alter table public.task_helpers enable row level security;
alter table public.task_files enable row level security;
revoke all on table public.task_helpers from anon, authenticated;
revoke all on table public.task_files from anon, authenticated;
grant select on table public.task_helpers to authenticated;
grant select on table public.task_files to authenticated;
drop policy if exists task_helpers_select on public.task_helpers;
create policy task_helpers_select on public.task_helpers for select to authenticated using (public.is_task_project_member(task_id));
drop policy if exists task_files_select on public.task_files;
create policy task_files_select on public.task_files for select to authenticated using (public.is_task_project_member(task_id));

create or replace function public.is_task_helper(p_task_id bigint)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.task_helpers h join public.members m on m.id = h.member_id
    where h.task_id = p_task_id and m.user_id = auth.uid()
  );
$$;
revoke all on function public.is_task_helper(bigint) from public, anon;
grant execute on function public.is_task_helper(bigint) to authenticated;

-- 과제가 있는 프로젝트(진행 중인지까지 확인). 내부용.
create or replace function public.task_project_for_change(p_task_id bigint)
returns text language plpgsql security definer stable set search_path = public as $$
declare v_project text; v_status text;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select t.project_id, p.status into v_project, v_status
  from public.tasks t join public.projects p on p.id = t.project_id where t.id = p_task_id;
  if v_project is null or not public.is_project_member(v_project) then raise exception '과제를 찾을 수 없습니다.'; end if;
  if v_status = 'done' then raise exception '종료된 프로젝트의 과제는 바꿀 수 없습니다.'; end if;
  return v_project;
end $$;
revoke all on function public.task_project_for_change(bigint) from public, anon, authenticated;

create or replace function public.set_task_helper(p_task_id bigint, p_member_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_project text := public.task_project_for_change(p_task_id);
  v_self boolean := exists (select 1 from public.members where id = p_member_id and user_id = auth.uid());
  v_can_manage boolean := public.is_project_manager(v_project) or public.is_task_assignee(p_task_id);
begin
  if p_active then
    if not v_self and not v_can_manage then raise exception '도우미는 팀장·부팀장이나 과제 담당자가 정하거나, 본인이 직접 신청할 수 있습니다.'; end if;
    if not exists (select 1 from public.members where id = p_member_id and project_id = v_project and user_id is not null) then
      raise exception '도우미로 넣을 팀원을 찾을 수 없습니다.';
    end if;
    if exists (select 1 from public.task_assignees where task_id = p_task_id and member_id = p_member_id) then
      raise exception '이미 이 과제의 담당자입니다.';
    end if;
    if (select count(*) from public.task_helpers where task_id = p_task_id) >= 20 then raise exception '도우미는 20명까지 넣을 수 있습니다.'; end if;
    insert into public.task_helpers(task_id, member_id) values (p_task_id, p_member_id) on conflict do nothing;
  else
    if not v_self and not v_can_manage then raise exception '도우미는 팀장·부팀장, 과제 담당자, 도우미 본인만 뺄 수 있습니다.'; end if;
    delete from public.task_helpers where task_id = p_task_id and member_id = p_member_id;
  end if;
end $$;
revoke all on function public.set_task_helper(bigint, uuid, boolean) from public, anon;
grant execute on function public.set_task_helper(bigint, uuid, boolean) to authenticated;

create or replace function public.set_task_file(p_task_id bigint, p_file_id bigint, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_project text := public.task_project_for_change(p_task_id);
  v_me uuid;
begin
  if not (public.is_project_manager(v_project) or public.is_task_assignee(p_task_id) or public.is_task_helper(p_task_id)) then
    raise exception '파일 연결은 팀장·부팀장, 과제 담당자, 도우미만 할 수 있습니다.';
  end if;
  if p_active then
    if not exists (select 1 from public.files where id = p_file_id and project_id = v_project) then raise exception '연결할 파일을 찾을 수 없습니다.'; end if;
    if (select count(*) from public.task_files where task_id = p_task_id) >= 30 then raise exception '파일은 30개까지 연결할 수 있습니다.'; end if;
    select id into v_me from public.members where project_id = v_project and user_id = auth.uid();
    insert into public.task_files(task_id, file_id, linked_by_member_id) values (p_task_id, p_file_id, v_me) on conflict do nothing;
  else
    delete from public.task_files where task_id = p_task_id and file_id = p_file_id;
  end if;
end $$;
revoke all on function public.set_task_file(bigint, bigint, boolean) from public, anon;
grant execute on function public.set_task_file(bigint, bigint, boolean) to authenticated;

-- 담당자로 바뀐 도우미는 도우미 목록에서 뺀다(같은 사람이 두 칸에 있지 않게).
create or replace function public.drop_helper_on_assign()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.task_helpers where task_id = new.task_id and member_id = new.member_id;
  return new;
end $$;
drop trigger if exists drop_helper_on_assign_trigger on public.task_assignees;
create trigger drop_helper_on_assign_trigger after insert on public.task_assignees
  for each row execute function public.drop_helper_on_assign();
