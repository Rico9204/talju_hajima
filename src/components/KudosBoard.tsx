import { useEffect, useMemo, useRef, useState } from "react";
import { dataRepository } from "../api";
import type { Kudos } from "../api/types";
import { useProject } from "../context/ProjectContext";
import { containsProfanity } from "../lib/profanityFilter";
import Avatar from "./Avatar";
import { useConfirm } from "./ConfirmDialog";

// 칭찬 카드: 팀원에게 고마웠던 점을 짧게 남긴다. 점수와 따로, 언제든 보낼 수 있다(프로젝트가 끝난 뒤에도).
// 칭찬만 쓰는 자리라 비방이 들어갈 여지를 줄이고, 비속어·비난 표현은 입력하는 동안 알려 주고 서버에서 한 번 더 막는다.
// 받은 사람은 카드를 숨길 수 있고(숨긴 카드는 받은 사람·보낸 사람만 봄), 지우기는 보낸 사람과 팀장·부팀장.
export const KUDOS_ANCHOR_ID = "kudos";
const MAX_LENGTH = 300;
// 서버 server/src/kudos.ts의 KUDOS_NEGATIVE_RE와 같은 목록
const NEGATIVE_RE = /최악|망쳤|망했|짜증|답답|무능|한심|쓰레기|민폐|무임승차|하는\s?게\s?없|아무것도\s?안\s?했|노답|빡치|꼴보기/;
type Filter = "all" | "received" | "sent";

function errorText(error: unknown) {
  return error && typeof error === "object" && "message" in error ? String(error.message) : "요청에 실패했습니다.";
}

function textProblem(text: string): string | null {
  if (containsProfanity(text)) return "부적절한 표현(비속어)이 있어 보낼 수 없어요.";
  if (NEGATIVE_RE.test(text)) return "칭찬 카드에는 고마웠던 점만 적어 주세요. 아쉬운 점은 동료 평가 코멘트로 남길 수 있어요.";
  return null;
}

export default function KudosBoard() {
  const { project, team, tasks, currentMember, isManager } = useProject();
  const [ask, confirmDialog] = useConfirm();
  const [cards, setCards] = useState<Kudos[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [toId, setToId] = useState("");
  const [taskId, setTaskId] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [checkedText, setCheckedText] = useState(""); // 입력이 잠깐 멈췄을 때의 글(그때 검사한다)
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // 평가 화면이 길어 칭찬 카드가 첫 화면 밖에 있으므로, 칭찬 카드가 보이기 전까지 오른쪽 아래에 바로가기 버튼을 띄운다.
  const sectionRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0.05 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    setLoadError("");
    dataRepository.listKudos(project.id)
      .then((list) => { if (active) setCards(list); })
      .catch((e) => { if (active) setLoadError(errorText(e)); });
    return () => { active = false; };
  }, [project.id]);
  useEffect(() => { const t = setTimeout(() => setCheckedText(text), 300); return () => clearTimeout(t); }, [text]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 3500); return () => clearTimeout(t); }, [notice]);

  const membersById = useMemo(() => new Map(team.members.map((m) => [m.id, m])), [team.members]);
  const peers = team.members.filter((m) => m.userId !== null && m.id !== currentMember?.id);
  const myId = currentMember?.id;
  const receivedCount = cards?.filter((c) => c.toMemberId === myId).length ?? 0;
  const visibleCards = (cards ?? []).filter((c) => filter === "all" ? true : filter === "received" ? c.toMemberId === myId : c.fromMemberId === myId);
  // 받는 사람 기준으로 과제를 고르기 쉽게: 그 사람이 맡은 과제를 앞에.
  const taskOptions = useMemo(() => {
    const mine = tasks.filter((t) => toId && t.assigneeIds.includes(toId));
    const rest = tasks.filter((t) => !mine.includes(t));
    return [...mine, ...rest];
  }, [tasks, toId]);
  const liveProblem = checkedText.trim() ? textProblem(checkedText) : null;
  const toName = membersById.get(toId)?.name;

  async function send() {
    if (busy || !currentMember) return;
    const body = text.trim();
    if (!toId) { setError("칭찬할 팀원을 골라 주세요."); return; }
    if (!body) { setError("칭찬 내용을 입력해 주세요."); return; }
    const problem = textProblem(body);
    if (problem) { setError(problem); setCheckedText(text); return; }
    setBusy(true); setError("");
    try {
      const card = await dataRepository.sendKudos(project.id, { toMemberId: toId, text: body, taskId });
      setCards((prev) => [card, ...(prev ?? [])]);
      setNotice(`${toName ?? "팀원"}님에게 칭찬 카드를 보냈어요 💌`);
      setText(""); setCheckedText(""); setTaskId(null); setToId("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleHidden(card: Kudos) {
    try {
      await dataRepository.setKudosHidden(card.id, !card.hidden);
      setCards((prev) => prev?.map((c) => c.id === card.id ? { ...c, hidden: !card.hidden } : c) ?? prev);
      setNotice(card.hidden ? "다시 팀원 모두가 볼 수 있어요." : "이제 이 카드는 나와 보낸 사람만 볼 수 있어요.");
    } catch (e) { setError(errorText(e)); }
  }

  async function remove(card: Kudos) {
    const mine = card.fromMemberId === myId;
    const ok = await ask({ title: "칭찬 카드를 지울까요?", message: <>{mine ? "내가 보낸 카드를" : "팀원이 보낸 카드를"} 지우면 되돌릴 수 없습니다.</>, confirmLabel: "지우기" });
    if (!ok) return;
    try {
      await dataRepository.deleteKudos(card.id);
      setCards((prev) => prev?.filter((c) => c.id !== card.id) ?? prev);
    } catch (e) { setError(errorText(e)); }
  }

  const cardStyle = { background: "var(--card-glass)", borderRadius: "var(--radius)", boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)" };
  const chip = (selected: boolean) => ({ background: selected ? "var(--primary)" : "var(--muted)", color: selected ? "#fff" : "var(--foreground)" });
  const muted = { color: "var(--muted-foreground)" };
  const canSend = !busy && !!toId && !!text.trim() && !liveProblem;

  return (
    <div id={KUDOS_ANCHOR_ID} className="px-4 pb-6 md:px-6 max-w-[1600px] mx-auto scroll-mt-4">
      {confirmDialog}
      {!inView && (
        <button type="button" onClick={() => sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed bottom-5 right-5 z-30 px-4 py-2.5 rounded-full text-sm font-700 shadow-lg" style={{ background: "#db2777", color: "#fff" }}>
          💌 칭찬 카드{receivedCount > 0 ? ` · 받은 ${receivedCount}` : ""} ↓
        </button>
      )}
      <section ref={sectionRef} className="p-4 md:p-5" style={cardStyle} aria-labelledby="kudos-title">
        <div className="flex items-baseline gap-2 flex-wrap mb-1">
          <h2 id="kudos-title" className="text-lg font-700">💌 칭찬 카드</h2>
          {receivedCount > 0 && <span className="text-xs font-700 px-2 py-0.5 rounded-full" style={{ background: "#db277718", color: "#be185d" }}>내가 받은 카드 {receivedCount}장</span>}
        </div>
        <p className="text-xs mb-4" style={muted}>
          함께 일하며 고마웠던 점을 팀원에게 남겨 보세요. 점수에는 들어가지 않고, 팀원 모두가 볼 수 있어요.
          {project.status === "done" && " 프로젝트가 끝난 뒤에도 보낼 수 있어요."}
        </p>
        <div className="grid gap-5 md:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          {/* 보내기 */}
          <form className="grid gap-3 content-start" onSubmit={(e) => { e.preventDefault(); void send(); }} aria-label="칭찬 카드 보내기">
            <div className="grid gap-1.5">
              <span className="text-xs font-700">받는 사람</span>
              <div role="radiogroup" aria-label="받는 사람" className="flex flex-wrap gap-1.5">
                {peers.length === 0 && <span className="text-xs" style={muted}>칭찬할 팀원이 아직 없습니다.</span>}
                {peers.map((m) => (
                  <button key={m.id} type="button" role="radio" aria-checked={toId === m.id} disabled={busy}
                    onClick={() => { setToId(m.id); setError(""); }}
                    className="flex items-center gap-1.5 pl-1 pr-3 py-1 rounded-full text-xs font-700 disabled:opacity-50" style={chip(toId === m.id)}>
                    <Avatar url={m.avatarUrl} initial={m.avatar} color={m.color} size={22} />
                    {m.name}
                  </button>
                ))}
              </div>
            </div>
            <label className="grid gap-1 text-xs font-700">
              <span>관련 과제 <span className="font-400" style={muted}>(선택)</span></span>
              <select value={taskId ?? ""} disabled={busy} onChange={(e) => setTaskId(e.target.value ? Number(e.target.value) : null)}
                className="px-2 py-1.5 text-sm font-400 rounded-lg" style={{ background: "var(--muted)", color: "var(--foreground)" }}>
                <option value="">선택 안 함</option>
                {taskOptions.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-700">
              칭찬 내용
              <textarea value={text} maxLength={MAX_LENGTH} rows={4} disabled={busy}
                onChange={(e) => { setText(e.target.value); setError(""); }}
                placeholder={`예) ${toName ? toName + "님이 " : ""}마감 전날 자료를 정리해 준 덕분에 발표를 무사히 마칠 수 있었어요.`}
                aria-invalid={!!liveProblem}
                className="px-3 py-2 text-sm font-400 rounded-lg resize-y outline-none"
                style={{ background: "var(--muted)", color: "var(--foreground)", boxShadow: liveProblem ? "inset 0 0 0 1.5px #ef4444" : undefined }} />
              <span className="flex gap-2 text-[11px] font-400">
                {liveProblem && <span role="alert" style={{ color: "#dc2626" }}>{liveProblem}</span>}
                <span className="ml-auto" style={muted}>{text.length}/{MAX_LENGTH}</span>
              </span>
            </label>
            {error && error !== liveProblem && <p role="alert" className="text-xs" style={{ color: "#ef4444" }}>{error}</p>}
            <button type="submit" disabled={!canSend} className="px-4 py-2 rounded-full text-sm font-700 disabled:opacity-50"
              style={{ background: "var(--primary)", color: "#fff" }}>
              {busy ? "보내는 중…" : toName ? `${toName}님에게 보내기` : "칭찬 카드 보내기"}
            </button>
            {notice && <p role="status" className="text-xs px-3 py-2 rounded-lg" style={{ background: "#16a34a18", color: "#15803d" }}>✓ {notice}</p>}
          </form>

          {/* 목록 */}
          <div className="grid gap-3 content-start min-w-0">
            <div role="tablist" aria-label="칭찬 카드 보기" className="flex gap-1.5 flex-wrap">
              {([["all", "전체"], ["received", "받은 카드"], ["sent", "보낸 카드"]] as const).map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={filter === value} onClick={() => setFilter(value)}
                  className="px-3 py-1 rounded-full text-xs font-700" style={chip(filter === value)}>{label}</button>
              ))}
            </div>
            {loadError ? <p role="alert" className="text-sm">{loadError}</p>
              : cards === null ? <p role="status" className="text-sm" style={muted}>칭찬 카드를 불러오는 중…</p>
              : visibleCards.length === 0 ? <p className="text-sm py-4" style={muted}>
                  {filter === "received" ? "아직 받은 칭찬 카드가 없어요." : filter === "sent" ? "아직 보낸 칭찬 카드가 없어요. 왼쪽에서 첫 카드를 보내 보세요." : "아직 칭찬 카드가 없어요. 첫 카드를 보내 보세요!"}
                </p>
              : <ul className="grid gap-2 sm:grid-cols-2 max-h-[520px] overflow-y-auto pr-1">
                  {visibleCards.map((card) => {
                    const from = card.fromMemberId ? membersById.get(card.fromMemberId) : undefined;
                    const to = membersById.get(card.toMemberId);
                    const canHide = card.toMemberId === myId;
                    const canDelete = card.fromMemberId === myId || isManager;
                    return (
                      <li key={card.id} className="p-3 grid gap-2 text-sm" style={{ background: "var(--muted)", borderRadius: "12px", opacity: card.hidden ? 0.6 : 1 }}>
                        <div className="flex items-center gap-1.5 text-xs font-700 flex-wrap">
                          <span>{from?.name ?? "떠난 팀원"}</span>
                          <span aria-label="에게" style={muted}>→</span>
                          <span style={{ color: "var(--primary-text)" }}>{to?.name ?? "떠난 팀원"}</span>
                          {card.hidden && <span className="px-1.5 rounded-full text-[10px]" title="받은 사람과 보낸 사람만 볼 수 있어요" style={{ background: "var(--card)" }}>🔒 숨김</span>}
                          <span className="ml-auto font-400" style={muted}>
                            {new Date(card.createdAt).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })}
                          </span>
                        </div>
                        <p className="leading-relaxed whitespace-pre-wrap" style={{ overflowWrap: "anywhere" }}>{card.text}</p>
                        {(card.taskTitle || canHide || canDelete) && (
                          <div className="flex items-center gap-2 flex-wrap text-[11px]">
                            {card.taskTitle && <span className="px-2 py-0.5 rounded-full" style={{ background: "var(--card)" }}>📌 {card.taskTitle}</span>}
                            <span className="ml-auto flex gap-1">
                              {canHide && <button type="button" className="px-2 py-1 rounded-md" style={muted} title={card.hidden ? "다시 팀원 모두가 보게 하기" : "나와 보낸 사람만 보게 하기"}
                                onClick={() => void toggleHidden(card)}>{card.hidden ? "다시 보이기" : "숨기기"}</button>}
                              {canDelete && <button type="button" className="px-2 py-1 rounded-md" style={{ color: "#dc2626" }} onClick={() => void remove(card)}>지우기</button>}
                            </span>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>}
          </div>
        </div>
      </section>
    </div>
  );
}
