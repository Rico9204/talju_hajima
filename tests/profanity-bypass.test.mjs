// 비속어 우회 입력: 한글 사이 숫자("시1발"), 한/영 전환 없이 친 영문 자판("tlqkf"). 화면·서버 필터가 같게 판단해야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as client from '../src/lib/profanityFilter.ts';
import * as server from '../server/src/profanity.ts';

for (const [name, m] of [['화면', client], ['서버', server]]) {
  test(`${name}: 우회 입력을 잡는다`, () => {
    for (const text of ['시1발 잘했어', '개새1끼', 'tlqkf 잘했어', 'qudtls', 'TLQKF']) assert.equal(m.containsProfanity(text), true, text);
  });
  test(`${name}: 영어 단어·숫자 섞인 평범한 글은 통과`, () => {
    for (const text of ['views reviews news ws tq prototype', 'react hooks 최고', '1학년 2반', '발표 2차 준비', '시발점부터 정리 잘했어', 'github actions']) {
      assert.equal(m.containsProfanity(text), false, text);
    }
  });
  test(`${name}: 두벌식 자판 변환`, () => {
    assert.equal(m.qwertyToHangul('dkssudgktpdy'), '안녕하세요');
    assert.equal(m.qwertyToHangul('rhkwp'), '과제');
    assert.equal(m.qwertyToHangul('ekfrdmf'), '닭을');
  });
}
