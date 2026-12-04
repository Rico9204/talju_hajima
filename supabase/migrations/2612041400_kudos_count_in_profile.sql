-- ===== 프로필의 칭찬 점수: 지금까지 받은 칭찬 카드 수 =====
-- member_participation_stats에 kudosCount를 더한다. 모든 프로젝트에서 그 사람이 받은 카드 수다.
-- 받은 사람이 숨긴 카드도 센다(숨기기는 내용을 가릴 뿐이다). 보낸 사람이 지운 카드는 빠진다.
-- 볼 수 있는 사람은 그대로다(본인, 또는 프로젝트를 함께하는 사람). 함수 정의만 바꾸므로 여러 번 실행해도 안전하다.
create or replace function public.member_participation_stats(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v_project_count integer; v_collaborator_count integer; v_kudos_count integer; v_progress jsonb;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if p_user_id is distinct from auth.uid() and not public.shares_project_with(p_user_id) then
    raise exception '조회할 수 없는 사용자입니다.';
  end if;
  -- 종료(done)된 프로젝트만 결산에 반영한다. 진행 중인 프로젝트는 종료 시점에 +1.
  select count(distinct m.project_id) into v_project_count
  from public.members m join public.projects p on p.id = m.project_id
  where m.user_id = p_user_id and p.status = 'done';
  -- 함께한 동료: 종료된 프로젝트들에서 만난 서로 다른 사람 수(중복 제외).
  select count(distinct coalesce(m.user_id::text, 'row:' || m.id::text)) into v_collaborator_count
  from public.members m join public.projects p on p.id = m.project_id
  where p.status = 'done'
    and m.project_id in (select project_id from public.members where user_id = p_user_id)
    and m.user_id is distinct from p_user_id;
  -- 칭찬 점수: 받은 칭찬 카드 수(모든 프로젝트, 숨긴 카드 포함).
  select count(*) into v_kudos_count
  from public.project_kudos k join public.members m on m.id = k.to_member_id
  where m.user_id = p_user_id;
  v_progress := public.evaluation_record_progress(p_user_id);
  return jsonb_build_object('projectCount', coalesce(v_project_count, 0), 'collaboratorCount', coalesce(v_collaborator_count, 0),
    'kudosCount', coalesce(v_kudos_count, 0),
    'evaluationProjects', (v_progress->>'projects')::int, 'evaluationEvaluators', (v_progress->>'evaluators')::int,
    'requiredProjects', (v_progress->>'requiredProjects')::int, 'requiredEvaluators', (v_progress->>'requiredEvaluators')::int,
    'scorePublic', public.evaluation_score_public(p_user_id));
end $$;
revoke all on function public.member_participation_stats(uuid) from public,anon;
grant execute on function public.member_participation_stats(uuid) to authenticated;
