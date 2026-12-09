import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canShowOn, CARD_GAP_MS, cardSlots, RECOMMEND_GAP_MS, SAME_COMEBACK_MS } from '../src/core/card.js';
import { firstMeetMessage } from '../src/core/nudge.js';

const now = 1_000_000_000;

test('카드끼리는 30분 간격을 둔다', () => {
  const slots = cardSlots({ lastAt: now - CARD_GAP_MS + 1 }, now);
  assert.equal(slots.comeback, false);
  assert.equal(slots.recommend, false);
});

test('추천 카드는 2시간에 한 번, 다시 부르기 카드는 같은 캐릭터가 하루에 한 번', () => {
  const slots = cardSlots({ lastAt: now - CARD_GAP_MS, lastRecommendAt: now - RECOMMEND_GAP_MS + 1, comebackAt: { a: now - 1000, b: now - SAME_COMEBACK_MS } }, now);
  assert.equal(slots.comeback, true);
  assert.equal(slots.recommend, false);
  assert.deepEqual([...slots.resting], ['a']);
});

test('테스트용 강제 표시는 간격을 무시한다', () => {
  assert.deepEqual(cardSlots({ lastAt: now }, now, { force: true }).recommend, true);
});

test('대화방 화면에서는 카드를 띄우지 않는다', () => {
  assert.equal(canShowOn('/ko/rooms/bd09e6dd-75aa-413d-a8c7-f08ea0c4d139'), false);
  assert.equal(canShowOn('/ko/rooms'), true);
  assert.equal(canShowOn('/ko'), true);
});

test('추천 캐릭터는 처음 만나는 말투로, 존댓말 캐릭터는 존댓말로 말을 건다', () => {
  const polite = firstMeetMessage({ characterName: '서휘', name: '妬戀', line: '중전은 정말 제가 없어도 괜찮으신겁니까.' }, 0);
  assert.equal(polite.message, '처음 뵙는 분이네요. 잠깐 이야기 나눌까요?');
  const casual = firstMeetMessage({ characterName: '아스칸', name: '아스칸', line: '이 아이를 내게 넘겨라.' }, 0);
  assert.equal(casual.message, '처음 보는 얼굴인데, 나랑 얘기 좀 할래?');
});
