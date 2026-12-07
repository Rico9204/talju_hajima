import { useCallback, useEffect, useState } from "react";
import { useOptionalProject } from "../context/ProjectContext";
import TeamChat from "./TeamChat";

export interface HwpxLocationSharePayload {
  nonce: string;
  pageNum: number;
  blockIdx: number;
  blockId: string;
  preview: string;
}

export function ChatBubbleHeaderIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8A2.5 2.5 0 0 1 17.5 16H9.2l-4.1 3.4a.6.6 0 0 1-.98-.46V16A2.5 2.5 0 0 1 4 13.5v-8Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="8.5" cy="9.5" r="1.1" fill="currentColor" />
      <circle cx="12" cy="9.5" r="1.1" fill="currentColor" />
      <circle cx="15.5" cy="9.5" r="1.1" fill="currentColor" />
    </svg>
  );
}

export default function HwpxChatSidebar({
  isOpen,
  onClose,
  fileName,
  pendingLocationShare,
  onConsumeLocationShare,
  onUnreadCountChange,
}: {
  isOpen: boolean;
  onClose: () => void;
  fileName?: string;
  pendingLocationShare: HwpxLocationSharePayload | null;
  onConsumeLocationShare: () => void;
  onUnreadCountChange?: (count: number) => void;
}) {
  const projectCtx = useOptionalProject();
  const [injectedDraft, setInjectedDraft] = useState<{ nonce: string; text: string } | null>(null);

  // 프로젝트 채팅의 읽지 않은 메시지 총합을 상단 '채팅' 버튼 뱃지에 동기화
  useEffect(() => {
    if (!projectCtx?.currentMember) {
      onUnreadCountChange?.(0);
      return;
    }
    const totalUnread = Object.values(projectCtx.chatUnread || {}).reduce(
      (sum, count) => sum + (count || 0),
      0,
    );
    onUnreadCountChange?.(totalUnread);
  }, [projectCtx?.currentMember, projectCtx?.chatUnread, onUnreadCountChange]);

  // 본문 우클릭 '채팅 창에 현재 위치 공유' 시 프로젝트 채팅 입력창에 위치 정보 삽입
  useEffect(() => {
    if (!pendingLocationShare) return;
    const docLabel = fileName ? `${fileName} · ` : "";
    const snippet = pendingLocationShare.preview ? ` "${pendingLocationShare.preview}"` : "";
    setInjectedDraft({
      nonce: pendingLocationShare.nonce,
      text: `📍 [${docLabel}${pendingLocationShare.pageNum}쪽 ${pendingLocationShare.blockIdx + 1}번째 문단]${snippet}`,
    });
    onConsumeLocationShare();
  }, [pendingLocationShare, fileName, onConsumeLocationShare]);

  const handleInjectedDraftConsumed = useCallback(() => {
    setInjectedDraft(null);
  }, []);

  if (!isOpen) return null;

  return (
    <aside
      data-hwpx-chat-sidebar="true"
      onKeyDown={(e) => {
        // 편집기 본문 전역 단축키(Ctrl+A, Delete, P 등)와 충돌하지 않도록 이벤트 전파 차단
        e.stopPropagation();
      }}
      className="w-[360px] sm:w-[390px] shrink-0 h-full bg-white border-l border-neutral-200 flex flex-col z-30 shadow-[-4px_0_16px_rgba(0,0,0,0.06)] overflow-hidden"
    >
      <TeamChat
        embedded
        onClose={onClose}
        injectedDraft={injectedDraft}
        onInjectedDraftConsumed={handleInjectedDraftConsumed}
        onOpenFile={(fileId, folderId) => {
          const pid = projectCtx?.project?.id;
          const url = `/workspace/${folderId ?? "none"}/${fileId}?edit=1&tab=1${
            pid ? `&project=${encodeURIComponent(pid)}` : ""
          }`;
          window.open(url, "_blank");
        }}
      />
    </aside>
  );
}
