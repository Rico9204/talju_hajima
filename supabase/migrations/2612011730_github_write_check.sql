-- ===== 깃허브 연동: PR 만들기·리뷰어 바꾸기 전 확인 =====
-- 깃허브 쪽 쓰기(사용자 토큰)는 깃허브가 그 사람의 저장소 권한을 확인한다. 여기서는 이 앱의 규칙만 본다:
-- 그 프로젝트의 팀원이고, 프로젝트가 진행 중(승인됨·종료 전)일 때만. 서버가 로그인한 사용자로 부른다.
create or replace function public.assert_project_github_writable(p_project_id text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if not public.is_project_member(p_project_id) then raise exception '이 프로젝트의 팀원만 할 수 있습니다.'; end if;
  if not exists (select 1 from public.projects where id = p_project_id and status = 'active' and approval_status = 'approved') then
    raise exception '진행 중인 프로젝트에서만 PR을 만들거나 리뷰어를 바꿀 수 있습니다.';
  end if;
end $$;
revoke all on function public.assert_project_github_writable(text) from public, anon;
grant execute on function public.assert_project_github_writable(text) to authenticated;
