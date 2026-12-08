import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarDaysSince, daysSince, nudgeMessage, pickNudge, speechLevel } from '../src/nudge.js';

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

test('존댓말 캐릭터는 존댓말로 부르고, 작품 이름을 아래에 둔다', () => {
  const plot = { characterName: '서휘', name: '妬戀', line: '중전은 정말 제가 없어도 괜찮으신겁니까.' };
  assert.deepEqual(nudgeMessage(plot, 3, 1), { title: '서휘', message: '3일째 기다리고 있어요.', context: '妬戀' });
});

test('쉰 날이 0일이면 일수가 들어간 문구는 쓰지 않는다', () => {
  const plot = { characterName: '아스칸', name: '아스칸', line: '이 아이를 내게 넘겨라.' };
  for (let seed = 0; seed < 8; seed++) {
    assert.ok(!nudgeMessage(plot, 0, seed).message.includes('0일째'));
  }
});

test('말투 판정: 반말 니까, 명사 요, 이모지로 끝나는 존댓말', () => {
  assert.equal(speechLevel('그러니까 내 말 들어.'), 'casual');
  assert.equal(speechLevel('무엇이든 해결해드립니다!'), 'polite');
  assert.equal(speechLevel('황후가 그렇게 억울합니까?'), 'polite');
  assert.equal(speechLevel('너는 내게 필요.'), 'casual');
  assert.equal(speechLevel('같이 가요 ㅎㅎ 💜'), 'polite');
  assert.equal(speechLevel('어서 오세요」'), 'polite');
});

test('서버 문구가 전부 일수 문구이고 0일째면 서버가 판단한 말투의 템플릿을 쓴다', () => {
  const plot = { characterName: '서휘', name: '妬戀', line: '줄거리다.', voice: { speech: 'polite', lines: ['{days}일째입니다.'] } };
  assert.ok(['왜 안 오세요?', '저 잊으신 건 아니죠?', '우리 이야기가 아직 남았어요.'].includes(nudgeMessage(plot, 0, 0).message));
});

test('기록이 미래 시각이어도 지난 날이 음수가 되지 않는다', () => {
  assert.equal(daysSince(now + 2 * 60 * 60 * 1000, now), 0);
});

test('화면용 날짜는 자정 기준이라 어젯밤 대화는 어제다', () => {
  const today = new Date(2026, 11, 8, 9, 0).getTime();
  const lastNight = new Date(2026, 11, 7, 23, 30).getTime();
  assert.equal(daysSince(lastNight, today), 0);
  assert.equal(calendarDaysSince(lastNight, today), 1);
});

test('줄임꼴 존댓말도 존댓말이고, 명사로 끝나는 줄거리는 반말이다', () => {
  for (const line of ['고마워요.', '기다려요', '몰라요..', '이것 좀 봐요', '돼요?', '잘 자요', '걱정 마요', '저도요.']) {
    assert.equal(speechLevel(line), 'polite', line);
  }
  for (const line of ['너는 내게 필요.', '그건 중요', '그러니까 내 말 들어.', '소개팅 상대가 철벽남이다.']) {
    assert.equal(speechLevel(line), 'casual', line);
  }
});
