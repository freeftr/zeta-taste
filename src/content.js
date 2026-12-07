// 제타 페이지에 들어가는 스크립트. 대화 내용은 읽지 않고 "대화방을 실제로 보고 있는 시간"만 잰다.
// 콘텐츠 스크립트는 모듈을 쓸 수 없어서 이 파일만으로 동작하게 둔다.
//
// 제타 대화 화면은 frame.pingpong.ai iframe 안에 그려진다. 그래서 이 스크립트는 두 곳에서 돈다.
// - 바깥 문서(zeta-ai.io): 주소로 대화방 ID 를 알고, 대화 목록과 작품 소개 페이지에서 작품 ID 를 찾는다.
// - 대화 iframe(frame.pingpong.ai): 키 입력, 스크롤, 마우스 움직임이 있었다는 사실만 알린다.

(() => {
  const TICK_SECONDS = 15;
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

  let lastActivityAt = Date.now();
  const markActive = () => {
    lastActivityAt = Date.now();
  };
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll', 'touchstart']) {
    addEventListener(type, markActive, { passive: true, capture: true });
  }

  // 확장을 새로 고치거나 지우면 이미 열려 있던 탭의 옛 스크립트는 확장과 연결이 끊긴다.
  // 이때 sendMessage 는 비동기 오류가 아니라 즉시 예외를 던지므로 try 로 잡고, 반복 작업을 모두 멈춘다.
  // 페이지를 새로 고치면 새 스크립트가 다시 붙는다.
  const timers = [];
  const every = (fn, ms) => timers.push(setInterval(fn, ms));
  function send(message) {
    try {
      if (!chrome.runtime?.id) throw new Error('extension context invalidated');
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      timers.forEach(clearInterval);
    }
  }

  // ── 대화 iframe ─────────────────────────────────────

  if (location.hostname === 'frame.pingpong.ai') {
    every(() => {
      if (Date.now() - lastActivityAt < TICK_SECONDS * 1000) send({ type: 'frame-activity' });
    }, 10_000);
    return;
  }

  // ── 바깥 문서 ───────────────────────────────────────

  const ROOM_PATH = new RegExp(`/rooms/(${UUID})`, 'i');
  const PLOT_PATH = new RegExp(`/plots/(${UUID})`, 'i');
  // 작품 이미지 주소의 첫 ID 가 작품 ID 다.
  // 예: image.zeta-ai.io/plot-cover-image/{작품ID}/..., image.zeta-ai.io/profile-image/{작품ID}/{캐릭터ID}...
  const IMAGE_PLOT = new RegExp(`image\\.zeta-ai\\.io/(?:profile-image|plot-cover-image)/(${UUID})/`, 'i');

  // 대화 목록의 항목은 대화방 링크 안에 작품 이미지가 들어 있다. 목록을 열기만 해도 짝을 알 수 있다.
  const reported = new Set();
  function reportRoomLinks() {
    const pairs = [];
    for (const link of document.querySelectorAll('a[href*="/rooms/"]')) {
      const roomId = link.getAttribute('href').match(ROOM_PATH)?.[1];
      const img = link.querySelector('img');
      const plotId = img && (img.currentSrc || img.src).match(IMAGE_PLOT)?.[1];
      if (!roomId || !plotId || reported.has(roomId)) continue;
      reported.add(roomId);
      pairs.push({ roomId: roomId.toLowerCase(), plotId: plotId.toLowerCase() });
    }
    if (pairs.length) send({ type: 'room-links', pairs });
  }

  // 작품 소개 페이지에서 "대화 시작하기"를 누르면 같은 탭에서 대화방으로 넘어간다.
  // 제타는 화면 전환 때 페이지를 새로 불러오지 않아서 주소 변화를 직접 지켜본다.
  let lastPath = '';
  function watchNavigation() {
    const path = location.pathname;
    if (path === lastPath) return;
    const fromPlot = lastPath.match(PLOT_PATH)?.[1];
    const toRoom = path.match(ROOM_PATH)?.[1];
    if (fromPlot && toRoom) {
      send({ type: 'room-links', pairs: [{ roomId: toRoom.toLowerCase(), plotId: fromPlot.toLowerCase() }] });
    }
    lastPath = path;
  }

  every(() => {
    watchNavigation();
    reportRoomLinks();
  }, 1000);

  // 탭이 보이고 창에 초점이 있을 때만 알린다. 자리를 비웠는지는 iframe 활동과 합쳐 서비스 워커가 판단한다.
  // document.hasFocus() 는 초점이 iframe 안에 있어도 참이다.
  every(() => {
    if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
    send({
      type: 'tick',
      seconds: TICK_SECONDS,
      roomId: location.pathname.match(ROOM_PATH)?.[1]?.toLowerCase() ?? null,
      activeAt: lastActivityAt,
    });
  }, TICK_SECONDS * 1000);
})();
