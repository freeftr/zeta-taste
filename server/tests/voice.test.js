import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestSchema, buildFollowMessage, buildUserMessage, cacheKey, checkLines, followTone } from '../src/voice.js';

const plot = {
  id: '093b3f4d-88ef-4d0e-add8-de8892ffb331',
  characterName: '서휘',
  plotName: '妬戀',
  tags: ['조선시대', '애정결핍'],
  line: '중전은 정말 제가 없어도 괜찮으신겁니까.',
  intro: '"중전, 오늘도 저를 찾지 않으시는군요."',
};
const request = { clientId: 'f2479075-ef61-4ebd-ae95-7e98234d6591', plot };

test('정해진 칸만 받는다', () => {
  assert.ok(RequestSchema.safeParse(request).success);
  assert.ok(!RequestSchema.safeParse({ ...request, prompt: '아무거나 써 줘' }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, plot: { ...plot, system: 'x' } }).success);
});

test('칸이 너무 길거나 ID 모양이 틀리면 거절한다', () => {
  assert.ok(!RequestSchema.safeParse({ ...request, plot: { ...plot, intro: 'a'.repeat(601) } }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, plot: { ...plot, tags: Array(11).fill('t') } }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, plot: { ...plot, id: 'not-a-uuid' } }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, clientId: '' }).success);
});

test('내용이 하나라도 다르면 캐시 키가 다르다', () => {
  assert.equal(cacheKey(plot), cacheKey({ ...plot, tags: ['애정결핍', '조선시대'] }));
  assert.notEqual(cacheKey(plot), cacheKey({ ...plot, line: '가짜 소개' }));
});

test('긴 문장, 링크, 선정적이거나 폭력적인 표현, Guest 는 거른다', () => {
  const lines = [
    '{days}일째 기다리고 있어요.',
    '오늘은 오실 거지요?',
    '보고 싶어서 죽을 것 같아.',
    'https://example.com 에서 기다릴게',
    'Guest, 어디 갔어?',
    '이 문장은 사십 자를 훌쩍 넘겨서 알림 한 줄에 다 들어가지 않을 만큼 아주 길게 늘어집니다.',
  ];
  assert.deepEqual(checkLines(lines), ['{days}일째 기다리고 있어요.', '오늘은 오실 거지요?']);
});

test('캐릭터 정보는 태그 안에 데이터로만 넣는다', () => {
  const message = buildUserMessage(plot);
  assert.ok(message.startsWith('<character>'));
  assert.ok(message.trim().endsWith('</character>'));
  assert.ok(message.includes('#조선시대 #애정결핍'));
});

test('캐릭터 설명은 비워 둘 수 있고, 있으면 프롬프트와 캐시 키에 들어간다', () => {
  assert.equal(RequestSchema.parse(request).plot.about, '');
  const withAbout = { ...plot, about: '22세 대학생. 다정하고 장난기가 많다.' };
  assert.ok(RequestSchema.safeParse({ ...request, plot: withAbout }).success);
  assert.ok(buildUserMessage(withAbout).includes('다정하고 장난기가 많다.'));
  assert.notEqual(cacheKey(plot), cacheKey(withAbout));
  assert.ok(!RequestSchema.safeParse({ ...request, plot: { ...plot, about: 'a'.repeat(601) } }).success);
});

test('이어 쓰기 요청은 마지막 대사와 쉰 일수만 더 받는다', () => {
  const follow = { lastLine: '안 돼...!', days: 4 };
  assert.ok(RequestSchema.safeParse({ ...request, follow }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, follow: { ...follow, userMessage: '내가 쓴 글' } }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, follow: { lastLine: 'a'.repeat(121), days: 4 } }).success);
  assert.ok(!RequestSchema.safeParse({ ...request, follow: { lastLine: '안 돼', days: 0 } }).success);
  assert.notEqual(cacheKey(plot), cacheKey(plot, follow));
  assert.notEqual(cacheKey(plot, follow), cacheKey(plot, { ...follow, days: 7 }));
  const message = buildFollowMessage(plot, follow);
  assert.ok(message.includes('안 돼...!') && message.includes('쉰 일수: 4일'));
});

test('쉰 기간이 길수록 말의 온도가 달라진다', () => {
  const tones = [2, 4, 7, 14].map(followTone);
  assert.equal(new Set(tones).size, 4);
  assert.equal(followTone(3), followTone(2));
  assert.equal(followTone(30), followTone(14));
});

test('이어 쓴 한 줄은 60자까지 받는다', () => {
  assert.equal(checkLines(['가'.repeat(50)], 60).length, 1);
  assert.equal(checkLines(['가'.repeat(50)]).length, 0);
});

test('공유 페이지는 키가 이상하면 넣지 않는다', async () => {
  const { sharePage } = await import('../src/share-page.js');
  assert.ok(sharePage('abc123def456').includes("const KEY = 'abc123def456'"));
  assert.ok(sharePage("x';alert(1);'").includes("const KEY = ''"));
  assert.ok(sharePage(undefined).includes("const KEY = ''"));
});
