const STORAGE_PREFIX = "collabpeer.task-start-dates.";

type TaskStartDateMap = Record<string, string>;

function loadMap(projectId: string): TaskStartDateMap {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as TaskStartDateMap) : {};
  } catch {
    return {};
  }
}

function saveMap(projectId: string, map: TaskStartDateMap): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(map));
  } catch {
    /* ignore storage errors */
  }
}

export function getTaskStartDate(projectId: string, taskId: number): string | null {
  const map = loadMap(projectId);
  const val = map[String(taskId)];
  return typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : null;
}

export function setTaskStartDate(projectId: string, taskId: number, startDate: string | null): void {
  const map = loadMap(projectId);
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    map[String(taskId)] = startDate;
  } else {
    delete map[String(taskId)];
  }
  saveMap(projectId, map);
}
