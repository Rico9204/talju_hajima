-- 과제 시작일(WBS 타임라인의 막대 시작점). 전에는 입력한 사람의 브라우저 localStorage에만 있었다.
-- 과제에 연결한 워크스페이스 파일은 2612031300_task_helpers_files의 task_files·set_task_file을 그대로 쓴다.
-- 여러 번 실행해도 안전하다. 적용한 뒤 server/db/realtime.sql 도 다시 실행한다(task_files 실시간 알림).
alter table public.tasks add column if not exists start_date date;
