import { test } from 'node:test';
import assert from 'node:assert/strict';
import { characterTexts, clipText, followRequest, introExcerpt, voiceRequest } from '../src/core/voice.js';
import { nudgeMessage } from '../src/core/nudge.js';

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

test('서버 문구가 있으면 그걸 쓰고 쉰 일수를 채운다', () => {
  const plot = { characterName: '제이', name: '호스트', line: '', voice: { lines: ['{days}일째네. 바빴어?'] } };
  assert.equal(nudgeMessage(plot, 4, 0).message, '4일째네. 바빴어?');
  // 0일이면 일수 문구를 못 쓰니 템플릿으로 돌아간다.
  assert.ok(!nudgeMessage(plot, 0, 0).message.includes('{days}'));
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

test('이어 쓰기 요청은 말한 캐릭터의 이름과 설명으로 바꿔 보내고, 마지막 대사와 쉰 일수만 더한다', () => {
  const plot = { id: 'x', characterName: '유채린', name: '작품', tags: ['학원물'], line: '', intro: '', characterAbout: '첫 캐릭터 설명' };
  const req = followRequest('c', plot, { name: '오덕우', about: '둘째 캐릭터 설명' }, '가'.repeat(200), 4.7);
  assert.equal(req.plot.characterName, '오덕우');
  assert.equal(req.plot.about, '둘째 캐릭터 설명');
  assert.deepEqual(Object.keys(req.follow).sort(), ['days', 'lastLine']);
  assert.equal(req.follow.lastLine.length, 120);
  assert.equal(req.follow.days, 4);
  // 쉰 일수는 서버가 받는 범위(1~365) 안으로 맞춘다.
  assert.equal(followRequest('c', plot, { name: '오덕우' }, '말', 0).follow.days, 1);
  assert.equal(followRequest('c', plot, { name: '오덕우' }, '말', 999).follow.days, 365);
});
