import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatDDay,
  formatShortDate,
  getMonthDays,
  type CalendarDayCell,
  type WbsGroup,
  type WbsTaskItem,
} from "./wbsUtils";

const DAY_COL_WIDTH = 40;
const ROW_HEIGHT = 36;

interface TimelineBarMetrics {
  leftPx: number;
  widthPx: number;
  clippedLeft: boolean;
  clippedRight: boolean;
}

function computeBarMetrics(
  startDate: string | null,
  dueDate: string | null,
  days: CalendarDayCell[]
): TimelineBarMetrics | null {
  if (!startDate || !dueDate || days.length === 0) return null;
  const monthStart = days[0].ymd;
  const monthEnd = days[days.length - 1].ymd;

  if (dueDate < monthStart || startDate > monthEnd) return null;

  const clippedLeft = startDate < monthStart;
  const clippedRight = dueDate > monthEnd;

  const visibleStart = clippedLeft ? monthStart : startDate;
  const visibleEnd = clippedRight ? monthEnd : dueDate;

  const startIdx = days.findIndex((d) => d.ymd === visibleStart);
  const endIdx = days.findIndex((d) => d.ymd === visibleEnd);
  if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) return null;

  return {
    leftPx: startIdx * DAY_COL_WIDTH + 3,
    widthPx: (endIdx - startIdx + 1) * DAY_COL_WIDTH - 6,
    clippedLeft,
    clippedRight,
  };
}

export default function WbsTimelineView({
  groups,
  onSelectTask,
}: {
  groups: WbsGroup[];
  onSelectTask: (taskId: number) => void;
}) {
  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedSubTasks, setExpandedSubTasks] = useState<Record<string, boolean>>({});
  const calendarScrollRef = useRef<HTMLDivElement | null>(null);

  const days = useMemo(() => getMonthDays(viewYear, viewMonth), [viewYear, viewMonth]);
  const calendarWidth = days.length * DAY_COL_WIDTH;

  // Scroll to today's column when viewing the current month
  useEffect(() => {
    const scroller = calendarScrollRef.current;
    if (!scroller) return;
    const todayIdx = days.findIndex((d) => d.isToday);
    if (todayIdx >= 0) {
      const targetLeft = Math.max(0, todayIdx * DAY_COL_WIDTH - scroller.clientWidth / 3);
      scroller.scrollTo({ left: targetLeft, behavior: "smooth" });
    } else {
      scroller.scrollTo({ left: 0, behavior: "smooth" });
    }
  }, [viewYear, viewMonth, days]);

  function goPrevMonth() {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  }

  function goNextMonth() {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  }

  function goToday() {
    const today = new Date();
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
  }

  function toggleGroup(groupId: string) {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  }

  function toggleSubItems(groupId: string, taskId: number) {
    const key = `${groupId}:${taskId}`;
    setExpandedSubTasks((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  type FlatRow =
    | { kind: "group"; group: WbsGroup }
    | { kind: "task"; group: WbsGroup; item: WbsTaskItem }
    | { kind: "sub"; group: WbsGroup; item: WbsTaskItem; sub: WbsTaskItem["subItems"][number] };

  const rows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    for (const group of groups) {
      out.push({ kind: "group", group });
      if (!collapsedGroups[group.id]) {
        for (const item of group.items) {
          out.push({ kind: "task", group, item });
          if (expandedSubTasks[`${group.id}:${item.task.id}`] && item.subItems.length > 0) {
            for (const sub of item.subItems) {
              out.push({ kind: "sub", group, item, sub });
            }
          }
        }
      }
    }
    return out;
  }, [groups, collapsedGroups, expandedSubTasks]);

  if (groups.length === 0) {
    return (
      <div className="py-12 text-center text-sm" style={{ color: "var(--muted-foreground)" }}>
        표시할 과제가 없습니다. 위 과제 보드에서 새 과제를 추가해 보세요.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Calendar Month Navigation (WBS Time Line cl style) */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={goToday}
            className="text-xs font-600 px-3 py-1.5 border transition-colors hover:bg-[var(--muted)]"
            style={{
              borderColor: "var(--border)",
              borderRadius: "8px",
              background: "var(--surface-opaque)",
              color: "var(--foreground)",
            }}
          >
            오늘
          </button>
          <div
            className="inline-flex items-center border overflow-hidden"
            style={{ borderColor: "var(--border)", borderRadius: "8px", background: "var(--surface-opaque)" }}
          >
            <button
              type="button"
              onClick={goPrevMonth}
              aria-label="이전 달"
              className="px-2.5 py-1.5 text-xs font-700 transition-colors hover:bg-[var(--muted)]"
              style={{ color: "var(--foreground)" }}
            >
              ‹
            </button>
            <button
              type="button"
              onClick={goNextMonth}
              aria-label="다음 달"
              className="px-2.5 py-1.5 text-xs font-700 border-l transition-colors hover:bg-[var(--muted)]"
              style={{ borderColor: "var(--border)", color: "var(--foreground)" }}
            >
              ›
            </button>
          </div>
          <span
            className="text-sm font-700 ml-2"
            style={{ color: "var(--foreground)", fontFamily: "var(--font-jetbrains)" }}
          >
            {viewYear}년 {viewMonth + 1}월
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px]" style={{ color: "var(--muted-foreground)" }}>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm inline-block" style={{ background: "rgba(254, 240, 138, 0.7)", border: "1px solid rgba(202, 138, 4, 0.35)" }} />
            오늘
          </span>
          <span>과제를 클릭하면 상세 패널이 열립니다</span>
        </div>
      </div>

      {/* Split Layout: Left WBS Table (WBS Time Line) + Right Day Calendar (WBS Time Line cl) */}
      <div
        className="flex border overflow-hidden"
        style={{ borderColor: "var(--border)", borderRadius: "var(--radius-sm)", background: "var(--surface-opaque)" }}
      >
        {/* Left Fixed Table */}
        <div className="shrink-0 overflow-x-auto border-r" style={{ borderColor: "var(--border)", maxWidth: "56%" }}>
          <div style={{ minWidth: "520px" }}>
            {/* Left Header */}
            <div
              className="grid items-center text-[11px] font-700 select-none"
              style={{
                gridTemplateColumns: "56px minmax(150px, 1fr) 76px 56px 56px 46px 80px",
                height: `${ROW_HEIGHT}px`,
                background: "rgba(74, 116, 181, 0.14)",
                color: "var(--foreground)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <div className="px-2 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>WBS</div>
              <div className="px-2.5 border-r h-full flex items-center" style={{ borderColor: "var(--border)" }}>과제명</div>
              <div className="px-2 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>담당자</div>
              <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>시작일</div>
              <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>마감일</div>
              <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>기간</div>
              <div className="px-2 text-center h-full flex items-center justify-center">남은 기간</div>
            </div>

            {/* Left Body Rows */}
            {rows.map((row) => {
              if (row.kind === "group") {
                const isCollapsed = !!collapsedGroups[row.group.id];
                return (
                  <div
                    key={`l-group-${row.group.id}`}
                    onClick={() => toggleGroup(row.group.id)}
                    className="grid items-center text-xs cursor-pointer transition-colors hover:brightness-95"
                    style={{
                      gridTemplateColumns: "56px minmax(150px, 1fr) 76px 56px 56px 46px 80px",
                      height: `${ROW_HEIGHT}px`,
                      background: "var(--muted)",
                      borderBottom: "1px solid var(--border)",
                      fontWeight: 700,
                    }}
                  >
                    <div
                      className="px-2 text-center border-r h-full flex items-center justify-center gap-1"
                      style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: row.group.color }}
                    >
                      <span className="text-[10px]">{isCollapsed ? "▸" : "▾"}</span>
                      <span>{row.group.wbsNumber}</span>
                    </div>
                    <div className="px-2.5 border-r h-full flex items-center gap-1.5 min-w-0" style={{ borderColor: "var(--border)" }}>
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: row.group.color }} />
                      <span className="truncate">{row.group.title}</span>
                      <span className="text-[10px] font-600 shrink-0" style={{ color: "var(--muted-foreground)" }}>({row.group.items.length})</span>
                    </div>
                    <div className="px-2 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", color: "var(--muted-foreground)" }}>
                      -
                    </div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                      {formatShortDate(row.group.startDate)}
                    </div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                      {formatShortDate(row.group.dueDate)}
                    </div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                      {row.group.durationDays ? `${row.group.durationDays}일` : "-"}
                    </div>
                    <div className="px-2 h-full flex items-center justify-center">
                      {row.group.nearestDeadline ? (
                        <span
                          className="text-[10px] font-700 px-1.5 py-0.5 rounded truncate"
                          title={`가장 임박: ${row.group.nearestDeadline.title} (~${formatShortDate(row.group.nearestDeadline.dueDate)})`}
                          style={{
                            background:
                              row.group.nearestDeadline.daysRemaining <= 3
                                ? "rgba(201, 98, 91, 0.16)"
                                : "rgba(15,18,53,0.06)",
                            color:
                              row.group.nearestDeadline.daysRemaining <= 3
                                ? "#8f3a35"
                                : "var(--foreground)",
                            fontFamily: "var(--font-jetbrains)",
                          }}
                        >
                          {formatDDay(row.group.nearestDeadline.daysRemaining)}
                        </span>
                      ) : (
                        <span className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>-</span>
                      )}
                    </div>
                  </div>
                );
              }

              if (row.kind === "sub") {
                return (
                  <div
                    key={`l-sub-${row.group.id}-${row.item.task.id}-${row.sub.id}`}
                    onClick={() => onSelectTask(row.item.task.id)}
                    className="grid items-center text-[11px] cursor-pointer transition-colors hover:bg-[var(--muted)]"
                    style={{
                      gridTemplateColumns: "56px minmax(150px, 1fr) 76px 56px 56px 46px 80px",
                      height: `${ROW_HEIGHT}px`,
                      borderBottom: "1px solid var(--border)",
                      color: "var(--muted-foreground)",
                    }}
                  >
                    <div className="px-2 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)" }}>
                      {row.sub.wbsNumber}
                    </div>
                    <div className="pl-6 pr-2 border-r h-full flex items-center gap-1.5 min-w-0" style={{ borderColor: "var(--border)" }}>
                      <span>{row.sub.done ? "☑" : "☐"}</span>
                      <span className={`truncate ${row.sub.done ? "line-through opacity-70" : ""}`}>{row.sub.text}</span>
                    </div>
                    <div className="px-2 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>-</div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>-</div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>-</div>
                    <div className="px-1.5 text-center border-r h-full flex items-center justify-center" style={{ borderColor: "var(--border)" }}>-</div>
                    <div className="px-2 text-center h-full flex items-center justify-center" style={{ fontFamily: "var(--font-jetbrains)" }}>
                      {row.sub.done ? "완료" : "-"}
                    </div>
                  </div>
                );
              }

              const { item } = row;
              const hasSub = item.subItems.length > 0;
              const subOpen = !!expandedSubTasks[`${row.group.id}:${item.task.id}`];
              const isOverdue = item.task.status !== "done" && item.daysRemaining !== null && item.daysRemaining < 0;
              return (
                <div
                  key={`l-task-${row.group.id}-${item.task.id}`}
                  onClick={() => onSelectTask(item.task.id)}
                  className="grid items-center text-xs cursor-pointer transition-colors hover:brightness-97"
                  style={{
                    gridTemplateColumns: "56px minmax(150px, 1fr) 76px 56px 56px 46px 80px",
                    height: `${ROW_HEIGHT}px`,
                    borderBottom: "1px solid var(--border)",
                    background: isOverdue ? "rgba(239, 68, 68, 0.1)" : undefined,
                    boxShadow: isOverdue ? "inset 3px 0 0 #dc2626" : undefined,
                  }}
                >
                  <div
                    className="px-2 text-center border-r h-full flex items-center justify-center text-[11px]"
                    style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}
                  >
                    {item.wbsNumber}
                  </div>
                  <div className="px-2.5 border-r h-full flex items-center gap-1.5 min-w-0" style={{ borderColor: "var(--border)" }}>
                    {hasSub && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSubItems(row.group.id, item.task.id);
                        }}
                        title="하위 체크리스트 펼치기/접기"
                        className="text-[10px] w-4 h-4 rounded flex items-center justify-center shrink-0 hover:bg-[var(--border)]"
                        style={{ color: "var(--muted-foreground)" }}
                      >
                        {subOpen ? "▾" : "▸"}
                      </button>
                    )}
                    <span className={`truncate font-500 ${item.task.status === "done" ? "line-through opacity-70" : ""}`}>
                      {item.task.title}
                    </span>
                  </div>
                  <div className="px-2 text-center border-r h-full flex items-center justify-center text-[11px] truncate" style={{ borderColor: "var(--border)", color: "var(--muted-foreground)" }} title={item.ownerName}>
                    <span className="truncate">{item.ownerName}</span>
                  </div>
                  <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                    {formatShortDate(item.startDate)}
                  </div>
                  <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                    {formatShortDate(item.dueDate)}
                  </div>
                  <div className="px-1.5 text-center border-r h-full flex items-center justify-center text-[11px]" style={{ borderColor: "var(--border)", fontFamily: "var(--font-jetbrains)", color: "var(--muted-foreground)" }}>
                    {item.durationDays ? `${item.durationDays}일` : "-"}
                  </div>
                  <div className="px-2 h-full flex items-center justify-center">
                    {item.task.status === "done" ? (
                      <span
                        className="text-[10px] font-700 px-1.5 py-0.5 rounded"
                        style={{ background: "rgba(91, 154, 116, 0.2)", color: "#2f6b4a" }}
                      >
                        완료
                      </span>
                    ) : (
                      <span
                        className="text-[10px] font-700 px-1.5 py-0.5 rounded"
                        style={{
                          background:
                            item.daysRemaining !== null && item.daysRemaining <= 3
                              ? "rgba(201, 98, 91, 0.16)"
                              : "var(--muted)",
                          color:
                            item.daysRemaining !== null && item.daysRemaining <= 3
                              ? "#8f3a35"
                              : "var(--foreground)",
                          fontFamily: "var(--font-jetbrains)",
                        }}
                      >
                        {formatDDay(item.daysRemaining)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Scrollable Day Calendar (WBS Time Line cl) */}
        <div ref={calendarScrollRef} className="flex-1 overflow-x-auto scrollbar-dark">
          <div style={{ width: `${calendarWidth}px` }}>
            {/* Calendar Day Header */}
            <div
              className="flex items-center text-[11px] font-700 select-none"
              style={{
                height: `${ROW_HEIGHT}px`,
                borderBottom: "1px solid var(--border)",
                background: "var(--surface-opaque)",
              }}
            >
              {days.map((d) => (
                <div
                  key={d.ymd}
                  className="shrink-0 h-full flex items-center justify-center border-r"
                  style={{
                    width: `${DAY_COL_WIDTH}px`,
                    borderColor: "var(--border)",
                    background: d.isToday
                      ? "rgba(254, 240, 138, 0.55)"
                      : d.isWeekend
                        ? "rgba(15, 18, 53, 0.03)"
                        : "transparent",
                    color: d.isToday ? "#1d4ed8" : d.isWeekend ? "#9ca3af" : "#2563eb",
                    fontFamily: "var(--font-jetbrains)",
                  }}
                >
                  {d.day}일
                </div>
              ))}
            </div>

            {/* Calendar Body Rows */}
            {rows.map((row) => {
              const rowKey =
                row.kind === "group"
                  ? `r-group-${row.group.id}`
                  : row.kind === "task"
                    ? `r-task-${row.group.id}-${row.item.task.id}`
                    : `r-sub-${row.group.id}-${row.item.task.id}-${row.sub.id}`;

              const bar =
                row.kind === "group"
                  ? computeBarMetrics(row.group.startDate, row.group.dueDate, days)
                  : row.kind === "task"
                    ? computeBarMetrics(row.item.startDate, row.item.dueDate, days)
                    : null;

              const isTaskOverdue =
                row.kind === "task" &&
                row.item.task.status !== "done" &&
                row.item.daysRemaining !== null &&
                row.item.daysRemaining < 0;

              const barColor =
                row.kind === "group"
                  ? `${row.group.color}55`
                  : row.kind === "task"
                    ? row.item.task.status === "done"
                      ? "#9aaab8"
                      : isTaskOverdue
                        ? "#dc2626"
                        : row.group.color
                    : "transparent";

              return (
                <div
                  key={rowKey}
                  className="relative flex"
                  style={{
                    height: `${ROW_HEIGHT}px`,
                    borderBottom: "1px solid var(--border)",
                    background:
                      row.kind === "group"
                        ? "rgba(15, 18, 53, 0.025)"
                        : isTaskOverdue
                          ? "rgba(239, 68, 68, 0.09)"
                          : "transparent",
                  }}
                >
                  {/* Background Day Cells */}
                  {days.map((d) => (
                    <div
                      key={d.ymd}
                      className="shrink-0 h-full border-r"
                      style={{
                        width: `${DAY_COL_WIDTH}px`,
                        borderColor: "var(--border)",
                        background: d.isToday
                          ? "rgba(254, 240, 138, 0.42)"
                          : d.isWeekend
                            ? "rgba(15, 18, 53, 0.02)"
                            : "transparent",
                      }}
                    />
                  ))}

                  {/* Timeline Bar */}
                  {bar && row.kind === "group" && (
                    <div
                      title={`${row.group.wbsNumber}. ${row.group.title} (${formatShortDate(row.group.startDate)} ~ ${formatShortDate(row.group.dueDate)})`}
                      className="absolute top-1/2 -translate-y-1/2 h-3 rounded-full pointer-events-none"
                      style={{
                        left: `${bar.leftPx}px`,
                        width: `${Math.max(12, bar.widthPx)}px`,
                        background: barColor,
                        border: `1px solid ${row.group.color}`,
                      }}
                    />
                  )}

                  {bar && row.kind === "task" && (
                    <button
                      type="button"
                      onClick={() => onSelectTask(row.item.task.id)}
                      title={`${row.item.wbsNumber} ${row.item.task.title} · ${row.item.ownerName} (${formatShortDate(row.item.startDate)} ~ ${formatShortDate(row.item.dueDate)}, ${formatDDay(row.item.daysRemaining)})`}
                      className="absolute top-1.5 bottom-1.5 px-2 flex items-center gap-1 text-[11px] font-700 text-white truncate transition-all hover:brightness-110 cursor-pointer"
                      style={{
                        left: `${bar.leftPx}px`,
                        width: `${Math.max(24, bar.widthPx)}px`,
                        background: barColor,
                        borderRadius: bar.clippedLeft && bar.clippedRight
                          ? "2px"
                          : bar.clippedLeft
                            ? "2px 6px 6px 2px"
                            : bar.clippedRight
                              ? "6px 2px 2px 6px"
                              : "6px",
                        boxShadow: "0 1px 3px rgba(15,18,53,0.16)",
                      }}
                    >
                      {bar.clippedLeft && <span className="text-[9px] opacity-90 shrink-0">◀</span>}
                      <span className="truncate">{row.item.task.title}</span>
                      {bar.clippedRight && <span className="text-[9px] opacity-90 shrink-0 ml-auto">▶</span>}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
