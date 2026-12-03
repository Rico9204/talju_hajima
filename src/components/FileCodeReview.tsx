import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { FileComment, FileVersion, WorkspaceFile } from "../api/types";
import { useProject } from "../context/ProjectContext";
import { codeLanguageOf, tokenizeCode, tokenLines, type CodeToken } from "../lib/codeHighlight";

// 워크스페이스 코드 리뷰: 깃허브 없이 워크스페이스에 올린 코드 파일의 한 버전을 줄 번호와 함께 보여 주고,
// 줄 번호를 눌러 그 줄에 리뷰 댓글을 남긴다. 입력칸이 열린 채로 다른 줄 번호를 누르면 범위로 늘어난다(터치에서도 동작, Shift+클릭도 됨).
// 댓글은 그 줄 아래에 붙고, 팀원 누구나 해결됨으로 표시할 수 있다.
// 줄 댓글은 버전에 묶인다(다른 버전에서는 줄 번호가 달라질 수 있으므로 그 버전을 볼 때만 줄에 붙여 보여 준다).
const MAX_LINES = 5000;
type Range = { start: number; end: number };

export function isCodeReviewable(file: WorkspaceFile): boolean {
  const current = file.versions.find((v) => v.current);
  return !!codeLanguageOf(current?.originalName ?? file.name);
}

export default function FileCodeReview({ file, loadText }: { file: WorkspaceFile; loadText?: (v: FileVersion) => Promise<string | null> }) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  if (!expanded) return <ReviewBody file={file} loadText={loadText} onToggleExpand={() => setExpanded(true)} />;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6" style={{ background: "rgba(15,18,53,0.48)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setExpanded(false); }}>
      <section aria-label={`${file.name} 코드 리뷰 크게 보기`} className="w-full max-w-6xl max-h-full overflow-auto p-4 sm:p-5"
        style={{ background: "var(--surface-opaque)", borderRadius: "var(--radius)", boxShadow: "0 24px 70px rgba(15,18,53,0.25)" }}>
        <h2 className="text-sm font-700 mb-3">💬 {file.name} · 코드 리뷰</h2>
        <ReviewBody file={file} loadText={loadText} expanded onToggleExpand={() => setExpanded(false)} />
      </section>
    </div>,
    document.body,
  );
}

function ReviewBody({ file, loadText, expanded = false, onToggleExpand }: { file: WorkspaceFile; loadText?: (v: FileVersion) => Promise<string | null>; expanded?: boolean; onToggleExpand: () => void }) {
  const { project, team, currentMember, addFileComment, setFileCommentResolved, downloadFileVersion } = useProject();
  const versions = useMemo(() => [...file.versions].filter((v) => v.storagePath).sort((a, b) => b.id - a.id), [file.versions]);
  const [versionId, setVersionId] = useState<number | null>(() => file.versions.find((v) => v.current)?.id ?? versions[0]?.id ?? null);
  const version = versions.find((v) => v.id === versionId) ?? null;
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [selection, setSelection] = useState<Range | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const locked = project.status === "done" || !currentMember;

  useEffect(() => {
    if (!version) { setText(null); return; }
    let active = true;
    setLoading(true); setLoadError(""); setSelection(null); setAnchor(null);
    const load = loadText ?? (async (v: FileVersion) => (await downloadFileVersion(v.id)).text());
    load(version)
      .then((value) => { if (active) setText(value); })
      .catch((e) => { if (active) setLoadError(e instanceof Error ? e.message : "파일 내용을 불러오지 못했습니다."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version?.id]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 2500); return () => clearTimeout(t); }, [notice]);

  const language = codeLanguageOf(version?.originalName ?? file.name) ?? "text";
  const lines = useMemo<CodeToken[][]>(() => {
    if (text === null) return [];
    const limited = text.split("\n").slice(0, MAX_LINES).join("\n");
    return tokenLines(tokenizeCode(limited, language));
  }, [text, language]);
  const totalLines = text === null ? 0 : text.split("\n").length;

  // 이 버전의 줄 댓글을 끝 줄 기준으로 모은다.
  const lineComments = file.comments.filter((c) => c.versionId === versionId && c.lineStart != null);
  const byEndLine = useMemo(() => {
    const map = new Map<number, FileComment[]>();
    for (const c of lineComments) {
      if (!showResolved && c.resolved) continue;
      const end = c.lineEnd ?? c.lineStart!;
      map.set(end, [...(map.get(end) ?? []), c]);
    }
    return map;
  }, [lineComments, showResolved]);
  const commentedLines = useMemo(() => {
    const set = new Set<number>();
    for (const c of lineComments) if (!c.resolved) for (let n = c.lineStart!; n <= (c.lineEnd ?? c.lineStart!); n++) set.add(n);
    return set;
  }, [lineComments]);
  const openCount = lineComments.filter((c) => !c.resolved).length;
  const resolvedCount = lineComments.length - openCount;
  // 다른 버전에 남은 줄 리뷰: 버전별 개수(누르면 그 버전으로)
  const otherVersions = versions
    .filter((v) => v.id !== versionId)
    .map((v) => ({ v, count: file.comments.filter((c) => c.lineStart != null && c.versionId === v.id && !c.resolved).length }))
    .filter((x) => x.count > 0);

  // 첫 번째 누름: 그 줄 선택 + 입력칸 열기. 입력칸이 열린 채로 다른 줄을 누르면(또는 Shift+클릭) 범위로 늘린다.
  function pickLine(n: number, shift: boolean) {
    if (locked) return;
    setError("");
    if (selection && anchor !== null && (shift || n !== anchor)) {
      setSelection({ start: Math.min(anchor, n), end: Math.max(anchor, n) });
      return;
    }
    if (selection && selection.start === n && selection.end === n) { setSelection(null); setAnchor(null); return; }
    setAnchor(n);
    setSelection({ start: n, end: n });
  }

  async function submit() {
    if (!selection || !version || !draft.trim() || busy) return;
    setBusy(true); setError("");
    try {
      await addFileComment(file.id, draft, version.id, selection);
      setNotice(`${label(selection)}에 리뷰를 남겼어요.`);
      setDraft(""); setSelection(null); setAnchor(null);
    } catch (e) {
      setError((e as { message?: string })?.message ?? "댓글을 저장하지 못했습니다.");
    } finally { setBusy(false); }
  }

  async function toggleResolved(c: FileComment) {
    try { await setFileCommentResolved(c.id, !c.resolved); }
    catch (e) { setError((e as { message?: string })?.message ?? "해결됨 표시를 바꾸지 못했습니다."); }
  }

  const label = (r: Range) => r.start === r.end ? `${r.start}번 줄` : `${r.start}–${r.end}번 줄`;
  const muted = { color: "var(--muted-foreground)" };

  if (versions.length === 0) return <p className="text-xs py-4" style={muted}>원본이 있는 버전이 없어 코드를 볼 수 없습니다.</p>;

  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-2 flex-wrap text-xs">
        <label className="flex items-center gap-1.5">버전
          <select value={versionId ?? ""} onChange={(e) => setVersionId(Number(e.target.value))} className="px-2 py-1 rounded-lg" style={{ background: "var(--muted)" }}>
            {versions.map((v) => <option key={v.id} value={v.id}>{v.version}{v.current ? " · 현재" : ""} · {v.uploadedBy}</option>)}
          </select>
        </label>
        <span className="font-700">열린 리뷰 {openCount}</span>
        {resolvedCount > 0 && (
          <label className="flex items-center gap-1" style={muted}>
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />해결됨 {resolvedCount}개 보기
          </label>
        )}
        <button type="button" onClick={onToggleExpand} className="ml-auto px-2.5 py-1 rounded-full font-700" style={{ background: "var(--secondary)", color: "var(--primary-text)" }}>
          {expanded ? "✕ 닫기" : "⤢ 크게 보기"}
        </button>
      </div>
      {otherVersions.length > 0 && (
        <div className="flex gap-1.5 flex-wrap text-[11px]">
          <span style={muted}>다른 버전의 리뷰:</span>
          {otherVersions.map(({ v, count }) => (
            <button key={v.id} type="button" onClick={() => setVersionId(v.id)} className="underline font-700" style={{ color: "var(--primary-text)" }}>{v.version}에 {count}개 보기 →</button>
          ))}
        </div>
      )}
      {locked
        ? <p className="text-[11px]" style={muted}>종료된 프로젝트라 리뷰를 새로 남길 수 없어요. 남긴 리뷰는 볼 수 있어요.</p>
        : <p className="text-xs px-3 py-2 rounded-lg" style={{ background: "var(--secondary)", color: "var(--primary-text)" }}>
            💡 <b>줄 번호를 누르면</b> 그 줄에 리뷰를 남길 수 있어요. 입력칸이 열린 채로 다른 줄 번호를 누르면 여러 줄이 선택돼요.
          </p>}
      {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
      {notice && <p role="status" className="text-xs" style={{ color: "#16a34a" }}>✓ {notice}</p>}
      {loading ? <p role="status" className="text-xs py-4" style={muted}>코드를 불러오는 중…</p>
        : loadError ? <p role="alert" className="text-xs py-4 text-red-500">{loadError}</p>
        : text === null ? <p className="text-xs py-4" style={muted}>이 버전은 글자로 읽을 수 없습니다.</p>
        : (
          <div className={`overflow-auto rounded-lg border text-xs ${expanded ? "max-h-[70vh]" : "max-h-[640px]"}`}
            style={{ borderColor: "var(--border)", background: "var(--muted)", fontFamily: "var(--font-jetbrains)", fontVariantLigatures: "none" }}>
            <table className="border-collapse min-w-full" aria-label={`${file.name} ${version?.version ?? ""} 코드`}>
              <tbody>
                {lines.map((tokens, i) => {
                  const n = i + 1;
                  const selected = !!selection && n >= selection.start && n <= selection.end;
                  const thread = byEndLine.get(n);
                  // 줄 번호 칸은 가로로 밀어도 남도록(sticky) 불투명한 바탕이 필요하다: 줄 강조색을 바탕색과 섞어 쓴다.
                  const rowTint = selected ? "color-mix(in srgb, var(--primary) 18%, var(--muted))" : commentedLines.has(n) ? "color-mix(in srgb, #f59e0b 12%, var(--muted))" : undefined;
                  return (
                    <Fragment key={n}>
                      <tr className="group" style={{ background: rowTint }}>
                        <td className="select-none text-right align-top p-0 sticky left-0 whitespace-nowrap" style={{ ...muted, borderRight: "1px solid var(--border)", background: rowTint ?? "var(--muted)", minWidth: 60, width: 60 }}>
                          <button type="button" disabled={locked} onClick={(e) => pickLine(n, e.shiftKey)} aria-label={`${n}번 줄에 리뷰 남기기`}
                            title={locked ? undefined : "이 줄에 리뷰 남기기"}
                            className="w-full text-right pr-2 pl-1 py-1.5 sm:py-0 whitespace-nowrap disabled:cursor-default">
                            {!locked && !commentedLines.has(n) && <span className="opacity-0 group-hover:opacity-100 mr-0.5" style={{ color: "var(--primary-text)" }}>＋</span>}
                            {commentedLines.has(n) ? "💬" : ""}{n}
                          </button>
                        </td>
                        <td className="pl-3 pr-4 whitespace-pre align-top py-1.5 sm:py-0" >
                          {tokens.length === 0 ? "​" : tokens.map((t, k) => t.kind ? <span key={k} className={`code-${t.kind}`}>{t.text}</span> : t.text)}
                        </td>
                      </tr>
                      {thread && (
                        <tr><td colSpan={2} className="px-3 py-2" style={{ background: "var(--card)", fontFamily: "var(--font-outfit, inherit)" }}>
                          <div className="grid gap-2 sticky left-3" style={{ maxWidth: "min(640px, 85vw)" }}>
                            {thread.map((c) => {
                              const member = team.members.find((m) => m.id === c.memberId);
                              return (
                                <div key={c.id} className="text-xs" style={{ opacity: c.resolved ? 0.6 : 1 }}>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-700">{member?.name ?? c.author}</span>
                                    <span className="px-1.5 rounded" style={{ background: "var(--secondary)", color: "var(--primary-text)" }}>{label({ start: c.lineStart!, end: c.lineEnd ?? c.lineStart! })}</span>
                                    <time style={muted}>{c.date}</time>
                                    {c.resolved && <span className="px-1.5 rounded-full" style={{ background: "#16a34a22", color: "#16a34a" }}>해결됨</span>}
                                    {!locked && <button type="button" className="ml-auto underline" onClick={() => void toggleResolved(c)}>{c.resolved ? "다시 열기" : "해결됨으로"}</button>}
                                  </div>
                                  <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{c.text}</p>
                                </div>
                              );
                            })}
                          </div>
                        </td></tr>
                      )}
                      {selection && selection.end === n && !locked && (
                        <tr><td colSpan={2} className="px-3 py-2" style={{ background: "var(--card)" }}>
                          <form className="grid gap-1.5 sticky left-3" style={{ maxWidth: "min(640px, 85vw)", fontFamily: "var(--font-outfit, inherit)" }} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                            <span className="text-[11px] font-700" style={{ color: "var(--primary-text)" }}>
                              {label(selection)}에 리뷰 남기기
                              <span className="font-400 ml-1" style={muted}>· 다른 줄 번호를 누르면 범위가 늘어나요</span>
                            </span>
                            <textarea autoFocus value={draft} maxLength={2000} rows={3} disabled={busy} onChange={(e) => setDraft(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } if (e.key === "Escape") { e.stopPropagation(); setSelection(null); setAnchor(null); } }}
                              placeholder="예) 이 반복문은 map으로 줄일 수 있을 것 같아요. (Ctrl+Enter로 등록)"
                              className="w-full px-2 py-1.5 rounded-md text-xs resize-y outline-none" style={{ background: "var(--muted)" }} />
                            <div className="flex gap-1.5 justify-end">
                              <button type="button" onClick={() => { setSelection(null); setAnchor(null); setDraft(""); }} className="px-3 py-1.5 rounded-full text-xs" style={{ background: "var(--muted)" }}>취소</button>
                              <button disabled={busy || !draft.trim()} className="px-3 py-1.5 rounded-full text-xs font-700 disabled:opacity-40" style={{ background: "var(--primary)", color: "#fff" }}>{busy ? "저장 중" : "리뷰 등록"}</button>
                            </div>
                          </form>
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {totalLines > MAX_LINES && <p className="text-xs p-3" style={muted}>앞 {MAX_LINES}줄만 표시합니다.</p>}
          </div>
        )}
    </div>
  );
}
