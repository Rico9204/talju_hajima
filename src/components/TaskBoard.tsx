import { useEffect, useState } from "react";
import { useProject, type Member, type TaskStatus, type TaskPriority } from "../context/ProjectContext";
import TaskDetailPanel from "./TaskDetailPanel";
import ConfirmDialog from "./ConfirmDialog";
import Avatar from "./Avatar";
import WindowPanel from "./WindowPanel";
import TaskCreateModal from "./TaskCreateModal";
import type { NewTaskInput } from "../api/types";
import WbsSection from "./wbs/WbsSection";
import { useLongPressStatusDrag } from "../lib/useLongPressDrag";

export function memberInfo(members: Member[], id: string): { name: string; avatar: string; avatarUrl: string | null; color: string } {
  const m = members.find((m) => m.id === id);
  return m
    ? { name: m.name, avatar: m.avatar, avatarUrl: m.avatarUrl, color: m.color }
    : { name: "알 수 없음", avatar: "?", avatarUrl: null, color: "#454b6e" };
}

const columns: { id: TaskStatus; label: string; color: string; bg: string }[] = [
  { id: "todo", label: "예정", color: "#454b6e", bg: "#454b6e66" },
  { id: "inprogress", label: "진행 중", color: "var(--status-inprogress)", bg: "var(--status-inprogress-bg)" },
  { id: "review", label: "검토 중", color: "#d69a4e", bg: "#d69a4e66" },
  { id: "done", label: "완료", color: "#5b9a74", bg: "#5b9a7466" },
];

// 상태 이동 버튼의 글자색: 바탕(반투명)보다 훨씬 진하게.
const STATUS_TEXT: Record<TaskStatus, string> = { todo: "var(--status-todo-text)", inprogress: "var(--status-inprogress-text)", review: "var(--status-review-text)", done: "var(--status-done-text)" };

const priorityLabel: Record<TaskPriority, { label: string; color: string }> = {
  high: { label: "긴급", color: "#c9625b" },
  mid: { label: "보통", color: "#d69a4e" },
  low: { label: "낮음", color: "#5b9a74" },
};
// 칩 글자는 바탕(반투명)보다 훨씬 진하게 — 배경 사진 위에서도 읽히도록.
const PRIORITY_TEXT: Record<TaskPriority, string> = { high: "#8f3a35", mid: "#7a4f12", low: "#2f6b4a" };
const cardStyle = { background: "var(--card-glass)", borderRadius: "var(--radius)", boxShadow: "var(--shadow-card)", backdropFilter: "var(--panel-blur)", WebkitBackdropFilter: "var(--panel-blur)" };

function daysUntilDue(due: string): number | null {
  if (!due.trim()) return null;
  const target = new Date(due + "T00:00:00");
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

// 카드에는 연도 없이 월/일만 짧게 보여준다.
function shortDue(due: string): string {
  const parts = due.split("-");
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : due;
}

export default function TaskBoard({ focusTaskId }: { focusTaskId?: number } = {}) {
  const {
    project, team, isManager, currentMember,
    tasks, addTask, updateTaskDetails, moveTask, deleteTask,
    toggleTaskChecklistItem, addTaskChecklistItem, setTaskChecklistAssignee, deleteTaskChecklistItem, addTaskComment, rejectTaskReview, toggleTaskCommentReaction,
    toggleTaskTeamSchedule, toggleTaskPersonalSchedule, openMemberProfile, markSectionViewed,
  } = useProject();
  const [boardOpen, setBoardOpen] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [view, setView] = useState<"board" | "member">("board");
  const [assigneeFilterSearch, setAssigneeFilterSearch] = useState("");
  const [laneMemberSearch, setLaneMemberSearch] = useState(""); // 팀원별 보기: 담당자(팀원) 이름 검색
  const [boardSearch, setBoardSearch] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: number; title: string } | null>(null); // 삭제 확인 창
  const [creating, setCreating] = useState(false); // 과제 만들기 창(화면 가운데)

  const locked = project.status === "done";
  const canDragMove = isManager && !locked;
  const {
    dragging: boardDragging,
    hoverStatus: boardHoverStatus,
    startHold: startBoardHold,
    consumeJustDragged: consumeBoardDragged,
  } = useLongPressStatusDrag({
    enabled: canDragMove,
    onDropStatus: (taskId, status) => {
      void run(() => moveTask(taskId, status), "과제 상태를 바꾸지 못했습니다.");
    },
  });

  useEffect(() => {
    setFilter("all");
    setAssigneeFilterSearch("");
    setLaneMemberSearch("");
    setBoardSearch("");
    setSelectedTaskId(null);
    setCreating(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  // 대시보드 현황판/다가오는 마감에서 특정 과제로 딥링크했을 때 상세 패널을 연다.
  useEffect(() => {
    if (focusTaskId != null) setSelectedTaskId(focusTaskId);
  }, [focusTaskId]);

  useEffect(() => {
    if (currentMember) void markSectionViewed("tasks");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, currentMember?.id]);

  const filterOptions = [{ id: "all", label: "전체" }, ...team.members.map((m) => ({ id: m.id, label: m.name }))];
  const showAssigneeFilterSearch = team.members.length > 8;
  const assigneeFilterSearchTrimmed = assigneeFilterSearch.trim().toLowerCase();
  const visibleFilterOptions = assigneeFilterSearchTrimmed
    ? filterOptions.filter((o) => o.id === "all" || o.label.toLowerCase().includes(assigneeFilterSearchTrimmed))
    : filterOptions;
  const showBoardSearch = tasks.length > 8;
  const boardSearchTrimmed = boardSearch.trim().toLowerCase();
  const filtered = tasks.filter(
    (t) =>
      (filter === "all" || t.assigneeIds.includes(filter)) &&
      (!boardSearchTrimmed || t.title.toLowerCase().includes(boardSearchTrimmed))
  );
  const laneTasks = tasks.filter((t) => !boardSearchTrimmed || t.title.toLowerCase().includes(boardSearchTrimmed));
  const laneMemberSearchTrimmed = laneMemberSearch.trim().toLowerCase();
  const laneMembers = laneMemberSearchTrimmed
    ? team.members.filter((m) => m.name.toLowerCase().includes(laneMemberSearchTrimmed))
    : team.members;
  const selectedTask = tasks.find((t) => t.id === selectedTaskId) || null;

  // 저장 실패를 화면에 알린다(권한이 없거나 서버가 거부해도 예전에는 아무 반응이 없었다). 성공 여부를 돌려준다.
  const [actionError, setActionError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>, fallback = "저장하지 못했습니다. 다시 시도해 주세요."): Promise<boolean> {
    setActionError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : (e as { message?: string })?.message ?? fallback);
      return false;
    }
  }

  // 과제 만들기 창에서 보낸 내용으로 만든다. 실패하면 서버가 준 안내를 돌려줘 창에 보여 준다(창은 그대로).
  async function createTask(input: NewTaskInput): Promise<string | null> {
    if (locked) return "종료된 프로젝트에는 과제를 만들 수 없어요.";
    try {
      await addTask({ ...input, status: "todo" });
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : (e as { message?: string })?.message ?? "과제를 만들지 못했습니다.";
    }
  }

  const doneCount = tasks.filter((t) => t.status === "done").length;

  return (
    <div className="p-4 md:p-6">
      <div className="mb-5">
        <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)", fontFamily: "var(--font-jetbrains)" }}>
          과제 보드
        </div>
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-2xl font-700">{project.name}</h1>
            <p className="text-sm mt-0.5" style={{ color: "var(--muted-foreground)" }}>
              {doneCount}/{tasks.length}개 완료{project.status === "done" && " · 프로젝트 종료 (읽기 전용)"}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {/* Mini progress */}
            <div className="flex items-center gap-2">
              <div className="h-2 w-32" style={{ background: "var(--border)", borderRadius: "4px" }}>
                <div className="h-2" style={{ width: `${tasks.length ? (doneCount / tasks.length) * 100 : 0}%`, background: "linear-gradient(90deg, #4a74b5, #5b9a74)", borderRadius: "4px" }} />
              </div>
              <span className="text-xs font-700" style={{ color: "var(--primary-text)", fontFamily: "var(--font-jetbrains)" }}>
                {tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0}%
              </span>
            </div>
            {/* 과제 생성: 보드 오른쪽 위(완료 칸 위) 버튼 하나. 새 과제는 항상 "할 일"에서 시작한다
                (검토 중·완료로 바로 만들면 검토 흐름과 완료 수가 어긋난다). */}
            {!!currentMember && !locked && (
              <button
                type="button"
                onClick={() => setCreating(true)}
                aria-haspopup="dialog"
                className="text-xs font-700 px-4 py-2 transition-all"
                style={{ background: "var(--primary)", color: "#fff", borderRadius: "20px" }}
              >
                + 과제 생성
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Primary View: WBS Map (with + button in top-right to open/close Kanban Board) */}
      <WbsSection
        projectName={project.name}
        tasks={tasks}
        members={team.members}
        currentMemberId={currentMember?.id ?? null}
        cardStyle={cardStyle}
        boardOpen={boardOpen}
        locked={locked}
        canManage={isManager}
        onOpenAddTask={() => setCreating(true)}
        // 새 과제는 항상 "예정"에서 시작한다(검토 흐름: 완료는 팀장·부팀장이 검토 후에만). 서버도 예정이 아니면 거부한다.
        onAddTask={(input) => run(() => addTask({ ...input, status: "todo" }), "과제를 추가하지 못했습니다.")}
        onMoveTask={(taskId, status) => void run(() => moveTask(taskId, status), "과제 상태를 바꾸지 못했습니다.")}
        onAddChecklistItem={(taskId, text) => run(() => addTaskChecklistItem(taskId, text), "체크리스트 항목을 추가하지 못했습니다.")}
        onToggleChecklist={(taskId, itemId, done) => void run(() => toggleTaskChecklistItem(taskId, itemId, done), "체크리스트 상태를 바꾸지 못했습니다.")}
        onToggleBoard={() => setBoardOpen((prev) => !prev)}
        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
      />

      {/* Expandable Kanban / Member Board (opened via + button in WBS top-right) */}
      {boardOpen && (
      <div className="mt-6" style={{ animation: "fadeSlideIn 0.18s ease-out" }}>
      {/* Board / Member view toggle + Search */}
      <div className={`flex items-center justify-between gap-3 flex-wrap ${view === "board" ? "mb-3" : "mb-4"}`}>
        <div className="flex items-center gap-2 flex-wrap">
          {showBoardSearch && (
            <input
              value={boardSearch}
              onChange={(e) => setBoardSearch(e.target.value)}
              placeholder="과제 제목 검색"
              className="w-48 min-w-0 text-xs px-3 py-1.5 border outline-none"
              style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--card)", fontFamily: "var(--font-outfit)" }}
            />
          )}
          {view === "board" && showAssigneeFilterSearch && (
            <input
              value={assigneeFilterSearch}
              onChange={(e) => setAssigneeFilterSearch(e.target.value)}
              placeholder="담당자 검색"
              className="w-40 min-w-0 text-xs px-3 py-1.5 border outline-none"
              style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--card)", fontFamily: "var(--font-outfit)" }}
            />
          )}
          {view === "member" && (
            <input
              value={laneMemberSearch}
              onChange={(e) => setLaneMemberSearch(e.target.value)}
              placeholder="담당자 검색"
              aria-label="팀원별 보기에서 담당자 이름 검색"
              className="w-40 min-w-0 text-xs px-3 py-1.5 border outline-none"
              style={{ borderColor: "var(--border)", borderRadius: "20px", background: "var(--card)", fontFamily: "var(--font-outfit)" }}
            />
          )}
        </div>
        <div role="group" aria-label="보기 방식" className="inline-flex p-0.5" style={{ background: "var(--muted)", borderRadius: "20px" }}>
          {([["board", "보드"], ["member", "팀원별"]] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className="text-xs font-600 px-3.5 py-1.5 transition-all"
              style={{
                borderRadius: "16px",
                background: view === id ? "var(--surface-opaque)" : "transparent",
                color: view === id ? "var(--foreground)" : "var(--muted-foreground)",
                boxShadow: view === id ? "0 1px 3px rgba(34,42,58,0.12)" : "none",
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {view === "board" && <div className="flex gap-2 mb-6 flex-wrap">
        {visibleFilterOptions.map((a) => (
          <button
            key={a.id}
            onClick={() => setFilter(a.id)}
            className="text-xs font-600 px-4 py-2 transition-all"
            style={{
              background: filter === a.id ? "var(--primary)" : "var(--card)",
              color: filter === a.id ? "#fff" : "var(--foreground)",
              borderRadius: "40px",
              boxShadow: filter === a.id ? "0 4px 12px var(--primary-glow)" : "var(--shadow-card)",
            }}
          >
            {a.label}
          </button>
        ))}
        {visibleFilterOptions.length === 0 && (
          <div className="text-xs py-2" style={{ color: "var(--muted-foreground)" }}>검색 결과가 없어요</div>
        )}
      </div>}

      {/* Kanban */}
      {view === "board" ? (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
        {columns.map((col) => {
          const colTasks = filtered.filter((t) => t.status === col.id);
          const colTasksUnfiltered = tasks.filter((t) => t.status === col.id).length;
          const isDropTarget = boardDragging !== null && boardHoverStatus === col.id && boardDragging.fromStatus !== col.id;
          return (
            <div
              key={col.id}
              data-drop-status={col.id}
              className="transition-all"
              style={{
                borderRadius: "var(--radius)",
                outline: isDropTarget ? `2.5px dashed ${col.color}` : "2.5px dashed transparent",
                outlineOffset: "3px",
              }}
            >
            <WindowPanel id={`tasks-col-${col.id}`} title={`${col.label} · ${colTasks.length}`} style={cardStyle} bodyClassName="p-3">
              <div className="h-[3px] mb-3" style={{ background: col.color, borderRadius: "2px", opacity: 0.85 }} />
              <div className="flex flex-col gap-3 min-h-32">
                <div className="flex flex-col gap-3 max-h-[520px] overflow-y-auto pr-1 scrollbar-dark">
                {colTasks.map((task) => {
                  const dLeft = daysUntilDue(task.due);
                  const urgent = task.status !== "done" && dLeft !== null && dLeft <= 3;
                  const shownAssignees = task.assigneeIds.slice(0, 3);
                  const extraCount = task.assigneeIds.length - shownAssignees.length;
                  const isBeingDragged = boardDragging?.taskId === task.id;
                  return (
                    <div
                      key={task.id}
                      onPointerDown={(e) => startBoardHold(e, task)}
                      onClick={() => {
                        if (consumeBoardDragged()) return;
                        setSelectedTaskId(task.id);
                      }}
                      title={canDragMove ? "꾹 눌러 드래그하면 다른 상태로 이동할 수 있어요" : undefined}
                      className="p-4 group transition-all cursor-pointer select-none"
                      style={{
                        background: "var(--card-glass)",
                        borderRadius: "var(--radius)",
                        boxShadow: "var(--shadow-card)",
                        border: urgent ? "1.5px solid #c9625b" : "1.5px solid transparent",
                        backdropFilter: "var(--panel-blur)",
                        WebkitBackdropFilter: "var(--panel-blur)",
                        opacity: isBeingDragged ? 0.35 : 1,
                        transform: isBeingDragged ? "scale(0.97)" : undefined,
                      }}
                    >
                      {/* Priority + tags */}
                      <div className="flex items-center gap-1.5 mb-2.5 flex-wrap">
                        <span
                          className="text-xs font-600 px-2 py-0.5"
                          style={{ background: `${priorityLabel[task.priority].color}24`, color: PRIORITY_TEXT[task.priority], borderRadius: "20px" }}
                        >
                          {priorityLabel[task.priority].label}
                        </span>
                        {urgent && (
                          <span className="text-xs font-700 px-2 py-0.5" style={{ background: "rgba(201,98,91,0.14)", color: "#8f3a35", borderRadius: "20px" }}>
                            {dLeft! < 0 ? "기한 초과" : "마감임박"}
                          </span>
                        )}
                        {task.tags.map((tag) => (
                          <span key={tag} className="text-xs px-2 py-0.5" style={{ background: "rgba(74,116,181,0.12)", color: "#2f4e80", borderRadius: "20px" }}>
                            {tag}
                          </span>
                        ))}
                      </div>

                      <p className="text-sm font-600 leading-snug mb-3">{task.title}</p>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="flex -space-x-1.5 shrink-0">
                            {shownAssignees.map((id) => {
                              const info = memberInfo(team.members, id);
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); openMemberProfile(id); }}
                                  title={`${info.name} 프로필 보기`}
                                  style={{ border: "2px solid var(--card)", borderRadius: "50%" }}
                                >
                                  <Avatar url={info.avatarUrl} initial={info.avatar} color={info.color} size={20} />
                                </button>
                              );
                            })}
                            {extraCount > 0 && (
                              <div
                                className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-700"
                                style={{ background: "var(--muted)", color: "var(--muted-foreground)", border: "2px solid var(--card)" }}
                              >
                                +{extraCount}
                              </div>
                            )}
                          </div>
                          <span className="text-xs font-500 truncate" style={{ color: "var(--muted-foreground)" }}>
                            {task.assigneeIds.map((id) => memberInfo(team.members, id).name).join(", ")}
                          </span>
                        </div>
                        <span
                          className="text-xs font-600 px-2 py-0.5 shrink-0"
                          style={{
                            background: urgent ? "rgba(201,98,91,0.14)" : "var(--muted)",
                            color: urgent ? "#8f3a35" : "var(--muted-foreground)",
                            borderRadius: "20px",
                            fontFamily: "var(--font-jetbrains)",
                          }}
                        >
                          {task.due ? `~${shortDue(task.due)}` : "미정"}
                        </span>
                      </div>

                      {(() => {
                        // 세부 업무·댓글·도우미·연결 파일 수를 한 줄로(있는 것만)
                        const meta = [
                          task.checklist.length > 0 && `☑ ${task.checklist.filter((c) => c.done).length}/${task.checklist.length}`,
                          task.comments.length > 0 && `💬 ${task.comments.length}`,
                          (task.helperIds?.length ?? 0) > 0 && `🤝 도우미 ${task.helperIds.length}`,
                          (task.fileIds?.length ?? 0) > 0 && `📎 파일 ${task.fileIds.length}`,
                        ].filter(Boolean);
                        return meta.length > 0 && (
                          <div className="text-xs mt-2" style={{ color: "var(--muted-foreground)" }}
                            title={(task.helperIds?.length ?? 0) > 0 ? `도우미: ${task.helperIds.map((id) => memberInfo(team.members, id).name).join(", ")}` : undefined}>
                            {meta.join(" · ")}
                          </div>
                        );
                      })()}

                      {/* Move actions on hover */}
                      {!locked && (isManager || (task.status !== "done" && !!currentMember && task.assigneeIds.includes(currentMember.id))) && (
                        <div
                          className="flex gap-1.5 mt-3 opacity-0 group-hover:opacity-100 transition-opacity flex-wrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {columns
                            .filter((c) => c.id !== col.id && (isManager || c.id !== "done"))
                            .map((c) => (
                              <button
                                key={c.id}
                                onClick={() => void run(() => moveTask(task.id, c.id), "과제 상태를 바꾸지 못했습니다.")}
                                className="text-xs px-2.5 py-1 font-800 transition-colors"
                                style={{ background: c.bg, color: STATUS_TEXT[c.id], borderRadius: "20px" }}
                              >
                                {c.label} →
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {colTasks.length === 0 && (
                  <div className="p-4 text-center text-xs" style={{ border: `2px dashed color-mix(in srgb, ${col.color} 25%, transparent)`, color: "var(--muted-foreground)", borderRadius: "var(--radius)" }}>
                    {colTasksUnfiltered === 0 ? "과제 없음" : "조건에 맞는 과제가 없어요"}
                  </div>
                )}
                </div>
              </div>
            </WindowPanel>
            </div>
          );
        })}
      </div>
      ) : (
      <WindowPanel id="tasks-lanes" title="팀원별 · 상태별" collapsible={false} style={cardStyle}>
        <div className="overflow-x-auto">
          <div className="min-w-[880px]">
            <div className="grid grid-cols-[150px_repeat(4,minmax(0,1fr))] gap-3 px-4 pt-3 pb-1 text-[11.5px] font-700" style={{ color: "var(--muted-foreground)" }}>
              <span />
              {columns.map((c) => (
                <span key={c.id} className="flex items-center gap-1.5"><i className="w-2 h-2 rounded-full block" style={{ background: c.color }} />{c.label}</span>
              ))}
            </div>
            {laneMembers.length === 0 && (
              <div className="px-4 py-6 text-center text-xs" style={{ borderTop: "1px solid var(--border)", color: "var(--muted-foreground)" }}>검색 결과가 없어요</div>
            )}
            {laneMembers.map((m) => {
              const mine = laneTasks.filter((t) => t.assigneeIds.includes(m.id));
              const mineDone = mine.filter((t) => t.status === "done").length;
              return (
                <div key={m.id} className="grid grid-cols-[150px_repeat(4,minmax(0,1fr))] gap-3 px-4 py-3 items-start" style={{ borderTop: "1px solid var(--border)" }}>
                  <div className="min-w-0">
                    <button type="button" onClick={() => openMemberProfile(m.id)} title={`${m.name} 프로필 보기`} className="flex items-center gap-2.5 max-w-full">
                      <Avatar url={m.avatarUrl} initial={m.avatar} color={m.color} size={32} />
                      <span className="text-sm font-700 truncate">{m.name}</span>
                    </button>
                    <div className="text-[11.5px] mt-1.5 mb-1" style={{ color: "var(--muted-foreground)" }}>{mineDone}/{mine.length} 완료</div>
                    <div className="h-1.5" style={{ background: "var(--border)", borderRadius: "4px" }} aria-hidden="true">
                      <div className="h-1.5" style={{ width: `${mine.length ? (mineDone / mine.length) * 100 : 0}%`, background: m.color, borderRadius: "4px" }} />
                    </div>
                  </div>
                  {columns.map((c, index) => {
                    const cell = mine.filter((t) => t.status === c.id);
                    const isMemberDropTarget =
                      boardDragging !== null && boardHoverStatus === c.id && boardDragging.fromStatus !== c.id;
                    return (
                      <div
                        key={c.id}
                        data-drop-status={c.id}
                        className="flex flex-col gap-2 min-w-0 min-h-[56px] p-1 rounded-xl transition-all"
                        style={{
                          outline: isMemberDropTarget ? `2px dashed ${c.color}` : "2px dashed transparent",
                          background: isMemberDropTarget ? `${c.color}12` : "transparent",
                        }}
                      >
                        {cell.map((task) => {
                          const dLeft = daysUntilDue(task.due);
                          const urgent = task.status !== "done" && dLeft !== null && dLeft <= 3;
                          const isBeingDragged = boardDragging?.taskId === task.id;
                          return (
                            <button
                              key={task.id}
                              type="button"
                              onPointerDown={(e) => startBoardHold(e, task)}
                              onClick={() => {
                                if (consumeBoardDragged()) return;
                                setSelectedTaskId(task.id);
                              }}
                              title={canDragMove ? "드래그하거나 꾹 눌러 다른 상태로 이동" : undefined}
                              className="text-left p-2.5 transition-colors hover:bg-[var(--muted)] select-none"
                              style={{
                                background: "var(--card-glass)",
                                borderRadius: "12px",
                                border: `1.5px solid ${urgent ? "#c9625b" : "transparent"}`,
                                boxShadow: "var(--shadow-card)",
                                opacity: isBeingDragged ? 0.35 : 1,
                              }}
                            >
                              <span className="block text-[12.5px] font-600 leading-snug">{task.title}</span>
                              <span className="flex items-center justify-between gap-2 mt-1.5">
                                <span className="text-[11px] font-600 px-2 py-0.5" style={{ background: `${priorityLabel[task.priority].color}24`, color: PRIORITY_TEXT[task.priority], borderRadius: "20px" }}>
                                  {priorityLabel[task.priority].label}
                                </span>
                                <span
                                  className="text-[11px] font-600 px-2 py-0.5"
                                  style={{ background: urgent ? "rgba(201,98,91,0.14)" : "var(--muted)", color: urgent ? "#8f3a35" : "var(--muted-foreground)", borderRadius: "20px", fontFamily: "var(--font-jetbrains)" }}
                                >
                                  {task.due ? `~${shortDue(task.due)}` : "미정"}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                        {mine.length === 0 && index === 0 && (
                          <span className="text-xs py-1" style={{ color: "var(--muted-foreground)" }}>맡은 과제 없음</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
        <p className="px-4 py-2.5 text-[11px]" style={{ color: "var(--muted-foreground)", borderTop: "1px solid var(--border)" }}>
          담당자가 여러 명인 과제는 각 담당자 줄에 모두 보여요. 새 과제는 "보드" 보기에서 추가해요.
        </p>
      </WindowPanel>
      )}
      </div>
      )}

      {selectedTask && (
        <TaskDetailPanel
          task={selectedTask}
          members={team.members}
          columns={columns}
          priorityLabel={priorityLabel}
          currentMember={currentMember}
          isManager={isManager}
          isAssignee={!!currentMember && selectedTask.assigneeIds.includes(currentMember.id)}
          canChangeStatus={isManager || (!!currentMember && selectedTask.assigneeIds.includes(currentMember.id))}
          locked={locked}
          onClose={() => setSelectedTaskId(null)}
          onUpdateDetails={(patch) => run(() => updateTaskDetails(selectedTask.id, patch))}
          onChangeStatus={(s) => void run(() => moveTask(selectedTask.id, s), "과제 상태를 바꾸지 못했습니다.")}
          onDelete={() => setPendingDelete({ id: selectedTask.id, title: selectedTask.title })}
          onToggleChecklist={(itemId, done) => void run(() => toggleTaskChecklistItem(selectedTask.id, itemId, done))}
          onAddChecklistItem={(text, assigneeMemberId) => run(() => addTaskChecklistItem(selectedTask.id, text, assigneeMemberId), "세부 업무를 추가하지 못했습니다.")}
          onSetChecklistAssignee={(itemId, memberId) => void run(() => setTaskChecklistAssignee(selectedTask.id, itemId, memberId), "세부 업무 담당자를 바꾸지 못했습니다.")}
          onDeleteChecklistItem={(itemId) => void run(() => deleteTaskChecklistItem(selectedTask.id, itemId), "세부 업무를 지우지 못했습니다.")}
          onAddComment={(text) => run(() => addTaskComment(selectedTask.id, text), "댓글을 남기지 못했습니다.")}
          onReject={(reason) => run(() => rejectTaskReview(selectedTask.id, reason), "반려하지 못했습니다.")}
          onToggleCommentReaction={(commentId, emoji) => void run(() => toggleTaskCommentReaction(commentId, emoji))}
          onToggleTeamSchedule={(checked) => void run(() => toggleTaskTeamSchedule(selectedTask.id, checked))}
          onTogglePersonalSchedule={(checked) => void run(() => toggleTaskPersonalSchedule(selectedTask.id, checked))}
        />
      )}
      {actionError && (
        <div role="alert" className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[65] flex items-center gap-3 px-4 py-3 text-sm max-w-[92vw]" style={{ background: "#7f1d1d", color: "#fff", borderRadius: "12px", boxShadow: "0 12px 32px rgba(15,18,53,0.3)" }}>
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} aria-label="닫기" className="shrink-0 font-700 opacity-80 hover:opacity-100">✕</button>
        </div>
      )}
      {boardDragging && (
        <div
          className="fixed z-[95] pointer-events-none px-4 py-3 border flex items-center gap-2"
          style={{
            left: `${boardDragging.x + 14}px`,
            top: `${boardDragging.y + 14}px`,
            maxWidth: "260px",
            background: "var(--surface-opaque)",
            borderColor: "var(--primary)",
            borderWidth: "2px",
            borderRadius: "12px",
            boxShadow: "0 16px 36px rgba(15, 18, 53, 0.28)",
            transform: "scale(1.03) rotate(1deg)",
          }}
        >
          <span className="text-xs font-700 truncate">{boardDragging.title}</span>
          {boardHoverStatus && boardHoverStatus !== boardDragging.fromStatus && (
            <span
              className="text-[10px] font-800 px-2 py-0.5 rounded-full text-white shrink-0"
              style={{ background: "var(--primary)" }}
            >
              → {columns.find((c) => c.id === boardHoverStatus)?.label}
            </span>
          )}
        </div>
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="과제를 삭제할까요?"
          message={<><strong>{pendingDelete.title}</strong> 과제와 세부 업무·댓글이 함께 삭제됩니다. 이 작업은 되돌릴 수 없습니다.</>}
          onConfirm={async () => { await deleteTask(pendingDelete.id); setSelectedTaskId(null); }}
          onClose={() => setPendingDelete(null)}
        />
      )}
      {creating && <TaskCreateModal members={team.members} requiredMemberId={isManager ? null : currentMember?.id ?? null} onSubmit={createTask} onClose={() => setCreating(false)} />}
    </div>
  );
}
