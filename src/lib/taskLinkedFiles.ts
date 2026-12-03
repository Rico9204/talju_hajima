const STORAGE_PREFIX = "collabpeer.task-linked-files.";

type TaskFileMap = Record<string, number[]>;

function loadMap(projectId: string): TaskFileMap {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as TaskFileMap) : {};
  } catch {
    return {};
  }
}

function saveMap(projectId: string, map: TaskFileMap): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(map));
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

export function getLinkedFileIds(projectId: string, taskId: number): number[] {
  const map = loadMap(projectId);
  const list = map[String(taskId)];
  return Array.isArray(list) ? list.filter((id): id is number => typeof id === "number") : [];
}

export function setLinkedFileIds(projectId: string, taskId: number, fileIds: number[]): number[] {
  const unique = Array.from(new Set(fileIds));
  const map = loadMap(projectId);
  if (unique.length === 0) {
    delete map[String(taskId)];
  } else {
    map[String(taskId)] = unique;
  }
  saveMap(projectId, map);
  return unique;
}
