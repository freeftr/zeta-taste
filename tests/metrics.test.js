import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics } from '../src/core/metrics.js';

const DAY = 24 * 60 * 60 * 1000;
const now = 10 * DAY;

test('미리보기는 빼고, 24시간이 안 지난 알림은 복귀율 분모에서 뺀다', () => {
  const nudges = [
    { plotId: 'a', sentAt: now - 3 * DAY, clickedAt: now - 3 * DAY + 1000, returnedAt: now - 3 * DAY + 1000 },
    { plotId: 'b', sentAt: now - 2 * DAY },
    { plotId: 'a', sentAt: now - 60_000 },
    { plotId: 'c', sentAt: now - 1000, preview: true, clickedAt: now },
  ];
  const m = computeMetrics(nudges, [], {}, now);
  assert.equal(m.nudgeSent, 3);
  assert.equal(m.nudgeClickRate, 1 / 3);
  assert.equal(m.returnRate, 1 / 2);
  assert.equal(m.byPlot[0].plotId, 'a');
});

test('추천을 누른 뒤 5분 넘게 대화해야 전환으로 센다', () => {
  const recClicks = [
    { plotId: 'x', secondsAtClick: 0 },
    { plotId: 'y', secondsAtClick: 100 },
  ];
  const plays = { x: { seconds: 400 }, y: { seconds: 200 } };
  assert.equal(computeMetrics([], recClicks, plays, now).recConversionRate, 1 / 2);
});

test('기록이 없으면 비율 대신 null 을 준다', () => {
  const m = computeMetrics([], [], {}, now);
  assert.equal(m.nudgeClickRate, null);
  assert.equal(m.returnRate, null);
});
