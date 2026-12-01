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
