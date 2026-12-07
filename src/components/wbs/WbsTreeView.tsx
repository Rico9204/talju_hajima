import { useEffect, useMemo, useRef, useState } from "react";
import type { Member, NewTaskInput, TaskPriority, TaskStatus } from "../../api/types";
import { findNearestDeadline, formatDDay, formatShortDate, type WbsGroup, type WbsGroupBy, type WbsTaskItem } from "./wbsUtils";
import { useLongPressStatusDrag } from "../../lib/useLongPressDrag";

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function statusFromGroupId(groupId: string): TaskStatus | null {
  if (groupId === "status-todo") return "todo";
  if (groupId === "status-inprogress") return "inprogress";
  if (groupId === "status-review") return "review";
  if (groupId === "status-done") return "done";
  return null;
}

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
// 가지는 위에서부터 뻗는다: 부모와 첫 자식이 같은 높이(가로 직선)이고, 나머지 자식은 줄기를 타고 아래로 꺾인다.
// 아래 값은 각 줄의 위쪽에서 가로선까지의 거리(px). 서로 맞물려 있어 하나를 바꾸면 나머지도 함께 바꿔야 한다.
const NODE_LINE = 38; // 뿌리·묶음·상태 줄
const CARD_LINE = 28; // 상태 줄 안의 과제 카드 줄 (= NODE_LINE - 상태 줄 위 여백 10)
const CHECK_LINE = 22; // 펼친 과제의 체크리스트(진행 중·완료) 줄 (= CARD_LINE - 과제 줄 위 여백 6)
const SUB_LINE = 18; // 체크리스트 항목 줄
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
  members = [],
  currentMemberId = null,
  existingTags = [],
  locked = false,
  canMoveStatus = false,
  onAddTask,
  onMoveTask,
  onAddChecklistItem,
  onToggleChecklist,
  onSelectTask,
}: {
  projectName: string;
  groups: WbsGroup[];
  groupBy: WbsGroupBy;
  members?: Member[];
  currentMemberId?: string | null;
  existingTags?: string[];
  locked?: boolean;
  totalTasks?: number;
  doneTasks?: number;
  canMoveStatus?: boolean;
  onAddTask?: (input: NewTaskInput) => Promise<boolean>;
  onMoveTask?: (taskId: number, status: TaskStatus) => void;
  onAddChecklistItem?: (taskId: number, text: string) => Promise<boolean>;
  onToggleChecklist?: (taskId: number, itemId: number, done: boolean) => void;
  onSelectTask: (taskId: number) => void;
}) {
  const [rootListOpen, setRootListOpen] = useState(false);
  const [selectedFilterKey, setSelectedFilterKey] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<number | null>(null);

  // Per-task inline checklist add state
  const [checklistAddOpen, setChecklistAddOpen] = useState(false);
  const [checklistDraft, setChecklistDraft] = useState("");
  const [checklistSubmitting, setChecklistSubmitting] = useState(false);

  // Checklist item drag-and-drop state (진행 중 <-> 완료)
  const [draggingCheck, setDraggingCheck] = useState<{
    taskId: number;
    itemId: number;
    text: string;
    fromDone: boolean;
    x: number;
    y: number;
  } | null>(null);
  const [hoverCheckTarget, setHoverCheckTarget] = useState<"active" | "done" | null>(null);
  const checkHoldTimerRef = useRef<number | null>(null);
  const checkPendingRef = useRef<{
    taskId: number;
    itemId: number;
    text: string;
    fromDone: boolean;
    startX: number;
    startY: number;
    pointerType: string;
  } | null>(null);
  const draggingCheckRef = useRef<typeof draggingCheck>(null);
  const hoverCheckTargetRef = useRef<"active" | "done" | null>(null);
  const onToggleChecklistRef = useRef(onToggleChecklist);
  onToggleChecklistRef.current = onToggleChecklist;

  // Per-branch inline quick-add state (where the old bottom list overlay used to be)
  const [branchAddOpen, setBranchAddOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickStart, setQuickStart] = useState(todayYmd);
  const [quickDue, setQuickDue] = useState("");
  const [quickStatus, setQuickStatus] = useState<TaskStatus>("todo");
  const [quickTag, setQuickTag] = useState("");
  const [quickAssignees, setQuickAssignees] = useState<string[]>(() => (members[0] ? [members[0].id] : []));
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const branchRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const detailCardRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const {
    dragging: wbsDragging,
    hoverStatus: wbsHoverStatus,
    startHold: startWbsHold,
    consumeJustDragged: consumeWbsDragged,
  } = useLongPressStatusDrag({
    enabled: canMoveStatus && Boolean(onMoveTask),
    onDropStatus: (taskId, status) => {
      onMoveTask?.(taskId, status);
    },
  });

  // Reset root filter & open states when switching groupBy (태그별 / 상태별 / 담당자별)
  useEffect(() => {
    setSelectedFilterKey(null);
    setSelectedGroupId(null);
    setExpandedTaskId(null);
    setRootListOpen(false);
    setBranchAddOpen(false);
    setChecklistAddOpen(false);
    setChecklistDraft("");
  }, [groupBy]);

  // Reset inline checklist add when switching expanded task
  useEffect(() => {
    setChecklistAddOpen(false);
    setChecklistDraft("");
  }, [expandedTaskId]);

  // Checklist drag-and-drop listeners (진행 중 <-> 완료)
  useEffect(() => {
    function clearCheckPending() {
      if (checkHoldTimerRef.current !== null) {
        window.clearTimeout(checkHoldTimerRef.current);
        checkHoldTimerRef.current = null;
      }
      checkPendingRef.current = null;
    }

    function detectCheckDrop(x: number, y: number): "active" | "done" | null {
      const els = document.elementsFromPoint(x, y);
      for (const el of els) {
        const target = (el as HTMLElement).closest?.("[data-checklist-drop]") as HTMLElement | null;
        const val = target?.dataset?.checklistDrop;
        if (val === "active" || val === "done") return val;
      }
      return null;
    }

    function activateCheckDrag(pending: NonNullable<typeof checkPendingRef.current>, x: number, y: number) {
      clearCheckPending();
      const info = {
        taskId: pending.taskId,
        itemId: pending.itemId,
        text: pending.text,
        fromDone: pending.fromDone,
        x,
        y,
      };
      draggingCheckRef.current = info;
      setDraggingCheck(info);
      document.body.style.userSelect = "none";
      const t = detectCheckDrop(x, y);
      hoverCheckTargetRef.current = t;
      setHoverCheckTarget(t);
    }

    function onMove(e: PointerEvent) {
      if (draggingCheckRef.current) {
        const next = { ...draggingCheckRef.current, x: e.clientX, y: e.clientY };
        draggingCheckRef.current = next;
        setDraggingCheck(next);
        const t = detectCheckDrop(e.clientX, e.clientY);
        hoverCheckTargetRef.current = t;
        setHoverCheckTarget(t);
        return;
      }
      const p = checkPendingRef.current;
      if (p && Math.hypot(e.clientX - p.startX, e.clientY - p.startY) >= 8) {
        if (p.pointerType === "mouse") {
          activateCheckDrag(p, e.clientX, e.clientY);
        } else {
          clearCheckPending();
        }
      }
    }

    function onUp() {
      clearCheckPending();
      const active = draggingCheckRef.current;
      if (!active) return;
      document.body.style.userSelect = "";
      const dropTarget = hoverCheckTargetRef.current;
      draggingCheckRef.current = null;
      hoverCheckTargetRef.current = null;
      setDraggingCheck(null);
      setHoverCheckTarget(null);

      if (dropTarget) {
        const nextDone = dropTarget === "done";
        if (nextDone !== active.fromDone) {
          onToggleChecklistRef.current?.(active.taskId, active.itemId, nextDone);
        }
      }
    }

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = "";
      clearCheckPending();
    };
  }, []);

  function startChecklistHold(
    e: React.PointerEvent,
    taskId: number,
    sub: { id: number; text: string; done: boolean },
    canEdit: boolean
  ) {
    if (!canEdit || !onToggleChecklist || e.button !== 0) return;
    e.stopPropagation();
    if (checkHoldTimerRef.current !== null) {
      window.clearTimeout(checkHoldTimerRef.current);
      checkHoldTimerRef.current = null;
    }
    const pending = {
      taskId,
      itemId: sub.id,
      text: sub.text,
      fromDone: sub.done,
      startX: e.clientX,
      startY: e.clientY,
      pointerType: e.pointerType || "mouse",
    };
    checkPendingRef.current = pending;
    checkHoldTimerRef.current = window.setTimeout(() => {
      const cur = checkPendingRef.current;
      if (!cur) return;
      checkHoldTimerRef.current = null;
      checkPendingRef.current = null;
      const info = {
        taskId: cur.taskId,
        itemId: cur.itemId,
        text: cur.text,
        fromDone: cur.fromDone,
        x: cur.startX,
        y: cur.startY,
      };
      draggingCheckRef.current = info;
      setDraggingCheck(info);
      document.body.style.userSelect = "none";
    }, 180);
  }

  async function submitChecklistItem(taskId: number) {
    const text = checklistDraft.trim();
    if (!text || !onAddChecklistItem || checklistSubmitting) return;
    setChecklistSubmitting(true);
    try {
      const ok = await onAddChecklistItem(taskId, text);
      if (ok) {
        setChecklistDraft("");
      }
    } finally {
      setChecklistSubmitting(false);
    }
  }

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
  // 펼친 묶음의 오른쪽 가지는 그 묶음 줄에서 아래로 자란다. 아래 묶음들이 차지하는 높이를 넘는 만큼만 여백을 더한다.
  const selectedTreeHeight = totalSelectedCards * 70 + selectedLanes.length * 20 + (expandedTaskId !== null ? 240 : 0);
  const selectedIndex = groups.findIndex((g) => g.id === selectedGroupId);
  const heightBelowSelected = (groups.length - Math.max(0, selectedIndex)) * 78;

  const expandedItemHasChecklist = useMemo(
    () => expandedTaskId !== null && allUniqueItems.some((it) => it.task.id === expandedTaskId && it.subItems.length > 0),
    [expandedTaskId, allUniqueItems]
  );

  const checklistRightRoom = expandedItemHasChecklist ? 400 : 0;
  const canvasPaddingTop = 28;
  const canvasPaddingRight = hasAbsoluteRightTree
    ? 36 + FIRST_LANE_LINE_W + (selectedLanes.length - 1) * STATUS_COL_STEP + (expandedTaskId !== null ? EXPANDED_CARD_WIDTH : COMPACT_CARD_WIDTH) + 64 + checklistRightRoom
    : 40 + checklistRightRoom;
  const canvasPaddingBottom = Math.max(
    28,
    rootDropdownNeed,
    branchAddOpen ? 290 : selectedGroup && onAddTask ? 68 : 0,
    checklistAddOpen ? 160 : 0,
    hasAbsoluteRightTree ? selectedTreeHeight - heightBelowSelected + 36 : 0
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
      setBranchAddOpen(false);
      return next;
    });
  }

  function openBranchQuickAdd(group: WbsGroup) {
    setQuickTitle("");
    setQuickStart(todayYmd());
    setQuickDue("");
    setQuickStatus(statusFromGroupId(group.id) ?? "todo");
    setQuickTag(groupBy === "tag" && group.id !== "tag-misc" ? group.title : "");
    if (groupBy === "assignee" && group.id.startsWith("member-") && group.id !== "member-unassigned") {
      setQuickAssignees([group.id.slice("member-".length)]);
    } else {
      setQuickAssignees(members[0] ? [members[0].id] : []);
    }
    setBranchAddOpen(true);
  }

  async function submitBranchQuickAdd(group: WbsGroup) {
    if (!onAddTask || !quickTitle.trim() || quickSubmitting) return;
    const finalStatus: TaskStatus = groupBy === "status" ? (statusFromGroupId(group.id) ?? "todo") : quickStatus;
    const fixedMemberId =
      groupBy === "assignee" && group.id.startsWith("member-") && group.id !== "member-unassigned"
        ? group.id.slice("member-".length)
        : null;
    const finalAssignees = fixedMemberId ? [fixedMemberId] : quickAssignees;
    if (finalAssignees.length === 0) return;

    const fixedTag = groupBy === "tag" && group.id !== "tag-misc" ? group.title : null;
    const typedTag = quickTag.trim();
    const finalTags = fixedTag
      ? [fixedTag]
      : typedTag
        ? [typedTag]
        : undefined;

    setQuickSubmitting(true);
    try {
      const ok = await onAddTask({
        title: quickTitle.trim(),
        assigneeIds: finalAssignees,
        status: finalStatus,
        startDate: quickStart.trim() || undefined,
        due: quickDue.trim() || undefined,
        tags: finalTags,
      });
      if (ok) {
        setQuickTitle("");
        setBranchAddOpen(false);
      }
    } finally {
      setQuickSubmitting(false);
    }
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
            <div
              key={lane.status}
              data-drop-status={lane.status}
              className="relative flex items-start py-2.5 rounded-xl transition-all"
              style={{
                outline:
                  wbsDragging && wbsHoverStatus === lane.status && wbsDragging.fromStatus !== lane.status
                    ? `2px dashed ${lane.color}`
                    : "2px dashed transparent",
              }}
            >
              {/* Main Vertical Spine Connecting Status Branches */}
              {!isOnlyLane && !isFirstLane && (
                <div
                  aria-hidden="true"
                  className="absolute left-0 top-0 w-[2px]"
                  style={{ height: NODE_LINE + 2, background: spineColor }}
                />
              )}
              {!isOnlyLane && !isLastLane && (
                <div
                  aria-hidden="true"
                  className="absolute left-0 bottom-0 w-[2px]"
                  style={{ top: NODE_LINE, background: spineColor }}
                />
              )}

              {/* Horizontal Branch Reaching Across to This Status's Column Offset (WBS2) */}
              <div
                className="relative shrink-0 flex items-center"
                style={{ width: `${horizontalReach}px`, marginTop: CARD_LINE }}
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
                  const isOverdue = item.task.status !== "done" && item.daysRemaining !== null && item.daysRemaining < 0;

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
                          className="absolute left-0 top-0 w-[2px]"
                          style={{ height: CARD_LINE + 2, background: lane.color }}
                        />
                      )}
                      {!isSingleDetail && !isLastDetail && (
                        <div
                          aria-hidden="true"
                          className="absolute left-0 bottom-0 w-[2px]"
                          style={{ top: CARD_LINE, background: lane.color }}
                        />
                      )}

                      {/* Sub-Fork Horizontal Stub (exact 50% center) */}
                      <div
                        aria-hidden="true"
                        className="absolute left-0 w-6 h-[2px]"
                        style={{ top: CARD_LINE, background: lane.color }}
                      />

                      {/* Compact by Default -> Expands to Full Detail on Click (Long-press to drag status) */}
                      {!isExpanded ? (
                        <button
                          type="button"
                          onPointerDown={(e) => startWbsHold(e, item.task)}
                          onClick={() => {
                            if (consumeWbsDragged()) return;
                            handleToggleTaskDetail(item.task.id);
                          }}
                          aria-expanded={false}
                          title={canMoveStatus ? "클릭: 상세 펼치기 · 꾹 눌러 드래그: 상태 이동" : "클릭하여 상세 펼치기"}
                          className="text-left px-3 py-2 border transition-all cursor-pointer flex flex-col gap-1.5 hover:brightness-98 select-none"
                          style={{
                            width: `${COMPACT_CARD_WIDTH}px`,
                            background: isOverdue
                              ? "color-mix(in srgb, #ef4444 10%, var(--surface-opaque))"
                              : "var(--surface-opaque)",
                            borderColor: isOverdue ? "#ef4444" : "var(--border)",
                            borderLeft: `3.5px solid ${isOverdue ? "#dc2626" : lane.color}`,
                            borderRadius: "9px",
                            boxShadow: isOverdue
                              ? "0 2px 8px rgba(220, 38, 38, 0.16)"
                              : "0 2px 6px rgba(15, 18, 53, 0.07)",
                            opacity: wbsDragging?.taskId === item.task.id ? 0.35 : 1,
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 w-full">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="text-[10.5px] font-700 shrink-0"
                                style={{ color: isOverdue ? "#dc2626" : lane.color, fontFamily: "var(--font-jetbrains)" }}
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
                                className="text-[10px] font-700 px-1.5 py-0.5 rounded"
                                style={{
                                  background: isOverdue ? "rgba(220, 38, 38, 0.16)" : "var(--muted)",
                                  color: isOverdue ? "#991b1b" : "var(--muted-foreground)",
                                  fontFamily: "var(--font-jetbrains)",
                                }}
                              >
                                {item.dueDate ? `~${formatShortDate(item.dueDate)}` : "미정"}
                              </span>
                              <span className="text-[11px] font-800" style={{ color: "var(--muted-foreground)" }}>
                                +
                              </span>
                            </div>
                          </div>

                          {/* Assignees directly visible beneath title/date */}
                          <div className="flex items-center gap-1 flex-wrap">
                            {item.assignees.length > 0 ? (
                              item.assignees.map((a) => (
                                <span
                                  key={a.id}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-600"
                                  style={{
                                    background: `${a.color}1c`,
                                    color: "var(--foreground)",
                                    border: `1px solid ${a.color}44`,
                                  }}
                                >
                                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: a.color }} />
                                  {a.name}
                                </span>
                              ))
                            ) : (
                              <span className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>
                                담당자 미지정
                              </span>
                            )}
                          </div>
                        </button>
                      ) : (
                        <div className="relative flex items-start">
                          <div className="relative">
                            <div
                              onPointerDown={(e) => {
                                if ((e.target as HTMLElement).closest("button, input, select, a")) return;
                                startWbsHold(e, item.task);
                              }}
                              className="p-3 border transition-all flex flex-col gap-2 select-none"
                              style={{
                                width: `${EXPANDED_CARD_WIDTH}px`,
                                background: isOverdue
                                  ? "color-mix(in srgb, #ef4444 9%, var(--surface-opaque))"
                                  : "var(--surface-opaque)",
                                borderColor: isOverdue ? "#dc2626" : lane.color,
                                borderWidth: "2px",
                                borderLeft: `4px solid ${isOverdue ? "#dc2626" : lane.color}`,
                                borderRadius: "10px",
                                boxShadow: isOverdue
                                  ? "0 10px 26px rgba(220, 38, 38, 0.24)"
                                  : `0 10px 26px ${lane.color}36`,
                                opacity: wbsDragging?.taskId === item.task.id ? 0.35 : 1,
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

                            {/* Per-Task Quick Checklist Add (below expanded task card, just like per-branch quick add) */}
                            {!locked && onAddChecklistItem && currentMemberId && item.task.assigneeIds.includes(currentMemberId) && (
                              <div className="mt-1.5">
                                {!checklistAddOpen ? (
                                  <button
                                    type="button"
                                    onClick={() => setChecklistAddOpen(true)}
                                    className="w-full px-3 py-1.5 text-[11px] font-700 border transition-all cursor-pointer hover:brightness-95 flex items-center justify-center gap-1"
                                    style={{
                                      background: "var(--surface-opaque)",
                                      borderColor: `${lane.color}66`,
                                      color: lane.color,
                                      borderRadius: "9px",
                                      boxShadow: "0 2px 8px rgba(15,18,53,0.08)",
                                    }}
                                  >
                                    <span>+</span>
                                    <span>체크리스트 추가</span>
                                  </button>
                                ) : (
                                  <div
                                    className="p-2.5 border flex flex-col gap-1.5"
                                    style={{
                                      background: "var(--surface-opaque)",
                                      borderColor: lane.color,
                                      borderRadius: "10px",
                                      boxShadow: "0 8px 20px rgba(15,18,53,0.16)",
                                      animation: "fadeSlideIn 0.14s ease-out",
                                    }}
                                  >
                                    <input
                                      autoFocus
                                      value={checklistDraft}
                                      maxLength={150}
                                      onChange={(e) => setChecklistDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                          e.preventDefault();
                                          void submitChecklistItem(item.task.id);
                                        }
                                      }}
                                      placeholder="체크리스트 항목 입력..."
                                      className="w-full text-xs px-2.5 py-1.5 border outline-none"
                                      style={{ borderColor: "var(--border)", borderRadius: "8px", background: "var(--background)" }}
                                    />
                                    <div className="flex gap-1.5">
                                      <button
                                        type="button"
                                        disabled={!checklistDraft.trim() || checklistSubmitting}
                                        onClick={() => void submitChecklistItem(item.task.id)}
                                        className="flex-1 py-1 text-[11px] font-700 text-white disabled:opacity-45 cursor-pointer"
                                        style={{ background: lane.color, borderRadius: "7px" }}
                                      >
                                        {checklistSubmitting ? "추가 중…" : "추가"}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setChecklistAddOpen(false);
                                          setChecklistDraft("");
                                        }}
                                        className="px-2.5 py-1 text-[11px] font-600 border"
                                        style={{ borderColor: "var(--border)", borderRadius: "7px" }}
                                      >
                                        취소
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Right-Branching Checklist Tree: 진행 중 (active) / 완료 (done) */}
                          {item.subItems.length > 0 && (() => {
                            const canEditCheck = !locked && Boolean(onToggleChecklist) && Boolean(currentMemberId) && item.task.assigneeIds.includes(currentMemberId!);
                            const activeSubs = item.subItems.filter((s) => !s.done);
                            const doneSubs = item.subItems.filter((s) => s.done);
                            const checkBranches: { key: "active" | "done"; label: string; color: string; bg: string; list: typeof item.subItems }[] = [
                              { key: "active", label: "진행 중", color: "#3b69b8", bg: "rgba(59, 105, 184, 0.14)", list: activeSubs },
                              { key: "done", label: "완료", color: "#5b9a74", bg: "rgba(91, 154, 116, 0.16)", list: doneSubs },
                            ];
                            return (
                              <div className="flex items-start shrink-0">
                                {/* Horizontal Stem from Expanded Task Card to Checklist Spine */}
                                <div className="w-7 h-[2px] shrink-0" style={{ marginTop: CHECK_LINE, background: lane.color }} />

                                {/* Two Branches: 진행 중 & 완료 */}
                                <div className="flex flex-col shrink-0">
                                  {checkBranches.map((br, brIdx) => {
                                    const isFirstBr = brIdx === 0;
                                    const isLastBr = brIdx === checkBranches.length - 1;
                                    const isDropHover =
                                      draggingCheck !== null &&
                                      draggingCheck.taskId === item.task.id &&
                                      hoverCheckTarget === br.key &&
                                      ((br.key === "done") !== draggingCheck.fromDone);

                                    return (
                                      <div
                                        key={br.key}
                                        data-checklist-drop={br.key}
                                        className="relative flex items-start pl-6 py-2 rounded-xl transition-all"
                                        style={{
                                          outline: isDropHover ? `2px dashed ${br.color}` : "2px dashed transparent",
                                          background: isDropHover ? `${br.color}12` : "transparent",
                                        }}
                                      >
                                        {/* Vertical Spine */}
                                        {!isFirstBr && (
                                          <div
                                            aria-hidden="true"
                                            className="absolute left-0 top-0 w-[2px]"
                                            style={{ height: CHECK_LINE + 2, background: lane.color }}
                                          />
                                        )}
                                        {!isLastBr && (
                                          <div
                                            aria-hidden="true"
                                            className="absolute left-0 bottom-0 w-[2px]"
                                            style={{ top: CHECK_LINE, background: lane.color }}
                                          />
                                        )}
                                        {/* Horizontal Stub */}
                                        <div
                                          aria-hidden="true"
                                          className="absolute left-0 w-6 h-[2px]"
                                          style={{ top: CHECK_LINE, background: br.color }}
                                        />

                                        {/* Branch Stage Pill */}
                                        <div
                                          className="px-2.5 py-1.5 text-[11px] font-800 border shrink-0 select-none"
                                          style={{
                                            minWidth: "78px",
                                            textAlign: "center",
                                            background: br.bg,
                                            color: br.color,
                                            borderColor: `${br.color}55`,
                                            borderRadius: "8px",
                                          }}
                                        >
                                          {br.label} ({br.list.length})
                                        </div>

                                        {/* Connector to Checklist Items */}
                                        <div className="w-5 h-[2px] shrink-0" style={{ marginTop: CHECK_LINE - 8, background: br.color }} />

                                        {/* Checklist Item Cards */}
                                        <div className="flex flex-col shrink-0 -mt-1">
                                          {br.list.map((sub, subIdx) => {
                                            const isFirstSub = subIdx === 0;
                                            const isLastSub = subIdx === br.list.length - 1;
                                            const isOnlySub = br.list.length === 1;
                                            const isSubDragging = draggingCheck?.itemId === sub.id;

                                            return (
                                              <div key={sub.id} className="relative pl-4 py-1">
                                                {!isOnlySub && !isFirstSub && (
                                                  <div
                                                    aria-hidden="true"
                                                    className="absolute left-0 top-0 w-[2px]"
                                                    style={{ height: SUB_LINE + 2, background: br.color }}
                                                  />
                                                )}
                                                {!isOnlySub && !isLastSub && (
                                                  <div
                                                    aria-hidden="true"
                                                    className="absolute left-0 bottom-0 w-[2px]"
                                                    style={{ top: SUB_LINE, background: br.color }}
                                                  />
                                                )}
                                                <div
                                                  aria-hidden="true"
                                                  className="absolute left-0 w-4 h-[2px]"
                                                  style={{ top: SUB_LINE, background: br.color }}
                                                />
                                                <div
                                                  onPointerDown={(e) => {
                                                    if ((e.target as HTMLElement).closest("input")) return;
                                                    startChecklistHold(e, item.task.id, sub, canEditCheck);
                                                  }}
                                                  title={canEditCheck ? "드래그하여 진행 중 / 완료로 이동" : undefined}
                                                  className="px-2.5 py-1.5 border flex items-center gap-2 select-none transition-all"
                                                  style={{
                                                    width: "200px",
                                                    background: "var(--surface-opaque)",
                                                    borderColor: "var(--border)",
                                                    borderLeft: `3px solid ${br.color}`,
                                                    borderRadius: "8px",
                                                    boxShadow: "0 2px 6px rgba(15,18,53,0.06)",
                                                    cursor: canEditCheck ? "grab" : "default",
                                                    opacity: isSubDragging ? 0.35 : 1,
                                                  }}
                                                >
                                                  <input
                                                    type="checkbox"
                                                    checked={sub.done}
                                                    disabled={!canEditCheck}
                                                    onChange={(e) => onToggleChecklist?.(item.task.id, sub.id, e.target.checked)}
                                                    className="accent-[var(--primary)] shrink-0 cursor-pointer"
                                                  />
                                                  <span
                                                    className="text-[10px] font-700 shrink-0"
                                                    style={{ color: br.color, fontFamily: "var(--font-jetbrains)" }}
                                                  >
                                                    {sub.wbsNumber}
                                                  </span>
                                                  <span className={`text-[11.5px] font-600 truncate ${sub.done ? "line-through opacity-60" : ""}`}>
                                                    {sub.text}
                                                  </span>
                                                </div>
                                              </div>
                                            );
                                          })}
                                          {br.list.length === 0 && (
                                            <div className="relative pl-4 py-1">
                                              <div
                                                aria-hidden="true"
                                                className="absolute left-0 w-4 h-[2px]"
                                                style={{ top: SUB_LINE, background: `${br.color}55` }}
                                              />
                                              <div
                                                className="px-2.5 py-1.5 border border-dashed text-[11px] text-center"
                                                style={{
                                                  width: "160px",
                                                  borderColor: isDropHover ? br.color : "var(--border)",
                                                  color: isDropHover ? br.color : "var(--muted-foreground)",
                                                  borderRadius: "8px",
                                                }}
                                              >
                                                {isDropHover ? `${br.label}로 이동` : "항목 없음"}
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })()}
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
          className="inline-flex items-start pl-6 md:pl-10"
          style={{
            paddingTop: `${canvasPaddingTop}px`,
            paddingRight: `${canvasPaddingRight}px`,
            paddingBottom: `${canvasPaddingBottom}px`,
          }}
        >
          {/* Root Node (Left) + All Tasks Dropdown Directly Below Root */}
          <div className="relative flex items-start shrink-0" style={{ zIndex: rootListOpen ? 45 : 20 }}>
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

            {/* Horizontal Stem from Root (첫 가지와 같은 높이) */}
            <div
              className="w-10 h-[2px] shrink-0"
              style={{ marginTop: NODE_LINE, background: selectedFilterMeta?.color ?? "rgba(69, 75, 110, 0.48)" }}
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
                const branchStatus = groupBy === "status" ? statusFromGroupId(group.id) : null;
                const isBranchDropTarget =
                  branchStatus !== null &&
                  wbsDragging !== null &&
                  wbsHoverStatus === branchStatus &&
                  wbsDragging.fromStatus !== branchStatus;

                return (
                  <div
                    key={group.id}
                    ref={(el) => {
                      branchRefs.current[group.id] = el;
                    }}
                    data-drop-status={branchStatus ?? undefined}
                    className="relative flex items-start pl-8 py-2 transition-opacity duration-200"
                    style={{
                      zIndex: isSelected ? 30 : 10,
                      opacity: isDimmed && !isBranchDropTarget ? 0.55 : 1,
                    }}
                  >
                    {/* Vertical Spine Segments */}
                    {!isOnly && !isFirst && (
                      <div
                        aria-hidden="true"
                        className="absolute left-0 top-0 w-[2px]"
                        style={{ height: NODE_LINE + 2, background: "rgba(69, 75, 110, 0.48)" }}
                      />
                    )}
                    {!isOnly && !isLast && (
                      <div
                        aria-hidden="true"
                        className="absolute left-0 bottom-0 w-[2px]"
                        style={{ top: NODE_LINE, background: "rgba(69, 75, 110, 0.48)" }}
                      />
                    )}

                    {/* Horizontal Elbow Stub to Branch Node */}
                    <div
                      aria-hidden="true"
                      className="absolute left-0 h-[2px] w-8"
                      style={{
                        top: NODE_LINE,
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
                          background: isBranchDropTarget ? `${group.color}16` : "var(--surface-opaque)",
                          border: isBranchDropTarget
                            ? `2px dashed ${group.color}`
                            : isSelected
                              ? `2px solid ${group.color}`
                              : "1.5px solid var(--border)",
                          borderRadius: "10px",
                          boxShadow: isSelected || isBranchDropTarget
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

                      {/* Per-Branch Quick Add (원래 목록이 있던 가지 하단 위치) */}
                      {isSelected && onAddTask && (
                        <div className="absolute left-0 top-[calc(100%+6px)] z-45">
                          {!branchAddOpen ? (
                            <button
                              type="button"
                              onClick={() => openBranchQuickAdd(group)}
                              className="px-3 py-1.5 text-[11px] font-700 border transition-all cursor-pointer hover:brightness-95 flex items-center gap-1.5"
                              style={{
                                background: "var(--surface-opaque)",
                                borderColor: `${group.color}66`,
                                color: group.color,
                                borderRadius: "10px",
                                boxShadow: "0 4px 12px rgba(15,18,53,0.12)",
                              }}
                            >
                              <span>+</span>
                              <span>"{group.title}"에 새 일정 추가</span>
                            </button>
                          ) : (
                            <div
                              className="p-3 border flex flex-col gap-2"
                              style={{
                                width: "268px",
                                background: "var(--surface-opaque)",
                                borderColor: group.color,
                                borderWidth: "1.5px",
                                borderRadius: "12px",
                                boxShadow: "0 14px 32px rgba(15, 18, 53, 0.24)",
                                animation: "fadeSlideIn 0.14s ease-out",
                              }}
                            >
                              <div className="flex items-center justify-between text-[11px] font-700">
                                <span style={{ color: group.color }}>+ "{group.title}" 새 일정</span>
                                <button
                                  type="button"
                                  onClick={() => setBranchAddOpen(false)}
                                  aria-label="닫기"
                                  className="px-1 hover:opacity-75"
                                  style={{ color: "var(--muted-foreground)" }}
                                >
                                  ✕
                                </button>
                              </div>

                              {/* Title */}
                              <input
                                autoFocus
                                value={quickTitle}
                                maxLength={200}
                                onChange={(e) => setQuickTitle(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void submitBranchQuickAdd(group)}
                                placeholder="과제 이름"
                                className="w-full text-xs px-2.5 py-1.5 border outline-none"
                                style={{ borderColor: "var(--border)", borderRadius: "8px", background: "var(--background)" }}
                              />

                              {/* Period (Start ~ Due) */}
                              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
                                <input
                                  type="date"
                                  value={quickStart}
                                  max={quickDue || undefined}
                                  onChange={(e) => setQuickStart(e.target.value)}
                                  aria-label="시작일"
                                  className="w-full text-[11px] px-1.5 py-1 border outline-none"
                                  style={{ borderColor: "var(--border)", borderRadius: "7px", background: "var(--background)", fontFamily: "var(--font-jetbrains)" }}
                                />
                                <span className="text-[10px]" style={{ color: "var(--muted-foreground)" }}>~</span>
                                <input
                                  type="date"
                                  value={quickDue}
                                  min={quickStart || undefined}
                                  onChange={(e) => setQuickDue(e.target.value)}
                                  aria-label="마감일"
                                  className="w-full text-[11px] px-1.5 py-1 border outline-none"
                                  style={{ borderColor: "var(--border)", borderRadius: "7px", background: "var(--background)", fontFamily: "var(--font-jetbrains)" }}
                                />
                              </div>

                              {/* Status (shown when NOT in 상태별) */}
                              {groupBy !== "status" && (
                                <div className="grid grid-cols-4 gap-1">
                                  {STATUS_ORDER.map((st) => (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={() => setQuickStatus(st)}
                                      className="text-[10.5px] font-600 py-1 border transition-all cursor-pointer"
                                      style={{
                                        borderRadius: "7px",
                                        borderColor: quickStatus === st ? STATUS_META[st].color : "var(--border)",
                                        background: quickStatus === st ? STATUS_META[st].bg : "var(--background)",
                                        color: quickStatus === st ? STATUS_META[st].text : "var(--muted-foreground)",
                                      }}
                                    >
                                      {STATUS_META[st].label}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Tag (shown when NOT in 태그별) */}
                              {groupBy !== "tag" && (
                                <div>
                                  <input
                                    value={quickTag}
                                    maxLength={30}
                                    onChange={(e) => setQuickTag(e.target.value)}
                                    placeholder="태그 입력 (선택)"
                                    list="wbs-existing-tags"
                                    className="w-full text-[11px] px-2.5 py-1 border outline-none"
                                    style={{ borderColor: "var(--border)", borderRadius: "7px", background: "var(--background)" }}
                                  />
                                  {existingTags.length > 0 && (
                                    <datalist id="wbs-existing-tags">
                                      {existingTags.map((t) => (
                                        <option key={t} value={t} />
                                      ))}
                                    </datalist>
                                  )}
                                </div>
                              )}

                              {/* Assignees (shown when NOT in 담당자별) */}
                              {groupBy !== "assignee" && members.length > 0 && (
                                <div
                                  className="flex flex-wrap gap-1 max-h-20 overflow-y-auto p-1.5 border scrollbar-dark"
                                  style={{ borderColor: "var(--border)", borderRadius: "7px", background: "var(--background)" }}
                                >
                                  {members.map((m) => {
                                    const checked = quickAssignees.includes(m.id);
                                    return (
                                      <button
                                        key={m.id}
                                        type="button"
                                        onClick={() =>
                                          setQuickAssignees((prev) =>
                                            prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                                          )
                                        }
                                        className="text-[10.5px] font-600 px-2 py-0.5 rounded-full border cursor-pointer transition-all"
                                        style={{
                                          borderColor: checked ? m.color : "var(--border)",
                                          background: checked ? `${m.color}20` : "transparent",
                                          color: checked ? "var(--foreground)" : "var(--muted-foreground)",
                                        }}
                                      >
                                        {m.name}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}

                              <div className="flex gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  disabled={!quickTitle.trim() || (groupBy !== "assignee" && quickAssignees.length === 0) || quickSubmitting}
                                  onClick={() => void submitBranchQuickAdd(group)}
                                  className="flex-1 py-1.5 text-[11px] font-700 text-white disabled:opacity-45 cursor-pointer"
                                  style={{ background: group.color, borderRadius: "8px" }}
                                >
                                  {quickSubmitting ? "추가 중…" : "추가"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBranchAddOpen(false)}
                                  className="px-2.5 py-1.5 text-[11px] font-600 border"
                                  style={{ borderColor: "var(--border)", borderRadius: "8px" }}
                                >
                                  취소
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Right-Side Staggered Status Tree Branches */}
                      {isSelected && selectedLanes.length > 0 && (
                        <>
                          <div
                            aria-hidden="true"
                            className="absolute left-full w-9 h-[2px] z-30"
                            style={{ top: NODE_LINE - 8, background: group.color }}
                          />
                          <div
                            className="absolute left-[calc(100%+36px)] z-40"
                            style={{ top: -8, animation: "fadeSlideIn 0.16s ease-out" }}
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
      {/* 4-Stage Drop Dock (appears while dragging a WBS task card so any status is always reachable) */}
      {wbsDragging && (
        <div
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[90] flex items-center gap-2 px-3 py-2.5 border"
          style={{
            background: "var(--surface-opaque)",
            borderColor: "var(--border)",
            borderRadius: "16px",
            boxShadow: "0 16px 40px rgba(15, 18, 53, 0.28)",
          }}
        >
          <span className="text-[11px] font-700 px-1.5" style={{ color: "var(--muted-foreground)" }}>
            상태 이동:
          </span>
          {STATUS_ORDER.map((st) => {
            const meta = STATUS_META[st];
            const isCurrent = wbsDragging.fromStatus === st;
            const isHover = wbsHoverStatus === st && !isCurrent;
            return (
              <div
                key={st}
                data-drop-status={st}
                className="px-3.5 py-2 text-xs font-700 transition-all select-none"
                style={{
                  borderRadius: "10px",
                  background: isHover ? meta.color : meta.bg,
                  color: isHover ? "#fff" : meta.text,
                  border: isHover ? `2px solid ${meta.color}` : "2px dashed transparent",
                  opacity: isCurrent ? 0.45 : 1,
                  transform: isHover ? "scale(1.06)" : undefined,
                }}
              >
                {meta.label}
              </div>
            );
          })}
        </div>
      )}

      {/* Floating Ghost Card While Dragging */}
      {wbsDragging && (
        <div
          className="fixed z-[95] pointer-events-none px-3.5 py-2 border flex items-center gap-2"
          style={{
            left: `${wbsDragging.x + 14}px`,
            top: `${wbsDragging.y + 14}px`,
            maxWidth: "260px",
            background: "var(--surface-opaque)",
            borderColor: "var(--primary)",
            borderWidth: "2px",
            borderRadius: "10px",
            boxShadow: "0 16px 36px rgba(15, 18, 53, 0.28)",
            transform: "scale(1.03) rotate(1deg)",
          }}
        >
          <span className="text-xs font-700 truncate">{wbsDragging.title}</span>
          {wbsHoverStatus && wbsHoverStatus !== wbsDragging.fromStatus && (
            <span
              className="text-[10px] font-800 px-2 py-0.5 rounded-full text-white shrink-0"
              style={{ background: STATUS_META[wbsHoverStatus].color }}
            >
              → {STATUS_META[wbsHoverStatus].label}
            </span>
          )}
        </div>
      )}
      {/* Floating Ghost Card While Dragging a Checklist Item */}
      {draggingCheck && (
        <div
          className="fixed z-[96] pointer-events-none px-3 py-1.5 border flex items-center gap-2"
          style={{
            left: `${draggingCheck.x + 14}px`,
            top: `${draggingCheck.y + 14}px`,
            maxWidth: "240px",
            background: "var(--surface-opaque)",
            borderColor: hoverCheckTarget === "done" ? "#5b9a74" : "#3b69b8",
            borderWidth: "2px",
            borderRadius: "9px",
            boxShadow: "0 14px 32px rgba(15, 18, 53, 0.26)",
            transform: "scale(1.03) rotate(1deg)",
          }}
        >
          <span className="text-xs font-700 truncate">{draggingCheck.text}</span>
          {hoverCheckTarget && (hoverCheckTarget === "done") !== draggingCheck.fromDone && (
            <span
              className="text-[10px] font-800 px-2 py-0.5 rounded-full text-white shrink-0"
              style={{ background: hoverCheckTarget === "done" ? "#5b9a74" : "#3b69b8" }}
            >
              → {hoverCheckTarget === "done" ? "완료" : "진행 중"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
