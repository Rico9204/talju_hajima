import test from 'node:test';
import assert from 'node:assert/strict';
import { isAuthoredBy, isReviewRequestedFrom, mergeStateInfo, summarizeReviews } from '../src/lib/githubReview.ts';

const review = (login, state, minute) => ({ id: minute, state, body: '', user: { login, avatarUrl: '', htmlUrl: '' }, submittedAt: `2026-11-27T10:${String(minute).padStart(2, '0')}:00Z`, htmlUrl: '' });

test('내게 요청된 리뷰: 열린 PR이고 요청 목록에 내 아이디가 있을 때(대소문자 무시)', () => {
  assert.equal(isReviewRequestedFrom({ state: 'open', requestedReviewers: ['Kim-Dev'] }, 'kim-dev'), true);
  assert.equal(isReviewRequestedFrom({ state: 'closed', requestedReviewers: ['kim-dev'] }, 'kim-dev'), false);
  assert.equal(isReviewRequestedFrom({ state: 'open', requestedReviewers: ['lee'] }, 'kim-dev'), false);
  assert.equal(isReviewRequestedFrom({ state: 'open', requestedReviewers: ['kim-dev'] }, null), false);
  assert.equal(isAuthoredBy({ user: { login: 'Lee' } }, 'lee'), true);
  assert.equal(isAuthoredBy({ user: null }, 'lee'), false);
});

test('리뷰어별 최신 결정: 나중 결정이 이기고, 코멘트는 결정이 없을 때만', () => {
  const s = summarizeReviews([
    review('kim', 'CHANGES_REQUESTED', 1),
    review('kim', 'COMMENTED', 2), // 결정 뒤의 코멘트는 결정을 바꾸지 않는다
    review('park', 'COMMENTED', 3),
    review('choi', 'CHANGES_REQUESTED', 4),
    review('choi', 'APPROVED', 5),
  ], [], 'lee');
  assert.deepEqual(s, { approved: ['choi'], changesRequested: ['kim'], commented: ['park'], pending: [] });
});

test('취소된 리뷰는 지우고, 다시 요청된 사람은 대기, 작성자 본인 리뷰는 세지 않는다', () => {
  const s = summarizeReviews([
    review('kim', 'APPROVED', 1),
    review('kim', 'DISMISSED', 2),
    review('park', 'CHANGES_REQUESTED', 3),
    review('lee', 'COMMENTED', 4),
  ], ['park'], 'lee');
  assert.deepEqual(s, { approved: [], changesRequested: [], commented: [], pending: ['park'] });
});

test('병합 상태를 사람이 읽을 말로', () => {
  assert.equal(mergeStateInfo('dirty').tone, 'bad');
  assert.equal(mergeStateInfo('clean').label, '병합 가능');
  assert.equal(mergeStateInfo('unknown'), null);
  assert.equal(mergeStateInfo(null), null);
  assert.equal(mergeStateInfo(null, true).label, '초안');
});
