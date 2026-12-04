// HWPX 파일을 ZIP에서 직접 파싱하여 A4 용지 레이아웃, 문단 정렬·서식, 표, 수식,
// 그리고 내부 이미지(BinData/*)가 반영된 HTML 문서로 렌더링한다.
import { sanitizeBoardHtml } from "./boardHtml";
import { readZipEntries } from "./hwpx";
import {
  extractHwpxImageMap,
  parseHwpxXmlToBlocks,
  stripHtmlTags,
  type HwpxCollabBlock,
  type HwpxImageBlock,
  type HwpxParagraphBlock,
  type HwpxTableBlock,
} from "./hwpxCollab";

export interface RenderedHwpxDocument {
  documentHtml: string;
  text: string;
}

const HWPUNIT_PER_MM = 7200 / 25.4;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parsePageSetup(sectionXml: string): {
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
} {
  const pagePr = sectionXml.match(/<(?:\w+:)?pagePr\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?pagePr>/i);
  const pageAttrs = pagePr?.[1] ?? "";
  const pageInner = pagePr?.[2] ?? "";
  const widthUnit = Number(pageAttrs.match(/\bwidth="(\d+)"/i)?.[1] ?? "59528");
  const heightUnit = Number(pageAttrs.match(/\bheight="(\d+)"/i)?.[1] ?? "84188");

  const marginAttrs = pageInner.match(/<(?:\w+:)?margin\b([^>]*)/i)?.[1] ?? "";
  const leftUnit = Number(marginAttrs.match(/\bleft="(\d+)"/i)?.[1] ?? "8504");
  const rightUnit = Number(marginAttrs.match(/\bright="(\d+)"/i)?.[1] ?? "8504");
  const topUnit = Number(marginAttrs.match(/\btop="(\d+)"/i)?.[1] ?? "5668");
  const bottomUnit = Number(marginAttrs.match(/\bbottom="(\d+)"/i)?.[1] ?? "4252");

  const w = Math.max(100, Math.round(widthUnit / HWPUNIT_PER_MM));
  const h = Math.max(100, Math.round(heightUnit / HWPUNIT_PER_MM));

  return {
    widthMm: w,
    heightMm: h,
    marginTopMm: Math.max(8, Math.round(topUnit / HWPUNIT_PER_MM)),
    marginRightMm: Math.max(8, Math.round(rightUnit / HWPUNIT_PER_MM)),
    marginBottomMm: Math.max(8, Math.round(bottomUnit / HWPUNIT_PER_MM)),
    marginLeftMm: Math.max(8, Math.round(leftUnit / HWPUNIT_PER_MM)),
  };
}

function renderParagraphHtml(b: HwpxParagraphBlock): string {
  const align = b.align ?? "left";
  const sizePt = b.sizePt ?? 10;
  const lineHeight = b.lineSpacingPct ? (b.lineSpacingPct / 100).toFixed(2) : "1.6";
  const marginTop = b.spaceBeforePt ? `${b.spaceBeforePt}pt` : "0";
  const marginBottom = b.spaceAfterPt ? `${b.spaceAfterPt}pt` : "3pt";
  const marginLeft = b.marginLeftPt ? `${b.marginLeftPt}pt` : "0";
  const marginRight = b.marginRightPt ? `${b.marginRightPt}pt` : "0";
  const fontFamily = b.fontFamily
    ? b.fontFamily.replace(/"/g, "'")
    : "'HamchoromBatang', 'Batang', 'Noto Serif KR', 'Malgun Gothic', serif";

  const styles = [
    `text-align:${align}`,
    `font-size:${sizePt}pt`,
    `line-height:${lineHeight}`,
    `margin:${marginTop} ${marginRight} ${marginBottom} ${marginLeft}`,
    `font-family:${fontFamily}`,
    b.bold ? "font-weight:700" : "",
    b.italic ? "font-style:italic" : "",
    b.underline || b.strikethrough
      ? `text-decoration:${[b.underline ? "underline" : "", b.strikethrough ? "line-through" : ""].filter(Boolean).join(" ")}`
      : "",
    b.color ? `color:${b.color}` : "color:#111827",
    b.paraBgColor ? `background:${b.paraBgColor}` : "",
    "word-break:keep-all",
    "overflow-wrap:break-word",
  ]
    .filter(Boolean)
    .join(";");

  const safeInner = b.text.trim() ? sanitizeBoardHtml(b.text) : "&nbsp;";
  return `<p style="${styles}">${safeInner}</p>`;
}

function renderTableHtml(b: HwpxTableBlock): string {
  const widthPct = b.widthPercent ?? 100;
  const borderColor = b.borderColor || "#64748b";
  const rowsHtml = b.rows
    .map((row) => {
      const cellsHtml = row
        .filter((cell) => !cell.mergedHidden)
        .map((cell) => {
          const attrs = [
            cell.colSpan && cell.colSpan > 1 ? `colspan="${cell.colSpan}"` : "",
            cell.rowSpan && cell.rowSpan > 1 ? `rowspan="${cell.rowSpan}"` : "",
          ]
            .filter(Boolean)
            .join(" ");
          const cellStyles = [
            `border:1px solid ${borderColor}`,
            "padding:4px 8px",
            "vertical-align:middle",
            `text-align:${cell.align ?? "left"}`,
            cell.bold ? "font-weight:700" : "",
            cell.bgColor ? `background:${cell.bgColor}` : "",
            cell.color ? `color:${cell.color}` : "",
            cell.widthPercent ? `width:${cell.widthPercent}%` : "",
          ]
            .filter(Boolean)
            .join(";");
          const cellBody = cell.text.trim() ? sanitizeBoardHtml(cell.text) : "&nbsp;";
          return `<td ${attrs} style="${cellStyles}">${cellBody}</td>`;
        })
        .join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("");

  const captionHtml = b.caption
    ? `<div style="font-size:9pt;color:#475569;margin-bottom:4px;text-align:center;">${escapeHtml(b.caption)}</div>`
    : "";

  return `<div style="margin:8pt 0;">${captionHtml}<table style="width:${widthPct}%;border-collapse:collapse;table-layout:fixed;font-size:9.5pt;">${rowsHtml}</table></div>`;
}

function renderImageHtml(b: HwpxImageBlock): string {
  if (!b.src) return "";
  const align = b.align === "center" ? "center" : b.align === "right" ? "right" : "left";
  const maxW = b.widthPercent ? `${b.widthPercent}%` : "100%";
  const captionHtml = b.caption
    ? `<div style="font-size:9pt;color:#475569;margin-top:4px;text-align:${align};">${escapeHtml(b.caption)}</div>`
    : "";
  return `<div style="margin:10pt 0;text-align:${align};"><img src="${b.src}" alt="" style="max-width:${maxW};height:auto;display:inline-block;"/>${captionHtml}</div>`;
}

export async function renderHwpxDocument(blob: Blob): Promise<RenderedHwpxDocument> {
  const buffer = await blob.arrayBuffer();
  const entries = await readZipEntries(buffer);
  const imageMap = extractHwpxImageMap(entries);

  const decoder = new TextDecoder("utf-8");
  const headerBytes = entries.get("Contents/header.xml") ?? entries.get("header.xml");
  const headerXml = headerBytes ? decoder.decode(headerBytes) : "";

  const sectionPaths = Array.from(entries.keys())
    .filter((k) => /^(?:Contents\/)?section\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/section(\d+)\.xml$/i)?.[1] ?? "0");
      const nb = Number(b.match(/section(\d+)\.xml$/i)?.[1] ?? "0");
      return na - nb;
    });

  if (sectionPaths.length === 0) {
    throw new Error("HWPX 본문 섹션을 찾을 수 없습니다.");
  }

  const firstSectionXml = decoder.decode(entries.get(sectionPaths[0])!);
  const setup = parsePageSetup(firstSectionXml);

  const pages: string[][] = [[]];
  const plainLines: string[] = [];

  for (const secPath of sectionPaths) {
    const secXml = decoder.decode(entries.get(secPath)!);
    const blocks: HwpxCollabBlock[] = parseHwpxXmlToBlocks(secXml, headerXml, imageMap);

    for (const block of blocks) {
      if (block.type === "paragraph") {
        if (block.pageBreak && pages[pages.length - 1].length > 0) {
          pages.push([]);
        }
        pages[pages.length - 1].push(renderParagraphHtml(block));
        const plain = stripHtmlTags(block.text).trim();
        if (plain) plainLines.push(plain);
      } else if (block.type === "table") {
        pages[pages.length - 1].push(renderTableHtml(block));
        for (const r of block.rows) {
          const rowText = r
            .filter((c) => !c.mergedHidden)
            .map((c) => stripHtmlTags(c.text).trim())
            .filter(Boolean)
            .join(" | ");
          if (rowText) plainLines.push(rowText);
        }
      } else if (block.type === "image") {
        const imgHtml = renderImageHtml(block);
        if (imgHtml) pages[pages.length - 1].push(imgHtml);
      } else if (block.type === "equation") {
        pages[pages.length - 1].push(
          `<div style="margin:6pt 0;padding:4pt 8pt;background:#f8fafc;border-radius:4px;font-family:'Cambria Math',serif;font-size:10pt;">${escapeHtml(block.script)}</div>`
        );
        if (block.script.trim()) plainLines.push(block.script.trim());
      }
    }
  }

  const pagesHtml = pages
    .map(
      (parts, idx) =>
        `<div class="hwpx-page-wrap"><div class="hwpx-page">${parts.join("") || '<p style="color:#94a3b8;">(빈 페이지)</p>'}</div><div class="hwpx-page-num">${idx + 1} / ${pages.length}</div></div>`
    )
    .join("");

  const documentHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;min-height:100%;background:#e2e8f0;font-family:'HamchoromBatang','Batang','Noto Serif KR','Malgun Gothic',serif;color:#111827}
.hwpx-deck{display:flex;flex-direction:column;align-items:center;gap:24px;padding:24px;box-sizing:border-box}
.hwpx-page-wrap{display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:100%}
.hwpx-page{width:${setup.widthMm}mm;min-height:${setup.heightMm}mm;max-width:100%;box-sizing:border-box;background:#ffffff;padding:${setup.marginTopMm}mm ${setup.marginRightMm}mm ${setup.marginBottomMm}mm ${setup.marginLeftMm}mm;box-shadow:0 12px 36px rgba(15,23,42,0.18);border-radius:2px}
.hwpx-page-num{font-size:12px;color:#475569;font-family:system-ui,sans-serif;font-weight:600}
</style></head><body><div class="hwpx-deck">${pagesHtml}</div></body></html>`;

  return {
    documentHtml,
    text: plainLines.join("\n"),
  };
}
