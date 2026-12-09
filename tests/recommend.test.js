import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQueries, buildRefillQueries, fetchSize, pickVariety, pruneShown, rankCandidates, SHOWN_TTL_MS, tasteKeyOf } from '../src/core/recommend.js';

const taste = [
  { tag: '인외', share: 0.6 },
  { tag: '무뚝뚝', share: 0.3 },
  { tag: 'hl', share: 0.1 },
];

test('이미 대화한 작품과 중복 작품과 겹치는 태그가 없는 작품을 뺀다', () => {
  const candidates = [
    { id: 'played', tags: ['인외'], interactionCount: 1 },
    { id: 'a', tags: ['인외'], interactionCount: 1 },
    { id: 'a', tags: ['인외'], interactionCount: 1 },
    { id: 'none', tags: ['학교'], interactionCount: 1_000_000 },
  ];
  const ids = rankCandidates(candidates, taste, ['played']).map((p) => p.id);
  assert.deepEqual(ids, ['a']);
});

test('취향이 더 맞으면 대화 수가 조금 적어도 앞선다', () => {
  const candidates = [
    { id: 'popular', tags: ['hl'], interactionCount: 1_000_000 },
    { id: 'match', tags: ['인외', '무뚝뚝'], interactionCount: 100_000 },
  ];
  const [first] = rankCandidates(candidates, taste, []);
  assert.equal(first.id, 'match');
  assert.deepEqual(first.matched, ['인외', '무뚝뚝']);
});

test('취향이 같으면 대화 수가 많은 쪽이 앞선다', () => {
  const candidates = [
    { id: 'small', tags: ['인외'], interactionCount: 100 },
    { id: 'big', tags: ['인외'], interactionCount: 100_000 },
  ];
  assert.equal(rankCandidates(candidates, taste, [])[0].id, 'big');
});

test('좁은 조합부터, 같은 크기 안에서는 취향 순위가 높은 조합부터 검색한다', () => {
  const queries = buildQueries(['늑대', '인외', '무뚝뚝', '다정', '다섯번째']);
  assert.equal(queries.length, 4 + 6 + 4);
  assert.deepEqual(queries[0], ['늑대', '인외', '무뚝뚝']);
  assert.deepEqual(queries[4], ['늑대', '인외']);
  assert.deepEqual(queries.at(-1), ['다정']);
  assert.ok(queries.every((q) => !q.includes('다섯번째')));
});

test('태그가 하나뿐이면 그 태그로만 검색한다', () => {
  assert.deepEqual(buildQueries(['인외']), [['인외']]);
});

test('작은 조합은 끝까지 받고 큰 조합은 앞쪽만 받는다', () => {
  assert.equal(fetchSize(0), 0);
  assert.equal(fetchSize(160), 160);
  assert.equal(fetchSize(37_048), 100);
});

const pool = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, score: 25 - i }));

test('다시 찾기는 아직 안 보여 준 작품에서 고른다', () => {
  const first = pool.slice(0, 10).map((p) => p.id);
  const { items, shown } = pickVariety(pool, first, 10, () => 0.5);
  assert.equal(items.length, 10);
  assert.ok(items.every((p) => !first.includes(p.id)));
  assert.equal(shown.length, 20);
});

test('남은 후보가 모자라면 처음부터 다시 돈다', () => {
  const almostAll = pool.slice(0, 20).map((p) => p.id);
  const { items, shown } = pickVariety(pool, almostAll, 10, () => 0.1);
  assert.equal(items.length, 10);
  assert.equal(shown.length, 10);
});

test('고른 작품은 점수순으로 보여 준다', () => {
  const { items } = pickVariety(pool, [], 5, () => 0.9);
  const scores = items.map((p) => p.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
});

test('후보가 떨어지면 상위 태그 두 개 조합과 태그 하나짜리 검색을 이어서 받는다', () => {
  const queries = buildRefillQueries(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.equal(queries.length, 6 + 6);
  assert.deepEqual(queries[0], ['a', 'b']);
  assert.deepEqual(queries.at(-1), ['f']);
});

test('보여 준 작품 기록은 14일이 지나면 지운다', () => {
  const now = 100 * SHOWN_TTL_MS;
  const kept = pruneShown({ old: now - SHOWN_TTL_MS - 1, recent: now - 1000 }, now);
  assert.deepEqual(Object.keys(kept), ['recent']);
});

test('추천 캐시 키는 상위 태그 순서가 바뀌어도 같다', () => {
  assert.equal(tasteKeyOf(['a', 'b', 'c', 'd', 'e']), tasteKeyOf(['d', 'c', 'b', 'a', 'z']));
  assert.notEqual(tasteKeyOf(['a', 'b', 'c', 'd']), tasteKeyOf(['a', 'b', 'c', 'x']));
});
