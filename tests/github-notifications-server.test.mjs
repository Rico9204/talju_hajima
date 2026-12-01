// 코드 리뷰 알림의 DB 규칙: 웹훅용 함수(서버 전용)는 연결한 프로젝트의 팀원 중 깃허브 아이디가 맞는 사람에게만, 자기가 한 일은 빼고 넣는다. 읽기는 본인 것만(팀에서 빠지면 안 보임), 읽음은 mark_notifications_read로.
// node tests/github-notifications-server.test.mjs <directory containing @electric-sql/pglite>
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(resolve(process.argv[2] || '.', 'package.json'));
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; create schema storage;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function auth.role() returns text language sql stable as $$select case when auth.uid() is null then 'anon' else 'authenticated' end$$;
grant usage on schema auth,storage to authenticated,anon;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create function storage.extension(text) returns text language sql as $$select substring($1 from '\\.([^.\\/]+)$')$$;
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated;
alter default privileges in schema public grant select,insert,update,delete on tables to authenticated;
alter default privileges in schema public grant usage on sequences to authenticated;
create publication supabase_realtime;
create schema realtime;
create table realtime.messages(id bigint generated always as identity primary key,extension text,topic text);
alter table realtime.messages enable row level security;
create function realtime.topic() returns text language sql stable as $$select ''$$;
grant usage on schema realtime to authenticated;
`);
await db.exec('set check_function_bodies = off');
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
  .replace('create extension if not exists pgcrypto;', '')
  .replace(/^alter publication .*;\r?$/gm, '');
await db.exec(schema);

const ids = [0, 1, 2, 3, 4].map((n) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`); // 0 팀장, 1 부팀장, 2 팀원, 3 외부인, 4 다른 프로젝트 팀장
for (const id of ids) await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{\"display_name\":\"사용자\"}')", [id, `${id}@example.test`]);
let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
const rejects = (fn, pattern) => assert.rejects(fn, pattern);
const rpc = async (i, sql, params) => { await login(i); return (await db.query(sql, params)).rows; };

// 프로젝트 둘(p1: 0 팀장·1 부팀장·2 팀원, p2: 4 팀장)과 종료된 프로젝트 하나(p3: 0 팀장). 서버 권한으로 바로 넣는다.
await db.exec('reset role');
await db.query("insert into projects(id,name,org,period,status,approval_status) values ('p1','팀','학교','학기','active','approved'),('p2','남의 팀','학교','학기','active','approved'),('p3','끝난 팀','학교','학기','done','approved')");
async function addMember(project, i, leader = false, vice = false) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); // members.user_id는 트리거가 auth.uid()로 채운다
  await db.query("insert into members(project_id,name,role,major,student,avatar,color,is_leader,is_vice_leader) values ($1,'이름','역할','전공','1','A','#000',$2,$3)", [project, leader, vice]);
}
await addMember('p1', 0, true); await addMember('p1', 1); await addMember('p1', 2); await addMember('p2', 4, true); await addMember('p3', 0, true);
// 부팀장 표시는 set_vice_leader 같은 함수로만 바뀐다(직접 수정 차단 트리거). 서버 권한으로 그 허용 설정을 켜고 바꾼다.
await db.query("select set_config('app.allow_vice_leader_change','true',false)");
await db.query("update members set is_vice_leader = true where project_id = 'p1' and user_id = $1", [ids[1]]);
await db.query("select set_config('app.allow_vice_leader_change','',false)");

// p1에 team/app, p2에도 같은 저장소를 연결한다. 깃허브 계정: 0=lead-gh, 2=member-gh, 3=outsider-gh(팀원 아님), 4=other-gh(p2 팀장)
await rpc(0, "select link_project_github_repo('p1','team','app',77)");
await rpc(4, "select link_project_github_repo('p2','team','app',77)");
for (const [i, login] of [[0, 'lead-gh'], [2, 'Member-GH'], [3, 'outsider-gh'], [4, 'other-gh']]) await rpc(i, `select save_my_github_account(${1000 + i},'${login}','v1:enc',null,null,null)`);
const add = async (event, actor, logins, detail = null) => {
  await db.exec('reset role');
  return (await db.query('select add_github_notifications($1,$2,$3,$4,$5,$6,$7,$8) as ids', ['TEAM', 'App', 12, event, actor, '로그인 버튼 추가', detail, logins])).rows[0].ids;
};
const mine = async (i) => (await rpc(i, 'select id, project_id, event, actor_login, pr_number, read_at from github_notifications order by id'));

await check('웹훅용 알림 함수: 서버 권한 전용', async () => {
  await rejects(rpc(0, "select add_github_notifications('team','app',1,'comment','x','t',null,array['lead-gh'])"), /permission denied/);
  await db.exec('reset role');
  await rejects(db.query("select add_github_notifications('team','app',1,'bogus','x','t',null,array['lead-gh'])"), /알림 종류/);
});

await check('받는 사람: 연결한 프로젝트 팀원 중 아이디가 맞는 사람만(대소문자 무시), 자기가 한 일은 빼고', async () => {
  const ids = await add('review_requested', 'lead-gh', ['member-gh', 'outsider-gh', 'lead-gh', 'other-gh']);
  assert.deepEqual([...ids].sort(), [ids_of(2), ids_of(4)].sort()); // 3은 팀원이 아니고, 0은 요청한 본인
  assert.deepEqual((await mine(2)).map((r) => [r.project_id, r.event, r.actor_login, r.pr_number]), [['p1', 'review_requested', 'lead-gh', 12]]);
  assert.deepEqual((await mine(4)).map((r) => r.project_id), ['p2']); // 같은 저장소를 연결한 다른 프로젝트 팀원
  assert.equal((await mine(0)).length, 0);
  assert.equal((await mine(3)).length, 0);
  assert.deepEqual(await add('comment', 'member-gh', ['nobody']), []);
});
function ids_of(i) { return ids[i]; }

await check('읽기는 본인 것만, 직접 쓰기 불가, 읽음은 mark_notifications_read(남의 것은 건드리지 못함)', async () => {
  await add('review_submitted', 'member-gh', ['lead-gh'], '변경 요청 · 고쳐 주세요');
  const [own] = await mine(0);
  const [other] = await mine(2);
  await login(0);
  await rejects(db.query("insert into github_notifications(user_id,project_id,repo_id,pr_number,event,actor_login,title) values ($1,'p1',1,1,'comment','x','t')", [ids[0]]), /permission denied/);
  await rejects(db.query('update github_notifications set read_at = now()'), /permission denied/);
  await rpc(0, "select mark_notifications_read(array['github','github']::text[], array[$1::bigint, $2::bigint])", [own.id, other.id]);
  assert.notEqual((await mine(0))[0].read_at, null);
  assert.equal((await mine(2))[0].read_at, null); // 남의 알림은 그대로
  await rejects(rpc(0, "select mark_notifications_read(array['nope']::text[], array[1::bigint])"), /알림 종류/);
});

await check('팀에서 빠지면 그 프로젝트 알림은 보이지 않는다', async () => {
  await db.exec('reset role');
  await db.query("delete from members where project_id = 'p1' and user_id = $1", [ids[2]]);
  assert.equal((await mine(2)).length, 0);
});

await check('팀원 깃허브 아이디: 같은 프로젝트 팀원만 보고, 연결하지 않은 팀원은 login이 비어 있다', async () => {
  const rows = await rpc(0, "select name, login from project_github_members('p1')");
  assert.deepEqual(rows.map((r) => r.login).sort((a, b) => String(a).localeCompare(String(b))), ['lead-gh', null]); // 1(부팀장)은 미연결, 2는 앞에서 팀을 나갔다
  assert.equal((await rpc(3, "select * from project_github_members('p1')")).length, 0); // 팀원이 아니면 빈 목록
  assert.equal((await rpc(4, "select * from project_github_members('p1')")).length, 0);
});

await db.exec('reset role');
await db.exec(readFileSync(new URL('../supabase/migrations/2612011000_github_members.sql', import.meta.url), 'utf8'));
await db.exec('reset role');
await db.exec(readFileSync(new URL('../supabase/migrations/2611271600_github_notifications.sql', import.meta.url), 'utf8'));
assert.ok((await db.query('select count(*)::int as n from github_notifications')).rows[0].n >= 3);
console.log(`github notifications: ${count} checks passed`);
