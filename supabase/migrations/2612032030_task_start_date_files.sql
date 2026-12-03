-- 과제 시작일과 과제에 연결한 워크스페이스 파일(전에는 입력한 사람의 브라우저 localStorage에만 있었다).
-- 여러 번 실행해도 안전하다. 적용한 뒤 server/db/realtime.sql 도 다시 실행한다.
alter table public.tasks add column if not exists start_date date;

-- 과제 ↔ 파일. 과제나 파일을 지우면 연결도 함께 지워진다.
create table if not exists public.task_files (
  task_id bigint not null references public.tasks(id) on delete cascade,
  file_id bigint not null references public.files(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, file_id)
);
create index if not exists task_files_file_idx on public.task_files (file_id);

-- 읽기는 같은 프로젝트 팀원. 직접 쓰기는 막고 아래 함수로만 바꾼다.
alter table public.task_files enable row level security;
revoke all on table public.task_files from anon, authenticated;
grant select on table public.task_files to authenticated;
drop policy if exists task_files_select on public.task_files;
create policy task_files_select on public.task_files for select to authenticated using (public.is_task_project_member(task_id));

-- 승인 전 프로젝트에서는 다른 과제 표와 똑같이 쓸 수 없다.
drop trigger if exists approved_project_write on public.task_files;
create trigger approved_project_write before insert or update or delete on public.task_files
  for each row execute function public.guard_approved_project_write();

-- 연결·해제: 팀원인지, 연결할 파일이 같은 프로젝트의 것인지 확인한다.
-- 바뀐 것(추가·해제)만 받으므로 다른 사람이 그사이에 넣은 연결은 남는다.
create or replace function public.update_task_files(p_task_id bigint, p_add bigint[], p_remove bigint[])
returns void language plpgsql security definer set search_path = public as $$
declare v_project text;
begin
  select project_id into v_project from public.tasks where id = p_task_id;
  if v_project is null or not public.is_project_member(v_project) then
    raise exception '권한이 없습니다.' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(coalesce(p_add, '{}'::bigint[])) as added(file_id)
      where not exists (select 1 from public.files f where f.id = added.file_id and f.project_id = v_project)) then
    raise exception '이 프로젝트의 파일만 연결할 수 있습니다.';
  end if;
  delete from public.task_files where task_id = p_task_id and file_id = any(coalesce(p_remove, '{}'::bigint[]));
  insert into public.task_files(task_id, file_id)
    select p_task_id, added.file_id from unnest(coalesce(p_add, '{}'::bigint[])) as added(file_id)
    on conflict do nothing;
end $$;
revoke all on function public.update_task_files(bigint, bigint[], bigint[]) from public, anon;
grant execute on function public.update_task_files(bigint, bigint[], bigint[]) to authenticated;
