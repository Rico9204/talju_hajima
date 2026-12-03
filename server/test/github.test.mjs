// 깃허브 연동(코드 리뷰): 계정 연결(OAuth)·저장소 연결 권한·PR 읽기(설치 토큰)·리뷰 쓰기(사용자 토큰)·토큰 갱신·웹훅.
// 깃허브 API는 가짜(fetch 바꿔 끼우기)로 대신하고, 앱 JWT 서명은 진짜 RSA 키로 확인한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { importSPKI, jwtVerify } from 'jose';
import { createTestDb, setupProject, startApp, APP_URL } from './helpers.mjs';
import { encodeRepoPath, githubNotificationsFor, isBranchName, mentionedLogins, summarizeChecks } from '../dist/github.js';

let pg, app, api, origin, s;
const call = (user, method, path, body) => api(user?.token ?? null, method, path, body);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 깃허브 앱 키는 깃허브가 주는 형식(PKCS#1 "BEGIN RSA PRIVATE KEY") 그대로.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SETTINGS = { appId: '424242', appSlug: 'talju-review', clientId: 'Iv1.test', clientSecret: 'client-secret', privateKey, webhookSecret: 'hook-secret', tokenKey: randomBytes(32) };

// ── 가짜 깃허브 ──
const gh = {
  calls: [],
  revoked: new Set(), // 깃허브가 거부할 사용자 토큰
  users: { 'code-leader': { id: 1001, login: 'leader-gh' }, 'code-member': { id: 1002, login: 'member-gh' } },
  access: { 'team/app': ['leader-gh', 'member-gh'], 'team/noapp': ['leader-gh'], 'other/secret': [] }, // 저장소 → 접근 가능한 사람
  installed: { 'team/app': 77, 'other/secret': 88 }, // 저장소 → 앱 설치 번호
  issued: 0,
  resolved: false, // 리뷰 대화(PRRT_1) 해결 여부
};
const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const loginOf = (auth) => (auth?.startsWith('Bearer gho_') ? auth.slice('Bearer gho_'.length).replace(/-\d+$/, '') : null);
const PULL = { number: 5, title: '로그인 화면', state: 'open', draft: false, merged_at: null, user: { login: 'member-gh', avatar_url: 'https://a/1', html_url: 'https://github.com/member-gh' }, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-21T00:00:00Z', html_url: 'https://github.com/team/app/pull/5', head: { ref: 'feat/login', sha: 'abc123' }, base: { ref: 'main' }, requested_reviewers: [{ login: 'leader-gh' }], body: '설명', additions: 3, deletions: 1, changed_files: 1, commits: 2 };

async function fakeGithub(url, init = {}) {
  const u = new URL(url);
  const method = init.method ?? 'GET';
  const auth = init.headers?.authorization;
  const body = init.body ? JSON.parse(init.body) : undefined;
  gh.calls.push({ method, url: u.toString(), auth, body });
  if (u.origin === 'https://github.com' && u.pathname === '/login/oauth/access_token') {
    assert.equal(body.client_secret, 'client-secret');
    const login = body.code ? gh.users[body.code]?.login : body.refresh_token?.replace(/^ghr_/, '');
    if (!login) return json(200, { error: 'bad_verification_code' });
    gh.issued += 1;
    return json(200, { access_token: `gho_${login}-${gh.issued}`, expires_in: 28800, refresh_token: `ghr_${login}`, refresh_token_expires_in: 15897600 });
  }
  assert.equal(u.origin, 'https://api.github.com');
  assert.equal(init.headers['user-agent'], 'talju-code-review');
  const path = u.pathname;
  if (auth && gh.revoked.has(auth)) return json(401, { message: 'Bad credentials' });
  if (path === '/user') { const login = loginOf(auth); const found = Object.values(gh.users).find((x) => x.login === login); return found ? json(200, found) : json(401, { message: 'Bad credentials' }); }
  if (method === 'DELETE' && path.startsWith('/applications/')) return json(204);
  if (path === '/graphql') {
    const q = body.query;
    if (q.includes('reviewThreads')) return json(200, { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: 'PRRT_1', isResolved: gh.resolved, resolvedBy: gh.resolved ? { login: 'leader-gh' } : null, comments: { nodes: [{ databaseId: 900 }] } }] } } } } });
    if (q.includes('node(id')) return json(200, { data: { node: body.variables.id === 'PRRT_1' ? { pullRequest: { number: 5, repository: { nameWithOwner: 'team/app' } } } : body.variables.id === 'PRRT_OTHER' ? { pullRequest: { number: 9, repository: { nameWithOwner: 'other/secret' } } } : null } });
    if (/(un)?resolveReviewThread/.test(q)) {
      if (!loginOf(auth)) return json(200, { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] }); // 설치 토큰으로는 쓰지 않는다
      gh.resolved = !q.includes('unresolveReviewThread');
      return json(200, { data: { x: { thread: { isResolved: gh.resolved } } } });
    }
    return json(200, { errors: [{ message: 'unknown query' }] });
  }
  let m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
  if (m) {
    const { payload } = await jwtVerify(auth.slice(7), await importSPKI(publicKey, 'RS256'), { algorithms: ['RS256'] });
    assert.equal(payload.iss, '424242');
    return json(201, { token: `ghs_inst${m[1]}`, expires_at: new Date(Date.now() + 3600e3).toISOString() });
  }
  m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return json(404, { message: 'Not Found' });
  const full = `${m[1]}/${m[2]}`.toLowerCase();
  const rest = m[3] ?? '';
  if (rest === '/installation') {
    await jwtVerify(auth.slice(7), await importSPKI(publicKey, 'RS256'), { algorithms: ['RS256'] });
    return gh.installed[full] ? json(200, { id: gh.installed[full] }) : json(404, { message: 'Not Found' });
  }
  const login = loginOf(auth);
  const inst = auth?.startsWith('Bearer ghs_inst') ? Number(auth.slice('Bearer ghs_inst'.length)) : null;
  const canRead = login ? (gh.access[full] ?? []).includes(login) : inst !== null && gh.installed[full] === inst;
  if (!canRead) return json(404, { message: 'Not Found' });
  if (rest === '') return json(200, { name: full.split('/')[1], owner: { login: full.split('/')[0] }, default_branch: 'main' });
  if (rest === '/branches') return json(200, [{ name: 'feat/login', protected: false }, { name: 'main', protected: true }, { name: 'docs', protected: false }]);
  if (rest.startsWith('/contents/')) {
    gh.contentReads = (gh.contentReads ?? 0) + 1;
    if (u.searchParams.get('ref') !== 'abc123') return json(404, { message: 'No commit found for the ref' }); // 서버가 PR의 head로 정해야 한다
    const file = decodeURIComponent(rest.slice('/contents/'.length));
    if (file === 'src/login.ts') return json(200, { type: 'file', size: 10, encoding: 'base64', content: Buffer.from('a\nc\nd\ne\nf\ng\n').toString('base64') });
    if (file === 'assets/logo.png') return json(200, { type: 'file', size: 4, encoding: 'base64', content: Buffer.from([0x89, 0x50, 0x00, 0x47]).toString('base64') });
    if (file === 'docs/huge.md') return json(200, { type: 'file', size: 2 * 1024 * 1024, encoding: 'none', content: '' });
    return json(404, { message: 'Not Found' });
  }
  if (rest === '/pulls' && method === 'POST') {
    if (!login) return json(403, { message: 'Resource not accessible by integration' }); // 설치 토큰으로는 만들지 않는다
    if (body.head === 'feat/login') return json(422, { message: 'Validation Failed', errors: [{ message: `A pull request already exists for team:feat/login.` }] });
    if (body.head === 'ghost') return json(422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }] });
    gh.createdPull = { ...body, by: login };
    return json(201, { number: 6, html_url: 'https://github.com/team/app/pull/6' });
  }
  m = /^\/pulls\/(\d+)\/requested_reviewers$/.exec(rest);
  if (m) {
    if (!login) return json(403, { message: 'Resource not accessible by integration' });
    gh.reviewerCalls = [...(gh.reviewerCalls ?? []), { method, number: Number(m[1]), reviewers: body.reviewers, by: login }];
    if (method === 'POST' && m[1] === '5' && body.reviewers.some((r) => r.toLowerCase() === PULL.user.login)) return json(422, { message: 'Review cannot be requested from pull request author.' });
    return json(method === 'POST' ? 201 : 200, { number: Number(m[1]) });
  }
  if (rest === '/pulls') return json(200, [PULL]);
  if (rest === '/pulls/5') return json(200, PULL);
  if (rest.startsWith('/pulls/5/files')) return json(200, [
    { filename: 'src/login.ts', status: 'modified', additions: 3, deletions: 1, patch: '@@ -1,2 +1,4 @@\n a\n-b\n+c\n+d\n+e', blob_url: 'https://github.com/x' },
    { filename: 'assets/logo.png', status: 'added', additions: 0, deletions: 0 },
    { filename: 'docs/huge.md', status: 'modified', additions: 1, deletions: 1 },
    { filename: 'old/gone.ts', status: 'removed', additions: 0, deletions: 3, patch: '@@ -1,3 +0,0 @@\n-x\n-y\n-z' },
  ]);
  const wantsHtml = init.headers.accept === 'application/vnd.github.full+json'; // 본문 HTML(body_html)도 달라고 했는지
  if (rest === '/pulls/5/comments' && method === 'GET') return json(200, [{ ...(wantsHtml ? { body_html: '<p>이름을 <code>바꿔</code> 주세요</p>' } : {}), id: 900, path: 'src/login.ts', line: 3, side: 'RIGHT', body: '이름을 바꿔 주세요', user: { login: 'leader-gh' }, created_at: '2026-11-21T01:00:00Z', in_reply_to_id: null, html_url: 'https://x', pull_request_review_id: 1 }]);
  if (rest === '/pulls/5/reviews' && method === 'GET') return json(200, [{ id: 1, state: 'COMMENTED', body: '', user: { login: 'leader-gh' }, submitted_at: '2026-11-21T01:00:00Z' }, { id: 2, state: 'PENDING', user: { login: 'x' } }]);
  if (rest === '/pulls/5/reviews' && method === 'POST') {
    if (body.event !== 'COMMENT' && login === PULL.user.login) return json(422, { message: 'Unprocessable Entity', errors: ['Can not approve your own pull request'] });
    return json(200, { id: 55, html_url: 'https://github.com/team/app/pull/5#pullrequestreview-55' });
  }
  if (/^\/pulls\/5\/comments\/\d+\/replies$/.test(rest) && method === 'POST') return json(201, { id: 901 });
  if (rest === '/compare/a1d1111...abc123') return json(200, { status: 'ahead', commits: [{ sha: 'abc123', commit: { message: '리뷰 반영\n\n자세히', author: { name: 'M' } }, author: { login: 'member-gh' } }], files: [{ filename: 'src/login.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -3 +3,2 @@\n c\n+d' }] });
  if (rest.startsWith('/compare/')) return json(404, { message: 'Not Found' });
  if (rest === '/commits/abc123/check-runs') return json(200, { check_runs: [{ name: 'build', status: 'completed', conclusion: 'success', html_url: 'https://ci/1' }, { name: 'test', status: 'completed', conclusion: 'failure', html_url: 'https://ci/2' }] });
  if (rest === '/commits/abc123/status') return json(403, { message: 'Resource not accessible by integration' }); // 권한 없는 쪽은 건너뛴다
  if (rest === '/pulls/comments/900' && method === 'GET') return json(200, { id: 900, user: { login: 'leader-gh' } }); // 답글 알림: 원래 코멘트 작성자
  return json(404, { message: 'Not Found' });
}
const lastCall = (predicate) => gh.calls.filter(predicate).at(-1);

before(async () => {
  let db;
  ({ pg, db } = await createTestDb());
  ({ app, api, origin } = await startApp(db, { github: SETTINGS, githubFetch: fakeGithub }));
  s = await setupProject(api, pg);
});
after(async () => { await app?.close(); await pg?.close(); });

// 깃허브 연결 시작: connect가 준 깃허브 주소의 state.
async function startConnect(user, returnTo = 'http://localhost:5173/workspace?view=review') {
  const res = await call(user, 'POST', '/github/connect', { returnTo });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const authorize = new URL(res.body.url);
  assert.equal(authorize.origin + authorize.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(authorize.searchParams.get('client_id'), 'Iv1.test');
  return authorize.searchParams.get('state');
}
// 깃허브 연결: 깃허브가 돌려보내는 callback을 흉내 내고, 화면처럼 돌아온 코드·state로 연결을 마친다(같은 사용자).
// 돌아갈 화면 주소(Location)와 완료 응답을 돌려준다.
async function connect(user, code, returnTo) {
  const back = await callback({ code, state: await startConnect(user, returnTo) });
  assert.equal(back.searchParams.get('github'), 'confirm');
  const done = await call(user, 'POST', '/github/connect/complete', { code: back.searchParams.get('code'), state: back.searchParams.get('state') });
  return { back, done };
}
async function callback(params) {
  const res = await fetch(`${origin}/api/github/callback?${new URLSearchParams(params)}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location'));
}

test('상태: 로그인이 필요하고, 처음에는 연결된 계정이 없다', async () => {
  assert.equal((await call(null, 'GET', '/github/status')).status, 401);
  const status = (await call(s.leader, 'GET', '/github/status')).body;
  assert.deepEqual(status, { enabled: true, installUrl: 'https://github.com/apps/talju-review/installations/new', account: null });
});

test('계정 연결: 깃허브에서 돌아오면 계정이 저장되고 원래 화면으로 돌아간다. 토큰은 암호화해서 둔다', async () => {
  const { back, done } = await connect(s.leader, 'code-leader');
  assert.equal(back.origin, 'http://localhost:5173');
  assert.equal(back.searchParams.get('view'), 'review');
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body, { login: 'leader-gh' });
  assert.deepEqual((await call(s.leader, 'GET', '/github/status')).body.account, { login: 'leader-gh' });
  const { rows } = await pg.query('select access_token_enc, refresh_token_enc from github_accounts where user_id = $1', [s.leader.id]);
  assert.ok(rows[0].access_token_enc.startsWith('v1:'));
  assert.ok(!rows[0].access_token_enc.includes('gho_') && !rows[0].refresh_token_enc.includes('ghr_'));
});

test('계정 연결: 허용하지 않은 화면 주소·위조한 state·거절은 안전하게 처리한다', async () => {
  const evil = await connect(s.member, 'code-member', 'https://evil.example/steal');
  assert.equal(evil.back.origin, new URL(APP_URL).origin); // 기본 화면으로
  assert.equal(evil.done.status, 200);
  const forged = await callback({ code: 'code-leader', state: 'not-a-token' });
  assert.equal(forged.searchParams.get('github'), 'error');
  assert.equal(forged.searchParams.get('reason'), 'expired');
  const res = await call(s.outsider, 'POST', '/github/connect', {});
  const state = new URL(res.body.url).searchParams.get('state');
  const denied = await callback({ error: 'access_denied', state });
  assert.equal(denied.searchParams.get('reason'), 'denied');
  assert.equal((await call(s.outsider, 'GET', '/github/status')).body.account, null);
  // 연결 완료는 로그인이 필요하고, 위조한 state는 거부한다
  assert.equal((await call(null, 'POST', '/github/connect/complete', { code: 'code-leader', state })).status, 401);
  const badState = await call(s.outsider, 'POST', '/github/connect/complete', { code: 'code-leader', state: 'not-a-token' });
  assert.equal(badState.status, 400);
  assert.equal(badState.body.code, 'github_connect_expired');
});

test('계정 연결: 남이 시작한 연결 링크를 눌러도 내 깃허브 계정이 그 사람 계정에 붙지 않는다', async () => {
  // 공격자(outsider)가 연결을 시작해 깃허브 주소를 팀원(member)에게 보낸다. 팀원이 누르면 팀원의 깃허브 코드로 돌아온다.
  const attackerState = await startConnect(s.outsider);
  const back = await callback({ code: 'code-member', state: attackerState });
  // 돌아오는 것만으로는 아무것도 저장되지 않는다
  assert.equal(back.searchParams.get('github'), 'confirm');
  assert.equal((await call(s.outsider, 'GET', '/github/status')).body.account, null);
  const exchanges = gh.calls.filter((c) => c.url.endsWith('/login/oauth/access_token')).length;
  // 팀원의 화면이 연결을 마치려 해도, 시작한 사람이 다르므로 거부하고 코드를 쓰지 않는다
  const asVictim = await call(s.member, 'POST', '/github/connect/complete', { code: back.searchParams.get('code'), state: back.searchParams.get('state') });
  assert.equal(asVictim.status, 403);
  assert.equal(asVictim.body.code, 'github_connect_mismatch');
  assert.equal(gh.calls.filter((c) => c.url.endsWith('/login/oauth/access_token')).length, exchanges);
  assert.equal((await call(s.outsider, 'GET', '/github/status')).body.account, null);
  const { rows } = await pg.query('select count(*)::int as n from github_accounts where user_id = $1', [s.outsider.id]);
  assert.equal(rows[0].n, 0);
});

test('계정 정보 표는 앱 계정이 직접 읽거나 쓸 수 없다', async () => {
  await pg.query('begin');
  try {
    await pg.query('set local role authenticated');
    await assert.rejects(pg.query('select * from github_accounts'));
  } finally { await pg.query('rollback'); }
});

test('저장소 연결: 팀장·부팀장만, 연결하는 사람이 접근할 수 있고 앱이 설치된 저장소만', async () => {
  const p = s.p;
  assert.equal((await call(s.leader, 'POST', `/projects/${p}/github/repos`, { repo: 'not a repo' })).status, 400);
  // 팀원(계정 연결됨)은 연결할 수 없다
  const byMember = await call(s.member, 'POST', `/projects/${p}/github/repos`, { repo: 'team/app' });
  assert.equal(byMember.status, 400);
  assert.match(byMember.body.message, /팀장 또는 부팀장/);
  // 앱은 설치돼 있지만 팀장이 접근할 수 없는 남의 저장소
  const secret = await call(s.leader, 'POST', `/projects/${p}/github/repos`, { repo: 'other/secret' });
  assert.equal(secret.status, 400);
  assert.equal(secret.body.code, 'github_app_not_installed');
  // 접근은 되지만 앱이 설치되지 않은 저장소: 설치 안내
  const noApp = await call(s.leader, 'POST', `/projects/${p}/github/repos`, { repo: 'team/noapp' });
  assert.equal(noApp.status, 400);
  assert.match(noApp.body.message, /설치돼 있지 않습니다/);
  // 주소 형태로도 받는다
  const ok = await call(s.leader, 'POST', `/projects/${p}/github/repos`, { repo: 'https://github.com/Team/App.git' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  s.repoId = ok.body.id;
  const dup = await call(s.leader, 'POST', `/projects/${p}/github/repos`, { repo: 'team/app' });
  assert.match(dup.body.message, /이미 연결된/);
  const repos = (await call(s.member, 'GET', `/projects/${p}/github/repos`)).body;
  assert.deepEqual(repos.map((r) => r.fullName), ['team/app']);
  assert.deepEqual((await call(s.outsider, 'GET', `/projects/${p}/github/repos`)).body, []); // 팀원이 아니면 보이지 않는다
});

test('PR 읽기: 깃허브 계정을 연결하지 않은 팀원도 설치 토큰으로 본다. 팀원이 아니면 찾을 수 없다', async () => {
  const p = s.p;
  const [newcomer] = [s.outsider];
  assert.equal((await call(newcomer, 'GET', `/projects/${p}/github/repos/${s.repoId}/pulls`)).status, 404);
  const pulls = await call(s.member, 'GET', `/projects/${p}/github/repos/${s.repoId}/pulls`);
  assert.equal(pulls.status, 200, JSON.stringify(pulls.body));
  assert.equal(pulls.body[0].number, 5);
  assert.deepEqual(pulls.body[0].requestedReviewers, ['leader-gh']);
  assert.equal(lastCall((c) => c.url.includes('/pulls?')).auth, 'Bearer ghs_inst77');
  const detail = (await call(s.member, 'GET', `/projects/${p}/github/repos/${s.repoId}/pulls/5`)).body;
  assert.equal(detail.pull.headSha, 'abc123');
  assert.equal(detail.files[0].patch.startsWith('@@'), true);
  assert.equal(detail.comments[0].line, 3);
  assert.deepEqual(detail.reviews.map((r) => r.state), ['COMMENTED']); // 제출 전(PENDING) 리뷰는 빼고
});

test('PR 내용: 본문은 깃허브가 그린 HTML도 함께 받는다(없으면 null)', async () => {
  const repoId = (await call(s.member, 'GET', `/projects/${s.projectId}/github/repos`)).body.find((r) => r.repo === 'app').id;
  const res = await call(s.member, 'GET', `/projects/${s.projectId}/github/repos/${repoId}/pulls/5`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.comments[0].bodyHtml, '<p>이름을 <code>바꿔</code> 주세요</p>');
  assert.equal(res.body.comments[0].body, '이름을 바꿔 주세요');
  assert.equal(res.body.pull.bodyHtml, null);
  assert.equal(res.body.reviews[0].bodyHtml, null);
  // 검사(CI): check run만 읽혀도 합쳐서 보여 준다
  assert.deepEqual(res.body.checks, { state: 'failure', total: 2, passed: 1, failed: [{ name: 'test', url: 'https://ci/2' }], pending: [] });
});

test('검사 결과 합치기: 다시 돌린 검사는 마지막 것, 건너뜀은 통과, 상태(status)는 이름별 최신, 없으면 null', () => {
  assert.equal(summarizeChecks([], []), null);
  const s1 = summarizeChecks([
    { name: 'lint', status: 'completed', conclusion: 'failure' },
    { name: 'lint', status: 'completed', conclusion: 'success' },
    { name: 'docs', status: 'completed', conclusion: 'skipped' },
    { name: 'e2e', status: 'in_progress', conclusion: null },
  ], [{ context: 'ci/old', state: 'success' }, { context: 'ci/old', state: 'failure' }]);
  assert.equal(s1.state, 'pending');
  assert.equal(s1.total, 4);
  assert.equal(s1.passed, 3);
  assert.deepEqual(s1.pending.map((x) => x.name), ['e2e']);
  assert.equal(summarizeChecks([], [{ context: 'x', state: 'error' }]).state, 'failure');
});

test('웹훅 → 알림 내용: 멘션은 코드 안 @·이메일을 빼고, 이미 알림받는 사람과 겹치지 않는다', () => {
  assert.deepEqual(mentionedLogins('@kim 봐 주세요 `@code` mail@x.com\n```\n@block\n```\n(@Lee) @kim'), ['kim', 'Lee']);
  const pr = { number: 3, title: 'T', user: { login: 'author' } };
  const specs = githubNotificationsFor('pull_request_review', { action: 'submitted', sender: { login: 'rev' }, pull_request: pr, review: { state: 'changes_requested', body: '@author @other 고쳐 주세요' } });
  assert.deepEqual(specs.map((x) => [x.event, x.logins]), [['review_submitted', ['author']], ['mention', ['other']]]);
  assert.equal(specs[0].detail, '변경 요청 · @author @other 고쳐 주세요');
  assert.deepEqual(githubNotificationsFor('pull_request', { action: 'opened', sender: { login: 'a' }, pull_request: pr }), []);
  assert.deepEqual(githubNotificationsFor('pull_request', { action: 'review_requested', sender: { login: 'a' }, pull_request: pr, requested_team: { slug: 't' } }), []); // 팀 요청은 사람이 아니라 건너뜀
});

test('지난 리뷰 이후: 두 커밋 사이 바뀐 파일·커밋, 기록이 바뀌었으면 안내, 잘못된 커밋은 거부', async () => {
  const repoId = (await call(s.member, 'GET', `/projects/${s.projectId}/github/repos`)).body.find((r) => r.repo === 'app').id;
  const base = `/projects/${s.projectId}/github/repos/${repoId}/pulls/5`;
  const res = await call(s.member, 'GET', `${base}/compare?base=a1d1111`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 'ahead');
  assert.deepEqual(res.body.commits, [{ sha: 'abc123', message: '리뷰 반영', author: 'member-gh' }]);
  assert.equal(res.body.files[0].patch, '@@ -3 +3,2 @@\n c\n+d');
  const gone = await call(s.member, 'GET', `${base}/compare?base=dead999`);
  assert.equal(gone.status, 404);
  assert.match(gone.body.message, /강제 푸시/);
  assert.equal((await call(s.member, 'GET', `${base}/compare?base=../../x`)).status, 400);
  assert.equal((await call(s.outsider, 'GET', `${base}/compare?base=a1d1111`)).status, 404);
  // 리뷰마다 어느 커밋을 보고 했는지 함께 온다
  assert.ok('commitId' in (await call(s.member, 'GET', base)).body.reviews[0]);
});

test('대화 해결: 해결 여부를 보여 주고, 연결한 계정으로 해결·다시 열기. 다른 PR의 대화는 찾을 수 없다', async () => {
  const repoId = (await call(s.member, 'GET', `/projects/${s.projectId}/github/repos`)).body.find((r) => r.repo === 'app').id;
  const base = `/projects/${s.projectId}/github/repos/${repoId}/pulls/5`;
  let detail = (await call(s.member, 'GET', base)).body;
  assert.deepEqual(detail.comments[0].thread, { id: 'PRRT_1', resolved: false, resolvedBy: null });
  await connect(s.member, 'code-member');
  assert.equal((await call(s.member, 'POST', `${base}/threads/PRRT_1/resolve`, { resolved: true })).status, 204);
  const mutation = lastCall((c) => c.url.endsWith('/graphql') && c.body?.query.includes('resolveReviewThread'));
  assert.match(mutation.auth, /^Bearer gho_member-gh/); // 내 깃허브 이름으로
  detail = (await call(s.member, 'GET', base)).body;
  assert.equal(detail.comments[0].thread.resolved, true);
  assert.equal((await call(s.member, 'POST', `${base}/threads/PRRT_1/resolve`, { resolved: false })).status, 204);
  assert.equal(gh.resolved, false);
  assert.equal((await call(s.member, 'POST', `${base}/threads/PRRT_OTHER/resolve`, { resolved: true })).status, 404);
  assert.equal((await call(s.member, 'POST', `${base}/threads/bad%20id/resolve`, { resolved: true })).status, 400);
  assert.equal((await call(s.member, 'POST', `${base}/threads/PRRT_1/resolve`, { resolved: 'yes' })).status, 400);
  assert.equal((await call(s.outsider, 'POST', `${base}/threads/PRRT_1/resolve`, { resolved: true })).status, 404);
});

test('리뷰 쓰기: 깃허브 계정을 연결한 사람 이름으로. 연결하지 않았으면 연결 안내', async () => {
  const base = `/projects/${s.p}/github/repos/${s.repoId}/pulls/5`;
  // 계정을 연결하지 않은 팀원(팀장이 새로 넣은 사람 대신, 연결을 끊은 팀원으로)
  assert.equal((await call(s.member, 'DELETE', '/github/account')).status, 204);
  const notConnected = await call(s.member, 'POST', `${base}/reviews`, { event: 'COMMENT', body: '좋아요', commitId: 'abc123' });
  assert.equal(notConnected.status, 409);
  assert.equal(notConnected.body.code, 'github_not_connected');

  assert.equal((await call(s.leader, 'POST', `${base}/reviews`, { event: 'REQUEST_CHANGES', body: '  ', commitId: 'abc123' })).status, 400);
  assert.equal((await call(s.leader, 'POST', `${base}/reviews`, { event: 'COMMENT', commitId: 'abc123' })).status, 400);
  const review = await call(s.leader, 'POST', `${base}/reviews`, {
    event: 'COMMENT', body: '', commitId: 'abc123',
    comments: [{ path: 'src/login.ts', line: 4, side: 'RIGHT', body: '여기 확인' }, { path: 'src/login.ts', line: 4, startLine: 3, side: 'RIGHT', body: '두 줄' }],
  });
  assert.equal(review.status, 201, JSON.stringify(review.body));
  const sent = lastCall((c) => c.method === 'POST' && c.url.endsWith('/pulls/5/reviews'));
  assert.match(sent.auth, /^Bearer gho_leader-gh-/);
  assert.equal(sent.body.commit_id, 'abc123');
  assert.deepEqual(sent.body.comments[0], { path: 'src/login.ts', body: '여기 확인', line: 4, side: 'RIGHT' });
  assert.deepEqual(sent.body.comments[1], { path: 'src/login.ts', body: '두 줄', line: 4, side: 'RIGHT', start_line: 3, start_side: 'RIGHT' });

  const reply = await call(s.leader, 'POST', `${base}/comments/900/replies`, { body: '반영했습니다' });
  assert.equal(reply.status, 201);
  assert.equal(lastCall((c) => c.url.endsWith('/comments/900/replies')).body.body, '반영했습니다');
});

test('리뷰 쓰기: 자기 PR 승인은 깃허브가 막고, 한국어로 안내한다', async () => {
  await connect(s.member, 'code-member');
  const res = await call(s.member, 'POST', `/projects/${s.p}/github/repos/${s.repoId}/pulls/5/reviews`, { event: 'APPROVE', commitId: 'abc123' });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /자기 PR/);
});

test('토큰: 곧 만료되면 갱신해서 쓰고, 깃허브가 거부하면 연결을 지우고 다시 연결하라고 한다', async () => {
  await pg.query("update github_accounts set access_expires_at = now() - interval '1 minute' where user_id = $1", [s.leader.id]);
  const before = gh.issued;
  const res = await call(s.leader, 'POST', `/projects/${s.p}/github/repos/${s.repoId}/pulls/5/reviews`, { event: 'APPROVE', commitId: 'abc123' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(gh.issued, before + 1);
  const refreshed = lastCall((c) => c.url.endsWith('/login/oauth/access_token'));
  assert.equal(refreshed.body.grant_type, 'refresh_token');
  const used = lastCall((c) => c.method === 'POST' && c.url.endsWith('/pulls/5/reviews')).auth;
  assert.equal(used, `Bearer gho_leader-gh-${gh.issued}`);
  gh.revoked.add(used);
  const revoked = await call(s.leader, 'POST', `/projects/${s.p}/github/repos/${s.repoId}/pulls/5/reviews`, { event: 'APPROVE', commitId: 'abc123' });
  assert.equal(revoked.status, 409);
  assert.equal(revoked.body.code, 'github_not_connected');
  assert.equal((await call(s.leader, 'GET', '/github/status')).body.account, null);
  await connect(s.leader, 'code-leader');
});

test('웹훅: 서명이 맞을 때만 받고, 연결된 프로젝트의 팀원 화면에 "바뀌었다"를 보낸다', async () => {
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/realtime`);
  const got = [];
  ws.addEventListener('message', (event) => got.push(JSON.parse(event.data)));
  await new Promise((resolve) => ws.addEventListener('open', resolve));
  ws.send(JSON.stringify({ type: 'auth', token: s.member.token }));
  await sleep(300);
  const topic = `github:${s.projectId}`;
  ws.send(JSON.stringify({ type: 'join', topic, ref: 'g' }));
  await sleep(300);
  assert.ok(got.some((m) => m.type === 'joined' && m.topic === topic), JSON.stringify(got));
  const changes = () => got.filter((m) => m.type === 'change' && m.topic === topic).length;
  const before = changes();
  const payload = JSON.stringify({ action: 'opened', repository: { name: 'app', owner: { login: 'Team' } } });
  const send = (signature, event = 'pull_request') => fetch(`${origin}/api/github/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': signature }, body: payload });
  assert.equal((await send('sha256=00')).status, 403);
  const good = `sha256=${createHmac('sha256', 'hook-secret').update(payload).digest('hex')}`;
  assert.equal((await send(good)).status, 204);
  await sleep(300);
  assert.equal(changes(), before + 1);
  assert.equal((await send(good, 'star')).status, 204); // 관계없는 이벤트는 알리지 않는다
  await sleep(200);
  assert.equal(changes(), before + 1);
  // 팀원이 아니면 구독할 수 없다
  const outsiderWs = new WebSocket(`${origin.replace('http', 'ws')}/realtime`);
  const outsiderGot = [];
  outsiderWs.addEventListener('message', (event) => outsiderGot.push(JSON.parse(event.data)));
  await new Promise((resolve) => outsiderWs.addEventListener('open', resolve));
  outsiderWs.send(JSON.stringify({ type: 'auth', token: s.outsider.token }));
  await sleep(300);
  outsiderWs.send(JSON.stringify({ type: 'join', topic, ref: 'o' }));
  await sleep(300);
  assert.ok(outsiderGot.some((m) => m.type === 'error' && m.topic === topic));
  ws.close(); outsiderWs.close();
});

test('웹훅 → 알림 종: 리뷰 요청·답글·멘션을 연결한 팀원에게, 자기가 한 일은 빼고. 읽음 표시', async () => {
  const hook = async (event, body) => {
    const payload = JSON.stringify({ repository: { name: 'app', owner: { login: 'team' } }, pull_request: { number: 5, title: '로그인 화면', user: { login: 'member-gh' } }, ...body });
    const res = await fetch(`${origin}/api/github/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': `sha256=${createHmac('sha256', 'hook-secret').update(payload).digest('hex')}` }, body: payload });
    assert.equal(res.status, 204);
  };
  const githubItems = async (user) => (await call(user, 'GET', '/notifications')).body.items.filter((n) => n.kind === 'github');
  const beforeLeader = (await githubItems(s.leader)).length;
  const beforeMember = (await githubItems(s.member)).length;

  await hook('pull_request', { action: 'review_requested', sender: { login: 'member-gh' }, requested_reviewer: { login: 'Leader-GH' } });
  let leader = await githubItems(s.leader);
  assert.equal(leader.length, beforeLeader + 1);
  assert.equal(leader[0].github.event, 'review_requested');
  assert.equal(leader[0].github.actor, 'member-gh');
  assert.equal(leader[0].github.prNumber, 5);
  assert.equal(leader[0].github.projectId, s.projectId);
  assert.equal(leader[0].title, '로그인 화면');
  assert.equal(leader[0].read, false);

  // 팀장이 단 답글: PR 작성자(팀원)에게. 원래 코멘트도 팀장 것이라 팀장 본인은 받지 않는다
  await hook('pull_request_review_comment', { action: 'created', sender: { login: 'leader-gh' }, comment: { id: 902, body: '고쳤어요?', in_reply_to_id: 900 } });
  const member = await githubItems(s.member);
  assert.equal(member.length, beforeMember + 1);
  assert.equal(member[0].github.event, 'comment');
  assert.equal(member[0].body, '고쳤어요?');
  assert.equal((await githubItems(s.leader)).length, beforeLeader + 1);

  // 리뷰에 딸린 줄 코멘트(답글 아님)는 따로 알리지 않는다
  await hook('pull_request_review_comment', { action: 'created', sender: { login: 'leader-gh' }, comment: { id: 903, body: '여기', in_reply_to_id: null } });
  assert.equal((await githubItems(s.member)).length, beforeMember + 1);

  // 작성자가 자기 PR에 리뷰(코멘트)를 남기며 팀장을 멘션: 팀장에게 멘션 알림
  await hook('pull_request_review', { action: 'submitted', sender: { login: 'member-gh' }, review: { state: 'commented', body: '@leader-gh 다시 봐 주세요 `@nobody`' } });
  leader = await githubItems(s.leader);
  assert.equal(leader.length, beforeLeader + 2);
  assert.equal(leader[0].github.event, 'mention');

  // 팀원이 아니면 받지 않는다
  assert.equal((await githubItems(s.outsider)).length, 0);

  // 읽음 표시: 내 것만
  const res = await call(s.leader, 'POST', '/notifications/read', { items: leader.map((n) => ({ kind: 'github', refId: n.refId })) });
  assert.equal(res.status, 204);
  assert.ok((await githubItems(s.leader)).every((n) => n.read));
  assert.ok((await githubItems(s.member)).some((n) => !n.read));
});

test('팀원 깃허브 아이디: 팀원만, 연결하지 않은 팀원은 login이 null', async () => {
  const res = await call(s.member, 'GET', `/projects/${s.projectId}/github/members`);
  assert.equal(res.status, 200);
  const logins = res.body.map((m) => m.login);
  assert.ok(logins.includes('leader-gh') && logins.includes('member-gh'), JSON.stringify(res.body));
  assert.ok(res.body.every((m) => typeof m.name === 'string' && 'memberId' in m));
  assert.deepEqual((await call(s.outsider, 'GET', `/projects/${s.projectId}/github/members`)).body, []);
});

test('경로·브랜치 이름 검사: ..·빈 조각·역슬래시·제어 문자·포크 브랜치는 거절', () => {
  assert.equal(encodeRepoPath('src/한글 파일.ts'), 'src/%ED%95%9C%EA%B8%80%20%ED%8C%8C%EC%9D%BC.ts');
  assert.equal(encodeRepoPath('a/b?c#d'), 'a/b%3Fc%23d');
  for (const bad of ['', '../x', 'a/../../installation', 'a//b', '/a', 'a/', './a', 'a\\b', 'a\nb', 'x'.repeat(1001)]) assert.equal(encodeRepoPath(bad), null, bad);
  for (const ok of ['main', 'feat/login', 'fix/한글-브랜치', 'release-1.2']) assert.equal(isBranchName(ok), true, ok);
  for (const bad of ['', 'owner:feat', 'a..b', 'a b', '-x', 'x/', 'x.lock', 'a//b', 'a/.hidden', '@', 'a@{1}', 'a~1', 'a^', 'a*', 'a[', 'a\\b']) assert.equal(isBranchName(bad), false, bad);
});

test('주변 코드 펼치기: 이 PR의 바뀐 파일만, head 버전으로, 큰 파일·바이너리·삭제된 파일은 안내', async () => {
  const base = `/projects/${s.p}/github/repos/${s.repoId}/pulls/5/file`;
  const ok = await call(s.member, 'GET', `${base}?path=${encodeURIComponent('src/login.ts')}`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body, { path: 'src/login.ts', sha: 'abc123', text: 'a\nc\nd\ne\nf\ng\n' });
  const read = lastCall((c) => c.url.includes('/contents/'));
  assert.equal(read.auth, 'Bearer ghs_inst77'); // 읽기는 설치 토큰
  assert.equal(new URL(read.url).pathname, '/repos/team/app/contents/src/login.ts');
  // 변경 목록에 없는 파일·경로 조작은 깃허브에 묻기 전에 막는다
  const before = gh.contentReads;
  for (const path of ['README.md', '../../installation/repositories', 'src/../../../../app', '']) {
    const res = await call(s.member, 'GET', `${base}?path=${encodeURIComponent(path)}`);
    assert.ok(res.status === 400 || res.status === 404, `${path} → ${res.status}`);
  }
  assert.equal(gh.contentReads, before);
  assert.equal((await call(s.member, 'GET', `${base}?path=${encodeURIComponent('assets/logo.png')}`)).body.code, 'github_file_binary');
  assert.equal((await call(s.member, 'GET', `${base}?path=${encodeURIComponent('docs/huge.md')}`)).body.code, 'github_file_too_large');
  assert.match((await call(s.member, 'GET', `${base}?path=${encodeURIComponent('old/gone.ts')}`)).body.message, /삭제된 파일/);
  assert.equal((await call(s.outsider, 'GET', `${base}?path=${encodeURIComponent('src/login.ts')}`)).status, 404); // 팀원이 아니면 저장소를 찾을 수 없다
});

test('브랜치 목록: 팀원만, 기본 브랜치를 맨 앞에', async () => {
  const res = await call(s.member, 'GET', `/projects/${s.p}/github/repos/${s.repoId}/branches`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.defaultBranch, 'main');
  assert.deepEqual(res.body.branches.map((b) => b.name), ['main', 'docs', 'feat/login']);
  assert.equal(res.body.branches[0].protected, true);
  assert.equal((await call(s.outsider, 'GET', `/projects/${s.p}/github/repos/${s.repoId}/branches`)).status, 404);
});

test('PR 만들기: 내 깃허브 계정으로, 리뷰어는 팀원만, 잘못된 브랜치·중복·종료된 프로젝트는 거절', async () => {
  const path = `/projects/${s.p}/github/repos/${s.repoId}/pulls`;
  const make = (user, body) => call(user, 'POST', path, { title: '새 기능', body: '설명', head: 'docs', base: 'main', ...body });
  // 입력 검사(깃허브에 묻기 전)
  assert.equal((await make(s.member, { head: 'other:docs' })).status, 400);
  assert.equal((await make(s.member, { head: 'main' })).status, 400);
  assert.equal((await make(s.member, { title: '   ' })).status, 400);
  const outside = await make(s.member, { reviewers: ['stranger-gh'] });
  assert.equal(outside.status, 400);
  assert.match(outside.body.message, /팀원 중 깃허브 계정을 연결한 사람만/);
  assert.equal(gh.createdPull, undefined); // 아무것도 만들지 않았다
  assert.equal((await make(s.outsider, {})).status, 404); // 팀원이 아니면 저장소를 찾을 수 없다
  // 만들기 + 리뷰어(대소문자 달라도 팀원 표기로)
  const created = await make(s.member, { reviewers: ['Leader-GH'], draft: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body, { number: 6, htmlUrl: 'https://github.com/team/app/pull/6', reviewerError: null });
  assert.deepEqual(gh.createdPull, { title: '새 기능', body: '설명', head: 'docs', base: 'main', draft: true, by: 'member-gh' });
  assert.match(lastCall((c) => c.method === 'POST' && c.url.endsWith('/repos/team/app/pulls')).auth, /^Bearer gho_member-gh/);
  assert.deepEqual(gh.reviewerCalls.at(-1), { method: 'POST', number: 6, reviewers: ['leader-gh'], by: 'member-gh' });
  // 깃허브가 거절한 경우의 안내
  const dup = await make(s.member, { head: 'feat/login' });
  assert.equal(dup.body.code, 'github_pull_exists');
  assert.match((await make(s.member, { head: 'ghost' })).body.message, /브랜치를 찾을 수 없습니다/);
  // 종료된 프로젝트
  await pg.query("update projects set status = 'done' where id = $1", [s.projectId]);
  try {
    const done = await make(s.member, { head: 'docs' });
    assert.equal(done.status, 400);
    assert.match(done.body.message, /진행 중인 프로젝트/);
  } finally { await pg.query("update projects set status = 'active' where id = $1", [s.projectId]); }
});

test('리뷰어 바꾸기: 추가는 팀원만, 빼기·추가를 내 계정으로, PR 작성자는 안내', async () => {
  const path = `/projects/${s.p}/github/repos/${s.repoId}/pulls/5/reviewers`;
  assert.equal((await call(s.leader, 'POST', path, {})).status, 400);
  assert.match((await call(s.leader, 'POST', path, { add: ['stranger-gh'] })).body.message, /팀원 중/);
  assert.equal((await call(s.leader, 'POST', path, { remove: ['bad name!'] })).status, 400);
  assert.equal((await call(s.outsider, 'POST', path, { add: ['leader-gh'] })).status, 404);
  gh.reviewerCalls = [];
  assert.equal((await call(s.leader, 'POST', path, { remove: ['leader-gh'] })).status, 204);
  assert.deepEqual(gh.reviewerCalls, [{ method: 'DELETE', number: 5, reviewers: ['leader-gh'], by: 'leader-gh' }]);
  const author = await call(s.leader, 'POST', path, { add: ['member-gh'] });
  assert.equal(author.status, 400);
  assert.match(author.body.message, /PR을 만든 사람/);
});

test('저장소 연결 해제: 팀장·부팀장만', async () => {
  const path = `/projects/${s.p}/github/repos/${s.repoId}`;
  assert.equal((await call(s.member, 'DELETE', path)).status, 400);
  assert.equal((await call(s.outsider, 'DELETE', path)).status, 404);
  assert.equal((await call(s.leader, 'DELETE', path)).status, 204);
  assert.deepEqual((await call(s.member, 'GET', `/projects/${s.p}/github/repos`)).body, []);
});

test('설정이 없으면 기능이 꺼져 있다고 알린다', async () => {
  const { pg: pg2, db } = await createTestDb();
  const other = await startApp(db);
  try {
    const t = await setupProject(other.api, pg2);
    assert.deepEqual((await other.api(t.leader.token, 'GET', '/github/status')).body, { enabled: false, installUrl: null, account: null });
    const res = await other.api(t.leader.token, 'POST', '/github/connect', {});
    assert.equal(res.status, 503);
    assert.match(res.body.message, /설정되지 않았습니다/);
  } finally { await other.app.close(); await pg2.close(); }
});
