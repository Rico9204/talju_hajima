-- ===== 워크스페이스 코드 리뷰: 파일 버전의 줄에 남기는 댓글 =====
-- 깃허브 없이도 워크스페이스에 올린 코드 파일의 특정 버전·줄(범위)에 리뷰를 남긴다.
-- line_start·line_end가 있으면 줄 댓글이다. 줄 댓글은 버전 댓글이어야 한다(버전이 지워져 version_id가 비면 줄 정보만 남는다).
-- 해결됨 표시는 resolve_file_comment()로만(프로젝트 팀원, 진행 중인 프로젝트). 댓글 수정·삭제는 예전처럼 막혀 있다.
alter table public.file_comments add column if not exists line_start integer;
alter table public.file_comments add column if not exists line_end integer;
alter table public.file_comments add column if not exists resolved boolean not null default false;
do $$ begin
  alter table public.file_comments add constraint file_comments_line_range check (
    (line_start is null and line_end is null)
    or (line_start is not null and line_end is not null and line_start >= 1 and line_end >= line_start and line_end - line_start <= 500));
exception when duplicate_object or duplicate_table then null;
end $$;

create or replace function public.stamp_file_comment_author()
returns trigger language plpgsql security definer set search_path=public as $$
declare actor public.members%rowtype; pid text;
begin
  select project_id into pid from public.files where id=new.file_id;
  perform id from public.projects where id=pid and status='active' for update;
  if not found then raise exception '진행 중인 프로젝트에만 댓글을 작성할 수 있습니다.'; end if;
  select * into actor from public.members where project_id=pid and user_id=auth.uid();
  if not found then raise exception '프로젝트 참여자만 댓글을 작성할 수 있습니다.'; end if;
  -- 버전에 남기는 댓글은 같은 파일의 버전이어야 한다.
  if new.version_id is not null and not exists (select 1 from public.file_versions v where v.id=new.version_id and v.file_id=new.file_id) then
    raise exception '이 파일의 버전이 아닙니다.';
  end if;
  -- 줄 댓글은 어느 버전의 줄인지 있어야 한다.
  if new.line_start is not null and new.version_id is null then
    raise exception '줄 댓글은 버전을 골라서 남겨 주세요.';
  end if;
  new.member_id:=actor.id; new.author:=actor.name; new.avatar:=actor.avatar; new.resolved:=false;
  return new;
end $$;

create or replace function public.resolve_file_comment(p_comment_id bigint, p_resolved boolean)
returns void language plpgsql security definer set search_path=public as $$
declare pid text;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select f.project_id into pid from public.file_comments c join public.files f on f.id=c.file_id where c.id=p_comment_id;
  if pid is null or not public.is_project_member(pid) then raise exception '댓글을 찾을 수 없습니다.'; end if;
  if not exists (select 1 from public.projects where id=pid and status='active') then
    raise exception '진행 중인 프로젝트에서만 바꿀 수 있습니다.';
  end if;
  update public.file_comments set resolved=coalesce(p_resolved, false) where id=p_comment_id;
end $$;
revoke all on function public.resolve_file_comment(bigint, boolean) from public, anon;
grant execute on function public.resolve_file_comment(bigint, boolean) to authenticated;
