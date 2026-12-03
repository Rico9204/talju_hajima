import type { Member, Task, TaskStatus } from "../../api/types";
import { getTaskStartDate } from "../../lib/taskStartDates";

export type WbsViewMode = "tree" | "timeline";
export type WbsGroupBy = "tag" | "status" | "assignee";

export interface WbsSubItem {
  wbsNumber: string;
  id: number;
  text: string;
  done: boolean;
}

export interface WbsAssignee {
  id: string;
  name: string;
  color: string;
}

export interface WbsNearestDeadline {
  taskId: number;
  title: string;
  dueDate: string;
  daysRemaining: number;
}

export interface WbsTaskItem {
  wbsNumber: string;
  task: Task;
  ownerName: string;
  ownerColor: string;
  assignees: WbsAssignee[];
  startDate: string | null;
  dueDate: string | null;
  durationDays: number | null;
  daysRemaining: number | null;
  progress: number;
  subItems: WbsSubItem[];
}

export interface WbsGroup {
  id: string;
  wbsNumber: string;
  title: string;
  color: string;
  items: WbsTaskItem[];
  progress: number;
  nearestDeadline: WbsNearestDeadline | null;
  startDate: string | null;
  dueDate: string | null;
  durationDays: number | null;
}

const GROUP_PALETTE = [
  "#3b69b8", // blue
  "#26b39d", // teal
  "#d97736", // orange
  "#7b61b8", // purple
  "#5b9a74", // green
  "#c9625b", // coral
  "#454b6e", // slate
];

const STATUS_META: { id: TaskStatus; label: string; color: string }[] = [
  { id: "todo", label: "예정", color: "#454b6e" },
  { id: "inprogress", label: "진행 중", color: "#3b69b8" },
  { id: "review", label: "검토 중", color: "#d69a4e" },
  { id: "done", label: "완료", color: "#5b9a74" },
];

export function extractIsoDate(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

export function parseDateOnly(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatShortDate(ymd: string | null): string {
  if (!ymd) return "-";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

export function diffDaysInclusive(startYmd: string, endYmd: string): number {
  const start = parseDateOnly(startYmd).getTime();
  const end = parseDateOnly(endYmd).getTime();
  const diff = Math.round((end - start) / 86400000);
  return Math.max(1, diff + 1);
}

export function computeDaysRemaining(dueYmd: string | null): number | null {
  if (!dueYmd) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = parseDateOnly(dueYmd).getTime();
  return Math.round((target - today) / 86400000);
}

export function formatDDay(daysRemaining: number | null): string {
  if (daysRemaining === null) return "미정";
  if (daysRemaining === 0) return "D-Day";
  if (daysRemaining > 0) return `D-${daysRemaining}`;
  return `D+${Math.abs(daysRemaining)}`;
}

export function findNearestDeadline(items: WbsTaskItem[]): WbsNearestDeadline | null {
  // Prefer incomplete tasks with a due date; fall back to all tasks with a due date
  const withDue = items.filter((i) => i.dueDate !== null && i.daysRemaining !== null);
  if (withDue.length === 0) return null;
  const activeWithDue = withDue.filter((i) => i.task.status !== "done");
  const pool = activeWithDue.length > 0 ? activeWithDue : withDue;

  // Pick the item with the smallest remaining time (earliest due date)
  let best = pool[0];
  for (let idx = 1; idx < pool.length; idx += 1) {
    const cur = pool[idx];
    if ((cur.daysRemaining ?? Infinity) < (best.daysRemaining ?? Infinity)) {
      best = cur;
    }
  }
  return {
    taskId: best.task.id,
    title: best.task.title,
    dueDate: best.dueDate!,
    daysRemaining: best.daysRemaining!,
  };
}

export function computeTaskProgress(task: Task): number {
  if (task.status === "done") return 100;
  if (task.checklist.length > 0) {
    const doneCount = task.checklist.filter((c) => c.done).length;
    return Math.round((doneCount / task.checklist.length) * 100);
  }
  switch (task.status) {
    case "todo":
      return 0;
    case "inprogress":
      return 50;
    case "review":
      return 80;
    default:
      return 0;
  }
}

export function resolveTaskDates(
  task: Task,
  projectId?: string
): { startDate: string | null; dueDate: string | null; durationDays: number | null } {
  const dueDate = extractIsoDate(task.due);
  const customStart = projectId ? getTaskStartDate(projectId, task.id) : null;
  const createdDate = customStart ?? extractIsoDate(task.createdAt);

  if (!dueDate && !createdDate) {
    return { startDate: null, dueDate: null, durationDays: null };
  }

  if (createdDate && dueDate) {
    const start = createdDate <= dueDate ? createdDate : dueDate;
    return {
      startDate: start,
      dueDate,
      durationDays: diffDaysInclusive(start, dueDate),
    };
  }

  const single = dueDate ?? createdDate!;
  return {
    startDate: single,
    dueDate: single,
    durationDays: 1,
  };
}

function buildTaskItem(task: Task, wbsNumber: string, members: Member[], projectId?: string): WbsTaskItem {
  const assignees: WbsAssignee[] = task.assigneeIds
    .map((id) => members.find((m) => m.id === id))
    .filter((m): m is Member => Boolean(m))
    .map((m) => ({ id: m.id, name: m.name, color: m.color }));
  const primaryMember = assignees[0];
  const ownerName = assignees.length > 0 ? assignees.map((a) => a.name).join(", ") : task.assignee || "미지정";
  const ownerColor = primaryMember?.color ?? "#454b6e";
  const { startDate, dueDate, durationDays } = resolveTaskDates(task, projectId);
  const daysRemaining = computeDaysRemaining(dueDate);
  const progress = computeTaskProgress(task);
  const subItems: WbsSubItem[] = task.checklist.map((item, idx) => ({
    wbsNumber: `${wbsNumber}.${idx + 1}`,
    id: item.id,
    text: item.text,
    done: item.done,
  }));

  return {
    wbsNumber,
    task,
    ownerName,
    ownerColor,
    assignees,
    startDate,
    dueDate,
    durationDays,
    daysRemaining,
    progress,
    subItems,
  };
}

function summarizeGroup(
  id: string,
  index: number,
  title: string,
  color: string,
  groupTasks: Task[],
  members: Member[],
  projectId?: string
): WbsGroup {
  const wbsNumber = String(index + 1);
  const items = groupTasks.map((task, i) => buildTaskItem(task, `${wbsNumber}.${i + 1}`, members, projectId));
  const progress = items.length > 0 ? Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length) : 0;
  const nearestDeadline = findNearestDeadline(items);

  const starts = items.map((i) => i.startDate).filter((d): d is string => Boolean(d)).sort();
  const dues = items.map((i) => i.dueDate).filter((d): d is string => Boolean(d)).sort();
  const startDate = starts[0] ?? null;
  const dueDate = dues[dues.length - 1] ?? null;
  const durationDays = startDate && dueDate ? diffDaysInclusive(startDate, dueDate) : null;

  return {
    id,
    wbsNumber,
    title,
    color,
    items,
    progress,
    nearestDeadline,
    startDate,
    dueDate,
    durationDays,
  };
}

export function buildWbsGroups(tasks: Task[], members: Member[], groupBy: WbsGroupBy, projectId?: string): WbsGroup[] {
  if (tasks.length === 0) return [];

  if (groupBy === "status") {
    return STATUS_META
      .map((meta) => ({
        meta,
        list: tasks.filter((t) => t.status === meta.id),
      }))
      .filter((entry) => entry.list.length > 0)
      .map((entry, idx) => summarizeGroup(`status-${entry.meta.id}`, idx, entry.meta.label, entry.meta.color, entry.list, members, projectId));
  }

  if (groupBy === "assignee") {
    const groups: { id: string; title: string; color: string; list: Task[] }[] = [];
    for (const member of members) {
      const list = tasks.filter((t) => t.assigneeIds.includes(member.id));
      if (list.length > 0) {
        groups.push({ id: `member-${member.id}`, title: member.name, color: member.color, list });
      }
    }
    const unassigned = tasks.filter((t) => t.assigneeIds.length === 0 || !t.assigneeIds.some((id) => members.some((m) => m.id === id)));
    if (unassigned.length > 0) {
      groups.push({ id: "member-unassigned", title: "미지정", color: "#64748b", list: unassigned });
    }
    return groups.map((g, idx) => summarizeGroup(g.id, idx, g.title, g.color, g.list, members, projectId));
  }

  // Default: group by first tag (단계/분류별)
  const tagMap = new Map<string, Task[]>();
  const untagged: Task[] = [];
  for (const task of tasks) {
    const primaryTag = task.tags[0]?.trim();
    if (primaryTag) {
      const list = tagMap.get(primaryTag);
      if (list) list.push(task);
      else tagMap.set(primaryTag, [task]);
    } else {
      untagged.push(task);
    }
  }

  const entries: { id: string; title: string; color: string; list: Task[] }[] = [];
  let colorIdx = 0;
  for (const [tag, list] of tagMap.entries()) {
    entries.push({
      id: `tag-${tag}`,
      title: tag,
      color: GROUP_PALETTE[colorIdx % GROUP_PALETTE.length],
      list,
    });
    colorIdx += 1;
  }
  if (untagged.length > 0) {
    entries.push({
      id: "tag-misc",
      title: tagMap.size > 0 ? "기타" : "전체 과제",
      color: GROUP_PALETTE[colorIdx % GROUP_PALETTE.length],
      list: untagged,
    });
  }
  return entries.map((e, idx) => summarizeGroup(e.id, idx, e.title, e.color, e.list, members, projectId));
}

export interface CalendarDayCell {
  day: number;
  ymd: string;
  isWeekend: boolean;
  isToday: boolean;
}

export function getMonthDays(year: number, monthIndex: number): CalendarDayCell[] {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const todayYmd = formatYmd(new Date());
  const result: CalendarDayCell[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, monthIndex, day);
    const ymd = formatYmd(date);
    const dow = date.getDay();
    result.push({
      day,
      ymd,
      isWeekend: dow === 0 || dow === 6,
      isToday: ymd === todayYmd,
    });
  }
  return result;
}
