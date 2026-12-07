import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQueries, fetchSize, rankCandidates } from '../src/recommend.js';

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
