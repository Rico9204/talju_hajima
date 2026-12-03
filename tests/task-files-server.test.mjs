// node tests/task-files-server.test.mjs <directory containing @electric-sql/pglite>
// 과제 시작일(tasks.start_date)과 과제에 연결한 파일(task_files, DB 함수 update_task_files)의 권한 규칙.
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
// 마이그레이션 단독 파일도 이미 적용된 스키마 위에서 안전해야 한다.
await db.exec(readFileSync(new URL('../supabase/migrations/2612032030_task_start_date_files.sql', import.meta.url), 'utf8'));

const ids = [0, 1, 2].map((n) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`); // 0 팀장, 1 담당자가 아닌 팀원, 2 외부인
for (const id of ids) await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{\"display_name\":\"사용자\"}')", [id, `${id}@example.test`]);
await db.query("insert into public.projects(id,name,org,period,status) values('p1','우리','o','p','active'),('p2','남','o','p','active')");
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const addMember = async (project, i, leader) => {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); // user_id는 트리거가 로그인한 사람으로 채운다
  return (await one("insert into public.members(project_id,name,role,major,student,avatar,color,is_leader) values($1,'m','r','m','s','a','#000',$2) returning id", [project, leader])).id;
};
const leaderMember = await addMember('p1', 0, true);
await addMember('p1', 1, false);
await addMember('p2', 2, true);
await db.query("select set_config('request.jwt.claim.sub','',false)");
const addFile = async (project, name) => Number((await one("insert into public.files(project_id,name,type,uploader,avatar,size) values($1,$2,'doc','u','a','1KB') returning id", [project, name])).id);
const a = await addFile('p1', 'a.txt'), b = await addFile('p1', 'b.txt'), other = await addFile('p2', '남의 파일.txt');
const task = Number((await one("insert into public.tasks(project_id,title,assignee,avatar,priority,due,status,color) values('p1','과제','m','a','mid','','todo','#000') returning id")).id);
await db.query('insert into public.task_assignees(task_id,member_id) values($1,$2)', [task, leaderMember]);

let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
async function owner() { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); }
const change = (add, remove = [], taskId = task) => db.query('select public.update_task_files($1,$2::bigint[],$3::bigint[])', [taskId, add, remove]);
const linked = async () => (await db.query('select file_id from public.task_files where task_id=$1 order by file_id', [task])).rows.map((r) => Number(r.file_id));

await check('담당자가 아닌 팀원도 연결하고, 바꾼 것만 반영된다', async () => {
  await login(1);
  await change([a]);
  await login(0);
  await change([b, b]); // 먼저 넣은 a는 그대로, 같은 파일을 두 번 보내도 한 번만
  assert.deepEqual(await linked(), [a, b]);
  await login(1);
  await change([b], [a]);
  assert.deepEqual(await linked(), [b]);
});

await check('다른 프로젝트의 파일은 연결할 수 없고, 거절되면 아무것도 바뀌지 않는다', async () => {
  await login(1);
  await assert.rejects(change([a, other], [b]), /이 프로젝트의 파일만/);
  assert.deepEqual(await linked(), [b]);
});

await check('외부인은 보지도 바꾸지도 못한다', async () => {
  await login(2);
  assert.deepEqual(await linked(), []);
  await assert.rejects(change([other]), /권한이 없습니다/);
  await assert.rejects(change([], [b]), /권한이 없습니다/);
  await assert.rejects(change([a], [], 999999), /권한이 없습니다/);
});

await check('표에 직접 쓰거나 로그인 없이 함수를 부를 수 없다', async () => {
  await login(1);
  await assert.rejects(db.query('insert into public.task_files(task_id,file_id) values($1,$2)', [task, a]), /permission denied/);
  await assert.rejects(db.query('delete from public.task_files where task_id=$1', [task]), /permission denied/);
  await owner();
  await db.exec('set role anon');
  await assert.rejects(change([a]), /permission denied/);
});

await check('승인 전 프로젝트에서는 연결할 수 없다', async () => {
  await owner();
  await db.query("update public.projects set approval_status='pending' where id='p1'");
  await login(1);
  await assert.rejects(change([a]), /관리자 승인/);
  await owner();
  await db.query("update public.projects set approval_status='approved' where id='p1'");
});

await check('시작일은 팀장·담당자가 저장하고 팀원에게 보인다', async () => {
  const start = async () => (await one('select start_date::text as d from public.tasks where id=$1', [task])).d;
  await login(0);
  await db.query("update public.tasks set start_date='2026-12-01' where id=$1", [task]);
  await login(1);
  assert.equal(await start(), '2026-12-01');
  await db.query("update public.tasks set start_date='2027-01-01' where id=$1", [task]); // 팀장도 담당자도 아니면 바뀌지 않는다
  assert.equal(await start(), '2026-12-01');
});

await check('파일이나 과제를 지우면 연결도 지워진다', async () => {
  await login(1);
  await change([a]);
  await owner();
  await db.query('delete from public.files where id=$1', [a]);
  assert.deepEqual(await linked(), [b]);
  await db.query('delete from public.tasks where id=$1', [task]);
  assert.deepEqual(await linked(), []);
});

console.log(`\n${count}개 확인 완료`);
