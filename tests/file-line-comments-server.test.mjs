// node tests/file-line-comments-server.test.mjs <directory containing @electric-sql/pglite>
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
await db.exec(readFileSync(new URL('../supabase/migrations/2612031400_file_line_comments.sql', import.meta.url), 'utf8')); // 이미 적용된 스키마 위에서도 안전

// 0 팀원, 1 다른 팀원, 2 외부인
const ids = [0, 1, 2].map((n) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`);
for (const id of ids) await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{\"display_name\":\"사용자\"}')", [id, `${id}@example.test`]);
await db.query("insert into projects(id,name,org,period,status) values('p','P','o','p','active')");
await db.exec('set session_replication_role = replica');
for (const i of [0, 1]) {
  const row = (await db.query("insert into members(project_id,name,avatar,role,major,student,color) values('p',$1,'A','member','m','s','#2563eb') returning id", [`사용자${i}`])).rows[0];
  await db.query('update members set user_id=$1 where id=$2', [ids[i], row.id]);
}
const file = (await db.query("insert into files(project_id,name,type,uploader,avatar,size) values('p','main.py','doc','x','x','1KB') returning id")).rows[0].id;
const other = (await db.query("insert into files(project_id,name,type,uploader,avatar,size) values('p','util.py','doc','x','x','1KB') returning id")).rows[0].id;
const v1 = (await db.query("insert into file_versions(file_id,version,uploaded_by,size) values($1,'v1','x','1KB') returning id", [file])).rows[0].id;
const otherV = (await db.query("insert into file_versions(file_id,version,uploaded_by,size) values($1,'v1','x','1KB') returning id", [other])).rows[0].id;
await db.exec('set session_replication_role = origin');
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
const comment = async (i, version, start, end, text = '여기 변수 이름') => {
  await login(i);
  return (await db.query("insert into file_comments(file_id,author,avatar,text,version_id,line_start,line_end,resolved) values($1,'가짜','가',$2,$3,$4,$5,true) returning id, author, resolved, line_start, line_end", [file, text, version, start, end])).rows[0];
};
const rejects = (promise, pattern) => assert.rejects(promise, pattern);
let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }

let c1;
await check('버전의 줄(범위)에 댓글을 남기고, 작성자·해결됨은 DB가 정한다', async () => {
  c1 = await comment(0, v1, 3, 5);
  assert.deepEqual({ ...c1, id: undefined }, { id: undefined, author: '사용자0', resolved: false, line_start: 3, line_end: 5 });
  const single = await comment(1, v1, 7, 7);
  assert.equal(single.line_end, 7);
});
await check('줄 정보가 틀리거나 버전 없이 줄만 주면 거부', async () => {
  await rejects(comment(0, null, 3, 3), /버전을 골라서/);
  await rejects(comment(0, v1, 5, 3), /file_comments_line_range/);
  await rejects(comment(0, v1, 0, 1), /file_comments_line_range/);
  await rejects(comment(0, v1, 3, null), /file_comments_line_range/);
  await rejects(comment(0, v1, 1, 600), /file_comments_line_range/);
  await rejects(comment(0, otherV, 1, 1), /이 파일의 버전이 아닙니다/);
  await rejects(comment(2, v1, 1, 1), /참여자만/);
});
await check('해결됨 표시: 팀원은 켜고 끌 수 있고, 외부인·직접 수정은 막힌다', async () => {
  await login(1); await db.query('select resolve_file_comment($1,true)', [c1.id]);
  assert.equal((await db.query('select resolved from file_comments where id=$1', [c1.id])).rows[0].resolved, true);
  await login(0); await db.query('select resolve_file_comment($1,false)', [c1.id]);
  assert.equal((await db.query('select resolved from file_comments where id=$1', [c1.id])).rows[0].resolved, false);
  await login(2); await rejects(db.query('select resolve_file_comment($1,true)', [c1.id]), /찾을 수 없/);
  await login(0); await rejects(db.query("update file_comments set text='고침' where id=$1", [c1.id]), /permission denied/);
});
await check('버전이 지워져도 줄 댓글은 남는다', async () => {
  await db.exec('reset role');
  await db.query('delete from file_versions where id=$1', [v1]);
  const row = (await db.query('select version_id, line_start from file_comments where id=$1', [c1.id])).rows[0];
  assert.deepEqual(row, { version_id: null, line_start: 3 });
});
await check('종료된 프로젝트에서는 해결됨을 바꿀 수 없다', async () => {
  await db.query("update projects set status='done' where id='p'");
  await login(0); await rejects(db.query('select resolve_file_comment($1,true)', [c1.id]), /진행 중인 프로젝트/);
});
console.log(`\n${count} passed`);
await db.close?.();
