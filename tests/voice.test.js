import { test } from 'node:test';
import assert from 'node:assert/strict';
import { characterTexts, clipText, introExcerpt, matchesGender, preferredGender, voiceRequest } from '../src/voice.js';
import { nudgeMessage } from '../src/nudge.js';

test('첫 장면에서 따옴표 안 대사를 먼저 모은다', () => {
  const text = '*복도 끝에서 그가 고개를 들었다.*\n"왜 이제 와요. 한참 기다렸잖아요." *그는 웃었다.* "오늘은 어디 안 가는 거죠?"';
  assert.equal(introExcerpt([text]), '왜 이제 와요. 한참 기다렸잖아요. / 오늘은 어디 안 가는 거죠?');
});

test('대사가 거의 없으면 묘사까지 앞부분을 쓴다', () => {
  assert.equal(introExcerpt(['*그가 창밖을 본다.*  "응."']), '그가 창밖을 본다. "응."');
  assert.equal(introExcerpt(['가'.repeat(1000)]).length, 600);
});

test('캐릭터가 말한 부분만 뽑고, 대화 예시는 공개된 경우에만 쓴다', () => {
  const detail = {
    intros: [{ conversation: { messages: [{ senderType: 'BOT', content: '봇' }, { senderType: 'USER', content: '나' }] } }],
    conversations: [{ messages: [{ sender: 'BOT', content: '예시' }] }],
    isExampleConversationPublic: false,
  };
  assert.deepEqual(characterTexts(detail), ['봇']);
  assert.deepEqual(characterTexts({ ...detail, isExampleConversationPublic: true }), ['봇', '예시']);
});

test('서버로 보낼 칸을 길이에 맞게 자른다', () => {
  const plot = { id: 'x', characterName: '이'.repeat(40), name: '작품', tags: Array(12).fill('태그'), line: '', intro: '', characterAbout: '설'.repeat(700) };
  const req = voiceRequest('c', plot);
  assert.equal(req.plot.characterName.length, 30);
  assert.equal(req.plot.tags.length, 10);
  assert.equal(req.plot.about.length, 600);
  assert.deepEqual(Object.keys(req.plot).sort(), ['about', 'characterName', 'id', 'intro', 'line', 'plotName', 'tags']);
});

test('성별을 모르는 캐릭터는 거르지 않는다', () => {
  assert.equal(matchesGender({ voice: { gender: 'male' } }, 'female'), false);
  assert.equal(matchesGender({ voice: { gender: 'unknown' } }, 'female'), true);
  assert.equal(matchesGender({}, 'female'), true);
  assert.equal(matchesGender({ voice: { gender: 'male' } }, 'any'), true);
});

test('서버 문구가 있으면 그걸 쓰고 쉰 일수를 채운다', () => {
  const plot = { characterName: '제이', name: '호스트', line: '', voice: { lines: ['{days}일째네. 바빴어?'] } };
  assert.equal(nudgeMessage(plot, 4, 0).message, '4일째네. 바빴어?');
  // 0일이면 일수 문구를 못 쓰니 템플릿으로 돌아간다.
  assert.ok(!nudgeMessage(plot, 0, 0).message.includes('{days}'));
});

test('오래 머문 캐릭터의 성별이 한쪽으로 70% 넘게 쏠리면 그 성별로 정한다', () => {
  const plots = { a: { voice: { gender: 'male' } }, b: { voice: { gender: 'female' } }, c: { voice: { gender: 'unknown' } }, d: {} };
  assert.equal(preferredGender({ a: { seconds: 800 }, b: { seconds: 200 } }, plots), 'male');
  assert.equal(preferredGender({ a: { seconds: 600 }, b: { seconds: 400 } }, plots), 'any');
  assert.equal(preferredGender({ b: { seconds: 100 }, c: { seconds: 9000 }, d: { seconds: 9000 } }, plots), 'female');
  assert.equal(preferredGender({ c: { seconds: 100 } }, plots), 'any');
});

test('이모지가 반으로 잘리지 않는다', () => {
  const cut = clipText('가'.repeat(29) + '😀', 30);
  assert.equal(cut, '가'.repeat(29));
  assert.ok(cut.isWellFormed());
});

test('따옴표 짝이 어긋나면 묘사를 대사로 뽑지 않는다', () => {
  const text = '"안녕. *그가 웃으며 다가온다.* 오늘은 어디 가? 같이 갈래?';
  assert.ok(!introExcerpt([text]).includes('/'));
  assert.ok(introExcerpt([text]).startsWith('"안녕') || introExcerpt([text]).startsWith('안녕'));
});
