// 하다가 멈춘 작품 중 누가 말을 걸지 고른다. 순수 함수.

const DAY = 24 * 60 * 60 * 1000;

// 잠깐 들러 본 작품은 "하다가 만" 작품으로 치지 않는다.
export const MIN_PLAY_SECONDS = 60;
// 같은 작품이 계속 조르지 않도록 한 번 말을 건 작품은 이 기간 동안 쉰다.
export const SAME_PLOT_COOLDOWN = 7 * DAY;
// 알림은 하루 한 번까지만 보낸다.
export const GLOBAL_COOLDOWN = DAY;

/**
 * @param plays  { [plotId]: { seconds, lastAt } }
 * @param nudges [{ plotId, sentAt, preview }]
 * @param idleDays 이만큼 손을 놓은 작품이 대상
 * @param ignoreCooldown 미리보기 버튼용. 쉬는 기간과 경과 일수를 무시한다.
 * @param exclude 이번에 고르지 않을 작품 (예: 보고 싶은 성별이 아닌 캐릭터)
 * @returns plotId 또는 null
 */
export function pickNudge(plays, nudges, now, { idleDays = 3, ignoreCooldown = false, exclude = new Set() } = {}) {
  const real = nudges.filter((n) => !n.preview);
  if (!ignoreCooldown && real.some((n) => now - n.sentAt < GLOBAL_COOLDOWN)) return null;

  const resting = new Set(
    real.filter((n) => now - n.sentAt < SAME_PLOT_COOLDOWN).map((n) => n.plotId),
  );

  const candidates = Object.entries(plays)
    .filter(([id, p]) => p.seconds >= MIN_PLAY_SECONDS && !exclude.has(id))
    .filter(([id, p]) => ignoreCooldown || (now - p.lastAt >= idleDays * DAY && !resting.has(id)))
    // 가장 오래 함께한 캐릭터가 먼저 말을 건다.
    .sort(([, a], [, b]) => b.seconds - a.seconds);

  return candidates[0]?.[0] ?? null;
}

// 다시 부르는 말. {days} 는 쉰 일수로 바뀐다.
const CALL_LINES = {
  casual: ['안 오고 뭐 해?', '{days}일째 기다리는 중인데.', '나 잊은 거 아니지?', '우리 이야기 아직 안 끝났어.'],
  polite: ['왜 안 오세요?', '{days}일째 기다리고 있어요.', '저 잊으신 건 아니죠?', '우리 이야기가 아직 남았어요.'],
};

// 한 줄 소개의 말끝으로 캐릭터가 존댓말을 쓰는지 본다.
// 한 줄 소개는 캐릭터 대사("중전은 정말 제가 없어도 괜찮으신겁니까.")일 때도 있고
// 줄거리("소개팅에 대타로 왔는데 상대가 지독한 철벽남이다.")일 때도 있다. 줄거리는 대부분 반말로 잡힌다.
export function speechLevel(line) {
  const ending = String(line ?? '').replace(/[\s.!?~…♡♥"'”’)]+$/u, '');
  return /(니까|니다|세요|에요|예요|어요|아요|해요|지요|죠|요)$/.test(ending) ? 'polite' : 'casual';
}

/**
 * 알림 문구를 만든다. 캐릭터 이름을 제목으로, 다시 부르는 말을 본문으로 쓴다.
 * @param seed 같은 문구만 반복되지 않게 고르는 값 (보내는 시각)
 * @param discreet 다른 사람이 화면을 볼 수 있을 때. 캐릭터를 드러내지 않는다.
 */
export function nudgeMessage(plot, days, seed, { discreet = false } = {}) {
  if (discreet) {
    return { title: '제타 취향 노트', message: '이어서 할 이야기가 있어요.', context: '', showCharacter: false };
  }
  // 서버가 캐릭터 말투로 만든 문구가 있으면 그걸 쓰고, 없으면 템플릿을 쓴다.
  const source = plot.voice?.lines?.length ? plot.voice.lines : CALL_LINES[plot.voice?.speech ?? speechLevel(plot.line)];
  const usable = source.filter((l) => days >= 1 || !l.includes('{days}'));
  const lines = usable.length ? usable : CALL_LINES[speechLevel(plot.line)].filter((l) => !l.includes('{days}'));
  const call = lines[Math.abs(seed) % lines.length].replaceAll('{days}', String(days));
  return { title: plot.characterName, message: call, context: plot.name, showCharacter: true };
}

export function daysSince(ts, now) {
  return Math.floor((now - ts) / DAY);
}
