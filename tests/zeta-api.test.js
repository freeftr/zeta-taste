import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGone } from '../src/platform/zeta-api.js';

test('없는 작품(404, 410)은 지워진 작품으로 본다', () => {
  assert.equal(isGone({ status: 404 }), true);
  assert.equal(isGone({ status: 410 }), true);
});

test('403 은 제타 API 가 직접 답한 것만 지워진 작품으로 본다', () => {
  assert.equal(isGone({ status: 403, fromApi: true }), true);
  // 앞단(방화벽, CDN)이 막은 403 은 잠깐의 실패다.
  assert.equal(isGone({ status: 403, fromApi: false }), false);
  assert.equal(isGone({ status: 403 }), false);
});

test('서버 오류와 시간 초과는 지워진 작품이 아니다', () => {
  assert.equal(isGone({ status: 500 }), false);
  assert.equal(isGone(new Error('timeout')), false);
});
