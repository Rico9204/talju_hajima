import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { dataRepository } from "../api";
import type { GithubBranches, GithubChecks,GithubCompare, GithubDraftComment, GithubMember, GithubPull, GithubPullDetail, GithubPullFile, GithubRepo, GithubReview, GithubReviewComment, GithubReviewInput, GithubStatus } from "../api/types";
import { useProject } from "../context/ProjectContext";
import { useSidebarCollapse } from "../context/SidebarCollapseContext";
import { anchorKey, anchorKeysOf, anchorOf, diffRows, parsePatch, splitFileLines, type DiffLine, type DiffSide, type GapReveal } from "../lib/githubDiff";
import { sanitizeGithubHtml } from "../lib/githubHtml";
import { applyMention, filterMentionCandidates, mentionQueryAt, suggestionBlock, type MentionCandidate, type MentionQuery } from "../lib/githubMention";
import { isAuthoredBy, isReviewRequestedFrom, mergeStateInfo, summarizeReviews, type MergeTone } from "../lib/githubReview";
import { useConfirm } from "./ConfirmDialog";
import GithubMark from "./GithubMark";
import WindowPanel from "./WindowPanel";

// 워크스페이스 코드 리뷰: 프로젝트에 연결한 깃허브 저장소의 PR을 보고, 줄마다 코멘트를 담아 리뷰를 올린다.
// PR·리뷰는 깃허브가 원본이라 여기서는 읽어 와서 보여 주기만 한다. 주소: /workspace?view=review&repo=<id>&pr=<번호>
// 읽기는 서버의 앱 설치 토큰으로 하므로 누구나 볼 수 있고, 리뷰·답글은 각자 연결한 깃허브 계정 이름으로 올라간다.
// 담아 둔 코멘트(아직 안 올린 리뷰)는 이 브라우저(localStorage)에 PR별로 남겨서 PR을 옮기거나 새로 고쳐도 사라지지 않는다.

const POLL_MS = 60_000; // 웹훅이 없어도 1분마다 다시 읽는다
const finishedGithubCodes = new Set<string>(); // 이미 연결 완료를 요청한 깃허브 코드(한 번만 쓸 수 있다)
const AUTO_OPEN_FILE_LINES = 800; // 이보다 긴 파일은 접어 둔다
const AUTO_OPEN_TOTAL_LINES = 3000; // 펼쳐 둘 줄 수 합계(넘으면 나머지 파일은 접어 둔다)
const MAX_LINE_COMMENTS = 100; // 서버가 한 번에 받는 줄 코멘트 수
const EXPAND_STEP = 20; // 주변 코드 펼치기: 한 번에 펼치는 줄 수

type PullState = "open" | "closed" | "all";
type PullFilter = "all" | "requested" | "mine";
type ReviewEvent = GithubReviewInput["event"];
type ErrorWithCode = Error & { code?: string };
interface Draft extends GithubDraftComment { id: string }
interface SavedReview { sha: string | null; body: string; event: ReviewEvent; drafts: Draft[] }
interface Selection { path: string; side: DiffSide; start: number; end: number; hunk: number }
type FileContext = { status: "loading" } | { status: "ready"; lines: string[] } | { status: "error"; message: string };

// 둥글기: 앱 기본(--radius 16px)은 줄 간격이 촘촘한 이 화면에서 모서리가 글자에 바짝 붙어 보여서 완만하게 줄인다.
const RADIUS = "10px";
const cardStyle: CSSProperties = { background: "var(--card-glass)", borderRadius: RADIUS, boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)" };
const solidCard: CSSProperties = { background: "var(--card)", borderRadius: RADIUS, boxShadow: "var(--shadow-card)" };
const buttonClass = "text-xs font-600 px-2.5 py-1.5 rounded-md border transition-all cursor-pointer hover:bg-[var(--secondary)] disabled:opacity-40 disabled:cursor-not-allowed";
const buttonStyle: CSSProperties = { borderColor: "var(--border)", color: "var(--foreground)" };
const primaryStyle: CSSProperties = { background: "var(--primary)", color: "var(--primary-foreground, #fff)", borderColor: "transparent" };
const inputStyle: CSSProperties = { borderColor: "var(--border)", background: "var(--card)", color: "var(--foreground)" };
const muted: CSSProperties = { color: "var(--muted-foreground)" };

function message(error: unknown) {
  return error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";
}

function timeAgo(iso: string | null) {
  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "방금";
  if (min < 60) return `${min}분 전`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}일 전`;
  return new Date(iso).toLocaleDateString("ko-KR");
}

const rangeLabel = (start: number | null | undefined, end: number) => (start && start < end ? `L${start}–L${end} (${end - start + 1}줄)` : `L${end}`);

// ── 이 브라우저에만 두는 값(담아 둔 리뷰, 확인한 파일, 안내 닫음). 저장이 막힌 환경에서는 이번 방문 동안만 유지된다 ──
function readJson<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function writeJson(key: string, value: unknown) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}
const draftKey = (projectId: string, repoId: number, pr: number) => `cr-draft:${projectId}:${repoId}:${pr}`;
const viewedKey = (repoId: number, pr: number) => `cr-viewed:${repoId}:${pr}`;
const HINT_KEY = "cr-hint-dismissed";
const emptyReview: SavedReview = { sha: null, body: "", event: "COMMENT", drafts: [] };
function loadReview(key: string): SavedReview {
  const saved = readJson<Partial<SavedReview>>(key, {});
  return { ...emptyReview, ...saved, drafts: Array.isArray(saved.drafts) ? saved.drafts : [] };
}
const savedDraftCount = (key: string) => loadReview(key).drafts.length;

export default function CodeReview() {
  const { project, isManager } = useProject();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const repoId = params.get("repo") ? Number(params.get("repo")) : null;
  const prNumber = params.get("pr") ? Number(params.get("pr")) : null;
  const locked = project.status === "done";

  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [repos, setRepos] = useState<GithubRepo[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [metaKey, setMetaKey] = useState(0); // 계정·저장소 연결이 바뀌었을 때
  const [prKey, setPrKey] = useState(0); // PR 목록·내용을 다시 읽을 때(1분마다·웹훅·리뷰 제출 후)
  const [confirm, confirmDialog] = useConfirm();
  const sidebar = useSidebarCollapse();

  // 깃허브 계정 연결에서 돌아오면 결과를 알리고 주소에서 표시를 지운다.
  // github=confirm이면 받은 코드·state로 연결을 마친다(서버가 연결을 시작한 사람이 지금 로그인한 나인지 확인한다).
  // 알림을 눌러 온 ?project=도 프로젝트가 바뀐 뒤에는 지운다(남아 있으면 나중에 프로젝트를 바꿔도 되돌아간다).
  useEffect(() => {
    const result = params.get("github");
    const fromNotification = params.get("project");
    if (!result && fromNotification !== project.id) return;
    const next = new URLSearchParams(params);
    if (result) {
      const reason = params.get("reason");
      const code = params.get("code");
      const state = params.get("state");
      if (result === "confirm" && code && state) {
        if (!finishedGithubCodes.has(code)) { // 개발 모드(StrictMode)에서 효과가 두 번 돌아도 한 번만
          finishedGithubCodes.add(code);
          dataRepository.finishGithubConnect(code, state)
            .then(() => { setNotice("깃허브 계정을 연결했습니다."); setMetaKey((k) => k + 1); })
            .catch((e) => setError(message(e)));
        }
      } else if (result === "connected") setNotice("깃허브 계정을 연결했습니다.");
      else setError(reason === "denied" ? "깃허브 계정 연결을 취소했습니다." : reason === "expired" ? "연결 시간이 지났습니다. 다시 시도해 주세요." : "깃허브 계정을 연결하지 못했습니다.");
      next.delete("github");
      next.delete("reason");
      next.delete("code");
      next.delete("state");
    }
    if (fromNotification === project.id) next.delete("project");
    setParams(next, { replace: true });
  }, [params, setParams, project.id]);

  useEffect(() => {
    let active = true;
    dataRepository.getGithubStatus().then((s) => { if (active) setStatus(s); }).catch((e) => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [metaKey]);

  useEffect(() => {
    if (!status?.enabled) return;
    let active = true;
    dataRepository.listGithubRepos(project.id).then((list) => { if (active) setRepos(list); }).catch((e) => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [project.id, status?.enabled, metaKey]);

  // 웹훅 알림 + 1분마다 PR만 다시 읽기(화면을 보고 있을 때만)
  useEffect(() => {
    if (!status?.enabled) return;
    const bump = () => setPrKey((k) => k + 1);
    const unsubscribe = dataRepository.subscribeToGithub(project.id, bump);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") bump(); }, POLL_MS);
    return () => { unsubscribe(); window.clearInterval(timer); };
  }, [project.id, status?.enabled]);

  const select = useCallback((repo: number | null, pr: number | null) => {
    const next = new URLSearchParams(params);
    next.set("view", "review");
    if (repo === null) next.delete("repo"); else next.set("repo", String(repo));
    if (pr === null) next.delete("pr"); else next.set("pr", String(pr));
    setParams(next);
  }, [params, setParams]);

  // 저장소가 하나뿐이면 바로 고른다. 연결이 해제된 저장소를 가리키면 선택을 푼다.
  useEffect(() => {
    if (!repos) return;
    if (repoId !== null && !repos.some((r) => r.id === repoId)) select(null, null);
    else if (repoId === null && repos.length === 1) select(repos[0].id, null);
  }, [repos, repoId, select]);

  async function connect() {
    setError("");
    try {
      const back = new URL(window.location.href);
      for (const key of ["github", "reason", "code", "state"]) back.searchParams.delete(key);
      window.location.href = await dataRepository.startGithubConnect(back.toString());
    } catch (e) { setError(message(e)); }
  }

  async function disconnect() {
    if (!(await confirm({ title: "깃허브 계정 연결 해제", message: "연결을 해제하면 리뷰와 답글을 올릴 수 없습니다. PR은 계속 볼 수 있어요.", confirmLabel: "해제" }))) return;
    try { await dataRepository.disconnectGithub(); setMetaKey((k) => k + 1); } catch (e) { setError(message(e)); }
  }

  // 계정이 끊긴 오류면 화면도 "연결 안 됨"으로 바꾼다. 오류 문구는 부른 쪽이 그 자리에 보여 준다.
  const onAccountError = useCallback((e: unknown) => {
    if ((e as ErrorWithCode)?.code === "github_not_connected") setStatus((s) => s && { ...s, account: null });
  }, []);

  const selectedRepo = repos?.find((r) => r.id === repoId) ?? null;
  const reviewing = !!selectedRepo && prNumber !== null;

  return (
    <div className="p-4 md:p-6 max-w-[1600px] mx-auto">
      {confirmDialog}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-600 uppercase tracking-widest mb-1" style={{ ...muted, fontFamily: "var(--font-jetbrains)" }}>
            파일 워크스페이스 · {project.name}
          </div>
          <h1 className="text-xl md:text-2xl font-700 flex items-center gap-2 flex-wrap">
            <GithubMark size={22} />
            깃허브 연동
            {selectedRepo && <span className="text-sm font-600 font-mono truncate" style={muted}>{selectedRepo.fullName}</span>}
          </h1>
          {!reviewing && <p className="text-xs mt-0.5" style={muted}>연결한 깃허브 저장소의 PR을 확인하고 코드 리뷰를 해요. 리뷰는 깃허브에 내 이름으로 올라갑니다.</p>}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {sidebar.available && (
            <button type="button" onClick={() => sidebar.setCollapsed(!sidebar.collapsed)} aria-pressed={sidebar.collapsed}
              className={`${buttonClass} hidden md:inline-flex items-center gap-1`} style={buttonStyle}
              title={sidebar.collapsed ? "왼쪽 메뉴를 다시 보여 줘요" : "왼쪽 메뉴를 잠시 접고 코드를 넓게 봐요"}>
              {sidebar.collapsed ? "☰ 메뉴 펼치기" : "⇤ 메뉴 접기"}
            </button>
          )}
          {status?.enabled && (status.account
            ? <AccountChip login={status.account.login} onDisconnect={() => void disconnect()} />
            : <button type="button" onClick={() => void connect()} className={`${buttonClass} inline-flex items-center gap-1.5`} style={primaryStyle}><GithubMark size={13} />깃허브 계정 연결</button>)}
          <button type="button" onClick={() => navigate("/workspace")} className={buttonClass} style={buttonStyle}>📁 파일 탐색기</button>
        </div>
      </div>

      {notice && <Banner tone="ok" text={notice} onClose={() => setNotice("")} />}
      {error && <Banner tone="error" text={error} onClose={() => setError("")} />}

      {status === null ? (
        <OverviewSkeleton />
      ) : !status.enabled ? (
        <div className="p-8 text-center text-sm" style={{ ...cardStyle, ...muted }}>이 서버에는 깃허브 연동이 설정되어 있지 않습니다. 관리자에게 문의해 주세요.</div>
      ) : reviewing ? (
        <PullView
          key={`${selectedRepo.id}:${prNumber}`}
          projectId={project.id}
          repo={selectedRepo}
          number={prNumber}
          refreshKey={prKey}
          account={status.account?.login ?? null}
          onBack={() => select(selectedRepo.id, null)}
          onConnect={() => void connect()}
          onAccountError={onAccountError}
          onSubmitted={() => setPrKey((k) => k + 1)}
          canEditReviewers={!locked}
        />
      ) : repos && repos.length === 0 ? (
        <SetupSteps
          projectId={project.id}
          canManage={isManager && !locked}
          hasAccount={!!status.account}
          installUrl={status.installUrl}
          onConnect={() => void connect()}
          onLinked={() => setMetaKey((k) => k + 1)}
          onAccountError={onAccountError}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 xl:col-span-3 min-w-0">
            <RepoPanel
              repos={repos}
              selectedId={repoId}
              canManage={isManager && !locked}
              hasAccount={!!status.account}
              installUrl={status.installUrl}
              projectId={project.id}
              onSelect={(id) => select(id, null)}
              onChanged={() => setMetaKey((k) => k + 1)}
              onAccountError={onAccountError}
            />
          </div>
          <div className="lg:col-span-8 xl:col-span-9 min-w-0">
            {selectedRepo
              ? <PullList key={selectedRepo.id} projectId={project.id} repo={selectedRepo} account={status.account?.login ?? null} refreshKey={prKey} canCreate={!locked}
                  onSelect={(n) => select(selectedRepo.id, n)} onConnect={() => void connect()}
                  onCreated={(n, reviewerError) => {
                    setPrKey((k) => k + 1);
                    if (reviewerError) setError(`PR #${n}을 만들었지만 리뷰어를 지정하지 못했어요: ${reviewerError}`);
                    else setNotice(`PR #${n}을 만들었어요.`);
                    select(selectedRepo.id, n);
                  }} />
              : <div className="p-10 text-center text-sm" style={{ ...cardStyle, ...muted }}>왼쪽에서 저장소를 골라 주세요.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function Banner({ tone, text, onClose, children }: { tone: "ok" | "error" | "info"; text: string; onClose?: () => void; children?: ReactNode }) {
  const color = tone === "ok" ? "#16a34a" : tone === "error" ? "#dc2626" : "var(--foreground)";
  const bg = tone === "info" ? "var(--diff-select)" : tone === "ok" ? "#16a34a14" : "#dc262614";
  return (
    <div role={tone === "error" ? "alert" : "status"} className="mb-3 px-3 py-2 rounded-md text-xs flex items-center justify-between gap-2 flex-wrap" style={{ background: bg, color, borderLeft: tone === "info" ? "3px solid var(--primary)" : undefined }}>
      <span className="min-w-0">{text}</span>
      <span className="flex items-center gap-2">
        {children}
        {onClose && <button type="button" onClick={onClose} aria-label="닫기" className="cursor-pointer font-700">×</button>}
      </span>
    </div>
  );
}

function AccountChip({ login, onDisconnect }: { login: string; onDisconnect: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`${buttonClass} flex items-center gap-1.5`} style={buttonStyle}>
        <img src={`https://github.com/${encodeURIComponent(login)}.png?size=32`} alt="" className="w-4 h-4 rounded-full" />
        @{login} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="absolute right-0 mt-1 z-30 w-56 p-3 text-xs flex flex-col gap-2" style={{ ...solidCard, border: "1px solid var(--border)" }}>
          <span style={muted}>리뷰와 답글은 이 깃허브 계정 이름으로 올라가요.</span>
          <button type="button" onClick={() => { setOpen(false); onDisconnect(); }} className={buttonClass} style={buttonStyle}>연결 해제</button>
        </div>
      )}
    </div>
  );
}

// 저장소가 하나도 없을 때: 처음 쓰는 사람을 위한 단계 안내
function SetupSteps({ projectId, canManage, hasAccount, installUrl, onConnect, onLinked, onAccountError }: {
  projectId: string; canManage: boolean; hasAccount: boolean; installUrl: string | null; onConnect: () => void; onLinked: () => void; onAccountError: (e: unknown) => void;
}) {
  const steps: { title: string; detail: string; done: boolean; action?: ReactNode }[] = [
    { title: "깃허브 계정 연결", detail: "리뷰와 답글을 내 깃허브 이름으로 올리려면 필요해요. PR을 보기만 할 때는 없어도 돼요.", done: hasAccount,
      action: !hasAccount && <button type="button" onClick={onConnect} className={buttonClass} style={primaryStyle}>계정 연결</button> },
    { title: "저장소에 깃허브 앱 설치", detail: "팀장이 한 번만 하면 돼요. 앱이 설치돼야 이 화면에서 PR을 읽어 올 수 있어요.", done: false,
      action: installUrl && <a href={installUrl} target="_blank" rel="noreferrer" className={buttonClass} style={buttonStyle}>앱 설치하기 ↗</a> },
    { title: "저장소 연결", detail: canManage ? "owner/repo 또는 저장소 주소를 적어 주세요." : "팀장 또는 부팀장이 연결하면 여기에 PR이 보여요.", done: false },
  ];
  return (
    <div className="max-w-2xl mx-auto p-5 md:p-6" style={cardStyle}>
      <h2 className="text-base font-700 mb-1">아직 연결된 저장소가 없어요</h2>
      <p className="text-xs mb-4" style={muted}>아래 순서대로 하면 팀원 모두가 이 화면에서 PR을 보고 리뷰할 수 있어요.</p>
      <ol className="flex flex-col gap-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3 items-start">
            <span className="w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-700" style={s.done ? { background: "#16a34a", color: "#fff" } : { background: "var(--secondary)", color: "var(--foreground)" }}>{s.done ? "✓" : i + 1}</span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-600">{s.title}</div>
              <div className="text-xs mt-0.5" style={muted}>{s.detail}</div>
              {s.action && <div className="mt-2">{s.action}</div>}
              {i === 2 && canManage && <LinkRepoForm projectId={projectId} hasAccount={hasAccount} onLinked={onLinked} onAccountError={onAccountError} />}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function LinkRepoForm({ projectId, hasAccount, onLinked, onAccountError, onCancel }: { projectId: string; hasAccount: boolean; onLinked: () => void; onAccountError: (e: unknown) => void; onCancel?: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  async function link() {
    if (!name.trim()) return;
    setBusy(true);
    setFailed("");
    try { await dataRepository.linkGithubRepo(projectId, name.trim()); setName(""); onLinked(); } catch (e) { onAccountError(e); setFailed(message(e)); } finally { setBusy(false); }
  }
  return (
    <div className="mt-2 flex flex-col gap-2">
      {!hasAccount && <p className="text-[11px]" style={{ color: "#b45309" }}>저장소를 연결하려면 먼저 깃허브 계정을 연결해 주세요(그 저장소에 접근할 수 있는 계정이어야 해요).</p>}
      <div className="flex gap-2 flex-wrap">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void link(); }} placeholder="owner/repo 또는 저장소 주소" aria-label="저장소 이름"
          className="flex-1 min-w-[10rem] text-xs px-2 py-1.5 rounded-md border outline-none" style={inputStyle} />
        <button type="button" onClick={() => void link()} disabled={busy || !name.trim()} className={buttonClass} style={primaryStyle}>{busy ? "연결 중…" : "연결"}</button>
        {onCancel && <button type="button" onClick={onCancel} className={buttonClass} style={buttonStyle}>취소</button>}
      </div>
      {failed && <p role="alert" className="text-[11px]" style={{ color: "#dc2626" }}>{failed}</p>}
    </div>
  );
}

function RepoPanel({ repos, selectedId, canManage, hasAccount, installUrl, projectId, onSelect, onChanged, onAccountError }: {
  repos: GithubRepo[] | null; selectedId: number | null; canManage: boolean; hasAccount: boolean; installUrl: string | null; projectId: string;
  onSelect: (id: number) => void; onChanged: () => void; onAccountError: (e: unknown) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState("");
  const [confirm, confirmDialog] = useConfirm();

  async function unlink(repo: GithubRepo) {
    if (!(await confirm({ title: "저장소 연결 해제", message: `${repo.fullName} 연결을 해제할까요? 깃허브의 PR과 리뷰는 그대로 남습니다.`, confirmLabel: "해제" }))) return;
    setFailed("");
    try { await dataRepository.unlinkGithubRepo(projectId, repo.id); onChanged(); } catch (e) { setFailed(message(e)); }
  }

  return (
    <WindowPanel id="review-repos" title="저장소" style={cardStyle} bodyClassName="p-3" collapsible>
      {confirmDialog}
      {repos === null ? <RepoListSkeleton /> : (
        <ul className="flex flex-col gap-1">
          {repos.map((r) => (
            <li key={r.id} className="flex items-center gap-1">
              <button type="button" onClick={() => onSelect(r.id)} aria-current={r.id === selectedId ? "true" : undefined} className="flex-1 min-w-0 text-left text-xs px-2 py-1.5 rounded-md truncate cursor-pointer hover:bg-[var(--secondary)]"
                style={{ background: r.id === selectedId ? "var(--secondary)" : undefined, fontWeight: r.id === selectedId ? 700 : 500 }} title={r.fullName}>
                {r.fullName}
              </button>
              <a href={r.htmlUrl} target="_blank" rel="noreferrer" className="text-xs px-1" title="깃허브에서 열기" aria-label={`${r.fullName} 깃허브에서 열기`} style={muted}>↗</a>
              {canManage && <button type="button" onClick={() => void unlink(r)} className="text-xs px-1 cursor-pointer" title="연결 해제" aria-label={`${r.fullName} 연결 해제`} style={muted}>×</button>}
            </li>
          ))}
        </ul>
      )}
      {failed && <p role="alert" className="text-[11px] mt-2" style={{ color: "#dc2626" }}>{failed}</p>}
      {canManage && (adding ? (
        <div className="mt-2">
          <LinkRepoForm projectId={projectId} hasAccount={hasAccount} onLinked={() => { setAdding(false); onChanged(); }} onAccountError={onAccountError} onCancel={() => setAdding(false)} />
          {installUrl && <p className="text-[11px] mt-1" style={muted}>저장소에 깃허브 앱이 설치돼 있어야 해요. <a href={installUrl} target="_blank" rel="noreferrer" className="underline">앱 설치하기 ↗</a></p>}
        </div>
      ) : (
        <button type="button" onClick={() => setAdding(true)} disabled={repos !== null && repos.length >= 5} className={`${buttonClass} mt-3 w-full`} style={buttonStyle} title={repos && repos.length >= 5 ? "저장소는 5개까지 연결할 수 있어요" : undefined}>+ 저장소 연결</button>
      ))}
    </WindowPanel>
  );
}

function PullList({ projectId, repo, account, refreshKey, canCreate, onSelect, onConnect, onCreated }: {
  projectId: string; repo: GithubRepo; account: string | null; refreshKey: number; canCreate: boolean;
  onSelect: (n: number) => void; onConnect: () => void; onCreated: (number: number, reviewerError: string | null) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [state, setState] = useState<PullState>("open");
  const [filter, setFilter] = useState<PullFilter>("all");
  const [pulls, setPulls] = useState<GithubPull[] | null>(null);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    let active = true;
    dataRepository.listGithubPulls(projectId, repo.id, state)
      .then((list) => { if (active) { setPulls(list); setFailed(""); } })
      .catch((e) => { if (active) { setPulls((p) => p ?? []); setFailed(message(e)); } });
    return () => { active = false; };
  }, [projectId, repo.id, state, refreshKey]);

  const [members, setMembers] = useState<GithubMember[]>([]);
  useEffect(() => {
    let active = true;
    dataRepository.listGithubMembers(projectId).then((list) => { if (active) setMembers(list); }).catch(() => {});
    return () => { active = false; };
  }, [projectId, refreshKey]);
  const unlinked = members.filter((m) => !m.login);

  const requestedCount = (pulls ?? []).filter((p) => isReviewRequestedFrom(p, account)).length;
  const mineCount = (pulls ?? []).filter((p) => isAuthoredBy(p, account)).length;
  const shown = (pulls ?? []).filter((p) => filter === "all" || (filter === "requested" ? isReviewRequestedFrom(p, account) : isAuthoredBy(p, account)));

  return (
    <WindowPanel id="review-pulls" title="Pull Request" style={cardStyle} bodyClassName="p-3">
      {creating && (
        <NewPullDialog projectId={projectId} repo={repo} account={account} members={members} onConnect={onConnect}
          onClose={() => setCreating(false)} onCreated={(n, err) => { setCreating(false); onCreated(n, err); }} />
      )}
      {canCreate && (
        <div className="flex items-center justify-between gap-2 mb-2">
          <p className="text-[11px]" style={muted}>브랜치를 깃허브에 푸시했다면 여기서 바로 PR을 만들 수 있어요.</p>
          <button type="button" onClick={() => setCreating(true)} className={`${buttonClass} shrink-0`} style={primaryStyle}>+ 새 PR</button>
        </div>
      )}
      <div className="flex gap-1 mb-2 flex-wrap items-center" role="tablist" aria-label="PR 상태">
        {(["open", "closed", "all"] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={state === s} onClick={() => { setState(s); setPulls(null); }}
            className="text-[11px] font-600 px-2.5 py-1 rounded-full cursor-pointer" style={{ background: state === s ? "var(--secondary)" : "transparent", color: state === s ? "var(--foreground)" : "var(--muted-foreground)" }}>
            {s === "open" ? "열림" : s === "closed" ? "닫힘" : "전체"}
          </button>
        ))}
        <span className="flex-1" />
        {(["all", "requested", "mine"] as const).map((f) => {
          const count = f === "requested" ? requestedCount : f === "mine" ? mineCount : null;
          return (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} disabled={f !== "all" && !account}
              title={f !== "all" && !account ? "깃허브 계정을 연결하면 쓸 수 있어요" : undefined}
              className="text-[11px] font-600 px-2.5 py-1 rounded-full border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ borderColor: filter === f ? "var(--primary)" : "var(--border)", background: filter === f ? "var(--diff-select)" : "transparent", color: "var(--foreground)" }}>
              {f === "all" ? "모두" : f === "requested" ? "내게 요청된 리뷰" : "내가 만든 PR"}
              {count !== null && count > 0 && <span className="ml-1 font-700" style={{ color: f === "requested" ? "#dc2626" : "var(--primary-text)" }}>{count}</span>}
            </button>
          );
        })}
      </div>
      {!account && <p className="text-[11px] mb-2" style={muted}>깃허브 계정을 연결하면 내게 요청된 리뷰만 골라 볼 수 있어요. <button type="button" onClick={onConnect} className="underline cursor-pointer">계정 연결</button></p>}
      {failed && <p role="alert" className="text-xs mb-2" style={{ color: "#dc2626" }}>{failed}</p>}
      {pulls === null ? <PullListSkeleton /> : shown.length === 0 ? (
        <p className="text-xs py-6 text-center" style={muted}>
          {filter === "requested" ? "지금 내게 요청된 리뷰가 없어요." : filter === "mine" ? "내가 만든 PR이 없어요." : state === "open" ? "열린 PR이 없어요." : "PR이 없어요."}
        </p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((p) => {
            const drafts = savedDraftCount(draftKey(projectId, repo.id, p.number));
            const requested = isReviewRequestedFrom(p, account);
            return (
              <li key={p.number} className="border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
                <button type="button" onClick={() => onSelect(p.number)} className="w-full text-left px-2 py-2.5 rounded-md cursor-pointer hover:bg-[var(--secondary)]">
                  <div className="flex items-start gap-1.5">
                    <PullBadge pull={p} />
                    <span className="text-sm font-600 leading-snug break-words min-w-0 flex-1">{p.title}</span>
                    {requested && <span className="text-[10px] font-700 px-1.5 py-0.5 rounded-full shrink-0" style={{ background: "#dc26261a", color: "#dc2626" }}>내 리뷰 차례</span>}
                    {drafts > 0 && <span className="text-[11px] font-600 shrink-0" style={{ color: "var(--primary-text)" }}>담은 코멘트 {drafts}</span>}
                  </div>
                  <div className="text-[11px] mt-0.5" style={muted}>
                    #{p.number} · {p.user?.login ?? "알 수 없음"} · {timeAgo(p.updatedAt)} 업데이트 · <span className="font-mono">{p.headRef} → {p.baseRef}</span>
                    {p.requestedReviewers.length > 0 && <> · 리뷰 대기 {p.requestedReviewers.join(", ")}</>}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {unlinked.length > 0 && (
        <p className="text-[11px] mt-3 pt-2 border-t" style={{ ...muted, borderColor: "var(--border)" }}>
          깃허브 계정을 아직 연결하지 않은 팀원: <b className="font-600" style={{ color: "var(--foreground)" }}>{unlinked.slice(0, 5).map((m) => m.name).join(", ")}{unlinked.length > 5 ? ` 외 ${unlinked.length - 5}명` : ""}</b>
          {" "}· 연결해야 리뷰 요청·멘션 알림을 받고 @로 부를 수 있어요.
        </p>
      )}
    </WindowPanel>
  );
}

// ── 불러오는 동안: "불러오는 중…" 글자 대신 실제 화면 모양을 닮은 막대(스켈레톤)를 보여 준다 ──
// 막대는 화면 읽기 프로그램에서 숨기고, 무엇을 불러오는지 한 줄로 읽어 준다. 움직임 줄이기 설정이면 반짝임을 멈춘다(index.css).
function Bar({ width, height = 12, className = "" }: { width: number | string; height?: number; className?: string }) {
  return <span aria-hidden="true" className={`cr-skeleton block shrink-0 ${className}`} style={{ width, height }} />;
}

function Loading({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

const TITLE_WIDTHS = ["72%", "54%", "81%", "63%", "47%"];
const META_WIDTHS = ["46%", "38%", "52%", "41%", "35%"];

function PullListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <Loading label="PR 목록을 불러오는 중">
      <ul className="flex flex-col">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="border-b last:border-b-0 px-2 py-3" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-center gap-1.5">
              <Bar width={30} height={16} className="rounded-full" />
              <Bar width={TITLE_WIDTHS[i % TITLE_WIDTHS.length]} height={14} />
            </div>
            <Bar width={META_WIDTHS[i % META_WIDTHS.length]} height={10} className="mt-2" />
          </li>
        ))}
      </ul>
    </Loading>
  );
}

function RepoListSkeleton() {
  return (
    <Loading label="저장소를 불러오는 중" className="flex flex-col gap-2.5 px-2 py-1.5">
      {["78%", "62%", "70%"].map((w, i) => <Bar key={i} width={w} />)}
    </Loading>
  );
}

// 처음 열 때(깃허브 연동 상태 확인): 저장소 목록 + PR 목록 배치를 그대로 흉내 낸다
function OverviewSkeleton() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-4 xl:col-span-3 min-w-0 p-3" style={cardStyle}>
        <Bar width={56} height={14} className="mb-3 mx-2" />
        <RepoListSkeleton />
      </div>
      <div className="lg:col-span-8 xl:col-span-9 min-w-0 p-3" style={cardStyle}>
        <div className="flex gap-1.5 mb-3 px-2">
          {[44, 92, 76].map((w, i) => <Bar key={i} width={w} height={22} className="rounded-full" />)}
        </div>
        <PullListSkeleton rows={4} />
      </div>
    </div>
  );
}

const CODE_WIDTHS = ["58%", "74%", "41%", "66%", "83%", "37%", "69%", "52%"];

// PR 하나를 열 때: 변경 파일 목록, PR 제목·정보, 본문, 파일별 diff 모양
function PullDetailSkeleton() {
  return (
    <Loading label="PR 내용을 불러오는 중" className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      <div className="hidden lg:block lg:col-span-3 p-3" style={cardStyle}>
        <Bar width="60%" height={14} className="mb-3" />
        <div className="flex flex-col gap-3">
          {["70%", "55%", "82%", "48%", "64%"].map((w, i) => (
            <div key={i} className="flex items-center gap-2">
              <Bar width={12} height={12} className="rounded-sm" />
              <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                <Bar width={w} height={11} />
                <Bar width="40%" height={8} />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="lg:col-span-9 min-w-0 flex flex-col gap-3">
        <div className="p-4" style={cardStyle}>
          <div className="flex items-center gap-2 mb-3">
            <Bar width={78} height={26} className="rounded-md" />
            <span className="flex-1" />
            <Bar width={96} height={26} className="rounded-md" />
          </div>
          <div className="flex items-center gap-2">
            <Bar width={30} height={18} className="rounded-full" />
            <Bar width="62%" height={18} />
          </div>
          <div className="flex flex-wrap gap-3 mt-2.5">
            <Bar width={110} height={10} />
            <Bar width={150} height={10} />
            <Bar width={90} height={10} />
          </div>
          <div className="flex flex-col gap-2 mt-4">
            <Bar width="92%" height={10} />
            <Bar width="85%" height={10} />
            <Bar width="58%" height={10} />
          </div>
        </div>
        {[0, 1].map((file) => (
          <div key={file} className="overflow-hidden" style={cardStyle}>
            <div className="flex items-center gap-2 px-3 py-2.5 border-b" style={{ borderColor: "var(--border)" }}>
              <Bar width={file === 0 ? "38%" : "29%"} height={12} />
              <span className="flex-1" />
              <Bar width={48} height={10} />
            </div>
            <div className="flex flex-col gap-2 px-3 py-3">
              {CODE_WIDTHS.slice(0, file === 0 ? 8 : 5).map((w, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Bar width={22} height={9} />
                  <Bar width={w} height={9} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}

function PullBadge({ pull }: { pull: GithubPull }) {
  const [label, color] = pull.merged ? ["병합", "#8b5cf6"] : pull.state === "closed" ? ["닫힘", "#dc2626"] : pull.draft ? ["초안", "#64748b"] : ["열림", "#16a34a"];
  return <span className="text-[10px] font-700 px-1.5 py-0.5 rounded-full shrink-0" style={{ background: `${color}1f`, color }}>{label}</span>;
}

const toneColor: Record<MergeTone, string> = { ok: "#16a34a", warn: "#b45309", bad: "#dc2626", muted: "var(--muted-foreground)" };

// 리뷰어별 최신 결정(승인·변경 요청·대기·코멘트)과 병합 가능 여부를 한 줄로. 내게 요청된 리뷰면 맨 앞에 알린다.
function ReviewStatusRow({ pull, reviews, checks, unresolved, account }: { pull: GithubPullDetail["pull"]; reviews: GithubReview[]; checks: GithubChecks | null | undefined; unresolved: number; account: string | null }) {
  const summary = summarizeReviews(reviews, pull.requestedReviewers, pull.user?.login ?? null);
  const merge = pull.state === "open" ? mergeStateInfo(pull.mergeableState, pull.draft) : null;
  const requested = isReviewRequestedFrom(pull, account);
  const groups: { label: string; icon: string; color: string; names: string[] }[] = [
    { label: "승인", icon: "✓", color: "#16a34a", names: summary.approved },
    { label: "변경 요청", icon: "✕", color: "#dc2626", names: summary.changesRequested },
    { label: "리뷰 대기", icon: "⏳", color: "#b45309", names: summary.pending },
    { label: "코멘트", icon: "💬", color: "var(--muted-foreground)", names: summary.commented },
  ].filter((g) => g.names.length > 0);
  if (!requested && !merge && !checks && unresolved === 0 && groups.length === 0) return null;
  const chip = "inline-flex items-center gap-1 text-[11px] font-600 px-2 py-0.5 rounded-full";
  const checkTone: MergeTone | null = checks ? (checks.state === "success" ? "ok" : checks.state === "failure" ? "bad" : "warn") : null;
  return (
    <>
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {requested && <span className={chip} style={{ background: "#dc26261a", color: "#dc2626" }}>내 리뷰 차례예요</span>}
      {groups.map((g) => (
        <span key={g.label} className={chip} style={{ background: "var(--secondary)", color: g.color }} title={g.names.join(", ")}>
          {g.icon} {g.label} {g.names.length} <span className="font-500" style={muted}>· {g.names.slice(0, 3).join(", ")}{g.names.length > 3 ? " …" : ""}</span>
        </span>
      ))}
      {merge && <span className={chip} style={{ background: `${toneColor[merge.tone]}1a`, color: toneColor[merge.tone] }} title={merge.detail}>{merge.tone === "bad" ? "⚠" : merge.tone === "ok" ? "●" : "○"} {merge.label}</span>}
      {checks && checkTone && (
        <span className={chip} style={{ background: `${toneColor[checkTone]}1a`, color: toneColor[checkTone] }} title="마지막 커밋의 자동 검사(CI) 결과">
          {checks.state === "success" ? `● 검사 통과 ${checks.passed}/${checks.total}` : checks.state === "failure" ? `✕ 검사 실패 ${checks.failed.length}/${checks.total}` : `○ 검사 중 ${checks.pending.length}/${checks.total}`}
        </span>
      )}
      {unresolved > 0 && <span className={chip} style={{ background: "#b453091a", color: "#b45309" }} title="아직 해결로 표시하지 않은 리뷰 대화">💬 미해결 대화 {unresolved}</span>}
      {merge && merge.tone !== "ok" && <span className="text-[11px]" style={muted}>{merge.detail}</span>}
    </div>
    {checks && checks.failed.length > 0 && (
      <div className="mt-1.5 text-[11px] flex flex-wrap gap-x-2 gap-y-0.5" style={muted}>
        <span>실패한 검사:</span>
        {checks.failed.slice(0, 6).map((c) => c.url
          ? <a key={c.name} href={c.url} target="_blank" rel="noreferrer" className="underline" style={{ color: "#dc2626" }}>{c.name} ↗</a>
          : <span key={c.name} style={{ color: "#dc2626" }}>{c.name}</span>)}
        {checks.failed.length > 6 && <span>외 {checks.failed.length - 6}개</span>}
      </div>
    )}
    </>
  );
}

const reviewStateLabel: Record<string, { label: string; icon: string; color: string }> = {
  APPROVED: { label: "승인", icon: "✓", color: "#16a34a" },
  CHANGES_REQUESTED: { label: "변경 요청", icon: "✕", color: "#dc2626" },
  COMMENTED: { label: "코멘트", icon: "💬", color: "var(--muted-foreground)" },
  DISMISSED: { label: "취소됨", icon: "–", color: "var(--muted-foreground)" },
};

const eventOptions: { value: ReviewEvent; label: string; detail: string }[] = [
  { value: "COMMENT", label: "코멘트", detail: "의견만 남겨요" },
  { value: "APPROVE", label: "승인", detail: "합쳐도 좋아요" },
  { value: "REQUEST_CHANGES", label: "변경 요청", detail: "고친 뒤 다시 봐 주세요" },
];

// 리뷰어 추가·빼기(내 깃허브 계정으로). 추가 후보는 깃허브 계정을 연결한 팀원 중 PR 작성자와 이미 요청된 사람을 뺀 사람.
function ReviewerEditor({ projectId, repoId, number, requested, author, members, onAccountError, onChanged }: {
  projectId: string; repoId: number; number: number; requested: string[]; author: string | null; members: GithubMember[];
  onAccountError: (e: unknown) => void; onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pick, setPick] = useState("");
  const lower = (s: string) => s.toLowerCase();
  const requestedSet = new Set(requested.map(lower));
  const options = members.filter((m) => m.login && lower(m.login) !== lower(author ?? "") && !requestedSet.has(lower(m.login)));
  const nameOf = (login: string) => members.find((m) => m.login && lower(m.login) === lower(login))?.name;

  async function change(add: string[], remove: string[]) {
    setBusy(true);
    setError("");
    try {
      await dataRepository.setGithubReviewers(projectId, repoId, number, add, remove);
      setPick("");
      onChanged();
    } catch (e) {
      onAccountError(e);
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
      <span className="font-600" style={muted}>리뷰어</span>
      {requested.length === 0 && <span style={muted}>아직 없어요</span>}
      {requested.map((login) => (
        <span key={login} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full" style={{ background: "var(--secondary)" }}>
          <span className="font-mono">{login}</span>{nameOf(login) && <span style={muted}>({nameOf(login)})</span>}
          <button type="button" disabled={busy} onClick={() => void change([], [login])} className="w-4 h-4 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--border)] disabled:opacity-40"
            aria-label={`${login} 리뷰어에서 빼기`} title="리뷰어에서 빼기">×</button>
        </span>
      ))}
      {options.length > 0 && (
        <span className="inline-flex items-center gap-1">
          <select value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy} className="text-[11px] px-1.5 py-0.5 rounded-md border" style={inputStyle} aria-label="추가할 리뷰어">
            <option value="">팀원 추가…</option>
            {options.map((m) => <option key={m.memberId} value={m.login!}>{m.name} ({m.login})</option>)}
          </select>
          <button type="button" disabled={busy || !pick} onClick={() => void change([pick], [])} className={buttonClass} style={buttonStyle}>{busy ? "바꾸는 중…" : "요청"}</button>
        </span>
      )}
      {error && <span role="alert" style={{ color: "#dc2626" }}>{error}</span>}
    </div>
  );
}

// 새 PR 만들기(내 깃허브 계정으로). 브랜치는 깃허브에 이미 푸시된 것 중에서 고른다.
function NewPullDialog({ projectId, repo, account, members, onConnect, onClose, onCreated }: {
  projectId: string; repo: GithubRepo; account: string | null; members: GithubMember[];
  onConnect: () => void; onClose: () => void; onCreated: (number: number, reviewerError: string | null) => void;
}) {
  const [branches, setBranches] = useState<GithubBranches | null>(null);
  const [loadError, setLoadError] = useState("");
  const [head, setHead] = useState("");
  const [base, setBase] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsAccount, setNeedsAccount] = useState(!account);

  useEffect(() => {
    let active = true;
    dataRepository.listGithubBranches(projectId, repo.id)
      .then((b) => {
        if (!active) return;
        setBranches(b);
        const baseName = b.defaultBranch ?? b.branches[0]?.name ?? "";
        setBase(baseName);
        setHead(b.branches.find((x) => x.name !== baseName)?.name ?? "");
      })
      .catch((e) => { if (active) setLoadError(message(e)); });
    return () => { active = false; };
  }, [projectId, repo.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const candidates = members.filter((m) => m.login && (!account || m.login.toLowerCase() !== account.toLowerCase()));
  const canSubmit = !busy && !needsAccount && !!head && !!base && head !== base && title.trim().length > 0;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    try {
      const created = await dataRepository.createGithubPull(projectId, repo.id, { title: title.trim(), body, head, base, draft, reviewers });
      onCreated(created.number, created.reviewerError);
    } catch (e) {
      if ((e as ErrorWithCode)?.code === "github_not_connected") setNeedsAccount(true);
      setError(message(e));
      setBusy(false);
    }
  }

  const fieldClass = "w-full text-sm px-2.5 py-1.5 rounded-md border";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(15,18,53,0.42)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="new-pull-title" className="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5" style={solidCard}>
        <div className="flex items-center gap-2 mb-1">
          <GithubMark size={16} />
          <h2 id="new-pull-title" className="text-base font-700 flex-1">새 PR 만들기</h2>
          <button type="button" onClick={onClose} disabled={busy} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer hover:bg-[var(--secondary)]" aria-label="닫기">×</button>
        </div>
        <p className="text-xs mb-4 font-mono" style={muted}>{repo.fullName}</p>

        {needsAccount ? (
          <div className="text-sm space-y-3">
            <p>PR은 내 깃허브 계정 이름으로 만들어져요. 먼저 깃허브 계정을 연결해 주세요.</p>
            <button type="button" onClick={onConnect} className={`${buttonClass} inline-flex items-center gap-1.5`} style={primaryStyle}><GithubMark size={13} />깃허브 계정 연결</button>
          </div>
        ) : loadError ? (
          <p role="alert" className="text-sm" style={{ color: "#dc2626" }}>{loadError}</p>
        ) : !branches ? (
          <p role="status" className="text-sm" style={muted}>브랜치를 불러오는 중…</p>
        ) : branches.branches.length < 2 ? (
          <p className="text-sm" style={muted}>비교할 브랜치가 없어요. 작업한 브랜치를 깃허브에 먼저 푸시해 주세요.</p>
        ) : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="text-xs font-600 space-y-1" style={muted}>
                <span>합칠 브랜치(작업한 브랜치)</span>
                <select value={head} onChange={(e) => setHead(e.target.value)} className={`${fieldClass} font-mono`} style={inputStyle}>
                  {branches.branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-600 space-y-1" style={muted}>
                <span>기준 브랜치</span>
                <select value={base} onChange={(e) => setBase(e.target.value)} className={`${fieldClass} font-mono`} style={inputStyle}>
                  {branches.branches.map((b) => <option key={b.name} value={b.name}>{b.name}{b.name === branches.defaultBranch ? " (기본)" : ""}</option>)}
                </select>
              </label>
            </div>
            {head && head === base && <p className="text-[11px]" style={{ color: "#b45309" }}>두 브랜치가 같아요. 다른 브랜치를 골라 주세요.</p>}
            {branches.truncated && <p className="text-[11px]" style={muted}>브랜치가 많아 일부만 보여요.</p>}
            <label className="block text-xs font-600 space-y-1" style={muted}>
              <span>제목</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={256} required className={fieldClass} style={inputStyle} placeholder="무엇을 바꿨는지 한 줄로" autoFocus />
            </label>
            <label className="block text-xs font-600 space-y-1" style={muted}>
              <span>설명 (선택)</span>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={60000} className={`${fieldClass} resize-y`} style={inputStyle} placeholder="바꾼 이유, 확인할 점 등" />
            </label>
            {candidates.length > 0 && (
              <fieldset className="text-xs space-y-1">
                <legend className="font-600 mb-1" style={muted}>리뷰어 (깃허브를 연결한 팀원)</legend>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {candidates.map((m) => (
                    <label key={m.memberId} className="inline-flex items-center gap-1 cursor-pointer">
                      <input type="checkbox" checked={reviewers.includes(m.login!)}
                        onChange={(e) => setReviewers((r) => (e.target.checked ? [...r, m.login!] : r.filter((x) => x !== m.login)))} />
                      {m.name} <span className="font-mono" style={muted}>({m.login})</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> 초안(Draft)으로 만들기</label>
            {error && <p role="alert" className="text-xs" style={{ color: "#dc2626" }}>{error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} disabled={busy} className={buttonClass} style={buttonStyle}>취소</button>
              <button type="submit" disabled={!canSubmit} className={buttonClass} style={primaryStyle}>{busy ? "만드는 중…" : "PR 만들기"}</button>
            </div>
          </form>
        )}
        {needsAccount && error && <p role="alert" className="text-xs mt-3" style={{ color: "#dc2626" }}>{error}</p>}
      </div>
    </div>
  );
}

function PullView({ projectId, repo, number, refreshKey, account, onBack, onConnect, onAccountError, onSubmitted, canEditReviewers }: {
  projectId: string; repo: GithubRepo; number: number; refreshKey: number; account: string | null;
  onBack: () => void; onConnect: () => void; onAccountError: (e: unknown) => void; onSubmitted: () => void; canEditReviewers: boolean;
}) {
  const storageKey = draftKey(projectId, repo.id, number);
  const [detail, setDetail] = useState<GithubPullDetail | null>(null);
  const [newer, setNewer] = useState<GithubPullDetail | null>(null); // 새 커밋이 올라온 내용(사용자가 "새 버전 보기"를 누를 때까지 보류)
  const [failed, setFailed] = useState("");
  const [review, setReview] = useState<SavedReview>(() => loadReview(storageKey));
  const [selection, setSelection] = useState<Selection | null>(null);
  const [composerText, setComposerText] = useState("");
  const [viewed, setViewed] = useState<string[]>(() => readJson<string[]>(viewedKey(repo.id, number), []));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [wrap, setWrap] = useState(false);
  const [hintHidden, setHintHidden] = useState(() => readJson<boolean>(HINT_KEY, false));
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [confirm, confirmDialog] = useConfirm();
  const shownSha = useRef<string | null>(null);
  const [members, setMembers] = useState<GithubMember[]>([]);
  useEffect(() => {
    let active = true;
    dataRepository.listGithubMembers(projectId).then((list) => { if (active) setMembers(list); }).catch(() => { /* 멘션 후보는 보조 기능 */ });
    return () => { active = false; };
  }, [projectId]);
  // 멘션 후보: 깃허브를 연결한 팀원(앱 이름과 함께) + 이 PR에 참여한 사람(작성자·리뷰어·코멘트 작성자)
  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const list: MentionCandidate[] = members.filter((m) => m.login).map((m) => ({ login: m.login!, name: m.name }));
    const others = [detail?.pull.user?.login, ...(detail?.pull.requestedReviewers ?? []), ...(detail?.reviews ?? []).map((r) => r.user?.login), ...(detail?.comments ?? []).map((c) => c.user?.login)];
    for (const login of others) if (login && !login.endsWith("[bot]")) list.push({ login });
    return list.filter((c) => !account || c.login.toLowerCase() !== account.toLowerCase());
  }, [members, detail, account]);

  // 주변 코드 펼치기: 파일마다 한 번 읽어 두고, 구간마다 펼친 줄 수를 기억한다. 보는 커밋이 바뀌면 모두 비운다.
  const [contexts, setContexts] = useState<Record<string, FileContext>>({});
  const [reveals, setReveals] = useState<Record<string, Record<number, GapReveal>>>({});
  const loadingFiles = useRef(new Set<string>());
  const shownHead = detail?.pull.headSha ?? null;
  useEffect(() => { setContexts({}); setReveals({}); loadingFiles.current.clear(); }, [shownHead]);

  async function expandGap(path: string, gap: number, how: "up" | "down" | "all") {
    setReveals((r) => {
      const cur = r[path]?.[gap] ?? { top: 0, bottom: 0 };
      const next = how === "all" ? { top: Number.MAX_SAFE_INTEGER, bottom: 0 } : how === "down" ? { ...cur, top: cur.top + EXPAND_STEP } : { ...cur, bottom: cur.bottom + EXPAND_STEP };
      return { ...r, [path]: { ...r[path], [gap]: next } };
    });
    const ctx = contexts[path];
    if ((ctx && ctx.status !== "error") || loadingFiles.current.has(path)) return;
    loadingFiles.current.add(path);
    const head = shownSha.current;
    setContexts((c) => ({ ...c, [path]: { status: "loading" } }));
    try {
      const file = await dataRepository.getGithubFile(projectId, repo.id, number, path);
      if (head !== shownSha.current) return; // 그사이 다른 버전으로 바꿨다
      // 서버는 PR의 지금 최신 커밋을 읽는다. 보고 있는 버전과 다르면 줄이 어긋나므로 채우지 않는다.
      if (file.sha !== head) { setContexts((c) => ({ ...c, [path]: { status: "error", message: "새 커밋이 올라와서 지금 보는 버전의 코드를 펼칠 수 없어요. 새 버전을 본 뒤 다시 펼쳐 주세요." } })); return; }
      setContexts((c) => ({ ...c, [path]: { status: "ready", lines: splitFileLines(file.text) } }));
    } catch (e) {
      if (head === shownSha.current) setContexts((c) => ({ ...c, [path]: { status: "error", message: message(e) } }));
    } finally {
      loadingFiles.current.delete(path);
    }
  }

  useEffect(() => { writeJson(storageKey, review.drafts.length > 0 || review.body.trim() ? review : null); }, [storageKey, review]);
  useEffect(() => { writeJson(viewedKey(repo.id, number), viewed.length > 0 ? viewed : null); }, [repo.id, number, viewed]);

  useEffect(() => {
    let active = true;
    dataRepository.getGithubPull(projectId, repo.id, number)
      .then((d) => {
        if (!active) return;
        setFailed("");
        // 보고 있는 커밋과 다른 새 커밋이면 바로 바꾸지 않는다(보던 diff·담은 코멘트의 줄 번호가 어긋나지 않게).
        if (shownSha.current && d.pull.headSha !== shownSha.current) { setNewer(d); return; }
        shownSha.current = d.pull.headSha;
        setNewer(null);
        setDetail(d);
      })
      .catch((e) => { if (active) setFailed(message(e)); });
    return () => { active = false; };
  }, [projectId, repo.id, number, refreshKey]);

  // 쓰던 줄 코멘트가 있으면 페이지를 떠나기 전에 묻는다(담은 코멘트·리뷰 내용은 저장돼 있다).
  useEffect(() => {
    if (!composerText.trim()) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [composerText]);

  const showNewer = () => {
    if (!newer) return;
    shownSha.current = newer.pull.headSha;
    setDetail(newer);
    setNewer(null);
    setSelection(null);
  };

  async function discardComposer(): Promise<boolean> {
    if (!composerText.trim()) return true;
    if (!(await confirm({ title: "쓰던 코멘트 버리기", message: "아직 담지 않은 코멘트가 있어요. 버리고 다른 줄로 옮길까요?", confirmLabel: "버리기" }))) return false;
    setComposerText("");
    return true;
  }

  // 범위는 같은 쪽·같은 덩어리 안에서만 넓힌다(깃허브 규칙). 다른 덩어리를 Shift+클릭하면 거기서 새로 시작한다.
  async function pickLine(path: string, side: DiffSide, line: number, hunk: number, extend: boolean) {
    if (extend && selection && selection.path === path && selection.side === side && selection.hunk === hunk) {
      const lo = Math.min(selection.start, selection.end, line);
      const hi = Math.max(selection.start, selection.end, line);
      setSelection({ ...selection, start: lo, end: hi });
      return;
    }
    if (!(await discardComposer())) return;
    setSelection({ path, side, start: line, end: line, hunk });
  }

  async function goBack() {
    if (await discardComposer()) onBack();
  }

  function setFileViewed(path: string, value: boolean) {
    setViewed((list) => value ? [...list.filter((x) => x !== path), path] : list.filter((x) => x !== path));
    setExpanded((m) => { const next = { ...m }; delete next[path]; return next; }); // 확인함을 바꾸면 접힘도 그 기본값으로
  }

  const clearDrafts = () => setReview((r) => ({ ...r, sha: null, drafts: [] }));

  async function closeComposer() {
    if (!(await discardComposer())) return;
    setSelection(null);
  }

  function addDraft() {
    if (!selection || !composerText.trim() || !detail) return;
    const draft: Draft = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      path: selection.path, side: selection.side, line: selection.end, body: composerText.trim(),
      ...(selection.start < selection.end ? { startLine: selection.start } : {}),
    };
    // 처음 담을 때 보고 있던 커밋을 기억해 두고, 리뷰는 그 커밋 기준으로 올린다.
    setReview((r) => ({ ...r, sha: r.drafts.length === 0 ? detail.pull.headSha : r.sha ?? detail.pull.headSha, drafts: [...r.drafts, draft] }));
    setComposerText("");
    setSelection(null);
  }

  function jumpTo(path: string) {
    setExpanded((m) => ({ ...m, [path]: true }));
    requestAnimationFrame(() => document.getElementById(fileAnchorId(path))?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  async function submit(effectiveEvent: ReviewEvent) {
    if (!detail) return;
    setSubmitting(true);
    setSubmitError("");
    setSubmitted("");
    try {
      const commitId = review.drafts.length > 0 && review.sha ? review.sha : detail.pull.headSha;
      const comments = review.drafts.map(({ id: _id, ...c }) => c);
      const result = await dataRepository.submitGithubReview(projectId, repo.id, number, { event: effectiveEvent, body: review.body.trim(), commitId, comments });
      setReview(emptyReview);
      setSubmitted(result.htmlUrl);
      setSubmitOpen(false);
      onSubmitted();
    } catch (e) {
      onAccountError(e);
      setSubmitError(message(e));
    } finally { setSubmitting(false); }
  }

  // 재리뷰: 내가 마지막으로 리뷰한 커밋(깃허브 리뷰의 commit_id) 이후 바뀐 부분만 보기. 지금 커밋과 같으면 없음.
  const lastReviewedSha = useMemo(() => {
    if (!account || !detail) return null;
    const mine = detail.reviews
      .filter((r) => r.commitId && r.user?.login?.toLowerCase() === account.toLowerCase())
      .sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
    const sha = mine.at(-1)?.commitId ?? null;
    return sha && sha !== detail.pull.headSha ? sha : null;
  }, [detail, account]);
  const [since, setSince] = useState<GithubCompare | null>(null);
  const [sinceLoading, setSinceLoading] = useState(false);
  const [sinceError, setSinceError] = useState("");
  useEffect(() => { setSince(null); }, [detail?.pull.headSha]); // 새 커밋을 보면 비교 보기는 끈다
  async function toggleSince() {
    if (since) { setSince(null); setExpanded({}); return; }
    if (!lastReviewedSha) return;
    if (!(await discardComposer())) return;
    setSinceLoading(true);
    setSinceError("");
    try { setSince(await dataRepository.compareGithubPull(projectId, repo.id, number, lastReviewedSha)); setSelection(null); setExpanded({}); }
    catch (e) { setSinceError(message(e)); }
    finally { setSinceLoading(false); }
  }
  const viewFiles = since ? since.files : detail?.files ?? [];

  // 파일별 펼침 기본값: 확인한 파일·이진 파일은 접고, 큰 파일과 줄 수 예산을 넘는 파일도 접는다.
  const plan = useMemo(() => {
    const result = new Map<string, { lines: DiffLine[]; autoOpen: boolean; reason: string | null }>();
    let budget = AUTO_OPEN_TOTAL_LINES;
    for (const f of viewFiles) {
      const lines = f.patch ? parsePatch(f.patch) : [];
      let reason: string | null = null;
      if (f.status === "removed") reason = "삭제된 파일이라 접어 두었어요";
      else if (lines.length > AUTO_OPEN_FILE_LINES) reason = "큰 파일이라 접어 두었어요";
      else if (lines.length > budget) reason = "바뀐 줄이 많아 접어 두었어요";
      if (!reason) budget -= lines.length;
      result.set(f.filename, { lines, autoOpen: !reason, reason });
    }
    return result;
  }, [viewFiles]);

  // 코멘트를 파일·자리별로 묶는다. diff에서 자리를 못 찾은 코멘트(지난 커밋 등)는 따로 모은다.
  const placed = useMemo(() => {
    const byFile = new Map<string, Map<string, GithubReviewComment[]>>();
    const unplaced: GithubReviewComment[] = [];
    const counts = new Map<string, number>();
    for (const c of since ? [] : detail?.comments ?? []) { // 비교 보기에서는 줄 위치가 달라서 기존 대화를 겹쳐 그리지 않는다
      if (c.inReplyToId !== null) continue;
      const lines = plan.get(c.path)?.lines;
      const key = c.line !== null ? anchorKey(c.side, c.line) : null;
      const found = key && lines?.some((l) => anchorKeysOf(l).includes(key));
      if (!found || !key) { unplaced.push(c); continue; }
      let map = byFile.get(c.path);
      if (!map) byFile.set(c.path, (map = new Map()));
      map.set(key, [...(map.get(key) ?? []), c]);
      if (!c.thread?.resolved) counts.set(c.path, (counts.get(c.path) ?? 0) + 1);
    }
    return { byFile, unplaced, counts };
  }, [detail?.comments, plan, since]);

  if (failed && !detail) return <div className="p-8 text-center text-sm" style={{ ...cardStyle, color: "#dc2626" }}>{failed} <button type="button" onClick={onBack} className={`${buttonClass} ml-2`} style={buttonStyle}>← PR 목록</button></div>;
  if (!detail) return <PullDetailSkeleton />;

  const { pull } = detail;
  const isOpen = pull.state === "open";
  const isOwn = !!account && !!pull.user && account.toLowerCase() === pull.user.login.toLowerCase();
  const event: ReviewEvent = isOwn ? "COMMENT" : review.event;
  const draftCount = review.drafts.length;
  // 담은 코멘트가 보고 있는 것과 다른(이전) 커밋 기준이면 diff에는 안 보이고, 제출하면 그 커밋에 달린다. 섞이지 않게 새 줄 코멘트는 막는다.
  const staleDrafts = draftCount > 0 && !!review.sha && review.sha !== pull.headSha;
  const draftsOnScreen = staleDrafts ? [] : review.drafts;
  const canComment = isOpen && !staleDrafts && !since; // 비교 보기의 줄 번호는 PR 전체 변경과 달라서 코멘트는 전체 보기에서만
  const viewedSet = new Set(viewed);
  const canSubmit = !submitting && !(event === "REQUEST_CHANGES" && !review.body.trim()) && !(event === "COMMENT" && !review.body.trim() && draftCount === 0) && draftCount <= MAX_LINE_COMMENTS;

  return (
    <MentionContext.Provider value={mentionCandidates}>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {confirmDialog}
      {/* 왼쪽: 변경 파일 목록(넓은 화면). 좁은 화면은 위의 "파일로 이동" 선택 상자를 쓴다 */}
      <aside className="hidden lg:block lg:col-span-3 sticky top-2" aria-label="변경 파일">
        <WindowPanel id="review-files" title={since ? `지난 리뷰 이후 바뀐 파일 ${viewFiles.length}개` : `변경 파일 ${viewFiles.length}개`} style={cardStyle} bodyClassName="p-2">
          <div className="px-1.5 pb-2 text-[11px]" style={muted}>확인 {viewFiles.filter((f) => viewedSet.has(f.filename)).length}/{viewFiles.length}</div>
          <ul className="flex flex-col max-h-[70vh] overflow-y-auto">
            {viewFiles.map((f) => {
              const slash = f.filename.lastIndexOf("/");
              const count = (placed.counts.get(f.filename) ?? 0) + draftsOnScreen.filter((d) => d.path === f.filename).length;
              return (
                <li key={f.filename} className="flex items-center gap-1.5 px-1.5 py-1 rounded-md hover:bg-[var(--secondary)]">
                  <input type="checkbox" checked={viewedSet.has(f.filename)} aria-label={`${f.filename} 확인함`} title="확인함(접기)"
                    onChange={(e) => setFileViewed(f.filename, e.target.checked)} />
                  <button type="button" onClick={() => jumpTo(f.filename)} className="flex-1 min-w-0 text-left cursor-pointer" title={f.filename}>
                    <span className="block text-xs font-600 truncate" style={{ opacity: viewedSet.has(f.filename) ? 0.55 : 1 }}>{f.filename.slice(slash + 1)}</span>
                    {slash > 0 && <span className="block text-[10px] truncate font-mono" style={muted}>{f.filename.slice(0, slash)}</span>}
                  </button>
                  {count > 0 && <span className="text-[10px] shrink-0" style={{ color: "var(--primary-text)" }}>💬{count}</span>}
                  <FileStatusDot status={f.status} />
                </li>
              );
            })}
          </ul>
        </WindowPanel>
      </aside>

      <div className="lg:col-span-9 min-w-0 flex flex-col gap-3 pb-24">
        <div className="p-4" style={cardStyle}>
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <button type="button" onClick={() => void goBack()} className={buttonClass} style={buttonStyle}>← PR 목록</button>
            <span className="flex-1" />
            {lastReviewedSha && (
              <button type="button" onClick={() => void toggleSince()} disabled={sinceLoading} aria-pressed={!!since} className={buttonClass}
                style={since ? { ...buttonStyle, borderColor: "var(--primary)", background: "var(--diff-select)" } : buttonStyle} title="내가 마지막으로 리뷰한 뒤에 올라온 커밋만 모아 봐요">
                {sinceLoading ? "불러오는 중…" : since ? "전체 변경 보기" : "내 지난 리뷰 이후만 보기"}
              </button>
            )}
            <label className="text-xs flex items-center gap-1 cursor-pointer" style={muted}><input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} /> 줄 바꿈</label>
            <a href={pull.htmlUrl} target="_blank" rel="noreferrer" className={buttonClass} style={buttonStyle}>깃허브에서 열기 ↗</a>
          </div>
          <div className="flex items-start gap-2">
            <PullBadge pull={pull} />
            <h2 className="text-base md:text-lg font-700 break-words min-w-0 flex-1 leading-snug">{pull.title} <span className="font-500" style={muted}>#{pull.number}</span></h2>
          </div>
          <div className="text-xs mt-1.5 flex flex-wrap gap-x-3 gap-y-1" style={muted}>
            <span>{pull.user?.login ?? "알 수 없음"} · {timeAgo(pull.createdAt)}</span>
            <span className="font-mono">{pull.headRef} → {pull.baseRef}</span>
            <span>커밋 {pull.commits} · 파일 {pull.changedFiles}</span>
            <span><span style={{ color: "var(--diff-add-fg)" }}>+{pull.additions}</span> <span style={{ color: "var(--diff-del-fg)" }}>−{pull.deletions}</span></span>
          </div>
          <ReviewStatusRow pull={pull} reviews={detail.reviews} checks={detail.checks} unresolved={detail.comments.filter((c) => c.inReplyToId === null && c.thread && !c.thread.resolved).length} account={account} />
          {isOpen && canEditReviewers && account && (
            <ReviewerEditor projectId={projectId} repoId={repo.id} number={number} requested={pull.requestedReviewers} author={pull.user?.login ?? null}
              members={members} onAccountError={onAccountError} onChanged={onSubmitted} />
          )}
          {!isOpen && (
            <div className="mt-3 px-3 py-2 rounded-md text-xs flex items-center gap-2" style={{ background: "var(--secondary)", ...muted }}>
              <span aria-hidden="true" style={{ color: pull.merged ? "#8b5cf6" : "#dc2626" }}>{pull.merged ? "⇄" : "⊘"}</span>
              <span className="flex-1">{pull.merged ? "병합된 PR이에요." : "닫힌 PR이에요."} 새 줄 코멘트는 달 수 없고 기존 대화에 답글만 남길 수 있어요.
                {draftCount > 0 && <> 올릴 수 없는 담은 코멘트 {draftCount}개가 남아 있어요.</>}</span>
              {draftCount > 0 && <button type="button" onClick={clearDrafts} className={buttonClass} style={buttonStyle}>지우기</button>}
            </div>
          )}
          {(pull.bodyHtml || pull.body) && <GithubBody html={pull.bodyHtml} text={pull.body} className="text-sm mt-3" />}
          {detail.reviews.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2 border-t pt-3" style={{ borderColor: "var(--border)" }}>
              {detail.reviews.map((r) => {
                const s = reviewStateLabel[r.state] ?? reviewStateLabel.COMMENTED;
                return (
                  <li key={r.id} className="text-xs flex gap-2">
                    {r.user?.avatarUrl ? <img src={r.user.avatarUrl} alt="" className="w-5 h-5 rounded-full shrink-0" /> : <span className="w-5 h-5 shrink-0" />}
                    <div className="min-w-0">
                      <span className="font-700">{r.user?.login ?? "알 수 없음"}</span> <span className="font-600" style={{ color: s.color }}>{s.icon} {s.label}</span>{" "}
                      <span style={muted}>{timeAgo(r.submittedAt)}</span>
                      {(r.bodyHtml || r.body) && <GithubBody html={r.bodyHtml} text={r.body} className="mt-0.5" />}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {newer && (
          <div>
            <Banner tone="info" text={`새 커밋이 올라왔어요. 지금 보는 코드는 이전 버전입니다.${draftCount > 0 ? ` 담아 둔 코멘트 ${draftCount}개는 이전 버전 기준으로 올라가요.` : ""}`}>
              <button type="button" onClick={showNewer} className={buttonClass} style={primaryStyle}>새 버전 보기</button>
            </Banner>
          </div>
        )}
        {staleDrafts && isOpen && (
          <Banner tone="info" text={`담아 둔 코멘트 ${draftCount}개는 이전 버전(${review.sha!.slice(0, 7)}) 기준이라 지금 diff에는 보이지 않아요. 제출하면 그 버전에 달려요. 새 줄 코멘트는 제출하거나 지운 뒤에 담을 수 있어요.`}>
            <button type="button" onClick={() => setSubmitOpen(true)} className={buttonClass} style={primaryStyle}>제출하러 가기</button>
            <button type="button" onClick={clearDrafts} className={buttonClass} style={buttonStyle}>지우기</button>
          </Banner>
        )}
        {since && (
          <Banner tone="info" text={`내 지난 리뷰(${since.base.slice(0, 7)}) 이후 커밋 ${since.commits.length}개만 보고 있어요.${since.status === "diverged" ? " 그 사이 기록이 바뀌어(강제 푸시) 정확하지 않을 수 있어요." : ""} 이 보기에서는 줄 코멘트를 달 수 없어요.`}>
            <button type="button" onClick={() => void toggleSince()} className={buttonClass} style={buttonStyle}>전체 변경 보기</button>
          </Banner>
        )}
        {since && since.commits.length > 0 && (
          <ul className="text-[11px] -mt-1 mb-1 flex flex-col gap-0.5 px-1" style={muted}>
            {since.commits.slice(-8).map((c) => <li key={c.sha} className="truncate"><span className="font-mono">{c.sha.slice(0, 7)}</span> {c.message}{c.author ? ` · ${c.author}` : ""}</li>)}
          </ul>
        )}
        {sinceError && <Banner tone="error" text={sinceError} onClose={() => setSinceError("")} />}
        {failed && <Banner tone="error" text={`새로 고치지 못했습니다: ${failed}`} onClose={() => setFailed("")} />}
        {detail.filesTruncated && <p className="text-xs" style={{ color: "#b45309" }}>파일이 많아 일부만 보여 줘요. 나머지는 깃허브에서 확인해 주세요.</p>}

        {/* 좁은 화면: 파일로 이동 */}
        <select className="lg:hidden text-xs px-2 py-1.5 rounded-md border" style={inputStyle} value="" aria-label="파일로 이동" onChange={(e) => { if (e.target.value) jumpTo(e.target.value); }}>
          <option value="">파일로 이동… ({viewFiles.length}개)</option>
          {viewFiles.map((f) => <option key={f.filename} value={f.filename}>{f.filename}</option>)}
        </select>

        {canComment && !hintHidden && (
          <div className="text-xs px-3 py-2 rounded-md flex items-center gap-2" style={{ background: "var(--diff-select)" }}>
            <span className="flex-1">줄 번호(<b style={{ color: "var(--primary-text)" }}>+</b>)를 누르면 그 줄에 코멘트를 담을 수 있어요. <b>Shift+클릭</b>으로 여러 줄을 고를 수 있어요.</span>
            <button type="button" onClick={() => { setHintHidden(true); writeJson(HINT_KEY, true); }} className="cursor-pointer font-600" style={muted}>알겠어요</button>
          </div>
        )}

        {!since && placed.unplaced.length > 0 && (
          <details className="px-4 py-3" style={cardStyle}>
            <summary className="text-xs font-700 cursor-pointer">지난 커밋에 달린 코멘트 {placed.unplaced.length}개</summary>
            <div className="mt-2">
              {placed.unplaced.map((c) => <Thread key={c.id} root={c} all={detail.comments} projectId={projectId} repoId={repo.id} number={number} canWrite={!!account} onAccountError={onAccountError} onReplied={onSubmitted} showPath />)}
            </div>
          </details>
        )}

        {viewFiles.map((file) => {
          const info = plan.get(file.filename)!;
          const open = expanded[file.filename] ?? (info.autoOpen && !viewedSet.has(file.filename));
          return (
            <FileDiff
              key={file.filename}
              file={file}
              lines={info.lines}
              open={open}
              collapsedReason={viewedSet.has(file.filename) ? "확인한 파일이라 접어 두었어요" : info.reason}
              onToggle={() => setExpanded((m) => ({ ...m, [file.filename]: !open }))}
              viewed={viewedSet.has(file.filename)}
              onViewed={(v) => setFileViewed(file.filename, v)}
              comments={placed.byFile.get(file.filename)}
              commentCount={placed.counts.get(file.filename) ?? 0}
              drafts={draftsOnScreen.filter((d) => d.path === file.filename)}
              selection={selection?.path === file.filename ? selection : null}
              canComment={canComment}
              wrap={wrap}
              composerText={composerText}
              setComposerText={setComposerText}
              onPick={(side, line, hunk, extend) => void pickLine(file.filename, side, line, hunk, extend)}
              onExtendUp={() => {
                if (!selection) return;
                const prev = info.lines.map(anchorOf).map((a, i) => (a && info.lines[i].hunk === selection.hunk ? a : null))
                  .filter((a): a is { side: DiffSide; line: number } => !!a && a.side === selection.side && a.line < selection.start).pop();
                if (prev) setSelection({ ...selection, start: prev.line });
              }}
              onAddDraft={addDraft}
              onCloseComposer={() => void closeComposer()}
              onRemoveDraft={(id) => setReview((r) => ({ ...r, drafts: r.drafts.filter((d) => d.id !== id) }))}
              context={contexts[file.filename]}
              reveal={reveals[file.filename]}
              onExpand={(gap, how) => void expandGap(file.filename, gap, how)}
              thread={(c) => <Thread key={c.id} root={c} all={detail.comments} projectId={projectId} repoId={repo.id} number={number} canWrite={!!account} onAccountError={onAccountError} onReplied={onSubmitted} />}
            />
          );
        })}

        {submitted && <Banner tone="ok" text="리뷰를 올렸습니다." onClose={() => setSubmitted("")}><a href={submitted} target="_blank" rel="noreferrer" className="underline font-600">깃허브에서 보기 ↗</a></Banner>}

        {/* 리뷰 제출: 평소엔 한 줄 막대, 누르면 위로 펼친다 */}
        {isOpen && (
          <div className="sticky bottom-2 z-20 flex justify-end">
            <div className="w-full md:w-[30rem] flex flex-col" style={{ ...solidCard, border: "1px solid var(--border)", boxShadow: "0 12px 40px rgba(34,42,58,0.25)" }}>
              {submitOpen && account && (
                <div className="p-3 flex flex-col gap-2 border-b max-h-[60vh] overflow-y-auto" style={{ borderColor: "var(--border)" }}>
                  {draftCount > 0 && (
                    <div>
                      <div className="text-[11px] font-700 mb-1" style={muted}>담은 코멘트 {draftCount}개</div>
                      <ul className="flex flex-col gap-1">
                        {review.drafts.map((d) => (
                          <li key={d.id} className="text-xs flex items-start gap-2 px-2 py-1 rounded-md" style={{ background: "var(--secondary)" }}>
                            <button type="button" onClick={() => jumpTo(d.path)} className="flex-1 min-w-0 text-left cursor-pointer">
                              <span className="font-mono text-[11px]" style={muted}>{d.path.split("/").pop()}:{rangeLabel(d.startLine, d.line)}</span>
                              {staleDrafts && <span className="ml-1 text-[10px] px-1 rounded" style={{ background: "var(--diff-select)" }}>이전 버전</span>}
                              <span className="block truncate">{d.body}</span>
                            </button>
                            <button type="button" onClick={() => setReview((r) => ({ ...r, drafts: r.drafts.filter((x) => x.id !== d.id) }))} className="text-[11px] cursor-pointer shrink-0" style={muted}>삭제</button>
                          </li>
                        ))}
                      </ul>
                      {draftCount > MAX_LINE_COMMENTS && <p className="text-[11px] mt-1" style={{ color: "#dc2626" }}>줄 코멘트는 한 번에 {MAX_LINE_COMMENTS}개까지 올릴 수 있어요.</p>}
                    </div>
                  )}
                  <MentionTextarea value={review.body} onChange={(text) => setReview((r) => ({ ...r, body: text }))} rows={3} maxLength={60000} placeholder="전체 의견 (선택) · @로 팀원 언급" aria-label="리뷰 내용"
                    className="w-full text-sm px-3 py-2 rounded-md border outline-none resize-y" style={inputStyle} />
                  <div role="radiogroup" aria-label="리뷰 종류" className="grid grid-cols-3 gap-1.5">
                    {eventOptions.map((o) => {
                      const disabled = isOwn && o.value !== "COMMENT";
                      const active = event === o.value;
                      return (
                        <button key={o.value} type="button" role="radio" aria-checked={active} disabled={disabled} onClick={() => setReview((r) => ({ ...r, event: o.value }))}
                          className="text-left px-2 py-1.5 rounded-md border cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                          style={{ borderColor: active ? "var(--primary)" : "var(--border)", background: active ? "var(--diff-select)" : "transparent" }}>
                          <span className="block text-xs font-700">{disabled ? "🔒 " : ""}{o.label}</span>
                          <span className="block text-[10px]" style={muted}>{o.detail}</span>
                        </button>
                      );
                    })}
                  </div>
                  {isOwn && <p className="text-[11px]" style={muted}>내가 만든 PR은 승인하거나 변경을 요청할 수 없어요(깃허브 규칙). 코멘트로 남겨 주세요.</p>}
                  {event === "REQUEST_CHANGES" && !review.body.trim() && <p className="text-[11px]" style={{ color: "#b45309" }}>변경 요청에는 무엇을 고칠지 전체 의견에 적어 주세요.</p>}
                  {submitError && (
                    <p role="alert" className="text-xs flex items-center gap-2" style={{ color: "#dc2626" }}>
                      <span className="flex-1">{submitError}</span>
                      <button type="button" onClick={() => void submit(event)} className="underline cursor-pointer font-600">다시 시도</button>
                    </p>
                  )}
                  <button type="button" onClick={() => void submit(event)} disabled={!canSubmit} className={buttonClass} style={primaryStyle}>{submitting ? "올리는 중…" : "리뷰 제출"}</button>
                </div>
              )}
              <div className="flex items-center gap-2 px-3 py-2">
                {account ? (
                  <>
                    <span className="text-xs flex-1 min-w-0" style={muted}>
                      {draftCount > 0 ? <>담은 코멘트 <b style={{ color: "var(--primary-text)" }}>{draftCount}개</b> · 아직 올라가지 않았어요</> : "줄을 눌러 코멘트를 담거나 전체 의견만 남길 수 있어요"}
                    </span>
                    <button type="button" onClick={() => setSubmitOpen((v) => !v)} aria-expanded={submitOpen} className={buttonClass} style={primaryStyle}>{submitOpen ? "접기 ▾" : "리뷰 제출 ▴"}</button>
                  </>
                ) : (
                  <>
                    <span className="text-xs flex-1 min-w-0" style={muted}>{draftCount > 0 ? `담은 코멘트 ${draftCount}개를 올리려면` : "리뷰를 올리려면"} 깃허브 계정을 연결해 주세요.</span>
                    <button type="button" onClick={onConnect} className={buttonClass} style={primaryStyle}>계정 연결</button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
    </MentionContext.Provider>
  );
}

// 깃허브 본문: 깃허브가 그린 HTML이 있으면 허용 목록으로 걸러서(마크다운·코드 블록·체크리스트), 없으면 글자 그대로.
function GithubBody({ html, text, className = "" }: { html?: string | null; text: string; className?: string }) {
  const safe = useMemo(() => (html ? sanitizeGithubHtml(html) : null), [html]);
  if (safe !== null) return <div className={`gh-body ${className}`} dangerouslySetInnerHTML={{ __html: safe }} />;
  return <p className={`whitespace-pre-wrap break-words ${className}`}>{text}</p>;
}

// @멘션 자동완성 후보(팀원 깃허브 아이디 + 이 PR 참여자). PullView가 채우고 입력창(MentionTextarea)이 읽는다.
const MentionContext = createContext<MentionCandidate[]>([]);

// @를 치면 아래에 후보가 뜨는 입력창. ↑↓로 고르고 Enter·Tab으로 넣는다. 후보가 떠 있을 때의 Esc는 목록만 닫는다.
function MentionTextarea({ value, onChange, onKeyDown, textareaRef, className, ...rest }: {
  value: string; onChange: (text: string) => void; onKeyDown?: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => void; textareaRef?: Ref<HTMLTextAreaElement>;
  className?: string; rows?: number; maxLength?: number; placeholder?: string; "aria-label"?: string; autoFocus?: boolean; style?: CSSProperties;
}) {
  const candidates = useContext(MentionContext);
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const options = query ? filterMentionCandidates(candidates, query.query) : [];
  const open = options.length > 0;
  const listId = useMemo(() => `mention-${Math.random().toString(36).slice(2, 8)}`, []);

  function sync(el: HTMLTextAreaElement) {
    const at = el.selectionStart ?? el.value.length;
    setCaret(at);
    setQuery(mentionQueryAt(el.value, at));
    setActive(0);
  }
  function pick(login: string) {
    if (!query) return;
    const next = applyMention(value, query, caret, login);
    onChange(next.text);
    setQuery(null);
    requestAnimationFrame(() => { const el = inner.current; if (el) { el.focus(); el.setSelectionRange(next.caret, next.caret); } });
  }
  const setRefs = (el: HTMLTextAreaElement | null) => {
    inner.current = el;
    if (typeof textareaRef === "function") textareaRef(el);
    else if (textareaRef) (textareaRef as { current: HTMLTextAreaElement | null }).current = el;
  };
  return (
    <div className="relative">
      <textarea
        {...rest}
        ref={setRefs}
        value={value}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); sync(e.target); }}
        onClick={(e) => sync(e.currentTarget)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (i + 1) % options.length); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (i - 1 + options.length) % options.length); return; }
            if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") { e.preventDefault(); pick(options[active].login); return; }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setQuery(null); return; }
          }
          onKeyDown?.(e);
        }}
        className={className}
      />
      {open && (
        <ul id={listId} role="listbox" aria-label="멘션할 사람" className="absolute left-0 z-30 mt-1 w-64 max-w-full py-1 text-xs" style={{ ...solidCard, border: "1px solid var(--border)" }}>
          {options.map((o, i) => (
            <li key={o.login} role="option" aria-selected={i === active}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(o.login); }} onMouseEnter={() => setActive(i)}
                className="w-full text-left px-2.5 py-1.5 flex items-center gap-2 cursor-pointer" style={{ background: i === active ? "var(--diff-select)" : undefined }}>
                <span className="font-600 font-mono">@{o.login}</span>
                {o.name && <span className="truncate" style={muted}>{o.name}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const fileAnchorId = (path: string) => `cr-file-${path.replace(/[^A-Za-z0-9_-]/g, "_")}`;

function FileStatusDot({ status }: { status: string }) {
  const [label, color] = status === "added" ? ["추가", "var(--diff-add-fg)"] : status === "removed" ? ["삭제", "var(--diff-del-fg)"] : status === "renamed" ? ["이름 변경", "#8b5cf6"] : ["수정", "#b45309"];
  return <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} title={label} aria-label={label} role="img" />;
}

function FileDiff({ file, lines, open, collapsedReason, onToggle, viewed, onViewed, comments, commentCount, drafts, selection, canComment, wrap, composerText, setComposerText, onPick, onExtendUp, onAddDraft, onCloseComposer, onRemoveDraft, thread, context, reveal, onExpand }: {
  file: GithubPullFile; lines: DiffLine[]; open: boolean; collapsedReason: string | null; onToggle: () => void; viewed: boolean; onViewed: (v: boolean) => void;
  comments: Map<string, GithubReviewComment[]> | undefined; commentCount: number; drafts: Draft[]; selection: Selection | null; canComment: boolean; wrap: boolean;
  composerText: string; setComposerText: (text: string) => void; onPick: (side: DiffSide, line: number, hunk: number, extend: boolean) => void; onExtendUp: () => void;
  onAddDraft: () => void; onCloseComposer: () => void; onRemoveDraft: (id: string) => void; thread: (root: GithubReviewComment) => ReactNode;
  context?: FileContext; reveal?: Record<number, GapReveal>; onExpand: (gap: number, how: "up" | "down" | "all") => void;
}) {
  const count = commentCount + drafts.length;
  const draftsByKey = useMemo(() => {
    const map = new Map<string, Draft[]>();
    for (const d of drafts) { const key = anchorKey(d.side, d.line); map.set(key, [...(map.get(key) ?? []), d]); }
    return map;
  }, [drafts]);
  // 삭제된 파일은 펼칠 새 내용이 없다. 그 밖에는 diff 사이 숨은 줄 자리에 펼치기 버튼을 둔다.
  const expandable = file.status !== "removed";
  const fileLines = context?.status === "ready" ? context.lines : null;
  const rows = useMemo(() => (expandable ? diffRows(lines, fileLines, reveal) : lines.map((line, index) => ({ type: "line" as const, line, index }))), [expandable, lines, fileLines, reveal]);
  const lastGap = useMemo(() => lines.filter((l) => l.kind === "hunk").length, [lines]);

  return (
    <section id={fileAnchorId(file.filename)} style={{ ...cardStyle, scrollMarginTop: 8 }} aria-label={file.filename}>
      <div className="sticky top-0 z-10 flex items-center gap-2 px-4 py-2.5 border-b" style={{ background: "var(--card)", borderColor: open ? "var(--border)" : "transparent", borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, borderBottomLeftRadius: open ? 0 : RADIUS, borderBottomRightRadius: open ? 0 : RADIUS }}>
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer">
          <span className="text-xs" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <FileStatusDot status={file.status} />
          <span className="text-xs font-mono font-600 truncate min-w-0" title={file.filename}>
            {file.previousFilename && file.previousFilename !== file.filename ? `${file.previousFilename} → ` : ""}{file.filename}
          </span>
        </button>
        {count > 0 && <span className="text-[11px] shrink-0" style={{ color: "var(--primary-text)" }}>💬 {count}</span>}
        <span className="text-[11px] shrink-0"><span style={{ color: "var(--diff-add-fg)" }}>+{file.additions}</span> <span style={{ color: "var(--diff-del-fg)" }}>−{file.deletions}</span></span>
        <label className="text-[11px] flex items-center gap-1 cursor-pointer shrink-0" style={muted}>
          <input type="checkbox" checked={viewed} onChange={(e) => onViewed(e.target.checked)} /> 확인함
        </label>
      </div>
      {!open ? (
        collapsedReason && <button type="button" onClick={onToggle} className="w-full text-left text-xs px-4 py-2.5 cursor-pointer" style={muted}>{collapsedReason} · <span className="underline">펼치기</span></button>
      ) : file.patch === null ? (
        <p className="text-xs px-4 py-3" style={muted}>
          바이너리(이미지 등) 파일이거나 바뀐 내용이 너무 커서 표시할 수 없어요. {file.htmlUrl && <a href={file.htmlUrl} target="_blank" rel="noreferrer" className="underline">깃허브에서 보기 ↗</a>}
        </p>
      ) : (
        <div className="overflow-x-auto pb-1" style={{ borderBottomLeftRadius: RADIUS, borderBottomRightRadius: RADIUS }}>
          <table className="w-full text-[12px] font-mono border-collapse">
            <tbody>
              {rows.map((row) => {
                if (row.type === "gap") {
                  return <GapRow key={`gap-${row.gap.index}`} index={row.gap.index} last={row.gap.index === lastGap} hidden={row.hidden} context={context} onExpand={onExpand} />;
                }
                if (row.type === "context") {
                  // 펼친 줄(바뀌지 않은 코드): 깃허브는 diff 밖의 줄에 코멘트를 받지 않으므로 코멘트 버튼이 없다
                  return (
                    <tr key={`ctx-${row.newLine}`} style={{ background: "color-mix(in srgb, var(--muted-foreground) 6%, transparent)" }}>
                      <LineNo value={row.newLine} anchor={null} bg={undefined} />
                      <td className={`px-2 ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`} style={{ color: "var(--muted-foreground)" }}>
                        <span aria-hidden="true" className="select-none inline-block w-3"> </span>
                        {row.text}
                      </td>
                    </tr>
                  );
                }
                const { line, index: i } = row;
                const anchor = anchorOf(line);
                const keys = anchorKeysOf(line);
                const here = keys.flatMap((k) => comments?.get(k) ?? []);
                const draftsHere = anchor ? draftsByKey.get(anchorKey(anchor.side, anchor.line)) ?? [] : [];
                const inRange = !!(anchor && selection && selection.side === anchor.side && anchor.line >= selection.start && anchor.line <= selection.end);
                const composing = !!(anchor && selection && selection.side === anchor.side && selection.end === anchor.line);
                const bg = line.kind === "add" ? "var(--diff-add-bg)" : line.kind === "del" ? "var(--diff-del-bg)" : line.kind === "hunk" ? "var(--diff-hunk-bg)" : undefined;
                const numBg = inRange ? "var(--diff-select)" : line.kind === "add" ? "var(--diff-add-num)" : line.kind === "del" ? "var(--diff-del-num)" : bg;
                const pick = canComment && anchor ? (extend: boolean) => onPick(anchor.side, anchor.line, line.hunk, extend) : undefined;
                if (line.kind === "hunk") {
                  return (
                    <tr key={i} style={{ background: bg }}>
                      <td colSpan={2} className="px-3 py-1.5 whitespace-pre-wrap" style={muted}>{line.text}</td>
                    </tr>
                  );
                }
                return (
                  <Fragment key={i}>
                    <tr className="group" style={{ background: bg }}>
                      <LineNo value={line.newLine} anchor={anchor} bg={numBg} inRange={inRange} pick={pick} />
                      <td className={`px-2 ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`} style={{ color: line.kind === "note" ? "var(--muted-foreground)" : undefined }}>
                        <span className="sr-only">{line.kind === "add" ? "추가됨: " : line.kind === "del" ? "삭제됨: " : ""}</span>
                        <span aria-hidden="true" className="select-none inline-block w-3" style={{ color: line.kind === "add" ? "var(--diff-add-fg)" : line.kind === "del" ? "var(--diff-del-fg)" : "var(--muted-foreground)" }}>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                        {line.text}
                      </td>
                    </tr>
                    {(here.length > 0 || draftsHere.length > 0 || composing) && (
                      <tr>
                        <td colSpan={2} className="px-3 py-2 font-sans" style={{ background: "var(--card)", borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
                          <div className="max-w-3xl">
                            {here.map((c) => thread(c))}
                            {draftsHere.map((d) => (
                              <div key={d.id} className="text-xs p-2 rounded-md mb-1.5 border border-dashed" style={{ borderColor: "var(--primary)" }}>
                                <div className="flex items-center justify-between mb-0.5 gap-2">
                                  <span className="font-700" style={{ color: "var(--primary-text)" }}>담은 코멘트 · {rangeLabel(d.startLine, d.line)} <span className="font-500" style={muted}>(리뷰를 제출하면 올라가요)</span></span>
                                  <button type="button" onClick={() => onRemoveDraft(d.id)} className="cursor-pointer text-[11px]" style={muted}>삭제</button>
                                </div>
                                <p className="whitespace-pre-wrap break-words">{d.body}</p>
                              </div>
                            ))}
                            {composing && selection && (
                              <LineComposer label={rangeLabel(selection.start < selection.end ? selection.start : null, selection.end)} text={composerText} setText={setComposerText}
                                onSave={onAddDraft} onCancel={onCloseComposer} onExtendUp={onExtendUp}
                                suggestion={selection.side === "RIGHT" ? lines.filter((l) => l.kind !== "del" && l.kind !== "hunk" && l.kind !== "note" && l.newLine !== null && l.newLine >= selection.start && l.newLine <= selection.end).map((l) => l.text) : null} />
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// diff 사이 숨은 줄 자리: 위로·아래로 20줄씩, 또는 모두 펼친다. 첫 구간(파일 맨 앞)은 위로만, 마지막(파일 끝)은 아래로만.
// 파일을 처음 펼칠 때 한 번 읽어 오고, 실패하면 이유와 다시 시도를 보여 준다.
function GapRow({ index, last, hidden, context, onExpand }: { index: number; last: boolean; hidden: number | null; context?: FileContext; onExpand: (gap: number, how: "up" | "down" | "all") => void }) {
  const first = index === 0;
  const few = hidden !== null && hidden <= EXPAND_STEP;
  const linkClass = "cursor-pointer hover:underline disabled:opacity-50 disabled:cursor-wait";
  const loading = context?.status === "loading";
  const label = hidden === null ? "아래에 숨은 코드" : `숨은 코드 ${hidden}줄`;
  return (
    <tr style={{ background: "var(--diff-hunk-bg)" }}>
      <td colSpan={2} className="px-3 py-1 font-sans text-[11px]" style={{ color: "var(--primary-text)" }}>
        <div className="flex items-center gap-3 flex-wrap">
          <span style={muted}>⋯ {label}</span>
          {few ? (
            <button type="button" disabled={loading} onClick={() => onExpand(index, "all")} className={linkClass}>모두 펼치기</button>
          ) : (
            <>
              {!first && <button type="button" disabled={loading} onClick={() => onExpand(index, "down")} className={linkClass} aria-label={`위 코드에 이어서 아래로 ${EXPAND_STEP}줄 펼치기`}>↓ {EXPAND_STEP}줄</button>}
              {!last && <button type="button" disabled={loading} onClick={() => onExpand(index, "up")} className={linkClass} aria-label={`아래 코드 위쪽으로 ${EXPAND_STEP}줄 펼치기`}>↑ {EXPAND_STEP}줄</button>}
              <button type="button" disabled={loading} onClick={() => onExpand(index, "all")} className={linkClass}>모두 펼치기</button>
            </>
          )}
          {loading && <span role="status" style={muted}>불러오는 중…</span>}
          {context?.status === "error" && (
            <span role="alert" style={{ color: "#dc2626" }}>{context.message} <button type="button" onClick={() => onExpand(index, "all")} className="underline cursor-pointer">다시 시도</button></span>
          )}
        </div>
      </td>
    </tr>
  );
}

// 줄 번호 칸(새 파일 기준 한 칸). 지운 줄은 새 파일에 없으므로 번호를 비우고, 코멘트는 옛 파일 줄에 달린다.
function LineNo({ value, anchor, bg, pick, inRange = false }: { value: number | null; anchor: { side: DiffSide; line: number } | null; bg: string | undefined; pick?: (extend: boolean) => void; inRange?: boolean }) {
  const style: CSSProperties = { color: "var(--muted-foreground)", background: bg, boxShadow: inRange ? "inset 3px 0 0 var(--primary)" : undefined };
  const cls = "w-12 min-w-12 pl-5 pr-2 text-right select-none align-top relative";
  if (!pick || !anchor) return <td className={cls} style={style}>{value ?? ""}</td>;
  return (
    <td className={cls} style={style}>
      <button type="button" onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }} onClick={(e) => pick(e.shiftKey)} className="w-full text-right cursor-pointer hover:underline" title="이 줄에 코멘트 달기 (Shift+클릭: 여러 줄)"
        aria-label={anchor.side === "LEFT" ? `삭제된 줄(옛 파일 ${anchor.line}번)에 코멘트 달기` : `${anchor.line}번 줄에 코멘트 달기`}>
        <span aria-hidden="true" className="absolute left-1 top-0.5 w-4 h-4 rounded flex items-center justify-center text-[11px] font-700 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100" style={{ background: "var(--primary)", color: "#fff" }}>+</span>
        {value ?? "\u00a0"}
      </button>
    </td>
  );
}

function LineComposer({ label, text, setText, onSave, onCancel, onExtendUp, suggestion }: { label: string; text: string; setText: (t: string) => void; onSave: () => void; onCancel: () => void; onExtendUp: () => void; suggestion: string[] | null }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  // 제안 코드: 고른 줄의 지금 내용을 깃허브 suggestion 블록으로 넣는다(작성자가 깃허브에서 눌러 바로 반영할 수 있다).
  function insertSuggestion() {
    if (!suggestion) return;
    const block = suggestionBlock(suggestion);
    setText(text.trim() ? `${text.replace(/\s+$/, "")}\n\n${block}` : block);
    requestAnimationFrame(() => ref.current?.focus());
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[11px] font-mono font-600 px-1.5 py-0.5 rounded" style={{ background: "var(--diff-select)", color: "var(--primary-text)" }}>{label}</span>
        <button type="button" onClick={onExtendUp} className="text-[11px] underline cursor-pointer" style={muted}>위 줄까지 범위 늘리기</button>
        {suggestion && <button type="button" onClick={insertSuggestion} className="text-[11px] underline cursor-pointer" style={muted} title="고른 줄을 이렇게 바꾸자고 제안해요. 작성자가 깃허브에서 바로 반영할 수 있어요.">± 고칠 코드 제안</button>}
      </div>
      <MentionTextarea textareaRef={ref} value={text} onChange={setText} rows={3} maxLength={20000} placeholder="이 줄에 남길 코멘트 · @로 팀원 언급" aria-label="줄 코멘트"
        onKeyDown={(e) => { if (e.key === "Escape") onCancel(); if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim()) onSave(); }}
        className="w-full text-xs px-2 py-1.5 rounded-md border outline-none resize-y" style={inputStyle} />
      <div className="flex gap-2 items-center flex-wrap">
        <button type="button" onClick={onSave} disabled={!text.trim()} className={buttonClass} style={primaryStyle}>코멘트 담기</button>
        <button type="button" onClick={onCancel} className={buttonClass} style={buttonStyle}>취소</button>
        <span className="text-[11px]" style={muted}>담은 코멘트는 아래에서 “리뷰 제출”을 눌러야 올라가요 · Ctrl+Enter</span>
      </div>
    </div>
  );
}

function Thread({ root, all, projectId, repoId, number, canWrite, onAccountError, onReplied, showPath = false }: {
  root: GithubReviewComment; all: GithubReviewComment[]; projectId: string; repoId: number; number: number; canWrite: boolean;
  onAccountError: (e: unknown) => void; onReplied: () => void; showPath?: boolean;
}) {
  const replies = all.filter((c) => c.inReplyToId === root.id);
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const thread = root.thread ?? null;
  const [expanded, setExpanded] = useState(!thread?.resolved); // 해결된 대화는 접어서 시작
  const [resolving, setResolving] = useState(false);
  useEffect(() => { if (thread?.resolved) setExpanded(false); }, [thread?.resolved]);

  async function toggleResolved() {
    if (!thread) return;
    setResolving(true);
    setFailed("");
    try { await dataRepository.resolveGithubThread(projectId, repoId, number, thread.id, !thread.resolved); onReplied(); } catch (e) { onAccountError(e); setFailed(message(e)); } finally { setResolving(false); }
  }

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    setFailed("");
    try { await dataRepository.replyGithubComment(projectId, repoId, number, root.id, text.trim()); setText(""); setReplying(false); onReplied(); } catch (e) { onAccountError(e); setFailed(message(e)); } finally { setBusy(false); }
  }

  const line = root.line ?? root.originalLine;
  if (thread?.resolved && !expanded) {
    return (
      <div className="text-xs rounded-md border mb-1.5 px-2 py-1.5 flex items-center gap-2" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
        <span className="font-600 shrink-0" style={{ color: "#16a34a" }}>✓ 해결됨</span>
        <span className="truncate flex-1 min-w-0" style={muted}>{root.user?.login ?? "알 수 없음"}: {root.body.replace(/\s+/g, " ")}{replies.length > 0 ? ` · 답글 ${replies.length}` : ""}</span>
        <button type="button" onClick={() => setExpanded(true)} className="underline cursor-pointer shrink-0" style={muted}>펼치기</button>
      </div>
    );
  }
  return (
    <div className="text-xs rounded-md border mb-1.5 overflow-hidden" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
      {thread?.resolved && (
        <div className="px-2 py-1 text-[11px] border-b flex items-center gap-2" style={{ borderColor: "var(--border)", background: "#16a34a12" }}>
          <span className="font-600" style={{ color: "#16a34a" }}>✓ 해결된 대화</span>
          {thread.resolvedBy && <span style={muted}>{thread.resolvedBy}님이 해결</span>}
          <span className="flex-1" />
          <button type="button" onClick={() => setExpanded(false)} className="underline cursor-pointer" style={muted}>접기</button>
        </div>
      )}
      {(showPath || (root.startLine && line && root.startLine < line)) && (
        <div className="px-2 py-1 font-mono text-[11px] border-b" style={{ borderColor: "var(--border)", ...muted }}>
          {showPath ? `${root.path}${line ? `:${rangeLabel(root.startLine, line)}` : ""}` : line ? rangeLabel(root.startLine, line) : ""}
        </div>
      )}
      {[root, ...replies].map((c) => (
        <div key={c.id} className="px-2 py-1.5 border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-center gap-1.5">
            {c.user?.avatarUrl && <img src={c.user.avatarUrl} alt="" className="w-4 h-4 rounded-full" />}
            <span className="font-700">{c.user?.login ?? "알 수 없음"}</span>
            <a href={c.htmlUrl} target="_blank" rel="noreferrer" className="text-[11px]" style={muted}>{timeAgo(c.createdAt)}</a>
          </div>
          <GithubBody html={c.bodyHtml} text={c.body} className="mt-0.5" />
        </div>
      ))}
      {canWrite && (replying ? (
        <div className="p-2 flex flex-col gap-1.5">
          <MentionTextarea value={text} onChange={setText} rows={2} maxLength={20000} placeholder="답글 (바로 올라가요) · @로 팀원 언급" aria-label="답글" autoFocus
            className="w-full text-xs px-2 py-1.5 rounded-md border outline-none resize-y" style={inputStyle} />
          {failed && <p role="alert" className="text-[11px]" style={{ color: "#dc2626" }}>{failed}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void send()} disabled={busy || !text.trim()} className={buttonClass} style={primaryStyle}>{busy ? "올리는 중…" : "답글 올리기"}</button>
            <button type="button" onClick={() => { setReplying(false); setText(""); setFailed(""); }} className={buttonClass} style={buttonStyle}>취소</button>
          </div>
        </div>
      ) : (
        <div className="flex items-center border-t" style={{ borderColor: "var(--border)" }}>
          <button type="button" onClick={() => setReplying(true)} className="flex-1 text-left px-2 py-1 text-[11px] cursor-pointer hover:bg-[var(--secondary)]" style={muted}>답글 달기</button>
          {thread && (
            <button type="button" onClick={() => void toggleResolved()} disabled={resolving} className="px-2 py-1 text-[11px] font-600 cursor-pointer hover:bg-[var(--secondary)] disabled:opacity-50"
              style={{ color: thread.resolved ? "var(--muted-foreground)" : "#16a34a" }} title={thread.resolved ? "다시 논의가 필요하면 대화를 다시 열어요" : "고쳤거나 결론이 났으면 대화를 해결로 표시해요(깃허브에도 반영)"}>
              {resolving ? "처리 중…" : thread.resolved ? "다시 열기" : "✓ 대화 해결"}
            </button>
          )}
        </div>
      ))}
      {!replying && failed && <p role="alert" className="px-2 py-1 text-[11px]" style={{ color: "#dc2626" }}>{failed}</p>}
    </div>
  );
}
