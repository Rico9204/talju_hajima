import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useProject, type WorkspaceFile } from "../context/ProjectContext";
import { joinCollabPresence, type CollabEditor, type CollabMode, type CollabPresence } from "../lib/collab";
import { collabImageName, type CollabImageStore } from "../lib/collabImages";
import { HWPX_MIME, isHwpxName } from "../lib/hwpx";
import { isRichDocName, RICH_DOC_MIME } from "../lib/richDoc";
import { isSlidesName, SLIDES_MIME } from "../lib/slidesDoc";
import { MAX_SEARCH_TEXT } from "../lib/workspaceSearch";
import { isCodeFile } from "../lib/workspaceFiles";
import OfficeEditorModal, { isOfficeEditable, officeEditorEnabled } from "./OfficeEditorModal";
import QuickEditModal from "./QuickEditModal";
import { isPresentationFile } from "./PresentationModal";

const DocEditorModal = lazy(() => import("./DocEditorModal"));
const SlidesEditorModal = lazy(() => import("./SlidesEditorModal"));
const HwpxEditorModal = lazy(() => import("./HwpxEditorModal"));
const PresentationModal = lazy(() => import("./PresentationModal"));

type CollabFileKind = "doc" | "slides";
const COLLAB_META: Record<CollabFileKind, { mime: string; label: string }> = {
  doc: { mime: RICH_DOC_MIME, label: "문서" },
  slides: { mime: SLIDES_MIME, label: "슬라이드" },
};

function collabKindOf(name: string): CollabFileKind | null {
  if (isRichDocName(name)) return "doc";
  if (isSlidesName(name)) return "slides";
  return null;
}

function isTextEditableName(name: string, mime?: string): boolean {
  if (isCodeFile(name)) return true;
  if (mime && (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml")) return true;
  return /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|log|ini|env)$/i.test(name);
}

export default function TaskFileEditorHost({
  file,
  locked,
  onClose,
}: {
  file: WorkspaceFile | null;
  locked: boolean;
  onClose: () => void;
}) {
  const { project, currentMember, files, downloadFileVersion, uploadWorkspaceFile } = useProject();
  const [editors, setEditors] = useState<CollabEditor[]>([]);
  const presenceRef = useRef<CollabPresence | null>(null);
  const [presenceReady, setPresenceReady] = useState(false);

  const [officeEditing, setOfficeEditing] = useState<{ id: number; name: string } | null>(null);
  const [textEditing, setTextEditing] = useState<{ fileId: number; room: number; mode: CollabMode; initialText: string } | null>(null);
  const [docEditing, setDocEditing] = useState<{ kind: CollabFileKind; fileId: number; room: number; mode: CollabMode; bytes: Uint8Array } | null>(null);
  const [hwpxEditing, setHwpxEditing] = useState<{ fileId: number; room: number; mode: CollabMode; bytes: Uint8Array } | null>(null);
  const [presenting, setPresenting] = useState<WorkspaceFile | null>(null);
  const [preview, setPreview] = useState<{ name: string; url: string; mime: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Join collab presence only while a file editor is open
  useEffect(() => {
    if (!file || !currentMember) {
      presenceRef.current?.leave();
      presenceRef.current = null;
      setEditors([]);
      setPresenceReady(false);
      return;
    }
    const memberId = String(currentMember.id ?? (currentMember as unknown as { userId?: string }).userId ?? "1");
    const memberName = currentMember.name ?? "나";
    const presence = joinCollabPresence(project.id, { id: memberId, name: memberName }, setEditors);
    presenceRef.current = presence;
    setPresenceReady(true);
    return () => {
      presence.leave();
      presenceRef.current = null;
      setEditors([]);
      setPresenceReady(false);
    };
  }, [file?.id, project.id, currentMember?.id, currentMember?.name]);

  // Revoke preview blob URL on cleanup
  useEffect(() => {
    return () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  // Load and open the appropriate built-in editor whenever `file` changes
  useEffect(() => {
    setOfficeEditing(null);
    setTextEditing(null);
    setDocEditing(null);
    setHwpxEditing(null);
    setPresenting(null);
    setPreview(null);
    setError(null);

    if (!file) return;

    let cancelled = false;
    async function openFile(target: WorkspaceFile) {
      setLoading(true);
      try {
        const base = target.versions.find((v) => v.current) ?? target.versions[0];
        if (!base) throw new Error("열 수 있는 파일 버전을 찾지 못했습니다.");
        const fileName = base.originalName ?? target.name;

        const kind = collabKindOf(fileName);
        if (kind) {
          const blob = await downloadFileVersion(base.id);
          if (cancelled) return;
          setDocEditing({ kind, fileId: target.id, room: base.id, mode: "main", bytes: new Uint8Array(await blob.arrayBuffer()) });
          return;
        }

        if (isHwpxName(fileName)) {
          const blob = await downloadFileVersion(base.id);
          if (cancelled) return;
          setHwpxEditing({ fileId: target.id, room: base.id, mode: "main", bytes: new Uint8Array(await blob.arrayBuffer()) });
          return;
        }

        if (isOfficeEditable(fileName)) {
          const enabled = await officeEditorEnabled().catch(() => false);
          if (cancelled) return;
          if (enabled) {
            setOfficeEditing({ id: target.id, name: target.name });
            return;
          }
        }

        if (isTextEditableName(fileName, base.mimeType)) {
          const blob = await downloadFileVersion(base.id);
          if (cancelled) return;
          setTextEditing({ fileId: target.id, room: base.id, mode: "main", initialText: await blob.text() });
          return;
        }

        if (isPresentationFile(fileName)) {
          setPresenting(target);
          return;
        }

        // Inline preview fallback (images, PDF, etc.) without leaving Task Board
        const blob = await downloadFileVersion(base.id);
        if (cancelled) return;
        const mime = base.mimeType || blob.type || "";
        const typed = mime ? new Blob([blob], { type: mime }) : blob;
        const url = URL.createObjectURL(typed);
        setPreview({ name: fileName, url, mime });
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "파일을 열지 못했습니다.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void openFile(file);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id]);

  if (!file) return null;

  const liveFile = files.find((f) => f.id === file.id) ?? file;

  async function saveQuickEdit(f: WorkspaceFile, room: number, text: string, baseVersionId: number, auto: boolean): Promise<number> {
    const base = f.versions.find((v) => v.id === room);
    const result = await uploadWorkspaceFile({
      file: new File([text], base?.originalName ?? f.name, { type: base?.mimeType ?? "text/plain" }),
      fileId: f.id,
      folderId: f.folderId,
      baseVersionId,
      note: auto ? "바로 수정 자동 저장" : "바로 수정으로 저장",
      tags: f.tags,
    });
    return result.versionId;
  }

  async function saveCollabFile(kind: CollabFileKind, f: WorkspaceFile, bytes: Uint8Array, text: string, baseVersionId: number, auto: boolean): Promise<number> {
    const { mime, label } = COLLAB_META[kind];
    const result = await uploadWorkspaceFile({
      file: new File([new Uint8Array(bytes)], f.name, { type: mime }),
      fileId: f.id,
      folderId: f.folderId,
      baseVersionId,
      note: auto ? `${label} 자동 저장` : `${label} 저장`,
      tags: f.tags,
      extractedText: { text: text.slice(0, MAX_SEARCH_TEXT), status: text.length > MAX_SEARCH_TEXT ? "partial" : "ready" },
    });
    return result.versionId;
  }

  async function saveHwpxCollab(f: WorkspaceFile, bytes: Uint8Array, text: string, baseVersionId: number, auto: boolean): Promise<number> {
    const result = await uploadWorkspaceFile({
      file: new File([new Uint8Array(bytes)], f.name, { type: HWPX_MIME }),
      fileId: f.id,
      folderId: f.folderId,
      baseVersionId,
      note: auto ? "한글 문서 자동 저장" : "한글 문서 수정",
      tags: f.tags,
      extractedText: { text: text.slice(0, MAX_SEARCH_TEXT), status: text.length > MAX_SEARCH_TEXT ? "partial" : "ready" },
    });
    return result.versionId;
  }

  function collabImages(kind: CollabFileKind, f: WorkspaceFile): CollabImageStore {
    const { label } = COLLAB_META[kind];
    return {
      upload: async (image) => {
        const result = await uploadWorkspaceFile({
          file: new File([image], collabImageName(f.name, image), { type: image.type }),
          folderId: f.folderId,
          note: `${f.name}에 넣은 이미지`,
          tags: [`${label} 이미지`],
        });
        return result.versionId;
      },
      load: downloadFileVersion,
    };
  }

  return (
    <>
      {loading && (
        <div
          role="status"
          className="fixed inset-0 z-[80] flex items-center justify-center text-sm"
          style={{ background: "rgba(15,18,53,0.48)", color: "#fff" }}
        >
          편집기를 불러오는 중…
        </div>
      )}

      {error && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          style={{ background: "rgba(15, 23, 42, 0.52)" }}
          onClick={onClose}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm p-5 border text-center"
            style={{
              background: "var(--surface-opaque)",
              borderColor: "var(--border)",
              borderRadius: "14px",
              boxShadow: "0 18px 40px rgba(15,18,53,0.28)",
            }}
          >
            <div className="text-sm font-700 mb-2">파일을 열 수 없습니다</div>
            <div className="text-xs mb-4" style={{ color: "var(--muted-foreground)" }}>{error}</div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-700 text-white cursor-pointer"
              style={{ background: "var(--primary)", borderRadius: "10px" }}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {officeEditing && (
        <OfficeEditorModal
          fileId={officeEditing.id}
          fileName={officeEditing.name}
          readOnly={locked}
          presence={presenceRef.current}
          editors={editors}
          onClose={onClose}
        />
      )}

      {textEditing && presenceReady && presenceRef.current && (
        <QuickEditModal
          key={`${textEditing.fileId}:${textEditing.room}:${textEditing.mode}`}
          projectId={project.id}
          file={liveFile}
          room={textEditing.room}
          mode={textEditing.mode}
          initialText={textEditing.initialText}
          presence={presenceRef.current}
          editors={editors}
          save={(text, base, auto) => saveQuickEdit(liveFile, textEditing.room, text, base, auto)}
          onClose={onClose}
        />
      )}

      {docEditing && presenceReady && presenceRef.current && (
        <Suspense
          fallback={
            <div role="status" className="fixed inset-0 z-[80] flex items-center justify-center text-sm" style={{ background: "rgba(15,18,53,0.48)", color: "#fff" }}>
              편집기를 불러오는 중…
            </div>
          }
        >
          {(() => {
            const Editor = docEditing.kind === "doc" ? DocEditorModal : SlidesEditorModal;
            return (
              <Editor
                key={`${docEditing.fileId}:${docEditing.room}:${docEditing.mode}`}
                projectId={project.id}
                file={liveFile}
                room={docEditing.room}
                mode={docEditing.mode}
                initialBytes={docEditing.bytes}
                presence={presenceRef.current}
                editors={editors}
                save={(bytes, text, base, auto) => saveCollabFile(docEditing.kind, liveFile, bytes, text, base, auto)}
                images={collabImages(docEditing.kind, liveFile)}
                onClose={onClose}
              />
            );
          })()}
        </Suspense>
      )}

      {hwpxEditing && presenceReady && presenceRef.current && (
        <Suspense
          fallback={
            <div role="status" className="fixed inset-0 z-[80] flex items-center justify-center text-sm" style={{ background: "rgba(15,18,53,0.48)", color: "#fff" }}>
              한글 편집기를 불러오는 중…
            </div>
          }
        >
          <HwpxEditorModal
            key={`${hwpxEditing.fileId}:${hwpxEditing.room}:${hwpxEditing.mode}`}
            projectId={project.id}
            file={liveFile}
            room={hwpxEditing.room}
            mode={hwpxEditing.mode}
            rawHwpxBytes={hwpxEditing.bytes}
            presence={presenceRef.current}
            editors={editors}
            save={(bytes, text, base, auto) => saveHwpxCollab(liveFile, bytes, text, base, auto)}
            onClose={onClose}
          />
        </Suspense>
      )}

      {presenting && (
        <Suspense fallback={null}>
          <PresentationModal file={presenting} onClose={onClose} />
        </Suspense>
      )}

      {preview && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          style={{ background: "rgba(15, 23, 42, 0.58)" }}
          onClick={onClose}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl border overflow-hidden flex flex-col"
            style={{
              height: "84vh",
              background: "var(--surface-opaque)",
              borderColor: "var(--border)",
              borderRadius: "16px",
              boxShadow: "0 20px 50px rgba(15, 18, 53, 0.3)",
            }}
          >
            <div
              className="flex items-center justify-between px-4 py-3 border-b"
              style={{ borderColor: "var(--border)", background: "rgba(15,18,53,0.025)" }}
            >
              <span className="text-sm font-700 truncate">{preview.name}</span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={preview.url}
                  download={preview.name}
                  className="text-xs font-700 px-3 py-1.5 border hover:bg-[var(--muted)]"
                  style={{ borderColor: "var(--border)", borderRadius: "8px" }}
                >
                  다운로드
                </a>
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
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center p-4" style={{ background: "var(--background)" }}>
              {preview.mime.startsWith("image/") ? (
                <img src={preview.url} alt={preview.name} className="max-w-full max-h-full object-contain rounded-lg" />
              ) : preview.mime === "application/pdf" ? (
                <iframe src={preview.url} title={preview.name} className="w-full h-full border-0 rounded-lg" />
              ) : (
                <div className="text-center">
                  <div className="text-sm font-600 mb-2">이 파일 형식은 인앱 편집기를 지원하지 않습니다.</div>
                  <div className="text-xs mb-4" style={{ color: "var(--muted-foreground)" }}>
                    상단의 다운로드 버튼으로 파일을 받아 확인해 주세요.
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
