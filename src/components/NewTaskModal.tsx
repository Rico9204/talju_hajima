import { useState } from "react";
import type { Member, NewTaskInput, TaskStatus } from "../api/types";

const STATUS_OPTIONS: { id: TaskStatus; label: string }[] = [
  { id: "todo", label: "예정" },
  { id: "inprogress", label: "진행 중" },
  { id: "review", label: "검토 중" },
  { id: "done", label: "완료" },
];

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function NewTaskModal({
  members,
  existingTags = [],
  initialStatus = "todo",
  onSubmit,
  onClose,
}: {
  members: Member[];
  existingTags?: string[];
  initialStatus?: TaskStatus;
  onSubmit: (input: NewTaskInput) => Promise<boolean>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<TaskStatus>(initialStatus);
  const [startDate, setStartDate] = useState<string>(todayYmd());
  const [due, setDue] = useState<string>("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [assigneeIds, setAssigneeIds] = useState<string[]>(() => (members[0] ? [members[0].id] : []));
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const showAssigneeSearch = members.length > 8;
  const trimmedSearch = assigneeSearch.trim().toLowerCase();
  const visibleMembers = trimmedSearch
    ? members.filter((m) => m.name.toLowerCase().includes(trimmedSearch))
    : members;

  const suggestedTags = existingTags.filter((t) => !tags.includes(t));

  function addTag(raw?: string) {
    const value = (raw ?? tagDraft).trim();
    if (!value || tags.includes(value)) {
      if (!raw) setTagDraft("");
      return;
    }
    setTags((prev) => [...prev, value]);
    if (!raw) setTagDraft("");
  }

  function removeTag(tag: string) {
    setTags((prev) => prev.filter((t) => t !== tag));
  }

  function toggleAssignee(id: string) {
    setAssigneeIds((prev) => (prev.includes(id) ? prev.filter((n) => n !== id) : [...prev, id]));
  }

  async function handleSubmit() {
    if (!title.trim() || assigneeIds.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const normalizedStart = startDate.trim() || undefined;
      const normalizedDue = due.trim() || undefined;
      const pendingTag = tagDraft.trim();
      const finalTags = pendingTag && !tags.includes(pendingTag) ? [...tags, pendingTag] : tags;
      const ok = await onSubmit({
        title: title.trim(),
        assigneeIds,
        status,
        startDate: normalizedStart,
        due: normalizedDue,
        tags: finalTags.length > 0 ? finalTags : undefined,
      });
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: "rgba(15, 23, 42, 0.52)" }}
      onClick={() => !submitting && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="새 과제 추가"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md border overflow-hidden flex flex-col"
        style={{
          background: "var(--surface-opaque)",
          borderColor: "var(--border)",
          borderRadius: "16px",
          boxShadow: "0 20px 50px rgba(15, 18, 53, 0.28)",
          animation: "fadeSlideIn 0.16s ease-out",
        }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: "var(--border)", background: "rgba(15,18,53,0.025)" }}
        >
          <span className="text-sm font-700">새 과제 추가</span>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="닫기"
            className="text-sm px-2 py-1 rounded hover:bg-[var(--muted)]"
            style={{ color: "var(--muted-foreground)" }}
          >
            ✕
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3.5">
          {/* Task Title */}
          <div>
            <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>과제 제목</div>
            <input
              autoFocus
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void handleSubmit()}
              placeholder="과제 제목을 입력하세요"
              className="w-full text-xs px-3 py-2 border outline-none"
              style={{ borderColor: "var(--border)", borderRadius: "10px", background: "var(--background)", fontFamily: "var(--font-outfit)" }}
            />
          </div>

          {/* Status */}
          <div>
            <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>상태</div>
            <div className="grid grid-cols-4 gap-1.5">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatus(opt.id)}
                  className="text-xs font-600 py-1.5 border transition-all cursor-pointer"
                  style={{
                    borderRadius: "10px",
                    borderColor: status === opt.id ? "var(--primary)" : "var(--border)",
                    background: status === opt.id ? "rgba(59, 105, 184, 0.14)" : "var(--background)",
                    color: status === opt.id ? "var(--primary-text)" : "var(--muted-foreground)",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Period (Start Date ~ Due Date) */}
          <div>
            <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>기간 (시작일 ~ 마감일)</div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <input
                type="date"
                value={startDate}
                max={due || undefined}
                onChange={(e) => setStartDate(e.target.value)}
                aria-label="시작일"
                className="w-full text-xs px-2.5 py-2 border outline-none"
                style={{
                  borderColor: "var(--border)",
                  borderRadius: "10px",
                  background: "var(--background)",
                  fontFamily: "var(--font-jetbrains)",
                }}
              />
              <span className="text-xs font-700" style={{ color: "var(--muted-foreground)" }}>~</span>
              <input
                type="date"
                value={due}
                min={startDate || undefined}
                onChange={(e) => setDue(e.target.value)}
                aria-label="마감일"
                className="w-full text-xs px-2.5 py-2 border outline-none"
                style={{
                  borderColor: "var(--border)",
                  borderRadius: "10px",
                  background: "var(--background)",
                  fontFamily: "var(--font-jetbrains)",
                }}
              />
            </div>
          </div>

          {/* Tags */}
          <div>
            <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>태그</div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="text-xs font-600 px-2.5 py-0.5 flex items-center gap-1"
                  style={{ background: "var(--secondary)", color: "var(--primary-text)", borderRadius: "20px" }}
                >
                  #{tag}
                  <button type="button" onClick={() => removeTag(tag)} aria-label={`${tag} 제거`} className="cursor-pointer">
                    ✕
                  </button>
                </span>
              ))}
              <input
                value={tagDraft}
                maxLength={30}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="+ 태그 입력 후 Enter"
                className="text-xs px-2.5 py-1.5 border outline-none min-w-[130px] flex-1"
                style={{ borderColor: "var(--border)", borderRadius: "16px", background: "var(--background)" }}
              />
            </div>
            {suggestedTags.length > 0 && (
              <div className="flex items-center gap-1 flex-wrap mt-1.5">
                {suggestedTags.slice(0, 8).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addTag(tag)}
                    className="text-[11px] px-2 py-0.5 transition-colors hover:brightness-95 cursor-pointer"
                    style={{ background: "var(--muted)", color: "var(--muted-foreground)", borderRadius: "16px" }}
                  >
                    + #{tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Assignees */}
          <div>
            <div className="text-xs font-600 mb-1" style={{ color: "var(--muted-foreground)" }}>
              담당자 ({assigneeIds.length}명 선택)
            </div>
            {showAssigneeSearch && (
              <input
                value={assigneeSearch}
                onChange={(e) => setAssigneeSearch(e.target.value)}
                placeholder="담당자 검색"
                className="w-full text-xs px-3 py-1.5 border outline-none mb-1.5"
                style={{ borderColor: "var(--border)", borderRadius: "16px", background: "var(--background)" }}
              />
            )}
            <div
              className="flex flex-col gap-1.5 max-h-36 overflow-y-auto px-3 py-2 border scrollbar-dark"
              style={{ borderColor: "var(--border)", borderRadius: "10px", background: "var(--background)" }}
            >
              {visibleMembers.map((m) => (
                <label key={m.id} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assigneeIds.includes(m.id)}
                    onChange={() => toggleAssignee(m.id)}
                    className="accent-[var(--primary)]"
                  />
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: m.color }} />
                  <span>{m.name}</span>
                  <span className="text-[10.5px] ml-auto" style={{ color: "var(--muted-foreground)" }}>
                    {m.role}
                  </span>
                </label>
              ))}
              {visibleMembers.length === 0 && (
                <div className="text-xs py-1 text-center" style={{ color: "var(--muted-foreground)" }}>
                  검색 결과가 없어요
                </div>
              )}
            </div>
          </div>
        </div>

        <div
          className="px-4 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--border)", background: "rgba(15,18,53,0.02)" }}
        >
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-xs font-600 px-3.5 py-2 border transition-colors hover:bg-[var(--muted)]"
            style={{ borderColor: "var(--border)", borderRadius: "10px" }}
          >
            취소
          </button>
          <button
            type="button"
            disabled={!title.trim() || assigneeIds.length === 0 || submitting}
            onClick={() => void handleSubmit()}
            className="text-xs font-700 px-4 py-2 text-white transition-all disabled:opacity-45 cursor-pointer"
            style={{ background: "var(--primary)", borderRadius: "10px" }}
          >
            {submitting ? "추가 중…" : "추가"}
          </button>
        </div>
      </div>
    </div>
  );
}
