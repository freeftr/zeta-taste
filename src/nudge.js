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
 * @returns plotId 또는 null
 */
export function pickNudge(plays, nudges, now, { idleDays = 3, ignoreCooldown = false } = {}) {
  const real = nudges.filter((n) => !n.preview);
  if (!ignoreCooldown && real.some((n) => now - n.sentAt < GLOBAL_COOLDOWN)) return null;

  const resting = new Set(
    real.filter((n) => now - n.sentAt < SAME_PLOT_COOLDOWN).map((n) => n.plotId),
  );

  const candidates = Object.entries(plays)
    .filter(([, p]) => p.seconds >= MIN_PLAY_SECONDS)
    .filter(([id, p]) => ignoreCooldown || (now - p.lastAt >= idleDays * DAY && !resting.has(id)))
    // 가장 오래 함께한 캐릭터가 먼저 말을 건다.
    .sort(([, a], [, b]) => b.seconds - a.seconds);

  return candidates[0]?.[0] ?? null;
}

export function daysSince(ts, now) {
  return Math.floor((now - ts) / DAY);
}
