import { useMemo, useState, type CSSProperties } from "react";
import type { Member, Task } from "../../api/types";
import WindowPanel from "../WindowPanel";
import WbsTimelineView from "./WbsTimelineView";
import WbsTreeView from "./WbsTreeView";
import { buildWbsGroups, type WbsGroupBy, type WbsViewMode } from "./wbsUtils";

export default function WbsSection({
  projectName,
  tasks,
  members,
  cardStyle,
  onSelectTask,
}: {
  projectName: string;
  tasks: Task[];
  members: Member[];
  cardStyle: CSSProperties;
  onSelectTask: (taskId: number) => void;
}) {
  const [mode, setMode] = useState<WbsViewMode>("tree");
  const hasAnyTag = useMemo(() => tasks.some((t) => t.tags.some((tag) => tag.trim().length > 0)), [tasks]);
  const [groupBy, setGroupBy] = useState<WbsGroupBy>(() => (hasAnyTag ? "tag" : "status"));

  const groups = useMemo(() => buildWbsGroups(tasks, members, groupBy), [tasks, members, groupBy]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done").length, [tasks]);

  return (
    <div className="mt-6">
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
          </div>
        }
      >
        {mode === "tree" ? (
          <WbsTreeView
            projectName={projectName}
            groups={groups}
            groupBy={groupBy}
            totalTasks={tasks.length}
            doneTasks={doneTasks}
            onSelectTask={onSelectTask}
          />
        ) : (
          <WbsTimelineView groups={groups} onSelectTask={onSelectTask} />
        )}
      </WindowPanel>
    </div>
  );
}
