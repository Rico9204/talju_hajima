import { useEffect, useRef, useState } from "react";
import type { TaskStatus } from "../api/types";

export interface DraggingTaskInfo {
  taskId: number;
  title: string;
  fromStatus: TaskStatus;
  x: number;
  y: number;
}

const HOLD_DELAY_MS = 180;
const DRAG_START_DISTANCE_PX = 8;

interface PendingDrag {
  taskId: number;
  title: string;
  fromStatus: TaskStatus;
  startX: number;
  startY: number;
  pointerType: string;
}

export function useLongPressStatusDrag({
  enabled,
  onDropStatus,
}: {
  enabled: boolean;
  onDropStatus: (taskId: number, status: TaskStatus) => void;
}) {
  const [dragging, setDragging] = useState<DraggingTaskInfo | null>(null);
  const [hoverStatus, setHoverStatus] = useState<TaskStatus | null>(null);

  const holdTimerRef = useRef<number | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const draggingRef = useRef<DraggingTaskInfo | null>(null);
  const hoverStatusRef = useRef<TaskStatus | null>(null);
  const justDraggedRef = useRef(false);
  const onDropRef = useRef(onDropStatus);
  onDropRef.current = onDropStatus;

  function clearPending() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    pendingRef.current = null;
  }

  function detectDropStatus(clientX: number, clientY: number): TaskStatus | null {
    const els = document.elementsFromPoint(clientX, clientY);
    for (const el of els) {
      const target = (el as HTMLElement).closest?.("[data-drop-status]") as HTMLElement | null;
      const st = target?.dataset?.dropStatus as TaskStatus | undefined;
      if (st === "todo" || st === "inprogress" || st === "review" || st === "done") {
        return st;
      }
    }
    return null;
  }

  function activateDrag(pending: PendingDrag, x: number, y: number) {
    clearPending();
    const info: DraggingTaskInfo = {
      taskId: pending.taskId,
      title: pending.title,
      fromStatus: pending.fromStatus,
      x,
      y,
    };
    draggingRef.current = info;
    setDragging(info);
    document.body.style.userSelect = "none";
    const target = detectDropStatus(x, y);
    hoverStatusRef.current = target;
    setHoverStatus(target);
  }

  useEffect(() => {
    function handlePointerMove(e: PointerEvent) {
      if (draggingRef.current) {
        const next = { ...draggingRef.current, x: e.clientX, y: e.clientY };
        draggingRef.current = next;
        setDragging(next);
        const target = detectDropStatus(e.clientX, e.clientY);
        hoverStatusRef.current = target;
        setHoverStatus(target);
        return;
      }

      const pending = pendingRef.current;
      if (pending) {
        const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
        if (dist >= DRAG_START_DISTANCE_PX) {
          if (pending.pointerType === "mouse") {
            // Mouse drag starts smoothly right away without waiting for hold timer
            activateDrag(pending, e.clientX, e.clientY);
          } else {
            // On touch, moving before hold completes means user is scrolling
            clearPending();
          }
        }
      }
    }

    function handlePointerUp() {
      clearPending();
      const active = draggingRef.current;
      if (!active) return;

      document.body.style.userSelect = "";
      const dropTarget = hoverStatusRef.current;
      draggingRef.current = null;
      hoverStatusRef.current = null;
      setDragging(null);
      setHoverStatus(null);

      justDraggedRef.current = true;
      window.setTimeout(() => {
        justDraggedRef.current = false;
      }, 150);

      if (dropTarget && dropTarget !== active.fromStatus) {
        onDropRef.current(active.taskId, dropTarget);
      }
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      document.body.style.userSelect = "";
      clearPending();
    };
  }, []);

  function startHold(
    e: React.PointerEvent,
    task: { id: number; title: string; status: TaskStatus }
  ) {
    if (!enabled || e.button !== 0) return;
    clearPending();
    const pending: PendingDrag = {
      taskId: task.id,
      title: task.title,
      fromStatus: task.status,
      startX: e.clientX,
      startY: e.clientY,
      pointerType: e.pointerType || "mouse",
    };
    pendingRef.current = pending;

    holdTimerRef.current = window.setTimeout(() => {
      const cur = pendingRef.current;
      if (cur) {
        activateDrag(cur, cur.startX, cur.startY);
      }
    }, HOLD_DELAY_MS);
  }

  function consumeJustDragged(): boolean {
    return justDraggedRef.current;
  }

  return {
    dragging,
    hoverStatus,
    startHold,
    consumeJustDragged,
  };
}
