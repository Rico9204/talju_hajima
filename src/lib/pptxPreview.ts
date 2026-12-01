// PPTX(OpenXML) 파일을 ZIP에서 직접 파싱하여 슬라이드 크기, 배경, 도형, 텍스트 좌표·서식,
// 그리고 내부 이미지(ppt/media/*)를 data URL로 인라인화한 HTML로 렌더링한다.
import { readZipEntries } from "./hwpx";

export interface RenderedPptxSlide {
  index: number;
  title: string;
  /** 슬라이드 내부 요소 HTML (16:9 등 비율 컨테이너 내부에 배치) */
  innerHtml: string;
  /** 슬라이드 배경 CSS */
  backgroundCss: string;
  /** 발표자 노트 */
  note: string;
  /** 검색용/대체 텍스트 */
  text: string;
}

export interface RenderedPptxDocument {
  widthEmu: number;
  heightEmu: number;
  aspectRatio: string;
  slides: RenderedPptxSlide[];
  /** FileVersionPanel iframe srcDoc용 전체 HTML */
  documentHtml: string;
}

type RelsMap = Map<string, string>;
type ThemeColors = Record<string, string>;

const DEFAULT_WIDTH_EMU = 12192000; // 13.333in (16:9)
const DEFAULT_HEIGHT_EMU = 6858000; // 7.5in
const EMU_PER_PT = 12700;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function resolveZipPath(baseFilePath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFilePath.split("/");
  parts.pop(); // remove filename
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function relsPathFor(xmlPath: string): string {
  const idx = xmlPath.lastIndexOf("/");
  if (idx === -1) return `_rels/${xmlPath}.rels`;
  return `${xmlPath.slice(0, idx)}/_rels/${xmlPath.slice(idx + 1)}.rels`;
}

function parseXml(entries: Map<string, Uint8Array>, path: string): Document | null {
  const bytes = entries.get(path);
  if (!bytes) return null;
  const text = new TextDecoder("utf-8").decode(bytes);
  return new DOMParser().parseFromString(text, "application/xml");
}

function parseRels(entries: Map<string, Uint8Array>, xmlPath: string): RelsMap {
  const map: RelsMap = new Map();
  const doc = parseXml(entries, relsPathFor(xmlPath));
  if (!doc) return map;
  const rels = doc.getElementsByTagName("Relationship");
  for (let i = 0; i < rels.length; i++) {
    const rel = rels[i];
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (id && target) {
      map.set(id, resolveZipPath(xmlPath, target));
    }
  }
  return map;
}

function localName(el: Element): string {
  return el.localName || el.tagName.split(":").pop() || "";
}

function directChildren(parent: Element, name?: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (!name || localName(child) === name) out.push(child);
  }
  return out;
}

function firstChild(parent: Element | null | undefined, name: string): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (localName(child) === name) return child;
  }
  return null;
}

function findDescendant(parent: Element | null | undefined, name: string): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (localName(child) === name) return child;
    const found = findDescendant(child, name);
    if (found) return found;
  }
  return null;
}

function parseThemeColors(entries: Map<string, Uint8Array>): ThemeColors {
  const colors: ThemeColors = {
    dk1: "#000000",
    lt1: "#ffffff",
    dk2: "#1f2937",
    lt2: "#f3f4f6",
    accent1: "#3b82f6",
    accent2: "#ef4444",
    accent3: "#10b981",
    accent4: "#8b5cf6",
    accent5: "#06b6d4",
    accent6: "#f59e0b",
    hlink: "#2563eb",
    folHlink: "#7c3aed",
  };
  const themeDoc = parseXml(entries, "ppt/theme/theme1.xml");
  if (!themeDoc) return colors;
  const scheme = findDescendant(themeDoc.documentElement, "clrScheme");
  if (!scheme) return colors;
  for (const child of directChildren(scheme)) {
    const key = localName(child);
    const srgb = firstChild(child, "srgbClr");
    const sys = firstChild(child, "sysClr");
    const val = srgb?.getAttribute("val") || sys?.getAttribute("lastClr");
    if (val && /^[0-9a-fA-F]{6}$/.test(val)) {
      colors[key] = `#${val}`;
    }
  }
  return colors;
}

function applyColorTransforms(hex: string, colorEl: Element): string {
  let r = parseInt(hex.slice(1, 3), 16);
  let g = parseInt(hex.slice(3, 5), 16);
  let b = parseInt(hex.slice(5, 7), 16);
  let alpha = 1;

  for (const mod of directChildren(colorEl)) {
    const name = localName(mod);
    const rawVal = Number(mod.getAttribute("val") ?? "0") / 100000;
    if (name === "alpha") {
      alpha = Math.max(0, Math.min(1, rawVal));
    } else if (name === "tint") {
      r = Math.round(r + (255 - r) * (1 - rawVal));
      g = Math.round(g + (255 - g) * (1 - rawVal));
      b = Math.round(b + (255 - b) * (1 - rawVal));
    } else if (name === "shade") {
      r = Math.round(r * rawVal);
      g = Math.round(g * rawVal);
      b = Math.round(b * rawVal);
    } else if (name === "lumMod") {
      r = Math.round(r * rawVal);
      g = Math.round(g * rawVal);
      b = Math.round(b * rawVal);
    } else if (name === "lumOff") {
      const off = Math.round(255 * rawVal);
      r = Math.min(255, Math.max(0, r + off));
      g = Math.min(255, Math.max(0, g + off));
      b = Math.min(255, Math.max(0, b + off));
    }
  }

  r = Math.min(255, Math.max(0, r));
  g = Math.min(255, Math.max(0, g));
  b = Math.min(255, Math.max(0, b));

  if (alpha < 1) {
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function resolveColor(colorContainer: Element | null, theme: ThemeColors, clrMap?: Record<string, string>): string | null {
  if (!colorContainer) return null;
  const srgb = firstChild(colorContainer, "srgbClr");
  if (srgb) {
    const val = srgb.getAttribute("val");
    if (val && /^[0-9a-fA-F]{6}$/.test(val)) {
      return applyColorTransforms(`#${val}`, srgb);
    }
  }
  const scheme = firstChild(colorContainer, "schemeClr");
  if (scheme) {
    const val = scheme.getAttribute("val") ?? "";
    const alias: Record<string, string> = clrMap ?? {
      tx1: "dk1",
      tx2: "dk2",
      bg1: "lt1",
      bg2: "lt2",
    };
    const key = alias[val] ?? val;
    const base = theme[key];
    if (base) return applyColorTransforms(base, scheme);
  }
  return null;
}

function parseColorMap(doc: Document | null, baseMap?: Record<string, string>): Record<string, string> {
  const map: Record<string, string> = {
    ...(baseMap ?? {
      tx1: "dk1",
      tx2: "dk2",
      bg1: "lt1",
      bg2: "lt2",
      accent1: "accent1",
      accent2: "accent2",
      accent3: "accent3",
      accent4: "accent4",
      accent5: "accent5",
      accent6: "accent6",
      hlink: "hlink",
      folHlink: "folHlink",
    }),
  };
  if (!doc) return map;
  const clrMapEl = firstChild(doc.documentElement, "clrMap");
  const clrMapOvr = firstChild(doc.documentElement, "clrMapOvr");
  const ovrMapping = firstChild(clrMapOvr, "overrideClrMapping");
  const target = ovrMapping ?? clrMapEl;
  if (target) {
    for (let i = 0; i < target.attributes.length; i++) {
      const attr = target.attributes[i];
      map[attr.name] = attr.value;
    }
  }
  return map;
}

function getMediaDataUrl(
  entries: Map<string, Uint8Array>,
  rels: RelsMap,
  rId: string | null,
  cache: Map<string, string>
): string | null {
  if (!rId) return null;
  const target = rels.get(rId);
  if (!target) return null;
  if (cache.has(target)) return cache.get(target)!;
  const bytes = entries.get(target);
  if (!bytes) return null;
  const ext = target.split(".").pop()?.toLowerCase() ?? "png";
  const mime = MIME_BY_EXT[ext] ?? "image/png";
  const url = `data:${mime};base64,${uint8ToBase64(bytes)}`;
  cache.set(target, url);
  return url;
}

function parseFillCss(
  spPr: Element | null,
  rels: RelsMap,
  entries: Map<string, Uint8Array>,
  theme: ThemeColors,
  mediaCache: Map<string, string>,
  clrMap?: Record<string, string>
): string | null {
  if (!spPr) return null;
  if (firstChild(spPr, "noFill")) return "transparent";
  const solid = firstChild(spPr, "solidFill");
  if (solid) return resolveColor(solid, theme, clrMap);

  const grad = firstChild(spPr, "gradFill");
  if (grad) {
    const gsLst = firstChild(grad, "gsLst");
    const stops: string[] = [];
    if (gsLst) {
      for (const gs of directChildren(gsLst, "gs")) {
        const pos = Math.round((Number(gs.getAttribute("pos") ?? "0") / 100000) * 100);
        const c = resolveColor(gs, theme, clrMap);
        if (c) stops.push(`${c} ${pos}%`);
      }
    }
    const lin = firstChild(grad, "lin");
    const ang = lin ? Math.round(Number(lin.getAttribute("ang") ?? "0") / 60000) : 180;
    if (stops.length >= 2) {
      return `linear-gradient(${(ang + 90) % 360}deg, ${stops.join(", ")})`;
    }
    if (stops.length === 1) return stops[0].split(" ")[0];
  }

  const blipFill = firstChild(spPr, "blipFill");
  if (blipFill) {
    const blip = firstChild(blipFill, "blip");
    const rId = blip?.getAttribute("r:embed") || blip?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed") || null;
    const url = getMediaDataUrl(entries, rels, rId, mediaCache);
    if (url) return `url('${url}') center / cover no-repeat`;
  }
  return null;
}

function parseBgCss(
  doc: Document | null,
  rels: RelsMap,
  entries: Map<string, Uint8Array>,
  theme: ThemeColors,
  mediaCache: Map<string, string>,
  clrMap?: Record<string, string>
): string | null {
  if (!doc) return null;
  const cSld = findDescendant(doc.documentElement, "cSld");
  const bg = firstChild(cSld, "bg");
  if (!bg) return null;
  const bgPr = firstChild(bg, "bgPr");
  if (bgPr) {
    const fill = parseFillCss(bgPr, rels, entries, theme, mediaCache, clrMap);
    return fill && fill !== "transparent" ? fill : null;
  }
  const bgRef = firstChild(bg, "bgRef");
  if (bgRef) return resolveColor(bgRef, theme, clrMap);
  return null;
}

interface Xfrm {
  x: number;
  y: number;
  w: number;
  h: number;
  rotDeg: number;
}

function parseXfrm(spPr: Element | null): Xfrm | null {
  if (!spPr) return null;
  const xfrm = firstChild(spPr, "xfrm");
  if (!xfrm) return null;
  const off = firstChild(xfrm, "off");
  const ext = firstChild(xfrm, "ext");
  if (!off || !ext) return null;
  const x = Number(off.getAttribute("x") ?? "0");
  const y = Number(off.getAttribute("y") ?? "0");
  const w = Number(ext.getAttribute("cx") ?? "0");
  const h = Number(ext.getAttribute("cy") ?? "0");
  if (w <= 0 && h <= 0) return null;
  const rotDeg = Number(xfrm.getAttribute("rot") ?? "0") / 60000;
  return { x, y, w, h, rotDeg };
}

function buildPlaceholderMap(doc: Document | null): Map<string, { xfrm?: Xfrm; defaultColor?: string; defaultSzPt?: number }> {
  const map = new Map<string, { xfrm?: Xfrm; defaultColor?: string; defaultSzPt?: number }>();
  if (!doc) return map;
  const spTree = findDescendant(doc.documentElement, "spTree");
  if (!spTree) return map;
  for (const sp of directChildren(spTree, "sp")) {
    const nvSpPr = firstChild(sp, "nvSpPr");
    const nvPr = firstChild(nvSpPr, "nvPr");
    const ph = firstChild(nvPr, "ph");
    if (!ph) continue;
    const phType = ph.getAttribute("type") || "body";
    const phIdx = ph.getAttribute("idx") || "";
    const key = `${phType}:${phIdx}`;
    const xfrm = parseXfrm(firstChild(sp, "spPr")) ?? undefined;
    const txBody = firstChild(sp, "txBody");
    const lstStyle = firstChild(txBody, "lstStyle");
    const lvl1 = firstChild(lstStyle, "lvl1pPr");
    const defRPr = firstChild(lvl1, "defRPr");
    const szAttr = defRPr?.getAttribute("sz");
    const defaultSzPt = szAttr ? Number(szAttr) / 100 : undefined;
    map.set(key, { xfrm, defaultSzPt });
    if (!map.has(phType)) map.set(phType, { xfrm, defaultSzPt });
  }
  return map;
}

function renderTextBody(
  txBody: Element | null,
  slideWidthPt: number,
  theme: ThemeColors,
  fallbackSzPt: number,
  fallbackColor: string,
  clrMap?: Record<string, string>
): { html: string; text: string } {
  if (!txBody) return { html: "", text: "" };
  const bodyPr = firstChild(txBody, "bodyPr");
  const anchor = bodyPr?.getAttribute("anchor") ?? "t";
  const justify = anchor === "ctr" ? "center" : anchor === "b" ? "flex-end" : "flex-start";

  const lIns = Number(bodyPr?.getAttribute("lIns") ?? "91440") / slideWidthPt / EMU_PER_PT * 100;
  const rIns = Number(bodyPr?.getAttribute("rIns") ?? "91440") / slideWidthPt / EMU_PER_PT * 100;
  const tIns = Number(bodyPr?.getAttribute("tIns") ?? "45720") / slideWidthPt / EMU_PER_PT * 100;
  const bIns = Number(bodyPr?.getAttribute("bIns") ?? "45720") / slideWidthPt / EMU_PER_PT * 100;

  const paragraphs = directChildren(txBody, "p");
  const pHtmls: string[] = [];
  const textLines: string[] = [];

  for (const p of paragraphs) {
    const pPr = firstChild(p, "pPr");
    const algn = pPr?.getAttribute("algn") ?? "l";
    const textAlign = algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "just" ? "justify" : "left";
    const buChar = firstChild(pPr, "buChar")?.getAttribute("char");
    const buNone = firstChild(pPr, "buNone");
    const lvl = Number(pPr?.getAttribute("lvl") ?? "0");
    const marginLeftCqw = lvl * 1.6;

    const runsHtml: string[] = [];
    let lineText = "";
    if (!buNone && buChar) {
      runsHtml.push(`<span style="margin-right:0.4em">${escapeHtml(buChar)}</span>`);
    }

    for (const child of directChildren(p)) {
      const tag = localName(child);
      if (tag === "r" || tag === "fld") {
        const rPr = firstChild(child, "rPr");
        const tEl = firstChild(child, "t");
        const rawText = tEl?.textContent ?? "";
        if (!rawText) continue;
        lineText += rawText;

        const szPt = rPr?.getAttribute("sz") ? Number(rPr.getAttribute("sz")) / 100 : fallbackSzPt;
        const fontSizeCqw = ((szPt / slideWidthPt) * 100).toFixed(3);
        const bold = rPr?.getAttribute("b") === "1";
        const italic = rPr?.getAttribute("i") === "1";
        const underline = rPr?.getAttribute("u") && rPr.getAttribute("u") !== "none";
        const strike = rPr?.getAttribute("strike") && rPr.getAttribute("strike") !== "noStrike";
        const color = resolveColor(firstChild(rPr, "solidFill"), theme, clrMap) ?? fallbackColor;

        const latin = firstChild(rPr, "latin")?.getAttribute("typeface");
        const ea = firstChild(rPr, "ea")?.getAttribute("typeface");
        const fontFamily = [ea, latin].filter((f) => f && !f.startsWith("+")).map((f) => `'${escapeHtml(f!).replace(/'/g, "")}'`).join(", ");

        const styles = [
          `font-size:${fontSizeCqw}cqw`,
          `color:${color}`,
          bold ? "font-weight:700" : "font-weight:400",
          italic ? "font-style:italic" : "",
          underline || strike ? `text-decoration:${[underline ? "underline" : "", strike ? "line-through" : ""].filter(Boolean).join(" ")}` : "",
          fontFamily ? `font-family:${fontFamily}, 'Malgun Gothic', 'Noto Sans KR', sans-serif` : "",
        ].filter(Boolean).join(";");

        runsHtml.push(`<span style="${styles}">${escapeHtml(rawText)}</span>`);
      } else if (tag === "br") {
        runsHtml.push("<br/>");
        lineText += "\n";
      }
    }

    if (lineText.trim()) textLines.push(lineText);
    const emptyHeight = runsHtml.length === 0 ? `font-size:${((fallbackSzPt * 0.5 / slideWidthPt) * 100).toFixed(3)}cqw;line-height:1;` : "line-height:1.18;";
    pHtmls.push(
      `<div style="text-align:${textAlign};margin:0;padding-left:${marginLeftCqw.toFixed(2)}cqw;${emptyHeight}">${runsHtml.join("") || "&nbsp;"}</div>`
    );
  }

  const html = `<div style="width:100%;height:100%;display:flex;flex-direction:column;justify-content:${justify};box-sizing:border-box;padding:${tIns.toFixed(2)}cqw ${rIns.toFixed(2)}cqw ${bIns.toFixed(2)}cqw ${lIns.toFixed(2)}cqw;overflow:visible;word-break:keep-all;overflow-wrap:break-word;">${pHtmls.join("")}</div>`;
  return { html, text: textLines.join("\n") };
}

function shapeGeometryCss(prst: string | null | undefined): string {
  switch (prst) {
    case "roundRect":
      return "border-radius:1.2cqw;";
    case "ellipse":
      return "border-radius:50%;";
    case "rightArrow":
      return "clip-path:polygon(0% 25%,55% 25%,55% 0%,100% 50%,55% 100%,55% 75%,0% 75%);";
    case "leftArrow":
      return "clip-path:polygon(45% 0%,45% 25%,100% 25%,100% 75%,45% 75%,45% 100%,0% 50%);";
    case "upArrow":
      return "clip-path:polygon(50% 0%,100% 45%,75% 45%,75% 100%,25% 100%,25% 45%,0% 45%);";
    case "downArrow":
      return "clip-path:polygon(25% 0%,75% 0%,75% 55%,100% 55%,50% 100%,0% 55%,25% 55%);";
    case "triangle":
      return "clip-path:polygon(50% 0%,100% 100%,0% 100%);";
    default:
      return "";
  }
}

function borderCssFromSpPr(spPr: Element | null, slideWidthPt: number, theme: ThemeColors, clrMap?: Record<string, string>): string {
  const ln = firstChild(spPr, "ln");
  if (!ln || firstChild(ln, "noFill")) return "";
  const color = resolveColor(firstChild(ln, "solidFill"), theme, clrMap);
  if (!color) return "";
  const wEmu = Number(ln.getAttribute("w") ?? "12700");
  const wCqw = Math.max(0.08, (wEmu / EMU_PER_PT / slideWidthPt) * 100);
  return `border:${wCqw.toFixed(3)}cqw solid ${color};`;
}

function posStyle(xfrm: Xfrm, slideCx: number, slideCy: number): string {
  const left = (xfrm.x / slideCx) * 100;
  const top = (xfrm.y / slideCy) * 100;
  const width = (xfrm.w / slideCx) * 100;
  const height = (xfrm.h / slideCy) * 100;
  const rot = xfrm.rotDeg ? `transform:rotate(${xfrm.rotDeg.toFixed(2)}deg);` : "";
  return `position:absolute;left:${left.toFixed(3)}%;top:${top.toFixed(3)}%;width:${width.toFixed(3)}%;height:${height.toFixed(3)}%;box-sizing:border-box;${rot}`;
}

function mapGroupXfrm(child: Xfrm, grpXfrm: Xfrm, chOff: { x: number; y: number }, chExt: { w: number; h: number }): Xfrm {
  const sx = chExt.w > 0 ? grpXfrm.w / chExt.w : 1;
  const sy = chExt.h > 0 ? grpXfrm.h / chExt.h : 1;
  return {
    x: grpXfrm.x + (child.x - chOff.x) * sx,
    y: grpXfrm.y + (child.y - chOff.y) * sy,
    w: child.w * sx,
    h: child.h * sy,
    rotDeg: child.rotDeg + grpXfrm.rotDeg,
  };
}

function renderShapeTree(
  container: Element,
  ctx: {
    entries: Map<string, Uint8Array>;
    rels: RelsMap;
    theme: ThemeColors;
    clrMap: Record<string, string>;
    mediaCache: Map<string, string>;
    slideCx: number;
    slideCy: number;
    slideWidthPt: number;
    isDarkBg: boolean;
    layoutPhs: Map<string, { xfrm?: Xfrm; defaultColor?: string; defaultSzPt?: number }>;
    masterPhs: Map<string, { xfrm?: Xfrm; defaultColor?: string; defaultSzPt?: number }>;
    skipPlaceholders?: boolean;
  },
  groupTransform?: (x: Xfrm) => Xfrm
): { htmls: string[]; texts: string[] } {
  const htmls: string[] = [];
  const texts: string[] = [];
  const defaultTextColor = ctx.isDarkBg ? "#ffffff" : (ctx.theme.dk1 || "#111827");

  for (const el of directChildren(container)) {
    const tag = localName(el);

    if (tag === "grpSp") {
      const grpSpPr = firstChild(el, "grpSpPr");
      const rawGrp = parseXfrm(grpSpPr);
      const xfrmEl = firstChild(grpSpPr, "xfrm");
      const chOffEl = firstChild(xfrmEl, "chOff");
      const chExtEl = firstChild(xfrmEl, "chExt");
      if (rawGrp && chOffEl && chExtEl) {
        const grp = groupTransform ? groupTransform(rawGrp) : rawGrp;
        const chOff = { x: Number(chOffEl.getAttribute("x") ?? "0"), y: Number(chOffEl.getAttribute("y") ?? "0") };
        const chExt = { w: Number(chExtEl.getAttribute("cx") ?? "1"), h: Number(chExtEl.getAttribute("cy") ?? "1") };
        const res = renderShapeTree(el, ctx, (c) => mapGroupXfrm(c, grp, chOff, chExt));
        htmls.push(...res.htmls);
        texts.push(...res.texts);
      }
      continue;
    }

    if (tag === "pic") {
      const spPr = firstChild(el, "spPr");
      let xfrm = parseXfrm(spPr);
      if (!xfrm) continue;
      if (groupTransform) xfrm = groupTransform(xfrm);
      const blipFill = firstChild(el, "blipFill");
      const blip = firstChild(blipFill, "blip");
      const rId =
        blip?.getAttribute("r:embed") ||
        blip?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed") ||
        null;
      const src = getMediaDataUrl(ctx.entries, ctx.rels, rId, ctx.mediaCache);
      if (!src) continue;
      const border = borderCssFromSpPr(spPr, ctx.slideWidthPt, ctx.theme, ctx.clrMap);
      const prst = firstChild(spPr, "prstGeom")?.getAttribute("prst");
      const geomCss = shapeGeometryCss(prst);
      htmls.push(
        `<div style="${posStyle(xfrm, ctx.slideCx, ctx.slideCy)}${border}${geomCss}overflow:hidden;"><img src="${src}" alt="" style="width:100%;height:100%;object-fit:fill;display:block;"/></div>`
      );
      continue;
    }

    if (tag === "sp") {
      const nvSpPr = firstChild(el, "nvSpPr");
      const nvPr = firstChild(nvSpPr, "nvPr");
      const ph = firstChild(nvPr, "ph");
      if (ctx.skipPlaceholders && ph) continue;

      const phType = ph?.getAttribute("type") || (ph ? "body" : "");
      const phIdx = ph?.getAttribute("idx") || "";
      const phInfo = ph
        ? ctx.layoutPhs.get(`${phType}:${phIdx}`) ?? ctx.layoutPhs.get(phType) ?? ctx.masterPhs.get(`${phType}:${phIdx}`) ?? ctx.masterPhs.get(phType)
        : undefined;

      const spPr = firstChild(el, "spPr");
      let xfrm = parseXfrm(spPr) ?? phInfo?.xfrm ?? null;
      if (!xfrm) continue;
      if (groupTransform) xfrm = groupTransform(xfrm);

      let fill = parseFillCss(spPr, ctx.rels, ctx.entries, ctx.theme, ctx.mediaCache, ctx.clrMap);
      if (!fill) {
        const styleEl = firstChild(el, "style");
        const fillRef = firstChild(styleEl, "fillRef");
        if (fillRef && fillRef.getAttribute("idx") !== "0") {
          fill = resolveColor(fillRef, ctx.theme, ctx.clrMap);
        }
      }
      const border = borderCssFromSpPr(spPr, ctx.slideWidthPt, ctx.theme, ctx.clrMap);
      const prst = firstChild(spPr, "prstGeom")?.getAttribute("prst");
      const geomCss = shapeGeometryCss(prst);
      const bgStyle = fill && fill !== "transparent" ? `background:${fill};` : "";

      const isTitlePh = phType === "title" || phType === "ctrTitle";
      const fallbackSzPt = phInfo?.defaultSzPt ?? (isTitlePh ? 36 : 18);
      const txBody = firstChild(el, "txBody");
      const { html: textHtml, text } = renderTextBody(txBody, ctx.slideWidthPt, ctx.theme, fallbackSzPt, defaultTextColor, ctx.clrMap);
      if (text) texts.push(text);

      if (bgStyle || border || text) {
        htmls.push(`<div style="${posStyle(xfrm, ctx.slideCx, ctx.slideCy)}${bgStyle}${border}${geomCss}">${textHtml}</div>`);
      }
      continue;
    }

    if (tag === "graphicFrame") {
      const rawXfrm = parseXfrm(el);
      if (!rawXfrm) continue;
      const xfrm = groupTransform ? groupTransform(rawXfrm) : rawXfrm;
      const tbl = findDescendant(el, "tbl");
      if (tbl) {
        const rows = directChildren(tbl, "tr");
        const trHtmls: string[] = [];
        for (const tr of rows) {
          const tdHtmls: string[] = [];
          for (const tc of directChildren(tr, "tc")) {
            const tcPr = firstChild(tc, "tcPr");
            const tcFill = parseFillCss(tcPr, ctx.rels, ctx.entries, ctx.theme, ctx.mediaCache, ctx.clrMap);
            const tcTx = renderTextBody(firstChild(tc, "txBody"), ctx.slideWidthPt, ctx.theme, 12, defaultTextColor, ctx.clrMap);
            if (tcTx.text) texts.push(tcTx.text);
            tdHtmls.push(
              `<td style="border:1px solid rgba(148,163,184,0.45);padding:0.4cqw;vertical-align:middle;${tcFill ? `background:${tcFill};` : ""}">${tcTx.html}</td>`
            );
          }
          trHtmls.push(`<tr>${tdHtmls.join("")}</tr>`);
        }
        htmls.push(
          `<div style="${posStyle(xfrm, ctx.slideCx, ctx.slideCy)}overflow:hidden;"><table style="width:100%;height:100%;border-collapse:collapse;table-layout:fixed;">${trHtmls.join("")}</table></div>`
        );
      }
    }
  }

  return { htmls, texts };
}

function isDarkColor(css: string): boolean {
  const m = css.match(/#([0-9a-f]{6})/i) || css.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return false;
  let r: number, g: number, b: number;
  if (m[1].length === 6) {
    r = parseInt(m[1].slice(0, 2), 16);
    g = parseInt(m[1].slice(2, 4), 16);
    b = parseInt(m[1].slice(4, 6), 16);
  } else {
    r = Number(m[1]);
    g = Number(m[2]);
    b = Number(m[3]);
  }
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.45;
}

function naturalSlideOrder(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const na = Number(a.match(/slide(\d+)\.xml$/)?.[1] ?? "0");
    const nb = Number(b.match(/slide(\d+)\.xml$/)?.[1] ?? "0");
    return na - nb;
  });
}

export async function renderPptxDocument(blob: Blob): Promise<RenderedPptxDocument> {
  const buffer = await blob.arrayBuffer();
  const entries = await readZipEntries(buffer);
  const theme = parseThemeColors(entries);
  const mediaCache = new Map<string, string>();

  const presDoc = parseXml(entries, "ppt/presentation.xml");
  const presRels = parseRels(entries, "ppt/presentation.xml");
  const sldSz = presDoc ? findDescendant(presDoc.documentElement, "sldSz") : null;
  const slideCx = Number(sldSz?.getAttribute("cx") ?? DEFAULT_WIDTH_EMU) || DEFAULT_WIDTH_EMU;
  const slideCy = Number(sldSz?.getAttribute("cy") ?? DEFAULT_HEIGHT_EMU) || DEFAULT_HEIGHT_EMU;
  const slideWidthPt = slideCx / EMU_PER_PT;
  const aspectRatio = `${slideCx} / ${slideCy}`;

  let slidePaths: string[] = [];
  if (presDoc) {
    const sldIdLst = findDescendant(presDoc.documentElement, "sldIdLst");
    if (sldIdLst) {
      for (const sldId of directChildren(sldIdLst, "sldId")) {
        const rId =
          sldId.getAttribute("r:id") ||
          sldId.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
        const target = rId ? presRels.get(rId) : undefined;
        if (target && entries.has(target)) slidePaths.push(target);
      }
    }
  }
  if (slidePaths.length === 0) {
    slidePaths = naturalSlideOrder(
      Array.from(entries.keys()).filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    );
  }

  const slides: RenderedPptxSlide[] = [];

  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const slideDoc = parseXml(entries, slidePath);
    if (!slideDoc) continue;
    const slideRels = parseRels(entries, slidePath);

    let layoutPath: string | undefined;
    let notesPath: string | undefined;
    for (const target of slideRels.values()) {
      if (/slideLayouts\/slideLayout\d+\.xml$/i.test(target)) layoutPath = target;
      else if (/notesSlides\/notesSlide\d+\.xml$/i.test(target)) notesPath = target;
    }

    const layoutDoc = layoutPath ? parseXml(entries, layoutPath) : null;
    const layoutRels = layoutPath ? parseRels(entries, layoutPath) : new Map<string, string>();
    let masterPath: string | undefined;
    for (const target of layoutRels.values()) {
      if (/slideMasters\/slideMaster\d+\.xml$/i.test(target)) masterPath = target;
    }
    const masterDoc = masterPath ? parseXml(entries, masterPath) : null;
    const masterRels = masterPath ? parseRels(entries, masterPath) : new Map<string, string>();

    const masterClrMap = parseColorMap(masterDoc);
    const layoutClrMap = parseColorMap(layoutDoc, masterClrMap);
    const slideClrMap = parseColorMap(slideDoc, layoutClrMap);

    const backgroundCss =
      parseBgCss(slideDoc, slideRels, entries, theme, mediaCache, slideClrMap) ??
      parseBgCss(layoutDoc, layoutRels, entries, theme, mediaCache, layoutClrMap) ??
      parseBgCss(masterDoc, masterRels, entries, theme, mediaCache, masterClrMap) ??
      "#ffffff";

    const isDarkBg = isDarkColor(backgroundCss);
    const layoutPhs = buildPlaceholderMap(layoutDoc);
    const masterPhs = buildPlaceholderMap(masterDoc);

    const htmlParts: string[] = [];
    const textParts: string[] = [];

    const showMasterSp = slideDoc.documentElement.getAttribute("showMasterSp") !== "0";
    if (showMasterSp && masterDoc) {
      const mTree = findDescendant(masterDoc.documentElement, "spTree");
      if (mTree) {
        const res = renderShapeTree(mTree, {
          entries,
          rels: masterRels,
          theme,
          clrMap: masterClrMap,
          mediaCache,
          slideCx,
          slideCy,
          slideWidthPt,
          isDarkBg,
          layoutPhs,
          masterPhs,
          skipPlaceholders: true,
        });
        htmlParts.push(...res.htmls);
      }
    }
    if (layoutDoc) {
      const lTree = findDescendant(layoutDoc.documentElement, "spTree");
      if (lTree) {
        const res = renderShapeTree(lTree, {
          entries,
          rels: layoutRels,
          theme,
          clrMap: layoutClrMap,
          mediaCache,
          slideCx,
          slideCy,
          slideWidthPt,
          isDarkBg,
          layoutPhs,
          masterPhs,
          skipPlaceholders: true,
        });
        htmlParts.push(...res.htmls);
      }
    }

    const sTree = findDescendant(slideDoc.documentElement, "spTree");
    if (sTree) {
      const res = renderShapeTree(sTree, {
        entries,
        rels: slideRels,
        theme,
        clrMap: slideClrMap,
        mediaCache,
        slideCx,
        slideCy,
        slideWidthPt,
        isDarkBg,
        layoutPhs,
        masterPhs,
      });
      htmlParts.push(...res.htmls);
      textParts.push(...res.texts);
    }

    let note = "";
    if (notesPath) {
      const notesDoc = parseXml(entries, notesPath);
      if (notesDoc) {
        const tNodes = notesDoc.getElementsByTagName("a:t");
        const parts: string[] = [];
        for (let k = 0; k < tNodes.length; k++) {
          const val = tNodes[k].textContent?.trim();
          if (val) parts.push(val);
        }
        note = parts.join(" ");
      }
    }

    const combinedText = textParts.join("\n").trim();
    const firstLine = combinedText.split(/\r?\n/).find((l) => l.trim())?.trim() || `슬라이드 ${i + 1}`;
    slides.push({
      index: i,
      title: firstLine.slice(0, 60),
      innerHtml: htmlParts.join(""),
      backgroundCss,
      note,
      text: combinedText,
    });
  }

  const slideCards = slides
    .map(
      (s) =>
        `<div class="pptx-slide-wrap"><div class="pptx-slide" style="aspect-ratio:${aspectRatio};background:${s.backgroundCss};">${s.innerHtml}</div><div class="pptx-slide-num">${s.index + 1} / ${slides.length}</div></div>`
    )
    .join("");

  const documentHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;min-height:100%;background:#e2e8f0;font-family:"Malgun Gothic","Noto Sans KR",system-ui,sans-serif}
.pptx-deck{display:flex;flex-direction:column;align-items:center;gap:24px;padding:24px;box-sizing:border-box}
.pptx-slide-wrap{width:100%;max-width:980px;display:flex;flex-direction:column;align-items:flex-end;gap:6px}
.pptx-slide{position:relative;width:100%;overflow:hidden;container-type:inline-size;box-shadow:0 12px 36px rgba(15,23,42,0.22);border-radius:6px}
.pptx-slide-num{font-size:12px;color:#475569;font-weight:600}
</style></head><body><div class="pptx-deck">${slideCards || '<p style="color:#475569">슬라이드가 없습니다.</p>'}</div></body></html>`;

  return {
    widthEmu: slideCx,
    heightEmu: slideCy,
    aspectRatio,
    slides,
    documentHtml,
  };
}
