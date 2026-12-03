import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { textHash, type CursorUser } from "./collabCore.ts";

// 워크스페이스 "슬라이드"(.slides): 이 앱에서 여러 명이 함께 만드는 발표 자료. 파일 내용은 Yjs 문서 상태 그대로다.
// 구조: slides(Y.Array) → 슬라이드(Y.Map: id, elements(Y.Array)) → 글상자(Y.Map: id, type "text", x·y·w·h(슬라이드
// 크기의 %), text(Y.Text)) 또는 이미지(Y.Map: id, type "image", x·y·w·h, versionId). 위치를 %로 두어 화면 크기와
// 무관하게 같은 자리에 보인다. 이미지는 워크스페이스 파일로 따로 올리고 버전 번호만 둔다(collabImages.ts).
// 원본: Temporary_Merge a068d15.

export const SLIDES_EXT = "slides";
export const SLIDES_MIME = "application/x-talju-slides";
export const SLIDES_FIELD = "slides";

export type YMapAny = Y.Map<unknown>;

export function isSlidesName(name: string): boolean {
  return name.toLowerCase().endsWith(`.${SLIDES_EXT}`);
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function createTextElement(text = "텍스트를 입력하세요", x = 10, y = 40, w = 80, h = 20): YMapAny {
  const el = new Y.Map<unknown>();
  el.set("id", newId());
  el.set("type", "text");
  el.set("x", x);
  el.set("y", y);
  el.set("w", w);
  el.set("h", h);
  el.set("text", new Y.Text(text));
  return el;
}

// 이미지: 슬라이드 폭의 40%, 원래 비율 그대로(슬라이드는 16:9), 가운데. 너무 길면 높이 80%에 맞춘다.
export function createImageElement(versionId: number, naturalWidth: number, naturalHeight: number): YMapAny {
  let w = 40;
  let h = (w * 16 / 9) * (naturalHeight / Math.max(1, naturalWidth));
  if (h > 80) { w = w * 80 / h; h = 80; }
  const el = new Y.Map<unknown>();
  el.set("id", newId());
  el.set("type", "image");
  el.set("x", (100 - w) / 2);
  el.set("y", (100 - h) / 2);
  el.set("w", w);
  el.set("h", h);
  el.set("versionId", versionId);
  return el;
}

export function createSlide(withTitle = false): YMapAny {
  const slide = new Y.Map<unknown>();
  slide.set("id", newId());
  const elements = new Y.Array<YMapAny>();
  if (withTitle) elements.push([createTextElement("제목을 입력하세요", 8, 38, 84, 20)]);
  slide.set("elements", elements);
  return slide;
}

// 새 슬라이드 파일의 첫 상태: 제목 글상자가 있는 슬라이드 한 장. 고정 clientID로 만들어, 여러 명이 동시에 처음
// 열어도 각자 빈 슬라이드를 만들어 넣는 일(슬라이드 중복)이 없게 한다.
export function newSlidesBytes(): Uint8Array {
  const seed = new Y.Doc();
  seed.clientID = 1;
  const slide = createSlide(true);
  seed.getArray<YMapAny>(SLIDES_FIELD).push([slide]);
  slide.set("id", "slide-1");
  slideElements(slide).get(0)?.set("id", "title-1");
  return Y.encodeStateAsUpdate(seed);
}

export function slideElements(slide: YMapAny): Y.Array<YMapAny> {
  return slide.get("elements") as Y.Array<YMapAny>;
}

// 검색·버전 비교(페이지 보기)용 글자: 슬라이드마다 "[n]" 머리글과 글상자 글자를 줄로 나열한다.
export function slidesText(doc: Y.Doc): string {
  return doc.getArray<YMapAny>(SLIDES_FIELD).toArray().map((slide, i) => {
    const texts = slideElements(slide).toArray().map((el) => (el.get("text") as Y.Text | undefined)?.toString() ?? "").filter((t) => t.trim());
    return [`[${i + 1}]`, ...texts].join("\n");
  }).join("\n");
}

// "마지막으로 저장한 내용과 같은지" 비교하는 값(글자·위치·크기 포함).
export function slidesKey(doc: Y.Doc): string {
  return textHash(JSON.stringify(doc.getArray(SLIDES_FIELD).toJSON()));
}

export interface SlideCursorInput {
  slideId: string | null;
  elementId: string | null;
  editing?: boolean;
  anchor?: number | null;
  head?: number | null;
}

export interface SlideRemoteCursor {
  clientId: number;
  user: CursorUser;
  slideId: string | null;
  elementId: string | null;
  editing: boolean;
  anchor: number | null;
  head: number | null;
}

interface RawSlideCursor {
  slideId?: unknown;
  elementId?: unknown;
  editing?: unknown;
  anchor?: unknown;
  head?: unknown;
  anchorRel?: unknown;
  headRel?: unknown;
}

function findSlideText(doc: Y.Doc, slideId: string, elementId: string): Y.Text | null {
  const slides = doc.getArray<YMapAny>(SLIDES_FIELD).toArray();
  const slide = slides.find((s) => s.get("id") === slideId);
  if (!slide) return null;
  const elements = slideElements(slide);
  if (!elements) return null;
  const el = elements.toArray().find((item) => item.get("id") === elementId);
  const ytext = el?.get("text");
  return ytext instanceof Y.Text ? ytext : null;
}

function resolveSlideOffset(doc: Y.Doc, rel: unknown, fallback: unknown): number | null {
  if (rel && typeof rel === "object") {
    try {
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(rel), doc);
      if (abs && typeof abs.index === "number") return abs.index;
    } catch {
      // ignore invalid or stale relative position
    }
  }
  return typeof fallback === "number" && Number.isFinite(fallback) ? fallback : null;
}

export function setSlideCursor(doc: Y.Doc, awareness: Awareness, cursor: SlideCursorInput | null): void {
  if (!awareness.getLocalState()) return;
  if (!cursor) {
    awareness.setLocalStateField("slideCursor", null);
    return;
  }
  let anchorRel: Record<string, unknown> | null = null;
  let headRel: Record<string, unknown> | null = null;
  if (cursor.editing && cursor.slideId && cursor.elementId && typeof cursor.anchor === "number" && typeof cursor.head === "number") {
    const ytext = findSlideText(doc, cursor.slideId, cursor.elementId);
    if (ytext) {
      const maxLen = ytext.length;
      const clampedAnchor = Math.max(0, Math.min(cursor.anchor, maxLen));
      const clampedHead = Math.max(0, Math.min(cursor.head, maxLen));
      anchorRel = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, clampedAnchor));
      headRel = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, clampedHead));
    }
  }
  awareness.setLocalStateField("slideCursor", {
    slideId: cursor.slideId,
    elementId: cursor.elementId,
    editing: Boolean(cursor.editing),
    anchor: cursor.anchor ?? null,
    head: cursor.head ?? null,
    anchorRel,
    headRel,
  });
}

export function getSlideCursors(doc: Y.Doc, awareness: Awareness): SlideRemoteCursor[] {
  const result: SlideRemoteCursor[] = [];
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === doc.clientID || !state) continue;
    const user = state.user as CursorUser | undefined;
    const raw = state.slideCursor as RawSlideCursor | null | undefined;
    if (!user || typeof user.name !== "string" || typeof user.color !== "string" || !raw) continue;
    const slideId = typeof raw.slideId === "string" ? raw.slideId : null;
    const elementId = typeof raw.elementId === "string" ? raw.elementId : null;
    const editing = Boolean(raw.editing);
    const anchor = editing ? resolveSlideOffset(doc, raw.anchorRel, raw.anchor) : null;
    const head = editing ? resolveSlideOffset(doc, raw.headRel, raw.head) : null;
    result.push({
      clientId,
      user,
      slideId,
      elementId,
      editing,
      anchor,
      head,
    });
  }
  return result;
}
