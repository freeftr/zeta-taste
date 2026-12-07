// 제타 페이지에 들어가는 스크립트. 대화 내용은 읽지 않고 "대화방을 실제로 보고 있는 시간"만 잰다.
// 콘텐츠 스크립트는 모듈을 쓸 수 없어서 이 파일만으로 동작하게 둔다.

(() => {
  const TICK_SECONDS = 15;
  // 마지막 입력이나 스크롤 뒤 이 시간이 지나면 자리를 비운 것으로 본다.
  const IDLE_MS = 90_000;
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const ROOM_PATH = new RegExp(`/rooms/(${UUID})`, 'i');
  // 캐릭터 이미지 주소에 작품 ID 가 들어 있다. 예: image.zeta-ai.io/profile-image/{작품ID}/{캐릭터ID}.png
  // 내 프로필 사진(user-profile-image)도 반복되므로 작품 이미지 경로만 받는다.
  const IMAGE_PLOT = new RegExp(`image\\.zeta-ai\\.io/(?:profile-image|plot-cover-image)/(${UUID})/`, 'i');
  const LINK_PLOT = new RegExp(`/plots/(${UUID})`, 'i');

  let lastActivityAt = Date.now();
  const markActive = () => {
    lastActivityAt = Date.now();
  };
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll', 'touchstart']) {
    addEventListener(type, markActive, { passive: true, capture: true });
  }

  const isWatching = () =>
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    Date.now() - lastActivityAt < IDLE_MS;

  // 대화 화면에는 같은 캐릭터 얼굴이 메시지마다 반복된다.
  // 화면 옆의 다른 작품 카드는 한 번씩만 나오니 가장 많이 나온 작품 ID 가 지금 대화 중인 작품이다.
  function guessPlotId() {
    const votes = new Map();
    const vote = (id) => id && votes.set(id.toLowerCase(), (votes.get(id.toLowerCase()) ?? 0) + 1);
    for (const img of document.images) vote(img.currentSrc.match(IMAGE_PLOT)?.[1] ?? img.src.match(IMAGE_PLOT)?.[1]);
    for (const a of document.querySelectorAll('a[href*="/plots/"]')) vote(a.href.match(LINK_PLOT)?.[1]);
    let best = null;
    for (const [id, count] of votes) if (!best || count > best.count) best = { id, count };
    return best?.count >= 2 ? best.id : null;
  }

  setInterval(() => {
    if (!isWatching()) return;
    const roomId = location.pathname.match(ROOM_PATH)?.[1] ?? null;
    chrome.runtime
      .sendMessage({
        type: 'tick',
        seconds: TICK_SECONDS,
        roomId,
        plotHint: roomId ? guessPlotId() : null,
      })
      // 확장을 새로 고치면 옛 스크립트의 연결이 끊긴다. 페이지를 새로 고치면 다시 붙는다.
      .catch(() => {});
  }, TICK_SECONDS * 1000);
})();
