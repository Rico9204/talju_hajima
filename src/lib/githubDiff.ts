// 깃허브 PR 파일의 변경 내용(patch, unified diff)을 줄 단위로 나눈다. 코드 리뷰 화면(CodeReview)이 쓴다.
// hunk: 몇 번째 덩어리(@@ … @@)에 속한 줄인지(0부터). 깃허브는 여러 줄 코멘트의 시작·끝이 같은 덩어리 안에 있어야 받는다.
export interface DiffLine { kind: "hunk" | "add" | "del" | "ctx" | "note"; text: string; oldLine: number | null; newLine: number | null; hunk: number }
export type DiffSide = "LEFT" | "RIGHT";

export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let hunkIndex = -1;
  const raws = patch.split("\n");
  if (raws.length > 1 && raws[raws.length - 1] === "") raws.pop(); // patch가 줄바꿈으로 끝나면 생기는 빈 조각(빈 문맥 줄이 아니다)
  for (const raw of raws) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      hunkIndex++;
      out.push({ kind: "hunk", text: raw, oldLine: null, newLine: null, hunk: hunkIndex });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), oldLine: null, newLine: newLine++, hunk: hunkIndex });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++, newLine: null, hunk: hunkIndex });
    } else if (raw.startsWith("\\")) {
      out.push({ kind: "note", text: raw, oldLine: null, newLine: null, hunk: hunkIndex }); // "\ No newline at end of file"
    } else {
      out.push({ kind: "ctx", text: raw.slice(1), oldLine: oldLine++, newLine: newLine++, hunk: hunkIndex });
    }
  }
  return out;
}

// 새 코멘트를 달 자리(깃허브 리뷰 API의 side·line): 지운 줄은 옛 파일(LEFT), 나머지는 새 파일(RIGHT) 기준 줄 번호
export function anchorOf(line: DiffLine): { side: DiffSide; line: number } | null {
  if (line.kind === "del" && line.oldLine !== null) return { side: "LEFT", line: line.oldLine };
  if ((line.kind === "add" || line.kind === "ctx") && line.newLine !== null) return { side: "RIGHT", line: line.newLine };
  return null;
}

export const anchorKey = (side: DiffSide, line: number) => `${side}:${line}`;

// 이미 달린 코멘트를 찾을 때 쓰는 자리들. 바뀌지 않은 줄은 깃허브에서 옛 파일(LEFT) 쪽으로 단 코멘트도 있어서 두 쪽을 다 본다.
export function anchorKeysOf(line: DiffLine): string[] {
  if (line.kind === "del" && line.oldLine !== null) return [anchorKey("LEFT", line.oldLine)];
  if (line.kind === "add" && line.newLine !== null) return [anchorKey("RIGHT", line.newLine)];
  if (line.kind === "ctx" && line.newLine !== null && line.oldLine !== null) return [anchorKey("RIGHT", line.newLine), anchorKey("LEFT", line.oldLine)];
  return [];
}

// ── 주변 코드 펼치기 ──
// diff는 바뀐 덩어리(@@)와 앞뒤 몇 줄만 준다. 덩어리 사이·앞·뒤에 숨은 줄은 바뀌지 않은 줄이라 옛·새 파일 내용이 같으므로,
// PR 최신(head) 파일 하나로 채우고 옛 줄 번호는 덩어리 머리(@@ -a,b +c,d @@)로 계산한다.
// 구간(gap) 번호: 0 = 첫 덩어리 앞, k = k번째 덩어리 뒤. 마지막 구간은 파일 끝까지(파일을 읽기 전에는 길이를 모른다 → end null).
export interface DiffGap { index: number; start: number; end: number | null; oldDelta: number }
// 구간마다 펼친 줄 수: top = 앞 덩어리 쪽(위)에서 아래로, bottom = 뒤 덩어리 쪽(아래)에서 위로
export interface GapReveal { top: number; bottom: number }
export type DiffRow =
  | { type: "line"; line: DiffLine; index: number }
  | { type: "context"; text: string; oldLine: number; newLine: number }
  | { type: "gap"; gap: DiffGap; hidden: number | null };

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function diffGaps(lines: DiffLine[]): DiffGap[] {
  const hunks: { oldFirst: number; oldNext: number; newFirst: number; newNext: number }[] = [];
  for (const line of lines) {
    if (line.kind !== "hunk") continue;
    const m = HUNK_HEADER.exec(line.text);
    if (!m) return []; // 머리를 못 읽으면 펼치기를 하지 않는다(번호가 틀리는 것보다 낫다)
    const oldStart = Number(m[1]), oldCount = m[2] === undefined ? 1 : Number(m[2]);
    const newStart = Number(m[3]), newCount = m[4] === undefined ? 1 : Number(m[4]);
    // 줄 수가 0이면(그쪽에 줄이 없는 덩어리) 시작 번호는 "바로 앞 줄"을 가리킨다
    const oldFirst = oldCount > 0 ? oldStart : oldStart + 1;
    const newFirst = newCount > 0 ? newStart : newStart + 1;
    hunks.push({ oldFirst, oldNext: oldFirst + oldCount, newFirst, newNext: newFirst + newCount });
  }
  if (hunks.length === 0) return [];
  const gaps: DiffGap[] = [];
  let newNext = 1;
  hunks.forEach((h, k) => {
    gaps.push({ index: k, start: newNext, end: h.newFirst - 1, oldDelta: h.oldFirst - h.newFirst });
    newNext = h.newNext;
  });
  const last = hunks[hunks.length - 1];
  gaps.push({ index: hunks.length, start: last.newNext, end: null, oldDelta: last.oldNext - last.newNext });
  return gaps;
}

// 파일 내용을 줄로(끝의 줄바꿈은 빈 줄로 세지 않는다)
export function splitFileLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// 화면에 그릴 줄: diff 줄 + 펼친 바뀌지 않은 줄 + 아직 숨은 구간(펼치기 버튼 자리).
// fileLines가 없으면(아직 안 읽음) 구간마다 숨은 줄 수만 보여 준다(마지막 구간은 길이를 몰라 null).
export function diffRows(lines: DiffLine[], fileLines: string[] | null, reveal: Record<number, GapReveal> = {}): DiffRow[] {
  const gaps = diffGaps(lines);
  if (gaps.length === 0) return lines.map((line, index) => ({ type: "line" as const, line, index }));
  const rows: DiffRow[] = [];
  const pushGap = (gap: DiffGap) => {
    const end = gap.end ?? (fileLines ? fileLines.length : null);
    const total = end === null ? null : Math.max(0, end - gap.start + 1);
    if (total === 0) return;
    if (!fileLines || total === null) { rows.push({ type: "gap", gap, hidden: total }); return; }
    const r = reveal[gap.index] ?? { top: 0, bottom: 0 };
    const top = Math.min(Math.max(0, r.top), total);
    const bottom = Math.min(Math.max(0, r.bottom), total - top);
    const context = (n: number) => rows.push({ type: "context", text: fileLines[n - 1] ?? "", oldLine: n + gap.oldDelta, newLine: n });
    for (let n = gap.start; n < gap.start + top; n++) context(n);
    const hidden = total - top - bottom;
    if (hidden > 0) rows.push({ type: "gap", gap: { ...gap, end }, hidden });
    for (let n = end! - bottom + 1; n <= end!; n++) context(n);
  };
  let gapIndex = 0;
  lines.forEach((line, index) => {
    if (line.kind === "hunk") pushGap(gaps[gapIndex++]);
    rows.push({ type: "line", line, index });
  });
  pushGap(gaps[gapIndex]);
  return rows;
}
