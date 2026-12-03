// node tests/task-start-date-server.test.mjs <directory containing @electric-sql/pglite>
// 과제 시작일(tasks.start_date)의 권한 규칙. 과제에 연결한 파일(task_files·set_task_file)은 task-helpers-server.test.mjs가 확인한다.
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
await db.exec(readFileSync(new URL('../supabase/migrations/2612032030_task_start_date.sql', import.meta.url), 'utf8'));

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
const task = Number((await one("insert into public.tasks(project_id,title,assignee,avatar,priority,due,status,color) values('p1','과제','m','a','mid','','todo','#000') returning id")).id);
await db.query('insert into public.task_assignees(task_id,member_id) values($1,$2)', [task, leaderMember]);

let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
async function owner() { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub','',false)"); }

await check('시작일은 팀장·담당자가 저장하고 팀원에게 보인다', async () => {
  const start = async () => (await one('select start_date::text as d from public.tasks where id=$1', [task])).d;
  await login(0);
  await db.query("update public.tasks set start_date='2026-12-01' where id=$1", [task]);
  await login(1);
  assert.equal(await start(), '2026-12-01');
  await db.query("update public.tasks set start_date='2027-01-01' where id=$1", [task]); // 팀장도 담당자도 아니면 바뀌지 않는다
  assert.equal(await start(), '2026-12-01');
});

await check('팀원이 만든 과제(본인이 담당자)는 그 팀원이 시작일을 넣을 수 있다', async () => {
  await owner();
  const member1 = (await one('select id from public.members where project_id=$1 and is_leader=false', ['p1'])).id;
  const mine = Number((await one("insert into public.tasks(project_id,title,assignee,avatar,priority,due,status,color) values('p1','내 과제','m','a','mid','','todo','#000') returning id")).id);
  await db.query('insert into public.task_assignees(task_id,member_id) values($1,$2)', [mine, member1]);
  await login(1);
  await db.query("update public.tasks set start_date='2026-12-02' where id=$1", [mine]);
  assert.equal((await one('select start_date::text as d from public.tasks where id=$1', [mine])).d, '2026-12-02');
  await login(2); // 외부인은 보이지도 않는다
  assert.equal(await one('select start_date from public.tasks where id=$1', [mine]), undefined);
});

console.log(`\n${count}개 확인 완료`);
