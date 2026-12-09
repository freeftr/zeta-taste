import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_PEOPLE, RequestSchema, STALE_DAYS, cohortView, deltas } from '../src/stats.js';
import { makeHandler } from '../src/stats-handler.js';
import { memoryDb } from './memory-db.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const plot = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const post = (body, ip = '1.1.1.1') => ({ requestContext: { http: { method: 'POST', sourceIp: ip } }, body: JSON.stringify(body) });
const call = async (handler, body, ip) => {
  const res = await handler(post(body, ip));
  return { status: res.statusCode, body: JSON.parse(res.body) };
};
const put = (n, tags, plots) => ({ action: 'put', clientId: id(n), tags, plots: plots.map(([p, level]) => ({ id: plot(p), level })) });

test('정해진 칸 밖의 값은 거절한다', () => {
  const ok = { action: 'put', clientId: id(1), tags: ['늑대'], plots: [{ id: plot(1), level: 2 }] };
  assert.equal(RequestSchema.safeParse(ok).success, true);
  assert.equal(RequestSchema.safeParse({ ...ok, seconds: 1234 }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, tags: [] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, tags: ['a', 'b', 'c', 'd', 'e', 'f'] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, tags: ['늑대', '늑대'] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, tags: ['띄어 쓰기'] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, tags: ['tag#x'] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, plots: [{ id: plot(1), level: 4 }] }).success, false);
  assert.equal(RequestSchema.safeParse({ ...ok, plots: [{ id: plot(1), level: 2, seconds: 99 }] }).success, false);
  assert.equal(RequestSchema.safeParse({ action: 'delete', clientId: 'x' }).success, false);
});

test('처음 올린 프로필은 참여자, 태그, 태그와 작품의 짝에 하나씩 더한다', () => {
  const changes = deltas(null, { tags: ['늑대', '인외'], plots: [{ id: plot(1), level: 3 }] });
  const byKey = Object.fromEntries(changes.map((c) => [`${c.pk}|${c.sk}`, [c.n, c.score]]));
  assert.deepEqual(byKey, {
    'total|total': [1, 0],
    'tag#늑대|count': [1, 0],
    [`tag#늑대|plot#${plot(1)}`]: [1, 3],
    'tag#인외|count': [1, 0],
    [`tag#인외|plot#${plot(1)}`]: [1, 3],
  });
});

test('프로필이 바뀌면 달라진 만큼만 더하고 뺀다', () => {
  const prev = { tags: ['늑대', '인외'], plots: [{ id: plot(1), level: 3 }] };
  const next = { tags: ['늑대', '학원'], plots: [{ id: plot(1), level: 2 }] };
  const byKey = Object.fromEntries(deltas(prev, next).map((c) => [`${c.pk}|${c.sk}`, [c.n, c.score]]));
  assert.deepEqual(byKey, {
    // 참여자 수와 늑대를 즐겨 보는 사람 수는 그대로라 나오지 않는다.
    [`tag#늑대|plot#${plot(1)}`]: [0, -1],
    'tag#인외|count': [-1, 0],
    [`tag#인외|plot#${plot(1)}`]: [-1, -3],
    'tag#학원|count': [1, 0],
    [`tag#학원|plot#${plot(1)}`]: [1, 2],
  });
});

test('참여자가 모자라면 아무 값도 내려주지 않는다', () => {
  assert.deepEqual(cohortView(['늑대'], MIN_PEOPLE - 1, { 늑대: { count: MIN_PEOPLE - 1, plots: [] } }), { ready: false });
});

test('사람이 모자란 태그와 한 사람만 본 작품은 뺀다', () => {
  const view = cohortView(['희귀', '늑대'], 10, {
    희귀: { count: 2, plots: [{ id: plot(9), n: 2, score: 6 }] },
    늑대: { count: 6, plots: [{ id: plot(1), n: 3, score: 5 }, { id: plot(2), n: 1, score: 3 }, { id: plot(3), n: 2, score: 6 }] },
  });
  assert.deepEqual(view, {
    ready: true,
    people: 10,
    tags: [{ tag: '늑대', share: 0.6 }],
    plotsTag: '늑대',
    // 본 정도의 합이 큰 순서. 한 사람만 본 plot(2) 는 빠진다.
    plots: [{ id: plot(3), rate: 0.33 }, { id: plot(1), rate: 0.5 }],
  });
});

test('여럿이 올리면 집계가 쌓이고, 다시 올려도 한 사람은 한 번만 센다', async () => {
  const db = memoryDb();
  const handler = makeHandler(db);
  for (let n = 1; n <= 4; n++) {
    const res = await call(handler, put(n, ['늑대', '인외'], [[1, 3], [2, 1]]));
    assert.deepEqual(res, { status: 200, body: { ready: false } });
  }
  let res = await call(handler, put(5, ['늑대'], [[1, 2]]));
  assert.equal(res.body.ready, true);
  assert.equal(res.body.people, 5);
  assert.deepEqual(res.body.tags, [{ tag: '늑대', share: 1 }]);
  assert.deepEqual(res.body.plots, [{ id: plot(1), rate: 1 }, { id: plot(2), rate: 0.8 }]);

  // 같은 설치가 같은 내용을 다시 올려도 집계는 그대로다.
  await call(handler, put(5, ['늑대'], [[1, 2]]));
  // 내용을 바꿔 올리면 앞의 몫은 빠진다.
  res = await call(handler, put(5, ['학원'], [[3, 3]]));
  assert.equal(db.counters.get('total|total').n, 5);
  assert.equal(db.counters.get('tag#늑대|count').n, 4);
  assert.equal(db.counters.get(`tag#늑대|plot#${plot(1)}`).n, 4);
  // 학원을 즐겨 보는 사람은 한 명뿐이라 값을 내려주지 않는다.
  assert.deepEqual(res.body, { ready: true, people: 5, tags: [], plotsTag: null, plots: [] });
});

test('읽기만 하는 요청은 프로필을 만들지 않는다', async () => {
  const db = memoryDb();
  const handler = makeHandler(db);
  for (let n = 1; n <= 5; n++) await call(handler, put(n, ['늑대'], [[1, 3]]));
  const res = await call(handler, { action: 'get', tags: ['늑대', '없는태그'] });
  assert.deepEqual(res.body.tags, [{ tag: '늑대', share: 1 }]);
  assert.equal(db.profiles.size, 5);
});

test('참여를 끄면 프로필을 지우고 집계에서도 뺀다', async () => {
  const db = memoryDb();
  const handler = makeHandler(db);
  for (let n = 1; n <= 5; n++) await call(handler, put(n, ['늑대'], [[1, 3]]));
  assert.deepEqual((await call(handler, { action: 'delete', clientId: id(5) })).body, { deleted: true });
  assert.equal(db.profiles.has(id(5)), false);
  assert.equal(db.counters.get('total|total').n, 4);
  assert.equal(db.counters.get('tag#늑대|count').n, 4);
  assert.deepEqual(db.counters.get(`tag#늑대|plot#${plot(1)}`), { n: 4, score: 12 });
  // 없는 설치를 지워도 오류가 아니고, 집계는 그대로다.
  assert.deepEqual((await call(handler, { action: 'delete', clientId: id(5) })).body, { deleted: false });
  assert.equal(db.counters.get('total|total').n, 4);
});

test('오래 갱신이 없는 설치는 예약된 호출이 치운다', async () => {
  const db = memoryDb();
  let clock = 0;
  const handler = makeHandler(db, { now: () => clock });
  await call(handler, put(1, ['늑대'], [[1, 3]]));
  clock = (STALE_DAYS - 1) * 86_400_000;
  await call(handler, put(2, ['늑대'], [[1, 3]]));
  clock = (STALE_DAYS + 1) * 86_400_000;
  assert.deepEqual(await handler({ 'detail-type': 'Scheduled Event' }), { removed: 1 });
  assert.equal(db.profiles.has(id(1)), false);
  assert.equal(db.profiles.has(id(2)), true);
  assert.equal(db.counters.get('total|total').n, 1);
});

test('한 곳에서 너무 많이 올리면 막는다', async () => {
  const handler = makeHandler(memoryDb());
  let last;
  for (let n = 1; n <= 31; n++) last = await call(handler, put(n, ['늑대'], []), '9.9.9.9');
  assert.equal(last.status, 429);
  // 다른 곳에서 온 요청은 받는다.
  assert.equal((await call(handler, put(99, ['늑대'], []), '8.8.8.8')).status, 200);
});

test('POST 가 아니거나 형식이 다르면 거절한다', async () => {
  const handler = makeHandler(memoryDb());
  assert.equal((await handler({ requestContext: { http: { method: 'GET' } } })).statusCode, 405);
  assert.equal((await call(handler, { action: 'put', clientId: 'nope' })).status, 400);
});
