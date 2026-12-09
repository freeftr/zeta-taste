import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDLE_MS, isWatching } from '../src/core/activity.js';

const now = 1_000_000;

test('바깥 문서나 대화 iframe 중 한쪽이라도 최근에 움직였으면 보고 있다', () => {
  assert.equal(isWatching(now - 10_000, undefined, now), true);
  assert.equal(isWatching(now - IDLE_MS - 1, now - 5_000, now), true);
});

test('둘 다 오래 조용하면 자리를 비운 것이다', () => {
  assert.equal(isWatching(now - IDLE_MS - 1, now - IDLE_MS - 1, now), false);
  assert.equal(isWatching(undefined, undefined, now), false);
});
