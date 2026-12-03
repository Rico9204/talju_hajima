-- ===== 칭찬 카드: 팀원에게 고마웠던 점을 짧게 남긴다(동료 평가 화면) =====
-- 같은 프로젝트 팀원끼리만, 자기 자신에게는 못 보낸다. 비속어는 서버(server/src/profanity.ts)가 막는다.
-- 받은 사람은 카드를 숨길 수 있다(숨긴 카드는 받은 사람·보낸 사람만 본다). 지우기는 보낸 사람과 팀장·부팀장.
-- 쓰기는 send_kudos()·set_kudos_hidden()으로만(직접 insert·update 불가).
create table if not exists public.project_kudos (
  id bigint generated always as identity primary key,
  project_id text not null references public.projects(id) on delete cascade,
  from_member_id uuid references public.members(id) on delete set null,
  to_member_id uuid not null references public.members(id) on delete cascade,
  task_id bigint references public.tasks(id) on delete set null,
  text text not null check (char_length(btrim(text)) between 1 and 300),
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  check (from_member_id is distinct from to_member_id)
);
create index if not exists project_kudos_project_idx on public.project_kudos (project_id, created_at desc);
create index if not exists project_kudos_from_idx on public.project_kudos (from_member_id, created_at);

alter table public.project_kudos enable row level security;
revoke all on table public.project_kudos from anon, authenticated;
grant select, delete on table public.project_kudos to authenticated;

drop policy if exists project_kudos_select on public.project_kudos;
create policy project_kudos_select on public.project_kudos for select to authenticated using (
  public.is_project_member(project_id)
  and (not hidden or exists (
    select 1 from public.members m
    where m.user_id = auth.uid() and m.id in (project_kudos.to_member_id, project_kudos.from_member_id)))
);

drop policy if exists project_kudos_delete on public.project_kudos;
create policy project_kudos_delete on public.project_kudos for delete to authenticated using (
  public.is_project_manager(project_id)
  or exists (select 1 from public.members m where m.id = project_kudos.from_member_id and m.user_id = auth.uid())
);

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

-- 받은 사람만 숨기기·다시 보이기.
create or replace function public.set_kudos_hidden(p_kudos_id bigint, p_hidden boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  update public.project_kudos k set hidden = coalesce(p_hidden, false)
  where k.id = p_kudos_id
    and exists (select 1 from public.members m where m.id = k.to_member_id and m.user_id = auth.uid());
  if not found then raise exception '내가 받은 칭찬 카드만 숨길 수 있습니다.'; end if;
end $$;
revoke all on function public.set_kudos_hidden(bigint, boolean) from public, anon;
grant execute on function public.set_kudos_hidden(bigint, boolean) to authenticated;
