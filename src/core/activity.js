// 사용자가 대화방을 보고 있는지 판단한다. 순수 함수.

// 마지막 입력이나 스크롤 뒤 이 시간이 지나면 자리를 비운 것으로 본다.
export const IDLE_MS = 90_000;

// 제타 대화 화면은 iframe 안에 있어서, 대화 중 입력은 바깥 문서가 아니라 iframe 에서 일어난다.
// 바깥 문서와 대화 iframe 중 한쪽이라도 최근에 움직였으면 보고 있는 것으로 센다.
export function isWatching(topActiveAt, frameActiveAt, now) {
  const idle = now - Math.max(topActiveAt ?? 0, frameActiveAt ?? 0);
  // 시계가 뒤로 가서 마지막 움직임이 미래로 찍혀 있으면 보고 있지 않은 것으로 본다.
  return idle >= 0 && idle < IDLE_MS;
}
