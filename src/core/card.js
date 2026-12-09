// 제타 화면 안에 띄우는 캐릭터 메시지 카드의 규칙. 순수 함수.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// 카드끼리는 이만큼 간격을 둔다.
export const CARD_GAP_MS = 30 * MINUTE;
// 같은 캐릭터의 다시 부르기 카드는 하루 한 번
export const SAME_COMEBACK_MS = 24 * HOUR;
// 추천 카드는 2시간에 한 번
export const RECOMMEND_GAP_MS = 2 * HOUR;

export function emptyCards() {
  return { lastAt: 0, lastRecommendAt: 0, comebackAt: {}, recommendAt: {}, events: [] };
}

/**
 * 지금 어떤 카드를 띄울 수 있는지 정한다.
 * @param force 테스트용. 간격을 무시한다.
 * @returns { comeback, recommend, resting } resting 은 하루 안에 다시 부르기 카드를 띄운 작품
 */
export function cardSlots(cards, now, { force = false } = {}) {
  const c = { ...emptyCards(), ...cards };
  if (force) return { comeback: true, recommend: true, resting: new Set() };
  if (now - c.lastAt < CARD_GAP_MS) return { comeback: false, recommend: false, resting: new Set() };
  const resting = new Set(Object.entries(c.comebackAt).filter(([, at]) => now - at < SAME_COMEBACK_MS).map(([id]) => id));
  return { comeback: true, recommend: now - c.lastRecommendAt >= RECOMMEND_GAP_MS, resting };
}

// 대화방 화면에서는 대화를 방해하지 않도록 카드를 띄우지 않는다.
export function canShowOn(pathname) {
  return !/\/rooms\/[0-9a-f-]{36}/i.test(pathname);
}
