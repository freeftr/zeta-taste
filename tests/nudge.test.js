import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickNudge } from '../src/nudge.js';

const DAY = 24 * 60 * 60 * 1000;
const now = 100 * DAY;

const plays = {
  long: { seconds: 7200, lastAt: now - 5 * DAY },
  short: { seconds: 600, lastAt: now - 4 * DAY },
  recent: { seconds: 9000, lastAt: now - 1 * DAY },
  glance: { seconds: 30, lastAt: now - 10 * DAY },
};

test('멈춘 작품 중 가장 오래 함께한 작품이 먼저 말을 건다', () => {
  assert.equal(pickNudge(plays, [], now, { idleDays: 3 }), 'long');
});

test('최근에 한 작품과 잠깐 들른 작품은 말을 걸지 않는다', () => {
  const only = { recent: plays.recent, glance: plays.glance };
  assert.equal(pickNudge(only, [], now, { idleDays: 3 }), null);
});

test('하루에 한 번까지만 보낸다', () => {
  const nudges = [{ plotId: 'long', sentAt: now - 2 * 60 * 60 * 1000 }];
  assert.equal(pickNudge(plays, nudges, now, { idleDays: 3 }), null);
});

test('한 번 말을 건 작품은 일주일 쉬고 다음 작품이 말을 건다', () => {
  const nudges = [{ plotId: 'long', sentAt: now - 2 * DAY }];
  assert.equal(pickNudge(plays, nudges, now, { idleDays: 3 }), 'short');
});

test('미리보기 기록은 쉬는 기간에 세지 않는다', () => {
  const nudges = [{ plotId: 'long', sentAt: now - 60 * 1000, preview: true }];
  assert.equal(pickNudge(plays, nudges, now, { idleDays: 3 }), 'long');
});

test('미리보기는 경과 일수와 상관없이 가장 오래 함께한 작품을 고른다', () => {
  assert.equal(pickNudge(plays, [], now, { idleDays: 3, ignoreCooldown: true }), 'recent');
});
