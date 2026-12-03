import { useMemo, useState } from "react";
import type { Folder, WorkspaceFile } from "../api/types";

const TYPE_STYLE: Record<WorkspaceFile["type"], { label: string; bg: string; color: string }> = {
  pdf: { label: "PDF", bg: "rgba(201, 98, 91, 0.14)", color: "#8f3a35" },
  doc: { label: "DOC", bg: "rgba(59, 105, 184, 0.14)", color: "#2c5499" },
  ppt: { label: "PPT", bg: "rgba(217, 119, 54, 0.16)", color: "#9a4a16" },
  xls: { label: "XLS", bg: "rgba(91, 154, 116, 0.16)", color: "#2f6b4a" },
  img: { label: "IMG", bg: "rgba(123, 97, 184, 0.16)", color: "#5b3f99" },
  zip: { label: "ZIP", bg: "rgba(69, 75, 110, 0.14)", color: "#454b6e" },
};

export function getFolderPathLabel(folderId: number | null, folders: Folder[]): string {
  if (folderId === null) return "워크스페이스 (루트)";
  const map = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  let cur: number | null = folderId;
  let guard = 0;
  while (cur !== null && guard < 15) {
    const folder = map.get(cur);
    if (!folder) break;
    parts.unshift(folder.name);
    cur = folder.parentId;
    guard += 1;
  }
  return parts.length > 0 ? parts.join(" / ") : "워크스페이스 (루트)";
}

export default function WorkspaceFilePickerModal({
  folders,
  files,
  initialSelectedIds,
  onConfirm,
  onClose,
}: {
  folders: Folder[];
  files: WorkspaceFile[];
  initialSelectedIds: number[];
  onConfirm: (fileIds: number[]) => void;
  onClose: () => void;
}) {
  const [currentFolderId, setCurrentFolderId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>(initialSelectedIds);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const breadcrumbs = useMemo(() => {
    const trail: { id: number | null; name: string }[] = [];
    let cur = currentFolderId;
    let guard = 0;
    while (cur !== null && guard < 15) {
      const f = folderMap.get(cur);
      if (!f) break;
      trail.unshift({ id: f.id, name: f.name });
      cur = f.parentId;
      guard += 1;
    }
    return [{ id: null, name: "워크스페이스" }, ...trail];
  }, [currentFolderId, folderMap]);

  const trimmed = search.trim().toLowerCase();

  const visibleFolders = useMemo(() => {
    if (trimmed) return [];
    return folders.filter((f) => f.parentId === currentFolderId);
  }, [folders, currentFolderId, trimmed]);

  const visibleFiles = useMemo(() => {
    if (trimmed) {
      return files.filter(
        (f) =>
          f.name.toLowerCase().includes(trimmed) ||
          getFolderPathLabel(f.folderId, folders).toLowerCase().includes(trimmed)
      );
    }
    return files.filter((f) => f.folderId === currentFolderId);
  }, [files, folders, currentFolderId, trimmed]);

  function countItemsInFolder(folderId: number): number {
    return (
      files.filter((f) => f.folderId === folderId).length +
      folders.filter((f) => f.parentId === folderId).length
    );
  }

  function toggleFile(fileId: number) {
    setSelectedIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: "rgba(15, 23, 42, 0.52)" }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="워크스페이스 파일 선택"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl flex flex-col overflow-hidden border"
        style={{
          maxHeight: "82vh",
          background: "var(--surface-opaque)",
          borderColor: "var(--border)",
          borderRadius: "16px",
          boxShadow: "0 20px 50px rgba(15, 18, 53, 0.28)",
          animation: "fadeSlideIn 0.16s ease-out",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: "var(--border)", background: "rgba(15,18,53,0.025)" }}
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-700">워크스페이스 파일 연결</span>
            <span
              className="text-[11px] font-700 px-2 py-0.5 rounded-full"
              style={{
                background: "var(--muted)",
                color: "var(--primary-text)",
                fontFamily: "var(--font-jetbrains)",
              }}
            >
              {selectedIds.length}개 선택
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="text-sm px-2 py-1 rounded hover:bg-[var(--muted)]"
            style={{ color: "var(--muted-foreground)" }}
          >
            ✕
          </button>
        </div>

        {/* Search + Breadcrumbs */}
        <div className="px-4 py-3 border-b flex flex-col gap-2" style={{ borderColor: "var(--border)" }}>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="파일명 또는 폴더 경로 검색..."
            className="w-full text-xs px-3 py-2 border outline-none"
            style={{
              borderColor: "var(--border)",
              borderRadius: "10px",
              background: "var(--background)",
            }}
          />
          {!trimmed && (
            <div className="flex items-center gap-1 flex-wrap text-xs">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <div key={String(crumb.id ?? "root")} className="flex items-center gap-1">
                    {idx > 0 && <span style={{ color: "var(--muted-foreground)" }}>›</span>}
                    <button
                      type="button"
                      disabled={isLast}
                      onClick={() => setCurrentFolderId(crumb.id)}
                      className={`px-1.5 py-0.5 rounded transition-colors ${isLast ? "font-700" : "hover:bg-[var(--muted)] cursor-pointer"}`}
                      style={{ color: isLast ? "var(--foreground)" : "var(--muted-foreground)" }}
                    >
                      {crumb.name}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Explorer Body */}
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-1.5 scrollbar-dark">
          {/* Subfolders */}
          {visibleFolders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              onClick={() => setCurrentFolderId(folder.id)}
              className="w-full text-left px-3 py-2.5 border transition-colors hover:bg-[var(--muted)] flex items-center justify-between gap-2 cursor-pointer"
              style={{
                borderColor: "var(--border)",
                borderRadius: "10px",
                background: "var(--card)",
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0"
                  style={{ background: `${folder.color || "#3b69b8"}20`, color: folder.color || "#3b69b8" }}
                >
                  📁
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-700 truncate">{folder.name}</div>
                  <div className="text-[10.5px]" style={{ color: "var(--muted-foreground)" }}>
                    항목 {countItemsInFolder(folder.id)}개
                  </div>
                </div>
              </div>
              <span className="text-xs font-700 shrink-0" style={{ color: "var(--muted-foreground)" }}>
                열기 ›
              </span>
            </button>
          ))}

          {/* Files with Checkboxes */}
          {visibleFiles.map((file) => {
            const checked = selectedIds.includes(file.id);
            const badge = TYPE_STYLE[file.type] ?? TYPE_STYLE.doc;
            return (
              <label
                key={file.id}
                className="w-full px-3 py-2.5 border transition-all cursor-pointer flex items-center gap-3 hover:brightness-98"
                style={{
                  borderColor: checked ? "var(--primary)" : "var(--border)",
                  background: checked ? "rgba(59, 105, 184, 0.08)" : "var(--card)",
                  borderRadius: "10px",
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleFile(file.id)}
                  className="w-4 h-4 accent-[var(--primary)] shrink-0 cursor-pointer"
                />
                <span
                  className="text-[10px] font-800 px-1.5 py-0.5 rounded shrink-0"
                  style={{ background: badge.bg, color: badge.color, fontFamily: "var(--font-jetbrains)" }}
                >
                  {badge.label}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-600 truncate">{file.name}</div>
                  <div className="text-[10.5px] truncate" style={{ color: "var(--muted-foreground)" }}>
                    {trimmed ? `${getFolderPathLabel(file.folderId, folders)} · ` : ""}
                    {file.uploader} · {file.date} · {file.size}
                  </div>
                </div>
              </label>
            );
          })}

          {visibleFolders.length === 0 && visibleFiles.length === 0 && (
            <div className="py-10 text-center text-xs" style={{ color: "var(--muted-foreground)" }}>
              {trimmed
                ? "검색과 일치하는 워크스페이스 파일이 없습니다."
                : "이 폴더에 파일이 없습니다."}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-4 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: "var(--border)", background: "rgba(15,18,53,0.02)" }}
        >
          <button
            type="button"
            onClick={() => setSelectedIds([])}
            disabled={selectedIds.length === 0}
            className="text-xs font-600 px-2.5 py-1.5 rounded transition-colors disabled:opacity-40 hover:bg-[var(--muted)]"
            style={{ color: "var(--muted-foreground)" }}
          >
            선택 해제
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="text-xs font-600 px-3.5 py-2 border transition-colors hover:bg-[var(--muted)]"
              style={{
                borderColor: "var(--border)",
                borderRadius: "10px",
                color: "var(--foreground)",
              }}
            >
              취소
            </button>
            <button
              type="button"
              onClick={() => onConfirm(selectedIds)}
              className="text-xs font-700 px-4 py-2 text-white transition-all hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--primary)",
                borderRadius: "10px",
                boxShadow: "0 4px 12px var(--primary-glow)",
              }}
            >
              완료 ({selectedIds.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
