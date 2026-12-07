import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeClipboardPaste,
  canonicalFontKey,
  spliceParagraphContent,
  visibleParagraphLength,
} from '../src/lib/hwpxPaste.ts';
import {
  HWPX_SERIF_CSS,
  parseHwpxXmlToBlocks,
  serializeBlocksToHwpxPackage,
} from '../src/lib/hwpxCollab.ts';
import { newHwpxBytes, readZipEntries } from '../src/lib/hwpx.ts';

test('canonicalFontKey normalizes Korean and English font family aliases', () => {
  assert.equal(canonicalFontKey(HWPX_SERIF_CSS), 'batang');
  assert.equal(canonicalFontKey("'함초롬바탕', serif"), 'batang');
  assert.equal(canonicalFontKey('바탕체'), 'batang');
  assert.equal(canonicalFontKey("'GulimChe', 'Gulim', sans-serif"), 'gulim');
  assert.equal(canonicalFontKey('굴림'), 'gulim');
  assert.equal(canonicalFontKey("'Malgun Gothic', sans-serif"), 'malgungothic');
  assert.equal(canonicalFontKey('맑은 고딕'), 'malgungothic');
  assert.equal(canonicalFontKey('inherit'), '');
});

test('analyzeClipboardPaste detects different font in HTML clipboard and builds richLines', () => {
  const html = `<html><body><!--StartFragment--><span style="font-family: &quot;Malgun Gothic&quot;, sans-serif; font-size: 16px; color: #e11d48; font-weight: 700;">다른 글꼴 텍스트</span><!--EndFragment--></body></html>`;
  const res = analyzeClipboardPaste({
    html,
    plainText: '다른 글꼴 텍스트',
    targetFontFamily: HWPX_SERIF_CSS,
  });

  assert.equal(res.hasDifferentFont, true);
  assert.deepEqual(res.plainLines, ['다른 글꼴 텍스트']);
  assert.equal(res.richLines.length, 1);
  assert.match(res.richLines[0], /font-family:'Malgun Gothic', sans-serif/);
  assert.match(res.richLines[0], /font-size:12pt/);
  assert.match(res.richLines[0], /color:#e11d48/);
  assert.match(res.richLines[0], /<b>다른 글꼴 텍스트<\/b>/);
});

test('analyzeClipboardPaste does not flag same font family aliases as different', () => {
  const html = `<span style="font-family: '함초롬바탕', Batang, serif; font-size: 13.333px; color: rgb(17, 24, 39);">같은 바탕 글꼴</span>`;
  const res = analyzeClipboardPaste({
    html,
    plainText: '같은 바탕 글꼴',
    targetFontFamily: HWPX_SERIF_CSS,
  });

  assert.equal(res.hasDifferentFont, false);
  assert.equal(res.hasInlineFormatting, false);
  assert.deepEqual(res.plainLines, ['같은 바탕 글꼴']);
});

test('analyzeClipboardPaste preserves inline bold on same-font paste without triggering dialog', () => {
  const html = `<span style="font-family: 'GulimChe', sans-serif;">일반 <b>굵게</b></span>`;
  const res = analyzeClipboardPaste({
    html,
    plainText: '일반 굵게',
    targetFontFamily: "'Gulim', sans-serif",
  });

  assert.equal(res.hasDifferentFont, false);
  assert.equal(res.hasInlineFormatting, true);
  assert.equal(res.richLines[0], '일반 <b>굵게</b>');
});

test('analyzeClipboardPaste detects intra-editor fallbackSourceFontFamily difference', () => {
  const res = analyzeClipboardPaste({
    html: '',
    plainText: '궁서 문단에서 복사한 글',
    targetFontFamily: HWPX_SERIF_CSS,
    fallbackSourceFontFamily: "'GungsuhChe', 'Gungsuh', serif",
  });

  assert.equal(res.hasDifferentFont, true);
  assert.match(res.richLines[0], /font-family:'GungsuhChe', 'Gungsuh', serif/);
});

test('spliceParagraphContent handles text vs keep modes and preserves existing inline HTML tags', () => {
  const existing = '<span data-bookmark-name="bm1"></span>앞부분 <b>강조구간</b> 뒷부분';
  assert.equal(visibleParagraphLength(existing), '앞부분 강조구간 뒷부분'.length);

  const analysis = analyzeClipboardPaste({
    html: `<span style="font-family: Arial, sans-serif; color: #2563eb;">삽입글</span>`,
    plainText: '삽입글',
    targetFontFamily: HWPX_SERIF_CSS,
  });
  assert.equal(analysis.hasDifferentFont, true);

  // 1) 텍스트 형식으로 붙이기 ("text") -> 기존 문단의 <b> 내부에 그대로 일반 텍스트로 삽입
  const asText = spliceParagraphContent({
    existingText: existing,
    selStart: 6, // "앞부분 강조" 뒤
    selEnd: 6,
    plainLines: analysis.plainLines,
    richLines: analysis.richLines,
    mode: 'text',
  });
  assert.equal(
    asText.firstLineText,
    '<span data-bookmark-name="bm1"></span>앞부분 <b>강조</b>삽입글<b>구간</b> 뒷부분',
  );
  assert.deepEqual(asText.extraLinesText, []);
  assert.equal(asText.caretOffset, 9);

  // 2) 원본 형식 유지 ("keep") -> 인라인 span 스타일 유지
  const asKeep = spliceParagraphContent({
    existingText: existing,
    selStart: 6,
    selEnd: 6,
    plainLines: analysis.plainLines,
    richLines: analysis.richLines,
    mode: 'keep',
  });
  assert.match(asKeep.firstLineText, /<span style="font-family:Arial, sans-serif;color:#2563eb">삽입글<\/span>/);
  assert.equal(visibleParagraphLength(asKeep.firstLineText), '앞부분 강조삽입글구간 뒷부분'.length);
});

test('spliceParagraphContent multi-line rich paste round-trips through HWPX package serialization', async () => {
  const analysis = analyzeClipboardPaste({
    html: `<p style="font-family: 'Malgun Gothic', sans-serif;">첫째 줄</p><p style="font-family: 'Malgun Gothic', sans-serif;"><b>둘째 줄</b></p>`,
    plainText: '첫째 줄\n둘째 줄',
    targetFontFamily: HWPX_SERIF_CSS,
  });
  assert.equal(analysis.hasDifferentFont, true);

  const spliced = spliceParagraphContent({
    existingText: '시작: :끝',
    selStart: 4,
    selEnd: 4,
    plainLines: analysis.plainLines,
    richLines: analysis.richLines,
    mode: 'keep',
  });
  assert.equal(spliced.extraLinesText.length, 1);

  const hwpxBytes = await newHwpxBytes();
  const baseEntries = await readZipEntries(hwpxBytes);
  const origSec = new TextDecoder().decode(baseEntries.get('Contents/section0.xml'));
  const origHdr = new TextDecoder().decode(baseEntries.get('Contents/header.xml'));
  const blocks = [
    {
      id: 'p-1',
      type: 'paragraph',
      text: spliced.firstLineText,
      fontFamily: HWPX_SERIF_CSS,
      sizePt: 10,
    },
    {
      id: 'p-2',
      type: 'paragraph',
      text: spliced.extraLinesText[0],
      fontFamily: HWPX_SERIF_CSS,
      sizePt: 10,
    },
  ];
  const pkg = serializeBlocksToHwpxPackage(blocks, origSec, origHdr);
  const reparsed = parseHwpxXmlToBlocks(pkg.sectionXml, pkg.headerXml);
  assert.equal(reparsed.length, 2);
  assert.equal(reparsed[0].type, 'paragraph');
  assert.match(reparsed[0].text, /첫째 줄/);
  assert.match(reparsed[1].text, /둘째 줄/);
});
