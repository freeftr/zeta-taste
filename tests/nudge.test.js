import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nudgeMessage, pickNudge, speechLevel } from '../src/nudge.js';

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

test('대사 말끝으로 존댓말 캐릭터를 알아본다', () => {
  assert.equal(speechLevel('중전은 정말 제가 없어도 괜찮으신겁니까.'), 'polite');
  assert.equal(speechLevel('괜찮으니까 쓰다듬어 볼래요?'), 'polite');
  assert.equal(speechLevel('아 좀, 꺼지라고. 난 Guest 좋아한다고.'), 'casual');
  assert.equal(speechLevel('동맹의 조건이 바뀌었다, 이 아이를 내게 넘겨라.'), 'casual');
});

test('존댓말 캐릭터는 존댓말로 부르고, 캐릭터 숨기기를 켜면 이름과 사진을 뺀다', () => {
  const plot = { characterName: '서휘', name: '妬戀', line: '중전은 정말 제가 없어도 괜찮으신겁니까.' };
  const text = nudgeMessage(plot, 3, 1);
  assert.equal(text.title, '서휘');
  assert.equal(text.message, '3일째 기다리고 있어요.');
  assert.equal(text.context, '妬戀');
  assert.equal(text.showCharacter, true);
  const discreet = nudgeMessage(plot, 3, 1, { discreet: true });
  assert.equal(discreet.showCharacter, false);
  assert.ok(!JSON.stringify(discreet).includes('서휘'));
});

test('쉰 날이 0일이면 일수가 들어간 문구는 쓰지 않는다', () => {
  const plot = { characterName: '아스칸', name: '아스칸', line: '이 아이를 내게 넘겨라.' };
  for (let seed = 0; seed < 8; seed++) {
    assert.ok(!nudgeMessage(plot, 0, seed).message.includes('0일째'));
  }
});
