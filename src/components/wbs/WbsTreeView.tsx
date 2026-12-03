import { useEffect, useMemo, useRef, useState } from "react";
import type { TaskPriority, TaskStatus } from "../../api/types";
import { findNearestDeadline, formatDDay, formatShortDate, type WbsGroup, type WbsGroupBy, type WbsTaskItem } from "./wbsUtils";

const STATUS_ORDER: TaskStatus[] = ["todo", "inprogress", "review", "done"];

const STATUS_META: Record<TaskStatus, { label: string; color: string; bg: string; text: string }> = {
  todo: { label: "예정", color: "#454b6e", bg: "rgba(69, 75, 110, 0.14)", text: "#454b6e" },
  inprogress: { label: "진행 중", color: "#3b69b8", bg: "rgba(59, 105, 184, 0.16)", text: "#2c5499" },
  review: { label: "검토 중", color: "#d69a4e", bg: "rgba(214, 154, 78, 0.2)", text: "#8a5a19" },
  done: { label: "완료", color: "#5b9a74", bg: "rgba(91, 154, 116, 0.2)", text: "#2f6b4a" },
};

const PRIORITY_BADGE: Record<TaskPriority, { label: string; bg: string; text: string }> = {
  high: { label: "긴급", bg: "rgba(201, 98, 91, 0.16)", text: "#8f3a35" },
  mid: { label: "보통", bg: "rgba(214, 154, 78, 0.18)", text: "#7a4f12" },
  low: { label: "낮음", bg: "rgba(91, 154, 116, 0.18)", text: "#2f6b4a" },
};

const TAG_PALETTE = [
  "#3b69b8",
  "#26b39d",
  "#d97736",
  "#7b61b8",
  "#5b9a74",
  "#c9625b",
  "#454b6e",
];

const UNTAGGED_KEY = "__untagged__";

const GROUP_SELECTOR_META: Record<WbsGroupBy, { title: string; emptyText: string; badgePrefix: string }> = {
  tag: { title: "태그 선택", emptyText: "등록된 태그가 없습니다.", badgePrefix: "#" },
  status: { title: "상태 선택", emptyText: "표시할 상태가 없습니다.", badgePrefix: "" },
  assignee: { title: "담당자 선택", emptyText: "배정된 담당자가 없습니다.", badgePrefix: "" },
};
const COMPACT_CARD_WIDTH = 216;
const EXPANDED_CARD_WIDTH = 276;
const STATUS_COL_STEP = 240; // Horizontal offset per active status stage (예정 -> 진행 중 -> 검토 중 -> 완료)
const FIRST_LANE_LINE_W = 32;

interface StatusLane {
  status: TaskStatus;
  label: string;
  color: string;
  items: WbsTaskItem[];
}

function sortByDueDateAsc(items: WbsTaskItem[]): WbsTaskItem[] {
  return [...items].sort((a, b) => {
    if (a.dueDate && b.dueDate) {
      const cmp = a.dueDate.localeCompare(b.dueDate);
      if (cmp !== 0) return cmp;
    } else if (a.dueDate) {
      return -1;
    } else if (b.dueDate) {
      return 1;
    }
    return a.task.id - b.task.id;
  });
}

function buildStatusLanes(items: WbsTaskItem[]): StatusLane[] {
  return STATUS_ORDER.map((status) => ({
    status,
    label: STATUS_META[status].label,
    color: STATUS_META[status].color,
    items: sortByDueDateAsc(items.filter((item) => item.task.status === status)),
  })).filter((lane) => lane.items.length > 0);
}

export default function WbsTreeView({
  projectName,
  groups,
  groupBy,
  onSelectTask,
}: {
  projectName: string;
  groups: WbsGroup[];
  groupBy: WbsGroupBy;
  totalTasks?: number;
  doneTasks?: number;
  onSelectTask: (taskId: number) => void;
}) {
  const [rootListOpen, setRootListOpen] = useState(false);
  const [selectedFilterKey, setSelectedFilterKey] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<number | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const branchRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const detailCardRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // Reset root filter & open states when switching groupBy (태그별 / 상태별 / 담당자별)
  useEffect(() => {
    setSelectedFilterKey(null);
    setSelectedGroupId(null);
    setExpandedTaskId(null);
    setRootListOpen(false);
  }, [groupBy]);

  // Deduplicated list of all WbsTaskItems across groups
  const allUniqueItems = useMemo(() => {
    const seen = new Set<number>();
    const list: WbsTaskItem[] = [];
    for (const g of groups) {
      for (const item of g.items) {
        if (!seen.has(item.task.id)) {
          seen.add(item.task.id);
          list.push(item);
        }
      }
    }
    return list;
  }, [groups]);

  // Root dropdown options depend on the active groupBy mode (태그 선택 / 상태 선택 / 담당자 선택)
  const filterOptions = useMemo(() => {
    if (groupBy === "tag") {
      const counts = new Map<string, number>();
      let untaggedCount = 0;
      for (const item of allUniqueItems) {
        const cleaned = item.task.tags.map((t) => t.trim()).filter(Boolean);
        if (cleaned.length === 0) {
          untaggedCount += 1;
        } else {
          for (const tag of new Set(cleaned)) {
            counts.set(tag, (counts.get(tag) ?? 0) + 1);
          }
        }
      }
      const opts: { key: string; label: string; count: number; color: string }[] = [];
      let idx = 0;
      for (const [tag, count] of counts.entries()) {
        opts.push({ key: tag, label: tag, count, color: TAG_PALETTE[idx % TAG_PALETTE.length] });
        idx += 1;
      }
      if (untaggedCount > 0 && opts.length > 0) {
        opts.push({ key: UNTAGGED_KEY, label: "태그 없음", count: untaggedCount, color: "#64748b" });
      }
      return opts;
    }

    if (groupBy === "status") {
      return STATUS_ORDER.map((status) => ({
        key: status,
        label: STATUS_META[status].label,
        count: allUniqueItems.filter((item) => item.task.status === status).length,
        color: STATUS_META[status].color,
      })).filter((opt) => opt.count > 0);
    }

    // groupBy === "assignee"
    return groups.map((g) => ({
      key: g.id,
      label: g.title,
      count: g.items.length,
      color: g.color,
    }));
  }, [groupBy, allUniqueItems, groups]);

  // Reset selectedFilterKey if it no longer exists
  useEffect(() => {
    if (selectedFilterKey && !filterOptions.some((o) => o.key === selectedFilterKey)) {
      setSelectedFilterKey(null);
    }
  }, [filterOptions, selectedFilterKey]);

  const selectedFilterMeta = useMemo(
    () => (selectedFilterKey ? filterOptions.find((o) => o.key === selectedFilterKey) ?? null : null),
    [filterOptions, selectedFilterKey]
  );

  // Filter items matching the currently selected Root dropdown option
  const filteredDirectItems = useMemo(() => {
    if (selectedFilterKey === null) return allUniqueItems;
    if (groupBy === "tag") {
      return allUniqueItems.filter((item) => {
        const cleaned = item.task.tags.map((t) => t.trim()).filter(Boolean);
        return selectedFilterKey === UNTAGGED_KEY ? cleaned.length === 0 : cleaned.includes(selectedFilterKey);
      });
    }
    if (groupBy === "status") {
      return allUniqueItems.filter((item) => item.task.status === selectedFilterKey);
    }
    // groupBy === "assignee"
    return groups.find((g) => g.id === selectedFilterKey)?.items ?? [];
  }, [selectedFilterKey, groupBy, allUniqueItems, groups]);

  // When a specific filter is chosen from Root's dropdown, OR when there is only the synthetic "전체 과제" group,
  // connect Root directly to the staggered status tree branches.
  const isDirectFromRoot = selectedFilterKey !== null || (groups.length === 1 && groups[0].id === "tag-misc");

  useEffect(() => {
    if (selectedGroupId && !groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(null);
      setExpandedTaskId(null);
    }
  }, [groups, selectedGroupId]);

  const directLanes = useMemo(() => {
    if (!isDirectFromRoot) return [];
    if (selectedFilterKey !== null) {
      return buildStatusLanes(filteredDirectItems);
    }
    return buildStatusLanes(groups[0]?.items ?? []);
  }, [isDirectFromRoot, selectedFilterKey, filteredDirectItems, groups]);

  const selectedGroup = useMemo(
    () => (isDirectFromRoot ? null : groups.find((g) => g.id === selectedGroupId) ?? null),
    [isDirectFromRoot, groups, selectedGroupId]
  );

  const selectedLanes = useMemo(
    () => (selectedGroup ? buildStatusLanes(selectedGroup.items) : []),
    [selectedGroup]
  );

  // Fit canvas tightly to the tree size; only add extra room for absolute overlays when open
  const rootDropdownNeed = rootListOpen ? Math.min(300, (filterOptions.length + 1) * 38 + 64) : 0;
  const hasAbsoluteRightTree = !isDirectFromRoot && selectedGroup !== null && selectedLanes.length > 0;
  const totalSelectedCards = selectedLanes.reduce((sum, lane) => sum + lane.items.length, 0);
  const selectedHalfHeight = totalSelectedCards * 26 + (expandedTaskId !== null ? 130 : 24);
  const branchOverlayNeed = !isDirectFromRoot && selectedGroup ? Math.min(300, selectedGroup.items.length * 40 + 56) : 0;

  const canvasPaddingTop = hasAbsoluteRightTree ? Math.max(40, selectedHalfHeight) : 28;
  const canvasPaddingRight = hasAbsoluteRightTree
    ? 124 + FIRST_LANE_LINE_W + (selectedLanes.length - 1) * STATUS_COL_STEP + (expandedTaskId !== null ? EXPANDED_CARD_WIDTH : COMPACT_CARD_WIDTH) + 64
    : 40;
  const canvasPaddingBottom = Math.max(
    28,
    rootDropdownNeed,
    branchOverlayNeed,
    hasAbsoluteRightTree ? selectedHalfHeight + 36 : 0
  );

  function centerElement(el: HTMLElement | null) {
    const vp = viewportRef.current;
    if (!vp || !el) return;
    const vpRect = vp.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetLeft = vp.scrollLeft + (elRect.left - vpRect.left) - (vpRect.width - elRect.width) / 2;
    const targetTop = vp.scrollTop + (elRect.top - vpRect.top) - (vpRect.height - elRect.height) / 2;
    vp.scrollTo({
      left: Math.max(0, targetLeft),
      top: Math.max(0, targetTop),
      behavior: "smooth",
    });
  }

  useEffect(() => {
    if (isDirectFromRoot || !selectedGroupId || expandedTaskId !== null) return;
    const raf = requestAnimationFrame(() => {
      centerElement(branchRefs.current[selectedGroupId] ?? null);
    });
    return () => cancelAnimationFrame(raf);
  }, [isDirectFromRoot, selectedGroupId, expandedTaskId]);

  useEffect(() => {
    if (expandedTaskId === null) return;
    const raf = requestAnimationFrame(() => {
      centerElement(detailCardRefs.current[expandedTaskId] ?? null);
    });
    return () => cancelAnimationFrame(raf);
  }, [expandedTaskId, selectedGroupId]);

  function handleBranchClick(groupId: string) {
    setSelectedGroupId((prev) => {
      const next = prev === groupId ? null : groupId;
      setExpandedTaskId(null);
      return next;
    });
  }

  function handleJumpToDetail(groupId: string, taskId: number) {
    if (!isDirectFromRoot) {
      setSelectedGroupId(groupId);
    }
    setExpandedTaskId(taskId);
  }

  function handleToggleTaskDetail(taskId: number) {
    setExpandedTaskId((prev) => (prev === taskId ? null : taskId));
  }

  function renderStaggeredLanes(lanes: StatusLane[], spineColor: string) {
    return (
      <div className="flex flex-col shrink-0">
        {lanes.map((lane, laneIdx) => {
          const isFirstLane = laneIdx === 0;
          const isLastLane = laneIdx === lanes.length - 1;
          const isOnlyLane = lanes.length === 1;
          const horizontalReach = FIRST_LANE_LINE_W + laneIdx * STATUS_COL_STEP;

          return (
            <div key={lane.status} className="relative flex items-center py-2.5">
              {/* Main Vertical Spine Connecting Status Branches */}
              {!isOnlyLane && !isFirstLane && (
                <div
                  aria-hidden="true"
                  className="absolute left-0 top-0 h-1/2 w-[2px]"
                  style={{ background: spineColor }}
                />
              )}
              {!isOnlyLane && !isLastLane && (
                <div
                  aria-hidden="true"
                  className="absolute left-0 top-1/2 bottom-0 w-[2px]"
                  style={{ background: spineColor }}
                />
              )}

              {/* Horizontal Branch Reaching Across to This Status's Column Offset (WBS2) */}
              <div
                className="relative shrink-0 flex items-center"
                style={{ width: `${horizontalReach}px` }}
              >
                <div
                  aria-hidden="true"
                  className="w-full h-[2px]"
                  style={{ background: lane.color }}
                />
                <span
                  className="absolute right-2 -top-5 text-[10.5px] font-800 px-2 py-0.5 rounded-full whitespace-nowrap select-none"
                  style={{
                    background: STATUS_META[lane.status].bg,
                    color: STATUS_META[lane.status].text,
                  }}
                >
                  {lane.label} ({lane.items.length})
                </span>
              </div>

              {/* Sub-Tree Fork into This Status's Task Nodes (Compact by default, Click to Expand) */}
              <div className="flex flex-col shrink-0">
                {lane.items.map((item, itemIdx) => {
                  const isFirstDetail = itemIdx === 0;
                  const isLastDetail = itemIdx === lane.items.length - 1;
                  const isSingleDetail = lane.items.length === 1;
                  const isExpanded = expandedTaskId === item.task.id;

                  return (
                    <div
                      key={item.task.id}
                      ref={(el) => {
                        detailCardRefs.current[item.task.id] = el;
                      }}
                      className="relative pl-6 py-1.5"
                    >
                      {/* Sub-Fork Vertical Spine (exact 50% center) */}
                      {!isSingleDetail && !isFirstDetail && (
                        <div
                          aria-hidden="true"
                          className="absolute left-0 top-0 h-1/2 w-[2px]"
                          style={{ background: lane.color }}
                        />
                      )}
                      {!isSingleDetail && !isLastDetail && (
                        <div
                          aria-hidden="true"
                          className="absolute left-0 top-1/2 bottom-0 w-[2px]"
                          style={{ background: lane.color }}
                        />
                      )}

                      {/* Sub-Fork Horizontal Stub (exact 50% center) */}
                      <div
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 -translate-y-1/2 w-6 h-[2px]"
                        style={{ background: lane.color }}
                      />

                      {/* Compact by Default -> Expands to Full Detail on Click */}
                      {!isExpanded ? (
                        <button
                          type="button"
                          onClick={() => handleToggleTaskDetail(item.task.id)}
                          aria-expanded={false}
                          className="text-left px-3 py-2 border transition-all cursor-pointer flex items-center justify-between gap-2 hover:brightness-98"
                          style={{
                            width: `${COMPACT_CARD_WIDTH}px`,
                            background: "var(--surface-opaque)",
                            borderColor: "var(--border)",
                            borderLeft: `3.5px solid ${lane.color}`,
                            borderRadius: "9px",
                            boxShadow: "0 2px 6px rgba(15, 18, 53, 0.07)",
                          }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="text-[10.5px] font-700 shrink-0"
                              style={{ color: lane.color, fontFamily: "var(--font-jetbrains)" }}
                            >
                              {item.wbsNumber}
                            </span>
                            <span
                              className={`text-xs font-600 truncate ${item.task.status === "done" ? "line-through opacity-65" : ""}`}
                            >
                              {item.task.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className="text-[10px] font-600 px-1.5 py-0.5 rounded"
                              style={{
                                background: "var(--muted)",
                                color: "var(--muted-foreground)",
                                fontFamily: "var(--font-jetbrains)",
                              }}
                            >
                              {item.dueDate ? `~${formatShortDate(item.dueDate)}` : "미정"}
                            </span>
                            <span className="text-[11px] font-800" style={{ color: "var(--muted-foreground)" }}>
                              +
                            </span>
                          </div>
                        </button>
                      ) : (
                        <div
                          className="p-3 border transition-all flex flex-col gap-2"
                          style={{
                            width: `${EXPANDED_CARD_WIDTH}px`,
                            background: "var(--surface-opaque)",
                            borderColor: lane.color,
                            borderWidth: "2px",
                            borderLeft: `4px solid ${lane.color}`,
                            borderRadius: "10px",
                            boxShadow: `0 10px 26px ${lane.color}36`,
                            animation: "fadeSlideIn 0.14s ease-out",
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleTaskDetail(item.task.id)}
                              className="text-left min-w-0 flex-1 cursor-pointer"
                              title="클릭하면 간소화됩니다"
                            >
                              <div
                                className="text-[10.5px] font-700"
                                style={{ color: lane.color, fontFamily: "var(--font-jetbrains)" }}
                              >
                                WBS {item.wbsNumber} · {lane.label}
                              </div>
                              <div
                                className={`text-xs font-700 leading-snug mt-0.5 break-keep ${item.task.status === "done" ? "line-through opacity-70" : ""}`}
                              >
                                {item.task.title}
                              </div>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <span
                                className="text-[10px] font-700 px-1.5 py-0.5 rounded-full"
                                style={{
                                  background: PRIORITY_BADGE[item.task.priority].bg,
                                  color: PRIORITY_BADGE[item.task.priority].text,
                                }}
                              >
                                {PRIORITY_BADGE[item.task.priority].label}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleToggleTaskDetail(item.task.id)}
                                aria-label="상세 접기"
                                title="간소화"
                                className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-800 hover:bg-[var(--muted)] cursor-pointer"
                                style={{ color: "var(--muted-foreground)" }}
                              >
                                −
                              </button>
                            </div>
                          </div>

                          {/* Assignees + Dates */}
                          <div
                            className="flex flex-col gap-1.5 text-[11px] p-2 rounded-lg"
                            style={{ background: "var(--muted)" }}
                          >
                            <div>
                              <div className="text-[10px] mb-1" style={{ color: "var(--muted-foreground)" }}>
                                담당자 {item.assignees.length > 1 ? `(${item.assignees.length}명)` : ""}
                              </div>
                              {item.assignees.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {item.assignees.map((a) => (
                                    <span
                                      key={a.id}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-600"
                                      style={{
                                        background: `${a.color}1e`,
                                        color: "var(--foreground)",
                                        border: `1px solid ${a.color}55`,
                                      }}
                                    >
                                      <span
                                        className="w-1.5 h-1.5 rounded-full shrink-0"
                                        style={{ background: a.color }}
                                      />
                                      {a.name}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <div className="font-600">{item.ownerName}</div>
                              )}
                            </div>
                            <div
                              className="flex items-center justify-between gap-2 pt-1 border-t"
                              style={{ borderColor: "var(--border)" }}
                            >
                              <span className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>일정</span>
                              <span className="font-600 truncate" style={{ fontFamily: "var(--font-jetbrains)" }}>
                                {item.startDate && item.dueDate
                                  ? `${formatShortDate(item.startDate)}~${formatShortDate(item.dueDate)}`
                                  : "미정"}
                                {item.durationDays ? ` (${item.durationDays}일)` : ""}
                              </span>
                            </div>
                          </div>

                          {/* Remaining Days (남은 기간) */}
                          <div className="flex items-center justify-between text-[11px] px-1">
                            <span style={{ color: "var(--muted-foreground)" }}>남은 기간</span>
                            {item.task.status === "done" ? (
                              <span
                                className="text-[10.5px] font-700 px-2 py-0.5 rounded-full"
                                style={{ background: "rgba(91, 154, 116, 0.18)", color: "#2f6b4a" }}
                              >
                                완료
                              </span>
                            ) : (
                              <span
                                className="text-[10.5px] font-700 px-2 py-0.5 rounded-full"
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

                          {/* Checklist Sub-items */}
                          {item.subItems.length > 0 && (
                            <div className="border-t pt-1.5" style={{ borderColor: "var(--border)" }}>
                              <div className="text-[10px] font-700 mb-1" style={{ color: "var(--muted-foreground)" }}>
                                세부 항목 ({item.subItems.filter((s) => s.done).length}/{item.subItems.length})
                              </div>
                              <div className="flex flex-col gap-0.5 max-h-20 overflow-y-auto pr-1 scrollbar-dark">
                                {item.subItems.map((sub) => (
                                  <div key={sub.id} className="flex items-center gap-1.5 text-[11px]">
                                    <span
                                      className="text-[10px] font-600 shrink-0"
                                      style={{ color: lane.color, fontFamily: "var(--font-jetbrains)" }}
                                    >
                                      {sub.wbsNumber}
                                    </span>
                                    <span>{sub.done ? "☑" : "☐"}</span>
                                    <span className={`truncate ${sub.done ? "line-through opacity-60" : ""}`}>
                                      {sub.text}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Open Full Task Detail Panel */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectTask(item.task.id);
                            }}
                            className="w-full py-1.5 text-[11px] font-700 text-white transition-all hover:brightness-110 cursor-pointer"
                            style={{ background: lane.color, borderRadius: "8px" }}
                          >
                            과제 상세 · 편집 열기 ↗
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const rootNearest = useMemo(() => findNearestDeadline(filteredDirectItems), [filteredDirectItems]);
  const selectorMeta = GROUP_SELECTOR_META[groupBy];

  if (groups.length === 0) {
    return (
      <div className="py-12 text-center text-sm" style={{ color: "var(--muted-foreground)" }}>
        표시할 과제가 없습니다. 위 과제 보드에서 새 과제를 추가해 보세요.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
        <span style={{ color: "var(--muted-foreground)" }}>
          프로젝트(WBS) 칸을 누르면 {selectorMeta.title} 목록이 열리고, 항목을 선택하면 해당 트리가 바로 표시됩니다. 하위 과제는 클릭 시 상세가 펼쳐집니다.
        </span>
        <div className="flex items-center gap-1.5">
          {(selectedGroupId || rootListOpen || expandedTaskId !== null || selectedFilterKey !== null) && (
            <>
              {selectedGroupId && !isDirectFromRoot && (
                <button
                  type="button"
                  onClick={() => centerElement(branchRefs.current[selectedGroupId] ?? null)}
                  className="px-2.5 py-1 text-[11px] font-600 border transition-colors hover:bg-[var(--muted)]"
                  style={{
                    borderColor: "var(--border)",
                    borderRadius: "16px",
                    background: "var(--surface-opaque)",
                    color: "var(--foreground)",
                  }}
                >
                  선택 가지 중앙으로
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setRootListOpen(false);
                  setSelectedFilterKey(null);
                  setSelectedGroupId(null);
                  setExpandedTaskId(null);
                }}
                className="px-2.5 py-1 text-[11px] font-600 border transition-colors hover:bg-[var(--muted)]"
                style={{
                  borderColor: "var(--border)",
                  borderRadius: "16px",
                  background: "var(--surface-opaque)",
                  color: "var(--muted-foreground)",
                }}
              >
                간소화(초기화)
              </button>
            </>
          )}
        </div>
      </div>

      {/* Scrollable Horizontal Tree Canvas */}
      <div
        ref={viewportRef}
        className="relative overflow-auto border scrollbar-dark"
        style={{
          maxHeight: "620px",
          borderColor: "var(--border)",
          borderRadius: "var(--radius-sm)",
          background:
            "radial-gradient(circle, rgba(74, 116, 181, 0.14) 1px, transparent 1px), var(--surface-opaque)",
          backgroundSize: "18px 18px",
        }}
      >
        <div
          className="inline-flex items-center pl-6 md:pl-10"
          style={{
            paddingTop: `${canvasPaddingTop}px`,
            paddingRight: `${canvasPaddingRight}px`,
            paddingBottom: `${canvasPaddingBottom}px`,
          }}
        >
          {/* Root Node (Left) + All Tasks Dropdown Directly Below Root */}
          <div className="relative flex items-center shrink-0" style={{ zIndex: rootListOpen ? 45 : 20 }}>
            <div className="relative">
              <button
                type="button"
                onClick={() => setRootListOpen((prev) => !prev)}
                aria-expanded={rootListOpen}
                className="px-5 py-4 text-center select-none cursor-pointer transition-all hover:brightness-98"
                style={{
                  minWidth: "200px",
                  maxWidth: "240px",
                  background: "linear-gradient(180deg, rgba(196, 219, 250, 0.94), rgba(226, 238, 255, 0.96))",
                  border: rootListOpen ? "2px solid #2563eb" : "1.5px solid rgba(59, 105, 184, 0.5)",
                  borderRadius: "14px",
                  boxShadow: rootListOpen
                    ? "0 8px 20px rgba(37, 99, 235, 0.22)"
                    : "0 4px 14px rgba(34, 42, 58, 0.1)",
                  color: "#1a2847",
                }}
              >
                <div
                  className="text-[10px] font-800 tracking-wider uppercase opacity-75"
                  style={{ fontFamily: "var(--font-jetbrains)" }}
                >
                  WBS
                </div>
                <div className="text-sm font-800 leading-snug mt-0.5 break-keep">{projectName}</div>
                <div className="mt-2.5 flex items-center justify-center gap-1.5 text-[11px] font-700 flex-wrap">
                  {rootNearest ? (
                    <span
                      className="px-2 py-0.5 rounded-full max-w-[190px] truncate"
                      title={`가장 임박한 일정: ${rootNearest.title} (~${formatShortDate(rootNearest.dueDate)})`}
                      style={{
                        background: rootNearest.daysRemaining <= 3 ? "rgba(201, 98, 91, 0.18)" : "rgba(59, 105, 184, 0.14)",
                        color: rootNearest.daysRemaining <= 3 ? "#8f3a35" : "#1d4ed8",
                        fontFamily: "var(--font-jetbrains)",
                      }}
                    >
                      {formatDDay(rootNearest.daysRemaining)} · {rootNearest.title}
                    </span>
                  ) : (
                    <span
                      className="px-2 py-0.5 rounded-full"
                      style={{ background: "rgba(59, 105, 184, 0.12)", color: "#454b6e" }}
                    >
                      일정 미정
                    </span>
                  )}
                  {selectedFilterMeta && (
                    <span
                      className="px-2 py-0.5 rounded-full text-white text-[10.5px]"
                      style={{ background: selectedFilterMeta.color }}
                    >
                      {selectedFilterMeta.key === UNTAGGED_KEY ? selectedFilterMeta.label : `${selectorMeta.badgePrefix}${selectedFilterMeta.label}`}
                    </span>
                  )}
                  <span className="text-[10px] opacity-75">{rootListOpen ? "▴" : "▾"}</span>
                </div>
              </button>

              {/* Mode-Specific Selector Dropdown Directly Below Root Node (태그 선택 / 상태 선택 / 담당자 선택) */}
              {rootListOpen && (
                <div
                  className="absolute left-0 top-[calc(100%+8px)] z-50"
                  style={{ animation: "fadeSlideIn 0.16s ease-out" }}
                >
                  <div
                    aria-hidden="true"
                    className="absolute left-6 -top-2 w-[2px] h-2"
                    style={{ background: selectedFilterMeta?.color ?? "#3b69b8" }}
                  />
                  <div
                    className="p-2.5 border flex flex-col gap-1.5 max-h-72 overflow-y-auto scrollbar-dark"
                    style={{
                      width: "236px",
                      background: "var(--surface-opaque)",
                      borderColor: "rgba(59, 105, 184, 0.45)",
                      borderRadius: "12px",
                      boxShadow: "0 14px 32px rgba(15, 18, 53, 0.22)",
                    }}
                  >
                    <div
                      className="flex items-center justify-between px-1 pb-1 border-b text-[11px] font-700"
                      style={{ borderColor: "var(--border)", color: "var(--muted-foreground)" }}
                    >
                      <span>{selectorMeta.title} ({filterOptions.length})</span>
                      <button
                        type="button"
                        onClick={() => setRootListOpen(false)}
                        className="text-[11px] hover:opacity-80"
                        aria-label={`${selectorMeta.title} 닫기`}
                      >
                        ✕
                      </button>
                    </div>

                    {/* All Tasks Option */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFilterKey(null);
                        setExpandedTaskId(null);
                        setRootListOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-1.5 border transition-all cursor-pointer flex items-center justify-between gap-1.5 hover:brightness-98"
                      style={{
                        background: selectedFilterKey === null ? "rgba(59, 105, 184, 0.14)" : "var(--card)",
                        borderColor: selectedFilterKey === null ? "#3b69b8" : "var(--border)",
                        borderRadius: "8px",
                      }}
                    >
                      <span className="text-xs font-700">전체 보기</span>
                      <span
                        className="text-[10px] font-600 px-1.5 py-0.5 rounded"
                        style={{
                          background: "var(--muted)",
                          color: "var(--muted-foreground)",
                          fontFamily: "var(--font-jetbrains)",
                        }}
                      >
                        {allUniqueItems.length}
                      </span>
                    </button>

                    {/* Individual Filter Options */}
                    {filterOptions.map((opt) => {
                      const isActive = selectedFilterKey === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setSelectedFilterKey(opt.key);
                            setSelectedGroupId(null);
                            setExpandedTaskId(null);
                            setRootListOpen(false);
                          }}
                          className="w-full text-left px-2.5 py-1.5 border transition-all cursor-pointer flex items-center justify-between gap-1.5 hover:brightness-98"
                          style={{
                            background: isActive ? `${opt.color}1e` : "var(--card)",
                            borderColor: isActive ? opt.color : "var(--border)",
                            borderRadius: "8px",
                          }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ background: opt.color }}
                            />
                            <span className="text-xs font-600 truncate">
                              {opt.key === UNTAGGED_KEY ? opt.label : `${selectorMeta.badgePrefix}${opt.label}`}
                            </span>
                          </div>
                          <span
                            className="text-[10px] font-600 px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              background: "var(--muted)",
                              color: "var(--muted-foreground)",
                              fontFamily: "var(--font-jetbrains)",
                            }}
                          >
                            {opt.count}
                          </span>
                        </button>
                      );
                    })}

                    {filterOptions.length === 0 && (
                      <div className="text-[11px] py-2 text-center" style={{ color: "var(--muted-foreground)" }}>
                        {selectorMeta.emptyText}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Horizontal Stem from Root (exact 50% center) */}
            <div
              className="w-10 h-[2px] shrink-0"
              style={{ background: selectedFilterMeta?.color ?? "rgba(69, 75, 110, 0.48)" }}
            />
          </div>

          {/* Direct Mode (selected filter OR no redundant "전체 과제" middle card) OR Multi-Group Branches */}
          {isDirectFromRoot ? (
            renderStaggeredLanes(directLanes, selectedFilterMeta?.color ?? "rgba(69, 75, 110, 0.48)")
          ) : (
            <div className="flex flex-col shrink-0">
              {groups.map((group, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === groups.length - 1;
                const isOnly = groups.length === 1;
                const isSelected = selectedGroupId === group.id;
                const isDimmed = selectedGroupId !== null && !isSelected;

                const orderedItems = isSelected
                  ? STATUS_ORDER.flatMap((st) => sortByDueDateAsc(group.items.filter((it) => it.task.status === st)))
                  : group.items;

                return (
                  <div
                    key={group.id}
                    ref={(el) => {
                      branchRefs.current[group.id] = el;
                    }}
                    className="relative flex items-start pl-8 py-2 transition-opacity duration-200"
                    style={{
                      zIndex: isSelected ? 30 : 10,
                      opacity: isDimmed ? 0.55 : 1,
                    }}
                  >
                    {/* Vertical Spine Segments (exact 50% center alignment) */}
                    {!isOnly && !isFirst && (
                      <div
                        aria-hidden="true"
                        className="absolute left-0 top-0 h-1/2 w-[2px]"
                        style={{ background: "rgba(69, 75, 110, 0.48)" }}
                      />
                    )}
                    {!isOnly && !isLast && (
                      <div
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 bottom-0 w-[2px]"
                        style={{ background: "rgba(69, 75, 110, 0.48)" }}
                      />
                    )}

                    {/* Horizontal Elbow Stub to Branch Node (exact 50% center) */}
                    <div
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 -translate-y-1/2 h-[2px] w-8"
                      style={{
                        background: isSelected ? group.color : "rgba(69, 75, 110, 0.48)",
                      }}
                    />

                    {/* Relative Anchor for Branch Card + Bottom Overlay List + WBS2 Staggered Branches */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => handleBranchClick(group.id)}
                        aria-expanded={isSelected}
                        className="group text-left px-4 py-2.5 transition-all cursor-pointer flex items-center gap-3"
                        style={{
                          width: "260px",
                          background: "var(--surface-opaque)",
                          border: isSelected ? `2px solid ${group.color}` : "1.5px solid var(--border)",
                          borderRadius: "10px",
                          boxShadow: isSelected
                            ? `0 6px 18px ${group.color}28`
                            : "0 2px 6px rgba(34, 42, 58, 0.06)",
                        }}
                      >
                        <span
                          className="w-6 h-6 rounded-md flex items-center justify-center text-xs font-800 text-white shrink-0"
                          style={{ background: group.color, fontFamily: "var(--font-jetbrains)" }}
                        >
                          {group.wbsNumber}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-700 truncate">{group.title}</span>
                            <span className="text-[11px] font-600 shrink-0" style={{ color: "var(--muted-foreground)" }}>
                              ({group.items.length})
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 min-w-0">
                            {group.nearestDeadline ? (
                              <>
                                <span
                                  className="text-[10px] font-700 px-1.5 py-0.5 rounded shrink-0"
                                  style={{
                                    background:
                                      group.nearestDeadline.daysRemaining <= 3
                                        ? "rgba(201, 98, 91, 0.16)"
                                        : "var(--muted)",
                                    color:
                                      group.nearestDeadline.daysRemaining <= 3
                                        ? "#8f3a35"
                                        : "var(--foreground)",
                                    fontFamily: "var(--font-jetbrains)",
                                  }}
                                >
                                  {formatDDay(group.nearestDeadline.daysRemaining)}
                                </span>
                                <span
                                  className="text-[10.5px] truncate"
                                  style={{ color: "var(--muted-foreground)" }}
                                  title={`${group.nearestDeadline.title} (~${formatShortDate(group.nearestDeadline.dueDate)})`}
                                >
                                  {group.nearestDeadline.title}
                                </span>
                              </>
                            ) : (
                              <span className="text-[10.5px]" style={{ color: "var(--muted-foreground)" }}>
                                마감 일정 미정
                              </span>
                            )}
                          </div>
                        </div>
                        <span
                          className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-800 shrink-0 border"
                          style={{
                            borderColor: isSelected ? group.color : "var(--border)",
                            color: isSelected ? group.color : "var(--muted-foreground)",
                            background: isSelected ? `${group.color}14` : "transparent",
                          }}
                        >
                          {isSelected ? "−" : "+"}
                        </span>
                      </button>

                      {/* Bottom Overlay List for this Branch */}
                      {isSelected && (
                        <div
                          className="absolute left-[116px] top-[calc(100%+6px)] z-40"
                          style={{ animation: "fadeSlideIn 0.16s ease-out" }}
                        >
                          <div
                            aria-hidden="true"
                            className="absolute left-4 -top-1.5 w-[2px] h-2"
                            style={{ background: group.color }}
                          />
                          <div
                            className="p-2 pl-6 border flex flex-col gap-1.5"
                            style={{
                              width: "242px",
                              background: "var(--surface-opaque)",
                              borderColor: `${group.color}66`,
                              borderRadius: "12px",
                              boxShadow: "0 14px 32px rgba(15, 18, 53, 0.22)",
                            }}
                          >
                            {orderedItems.map((item, itemIdx) => {
                              const isLastChild = itemIdx === orderedItems.length - 1;
                              const isExpanded = expandedTaskId === item.task.id;
                              const stMeta = STATUS_META[item.task.status];

                              return (
                                <div key={item.task.id} className="relative">
                                  <div
                                    aria-hidden="true"
                                    className="absolute -left-3.5 top-0 w-[2px]"
                                    style={{
                                      height: isLastChild ? "18px" : "calc(100% + 6px)",
                                      background: `${group.color}70`,
                                    }}
                                  />
                                  {itemIdx === 0 && (
                                    <div
                                      aria-hidden="true"
                                      className="absolute -left-3.5 -top-2 h-2 w-[2px]"
                                      style={{ background: `${group.color}70` }}
                                    />
                                  )}
                                  <div
                                    aria-hidden="true"
                                    className="absolute -left-3.5 top-[17px] w-3.5 h-[2px]"
                                    style={{ background: isExpanded ? stMeta.color : `${group.color}70` }}
                                  />

                                  <button
                                    type="button"
                                    onClick={() => handleJumpToDetail(group.id, item.task.id)}
                                    title="클릭하면 우측 해당 과제의 상세가 펼쳐집니다"
                                    className="w-full text-left px-2.5 py-1.5 border transition-all cursor-pointer flex items-center justify-between gap-1.5 hover:brightness-98"
                                    style={{
                                      background: isExpanded ? `${stMeta.color}18` : "var(--card)",
                                      borderColor: isExpanded ? stMeta.color : "var(--border)",
                                      borderRadius: "8px",
                                    }}
                                  >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span
                                        className="w-1.5 h-1.5 rounded-full shrink-0"
                                        style={{ background: stMeta.color }}
                                        title={stMeta.label}
                                      />
                                      <span
                                        className="text-[11px] font-700 shrink-0"
                                        style={{ color: group.color, fontFamily: "var(--font-jetbrains)" }}
                                      >
                                        {item.wbsNumber}
                                      </span>
                                      <span
                                        className={`text-xs font-600 truncate ${item.task.status === "done" ? "line-through opacity-65" : ""}`}
                                      >
                                        {item.task.title}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span
                                        className="text-[10px] font-600 px-1.5 py-0.5 rounded"
                                        style={{
                                          background: "var(--muted)",
                                          color: "var(--muted-foreground)",
                                          fontFamily: "var(--font-jetbrains)",
                                        }}
                                      >
                                        {item.dueDate ? `~${formatShortDate(item.dueDate)}` : "미정"}
                                      </span>
                                      <span
                                        className="text-xs font-800"
                                        style={{ color: isExpanded ? stMeta.color : "var(--muted-foreground)" }}
                                      >
                                        →
                                      </span>
                                    </div>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Right-Side Staggered Status Tree Branches */}
                      {isSelected && selectedLanes.length > 0 && (
                        <>
                          <div
                            aria-hidden="true"
                            className="absolute left-full top-1/2 -translate-y-1/2 w-[124px] h-[2px] z-30"
                            style={{ background: group.color }}
                          />
                          <div
                            className="absolute left-[calc(100%+124px)] top-1/2 -translate-y-1/2 z-40"
                            style={{ animation: "fadeSlideIn 0.16s ease-out" }}
                          >
                            {renderStaggeredLanes(selectedLanes, group.color)}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
