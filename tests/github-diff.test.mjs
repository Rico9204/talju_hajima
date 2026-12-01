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
