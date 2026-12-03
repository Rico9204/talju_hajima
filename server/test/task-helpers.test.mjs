// 과제 도우미·연결 파일 API: 본인 신청·담당자 지정, 과제 목록에 helperIds·fileIds로 실린다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, setupProject, startApp } from './helpers.mjs';

let pg, db, app, api, s, task, fileId;
const call = (user, method, path, body) => api(user?.token ?? null, method, path, body);
const getTask = async (user) => (await call(user, 'GET', `/projects/${s.p}/tasks`)).body.find((t) => t.id === task.id);

before(async () => {
  ({ pg, db } = await createTestDb());
  ({ app, api } = await startApp(db));
  s = await setupProject(api, pg);
  task = (await call(s.leader, 'POST', `/projects/${s.p}/tasks`, { title: '보고서', assigneeIds: [s.leader.memberId], status: 'todo' })).body;
  fileId = (await pg.query("insert into files(project_id,name,type,uploader,avatar,size) values($1,'보고서.docx','doc','x','x','1KB') returning id", [s.projectId])).rows[0].id;
});
after(async () => { await app?.close(); await pg?.close(); });

test('도우미: 본인 신청과 빼기, 과제 목록의 helperIds', async () => {
  assert.deepEqual(task.helperIds, []);
  assert.deepEqual(task.fileIds, []);
  assert.equal((await call(s.member, 'PUT', `/tasks/${task.id}/helpers/${s.member.memberId}`, { active: true })).status, 204);
  assert.deepEqual((await getTask(s.leader)).helperIds, [s.member.memberId]);
  const asAssignee = await call(s.leader, 'PUT', `/tasks/${task.id}/helpers/${s.leader.memberId}`, { active: true });
  assert.equal(asAssignee.status, 400);
  assert.match(asAssignee.body.message, /담당자/);
  assert.equal((await call(s.outsider, 'PUT', `/tasks/${task.id}/helpers/${s.member.memberId}`, { active: false })).status, 400);
  assert.equal((await call(s.member, 'PUT', `/tasks/${task.id}/helpers/not-a-uuid`, { active: true })).status, 400);
});

test('파일 연결: 도우미가 연결하고, 팀원 모두 과제에서 본다', async () => {
  assert.equal((await call(s.member, 'PUT', `/tasks/${task.id}/files/${fileId}`, { active: true })).status, 204);
  assert.deepEqual((await getTask(s.leader)).fileIds, [Number(fileId)]);
  assert.equal((await call(s.leader, 'PUT', `/tasks/${task.id}/files/${fileId}`, { active: false })).status, 204);
  assert.deepEqual((await getTask(s.member)).fileIds, []);
  // 도우미에서 빠지면 연결할 수 없다
  await call(s.member, 'PUT', `/tasks/${task.id}/helpers/${s.member.memberId}`, { active: false });
  assert.equal((await call(s.member, 'PUT', `/tasks/${task.id}/files/${fileId}`, { active: true })).status, 400);
});
