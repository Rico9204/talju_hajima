import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMention, filterMentionCandidates, mentionQueryAt, suggestionBlock } from '../src/lib/githubMention.ts';

test('커서 앞의 @글자를 찾는다: 줄 처음·공백·괄호 뒤만, 이메일은 아님', () => {
  assert.deepEqual(mentionQueryAt('@ki', 3), { start: 0, query: 'ki' });
  assert.deepEqual(mentionQueryAt('확인 부탁 @', 7), { start: 6, query: '' });
  assert.deepEqual(mentionQueryAt('(@lee', 5), { start: 1, query: 'lee' });
  assert.equal(mentionQueryAt('mail@kim', 8), null);
  assert.equal(mentionQueryAt('@kim 다음', 7), null); // 공백 뒤로 넘어가면 끝
});

test('고른 아이디로 바꾸고 커서를 그 뒤로', () => {
  const text = '봐 주세요 @ki 감사';
  const caret = 9;
  const q = mentionQueryAt(text, caret);
  assert.deepEqual(applyMention(text, q, caret, 'kim-dev'), { text: '봐 주세요 @kim-dev 감사', caret: 15 });
  // 커서가 아이디 중간이면 뒤의 글자까지 바꾼다
  assert.equal(applyMention('@kixx', { start: 0, query: 'ki' }, 3, 'kim').text, '@kim ');
});

test('후보: 앞부분이 맞는 것 먼저, 이름으로도 찾고, 같은 아이디는 한 번', () => {
  const list = [{ login: 'park-api', name: '박지훈' }, { login: 'kim-dev', name: '김민수' }, { login: 'Kim-Dev' }, { login: 'lee-kim', name: '이영희' }];
  assert.deepEqual(filterMentionCandidates(list, 'kim').map((c) => c.login), ['kim-dev', 'lee-kim']);
  assert.deepEqual(filterMentionCandidates(list, '박').map((c) => c.login), ['park-api']);
  assert.equal(filterMentionCandidates(list, '').length, 3);
});

test('제안 코드 블록: 고른 줄을 그대로, 안에 ```가 있으면 울타리를 늘린다', () => {
  assert.equal(suggestionBlock(['a', 'b']), '```suggestion\na\nb\n```');
  assert.equal(suggestionBlock(['```js']), '````suggestion\n```js\n````');
});
