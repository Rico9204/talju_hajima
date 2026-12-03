// node tests/task-helpers-server.test.mjs <directory containing @electric-sql/pglite>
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
await db.exec(readFileSync(new URL('../supabase/migrations/2612031300_task_helpers_files.sql', import.meta.url), 'utf8')); // 이미 적용된 스키마 위에서도 안전

// 0 팀장, 1 담당자, 2 팀원, 3 다른 팀원, 4 다른 프로젝트 팀원, 5 외부인
const ids = [0, 1, 2, 3, 4, 5].map((n) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`);
for (const id of ids) await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{\"display_name\":\"사용자\"}')", [id, `${id}@example.test`]);
await db.query("insert into projects(id,name,org,period,status) values('p','P','o','p','active'),('q','Q','o','p','active')");
await db.exec('set session_replication_role = replica');
const roles = [['p', 0, true], ['p', 1, false], ['p', 2, false], ['p', 3, false], ['q', 4, false]];
const memberIds = {};
for (const [project, i, leader] of roles) {
  const row = (await db.query("insert into members(project_id,name,avatar,role,major,student,color,is_leader,is_vice_leader) values($1,$2,'A','member','m','s','#2563eb',$3,false) returning id", [project, `사용자${i}`, leader])).rows[0];
  await db.query('update members set user_id=$1, is_leader=$3 where id=$2', [ids[i], row.id, leader]);
  memberIds[`${project}${i}`] = row.id;
}
const [L, A, M, M2, Q] = [memberIds.p0, memberIds.p1, memberIds.p2, memberIds.p3, memberIds.q4];
const task = (await db.query("insert into tasks(project_id,title,assignee,avatar,priority,due,status,color) values('p','보고서','x','x','mid','','todo','#000') returning id")).rows[0].id;
await db.query('insert into task_assignees(task_id,member_id) values($1,$2)', [task, A]);
const file = (await db.query("insert into files(project_id,name,type,uploader,avatar,size) values('p','보고서.docx','doc','x','x','1KB') returning id")).rows[0].id;
const qFile = (await db.query("insert into files(project_id,name,type,uploader,avatar,size) values('q','남의 파일','doc','x','x','1KB') returning id")).rows[0].id;
await db.exec('set session_replication_role = origin');
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
const helper = async (i, member, active) => { await login(i); await db.query('select set_task_helper($1,$2,$3)', [task, member, active]); };
const link = async (i, f, active) => { await login(i); await db.query('select set_task_file($1,$2,$3)', [task, f, active]); };
const helpers = async () => { await login(0); return (await db.query('select member_id from task_helpers where task_id=$1 order by created_at, member_id', [task])).rows.map((r) => r.member_id); };
const files = async (i = 0) => { await login(i); return (await db.query('select file_id from task_files where task_id=$1', [task])).rows.map((r) => Number(r.file_id)); };
const rejects = (promise, pattern) => assert.rejects(promise, pattern);
let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }

await check('본인 신청, 담당자·팀장의 지정으로 도우미가 된다', async () => {
  await helper(2, M, true); // 본인
  await helper(1, M2, true); // 담당자가 지정
  assert.deepEqual((await helpers()).sort(), [M, M2].sort());
  await helper(2, M, true); // 두 번 신청해도 한 번
  assert.equal((await helpers()).length, 2);
});
await check('남을 도우미로 넣는 것은 팀장·담당자만, 담당자·다른 프로젝트·외부인은 거부', async () => {
  await helper(0, M2, false);
  await rejects(helper(2, M2, true), /팀장·부팀장이나 과제 담당자/);
  await rejects(helper(0, A, true), /이미 이 과제의 담당자/);
  await rejects(helper(0, Q, true), /팀원을 찾을 수 없/);
  await rejects(helper(4, Q, true), /과제를 찾을 수 없/);
  await rejects(helper(5, M, true), /과제를 찾을 수 없/);
});
await check('도우미는 권한이 늘지 않는다(과제 수정·세부 업무 불가)', async () => {
  await login(2);
  await db.query("update tasks set title='고침' where id=$1", [task]);
  await login(0);
  assert.equal((await db.query('select title from tasks where id=$1', [task])).rows[0].title, '보고서');
  await login(2);
  await rejects(db.query("insert into task_checklist_items(task_id,text) values($1,'몰래')", [task]), /row-level security/);
});
await check('빼기: 본인·담당자·팀장만', async () => {
  await helper(0, M2, true);
  await rejects(helper(2, M2, false), /도우미 본인만/);
  await helper(3, M2, false); // 본인
  await helper(1, M, false); // 담당자
  assert.deepEqual(await helpers(), []);
});
await check('파일 연결: 담당자·도우미·팀장만, 같은 프로젝트 파일만', async () => {
  await rejects(link(2, file, true), /담당자, 도우미만/);
  await helper(2, M, true);
  await link(2, file, true);
  assert.deepEqual(await files(3), [Number(file)]); // 팀원 모두 볼 수 있다
  assert.deepEqual(await files(4), []); // 다른 프로젝트는 못 본다
  await rejects(link(1, qFile, true), /파일을 찾을 수 없/);
  await link(1, file, false);
  assert.deepEqual(await files(), []);
});
await check('직접 쓰기는 막혀 있고, 담당자가 된 도우미는 도우미 목록에서 빠진다', async () => {
  await login(2);
  await rejects(db.query('insert into task_helpers(task_id,member_id) values($1,$2)', [task, M2]), /permission denied/);
  await rejects(db.query('insert into task_files(task_id,file_id) values($1,$2)', [task, file]), /permission denied/);
  await login(0);
  await db.query('insert into task_assignees(task_id,member_id) values($1,$2)', [task, M]);
  assert.deepEqual(await helpers(), []);
});
await check('종료된 프로젝트에서는 바꿀 수 없다', async () => {
  await db.exec('reset role');
  await db.query("update projects set status='done' where id='p'");
  await rejects(helper(3, M2, true), /종료된 프로젝트/);
  await rejects(link(0, file, true), /종료된 프로젝트/);
});
console.log(`\n${count} passed`);
await db.close?.();
