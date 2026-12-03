import StillImg from "./StillImg";
import { useEffect, useRef, useState } from "react";
import { useProject, type Task, type TaskStatus, type TaskPriority, type Member } from "../context/ProjectContext";
import { memberInfo } from "./TaskBoard";
import Avatar from "./Avatar";
import TaskCollaboration from "./TaskCollaboration";

const commentEmojis = ["👍", "❤️", "😂", "🎉", "👀", "✅"];

interface Props {
  task: Task;
  members: Member[];
  columns: { id: TaskStatus; label: string; color: string; bg: string }[];
  priorityLabel: Record<TaskPriority, { label: string; color: string }>;
  currentMember: Member | null;
  isManager: boolean;
  isAssignee: boolean;
  canChangeStatus: boolean;
  locked: boolean;
  onClose: () => void;
  onUpdateDetails: (patch: Partial<{ title: string; assigneeIds: string[]; priority: TaskPriority; due: string; tags: string[] }>) => Promise<boolean> | void; // false면 저장 실패
  onChangeStatus: (status: TaskStatus) => void;
  onDelete: () => void;
  onToggleChecklist: (itemId: number, done: boolean) => void;
  onAddChecklistItem: (text: string, assigneeMemberId: string | null) => Promise<boolean> | void; // false면 저장 실패(입력을 되돌림)
  onSetChecklistAssignee: (itemId: number, memberId: string | null) => void;
  onDeleteChecklistItem: (itemId: number) => void;
  onAddComment: (text: string) => Promise<boolean> | void;
  onReject: (reason: string) => Promise<boolean> | void;
  onToggleCommentReaction: (commentId: number, emoji: string) => void;
  onToggleTeamSchedule: (checked: boolean) => void;
  onTogglePersonalSchedule: (checked: boolean) => void;
}

export default function TaskDetailPanel({
  task,
  members,
  columns,
  priorityLabel,
  currentMember,
  isManager,
  isAssignee,
  canChangeStatus,
  locked,
  onClose,
  onUpdateDetails,
  onChangeStatus,
  onDelete,
  onToggleChecklist,
  onAddChecklistItem,
  onSetChecklistAssignee,
  onDeleteChecklistItem,
  onAddComment,
  onReject,
  onToggleCommentReaction,
  onToggleTeamSchedule,
  onTogglePersonalSchedule,
}: Props) {
  const { openMemberProfile } = useProject();
  const [assigneeSearch, setAssigneeSearch] = useState("");
  useEffect(() => { setAssigneeSearch(""); }, [task.id]);
  // 제목은 입력하는 동안 화면에만 두고, 칸을 벗어나거나 Enter, 0.5초 멈췄을 때 한 번 저장한다
  // (예전엔 글자마다 저장 + 과제 목록 다시 읽기라 입력이 버벅이고, 응답 순서가 엇갈리면 중간 글자로 저장될 수 있었다).
  const [titleDraft, setTitleDraft] = useState(task.title);
  const titleInput = useRef<HTMLInputElement>(null);
  // save는 입력할 때의 onUpdateDetails(그 과제에 저장하는 함수)라, 다른 과제로 넘어간 뒤에 저장해도 원래 과제에 들어간다.
  type PendingTitle = { taskId: number; value: string; save: Props["onUpdateDetails"] };
  const pendingTitle = useRef<PendingTitle | null>(null);
  const saveTitleRef = useRef<(pending: PendingTitle) => void>(() => {});
  saveTitleRef.current = ({ taskId, value, save }) => {
    pendingTitle.current = null;
    const title = value.trim();
    if (taskId !== task.id) { if (title) void save({ title }); return; } // 다른 과제로 넘어가거나 창을 닫으며 남은 저장
    if (!title) { if (document.activeElement !== titleInput.current) setTitleDraft(task.title); return; }
    if (title === task.title) return;
    void Promise.resolve(onUpdateDetails({ title })).then((ok) => {
      if (ok === false && document.activeElement !== titleInput.current) setTitleDraft(task.title);
    });
  };
  // 다른 과제를 열면 그 제목으로, 저장된 제목이 바뀌면(저장 완료·다른 사람의 수정) 입력 중이 아닐 때만 맞춘다.
  const titleTaskId = useRef(task.id);
  useEffect(() => {
    const switched = titleTaskId.current !== task.id;
    titleTaskId.current = task.id;
    if (switched || document.activeElement !== titleInput.current) setTitleDraft(task.title);
  }, [task.id, task.title]);
  useEffect(() => {
    if (pendingTitle.current === null) return;
    const timer = setTimeout(() => { if (pendingTitle.current) saveTitleRef.current(pendingTitle.current); }, 500);
    return () => clearTimeout(timer);
  }, [titleDraft]);
  // 0.5초가 되기 전에 다른 과제로 넘어가거나 창을 닫으면 남은 제목을 저장한다.
  useEffect(() => () => {
    if (pendingTitle.current) saveTitleRef.current(pendingTitle.current);
  }, [task.id]);
  function changeTitle(value: string) {
    pendingTitle.current = { taskId: task.id, value, save: onUpdateDetails };
    setTitleDraft(value);
  }
  function commitTitle() {
    if (pendingTitle.current) saveTitleRef.current(pendingTitle.current);
    else if (!titleDraft.trim()) setTitleDraft(task.title);
  }
  const [tagDraft, setTagDraft] = useState("");
  const [checklistDraft, setChecklistDraft] = useState("");
  const [checklistAssignee, setChecklistAssignee] = useState(""); // "" = 담당자 없음
  const [commentDraft, setCommentDraft] = useState("");
  // 보낸 뒤 입력칸을 비우고, 저장에 실패하면(false) 그 사이 새로 입력하지 않았을 때만 되돌린다.
  async function submitChecklist() {
    const text = checklistDraft;
    if (!text.trim()) return;
    setChecklistDraft("");
    if ((await onAddChecklistItem(text, checklistAssignee || null)) === false) setChecklistDraft((current) => current || text);
  }
  async function submitComment() {
    const text = commentDraft;
    if (!text.trim()) return;
    setCommentDraft("");
    if ((await onAddComment(text)) === false) setCommentDraft((current) => current || text);
  }
  // 검토 반려: 사유를 꼭 적게 하고, 보내면 상태가 진행 중으로 돌아가며 사유가 반려 피드백 댓글로 남는다.
  const [rejectDraft, setRejectDraft] = useState<string | null>(null); // null = 반려 입력칸 닫힘
  useEffect(() => { setRejectDraft(null); }, [task.id]);
  async function submitReject() {
    const reason = rejectDraft ?? "";
    if (!reason.trim()) return;
    setRejectDraft(null);
    if ((await onReject(reason)) === false) setRejectDraft((current) => current || reason);
  }
  const [commentEmojiPickerOpen, setCommentEmojiPickerOpen] = useState(false);
  const [reactionPickerCommentId, setReactionPickerCommentId] = useState<number | null>(null);

  const doneCount = task.checklist.filter((c) => c.done).length;
  const canEditFields = isManager && !locked;
  const canEditSubtasks = !locked && (isManager || isAssignee);
  const taskAssignees = members.filter((m) => task.assigneeIds.includes(m.id));
  const showAssigneeSearch = members.length > 8;
  const assigneeSearchTrimmed = assigneeSearch.trim().toLowerCase();
  const visibleAssigneeMembers = assigneeSearchTrimmed
    ? members.filter((m) => m.name.toLowerCase().includes(assigneeSearchTrimmed))
    : members;

  function addTag() {
    const value = tagDraft.trim();
    if (!value || task.tags.includes(value)) return;
    onUpdateDetails({ tags: [...task.tags, value] });
    setTagDraft("");
  }

  function removeTag(tag: string) {
    onUpdateDetails({ tags: task.tags.filter((t) => t !== tag) });
  }

  function toggleAssignee(id: string) {
    const next = task.assigneeIds.includes(id) ? task.assigneeIds.filter((n) => n !== id) : [...task.assigneeIds, id];
    if (next.length === 0) return;
    onUpdateDetails({ assigneeIds: next });
  }

  return (
    <>
      <div onClick={onClose} className="fixed inset-0 z-40" style={{ background: "rgba(15,23,42,0.4)" }} />
      <div
        className="fixed top-0 right-0 h-full z-50 flex flex-col"
        style={{ width: "420px", maxWidth: "92vw", background: "var(--surface-opaque)", boxShadow: "-8px 0 24px rgba(0,0,0,0.16)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)" }}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: "var(--border)" }}>
          <span className="text-xs font-700 uppercase tracking-widest" style={{ color: "var(--muted-foreground)", fontFamily: "var(--font-jetbrains)" }}>
            과제 상세
          </span>
          <button onClick={onClose} className="text-sm px-2 py-1" style={{ color: "var(--muted-foreground)" }}>
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {canEditFields ? (
            <input
              ref={titleInput}
              value={titleDraft}
              maxLength={200}
              onChange={(e) => changeTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commitTitle(); } }}
              className="w-full text-base font-700 px-0 py-1 mb-3 outline-none border-0 border-b bg-transparent"
              style={{ borderColor: "var(--border)" }}
            />
          ) : (
            <h3 className="text-base font-700 mb-3 leading-snug">{task.title}</h3>
          )}

          <div className="mb-4">
            <div className="text-xs font-600 mb-1.5" style={{ color: "var(--muted-foreground)" }}>담당자</div>
            {canEditFields ? (
              <div>
                {showAssigneeSearch && (
                  <input
                    value={assigneeSearch}
                    onChange={(e) => setAssigneeSearch(e.target.value)}
                    placeholder="담당자 검색"
                    className="w-full text-xs px-3 py-1.5 border outline-none mb-2"
                    style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--background)", fontFamily: "var(--font-outfit)" }}
                  />
                )}
                <div className="flex items-center gap-2 flex-wrap max-h-40 overflow-y-auto pr-1">
                  {visibleAssigneeMembers.map((m) => {
                    const checked = task.assigneeIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleAssignee(m.id)}
                        aria-pressed={checked}
                        className="flex items-center gap-1.5 pl-1 pr-2.5 py-1 text-xs font-600 shrink-0 transition-all"
                        style={{
                          background: checked ? `${m.color}18` : "var(--muted)",
                          color: checked ? m.color : "var(--muted-foreground)",
                          borderRadius: "20px",
                          opacity: checked ? 1 : 0.5,
                        }}
                      >
                        <span
                          className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-700 shrink-0 overflow-hidden"
                          style={{ background: m.avatarUrl ? "var(--card)" : checked ? `${m.color}30` : "var(--border)", color: checked ? m.color : "var(--muted-foreground)" }}
                        >
                          {m.avatarUrl ? <StillImg src={m.avatarUrl} alt={m.name} className="w-full h-full object-cover" /> : m.avatar}
                        </span>
                        {m.name}
                      </button>
                    );
                  })}
                  {visibleAssigneeMembers.length === 0 && (
                    <div className="text-xs py-1" style={{ color: "var(--muted-foreground)" }}>검색 결과가 없어요</div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                {task.assigneeIds.map((id) => {
                  const info = memberInfo(members, id);
                  return (
                    <div
                      key={id}
                      className="flex items-center gap-1.5 pl-1 pr-2.5 py-1 text-xs font-600 shrink-0"
                      style={{ background: `${info.color}18`, color: info.color, borderRadius: "20px" }}
                    >
                      <button
                        type="button"
                        onClick={() => openMemberProfile(id)}
                        title={`${info.name} 프로필 보기`}
                        className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-700 shrink-0 overflow-hidden"
                        style={{ background: info.avatarUrl ? "var(--card)" : `${info.color}30`, color: info.color }}
                      >
                        {info.avatarUrl ? <StillImg src={info.avatarUrl} alt={info.name} className="w-full h-full object-cover" /> : info.avatar}
                      </button>
                      {info.name}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <TaskCollaboration task={task} locked={locked} />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
            <div>
              <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>우선순위</div>
              {canEditFields ? (
                <select
                  value={task.priority}
                  onChange={(e) => onUpdateDetails({ priority: e.target.value as TaskPriority })}
                  className="w-full text-xs px-2 py-1.5 border outline-none"
                  style={{ borderColor: "var(--border)", borderRadius: "var(--radius-sm)", background: "var(--background)" }}
                >
                  {(Object.keys(priorityLabel) as TaskPriority[]).map((p) => (
                    <option key={p} value={p}>{priorityLabel[p].label}</option>
                  ))}
                </select>
              ) : (
                <span
                  className="text-xs font-600 px-2 py-0.5 inline-block"
                  style={{ background: `${priorityLabel[task.priority].color}15`, color: priorityLabel[task.priority].color, borderRadius: "20px" }}
                >
                  {priorityLabel[task.priority].label}
                </span>
              )}
            </div>

            <div>
              <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>마감일</div>
              {canEditFields ? (
                <input
                  type="date"
                  value={task.due}
                  onChange={(e) => onUpdateDetails({ due: e.target.value })}
                  className="w-full text-xs px-2 py-1.5 border outline-none"
                  style={{ borderColor: "var(--border)", borderRadius: "var(--radius-sm)", background: "var(--background)", fontFamily: "var(--font-jetbrains)" }}
                />
              ) : (
                <span className="text-xs" style={{ fontFamily: "var(--font-jetbrains)" }}>{task.due || "미정"}</span>
              )}
            </div>

            <div>
              <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>상태</div>
              <select
                value={task.status}
                disabled={!canChangeStatus || locked || (!isManager && task.status === "done")}
                onChange={(e) => onChangeStatus(e.target.value as TaskStatus)}
                className="w-full text-xs px-2 py-1.5 border outline-none"
                style={{
                  borderColor: "var(--border)",
                  borderRadius: "var(--radius-sm)",
                  background: canChangeStatus && !locked ? "var(--background)" : "var(--muted)",
                  color: canChangeStatus && !locked ? "var(--foreground)" : "var(--muted-foreground)",
                }}
              >
                {columns.map((c) => (
                  <option key={c.id} value={c.id} disabled={!isManager && c.id === "done"}>
                    {c.label}{!isManager && c.id === "done" ? " (팀장·부팀장)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {task.status === "review" && !locked && (
            <div className="mb-4 p-3" style={{ background: "var(--muted)", borderRadius: "10px" }}>
              {isManager ? (
                rejectDraft === null ? (
                  <div className="flex gap-2">
                    <button
                      onClick={() => onChangeStatus("done")}
                      className="flex-1 text-xs font-700 py-2"
                      style={{ background: "var(--primary)", color: "#fff", borderRadius: "var(--radius-sm)" }}
                    >
                      승인 (완료)
                    </button>
                    <button
                      onClick={() => setRejectDraft("")}
                      className="flex-1 text-xs font-700 py-2"
                      style={{ background: "#ef444415", color: "#ef4444", borderRadius: "var(--radius-sm)" }}
                    >
                      반려
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <textarea
                      autoFocus
                      value={rejectDraft}
                      maxLength={2000}
                      rows={3}
                      onChange={(e) => setRejectDraft(e.target.value)}
                      placeholder="반려 사유와 고칠 점을 적어 주세요. 댓글에 반려 피드백으로 남아요."
                      className="w-full text-xs px-3 py-2 outline-none resize-none"
                      style={{ background: "var(--background)", border: "1px solid var(--border)", borderRadius: "8px" }}
                    />
                    <div className="flex gap-2 justify-end">
                      <button onClick={() => setRejectDraft(null)} className="text-xs px-3 py-1.5" style={{ color: "var(--muted-foreground)" }}>
                        취소
                      </button>
                      <button
                        onClick={() => void submitReject()}
                        disabled={!rejectDraft.trim()}
                        className="text-xs font-700 px-3 py-1.5"
                        style={{ background: rejectDraft.trim() ? "#ef4444" : "var(--border)", color: "#fff", borderRadius: "20px" }}
                      >
                        반려하기
                      </button>
                    </div>
                  </div>
                )
              ) : (
                <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                  팀장·부팀장의 검토를 기다리고 있어요. 승인되면 완료로, 반려되면 피드백과 함께 진행 중으로 돌아와요.
                </div>
              )}
            </div>
          )}

          <div className="mb-4">
            <div className="text-xs font-600 mb-1.5" style={{ color: "var(--muted-foreground)" }}>태그</div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {task.tags.map((tag) => (
                <span key={tag} className="text-xs px-2 py-0.5 flex items-center gap-1" style={{ background: "var(--secondary)", color: "var(--primary-text)", borderRadius: "20px" }}>
                  {tag}
                  {canEditFields && (
                    <button onClick={() => removeTag(tag)} style={{ color: "var(--primary-text)" }}>✕</button>
                  )}
                </span>
              ))}
              {canEditFields && (
                <input
                  value={tagDraft}
                  maxLength={30}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && addTag()}
                  placeholder="+ 태그"
                  className="text-xs px-2 py-1 outline-none w-16"
                  style={{ background: "var(--muted)", borderRadius: "20px" }}
                />
              )}
            </div>
          </div>

          <div className="mb-4">
            <div className="text-xs font-600 mb-1.5" style={{ color: "var(--muted-foreground)" }}>일정에 추가</div>
            {!task.due ? (
              <div className="text-xs text-center py-2" style={{ background: "var(--muted)", color: "var(--muted-foreground)", borderRadius: "8px" }}>
                마감일을 먼저 설정하면 일정에 추가할 수 있어요
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label
                  className="flex items-center gap-2 text-xs px-2.5 py-1.5"
                  style={{ background: "var(--muted)", borderRadius: "8px", opacity: isManager && !locked ? 1 : 0.6 }}
                >
                  <input
                    type="checkbox"
                    checked={!!task.teamScheduleEventId}
                    disabled={!isManager || locked}
                    onChange={(e) => onToggleTeamSchedule(e.target.checked)}
                  />
                  팀 일정에 추가
                  {!isManager && <span className="ml-auto" style={{ color: "var(--muted-foreground)" }}>팀장·부팀장만 가능</span>}
                </label>
                <label
                  className="flex items-center gap-2 text-xs px-2.5 py-1.5"
                  style={{ background: "var(--muted)", borderRadius: "8px", opacity: isAssignee && !locked ? 1 : 0.6 }}
                >
                  <input
                    type="checkbox"
                    checked={!!task.personalScheduleEventId}
                    disabled={!isAssignee || locked}
                    onChange={(e) => onTogglePersonalSchedule(e.target.checked)}
                  />
                  내 개인 일정에 추가
                  {!isAssignee && <span className="ml-auto" style={{ color: "var(--muted-foreground)" }}>담당자만 가능</span>}
                </label>
              </div>
            )}
          </div>

          <div className="h-px mb-4" style={{ background: "var(--border)" }} />

          {/* 세부 업무: 과제를 나눠 과제 담당자에게 하나씩 맡긴다 */}
          <div className="mb-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-700">세부 업무</span>
              <span className="text-xs" style={{ color: "var(--muted-foreground)", fontFamily: "var(--font-jetbrains)" }}>
                {doneCount}/{task.checklist.length}
              </span>
            </div>
            <div className="flex flex-col gap-1.5 mb-2">
              {task.checklist.map((item) => {
                const owner = item.assigneeMemberId ? members.find((m) => m.id === item.assigneeMemberId) : undefined;
                // 완료 표시: 그 세부 업무의 담당자(없으면 과제 담당자 누구나)와 팀장·부팀장
                const canToggle = !locked && (isManager || (item.assigneeMemberId ? item.assigneeMemberId === currentMember?.id : isAssignee));
                return (
                  <div key={item.id} className="flex items-center gap-2 text-xs px-2.5 py-1.5" style={{ background: "var(--muted)", borderRadius: "8px" }}>
                    <input type="checkbox" checked={item.done} disabled={!canToggle} onChange={(e) => onToggleChecklist(item.id, e.target.checked)} aria-label={`${item.text} 완료`} />
                    <span className="flex-1 min-w-0 break-words" style={{ textDecoration: item.done ? "line-through" : "none", color: item.done ? "var(--muted-foreground)" : "var(--foreground)" }}>
                      {item.text}
                    </span>
                    {canEditSubtasks ? (
                      <select
                        value={item.assigneeMemberId ?? ""}
                        onChange={(e) => onSetChecklistAssignee(item.id, e.target.value || null)}
                        className="text-xs px-1.5 py-0.5 border outline-none shrink-0 max-w-[96px]"
                        style={{ borderColor: "var(--border)", borderRadius: "6px", background: "var(--surface-opaque)", color: "var(--foreground)" }}
                        aria-label={`${item.text} 담당자`}
                      >
                        <option value="">담당자 없음</option>
                        {taskAssignees.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    ) : (
                      owner && <span className="shrink-0 px-1.5 py-0.5" style={{ background: "var(--secondary)", color: "var(--primary-text)", borderRadius: "6px" }}>{owner.name}</span>
                    )}
                    {canEditSubtasks && (
                      <button onClick={() => onDeleteChecklistItem(item.id)} className="shrink-0 px-1" style={{ color: "var(--muted-foreground)" }} title="세부 업무 삭제" aria-label={`${item.text} 삭제`}>
                        ✕
                      </button>
                    )}
                  </div>
                );
              })}
              {task.checklist.length === 0 && (
                <div className="text-xs text-center py-2" style={{ color: "var(--muted-foreground)" }}>
                  아직 세부 업무가 없어요. 과제를 나눠 담당자에게 하나씩 맡겨 보세요.
                </div>
              )}
            </div>
            {!isManager && !isAssignee && (
              <div className="text-xs text-center py-2 mb-2" style={{ background: "var(--muted)", color: "var(--muted-foreground)", borderRadius: "8px" }}>
                팀장·부팀장과 이 과제의 담당자만 세부 업무를 나눌 수 있어요
              </div>
            )}
            {canEditSubtasks && (
              <div className="flex gap-2">
                <input
                  value={checklistDraft}
                  maxLength={2000}
                  onChange={(e) => setChecklistDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void submitChecklist()}
                  placeholder="세부 업무 추가..."
                  className="flex-1 min-w-0 text-xs px-3 py-1.5 outline-none"
                  style={{ background: "var(--muted)", borderRadius: "20px" }}
                />
                <select
                  value={checklistAssignee}
                  onChange={(e) => setChecklistAssignee(e.target.value)}
                  className="text-xs px-1.5 border outline-none shrink-0 max-w-[96px]"
                  style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--surface-opaque)", color: "var(--foreground)" }}
                  aria-label="새 세부 업무 담당자"
                >
                  <option value="">담당자 없음</option>
                  {taskAssignees.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <button
                  onClick={() => void submitChecklist()}
                  className="px-3 text-xs font-700 shrink-0 transition-all"
                  style={{
                    background: checklistDraft.trim() ? "var(--primary)" : "var(--muted)",
                    color: checklistDraft.trim() ? "#fff" : "var(--muted-foreground)",
                    borderRadius: "20px",
                  }}
                >
                  추가
                </button>
              </div>
            )}
          </div>

          <div className="h-px mb-4" style={{ background: "var(--border)" }} />

          {/* Comments */}
          <div>
            <span className="text-xs font-700 block mb-2">댓글 ({task.comments.length})</span>
            <div className="flex flex-col gap-3 mb-3">
              {task.comments.map((c) => {
                const liveMember = c.memberId ? members.find((m) => m.id === c.memberId) : undefined;
                return (
                <div key={c.id} className="group/comment flex items-start gap-2.5">
                  <button
                    type="button"
                    onClick={() => liveMember && openMemberProfile(liveMember.id)}
                    disabled={!liveMember}
                    title={liveMember ? `${liveMember.name} 프로필 보기` : undefined}
                    className="shrink-0"
                  >
                    <Avatar
                      url={liveMember?.avatarUrl ?? null}
                      initial={liveMember?.avatar ?? c.avatar}
                      color={liveMember?.color ?? "#4a74b5"}
                      size={28}
                    />
                  </button>
                  <div className="relative flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-700">{c.author}</span>
                      {c.kind === "rejection" && (
                        <span className="text-[10px] font-700 px-1.5 py-0.5" style={{ background: "#ef444420", color: "#ef4444", borderRadius: "6px" }}>반려 피드백</span>
                      )}
                      <span className="text-xs" style={{ color: "var(--muted-foreground)", fontFamily: "var(--font-jetbrains)" }}>{c.date}</span>
                    </div>
                    <p
                      className="text-xs mt-0.5 leading-relaxed px-3 py-2 whitespace-pre-wrap"
                      style={{ background: c.kind === "rejection" ? "#ef444412" : "var(--muted)", border: c.kind === "rejection" ? "1px solid #ef444440" : undefined, borderRadius: "10px", color: "var(--foreground)" }}
                    >
                      {c.text}
                    </p>
                    <div className="absolute right-0 top-0 opacity-0 pointer-events-none group-hover/comment:opacity-100 group-hover/comment:pointer-events-auto group-focus-within/comment:opacity-100 group-focus-within/comment:pointer-events-auto transition-opacity z-10">
                      <button
                        onClick={() => setReactionPickerCommentId((id) => id === c.id ? null : c.id)}
                        className="w-7 h-7 flex items-center justify-center text-xs"
                        style={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: "50%", boxShadow: "var(--shadow-card)" }}
                        title="반응하기"
                        aria-label="반응하기"
                      >
                        😊
                      </button>
                      {reactionPickerCommentId === c.id && (
                        <div className="absolute top-0 right-full mr-1 flex items-center gap-0.5 p-1" style={{ background: "var(--card-glass)", border: "1px solid var(--border)", borderRadius: "14px", boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)", animation: "reaction-picker-in 180ms cubic-bezier(0.22, 1, 0.36, 1)" }}>
                          {commentEmojis.map((emoji) => (
                            <button key={emoji} onClick={() => { onToggleCommentReaction(c.id, emoji); setReactionPickerCommentId(null); }} className="w-7 h-7 text-sm transition-transform hover:scale-110" title={`${emoji} 반응`}>
                              {emoji}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {c.reactions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 mt-1.5">
                        {[...new Set(c.reactions.map((reaction) => reaction.emoji))].map((emoji) => {
                          const reactions = c.reactions.filter((reaction) => reaction.emoji === emoji);
                          const reactedByMe = reactions.some((reaction) => reaction.memberId === currentMember?.id);
                          return (
                            <button
                              key={emoji}
                              onClick={() => onToggleCommentReaction(c.id, emoji)}
                              className="h-6 px-1.5 flex items-center gap-1 text-xs transition-all"
                              style={{ background: reactedByMe ? "var(--secondary)" : "var(--muted)", color: "var(--foreground)", border: reactedByMe ? "1px solid var(--primary)" : "1px solid transparent", borderRadius: "12px", animation: "reaction-pop 280ms cubic-bezier(0.22, 1, 0.36, 1)" }}
                              title={`${reactions.map((reaction) => members.find((m) => m.id === reaction.memberId)?.name ?? "팀원").join(", ")} 반응`}
                            >
                              <span>{emoji}</span><span className="font-600">{reactions.length}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
                );
              })}
              {task.comments.length === 0 && (
                <div className="text-xs text-center py-2" style={{ color: "var(--muted-foreground)" }}>
                  아직 댓글이 없어요.
                </div>
              )}
            </div>
            {!locked && (
              <div className="relative flex gap-2">
                <button
                  onClick={() => setCommentEmojiPickerOpen((open) => !open)}
                  className="w-8 h-8 shrink-0 text-sm"
                  style={{ background: "var(--muted)", borderRadius: "50%" }}
                  title="이모지 추가"
                  aria-label="이모지 추가"
                >
                  😊
                </button>
                {commentEmojiPickerOpen && (
                  <div className="absolute bottom-full left-0 mb-1 flex items-center gap-0.5 p-1 z-20" style={{ background: "var(--card-glass)", border: "1px solid var(--border)", borderRadius: "14px", boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)", animation: "reaction-picker-in 180ms cubic-bezier(0.22, 1, 0.36, 1)" }}>
                    {commentEmojis.map((emoji) => (
                      <button key={emoji} onClick={() => { setCommentDraft((draft) => `${draft}${emoji}`); setCommentEmojiPickerOpen(false); }} className="w-7 h-7 text-sm transition-transform hover:scale-110" title={emoji}>
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
                <input
                  value={commentDraft}
                  maxLength={2000}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void submitComment()}
                  placeholder="댓글 남기기..."
                  className="flex-1 text-xs px-3 py-2 outline-none"
                  style={{ background: "var(--muted)", borderRadius: "20px" }}
                />
                <button
                  onClick={() => void submitComment()}
                  className="px-3 text-xs font-700 shrink-0 transition-all"
                  style={{
                    background: commentDraft.trim() ? "var(--primary)" : "var(--muted)",
                    color: commentDraft.trim() ? "#fff" : "var(--muted-foreground)",
                    borderRadius: "20px",
                  }}
                >
                  등록
                </button>
              </div>
            )}
          </div>
        </div>

        {isManager && !locked && (
          <div className="px-5 py-4 border-t" style={{ borderColor: "var(--border)" }}>
            <button
              onClick={onDelete}
              className="w-full text-xs font-700 py-2 transition-all"
              style={{ background: "#ef444415", color: "#ef4444", borderRadius: "var(--radius-sm)" }}
            >
              과제 삭제
            </button>
          </div>
        )}
      </div>
    </>
  );
}
