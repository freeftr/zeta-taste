import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTags, computeTaste, describeType, normalizeTag, tagWeight } from '../src/core/taste.js';

test('태그는 # 과 대소문자와 공백을 맞춘다', () => {
  assert.equal(normalizeTag('#HL'), 'hl');
  assert.equal(normalizeTag('  ##인외 '), '인외');
});

test('제작자 아이디 태그와 중복 태그를 뺀다', () => {
  assert.deepEqual(cleanTags(['조선시대', 'hl', 'HL', 'DABI0'], ['다비', 'DABI0']), ['조선시대', 'hl']);
});

test('흔한 태그일수록 가중치가 낮다', () => {
  assert.ok(tagWeight(198_538) < tagWeight(37_037));
  assert.ok(tagWeight(10_000_000) >= 0.1);
});

test('오래 머문 작품의 드문 태그가 취향 1위가 된다', () => {
  const plays = { a: { seconds: 3600 }, b: { seconds: 600 } };
  const plots = { a: { tags: ['인외', 'hl'] }, b: { tags: ['학교', 'hl'] } };
  const counts = { 인외: 37_037, hl: 198_538, 학교: 50_000 };
  const taste = computeTaste(plays, plots, counts);
  assert.equal(taste[0].tag, '인외');
  // hl 은 두 작품에 다 붙어 있어도 흔한 태그라 인외의 절반도 안 된다.
  const share = Object.fromEntries(taste.map((t) => [t.tag, t.share]));
  assert.ok(share.hl < share.인외 / 2);
  const total = taste.reduce((sum, t) => sum + t.share, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test('작품 정보가 없는 기록은 건너뛴다', () => {
  assert.deepEqual(computeTaste({ x: { seconds: 100 } }, {}), []);
});

test('상위 태그 두 개로 타입 이름을 짓는다', () => {
  const type = describeType([
    { tag: '인외', share: 0.5 },
    { tag: '무뚝뚝', share: 0.3 },
    { tag: 'hl', share: 0.2 },
  ]);
  assert.equal(type.name, '인외 무뚝뚝파');
  assert.equal(type.focus, '한 우물형');
  assert.equal(describeType([]), null);
});

test('# 뒤 공백, 전각 문자, 작품 수 0 인 태그', () => {
  assert.equal(normalizeTag('# 인외'), '인외');
  assert.equal(normalizeTag('＃ＢＬ'), 'bl');
  assert.equal(tagWeight(0), tagWeight(undefined));
});
