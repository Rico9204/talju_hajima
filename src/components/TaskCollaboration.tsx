import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { FileVersion, Member, Task, WorkspaceFile } from "../api/types";
import { useProject } from "../context/ProjectContext";
import Avatar from "./Avatar";

// 과제 상세의 "도우미"와 "연결된 파일".
// 도우미는 주 담당이 아니지만 그 과제를 돕는 팀원이다(담당자 권한은 없다). 본인이 "내가 도울게요"로 신청하거나,
// 팀장·부팀장·담당자가 지정한다. 연결된 파일은 워크스페이스 파일이고, 버전마다 올린 사람이 담당자인지 도우미인지 표시한다.
const MAX_VERSIONS = 4;
const ROLE_BADGE = {
  담당: { style: { background: "var(--primary)", color: "#fff" }, title: "이 과제의 담당자가 올린 버전" },
  도움: { style: { background: "#16a34a22", color: "#16a34a" }, title: "이 과제의 도우미가 올린 버전" },
  기타: { style: { background: "var(--card)", color: "var(--muted-foreground)" }, title: "담당자·도우미가 아닌 팀원이 올린 버전" },
} as const;

function errorText(error: unknown) {
  return error && typeof error === "object" && "message" in error ? String(error.message) : "요청에 실패했습니다.";
}

// 버전을 올린 팀원(계정 ID 우선, 예전 버전은 이름으로).
function versionMember(version: FileVersion, members: Member[]): Member | undefined {
  if (version.uploadedByUserId) return members.find((m) => m.userId === version.uploadedByUserId);
  return members.find((m) => m.name === version.uploadedBy);
}

export default function TaskCollaboration({ task, locked }: { task: Task; locked: boolean }) {
  const { team, files, currentMember, isManager, setTaskHelper, setTaskFile } = useProject();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<"helper" | "file" | null>(null);
  const [fileQuery, setFileQuery] = useState("");
  useEffect(() => { setError(""); setNotice(""); setPicking(null); setFileQuery(""); }, [task.id]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(""), 3500); return () => clearTimeout(t); }, [notice]);

  const members = team.members;
  const helperIds = task.helperIds ?? [];
  const fileIds = task.fileIds ?? [];
  const myId = currentMember?.id ?? "";
  const isAssignee = task.assigneeIds.includes(myId);
  const isHelper = helperIds.includes(myId);
  const canManageHelpers = !locked && (isManager || isAssignee);
  const canLinkFiles = !locked && (isManager || isAssignee || isHelper);
  const helpers = helperIds.map((id) => members.find((m) => m.id === id)).filter((m): m is Member => !!m);
  const helperCandidates = members.filter((m) => m.userId !== null && !task.assigneeIds.includes(m.id) && !helperIds.includes(m.id));
  const linkedFiles = fileIds.map((id) => files.find((f) => f.id === id)).filter((f): f is WorkspaceFile => !!f);
  const q = fileQuery.trim().toLowerCase();
  const fileCandidates = files.filter((f) => !fileIds.includes(f.id) && (!q || f.name.toLowerCase().includes(q))).slice(0, 30);

  async function run(action: () => Promise<void>, success?: string) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); if (success) setNotice(success); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  const roleOf = (member: Member | undefined): keyof typeof ROLE_BADGE =>
    member && task.assigneeIds.includes(member.id) ? "담당" : member && helperIds.includes(member.id) ? "도움" : "기타";
  const sectionTitle = "text-xs font-600";
  const muted = { color: "var(--muted-foreground)" };
  const pill = "flex items-center gap-1.5 pl-1 pr-2 py-1 text-xs font-600 shrink-0";
  const openFile = (f: WorkspaceFile) => navigate(`/workspace/${f.folderId ?? "none"}/${f.id}`);

  const helperEmptyText = locked ? "도우미 없이 진행한 과제예요."
    : canManageHelpers ? "아직 도우미가 없어요. + 도우미로 함께할 팀원을 넣을 수 있어요."
    : "아직 도우미가 없어요. 🙋 내가 도울게요를 누르면 도우미로 참여해 파일을 연결하고 새 버전을 올릴 수 있어요.";

  return (
    <>
      <div className="mb-4">
        <div className="flex items-center justify-between gap-2">
          <div className={sectionTitle} style={muted}>도우미 {helpers.length > 0 && helpers.length}</div>
          {!locked && currentMember && !isAssignee && !isHelper && (
            <button type="button" disabled={busy}
              onClick={() => void run(() => setTaskHelper(task.id, myId, true), "도우미로 참여했어요! 아래 연결된 파일에 새 버전을 올려 도울 수 있어요.")}
              className="text-[11px] font-700 px-2.5 py-1 disabled:opacity-50" style={{ background: "var(--primary)", color: "#fff", borderRadius: "20px" }}>
              🙋 내가 도울게요
            </button>
          )}
        </div>
        <p className="text-[11px] mb-1.5 mt-0.5" style={muted}>주 담당은 아니지만 함께 돕는 팀원이에요. 책임은 담당자에게 있고, 도우미가 한 일도 기록으로 남아요.</p>
        <div className="flex items-center gap-2 flex-wrap">
          {helpers.length === 0 && <span className="text-xs" style={muted}>{helperEmptyText}</span>}
          {helpers.map((m) => {
            const canRemove = !locked && (canManageHelpers || m.id === myId);
            return (
              <span key={m.id} className={pill} style={{ background: `${m.color}14`, color: m.color, borderRadius: "20px", border: `1px dashed ${m.color}66` }}>
                <Avatar url={m.avatarUrl} initial={m.avatar} color={m.color} size={20} />
                {m.name}{m.id === myId && " (나)"}
                {canRemove && (
                  <button type="button" disabled={busy} aria-label={m.id === myId ? "도우미에서 빠지기" : `${m.name} 도우미에서 빼기`} title={m.id === myId ? "도우미에서 빠지기" : "도우미에서 빼기"}
                    onClick={() => void run(() => setTaskHelper(task.id, m.id, false), m.id === myId ? "도우미에서 빠졌어요." : undefined)} className="ml-0.5 opacity-70 hover:opacity-100">✕</button>
                )}
              </span>
            );
          })}
          {canManageHelpers && helperCandidates.length > 0 && (
            <button type="button" onClick={() => setPicking(picking === "helper" ? null : "helper")} aria-expanded={picking === "helper"}
              className="text-xs px-2.5 py-1" style={{ background: "var(--muted)", borderRadius: "20px", ...muted }}>+ 도우미</button>
          )}
        </div>
        {picking === "helper" && (
          <div className="mt-2 p-2" style={{ background: "var(--muted)", borderRadius: "10px" }}>
            <p className="text-[11px] mb-1.5" style={muted}>도우미로 넣을 팀원을 고르세요</p>
            <div className="flex gap-1.5 flex-wrap">
              {helperCandidates.map((m) => (
                <button key={m.id} type="button" disabled={busy} onClick={() => void run(async () => { await setTaskHelper(task.id, m.id, true); setPicking(null); }, `${m.name}님을 도우미로 넣었어요.`)}
                  className={pill + " disabled:opacity-50"} style={{ background: "var(--card)", borderRadius: "20px" }}>
                  <Avatar url={m.avatarUrl} initial={m.avatar} color={m.color} size={18} />
                  {m.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="mb-4">
        <div className="flex items-center justify-between mb-1.5">
          <div className={sectionTitle} style={muted}>연결된 파일 {linkedFiles.length > 0 && linkedFiles.length}</div>
          {canLinkFiles && (
            <button type="button" onClick={() => setPicking(picking === "file" ? null : "file")} aria-expanded={picking === "file"}
              className="text-xs px-2.5 py-0.5" style={{ background: "var(--muted)", borderRadius: "20px", ...muted }}>+ 파일 연결</button>
          )}
        </div>
        {picking === "file" && (
          <div className="mb-2 p-2" style={{ background: "var(--muted)", borderRadius: "10px" }}>
            <input value={fileQuery} onChange={(e) => setFileQuery(e.target.value)} placeholder="워크스페이스 파일 이름으로 찾기" autoFocus
              className="w-full text-xs px-3 py-1.5 border outline-none mb-1.5" style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--background)" }} />
            <div className="grid gap-1 max-h-48 overflow-y-auto">
              {fileCandidates.length === 0 && <span className="text-xs px-1" style={muted}>{files.length === 0 ? "워크스페이스에 파일이 없어요. 먼저 워크스페이스에 결과물을 올려 주세요." : "검색 결과가 없어요."}</span>}
              {fileCandidates.map((f) => {
                const latest = [...(f.versions ?? [])].sort((a, b) => b.id - a.id)[0];
                return (
                  <button key={f.id} type="button" disabled={busy} onClick={() => void run(async () => { await setTaskFile(task.id, f.id, true); setPicking(null); setFileQuery(""); }, `${f.name} 파일을 연결했어요.`)}
                    className="text-left text-xs px-2 py-1.5 disabled:opacity-50" style={{ background: "var(--card)", borderRadius: "6px" }}>
                    <span className="block truncate font-600">📄 {f.name}</span>
                    <span className="block text-[10px]" style={muted}>버전 {f.versions?.length ?? 0}개{latest ? ` · 최근 ${latest.uploadedBy} (${latest.date})` : ""}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {linkedFiles.length === 0 && picking !== "file" && (
          <span className="text-xs" style={muted}>
            {canLinkFiles ? "결과물 파일을 연결하면 누가 어떤 버전을 올렸는지 여기서 볼 수 있어요."
              : locked ? "연결된 파일이 없어요."
              : "연결된 파일이 없어요. 담당자나 도우미가 결과물 파일을 연결할 수 있어요."}
          </span>
        )}
        {linkedFiles.length > 0 && (
          <ul className="grid gap-2">
            {linkedFiles.map((f) => {
              const versions = [...(f.versions ?? [])].sort((a, b) => b.id - a.id);
              return (
                <li key={f.id} className="p-2.5" style={{ background: "var(--muted)", borderRadius: "10px" }}>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => openFile(f)}
                      className="text-xs font-700 truncate text-left underline underline-offset-2 flex-1 min-w-0" title="워크스페이스에서 열기">📄 {f.name}</button>
                    {canLinkFiles && (
                      <button type="button" disabled={busy} onClick={() => void run(() => setTaskFile(task.id, f.id, false))}
                        className="text-[11px] shrink-0 underline disabled:opacity-50" style={muted}>연결 끊기</button>
                    )}
                  </div>
                  {versions.length > 0 && (
                    <ol className="mt-1.5 grid gap-1" aria-label={`${f.name} 버전 기록`}>
                      {versions.slice(0, MAX_VERSIONS).map((v) => {
                        const who = versionMember(v, members);
                        const role = roleOf(who);
                        return (
                          <li key={v.id} className="flex items-center gap-1.5 text-[11px]">
                            <span className="font-700" style={{ fontFamily: "var(--font-jetbrains)" }}>{v.version}</span>
                            <span className="truncate">{who?.name ?? v.uploadedBy}</span>
                            <span className="px-1.5 rounded-full font-700 shrink-0" title={ROLE_BADGE[role].title} style={ROLE_BADGE[role].style}>{role}</span>
                            {v.note && <span className="truncate" style={muted}>· {v.note}</span>}
                            <span className="ml-auto shrink-0" style={muted}>{v.date}</span>
                          </li>
                        );
                      })}
                      {versions.length > MAX_VERSIONS && <li className="text-[11px]" style={muted}>외 {versions.length - MAX_VERSIONS}개 버전</li>}
                    </ol>
                  )}
                  {!locked && (isAssignee || isHelper || isManager) && (
                    <button type="button" onClick={() => openFile(f)} className="mt-2 w-full text-[11px] font-700 py-1.5" style={{ background: "var(--card)", borderRadius: "8px", color: "var(--primary-text)" }}>
                      ⬆ 워크스페이스에서 새 버전 올리기 →
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {fileIds.length > linkedFiles.length && <p className="text-[11px] mt-1" style={muted}>볼 수 없거나 지워진 파일 {fileIds.length - linkedFiles.length}개</p>}
      </div>
      {notice && <p role="status" className="text-xs mb-3 px-3 py-2 rounded-lg" style={{ background: "#16a34a18", color: "#15803d" }}>✓ {notice}</p>}
      {error && <p role="alert" className="text-xs mb-3" style={{ color: "#ef4444" }}>{error}</p>}
    </>
  );
}
