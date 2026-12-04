// node tests/kudos-server.test.mjs <directory containing @electric-sql/pglite>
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
await db.exec(readFileSync(new URL('../supabase/migrations/2612031200_project_kudos.sql', import.meta.url), 'utf8')); // 이미 적용된 스키마 위에서도 안전
await db.exec(readFileSync(new URL('../supabase/migrations/2612041000_kudos_after_final.sql', import.meta.url), 'utf8')); // 최종 평가 뒤에만(위 파일이 되돌린 함수를 다시 바꾼다)
await db.exec(readFileSync(new URL('../supabase/migrations/2612041400_kudos_count_in_profile.sql', import.meta.url), 'utf8')); // 프로필 칭찬 점수(다시 실행해도 안전)

// 0 팀장, 1 팀원, 2 다른 팀원, 3 다른 프로젝트 팀원, 4 외부인
const ids = [0, 1, 2, 3, 4].map((n) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, '0')}`);
for (const id of ids) await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{\"display_name\":\"사용자\"}')", [id, `${id}@example.test`]);
await db.query("insert into projects(id,name,org,period,status) values('p','P','o','p','active'),('q','Q','o','p','active'),('w','W','o','p','active')");
await db.exec('set session_replication_role = replica');
await db.query("update projects set approval_status = case when id = 'w' then 'pending' else 'approved' end");
const roles = [['p', 0, true], ['p', 1, false], ['p', 2, false], ['q', 3, false], ['w', 1, false]];
const memberIds = {};
for (const [project, i, leader] of roles) {
  const row = (await db.query("insert into members(project_id,name,avatar,role,major,student,color,is_leader,is_vice_leader) values($1,$2,'A','member','m','s','#2563eb',$3,false) returning id", [project, `사용자${i}`, leader])).rows[0];
  await db.query('update members set user_id=$1, is_leader=$3 where id=$2', [ids[i], row.id, leader]);
  memberIds[`${project}${i}`] = row.id;
}
// 계정이 없는 자리(예시 팀원)
const ghost = (await db.query("insert into members(project_id,name,avatar,role,major,student,color) values('p','빈자리','A','member','m','s','#000') returning id")).rows[0].id;
const qTask = (await db.query("insert into tasks(project_id,title,assignee,avatar,priority,due,status,color) values('q','남의 과제','x','x','mid','','todo','#000') returning id")).rows[0].id;
const pTask = (await db.query("insert into tasks(project_id,title,assignee,avatar,priority,due,status,color) values('p','우리 과제','x','x','mid','','todo','#000') returning id")).rows[0].id;
// 최종 평가 제출 기록: 팀장(0)과 팀원(1)은 냈고, 다른 팀원(2)은 아직(아래에서 확인 후 낸다). w1은 중간 평가만.
const submitFinal = (member, phase = 'final') => db.query('insert into peer_evaluation_submissions(project_id,evaluator_id,phase) select project_id,id,$2 from members where id=$1', [member, phase]);
await submitFinal(memberIds.p0); await submitFinal(memberIds.p1); await submitFinal(memberIds.p2, 'midterm');
await db.exec('set session_replication_role = origin');
async function login(i) { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ids[i]]); await db.exec('set role authenticated'); }
const send = async (i, project, to, text = '고마워요', task = null) => {
  await login(i);
  return (await db.query('select send_kudos($1,$2,$3,$4) as id', [project, to, text, task])).rows[0].id;
};
const visible = async (i) => { await login(i); return (await db.query('select id, text from project_kudos order by id')).rows; };
const rejects = (promise, pattern) => assert.rejects(promise, pattern);
let count = 0;
async function check(name, fn) { try { await fn(); } catch (error) { console.log('FAIL ' + name); throw error; } console.log('PASS ' + name); count++; }
const [L, M, M2] = [memberIds.p0, memberIds.p1, memberIds.p2];

await check('최종 동료 평가를 내기 전에는 보낼 수 없다(중간 평가만으로는 안 된다)', async () => {
  await rejects(send(2, 'p', M), /최종 동료 평가를 제출한 뒤/);
  await db.exec('reset role'); await submitFinal(M2);
  await login(2); await db.query('delete from project_kudos where id=$1', [await send(2, 'p', M, '먼저 고마워요')]); // 내면 보낼 수 있다(보낸 사람이 지워 원상태로)
  assert.equal((await visible(0)).length, 0);
});
let k1, k2;
await check('팀원끼리 칭찬 카드를 보내고, 같은 프로젝트 팀원만 본다', async () => {
  k1 = await send(1, 'p', M2, '  자료 정리 덕분에 살았어요  ', pTask);
  k2 = await send(0, 'p', M, '발표 준비 고마워요');
  await login(1);
  const row = (await db.query('select from_member_id, to_member_id, task_id, text from project_kudos where id=$1', [k1])).rows[0];
  assert.deepEqual(row, { from_member_id: M, to_member_id: M2, task_id: pTask, text: '자료 정리 덕분에 살았어요' });
  assert.equal((await visible(2)).length, 2);
  assert.equal((await visible(3)).length, 0); // 다른 프로젝트
  assert.equal((await visible(4)).length, 0); // 외부인
});
await check('자기 자신·다른 프로젝트·빈자리·외부인·미승인 프로젝트·남의 과제는 거부', async () => {
  await rejects(send(1, 'p', M), /자기 자신/);
  await rejects(send(1, 'p', memberIds.q3), /받을 팀원/);
  await rejects(send(1, 'p', ghost), /받을 팀원/);
  await rejects(send(4, 'p', M), /팀원만/);
  await rejects(send(3, 'p', M), /팀원만/);
  await rejects(send(1, 'w', memberIds.p0), /승인된 프로젝트/);
  await rejects(send(1, 'p', M2, '   '), /내용을 입력/);
  await rejects(send(1, 'p', M2, 'x'.repeat(301)), /300자/);
  await rejects(send(1, 'p', M2, '고마워요', qTask), /과제를 찾을 수 없/);
});
await check('직접 쓰기는 막혀 있다', async () => {
  await login(1);
  await rejects(db.query("insert into project_kudos(project_id,from_member_id,to_member_id,text) values('p',$1,$2,'몰래')", [M, M2]), /permission denied/);
  await rejects(db.query("update project_kudos set text='고침' where id=$1", [k1]), /permission denied/);
});
await check('받은 사람만 숨길 수 있고, 숨긴 카드는 받은 사람·보낸 사람만 본다', async () => {
  await rejects((async () => { await login(1); await db.query('select set_kudos_hidden($1,true)', [k1]); })(), /받은 칭찬 카드만/); // 보낸 사람
  await rejects((async () => { await login(0); await db.query('select set_kudos_hidden($1,true)', [k1]); })(), /받은 칭찬 카드만/); // 팀장
  await login(2); await db.query('select set_kudos_hidden($1,true)', [k1]);
  assert.deepEqual((await visible(0)).map((r) => r.id), [k2]);
  assert.deepEqual((await visible(1)).map((r) => r.id), [k1, k2]);
  assert.deepEqual((await visible(2)).map((r) => r.id), [k1, k2]);
  await login(2); await db.query('select set_kudos_hidden($1,false)', [k1]);
  assert.equal((await visible(0)).length, 2);
});
await check('지우기는 보낸 사람과 팀장만', async () => {
  await login(2); await db.query('delete from project_kudos where id=$1', [k2]); // 받은 사람은 못 지움(숨기기만)
  assert.equal((await visible(0)).length, 2);
  await login(1); await db.query('delete from project_kudos where id=$1', [k1]); // 보낸 사람
  await login(0); await db.query('delete from project_kudos where id=$1', [k2]); // 팀장(보낸 사람이기도 함)
  assert.equal((await visible(0)).length, 0);
  const k3 = await send(1, 'p', M2, '다시 고마워요');
  await login(0); await db.query('delete from project_kudos where id=$1', [k3]); // 팀장이 남의 카드 정리
  assert.equal((await visible(1)).length, 0);
});
await check('프로필 칭찬 점수: 받은 카드 수(숨긴 카드 포함, 지운 카드 제외), 함께하는 사람만 본다', async () => {
  const kudosCount = async (viewer, target) => { await login(viewer); return (await db.query('select member_participation_stats($1) as r', [ids[target]])).rows[0].r.kudosCount; };
  assert.equal(await kudosCount(2, 2), 0);
  const a = await send(1, 'p', M2, '정리 고마워요');
  await send(0, 'p', M2, '발표 고마워요');
  assert.equal(await kudosCount(2, 2), 2); // 본인
  assert.equal(await kudosCount(0, 2), 2); // 같은 프로젝트 팀원
  await login(2); await db.query('select set_kudos_hidden($1,true)', [a]);
  assert.equal(await kudosCount(1, 2), 2); // 숨겨도 점수는 그대로
  await login(1); await db.query('delete from project_kudos where id=$1', [a]);
  assert.equal(await kudosCount(2, 2), 1); // 보낸 사람이 지우면 빠진다
  await rejects(kudosCount(4, 2), /조회할 수 없는 사용자/); // 외부인
  await login(0); await db.query("delete from project_kudos where project_id='p'"); // 아래 하루 제한 확인을 위해 원상태로
});
await check('하루 20장까지', async () => {
  for (let n = 0; n < 20; n++) await send(2, 'p', L, `고마워요 ${n}`);
  await rejects(send(2, 'p', M), /하루에 20장/);
  await send(1, 'p', L); // 다른 사람은 따로 센다
});
console.log(`\n${count} passed`);
await db.close?.();
