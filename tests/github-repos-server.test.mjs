// 깃허브 연동(코드 리뷰)의 DB 규칙: 저장소 연결·해제 권한, 연결 목록 읽기(팀원만), 계정 토큰 표(본인 것만, 함수로만), 웹훅용 함수(서버 전용), 실시간 채널.
// node tests/github-repos-server.test.mjs <directory containing @electric-sql/pglite>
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
const link = (i, project, owner, repo, inst = 77) => rpc(i, 'select link_project_github_repo($1,$2,$3,$4) as id', [project, owner, repo, inst]);

let repoId;
await check('저장소 연결: 팀장·부팀장만, 진행 중인 프로젝트만, 같은 저장소는 한 번(대소문자 무시), 5개까지', async () => {
  await rejects(link(2, 'p1', 'team', 'app'), /팀장 또는 부팀장/);
  await rejects(link(3, 'p1', 'team', 'app'), /팀장 또는 부팀장/);
  await rejects(link(4, 'p1', 'team', 'app'), /팀장 또는 부팀장/); // 다른 프로젝트 팀장
  await rejects(link(0, 'p3', 'team', 'app'), /진행 중인 프로젝트/);
  await rejects(link(0, 'p1', 'bad owner', 'app'), /check constraint|violates/);
  repoId = (await link(0, 'p1', 'team', 'app'))[0].id;
  await rejects(link(1, 'p1', 'Team', 'App'), /이미 연결된/);
  for (const name of ['a', 'b', 'c', 'd']) await link(1, 'p1', 'team', name);
  await rejects(link(0, 'p1', 'team', 'e'), /5개까지/);
  await link(4, 'p2', 'team', 'app'); // 다른 프로젝트는 같은 저장소를 따로 연결할 수 있다
});

await check('연결 목록: 그 프로젝트 팀원만 읽고, 직접 쓰거나 지울 수 없다', async () => {
  for (const i of [0, 1, 2]) { await login(i); assert.equal((await db.query("select * from project_github_repos where project_id='p1'")).rows.length, 5); }
  await login(3); assert.equal((await db.query('select * from project_github_repos')).rows.length, 0);
  await login(4); assert.deepEqual((await db.query('select project_id from project_github_repos')).rows.map((r) => r.project_id), ['p2']);
  await login(0);
  await rejects(db.query("insert into project_github_repos(project_id,owner,repo,installation_id) values ('p1','x','y',1)"), /permission denied/);
  await rejects(db.query('update project_github_repos set installation_id = 1'), /permission denied/);
  await rejects(db.query('delete from project_github_repos'), /permission denied/);
});

await check('연결 해제: 팀장·부팀장만', async () => {
  await rejects(rpc(2, 'select unlink_project_github_repo($1)', [repoId]), /팀장 또는 부팀장/);
  await rejects(rpc(4, 'select unlink_project_github_repo($1)', [repoId]), /팀장 또는 부팀장/);
  await rejects(rpc(1, 'select unlink_project_github_repo(999999)'), /찾을 수 없/);
  await rpc(1, 'select unlink_project_github_repo($1)', [repoId]);
  await login(2); assert.equal((await db.query("select * from project_github_repos where project_id='p1' and repo='app'")).rows.length, 0);
});

await check('깃허브 계정: 표는 직접 읽거나 쓸 수 없고, 함수로 본인 것만 저장·조회·삭제한다', async () => {
  await rpc(2, "select save_my_github_account(1002,'member-gh','v1:enc',now() + interval '8 hours','v1:ref',null)");
  await rpc(3, "select save_my_github_account(1003,'outsider-gh','v1:enc3',null,null,null)");
  await rpc(2, "select save_my_github_account(1002,'member-gh2','v1:enc2',null,null,null)"); // 다시 연결하면 덮어쓴다
  assert.deepEqual((await rpc(2, 'select login, access_token_enc from my_github_account()')).map((r) => [r.login, r.access_token_enc]), [['member-gh2', 'v1:enc2']]);
  assert.deepEqual((await rpc(3, 'select login from my_github_account()')).map((r) => r.login), ['outsider-gh']);
  assert.equal((await rpc(0, 'select * from my_github_account()')).length, 0);
  await login(2);
  await rejects(db.query('select * from github_accounts'), /permission denied/);
  await rejects(db.query("update github_accounts set login = 'x'"), /permission denied/);
  await rejects(rpc(2, "select save_my_github_account(null,'x','v1:a',null,null,null)"), /올바르지 않습니다/);
  await rpc(2, 'select delete_my_github_account()');
  assert.equal((await rpc(2, 'select * from my_github_account()')).length, 0);
  assert.equal((await rpc(3, 'select * from my_github_account()')).length, 1); // 남의 것은 그대로
});

await check('웹훅용 함수는 서버 권한 전용이고, 저장소를 연결한 프로젝트를 모두 찾는다', async () => {
  await rejects(rpc(0, "select github_repo_project_ids('team','b')"), /permission denied/);
  await db.exec('reset role');
  assert.deepEqual((await db.query("select github_repo_project_ids('TEAM','App') as ids")).rows[0].ids, ['p2']);
  assert.deepEqual((await db.query("select github_repo_project_ids('team','b') as ids")).rows[0].ids, ['p1']);
  assert.deepEqual((await db.query("select github_repo_project_ids('nobody','x') as ids")).rows[0].ids, []);
});

await check('실시간 채널 github:<프로젝트>는 그 프로젝트 팀원만 구독한다', async () => {
  assert.equal((await rpc(2, "select can_access_project_realtime_topic('github:p1') as ok"))[0].ok, true);
  assert.equal((await rpc(3, "select can_access_project_realtime_topic('github:p1') as ok"))[0].ok, false);
  assert.equal((await rpc(4, "select can_access_project_realtime_topic('github:p1') as ok"))[0].ok, false);
  assert.equal((await rpc(2, "select can_access_project_realtime_topic('tasks:p1') as ok"))[0].ok, true); // 기존 채널은 그대로
});

await check('PR 만들기·리뷰어 바꾸기 확인: 진행 중인 프로젝트의 팀원만(팀장 아닌 팀원도 된다)', async () => {
  for (const i of [0, 1, 2]) await rpc(i, "select assert_project_github_writable('p1')");
  await rejects(rpc(3, "select assert_project_github_writable('p1')"), /팀원만/);
  await rejects(rpc(4, "select assert_project_github_writable('p1')"), /팀원만/); // 다른 프로젝트 팀장
  await rejects(rpc(0, "select assert_project_github_writable('p3')"), /진행 중인 프로젝트/); // 종료된 프로젝트
  await rejects(rpc(0, "select assert_project_github_writable('nope')"), /팀원만/);
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub','',false)");
  await db.exec('set role anon');
  await rejects(db.query("select assert_project_github_writable('p1')"), /permission denied/);
  await db.exec('reset role');
});

// 마이그레이션 단독 파일도 이미 적용된 스키마 위에서 다시 실행해도 안전해야 한다.
await db.exec('reset role');
await db.exec(readFileSync(new URL('../supabase/migrations/2611271400_github_code_review.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../supabase/migrations/2612011730_github_write_check.sql', import.meta.url), 'utf8'));
assert.equal((await db.query("select count(*)::int as n from project_github_repos where project_id='p1'")).rows[0].n, 4);
console.log(`github code review: ${count} checks passed`);
