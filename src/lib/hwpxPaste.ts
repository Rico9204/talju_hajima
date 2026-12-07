import { HWPX_SERIF_CSS } from "./hwpxCollab.ts";

export type HwpxHtmlPasteMode = "keep" | "text";
export type HwpxHtmlPasteDefaultPref = "ask" | HwpxHtmlPasteMode;

const HTML_PASTE_PREF_KEY = "collabpeer.hwpx-html-paste-pref";

export function loadHtmlPastePref(): HwpxHtmlPasteDefaultPref {
  if (typeof window === "undefined") return "ask";
  try {
    const raw = localStorage.getItem(HTML_PASTE_PREF_KEY);
    if (raw === "keep" || raw === "text" || raw === "ask") return raw;
  } catch {
    // ignore storage access errors
  }
  return "ask";
}

export function saveHtmlPastePref(pref: HwpxHtmlPasteDefaultPref): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(HTML_PASTE_PREF_KEY, pref);
  } catch {
    // ignore storage access errors
  }
}

const CANONICAL_FONT_ALIASES: Record<string, string> = {
  hcrbatang: "batang",
  함초롬바탕: "batang",
  batang: "batang",
  batangche: "batang",
  바탕: "batang",
  바탕체: "batang",
  nanummyeongjo: "batang",
  나눔명조: "batang",
  gulim: "gulim",
  gulimche: "gulim",
  굴림: "gulim",
  굴림체: "gulim",
  gungsuh: "gungsuh",
  gungsuhche: "gungsuh",
  궁서: "gungsuh",
  궁서체: "gungsuh",
  dotum: "dotum",
  dotumche: "dotum",
  돋움: "dotum",
  돋움체: "dotum",
  hcrdotum: "dotum",
  함초롬돋움: "dotum",
  malgungothic: "malgungothic",
  맑은고딕: "malgungothic",
  nanumgothic: "nanumgothic",
  나눔고딕: "nanumgothic",
  pretendard: "pretendard",
  프리텐다드: "pretendard",
  notosanskr: "notosanskr",
  notosanscjkkr: "notosanskr",
  본고딕: "notosanskr",
  notoserifkr: "notoserifkr",
  notoserifcjkkr: "notoserifkr",
  본명조: "notoserifkr",
  timesnewroman: "timesnewroman",
  times: "timesnewroman",
  couriernew: "couriernew",
  courier: "couriernew",
  d2coding: "d2coding",
  arial: "arial",
};

const CSS_INHERIT_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", ""]);

export function canonicalFontKey(fontSpec?: string | null): string {
  if (!fontSpec) return "";
  const first = fontSpec
    .split(",")[0]
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim()
    .toLowerCase();
  if (CSS_INHERIT_KEYWORDS.has(first)) return "";
  const compact = first.replace(/[\s_-]+/g, "");
  return CANONICAL_FONT_ALIASES[compact] ?? compact;
}

export function sanitizeCssFontFamily(rawFont?: string | null): string | undefined {
  if (!rawFont) return undefined;
  const cleaned = rawFont
    .replace(/["]/g, "'")
    .replace(/[;{}<>\\]/g, "")
    .replace(/url\s*\([^)]*\)/gi, "")
    .trim();
  if (!cleaned) return undefined;
  const key = canonicalFontKey(cleaned);
  if (!key) return undefined;
  // 공백이 있는 단일 글꼴 이름인데 따옴표가 없으면 작은따옴표로 감싼다.
  if (!cleaned.includes(",") && /\s/.test(cleaned) && !cleaned.startsWith("'")) {
    return `'${cleaned}'`;
  }
  return cleaned;
}

export function parseClipboardSizePt(rawSize?: string | null): number | undefined {
  if (!rawSize) return undefined;
  const trimmed = rawSize.trim().toLowerCase();
  const ptMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*pt$/);
  if (ptMatch) {
    const pt = Math.round(parseFloat(ptMatch[1]) * 10) / 10;
    return pt >= 5 && pt <= 96 ? pt : undefined;
  }
  const pxMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*px$/);
  if (pxMatch) {
    const pt = Math.round(parseFloat(pxMatch[1]) * 0.75 * 10) / 10;
    return pt >= 5 && pt <= 96 ? pt : undefined;
  }
  return undefined;
}

export function sanitizeCssColor(rawColor?: string | null): string | undefined {
  if (!rawColor) return undefined;
  const cleaned = rawColor.replace(/[;"'{}<>\\]/g, "").trim();
  if (!cleaned) return undefined;
  if (/^(?:transparent|inherit|initial|unset|revert|currentcolor|windowtext)$/i.test(cleaned)) {
    return undefined;
  }
  if (/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/i.test(cleaned)) {
    return undefined;
  }
  if (
    /^#[0-9a-f]{3,8}$/i.test(cleaned) ||
    /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+)?\s*\)$/i.test(cleaned) ||
    /^[a-z]{3,20}$/i.test(cleaned)
  ) {
    return cleaned;
  }
  return undefined;
}

export function escapeInlineHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = parseInt(code, 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/gi, "&");
}

interface InlineRunStyle {
  fontFamily?: string;
  sizePt?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
}

interface InlineRun {
  text: string;
  style: InlineRunStyle;
}

function styleSignature(s: InlineRunStyle): string {
  return [
    s.fontFamily ?? "",
    s.sizePt ?? "",
    s.color ?? "",
    s.bold ? "1" : "0",
    s.italic ? "1" : "0",
    s.underline ? "1" : "0",
    s.strikethrough ? "1" : "0",
  ].join("|");
}

function serializeInlineRun(run: InlineRun): string {
  if (!run.text) return "";
  let out = escapeInlineHtml(run.text);
  const { style } = run;
  if (style.bold) out = `<b>${out}</b>`;
  if (style.italic) out = `<i>${out}</i>`;
  if (style.underline) out = `<u>${out}</u>`;
  if (style.strikethrough) out = `<s>${out}</s>`;

  const cssParts: string[] = [];
  if (style.fontFamily) cssParts.push(`font-family:${style.fontFamily}`);
  if (style.sizePt) cssParts.push(`font-size:${style.sizePt}pt`);
  if (style.color) cssParts.push(`color:${style.color}`);
  if (cssParts.length > 0) {
    out = `<span style="${cssParts.join(";")}">${out}</span>`;
  }
  return out;
}

function serializeRunsLine(runs: InlineRun[]): string {
  if (runs.length === 0) return "";
  const merged: InlineRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && styleSignature(prev.style) === styleSignature(r.style)) {
      prev.text += r.text;
    } else {
      merged.push({ text: r.text, style: { ...r.style } });
    }
  }
  return merged.map(serializeInlineRun).join("");
}

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "blockquote",
  "pre",
  "section",
  "article",
  "header",
  "footer",
  "ul",
  "ol",
  "table",
  "tbody",
  "thead",
  "dd",
  "dt",
]);

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const IGNORED_SUBTREE_TAGS = new Set(["style", "script", "head", "title", "noscript", "svg", "xml"]);

function extractStyleDeclarations(styleText: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of styleText.split(";")) {
    const colonIdx = part.indexOf(":");
    if (colonIdx === -1) continue;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim().replace(/\s*!important\s*$/i, "");
    if (prop && val) map.set(prop, val);
  }
  return map;
}

export interface ClipboardPasteAnalysis {
  hasDifferentFont: boolean;
  hasInlineFormatting: boolean;
  detectedFonts: string[];
  plainLines: string[];
  richLines: string[];
}

export function analyzeClipboardPaste(opts: {
  html?: string | null;
  plainText: string;
  targetFontFamily?: string | null;
  fallbackSourceFontFamily?: string | null;
}): ClipboardPasteAnalysis {
  const normalizedPlain = (opts.plainText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const plainLines = normalizedPlain.split("\n");
  const targetKey = canonicalFontKey(opts.targetFontFamily || HWPX_SERIF_CSS) || "batang";
  const fallbackFont = sanitizeCssFontFamily(opts.fallbackSourceFontFamily);

  const rawHtml = (opts.html || "").trim();
  if (!rawHtml) {
    if (fallbackFont && normalizedPlain.trim().length > 0) {
      const fKey = canonicalFontKey(fallbackFont);
      const hasDifferentFont = Boolean(fKey) && fKey !== targetKey;
      const richLines = plainLines.map((line) =>
        line && hasDifferentFont ? `<span style="font-family:${fallbackFont}">${escapeInlineHtml(line)}</span>` : escapeInlineHtml(line),
      );
      return {
        hasDifferentFont,
        hasInlineFormatting: false,
        detectedFonts: [fallbackFont],
        plainLines,
        richLines,
      };
    }
    return {
      hasDifferentFont: false,
      hasInlineFormatting: false,
      detectedFonts: [],
      plainLines,
      richLines: plainLines.map(escapeInlineHtml),
    };
  }

  // StartFragment..EndFragment가 있으면 해당 영역만 추출하고, 주석과 불필요 태그를 정리한다.
  const startMarker = "<!--StartFragment-->";
  const endMarker = "<!--EndFragment-->";
  let fragment = rawHtml;
  const sIdx = fragment.indexOf(startMarker);
  const eIdx = fragment.indexOf(endMarker);
  if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
    fragment = fragment.slice(sIdx + startMarker.length, eIdx);
  }
  fragment = fragment.replace(/<!--[\s\S]*?-->/g, "");

  const styleStack: Array<{ tag: string; style: InlineRunStyle }> = [
    { tag: "#root", style: { fontFamily: fallbackFont } },
  ];
  let ignoredDepth = 0;
  let preDepth = 0;

  const lines: InlineRun[][] = [[]];
  let pendingBlockBreak = false;
  const detectedFontsSet = new Set<string>();

  const pushNewLine = () => {
    lines.push([]);
    pendingBlockBreak = false;
  };

  const ensureBlockBreakIfContentExists = () => {
    const curLine = lines[lines.length - 1];
    if (curLine.length > 0) {
      pendingBlockBreak = true;
    }
  };

  const tokenRe = /<(\/)?([a-zA-Z0-9:-]+)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(fragment)) !== null) {
    if (m[4] !== undefined) {
      if (ignoredDepth > 0) continue;
      let text = decodeHtmlEntities(m[4]);
      if (preDepth === 0) {
        // HTML 소스 줄바꿈/들여쓰기 공백 정규화
        text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        if (/^\s*\n\s*$/.test(text) && lines[lines.length - 1].length === 0) {
          continue;
        }
        text = text.replace(/\s*\n\s*/g, " ");
      } else {
        text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      }
      if (!text) continue;

      if (pendingBlockBreak) {
        pushNewLine();
      }

      const curStyle = styleStack[styleStack.length - 1].style;
      if (curStyle.fontFamily && text.trim().length > 0) {
        detectedFontsSet.add(curStyle.fontFamily);
      }

      const pieces = text.split("\n");
      pieces.forEach((piece, pIdx) => {
        if (pIdx > 0) pushNewLine();
        if (piece.length > 0) {
          lines[lines.length - 1].push({ text: piece, style: { ...curStyle } });
        }
      });
      continue;
    }

    const isClose = Boolean(m[1]);
    const tag = (m[2] || "").toLowerCase();
    const attrs = m[3] || "";
    const selfClosing = /\/\s*$/.test(attrs) || VOID_TAGS.has(tag);

    if (IGNORED_SUBTREE_TAGS.has(tag)) {
      if (!isClose && !selfClosing) ignoredDepth++;
      else if (isClose && ignoredDepth > 0) ignoredDepth--;
      continue;
    }
    if (ignoredDepth > 0) continue;

    if (tag === "br") {
      if (!isClose) pushNewLine();
      continue;
    }

    if (isClose) {
      if (tag === "pre" && preDepth > 0) preDepth--;
      if (BLOCK_TAGS.has(tag)) {
        ensureBlockBreakIfContentExists();
      }
      for (let k = styleStack.length - 1; k >= 1; k--) {
        if (styleStack[k].tag === tag) {
          styleStack.length = k;
          break;
        }
      }
      continue;
    }

    // 여는 태그 (닫히지 않은 동일 문단 태그 자동 정리)
    if (tag === "p" || tag === "li") {
      for (let k = styleStack.length - 1; k >= 1; k--) {
        if (styleStack[k].tag === tag) {
          styleStack.length = k;
          break;
        }
        if (tag === "li" && (styleStack[k].tag === "ul" || styleStack[k].tag === "ol")) {
          break;
        }
      }
    }
    if (BLOCK_TAGS.has(tag)) {
      ensureBlockBreakIfContentExists();
    }
    if (tag === "pre" && !selfClosing) {
      preDepth++;
    }

    if (selfClosing) continue;

    const parent = styleStack[styleStack.length - 1].style;
    const next: InlineRunStyle = { ...parent };

    if (tag === "b" || tag === "strong" || /^h[1-6]$/.test(tag)) next.bold = true;
    if (tag === "i" || tag === "em") next.italic = true;
    if (tag === "u") next.underline = true;
    if (tag === "s" || tag === "strike" || tag === "del") next.strikethrough = true;

    const faceMatch = attrs.match(/\bface=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (faceMatch) {
      const f = sanitizeCssFontFamily(decodeHtmlEntities(faceMatch[1] ?? faceMatch[2] ?? faceMatch[3] ?? ""));
      if (f) next.fontFamily = f;
    }
    const colorAttrMatch = attrs.match(/\bcolor=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (colorAttrMatch) {
      const c = sanitizeCssColor(decodeHtmlEntities(colorAttrMatch[1] ?? colorAttrMatch[2] ?? colorAttrMatch[3] ?? ""));
      if (c) next.color = c;
    }

    const styleMatch = attrs.match(/\bstyle=(?:"([^"]*)"|'([^']*)')/i);
    if (styleMatch) {
      const decls = extractStyleDeclarations(decodeHtmlEntities(styleMatch[1] ?? styleMatch[2] ?? ""));
      const fontShorthand = decls.get("font");
      if (fontShorthand && !decls.has("font-family")) {
        const shMatch = fontShorthand.match(/(?:^|\s)(\d+(?:\.\d+)?(?:pt|px))(?:\s*\/\s*[^\s]+)?\s+(.+)$/i);
        if (shMatch) {
          const shSize = parseClipboardSizePt(shMatch[1]);
          if (shSize !== undefined && !decls.has("font-size")) next.sizePt = shSize;
          const shFam = sanitizeCssFontFamily(shMatch[2]);
          if (shFam) next.fontFamily = shFam;
        }
      }

      const ff = sanitizeCssFontFamily(decls.get("font-family"));
      if (ff) next.fontFamily = ff;

      const fs = parseClipboardSizePt(decls.get("font-size"));
      if (fs !== undefined) next.sizePt = fs;

      const col = sanitizeCssColor(decls.get("color"));
      if (col) next.color = col;

      const fw = decls.get("font-weight");
      if (fw) {
        if (/^(?:bold|bolder|[6-9]00)$/i.test(fw)) next.bold = true;
        else if (/^(?:normal|[1-4]00)$/i.test(fw)) next.bold = false;
      }

      const fst = decls.get("font-style");
      if (fst) {
        if (/^(?:italic|oblique)$/i.test(fst)) next.italic = true;
        else if (/^normal$/i.test(fst)) next.italic = false;
      }

      const td = `${decls.get("text-decoration") ?? ""} ${decls.get("text-decoration-line") ?? ""}`;
      if (/underline/i.test(td)) next.underline = true;
      if (/line-through/i.test(td)) next.strikethrough = true;
    }

    styleStack.push({ tag, style: next });
  }

  const detectedFonts = [...detectedFontsSet];
  const hasDifferentFont = detectedFonts.some((font) => {
    const key = canonicalFontKey(font);
    return Boolean(key) && key !== targetKey;
  });

  // 글꼴이 동일한 경우 불필요한 동일 글꼴/기본 검정색 인라인 래핑을 제거해 문단 서식과 자연스럽게 어우러지게 한다.
  let hasInlineFormatting = false;
  for (const line of lines) {
    for (const run of line) {
      if (!hasDifferentFont && run.style.fontFamily && canonicalFontKey(run.style.fontFamily) === targetKey) {
        delete run.style.fontFamily;
      }
      if (
        !hasDifferentFont &&
        run.style.color &&
        /^(?:#111827|#000000|#000|rgb\(\s*17\s*,\s*24\s*,\s*39\s*\)|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|black)$/i.test(
          run.style.color,
        )
      ) {
        delete run.style.color;
      }
      if (
        run.style.bold ||
        run.style.italic ||
        run.style.underline ||
        run.style.strikethrough ||
        run.style.color ||
        (hasDifferentFont && (run.style.fontFamily || run.style.sizePt))
      ) {
        hasInlineFormatting = true;
      }
      if (!hasDifferentFont && !hasInlineFormatting) {
        delete run.style.sizePt;
      }
    }
  }

  // 만약 HTML에서 추출된 텍스트가 비어 있다면 plainLines 기반으로 폴백
  const hasAnyRichText = lines.some((line) => line.some((r) => r.text.length > 0));
  const richLines = hasAnyRichText
    ? lines.map(serializeRunsLine)
    : plainLines.map((line) =>
        fallbackFont && hasDifferentFont && line
          ? `<span style="font-family:${fallbackFont}">${escapeInlineHtml(line)}</span>`
          : escapeInlineHtml(line),
      );

  return {
    hasDifferentFont,
    hasInlineFormatting,
    detectedFonts,
    plainLines,
    richLines,
  };
}

// 문단 HTML 문자열의 가시(화면에 보이는) 글자 길이를 계산한다.
export function visibleParagraphLength(paragraphText: string): number {
  if (!paragraphText) return 0;
  if (!paragraphText.includes("<") && !paragraphText.includes("&")) return paragraphText.length;
  // 책갈피 빈 span 제거 후 태그 제거 및 엔티티 복원
  const withoutBookmarks = paragraphText.replace(/<span\b[^>]*data-bookmark-name=[^>]*><\/span>/gi, "");
  const withBr = withoutBookmarks.replace(/<br\s*\/?>/gi, "\n");
  const stripped = withBr.replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(stripped).length;
}

// 인라인 서식 태그(<b>, <i>, <u>, <s>, <span style=...>, <a href=...>, <sup data-note-id=...>, 책갈피)를
// 가시 글자 오프셋 [selStart, selEnd] 기준으로 안전하게 앞/뒤 조각으로 나눈다.
export function splitRichParagraphByOffset(
  paragraphText: string,
  selStart: number,
  selEnd: number,
  escapePlainEnds: boolean,
): { before: string; after: string } {
  const raw = paragraphText || "";
  const hasHtml = /<[a-z][\s\S]*>/i.test(raw);
  if (!hasHtml) {
    const s = Math.max(0, Math.min(raw.length, selStart));
    const e = Math.max(s, Math.min(raw.length, selEnd));
    const b = raw.slice(0, s);
    const a = raw.slice(e);
    return {
      before: escapePlainEnds ? escapeInlineHtml(b) : b,
      after: escapePlainEnds ? escapeInlineHtml(a) : a,
    };
  }

  // 원자 단위 토큰(책갈피 0글자, 각주 sup 통째, 일반 열기/닫기 태그, 텍스트)으로 순회하며 앞/뒤 HTML 재조립
  const beforeParts: string[] = [];
  const afterParts: string[] = [];
  const openStack: Array<{ openTag: string; closeTag: string }> = [];
  let afterOpened = false;
  let beforeClosed = false;
  let pos = 0;

  const closeOpenOnBefore = () => {
    if (beforeClosed) return;
    beforeClosed = true;
    for (let i = openStack.length - 1; i >= 0; i--) {
      beforeParts.push(openStack[i].closeTag);
    }
  };

  const reopenOnAfter = () => {
    if (afterOpened) return;
    afterOpened = true;
    for (let i = 0; i < openStack.length; i++) {
      afterParts.push(openStack[i].openTag);
    }
  };

  const tokenRe =
    /(<span\b[^>]*data-bookmark-name=[^>]*><\/span>)|(<sup\b[^>]*data-note-id=[^>]*>[\s\S]*?<\/sup>)|(<br\s*\/?>)|(<\/([a-zA-Z0-9]+)>)|(<([a-zA-Z0-9]+)([^>]*)>)|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    if (m[1]) {
      // 책갈피 (0글자)
      if (pos <= selStart && !beforeClosed) beforeParts.push(m[1]);
      else if (pos >= selEnd) {
        reopenOnAfter();
        afterParts.push(m[1]);
      }
      continue;
    }
    if (m[2]) {
      // 각주/미주 sup 토큰
      const innerText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ""));
      const len = innerText.length;
      if (pos + len <= selStart) {
        beforeParts.push(m[2]);
      } else if (pos >= selEnd) {
        reopenOnAfter();
        afterParts.push(m[2]);
      }
      pos += len;
      if (pos >= selStart && !beforeClosed) closeOpenOnBefore();
      continue;
    }
    if (m[3]) {
      // <br>
      if (pos < selStart) beforeParts.push("<br>");
      if (pos >= selStart && !beforeClosed) closeOpenOnBefore();
      if (pos >= selEnd) {
        reopenOnAfter();
        afterParts.push("<br>");
      }
      pos += 1;
      continue;
    }
    if (m[4]) {
      // 닫는 태그 </tag>
      if (!beforeClosed) beforeParts.push(m[4]);
      if (afterOpened) afterParts.push(m[4]);
      if (openStack.length > 0) openStack.pop();
      continue;
    }
    if (m[6]) {
      // 여는 태그 <tag attrs>
      const tagName = m[7];
      const fullOpen = m[6];
      const closeTag = `</${tagName}>`;
      if (!beforeClosed) {
        if (pos < selStart) {
          beforeParts.push(fullOpen);
        } else {
          closeOpenOnBefore();
        }
      }
      openStack.push({ openTag: fullOpen, closeTag });
      if (afterOpened) {
        afterParts.push(fullOpen);
      }
      continue;
    }
    if (m[9] !== undefined) {
      // 일반 텍스트(엔티티 포함)
      const decoded = decodeHtmlEntities(m[9]);
      const len = decoded.length;
      const startInChunk = Math.max(0, Math.min(len, selStart - pos));
      const endInChunk = Math.max(0, Math.min(len, selEnd - pos));

      if (startInChunk > 0) {
        beforeParts.push(escapeInlineHtml(decoded.slice(0, startInChunk)));
      }
      if (pos + len >= selStart && !beforeClosed) {
        closeOpenOnBefore();
      }
      if (endInChunk < len && pos + len > selEnd) {
        reopenOnAfter();
        afterParts.push(escapeInlineHtml(decoded.slice(endInChunk)));
      }
      pos += len;
    }
  }

  if (!beforeClosed) closeOpenOnBefore();
  if (afterOpened) {
    for (let i = openStack.length - 1; i >= 0; i--) {
      afterParts.push(openStack[i].closeTag);
    }
  }

  return {
    before: beforeParts.join(""),
    after: afterParts.join(""),
  };
}

export function spliceParagraphContent(opts: {
  existingText: string;
  selStart: number;
  selEnd: number;
  plainLines: string[];
  richLines: string[];
  mode: HwpxHtmlPasteMode;
}): {
  firstLineText: string;
  extraLinesText: string[];
  caretOffset: number;
} {
  const { existingText, selStart, selEnd, plainLines, richLines, mode } = opts;
  const existingHasHtml = /<[a-z][\s\S]*>/i.test(existingText || "");
  const useRich = mode === "keep";
  const needHtmlOutput = existingHasHtml || useRich;

  const { before, after } = splitRichParagraphByOffset(existingText || "", selStart, selEnd, needHtmlOutput);
  const insertContent = useRich
    ? richLines
    : needHtmlOutput
      ? plainLines.map(escapeInlineHtml)
      : plainLines;

  const safePlainLines = plainLines.length > 0 ? plainLines : [""];
  const safeInsertLines = insertContent.length > 0 ? insertContent : [""];

  if (safeInsertLines.length === 1) {
    return {
      firstLineText: before + safeInsertLines[0] + after,
      extraLinesText: [],
      caretOffset: Math.max(0, selStart) + (safePlainLines[0]?.length ?? 0),
    };
  }

  const firstLineText = before + safeInsertLines[0];
  const extraLinesText: string[] = [];
  for (let i = 1; i < safeInsertLines.length; i++) {
    const isLast = i === safeInsertLines.length - 1;
    extraLinesText.push(isLast ? safeInsertLines[i] + after : safeInsertLines[i]);
  }
  const lastPlainIdx = Math.min(safePlainLines.length - 1, safeInsertLines.length - 1);
  return {
    firstLineText,
    extraLinesText,
    caretOffset: safePlainLines[lastPlainIdx]?.length ?? 0,
  };
}
