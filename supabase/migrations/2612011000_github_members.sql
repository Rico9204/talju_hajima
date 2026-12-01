-- ===== 코드 리뷰: 팀원의 깃허브 아이디 =====
-- 리뷰·답글에서 @멘션할 팀원을 고르고, 깃허브 계정을 아직 연결하지 않은 팀원을 보여 주는 데 쓴다.
-- 같은 프로젝트 팀원만 부를 수 있고, 아이디(로그인 이름)만 돌려준다(토큰 등 나머지는 그대로 본인만).
create or replace function public.project_github_members(p_project_id text)
returns table (member_id uuid, name text, avatar text, avatar_url text, login text)
language sql stable security definer set search_path = public as $$
  select m.id, m.name, m.avatar, m.avatar_url, a.login
  from public.members m
  left join public.github_accounts a on a.user_id = m.user_id
  where m.project_id = p_project_id and m.user_id is not null
    and public.is_project_member(p_project_id)
  order by m.is_leader desc, m.name;
$$;
revoke all on function public.project_github_members(text) from public, anon;
grant execute on function public.project_github_members(text) to authenticated;
