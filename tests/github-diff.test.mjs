import test from 'node:test';
import assert from 'node:assert/strict';
import { anchorKeysOf, anchorOf, parsePatch } from '../src/lib/githubDiff.ts';

test('patch 끝의 줄바꿈은 빈 문맥 줄로 세지 않는다', () => {
  assert.deepEqual(parsePatch('@@ -1 +1 @@\n-a\n+b\n').map((l) => l.kind), ['hunk', 'del', 'add']);
  // 진짜 빈 문맥 줄(" ")은 남는다
  assert.deepEqual(parsePatch('@@ -1,2 +1,2 @@\n \n-a\n+b').map((l) => [l.kind, l.oldLine, l.newLine]), [['hunk', null, null], ['ctx', 1, 1], ['del', 2, null], ['add', null, 2]]);
});

test('이미 달린 코멘트 자리: 바뀌지 않은 줄은 새·옛 파일 두 쪽 다', () => {
  const [, ctx, del, add] = parsePatch('@@ -10,2 +12,2 @@\n keep\n-old\n+new');
  assert.deepEqual(anchorKeysOf(ctx), ['RIGHT:12', 'LEFT:10']);
  assert.deepEqual(anchorKeysOf(del), ['LEFT:11']);
  assert.deepEqual(anchorKeysOf(add), ['RIGHT:13']);
});

test('patch 줄마다 옛·새 줄 번호를 매긴다', () => {
  const lines = parsePatch('@@ -3,3 +3,4 @@ function a() {\n const x = 1;\n-const y = 2;\n+const y = 3;\n+const z = 4;\n return x;\n\\ No newline at end of file');
  assert.deepEqual(lines.map((l) => [l.kind, l.oldLine, l.newLine]), [
    ['hunk', null, null],
    ['ctx', 3, 3],
    ['del', 4, null],
    ['add', null, 4],
    ['add', null, 5],
    ['ctx', 5, 6],
    ['note', null, null],
  ]);
  assert.equal(lines[2].text, 'const y = 2;');
});

test('여러 덩어리(hunk)는 각자 시작 줄부터 센다', () => {
  const lines = parsePatch('@@ -1 +1 @@\n-a\n+b\n@@ -40,2 +40,2 @@\n c\n+d');
  assert.deepEqual(lines.filter((l) => l.kind !== 'hunk').map((l) => [l.oldLine, l.newLine]), [[1, null], [null, 1], [40, 40], [null, 41]]);
});

test('코멘트 자리: 지운 줄은 LEFT, 나머지는 RIGHT, 덩어리 머리는 없음', () => {
  const [hunk, ctx, del, add] = parsePatch('@@ -10,2 +10,2 @@\n keep\n-old\n+new');
  assert.equal(anchorOf(hunk), null);
  assert.deepEqual(anchorOf(ctx), { side: 'RIGHT', line: 10 });
  assert.deepEqual(anchorOf(del), { side: 'LEFT', line: 11 });
  assert.deepEqual(anchorOf(add), { side: 'RIGHT', line: 11 });
});

test('줄마다 덩어리(hunk) 번호를 매긴다: 여러 줄 코멘트는 한 덩어리 안에서만', () => {
  const lines = parsePatch('@@ -1 +1 @@\n-a\n+b\n@@ -40,2 +40,2 @@\n c\n+d');
  assert.deepEqual(lines.map((l) => l.hunk), [0, 0, 0, 1, 1, 1]);
});

// ── 주변 코드 펼치기 ──
import { diffGaps, diffRows, splitFileLines } from '../src/lib/githubDiff.ts';

// 새 파일 1~12줄. 옛 파일은 3번 줄 뒤에 "old"가 한 줄 더 있었고(지움), 9번 줄 "new9"가 추가됐다.
const FILE = Array.from({ length: 12 }, (_, i) => (i + 1 === 9 ? 'new9' : `L${i + 1}`));
const PATCH = '@@ -2,4 +2,3 @@\n L2\n L3\n-old\n L4\n@@ -9,2 +8,3 @@\n L8\n+new9\n L10';

test('숨은 구간: 첫 덩어리 앞, 덩어리 사이, 파일 끝(길이 모름)과 옛 줄 번호 차이', () => {
  assert.deepEqual(diffGaps(parsePatch(PATCH)), [
    { index: 0, start: 1, end: 1, oldDelta: 0 },
    { index: 1, start: 5, end: 7, oldDelta: 1 },
    { index: 2, start: 11, end: null, oldDelta: 0 },
  ]);
  assert.deepEqual(diffGaps(parsePatch('no hunk')), []);
});

test('파일을 읽기 전: 구간마다 숨은 줄 수만, 마지막은 모름(null)', () => {
  const gaps = diffRows(parsePatch(PATCH), null).filter((r) => r.type === 'gap').map((r) => [r.gap.index, r.hidden]);
  assert.deepEqual(gaps, [[0, 1], [1, 3], [2, null]]);
});

test('펼치기: 위·아래에서 펼친 줄은 옛·새 번호가 맞고, 다 펼치면 구간이 사라진다', () => {
  const lines = parsePatch(PATCH);
  const file = FILE;
  // 아무것도 안 펼침: 숨은 줄 수가 정확하다(마지막 구간 = 11~12)
  assert.deepEqual(diffRows(lines, file).filter((r) => r.type === 'gap').map((r) => r.hidden), [1, 3, 2]);
  // 가운데 구간(5~7): 위에서 1줄, 아래에서 1줄
  const rows = diffRows(lines, file, { 1: { top: 1, bottom: 1 } });
  const ctx = rows.filter((r) => r.type === 'context').map((r) => [r.text, r.oldLine, r.newLine]);
  assert.deepEqual(ctx, [['L5', 6, 5], ['L7', 8, 7]]); // 옛 파일은 지운 줄 때문에 1 크다
  assert.deepEqual(rows.filter((r) => r.type === 'gap').map((r) => [r.gap.index, r.hidden]), [[0, 1], [1, 1], [2, 2]]);
  // 전부 펼치면: 1~12줄이 순서대로 모두 나오고 구간이 없다
  const all = diffRows(lines, file, { 0: { top: 99, bottom: 0 }, 1: { top: 99, bottom: 0 }, 2: { top: 99, bottom: 0 } });
  assert.equal(all.some((r) => r.type === 'gap'), false);
  const newNumbers = all.flatMap((r) => (r.type === 'context' ? [r.newLine] : r.type === 'line' && r.line.newLine !== null ? [r.line.newLine] : []));
  assert.deepEqual(newNumbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // 펼친 줄 내용은 파일 그대로
  assert.deepEqual(all.filter((r) => r.type === 'context').map((r) => r.text), ['L1', 'L5', 'L6', 'L7', 'L11', 'L12']);
});

test('펼치기 경계: 많이 펼쳐도 구간을 넘지 않고, 위·아래가 겹치지 않는다', () => {
  const rows = diffRows(parsePatch(PATCH), FILE, { 1: { top: 2, bottom: 5 } });
  assert.deepEqual(rows.filter((r) => r.type === 'context').map((r) => r.newLine), [5, 6, 7]);
  assert.equal(rows.filter((r) => r.type === 'gap' && r.gap.index === 1).length, 0);
});

test('줄 수가 0인 덩어리(새 파일 쪽 줄 없음)와 파일 끝까지 바뀐 경우', () => {
  // 옛 파일 3~4줄을 지움(새 파일에는 2번 줄 뒤): 다음 구간은 새 3번 줄부터, 옛 번호는 2 크다
  const gaps = diffGaps(parsePatch('@@ -3,2 +2,0 @@\n-x\n-y'));
  assert.deepEqual(gaps, [{ index: 0, start: 1, end: 2, oldDelta: 0 }, { index: 1, start: 3, end: null, oldDelta: 2 }]);
  // 마지막 덩어리가 파일 끝까지면 끝 구간이 없다
  const rows = diffRows(parsePatch('@@ -1,2 +1,2 @@\n-a\n+b\n c'), ['b', 'c']);
  assert.equal(rows.some((r) => r.type === 'gap'), false);
  assert.deepEqual(splitFileLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitFileLines('a\nb'), ['a', 'b']);
  assert.deepEqual(splitFileLines(''), []);
});
