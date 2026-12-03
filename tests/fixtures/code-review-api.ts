import type { GithubPull, GithubPullDetail, GithubRepo, GithubReviewComment, GithubReviewInput, GithubStatus } from "../../src/api/types";

// 코드 리뷰 미리보기용 가짜 dataRepository(깃허브·서버 없이). 계정 연결 여부는 새로 고침해도 남도록 sessionStorage에 둔다.
// 주소 옵션: ?off=1 (서버에 깃허브 설정 없음), ?empty=1 (연결된 저장소 없음), ?member=1 (팀원: 저장소 연결 불가),
// ?newcommit=1 (PR을 연 지 5초 뒤 새 커밋이 올라온 것처럼), ?slow=1 (모든 응답이 멈춰 불러오는 중 화면이 계속 보임; slow=pulls·slow=pr은 PR 목록·PR 내용만).
// PR #13은 "내가 만든 PR"(계정 my-github로 연결했을 때)
const params = new URLSearchParams(location.search);
const slow = (kind?: string) => params.get("slow") === "1" || (!!kind && params.get("slow") === kind);
const wait = <T,>(value: T, ms = 250, kind?: string) => new Promise<T>((resolve) => setTimeout(() => resolve(structuredClone(value)), slow(kind) ? 600_000 : ms));
const fail = (text: string, code?: string) => Promise.reject(Object.assign(new Error(text), { code }));
const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const avatar = (seed: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="8" fill="${seed}"/></svg>`)}`;
const user = (login: string, color: string) => ({ login, avatarUrl: avatar(color), htmlUrl: `https://github.com/${login}` });
const kim = user("kim-dev", "#3d52d5");
const lee = user("lee-front", "#f0a500");
const park = user("park-api", "#22c55e");

function account() {
  try { return sessionStorage.getItem("fixture.github.account"); } catch { return "my-github"; }
}
function setAccount(login: string | null) {
  try { if (login) sessionStorage.setItem("fixture.github.account", login); else sessionStorage.removeItem("fixture.github.account"); } catch { /* ignore */ }
}

let repos: GithubRepo[] = params.has("empty") ? [] : [
  { id: 1, owner: "team-slacker", repo: "capstone-web", fullName: "team-slacker/capstone-web", htmlUrl: "https://github.com/team-slacker/capstone-web", createdAt: ago(3000) },
  { id: 2, owner: "team-slacker", repo: "capstone-api", fullName: "team-slacker/capstone-api", htmlUrl: "https://github.com/team-slacker/capstone-api", createdAt: ago(2000) },
];
let nextRepoId = 3;

const pull = (number: number, title: string, by: typeof kim, extra: Partial<GithubPull> = {}): GithubPull => ({
  number, title, state: "open", draft: false, merged: false, user: by, createdAt: ago(number * 90), updatedAt: ago(number * 20),
  htmlUrl: `https://github.com/team-slacker/capstone-web/pull/${number}`, headRef: `feature/${number}`, baseRef: "main", requestedReviewers: ["my-github"], ...extra,
});
const pulls: Record<number, GithubPull[]> = {
  1: [
    pull(13, "README에 실행 방법 정리", user("my-github", "#8b5cf6"), { requestedReviewers: ["kim-dev"] }),
    pull(12, "로그인 화면에 비밀번호 표시 버튼 추가", lee),
    pull(11, "과제 보드 드래그 정렬 버그 수정", kim, { draft: true, requestedReviewers: [] }),
    pull(9, "다크 모드 색상 정리", lee, { state: "closed", merged: true }),
    pull(7, "실험용 차트 라이브러리 교체", kim, { state: "closed" }),
  ],
  2: [pull(4, "프로젝트 목록 API에 페이지 나누기 추가", park)],
};

const patchLogin = `@@ -1,14 +1,19 @@
-import { useState } from "react";
+import { useState, useId } from "react";

 export default function PasswordField({ value, onChange }: Props) {
+  const [visible, setVisible] = useState(false);
+  const id = useId();
   return (
     <div className="relative">
       <input
-        type="password"
+        id={id}
+        type={visible ? "text" : "password"}
         value={value}
         onChange={(e) => onChange(e.target.value)}
       />
+      <button type="button" onClick={() => setVisible((v) => !v)}>{visible ? "숨기기" : "보기"}</button>
     </div>
   );
 }`;
const patchCss = `@@ -40,6 +40,10 @@
 .login-card {
   padding: 24px;
 }
+.login-card button {
+  position: absolute;
+  right: 8px;
+}

 .login-footer {
   color: var(--muted-foreground);
\\ No newline at end of file`;

let comments: GithubReviewComment[] = [
  { id: 101, path: "src/components/PasswordField.tsx", line: 15, side: "RIGHT", startLine: null, originalLine: 15, body: "버튼에 aria-label도 붙이면 좋겠어요.", bodyHtml: "<p>버튼에 <code>aria-label</code>도 붙이면 좋겠어요. <a class=\"user-mention\" href=\"https://github.com/lee-front\">@lee-front</a></p><pre><code>&lt;button aria-label=\"비밀번호 보기\"&gt;</code></pre><a href=\"javascript:alert(1)\">위험한 링크</a>", user: kim, createdAt: ago(50), inReplyToId: null, htmlUrl: "https://github.com/", reviewId: 501, thread: { id: "T101", resolved: false, resolvedBy: null } },
  { id: 102, path: "src/components/PasswordField.tsx", line: 15, side: "RIGHT", startLine: null, originalLine: 15, body: "좋아요, 다음 커밋에 넣을게요!", user: lee, createdAt: ago(40), inReplyToId: 101, htmlUrl: "https://github.com/", reviewId: 502 },
  { id: 103, path: "src/styles/login.css", line: null, side: "RIGHT", startLine: null, originalLine: 42, body: "(지난 커밋) 여기 들여쓰기가 탭으로 되어 있어요.", user: kim, createdAt: ago(300), inReplyToId: null, htmlUrl: "https://github.com/", reviewId: 500 },
];
let nextId = 1000;
const reviews: GithubPullDetail["reviews"] = [
  { id: 499, state: "COMMENTED", body: "처음 버전 봤어요. 버튼 위치만 확인 부탁해요.", commitId: "0ld5ha1", user: user("my-github", "#8b5cf6"), submittedAt: ago(400), htmlUrl: "https://github.com/" },
  { id: 501, state: "COMMENTED", body: "전체적으로 좋아요. 접근성만 조금 보완해 주세요.", bodyHtml: "<p>전체적으로 좋아요. <strong>접근성</strong>만 조금 보완해 주세요.</p><ul class=\"contains-task-list\"><li><input type=\"checkbox\" disabled checked> 버튼 동작</li><li><input type=\"checkbox\" disabled> aria-label</li></ul><img src=x onerror=alert(1)><script>alert(1)</script>", user: kim, submittedAt: ago(50), htmlUrl: "https://github.com/" },
];

let pullReads = 0;
function detail(repoId: number, number: number): GithubPullDetail | null {
  const p = pulls[repoId]?.find((x) => x.number === number);
  if (!p) return null;
  return {
    pull: { ...p, body: "비밀번호 입력칸에 보기/숨기기 버튼을 추가했습니다.\n\n- 버튼을 누르면 type이 text ↔ password로 바뀝니다\n- 스타일은 login.css에", headSha: params.has("newcommit") && pullReads > 1 ? "def456" : "abc123", additions: 13, deletions: 2, changedFiles: 3, commits: 2, mergeableState: number === 13 ? "dirty" : number === 11 ? "draft" : number === 4 ? "blocked" : "clean" },
    files: [
      { filename: "src/components/PasswordField.tsx", previousFilename: null, status: "modified", additions: 7, deletions: 2, patch: patchLogin, htmlUrl: "https://github.com/" },
      { filename: "src/styles/login.css", previousFilename: null, status: "modified", additions: 4, deletions: 0, patch: patchCss, htmlUrl: "https://github.com/" },
      { filename: "public/eye-icon.png", previousFilename: null, status: "added", additions: 0, deletions: 0, patch: null, htmlUrl: "https://github.com/" },
    ],
    filesTruncated: false,
    comments,
    reviews,
  };
}

export const dataRepository = {
  getGithubStatus: (): Promise<GithubStatus> => wait(params.has("off")
    ? { enabled: false, installUrl: null, account: null }
    : { enabled: true, installUrl: "https://github.com/apps/talju-code-review/installations/new", account: account() ? { login: account()! } : null }),
  startGithubConnect: async (returnTo: string) => {
    const url = new URL(returnTo); // 실제로는 깃허브 로그인 화면을 거쳐 코드·state를 들고 돌아온다
    url.searchParams.set("github", "confirm");
    url.searchParams.set("code", "preview-code");
    url.searchParams.set("state", "preview-state");
    return wait(url.toString());
  },
  finishGithubConnect: async () => { setAccount("my-github"); return wait({ login: "my-github" }); },
  disconnectGithub: async () => { setAccount(null); await wait(null); },
  listGithubRepos: () => wait(repos),
  listGithubMembers: () => wait([
    { memberId: "m1", name: "나", avatar: "나", avatarUrl: null, login: account() },
    { memberId: "m2", name: "김민수", avatar: "김", avatarUrl: null, login: "kim-dev" },
    { memberId: "m3", name: "이영희", avatar: "이", avatarUrl: null, login: "lee-front" },
    { memberId: "m4", name: "박지훈", avatar: "박", avatarUrl: null, login: "park-api" },
    { memberId: "m5", name: "최수진", avatar: "최", avatarUrl: null, login: null },
  ]),
  linkGithubRepo: async (_projectId: string, name: string) => {
    if (!account()) return fail("깃허브 계정을 먼저 연결해 주세요.", "github_not_connected");
    const m = /^(?:https:\/\/github\.com\/)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(name.trim());
    if (!m) return fail("저장소 이름은 owner/repo 형식으로 적어 주세요.");
    if (m[2] === "noapp") return fail("이 저장소에 깃허브 앱이 설치돼 있지 않습니다. 앱을 설치한 뒤 다시 연결해 주세요.", "github_app_not_installed");
    repos = [...repos, { id: nextRepoId++, owner: m[1], repo: m[2], fullName: `${m[1]}/${m[2]}`, htmlUrl: `https://github.com/${m[1]}/${m[2]}`, createdAt: new Date().toISOString() }];
    await wait(null);
  },
  unlinkGithubRepo: async (_projectId: string, repoId: number) => { repos = repos.filter((r) => r.id !== repoId); await wait(null); },
  listGithubPulls: (_projectId: string, repoId: number, state: "open" | "closed" | "all") =>
    wait((pulls[repoId] ?? []).filter((p) => state === "all" || p.state === state), 250, "pulls"),
  getGithubPull: (_projectId: string, repoId: number, number: number) => {
    pullReads++;
    const d = detail(repoId, number);
    return d ? wait(d, 400, "pr") : fail("PR을 찾을 수 없습니다.");
  },
  submitGithubReview: async (_projectId: string, _repoId: number, _number: number, input: GithubReviewInput) => {
    if (!account()) return fail("깃허브 계정을 먼저 연결해 주세요.", "github_not_connected");
    const me = user(account()!, "#8b5cf6");
    const reviewId = nextId++;
    reviews.push({ id: reviewId, state: input.event === "APPROVE" ? "APPROVED" : input.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED", body: input.body, user: me, submittedAt: new Date().toISOString(), htmlUrl: "https://github.com/" });
    comments = [...comments, ...input.comments.map((c) => ({ id: nextId++, path: c.path, line: c.line, side: c.side, startLine: null, originalLine: c.line, body: c.body, user: me, createdAt: new Date().toISOString(), inReplyToId: null, htmlUrl: "https://github.com/", reviewId }))];
    return wait({ htmlUrl: "https://github.com/team-slacker/capstone-web/pull/12" });
  },
  compareGithubPull: (_projectId: string, _repoId: number, _number: number, base: string) => wait({
    base, head: "abc123", status: "ahead",
    commits: [{ sha: "abc1230", message: "리뷰 반영: 버튼 위치 수정", author: "lee-front" }],
    files: [{ filename: "src/styles/login.css", previousFilename: null, status: "modified", additions: 2, deletions: 1, patch: "@@ -41,3 +41,4 @@\n .login-card button {\n-  right: 4px;\n+  right: 8px;\n+  top: 8px;\n }", htmlUrl: null }],
  }),
  resolveGithubThread: async (_projectId: string, _repoId: number, _number: number, threadId: string, resolved: boolean) => {
    if (!account()) return fail("깃허브 계정을 먼저 연결해 주세요.", "github_not_connected");
    comments = comments.map((c) => (c.thread?.id === threadId ? { ...c, thread: { ...c.thread, resolved, resolvedBy: resolved ? account() : null } } : c));
    await wait(null);
  },
  replyGithubComment: async (_projectId: string, _repoId: number, _number: number, commentId: number, body: string) => {
    if (!account()) return fail("깃허브 계정을 먼저 연결해 주세요.", "github_not_connected");
    comments = [...comments, { ...comments.find((c) => c.id === commentId)!, id: nextId++, body, user: user(account()!, "#8b5cf6"), createdAt: new Date().toISOString(), inReplyToId: commentId }];
    await wait(null);
  },
  subscribeToGithub: (_projectId: string, onChange: () => void) => {
    if (!params.has("newcommit")) return () => {};
    const timer = setTimeout(onChange, 5000); // 웹훅이 온 것처럼
    return () => clearTimeout(timer);
  },
};
