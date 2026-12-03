// 워크스페이스 코드 리뷰: 버전의 줄(범위)에 댓글, 해결됨 표시.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, setupProject, startApp } from './helpers.mjs';

let pg, db, app, api, s, fileId, versionId;
const call = (user, method, path, body) => api(user?.token ?? null, method, path, body);
const comments = async (user) => (await call(user, 'GET', `/projects/${s.p}/files`)).body.find((f) => f.id === Number(fileId))?.comments ?? [];

before(async () => {
  ({ pg, db } = await createTestDb());
  ({ app, api } = await startApp(db));
  s = await setupProject(api, pg);
  fileId = (await pg.query("insert into files(project_id,name,type,uploader,avatar,size) values($1,'main.py','doc','user1','u','1 KB') returning id", [s.projectId])).rows[0].id;
  versionId = (await pg.query("insert into file_versions(file_id,version,uploaded_by,size) values($1,'v1','user1','1 KB') returning id", [fileId])).rows[0].id;
});
after(async () => { await app?.close(); await pg?.close(); });

test('줄 댓글: 버전과 줄 범위가 함께 저장되고, 한 줄이면 lineEnd를 비워도 된다', async () => {
  const range = await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '여기 반복문 줄일 수 있어요', versionId: Number(versionId), lineStart: 3, lineEnd: 6 });
  assert.equal(range.status, 201);
  assert.deepEqual({ v: range.body.versionId, s: range.body.lineStart, e: range.body.lineEnd, r: range.body.resolved }, { v: Number(versionId), s: 3, e: 6, r: false });
  const single = await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '오타', versionId: Number(versionId), lineStart: 9 });
  assert.equal(single.body.lineEnd, 9);
  const plain = await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '전체 의견' });
  assert.equal(plain.body.lineStart, null);
  assert.equal((await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '버전 없음', lineStart: 1 })).status, 400);
  assert.equal((await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '거꾸로', versionId: Number(versionId), lineStart: 5, lineEnd: 2 })).status, 400);
  assert.equal((await call(s.member, 'POST', `/workspace/files/${fileId}/comments`, { text: '0줄', versionId: Number(versionId), lineStart: 0 })).status, 400);
});

test('해결됨: 팀원이 켜고 끄고, 외부인은 못 한다', async () => {
  const [first] = (await comments(s.leader)).filter((c) => c.lineStart === 3);
  assert.equal((await call(s.leader, 'PUT', `/workspace/comments/${first.id}/resolved`, { resolved: true })).status, 204);
  assert.equal((await comments(s.member)).find((c) => c.id === first.id).resolved, true);
  assert.equal((await call(s.outsider, 'PUT', `/workspace/comments/${first.id}/resolved`, { resolved: false })).status, 400);
  assert.equal((await call(s.member, 'PUT', `/workspace/comments/${first.id}/resolved`, { resolved: false })).status, 204);
  assert.equal((await comments(s.leader)).find((c) => c.id === first.id).resolved, false);
});
