// XLSX/XLSM(OOXML) 파일을 ZIP에서 직접 파싱하여 시트별 표 데이터로 변환한다.
// 대용량 시트 전환 시 브라우저가 멈추지 않도록 시트별로 구조화된 셀 배열만 반환한다.
import { readZipEntries } from "./hwpx";

export interface XlsxCell {
  value: string;
  colSpan?: number;
  rowSpan?: number;
  hidden?: boolean;
  isNumeric?: boolean;
}

export interface ParsedXlsxSheet {
  name: string;
  totalRows: number;
  maxCol: number;
  rows: XlsxCell[][];
}

export interface ParsedXlsxWorkbook {
  sheets: ParsedXlsxSheet[];
  text: string;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function indexToColLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = ref.match(/^([A-Z]+)(\d+)$/i);
  if (!m) return null;
  return {
    col: colLettersToIndex(m[1].toUpperCase()),
    row: Number(m[2]) - 1,
  };
}

function parseXml(entries: Map<string, Uint8Array>, path: string): Document | null {
  const bytes = entries.get(path);
  if (!bytes) return null;
  const text = new TextDecoder("utf-8").decode(bytes);
  return new DOMParser().parseFromString(text, "application/xml");
}

function resolveZipPath(baseFilePath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFilePath.split("/");
  parts.pop();
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

const BUILTIN_NUM_FMTS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
};

function parseNumFormats(entries: Map<string, Uint8Array>): string[] {
  const doc = parseXml(entries, "xl/styles.xml");
  if (!doc) return [];
  const customFmts = new Map<number, string>();
  const numFmts = doc.getElementsByTagName("numFmt");
  for (let i = 0; i < numFmts.length; i++) {
    const id = Number(numFmts[i].getAttribute("numFmtId") ?? "-1");
    const code = numFmts[i].getAttribute("formatCode") ?? "";
    if (id >= 0 && code) customFmts.set(id, code);
  }
  const cellXfs = doc.getElementsByTagName("cellXfs")[0];
  if (!cellXfs) return [];
  const xfs = cellXfs.getElementsByTagName("xf");
  const out: string[] = [];
  for (let i = 0; i < xfs.length; i++) {
    const id = Number(xfs[i].getAttribute("numFmtId") ?? "0");
    out.push(customFmts.get(id) ?? BUILTIN_NUM_FMTS[id] ?? "General");
  }
  return out;
}

function formatExcelNumber(raw: string, formatCode: string): string {
  if (!raw || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw.trim())) return raw;
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;

  // IEEE-754 부동소수점 오차(...0000000001 / ...9999999999) 제거
  const cleanNum = Number(num.toPrecision(12));
  const primary = (formatCode.split(";")[0] ?? "General").replace(/"[^"]*"/g, "");

  if (!primary || primary === "General") {
    return String(cleanNum);
  }
  if (primary.includes("%")) {
    const decMatch = primary.match(/\.([0#]+)/);
    const decimals = decMatch ? decMatch[1].length : 0;
    const pct = Number((cleanNum * 100).toPrecision(12));
    return `${decimals > 0 ? pct.toFixed(decimals) : String(Math.round(pct))}%`;
  }
  const decMatch = primary.match(/\.([0#]+)/);
  if (decMatch) {
    const requiredZeros = (decMatch[1].match(/0/g) ?? []).length;
    const maxDecimals = decMatch[1].length;
    if (requiredZeros === maxDecimals) {
      return cleanNum.toLocaleString("en-US", {
        useGrouping: primary.includes(","),
        minimumFractionDigits: requiredZeros,
        maximumFractionDigits: maxDecimals,
      });
    }
    return cleanNum.toLocaleString("en-US", {
      useGrouping: primary.includes(","),
      minimumFractionDigits: requiredZeros,
      maximumFractionDigits: maxDecimals,
    });
  }
  if (primary.includes(",")) {
    return Math.round(cleanNum).toLocaleString("en-US");
  }
  if (/^[0#]+$/.test(primary.trim())) {
    return String(Math.round(cleanNum));
  }
  return String(cleanNum);
}

function parseSharedStrings(entries: Map<string, Uint8Array>): string[] {
  const doc = parseXml(entries, "xl/sharedStrings.xml");
  if (!doc) return [];
  const sis = doc.getElementsByTagName("si");
  const out: string[] = [];
  for (let i = 0; i < sis.length; i++) {
    const tNodes = sis[i].getElementsByTagName("t");
    let str = "";
    for (let j = 0; j < tNodes.length; j++) {
      str += tNodes[j].textContent ?? "";
    }
    out.push(str);
  }
  return out;
}

function parseSheetEntries(entries: Map<string, Uint8Array>): { name: string; path: string }[] {
  const wbDoc = parseXml(entries, "xl/workbook.xml");
  const relsDoc = parseXml(entries, "xl/_rels/workbook.xml.rels");
  const relMap = new Map<string, string>();
  if (relsDoc) {
    const rels = relsDoc.getElementsByTagName("Relationship");
    for (let i = 0; i < rels.length; i++) {
      const id = rels[i].getAttribute("Id");
      const target = rels[i].getAttribute("Target");
      if (id && target) relMap.set(id, resolveZipPath("xl/workbook.xml", target));
    }
  }

  const out: { name: string; path: string }[] = [];
  if (wbDoc) {
    const sheets = wbDoc.getElementsByTagName("sheet");
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      const name = s.getAttribute("name") || `Sheet${i + 1}`;
      const rId =
        s.getAttribute("r:id") ||
        s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      const path = rId ? relMap.get(rId) : undefined;
      if (path && entries.has(path)) {
        out.push({ name, path });
      }
    }
  }

  if (out.length === 0) {
    const fallbackPaths = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0");
        const nb = Number(b.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0");
        return na - nb;
      });
    fallbackPaths.forEach((path, i) => out.push({ name: `Sheet${i + 1}`, path }));
  }

  return out;
}

export async function parseXlsxWorkbook(blob: Blob): Promise<ParsedXlsxWorkbook> {
  const buffer = await blob.arrayBuffer();
  const entries = await readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries);
  const cellFormats = parseNumFormats(entries);
  const sheetList = parseSheetEntries(entries);

  const sheets: ParsedXlsxSheet[] = [];
  const searchChunks: string[] = [];

  for (const { name, path } of sheetList) {
    const doc = parseXml(entries, path);
    if (!doc) continue;

    // 병합 셀 정보 파싱
    const mergeSpans = new Map<string, { rowSpan: number; colSpan: number }>();
    const hiddenCells = new Set<string>();
    const mergeEls = doc.getElementsByTagName("mergeCell");
    for (let i = 0; i < mergeEls.length; i++) {
      const ref = mergeEls[i].getAttribute("ref");
      if (!ref || !ref.includes(":")) continue;
      const [startRef, endRef] = ref.split(":");
      const start = parseCellRef(startRef);
      const end = parseCellRef(endRef);
      if (!start || !end) continue;
      const rowSpan = end.row - start.row + 1;
      const colSpan = end.col - start.col + 1;
      if (rowSpan > 1 || colSpan > 1) {
        mergeSpans.set(`${start.row}:${start.col}`, { rowSpan, colSpan });
        for (let r = start.row; r <= end.row; r++) {
          for (let c = start.col; c <= end.col; c++) {
            if (r !== start.row || c !== start.col) hiddenCells.add(`${r}:${c}`);
          }
        }
      }
    }

    const rowEls = doc.getElementsByTagName("row");
    const rowMap = new Map<number, Map<number, XlsxCell>>();
    let maxRowIdx = -1;
    let maxColIdx = 0;

    for (let i = 0; i < rowEls.length; i++) {
      const rowEl = rowEls[i];
      const rAttr = rowEl.getAttribute("r");
      const rowIdx = rAttr ? Number(rAttr) - 1 : i;
      if (rowIdx < 0) continue;

      let cellMap = rowMap.get(rowIdx);
      if (!cellMap) {
        cellMap = new Map<number, XlsxCell>();
        rowMap.set(rowIdx, cellMap);
      }

      const cEls = rowEl.getElementsByTagName("c");
      let fallbackCol = 0;
      for (let j = 0; j < cEls.length; j++) {
        const cEl = cEls[j];
        const ref = cEl.getAttribute("r");
        const parsedRef = ref ? parseCellRef(ref) : null;
        const colIdx = parsedRef ? parsedRef.col : fallbackCol;
        fallbackCol = colIdx + 1;

        const t = cEl.getAttribute("t") ?? "";
        let value = "";
        let isNumeric = false;

        if (t === "s") {
          const vEl = cEl.getElementsByTagName("v")[0];
          const idx = Number(vEl?.textContent ?? "-1");
          value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : "";
        } else if (t === "inlineStr") {
          const tNodes = cEl.getElementsByTagName("t");
          for (let k = 0; k < tNodes.length; k++) value += tNodes[k].textContent ?? "";
        } else if (t === "b") {
          const vEl = cEl.getElementsByTagName("v")[0];
          value = vEl?.textContent === "1" ? "TRUE" : "FALSE";
        } else {
          const vEl = cEl.getElementsByTagName("v")[0];
          const rawVal = vEl?.textContent ?? "";
          isNumeric = t === "" || t === "n";
          if (isNumeric && rawVal !== "") {
            const sIdx = Number(cEl.getAttribute("s") ?? "-1");
            const fmt = sIdx >= 0 && sIdx < cellFormats.length ? cellFormats[sIdx] : "General";
            value = formatExcelNumber(rawVal, fmt);
          } else {
            value = rawVal;
          }
        }

        if (value !== "" || mergeSpans.has(`${rowIdx}:${colIdx}`)) {
          if (rowIdx > maxRowIdx) maxRowIdx = rowIdx;
          if (colIdx > maxColIdx) maxColIdx = colIdx;
        }

        const span = mergeSpans.get(`${rowIdx}:${colIdx}`);
        cellMap.set(colIdx, {
          value,
          isNumeric,
          ...(span ? { rowSpan: span.rowSpan, colSpan: span.colSpan } : {}),
        });
      }
    }

    const totalRows = maxRowIdx + 1;
    const colCount = Math.min(maxColIdx + 1, 100);
    const rows: XlsxCell[][] = [];
    const sheetTextLines: string[] = [];

    for (let r = 0; r < totalRows; r++) {
      const cellMap = rowMap.get(r);
      const rowCells: XlsxCell[] = [];
      const rowTexts: string[] = [];
      for (let c = 0; c < colCount; c++) {
        if (hiddenCells.has(`${r}:${c}`)) {
          rowCells.push({ value: "", hidden: true });
          continue;
        }
        const cell = cellMap?.get(c) ?? { value: "" };
        rowCells.push(cell);
        if (cell.value) rowTexts.push(cell.value);
      }
      rows.push(rowCells);
      if (rowTexts.length > 0 && searchChunks.length < 5000) {
        sheetTextLines.push(rowTexts.join("\t"));
      }
    }

    sheets.push({
      name,
      totalRows,
      maxCol: colCount,
      rows,
    });
    if (sheetTextLines.length > 0) {
      searchChunks.push(`[${name}]\n${sheetTextLines.slice(0, 500).join("\n")}`);
    }
  }

  return {
    sheets,
    text: searchChunks.join("\n\n"),
  };
}
