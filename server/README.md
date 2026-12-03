# API 서버 (server/) — Supabase 없이 직접 구현하는 백엔드

로그인·DB 접근·권한을 이 서버가 직접 맡는다. DB는 **일반 PostgreSQL**(Supabase 불필요).
현재: 인증·파일 저장소·실시간을 포함한 모든 `DataRepository` 기능을 자체 서버가 제공한다.

## 구조
```
브라우저 ──(이 서버가 발급한 토큰)──▶ API 서버(NestJS) ──(요청마다 그 사용자로: set local role authenticated + auth.uid())──▶ PostgreSQL
```
- **DB**: `db/bootstrap.sql`이 Supabase가 제공하던 최소 기반(역할, `auth.users`, `auth.uid()`, storage·realtime 표)을
  우리 것으로 만들고, 그 위에 기존 `supabase/schema.sql`을 그대로 올린다 → 표·DB 함수 111개·권한 규칙(RLS) 114개를 재사용.
- **권한**: 서버 코드에 다시 짜지 않는다. 트랜잭션마다 역할을 `authenticated`로 내리고 `auth.uid()`를 채우므로
  권한 규칙과 DB 함수의 검사·한국어 안내가 그대로 적용된다(`src/db.ts`).
- **로그인**(`src/auth.ts`): 가입·로그인·토큰 갱신·로그아웃을 직접 한다. bcrypt 해시(Supabase `auth.users`와 같은 형식이라
  기존 계정을 비밀번호 그대로 옮길 수 있음), 액세스 토큰 1시간 + 리프레시 토큰 30일(해시로만 저장, 1회용).
  리프레시 토큰은 응답 본문이 아니라 **httpOnly 쿠키**(`talju_refresh`, `Path=/api/auth`)로만 주고, 화면은 액세스 토큰을 메모리에만 둔다.
  쿠키를 쓰거나 심는 요청(login·refresh·logout)은 `CORS_ORIGIN`의 출처만 받는다(CSRF).
  화면과 서버가 다른 사이트면 `COOKIE_SAMESITE=none` — Safari처럼 제3자 쿠키를 막는 브라우저에서는 새로 고침마다 다시 로그인해야 하므로,
  운영에서는 같은 사이트(예: `app.example.com` ↔ `api.example.com`)로 두는 것을 권장.
  남용 제한은 계정을 잠그지 않고: 같은 IP+이메일 실패 15분 5회, 같은 IP 실패 15분 30회, 같은 IP 가입 1시간 10회, 같은 IP 메일 요청 1시간 10회.
  여기에 실제 연결 주소별 상한(로그인 실패 15분 300회, 가입·메일 요청 각 1시간 100회)을 함께 건다.
  비밀번호는 bcrypt 한계인 72**바이트** 기준으로 검사(한글 약 24자). 프록시 뒤라면 `TRUST_PROXY` 설정,
  Vercel 중계 뒤라면 `TRUST_VERCEL_IP=1`(Vercel이 넣는 `X-Vercel-Forwarded-For`를 사용자 IP로; `dev:cloudflare`가 자동 설정).
- **응답 형식**: 행을 DB에서 JSON으로 만들어 돌려준다(지금 프론트가 받는 PostgREST 응답과 같은 모양).

## Temporary_Merge(zsx12 님 NestJS)에서 가져온 것 / 고친 것
| 가져옴 | 고침 |
|---|---|
| NestJS 모듈·컨트롤러 구조 | — |
| bcrypt 가입·로그인, `JwtAuthGuard`·`@CurrentUser` 패턴(→ `AuthGuard`·`@UserId`) | 서명 키 기본값 없음(32자 미만이면 시작 거부), 토큰 1일 → 1시간 + 1회용 리프레시 토큰 |
| 로그인 실패 제한 | 계정 잠금(남이 일부러 잠글 수 있음) → IP+이메일 단위 제한, 없는 이메일도 같은 시간 소요 |
| 전역 `ValidationPipe(whitelist)` | 정의하지 않은 필드는 **거부**(`forbidNonWhitelisted`) |
| 프로젝트 참여자 검사(`assertMembership`) | 서버 코드 대신 기존 권한 규칙(RLS)·DB 함수가 검사(한 곳에서만 관리) |
| — | `synchronize`·자체 표 정의 없음, 표는 `schema.sql`·`migrations/`로만 관리 |
| — | 운영에서 CORS 전체 허용 금지, DB 오류 내용은 응답에 노출하지 않음 |

## 실행
```bash
docker compose -f server/docker-compose.yml up -d     # 로컬 PostgreSQL (또는 아무 PostgreSQL 16+)
cd server
pnpm install --ignore-workspace                       # pnpm만 사용
cp .env.example .env                                  # JWT_SECRET 채우기
pnpm run db:setup                                     # 새 DB에 bootstrap.sql + schema.sql (한 번)
pnpm run dev                                          # http://localhost:3000/api/health
```

## 테스트

초기화가 `app_settings does not exist`로 중단된 이전 버전의 빈 DB는 `pnpm run db:setup --resume-empty`로 복구한다. 이 모드는 사용자·public 테이블에 데이터가 있거나 `app_text_settings`가 이미 존재하면 중단한다. 기존 운영 DB에는 사용하지 않는다. 초기화 연결은 함수의 전방 참조를 허용하며 스키마 자체의 트랜잭션 구간을 사용한다.
`pnpm test` — PGlite(PostgreSQL)에 `bootstrap.sql` → `schema.sql`을 올리고 실제 Nest 앱을 HTTP로 호출한다.
토큰은 실제 가입·로그인 API로 받는다(가짜 없음). 바꿔 끼우는 것은 DB 연결뿐.

## API
모든 경로 앞에 `/api`. `health`와 `auth/signup·login·refresh·logout`만 로그인 없이, 나머지는 `Authorization: Bearer <accessToken>`.
응답은 화면이 쓰는 객체 모양 그대로(`src/api/types.ts`의 `Project`·`Member`·`Task`… — 변환 함수는 `src/mappers.ts`).
오류는 `{ message }`(DB 함수의 한국어 안내 그대로). 작성자·팀원 신원(이름·아바타·팀원 id)은 요청 값이 아니라 로그인한 사용자로 서버가 정한다.

| 영역 | 경로 (→ `DataRepository` 메서드) |
|---|---|
| 로그인 | `POST auth/signup` · `POST auth/login` · `POST auth/refresh` · `POST auth/logout` · `GET auth/me` |
| 내 계정 | `GET me/is-admin` · `GET me/is-operator` · `GET me/project-ids` · `GET me/project-alerts` · `GET me/evaluation-summary` · `PATCH me/profile` · `GET me/admin-application` · `GET me/workspace-cleanup-projects` |
| 프로젝트 | `GET/POST projects` · `GET/DELETE projects/:id` · `POST projects/:id/{approve,reject,complete,transfer-leadership}` · `POST projects/:id/join`(본문에 참여 코드 필수) · `GET projects/:id/team?admin=true` · `POST projects/:id/sections/:section/viewed` |
| 참여 코드 | `GET projects/:id/join-code`(팀원만, 6시간 지나면 새로 발급) · `POST projects/:id/join-code/rotate`(팀장·부팀장) · `GET join-codes/:code`(참여 전 확인, 프로젝트 id로는 찾지 않음) |
| 팀원 | `PUT members/:id/vice-leader` · `DELETE members/:id`(제외) · `POST members/:id/presence` · `GET users/:userId/participation-stats` |
| 평가 | `GET/PUT evaluation-mode` · `GET/POST projects/:id/evaluations/:phase` |
| 관리자·운영자 | `GET admins/search?q=` · `GET admin/applications` · `POST admin/applications/:id/review` · `GET admin/accounts` · `DELETE admin/accounts/:userId` |
| 워크스페이스 | `GET/POST projects/:id/folders` · `DELETE workspace/folders/:id` · `POST workspace/folders/:id/move` · `POST workspace/reorder`(같은 폴더 안 폴더·파일 순서) · `GET projects/:id/files` · `DELETE workspace/files/:id` · `POST workspace/files/:id/move` · `PUT workspace/files/:id/tags` · `POST workspace/files/:id/versions/:vid/promote` · `PUT workspace/files/:id/versions/:vid/pinned` · `PUT workspace/versions/:vid/text` · `POST workspace/files/:id/comments`(`lineStart`·`lineEnd`를 주면 그 버전의 줄 리뷰) · `PUT workspace/comments/:id/resolved`(줄 리뷰 해결됨) · `PUT workspace/comments/:id/reaction` · `GET projects/:id/workspace-cleanup` |
| 과제 | `GET/POST projects/:id/tasks` · `PUT tasks/:id/status` · `PATCH/DELETE tasks/:id`(`startDate` 포함, 만들 때도 `startDate`) · `PUT tasks/:id/schedule-link` · `PUT tasks/:id/helpers/:memberId`(도우미: 본인 신청 또는 팀장·담당자 지정) · `PUT tasks/:id/files/:fileId`(워크스페이스 파일 연결) · `POST tasks/:id/checklist` · `PUT checklist/:itemId` · `POST tasks/:id/comments` · `PUT task-comments/:id/reaction` |
| 칭찬 카드 | `GET/POST projects/:id/kudos`(비속어는 서버가 거부, 하루 20장) · `PUT kudos/:id/hidden`(받은 사람만) · `DELETE kudos/:id`(보낸 사람·팀장·부팀장) |
| 일정 | `GET/POST projects/:id/schedule` · `PATCH/DELETE schedule/:id` · `GET me/upcoming-events`(메인 화면: 내 모든 프로젝트의 오늘 이후 일정) · `GET me/schedule-events?from=&to=`(메인 화면 "전체 일정" 달력: 내 모든 프로젝트의 기간 일정, 지난 일정 포함·최대 100일) |
| 전체 알림 | `GET notifications`(관리자 공지(공지 기간 동안 계속) + 게시판 공지사항(최근 30일) + 코드 리뷰 알림(최근 30일)을 한 목록으로, 읽음 표시 포함) · `POST notifications/read`. 운영자(관리자)가 게시판에 공지사항을 쓰면 접속 중인 모두에게 실시간으로 알리고(`announcements` 주제), 웹 푸시가 켜져 있으면 푸시를 켠 모든 사용자에게 제목만 보낸다 |
| 접속 감사 | 운영자만: `GET admin/audit/users?q=&offset=`(사용자 목록) · `GET admin/audit/users/:id/ips`(IP별 처음~마지막 접속) · `GET admin/audit/users/:id/activities?ip=&before=`(IP별 업로드·삭제 내역). 로그인·토큰 갱신(IP)과 업로드·삭제를 `audit_log`에 기록하고 1년 보관(하루 한 번 정리). 계정이 삭제돼도 기록은 남는다. IP는 Vercel 헤더(`TRUST_VERCEL_IP=1`) 또는 터널의 `cf-connecting-ip`를 쓴다 |
| 코드 실행 | `GET code/status`(켜져 있는지) · `POST code/run`(C·C++·Java를 네트워크 없는 일회용 Docker 컨테이너에서 컴파일·실행, 사용자당 동시 1개·분당 20번·서버 전체 동시 3개, 중지는 `POST code/cancel`. 기본은 꺼짐: `CODE_RUNNER=docker`, 이미지 준비는 docs/code-execution.md) |
| 계정 탈퇴·복구 | `POST auth/withdraw`(아이디·비밀번호 재입력, 사유는 선택. 참여한 프로젝트가 있거나 운영자면 불가. 신청 즉시 로그인·기존 토큰 차단) · `POST auth/recover-request`(탈퇴 신청한 본인이 아이디·비밀번호로 복구 신청, 신청 후 14일 안에만) · 운영자: `GET admin/account-withdrawals`(유예 중인 탈퇴 신청 목록·복구 신청 목록) · `POST admin/account-withdrawals/:userId/approve`(탈퇴 승인=정보 바로 삭제) · `POST admin/account-recoveries/:userId/approve|reject`. 탈퇴를 신청해도 14일(유예 기간) 동안은 계정 정보를 보관하고 그 안의 계정만 탈퇴 신청 목록에 보인다. 유예 기간이 지나면 서버가 자동으로 삭제하고(시작 때·1시간마다·목록을 열 때), 운영자가 승인하면 바로 삭제한다. 복구를 신청한 계정은 탈퇴 신청 목록에서 복구 신청 목록으로 옮겨 가고 자동 삭제하지 않는다 |
| 공지 | `GET announcements/active`(지금 내가 볼 공지: 기간 안·내 대상·"다시 보지 않기" 제외) · `GET/POST announcements` · `DELETE announcements/:id`(관리자) · `POST announcements/:id/dismiss`(다시 보지 않기). 만들기·지우기는 실시간 주제 `announcements`로 접속 중인 모두에게 "바뀌었다"를 알린다 |
| 로컬 폴더 동기화 | `POST/GET projects/:id/sync-presence`(누가 어느 폴더를 동기화 중인지, 메모리에만 두고 10초 지나면 버림) |
| 채팅 | `GET/POST projects/:id/chat/:channel/messages` · `POST projects/:id/chat/read` · `PUT projects/:id/chat/messages/:mid/reaction` · `GET/POST projects/:id/chat-groups` · `POST chat-groups/:gid/members` · `POST projects/:id/chat/:channel/tools` · `POST chat/messages/:mid/tool-actions` · `GET projects/:id/chat-tool-events` |
| 게시판 | `GET/POST board/posts` · `PATCH/DELETE board/posts/:id` · `PUT board/posts/:id/pinned` · `POST board/posts/:id/views` · `PUT board/posts/:id/like` · `GET board/posts/:id/content` · `GET/POST board/posts/:id/comments` · `DELETE board/comments/:id` · `POST board/polls/:id/{votes,close}` · `GET/POST board/posts/:id/reports` · `GET board/reports` · `POST board/reports/:id/review` |
| 전공 조회 | `GET majors?school=` |
| 평가 상위 % | `GET me/evaluation-percentiles?projectId=&memberId=` |
| 캠퍼스 소식 스크랩 | `GET me/scrapped-notices` · `POST me/scrapped-notices/toggle` (소식 목록은 로그인 없이 쓰는 Vercel 함수 `api/campus-notices.js`, 개발 서버는 `vite.config.ts`) |
| 오피스 편집 | `GET onlyoffice/status` · `GET workspace/files/:id/onlyoffice`(편집기 설정, 서버 서명) · `GET onlyoffice/raw?token=`·`POST onlyoffice/callback?token=`(문서 서버 전용) · `/onlyoffice/*`(문서 서버 중계, /api 밖) |
| 웹 푸시 구독 | `POST me/push-subscriptions` · `POST me/push-subscriptions/delete` |
| 깃허브 코드 리뷰 | `GET projects/:id/github/members`(팀원과 연결한 깃허브 아이디) · `GET …/pulls/:number/compare?base=`(두 커밋 사이 변경: 재리뷰) · `POST …/pulls/:number/threads/:threadId/resolve`(대화 해결·다시 열기, GraphQL) · `GET github/status` · `POST github/connect`(계정 연결 주소) · `GET github/callback`(깃허브가 돌려보냄) · `DELETE github/account` · `GET/POST projects/:id/github/repos`(연결·해제는 팀장·부팀장, 5개까지) · `DELETE projects/:id/github/repos/:repoId` · `GET …/repos/:repoId/pulls?state=` · `GET …/pulls/:number`(변경 파일·코멘트·리뷰) · `POST …/pulls/:number/reviews` · `POST …/pulls/:number/comments/:commentId/replies` · `POST github/webhook`(서명 확인, 실시간 주제 `github:<프로젝트>`로 "바뀌었다"만 알림). 아래 "깃허브 연동" 참고 |
| 기타 | `GET health` |

파일은 서버 디스크(`STORAGE_DIR`)에 저장한다. 서버를 여러 대로 늘릴 때만 공유 파일 저장소로 바꾸면 된다. 실시간은 `/realtime` WebSocket으로 제공하며, 채팅·읽음·반응·과제·일정·파일·접속 상태·동시 편집을 전달한다.

**기존 동작 그대로 둔 알려진 문제**(서버가 같은 DB 함수·권한 규칙을 쓰므로 동일, 테스트에 명시):
- (해결) 팀장 위임은 이제 팀원 id(`targetMemberId`, DB 함수 `transfer_leadership_to_member`)로 찾는다. 예전 방식 `targetName`(참여 당시 이름 `members.name`으로 찾음)은 예전 화면을 위해 남겨 두었다.
- (해결) 게시판 작성자 이름·사진은 DB 함수 `board_profiles`로 읽는다. 게시판에 글·댓글·공개 투표를 남긴 사람은 프로젝트를 함께하지 않아도 이름·사진이 보이고, 나머지 프로필은 계속 본인·같은 프로젝트 팀원·관리자만 읽는다(마이그레이션 `2610032000_board_author_profiles.sql`).

## 웹 푸시(브라우저를 닫아도 알림)
DB 트리거(`push_to_members`)는 Supabase에서 pg_net으로 Vercel 함수에 보내던 것을, 이 서버에서는 `db/realtime.sql`의 같은 이름 함수 `net.http_post`가 `net.push_outbox`에 쌓고 `pg_notify('talju_push')`로 알린다.
서버(`src/push.ts`)가 받아 브라우저 푸시 서비스로 보내고, 끊긴 구독은 지운다. `server/.env`에 `VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`·`VAPID_SUBJECT`를, 프런트에 같은 공개키를 `VITE_VAPID_PUBLIC_KEY`로 넣는다.
키가 없으면 서버가 `push_config`를 비워 트리거가 아무것도 하지 않는다(사이트를 열어 둔 동안의 알림은 그대로).

**이미 쓰던 서버 DB**에는 `supabase/migrations/`의 새 파일(`2609262310_campus_notices.sql`, `2610011200_evaluation_percentiles.sql`, `2610011300_web_push.sql`)을 순서대로 적용한 뒤 `server/db/realtime.sql`을 다시 실행한다(여러 번 실행해도 안전).

## 오피스 편집(OnlyOffice, 선택)
워드·엑셀·PPT(docx·xlsx·pptx)를 앱 안에서 여러 명이 함께 편집한다. 공동편집은 OnlyOffice 문서 서버가 하고, 이 서버(`src/onlyoffice.ts`)는
편집기 설정 서명, 원본 제공(링크 토큰), 저장 콜백(문서 서버 서명 확인 → 워크스페이스 새 버전, 검색용 글자도 추출)만 한다.
문서 서버는 이 서버의 `/onlyoffice/` 아래로 중계해 공개 주소 하나로 쓴다(`X-Forwarded-Host: <공개 주소>/onlyoffice`).

1. `server/.env`에 `ONLYOFFICE_URL=http://127.0.0.1:8080`, `ONLYOFFICE_JWT_SECRET=<32자 이상>`
2. `docker compose -f server/docker-compose.yml --profile office up -d` (문서 서버, 메모리 2~4GB)
3. 서버 재시작. 화면은 버전 패널에 "오피스에서 편집" 버튼이 생긴다(설정이 없으면 안 보임).

문서 서버는 원본·저장을 `PUBLIC_BASE_URL`(터널 공개 주소)로 이 서버에 요청한다(다르게 하려면 `ONLYOFFICE_CALLBACK_BASE_URL`).
자동 저장 중에 새로 연 사람이 같은 세션에 합류하도록 세션 키를 서버 메모리에 둔다(서버를 다시 켜면 새 세션으로 열림, 저장 내용은 모두 버전으로 남음).

## 깃허브 연동(워크스페이스 코드 리뷰, 선택)
팀장·부팀장이 프로젝트에 깃허브 저장소를 연결하면, 팀원이 워크스페이스의 "🔀 코드 리뷰"(`/workspace?view=review`)에서 PR 변경 내용을 보고 줄마다 코멘트를 달아 리뷰(코멘트·승인·변경 요청)를 올린다.
PR·리뷰는 DB에 저장하지 않는다(깃허브가 원본). DB에는 연결한 저장소(`project_github_repos`)와 사용자별 깃허브 계정(`github_accounts`, 토큰은 `GITHUB_TOKEN_KEY`로 AES-GCM 암호화)만 둔다(마이그레이션 `2611271400_github_code_review.sql`).
읽기는 앱 설치 토큰이라 계정을 연결하지 않은 팀원도 볼 수 있고, 리뷰·답글은 각자 연결한 계정 이름으로 올라간다. 저장소를 연결하는 사람의 깃허브 계정이 그 저장소에 접근할 수 있어야 한다.

1. 깃허브 → Settings → Developer settings → GitHub Apps → New GitHub App
   - Callback URL: `<PUBLIC_BASE_URL>/api/github/callback` (터널 공개 주소). "Expire user authorization tokens" 켜 둔다(서버가 갱신 토큰으로 바꾼다).
   - Webhook URL: `<PUBLIC_BASE_URL>/api/github/webhook`, Secret = `GITHUB_WEBHOOK_SECRET`. 웹훅을 안 쓰면 Active를 끈다(화면이 1분마다 다시 읽음).
   - 저장소 권한: Pull requests **읽기·쓰기**(리뷰·답글·대화 해결), Contents 읽기, Metadata 읽기, Checks 읽기·Commit statuses 읽기(검사(CI) 결과 표시, 없으면 표시만 빠짐). 이벤트: Pull request, Pull request review, Pull request review comment, Pull request review thread, Push, Check run, Check suite, Status.
2. 앱 페이지에서 App ID·Client ID·앱 이름(slug)을 적고, Client secret과 Private key(.pem)를 만든다.
3. `server/.env`에 `GITHUB_APP_ID`·`GITHUB_APP_SLUG`·`GITHUB_CLIENT_ID`·`GITHUB_CLIENT_SECRET`·`GITHUB_PRIVATE_KEY_PATH`(또는 `GITHUB_PRIVATE_KEY`)·`GITHUB_TOKEN_KEY`(32바이트 base64)를 넣고 서버 재시작. 하나라도 빠지면 서버가 뜨지 않는다.
4. 연결할 저장소에 앱을 설치한다(`https://github.com/apps/<slug>/installations/new`, 화면의 "앱 설치하기" 링크).

`GITHUB_TOKEN_KEY`를 바꾸면 저장된 사용자 토큰을 풀 수 없으므로 모두 계정을 다시 연결해야 한다.

**알림 종**: 웹훅이 오면 리뷰 요청(요청받은 사람), 리뷰(PR 작성자), 리뷰 대화 답글(PR 작성자·원래 코멘트 작성자), 본문의 @멘션을 알림 종(`GET notifications`의 `kind: "github"`)에 넣는다.
받는 사람은 그 저장소를 연결한 프로젝트의 팀원 중 깃허브 계정을 연결한 사람이고, 행동한 본인은 빠진다(DB 함수 `add_github_notifications`, 마이그레이션 `2611271600_github_notifications.sql`). 최근 30일만 보이고 60일 지나면 지운다.
웹훅을 쓰지 않으면 알림도 오지 않는다. PR 본문·리뷰·코멘트는 깃허브가 그린 HTML(`bodyHtml`)도 받아 화면이 허용 목록으로 걸러 그린다.

## 이메일
가입 확인과 비밀번호 재설정은 메일러를 통해 처리한다. 개발에서는 콘솔에 링크를 출력하고, 운영에서는 SMTP 설정이 필수다.

프런트에는 `VITE_API_URL=https://서버주소/api`를 설정한다. 공개 주소가 터널이라면 `PUBLIC_BASE_URL`에도 같은 주소를 넣고 `CORS_ORIGIN`에는 프런트 주소를 넣는다.

## 백업과 복구

운영 데이터는 이 PC의 Docker 볼륨(DB)과 `STORAGE_DIR`(업로드 파일)에만 있다. 정기적으로 백업한다.

```bash
cd server
pnpm run backup        # 또는: node --env-file-if-exists=.env scripts/backup.mjs
```
- DB: `db` 컨테이너 안에서 `pg_dump`(PC에 PostgreSQL 설치 불필요) → `backups/talju_<시각>.dump`. 받은 파일을 `pg_restore --list`로 다시 읽어 확인한다.
- 업로드 파일: `backups/storage_<시각>.tar.gz`.
- 최근 `BACKUP_KEEP`(기본 14)번만 남기고, 결과는 `backups/backup.log`에 남는다. 실패하면 종료 코드 1.
- 기본 위치 `server/backups`는 OneDrive 폴더 안이라 클라우드에도 사본이 생긴다(PC가 고장 나도 남음). 다른 곳에 두려면 `BACKUP_DIR`.
- Docker Desktop과 DB 컨테이너가 켜져 있어야 한다.

**매일 자동 실행(Windows 작업 스케줄러)**: 매일 새벽 4시, PowerShell에서 한 번 등록(server 폴더에서 실행)
```powershell
$action = New-ScheduledTaskAction -Execute (Get-Command node).Source -Argument "--env-file-if-exists=.env scripts\backup.mjs" -WorkingDirectory (Get-Location).Path
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "Slackerspace DB 백업" -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At 4:00) -Settings $settings
```
로그인한 상태에서 실행되고(Docker Desktop이 켜져 있어야 함), 4시에 PC가 꺼져 있었으면 다음에 켰을 때 실행한다(`StartWhenAvailable`).
결과는 `backups/backup.log`, 바로 한 번 돌려 보기: `Start-ScheduledTask -TaskName "Slackerspace DB 백업"`. 해제: `Unregister-ScheduledTask -TaskName "Slackerspace DB 백업"`.

**복구**(새 DB에 먼저 풀어 보고 확인한 뒤 바꾸는 것을 권장):
```bash
# 1) 서버를 끈다(Ctrl+C)
# 2) DB: 기존 talju DB를 지우고 백업으로 다시 만든다
docker compose -f server/docker-compose.yml exec -T db dropdb -U postgres talju
docker compose -f server/docker-compose.yml exec -T db createdb -U postgres talju
docker compose -f server/docker-compose.yml exec -T db pg_restore -U postgres -d talju --no-owner < server/backups/talju_<시각>.dump
# 3) 업로드 파일: STORAGE_DIR 내용을 백업으로 바꾼다
tar -xzf server/backups/storage_<시각>.tar.gz -C server/storage-data
# 4) 서버를 다시 켠다
```

## 다음 단계
1. 새 PostgreSQL에 `pnpm run db:setup`을 한 번 실행한다.
2. 기존 데이터를 옮길 경우 `auth.users`와 public 스키마를 덤프·복원한다.
3. `CORS_ORIGIN`, `PUBLIC_BASE_URL`, `APP_URL`, SMTP, 프런트의 `VITE_API_URL`을 실제 주소로 설정한다.

## Vercel 프론트 + 로컬 백엔드 + Cloudflare Tunnel

서버는 이 PC에서 돌고, 인터넷에는 Cloudflare Tunnel(`cloudflared`)로 공개한다. 포트포워딩이 필요 없고 월 대역폭 제한이 없다. 도메인이 Cloudflare에 등록돼 있어야 한다(네임서버를 Cloudflare로).

최초 설정:

1. Cloudflare 대시보드 → Zero Trust → Networks → Tunnels → **Create a tunnel**(Cloudflared) → 설치 안내의 토큰(`eyJ...`)을 복사한다. 안내의 `cloudflared.exe service install` 명령은 실행하지 않는다(`dev:cloudflare`가 터널을 켠다). 토큰은 저장소·Vercel 환경변수에 넣지 않는다.
2. 그 터널의 **Published application routes → Add route**: 호스트 `api.<내 도메인>`, 서비스 유형 **HTTP**(HTTPS가 아님), URL `localhost:3000`(`PORT`와 같게). 저장하면 DNS 레코드가 자동으로 생긴다.
3. `winget install Cloudflare.cloudflared`.
4. Vercel에서 이 저장소의 `tobackend` 브랜치를 배포한다. Root Directory는 프로젝트 루트, Framework는 Vite, Build Command는 `pnpm run build`, Output Directory는 `dist`다. Install Command는 `npx --yes pnpm@10.34.3 install --frozen-lockfile`로 지정한다.
5. 루트 `vercel.json`의 `/api/:path*` 전달 주소를 `https://api.<내 도메인>`으로 맞춰 커밋한다. 화면이 Vercel 주소의 `/api`로 요청하면 Vercel이 터널로 넘기므로,
   로그인 유지 쿠키(httpOnly)가 **같은 사이트 쿠키**가 되어 Safari에서도 새로 고침 후 로그인이 유지된다.
   Vercel 환경변수에 `VITE_API_URL=/api`, `VITE_BACKEND_URL=https://api.<내 도메인>`을 등록한다(Production·Preview 스코프 모두). Vercel은 WebSocket을 전달하지 못하므로
   실시간·동시 편집과 공개 파일 주소는 `VITE_BACKEND_URL`로 직접 간다(쿠키가 아니라 액세스 토큰으로 인증). 환경변수를 배포 후 변경했다면 Redeploy한다. DB 주소·JWT·터널 토큰은 Vercel 프론트 환경변수에 넣지 않는다.
6. 생성된 Vercel 사이트 주소와 터널 값을 `server/.env`에 입력한다:

```dotenv
# 쉼표로 여러 주소(운영·미리보기). 메일 링크에는 첫 주소를 쓴다.
FRONTEND_URL=https://내사이트.vercel.app,https://내사이트-git-브랜치-팀.vercel.app
TUNNEL_URL=https://api.내도메인.com
CLOUDFLARE_TUNNEL_TOKEN=<1번에서 복사한 토큰>
```

주소는 예시다. 실제 주소로 바꾸고 `/api` 같은 경로는 붙이지 않는다. `DATABASE_URL`과 `JWT_SECRET` 등 기존 서버 설정도 필요하다.

매번 실행할 때 Windows PowerShell의 **프로젝트 루트**에서:

```powershell
docker compose -f server/docker-compose.yml up -d
cd server
# 새 DB에서 최초 한 번만: npx.cmd --yes pnpm@10.34.3 run db:setup
npx.cmd --yes pnpm@10.34.3 run dev:cloudflare
```

이 명령은 빌드 후 DB의 `storage_host`를 공개 도메인으로 맞추고, `PUBLIC_BASE_URL`, `APP_URL`, `CORS_ORIGIN`, `TRUST_PROXY`, `COOKIE_SAMESITE=lax`를 해당 실행의 환경변수로 자동 설정하고, `vercel.json`의 전달 주소가 `TUNNEL_URL`과 다르면 경고한다.
요청이 Vercel을 거쳐 오므로 연결 주소는 모두 Vercel 서버 주소다. 그래서 가입·로그인·메일 요청 제한의 "같은 IP"는 Vercel이 넣는 `X-Vercel-Forwarded-For`(실제 사용자 IP)로 정한다(`TRUST_VERCEL_IP=1`). 공개 주소로 직접 보내면 이 헤더를 위조할 수 있으므로 연결 주소별 상한(로그인 실패 15분 300회, 가입·메일 요청 1시간 100회)을 함께 건다. `.env` 파일을 덮어쓰지 않는다. 백엔드는 루프백에서만 수신하며 준비가 끝나면 `cloudflared`를 실행하고, 터널 연결과 경고·오류만 `[cloudflared]`로 한 줄씩 보여 준다. 기존 백엔드가 포트를 사용하면 먼저 종료해야 한다. winget 설치 직후 PATH가 갱신되지 않은 터미널에서도 기본 설치 위치(`C:\Program Files (x86)\cloudflared`)를 찾는다. Ctrl+C로 이 명령이 시작한 백엔드와 터널을 함께 종료한다. DB 컨테이너는 계속 실행된다.

Vercel의 주소를 바꾸면 `FRONTEND_URL` 수정 후 명령을 재실행한다. API 도메인을 바꾸면 `vercel.json`과 Vercel의 `VITE_BACKEND_URL`도 수정하고 재배포해야 한다. 업로드한 파일·프로필 사진의 주소가 DB에 **절대 주소로** 저장돼(프로필 `avatar_url`·`banner_image_url`, 게시글 본문, 채팅 등) 이전 도메인 링크가 깨지므로, 같은 도메인을 유지하거나 DB의 옛 도메인 문자열을 새 도메인으로 바꿔야 한다. 이 명령이 Vercel 설정이나 배포를 자동 변경하지는 않는다.

문제 해결:

- 모든 요청이 `502`이고 `cloudflared` 로그에 `tls: first record does not look like a TLS handshake`가 나오면 라우트 서비스 유형이 HTTPS로 저장된 것이다. HTTP로 바꾼다.
- `api.<도메인>`이 `Non-existent domain`이면 라우트(2번)를 아직 저장하지 않은 것이다. 라우트를 만든 직후 OnlyOffice 컨테이너가 이름을 못 찾았다고 로그에 남길 수 있는데, 잠시 뒤 풀린다.
- OnlyOffice 편집기에 "유료기능" 팝업이 뜨면 편집기 설정에 `customization.font`(`name`·`size`)나 `loaderName`·`loaderLogo`가 들어간 것이다. 무료판은 허용하지 않는다.

확인: `https://api.<내 도메인>/api/health`와 Vercel 사이트에서 로그인·파일 업로드·채팅을 확인한다. `MAIL_TRANSPORT=console`이면 가입 확인 링크는 백엔드 터미널에 출력된다. 팀원이 직접 메일을 받아야 한다면 SMTP를 설정한다. PC·PostgreSQL·백엔드·`cloudflared`가 실행 중이어야 서비스를 이용할 수 있다.
