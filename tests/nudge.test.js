import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarDaysSince, daysSince, followFallback, nudgeMessage, nudgeStage, recentPlays, speechLevel } from '../src/nudge.js';

const DAY = 24 * 60 * 60 * 1000;
const now = 100 * DAY;

test('안 들어온 지 2, 4, 7, 14일째에 한 번씩 알림을 보낸다', () => {
  const seen = now - 2 * DAY;
  assert.equal(nudgeStage(now - 1 * DAY, [], now), null);
  assert.equal(nudgeStage(seen, [], now), 2);
  assert.equal(nudgeStage(now - 3 * DAY, [], now), 2);
  assert.equal(nudgeStage(now - 5 * DAY, [], now), 4);
  assert.equal(nudgeStage(now - 30 * DAY, [], now), 14);
  // 한 번도 제타를 본 적이 없으면 보내지 않는다.
  assert.equal(nudgeStage(0, [], now), null);
});

test('같은 단계는 한 번만 보내고, 다음 단계가 되면 다시 보낸다', () => {
  const seen = now - 5 * DAY;
  const sentAtDay2 = [{ sentAt: seen + 2 * DAY, stage: 2 }];
  assert.equal(nudgeStage(now - 3 * DAY, [{ sentAt: now - 1 * DAY, stage: 2 }], now), null);
  assert.equal(nudgeStage(seen, sentAtDay2, now), 4);
  assert.equal(nudgeStage(seen, [...sentAtDay2, { sentAt: now - 1000, stage: 4 }], now), null);
  // 마지막 단계까지 보냈으면 그 뒤로는 보내지 않는다.
  assert.equal(nudgeStage(now - 40 * DAY, [{ sentAt: now - 20 * DAY, stage: 14 }], now), null);
});

test('제타에 다시 들어오면 처음부터 센다', () => {
  // 지난번 쉬는 동안 보낸 알림은 이번에 세지 않는다.
  const old = [{ sentAt: now - 10 * DAY, stage: 4 }];
  assert.equal(nudgeStage(now - 2 * DAY, old, now), 2);
});

test('알림은 마지막에 하던 작품의 캐릭터가 보내고, 잠깐 들른 작품은 뺀다', () => {
  const plays = {
    long: { seconds: 7200, lastAt: now - 5 * DAY },
    recent: { seconds: 600, lastAt: now - 2 * DAY },
    glance: { seconds: 30, lastAt: now - 1 * DAY },
  };
  assert.deepEqual(recentPlays(plays), ['recent', 'long']);
});

test('서버가 이어 쓰지 못하면 마지막 대사를 인용한다', () => {
  assert.equal(followFallback('안 돼...!', 4), '"안 돼...!" 여기서 멈춘 지 4일째야.');
  assert.equal(followFallback('기다릴게요.', 2, 'polite'), '"기다릴게요." 여기서 멈춘 지 2일째예요.');
  assert.ok(followFallback('가'.repeat(80), 7).startsWith(`"${'가'.repeat(40)}…"`));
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
