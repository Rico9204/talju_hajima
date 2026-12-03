import { useMemo, useState, type CSSProperties } from "react";
import type { Member, NewTaskInput, Task, TaskStatus } from "../../api/types";
import WindowPanel from "../WindowPanel";
import WbsTimelineView from "./WbsTimelineView";
import WbsTreeView from "./WbsTreeView";
import { buildWbsGroups, type WbsGroupBy, type WbsViewMode } from "./wbsUtils";

export default function WbsSection({
  projectId,
  projectName,
  tasks,
  members,
  currentMemberId = null,
  cardStyle,
  onSelectTask,
  boardOpen = false,
  onToggleBoard,
  locked = false,
  canManage = false,
  onOpenAddTask,
  onAddTask,
  onMoveTask,
  onAddChecklistItem,
  onToggleChecklist,
}: {
  projectId: string;
  projectName: string;
  tasks: Task[];
  members: Member[];
  currentMemberId?: string | null;
  cardStyle: CSSProperties;
  onSelectTask: (taskId: number) => void;
  boardOpen?: boolean;
  onToggleBoard?: () => void;
  locked?: boolean;
  canManage?: boolean;
  onOpenAddTask?: () => void;
  onAddTask?: (input: NewTaskInput) => Promise<boolean>;
  onMoveTask?: (taskId: number, status: TaskStatus) => void;
  onAddChecklistItem?: (taskId: number, text: string) => Promise<boolean>;
  onToggleChecklist?: (taskId: number, itemId: number, done: boolean) => void;
}) {
  const [mode, setMode] = useState<WbsViewMode>("tree");
  const hasAnyTag = useMemo(() => tasks.some((t) => t.tags.some((tag) => tag.trim().length > 0)), [tasks]);
  const [groupBy, setGroupBy] = useState<WbsGroupBy>(() => (hasAnyTag ? "tag" : "status"));

  const groups = useMemo(() => buildWbsGroups(tasks, members, groupBy, projectId), [tasks, members, groupBy, projectId]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done").length, [tasks]);
  const existingTags = useMemo(
    () => Array.from(new Set(tasks.flatMap((t) => t.tags.map((tag) => tag.trim()).filter(Boolean)))),
    [tasks]
  );

  return (
    <div>
      <WindowPanel
        id="tasks-wbs"
        title={`WBS 맵 · ${mode === "tree" ? "Tree" : "Time Line"}`}
        collapsible={true}
        style={cardStyle}
        bodyClassName="p-4"
        headerRight={
          <div className="flex items-center gap-2 flex-wrap">
            {/* Group-by selector */}
            <div
              role="group"
              aria-label="WBS 분류 기준"
              className="inline-flex p-0.5"
              style={{ background: "var(--muted)", borderRadius: "16px" }}
            >
              {([
                ["tag", "태그별"],
                ["status", "상태별"],
                ["assignee", "담당자별"],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={groupBy === id}
                  onClick={() => setGroupBy(id)}
                  className="text-[11px] font-600 px-2.5 py-1 transition-all"
                  style={{
                    borderRadius: "12px",
                    background: groupBy === id ? "var(--surface-opaque)" : "transparent",
                    color: groupBy === id ? "var(--foreground)" : "var(--muted-foreground)",
                    boxShadow: groupBy === id ? "0 1px 2px rgba(34,42,58,0.1)" : "none",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* + 새 과제 button right next to the grouping selector */}
            {canManage && !locked && onOpenAddTask && (
              <button
                type="button"
                onClick={onOpenAddTask}
                className="text-[11px] font-700 px-2.5 py-1 border transition-all cursor-pointer hover:brightness-95"
                style={{
                  borderRadius: "14px",
                  background: "var(--surface-opaque)",
                  borderColor: "var(--border)",
                  color: "var(--primary-text)",
                }}
              >
                + 새 과제
              </button>
            )}

            {/* Tree / Time Line mode toggle */}
            <div
              role="group"
              aria-label="WBS 보기 형식"
              className="inline-flex p-0.5"
              style={{ background: "var(--muted)", borderRadius: "16px" }}
            >
              {([
                ["tree", "Tree"],
                ["timeline", "Time Line"],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={mode === id}
                  onClick={() => setMode(id)}
                  className="text-[11px] font-700 px-3 py-1 transition-all"
                  style={{
                    borderRadius: "12px",
                    background: mode === id ? "var(--primary)" : "transparent",
                    color: mode === id ? "#fff" : "var(--muted-foreground)",
                    boxShadow: mode === id ? "0 2px 6px var(--primary-glow)" : "none",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* + Button to open/close the Kanban Task Board */}
            {onToggleBoard && (
              <button
                type="button"
                onClick={onToggleBoard}
                aria-expanded={boardOpen}
                aria-label={boardOpen ? "과제 보드 닫기" : "과제 보드 열기"}
                title={boardOpen ? "과제 보드 닫기" : "과제 보드 열기"}
                className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-800 transition-all cursor-pointer border"
                style={{
                  background: boardOpen ? "var(--primary)" : "var(--surface-opaque)",
                  color: boardOpen ? "#fff" : "var(--foreground)",
                  borderColor: boardOpen ? "var(--primary)" : "var(--border)",
                  boxShadow: boardOpen ? "0 2px 8px var(--primary-glow)" : "0 1px 3px rgba(34,42,58,0.08)",
                }}
              >
                {boardOpen ? "−" : "+"}
              </button>
            )}
          </div>
        }
      >
        {mode === "tree" ? (
          <WbsTreeView
            projectName={projectName}
            groups={groups}
            groupBy={groupBy}
            members={members}
            currentMemberId={currentMemberId}
            existingTags={existingTags}
            locked={locked}
            totalTasks={tasks.length}
            doneTasks={doneTasks}
            canMoveStatus={canManage && !locked}
            onAddTask={canManage && !locked ? onAddTask : undefined}
            onMoveTask={onMoveTask}
            onAddChecklistItem={!locked ? onAddChecklistItem : undefined}
            onToggleChecklist={!locked ? onToggleChecklist : undefined}
            onSelectTask={onSelectTask}
          />
        ) : (
          <WbsTimelineView groups={groups} onSelectTask={onSelectTask} />
        )}
      </WindowPanel>
    </div>
  );
}
