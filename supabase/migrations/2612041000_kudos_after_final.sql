-- ===== 칭찬 카드는 최종 동료 평가를 제출한 뒤에만 =====
-- 화면(동료 평가 → 칭찬하기)과 같은 규칙을 DB에서도 지킨다: 보내는 사람이 그 프로젝트의 최종 평가(phase 'final')를 제출했어야 한다.
-- 받는 사람·보기·숨기기·지우기 규칙은 그대로다. 함수 정의만 바꾸므로 여러 번 실행해도 안전하다.
create or replace function public.send_kudos(p_project_id text, p_to_member_id uuid, p_text text, p_task_id bigint default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_from uuid;
  v_text text := btrim(coalesce(p_text, ''));
  v_id bigint;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select id into v_from from public.members where project_id = p_project_id and user_id = auth.uid();
  if v_from is null then raise exception '이 프로젝트의 팀원만 칭찬 카드를 보낼 수 있습니다.'; end if;
  if not exists (select 1 from public.projects where id = p_project_id and approval_status = 'approved') then
    raise exception '승인된 프로젝트에서만 칭찬 카드를 보낼 수 있습니다.';
  end if;
  if not exists (select 1 from public.peer_evaluation_submissions where project_id = p_project_id and evaluator_id = v_from and phase = 'final') then
    raise exception '최종 동료 평가를 제출한 뒤에 칭찬 카드를 보낼 수 있습니다.';
  end if;
  if not exists (select 1 from public.members where id = p_to_member_id and project_id = p_project_id and user_id is not null) then
    raise exception '칭찬 카드를 받을 팀원을 찾을 수 없습니다.';
  end if;
  if p_to_member_id = v_from then raise exception '자기 자신에게는 칭찬 카드를 보낼 수 없습니다.'; end if;
  if char_length(v_text) = 0 then raise exception '칭찬 내용을 입력해주세요.'; end if;
  if char_length(v_text) > 300 then raise exception '칭찬 카드는 300자까지 쓸 수 있습니다.'; end if;
  if p_task_id is not null and not exists (select 1 from public.tasks where id = p_task_id and project_id = p_project_id) then
    raise exception '연결할 과제를 찾을 수 없습니다.';
  end if;
  -- 도배 방지: 한 사람이 한 프로젝트에서 하루(한국 시간) 20장까지.
  if (select count(*) from public.project_kudos
      where from_member_id = v_from
        and created_at >= ((now() at time zone 'Asia/Seoul')::date::timestamp at time zone 'Asia/Seoul')) >= 20 then
    raise exception '칭찬 카드는 하루에 20장까지 보낼 수 있습니다.';
  end if;
  insert into public.project_kudos(project_id, from_member_id, to_member_id, task_id, text)
  values (p_project_id, v_from, p_to_member_id, p_task_id, v_text)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.send_kudos(text, uuid, text, bigint) from public, anon;
grant execute on function public.send_kudos(text, uuid, text, bigint) to authenticated;
