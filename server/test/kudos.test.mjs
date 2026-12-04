// 칭찬 카드 API: 보내기(비속어·자기 자신 거부), 목록(같은 프로젝트만), 받은 사람의 숨기기, 지우기.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, setupProject, startApp } from './helpers.mjs';

let pg, db, app, api, s;
const call = (user, method, path, body) => api(user?.token ?? null, method, path, body);

before(async () => {
  ({ pg, db } = await createTestDb());
  ({ app, api } = await startApp(db));
  s = await setupProject(api, pg);
});
after(async () => { await app?.close(); await pg?.close(); });

// 칭찬은 최종 동료 평가를 낸 뒤에만(DB 함수 send_kudos가 확인). 팀원은 아직 안 냈고, 팀장은 여기서 낸다.
const submitFinal = (user) => pg.query("insert into public.peer_evaluation_submissions(project_id, evaluator_id, phase) values ($1, $2, 'final')", [s.projectId, user.memberId]);

test('최종 동료 평가를 내기 전에는 칭찬 카드를 보낼 수 없다', async () => {
  const res = await call(s.member, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.leader.memberId, text: '고마워요' });
  assert.equal(res.status, 400);
  assert.match(String(res.body.message), /최종 동료 평가를 제출한 뒤/);
  await submitFinal(s.leader);
});

test('칭찬 카드 보내기와 목록: 보낸 사람은 서버가 정하고, 과제 제목이 함께 온다', async () => {
  const task = (await call(s.leader, 'POST', `/projects/${s.p}/tasks`, { title: '자료 조사', assigneeIds: [s.member.memberId], status: 'todo' })).body;
  const sent = await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: ' 자료 정리 최고예요 ', taskId: task.id });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.fromMemberId, s.leader.memberId);
  assert.equal(sent.body.toMemberId, s.member.memberId);
  assert.equal(sent.body.text, '자료 정리 최고예요');
  assert.equal(sent.body.taskTitle, '자료 조사');
  assert.equal(sent.body.hidden, false);
  const list = await call(s.member, 'GET', `/projects/${s.p}/kudos`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((k) => k.id), [sent.body.id]);
  assert.deepEqual((await call(s.outsider, 'GET', `/projects/${s.p}/kudos`)).body, []);
});

test('받은 칭찬 카드 수가 프로필 칭찬 점수(participation-stats의 kudosCount)로 나온다', async () => {
  assert.equal((await call(s.member, 'GET', `/users/${s.member.id}/participation-stats`)).body.kudosCount, 1);
  assert.equal((await call(s.leader, 'GET', `/users/${s.member.id}/participation-stats`)).body.kudosCount, 1);
  assert.equal((await call(s.member, 'GET', `/users/${s.leader.id}/participation-stats`)).body.kudosCount, 0);
});

test('비속어·자기 자신·외부인·빈 내용은 거부', async () => {
  const bad = await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: '시발 잘했네' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /비속어/);
  const self = await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.leader.memberId, text: '나 최고' });
  assert.equal(self.status, 400);
  assert.match(self.body.message, /자기 자신/);
  assert.equal((await call(s.outsider, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: '안녕' })).status, 400);
  assert.equal((await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: '   ' })).status, 400);
  const negative = await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: '너 때문에 망했어 진짜 최악' });
  assert.equal(negative.status, 400);
  assert.match(negative.body.message, /고마웠던 점/);
  assert.equal((await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: 'tlqkf 잘했네' })).status, 400); // 영문 자판 우회
  assert.equal((await call(s.leader, 'POST', `/projects/${s.p}/kudos`, { toMemberId: s.member.memberId, text: 'x'.repeat(301) })).status, 400);
});

test('받은 사람만 숨기고, 보낸 사람이 지운다', async () => {
  const [card] = (await call(s.member, 'GET', `/projects/${s.p}/kudos`)).body;
  assert.equal((await call(s.leader, 'PUT', `/kudos/${card.id}/hidden`, { hidden: true })).status, 400); // 보낸 사람은 못 숨김
  assert.equal((await call(s.member, 'PUT', `/kudos/${card.id}/hidden`, { hidden: true })).status, 204);
  assert.equal((await call(s.member, 'GET', `/projects/${s.p}/kudos`)).body[0].hidden, true);
  assert.equal((await call(s.member, 'DELETE', `/kudos/${card.id}`)).status, 204); // 받은 사람은 지울 수 없음 → 그대로
  assert.equal((await call(s.leader, 'GET', `/projects/${s.p}/kudos`)).body.length, 1);
  assert.equal((await call(s.leader, 'DELETE', `/kudos/${card.id}`)).status, 204);
  assert.deepEqual((await call(s.member, 'GET', `/projects/${s.p}/kudos`)).body, []);
});
