import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backgroundIsDark,
  customBgNeedsLightText,
  darkGlassWantsDarkText,
  glassWantsLightText,
  luminanceOfCss,
} from '../src/lib/backgroundLuminance.ts';
import { BACKGROUND_PRESETS } from '../src/lib/uiThemes.ts';

test('색 문자열의 평균 휘도: 흰색은 1에 가깝고 검정은 0, 색이 없으면 null', () => {
  assert.ok(luminanceOfCss('#ffffff') > 0.99);
  assert.equal(luminanceOfCss('#000'), 0);
  assert.ok(luminanceOfCss('linear-gradient(135deg, #000000, #ffffff)') > 0.45);
  assert.ok(luminanceOfCss('rgb(255, 255, 255)') > 0.99);
  assert.equal(luminanceOfCss('none'), null);
});

test('적응형: 배경이 어두우면 다크, 밝으면 라이트', () => {
  assert.equal(backgroundIsDark(0.02), true);
  assert.equal(backgroundIsDark(0.9), false);
  assert.equal(backgroundIsDark(luminanceOfCss('#0f172a')), true);
  assert.equal(backgroundIsDark(luminanceOfCss('linear-gradient(135deg, #f8fafc, #e2e8f0)')), false);
});

test('커스텀 배경 위 노출 텍스트와 반투명 카드 대비', () => {
  const byLabel = (label) => luminanceOfCss(BACKGROUND_PRESETS.find((p) => p.label === label).value);
  // 오로라·미드나잇은 배경 위에 흰 글자+그림자를 쓰고, 선셋·라벤더·웜 샌드 등은 진한 글자를 쓴다.
  assert.equal(customBgNeedsLightText(byLabel('오로라')), true);
  assert.equal(customBgNeedsLightText(byLabel('미드나잇')), true);
  assert.equal(customBgNeedsLightText(byLabel('선셋')), false);
  assert.equal(customBgNeedsLightText(byLabel('라벤더')), false);
  assert.equal(customBgNeedsLightText(byLabel('웜 샌드')), false);

  // 어두운 배경 + 낮은 투명도의 라이트 글라스는 밝은 글자, 밝은 배경 + 낮은 투명도의 다크 글라스는 어두운 글자.
  assert.equal(glassWantsLightText(byLabel('미드나잇'), 0.32), true);
  assert.equal(glassWantsLightText(byLabel('웜 샌드'), 0.32), false);
  assert.equal(darkGlassWantsDarkText(byLabel('웜 샌드'), 0.32), true);
  assert.equal(darkGlassWantsDarkText(byLabel('미드나잇'), 0.32), false);
});
