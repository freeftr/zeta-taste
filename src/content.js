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
  const IN_FRAME = location.hostname === 'frame.pingpong.ai';

  // 기록을 제타 계정마다 따로 두려고 지금 계정의 ID 를 읽는다.
  // 제타 웹이 이 브라우저의 저장소(USER_QUERY_SNAPSHOT)에 적어 둔 값이다. 로그인 토큰은 읽지 않고 제타 서버에 묻지도 않는다.
  // 로그인하지 않은 상태에도 제타가 임시 계정 ID 를 주므로 그 기록도 따로 쌓인다.
  // ID 는 이 브라우저 안에서 기록을 나누는 데만 쓰고 밖으로 보내지 않는다.
  const ACCOUNT_ID = new RegExp(`^${UUID}$`, 'i');
  function accountId() {
    try {
      const id = JSON.parse(localStorage.getItem('USER_QUERY_SNAPSHOT'))?.userId;
      return typeof id === 'string' && ACCOUNT_ID.test(id) ? id.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  function send(message) {
    try {
      if (!chrome.runtime?.id) throw new Error('extension context invalidated');
      // 대화 iframe 은 제타와 저장소가 달라 계정을 모른다. 바깥 문서만 계정을 붙인다.
      const body = IN_FRAME ? message : { ...message, account: accountId() };
      chrome.runtime.sendMessage(body).catch(() => {});
    } catch {
      timers.forEach(clearInterval);
    }
  }

  // ── 대화 iframe ─────────────────────────────────────

  if (IN_FRAME) {
    every(() => {
      if (Date.now() - lastActivityAt < TICK_SECONDS * 1000) send({ type: 'frame-activity' });
    }, 10_000);
    return;
  }

  // ── 바깥 문서 ───────────────────────────────────────

  // 로그인하거나 로그아웃하면 바로 그 계정의 기록으로 바뀌게 계정을 자주 확인한다.
  let lastAccount;
  function reportAccount() {
    const id = accountId();
    if (id === lastAccount) return;
    lastAccount = id;
    send({ type: 'account' });
  }
  reportAccount();
  every(reportAccount, 3000);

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
    if (pairs.length) send({ type: 'room-links', source: 'list', pairs });
  }

  // 작품 소개 페이지에서 "대화 시작하기"를 누르면 같은 탭에서 대화방으로 넘어간다.
  // 제타는 화면 전환 때 페이지를 새로 불러오지 않아서 주소 변화를 직접 지켜본다.
  let lastPath = '';
  // 뒤로 가기나 앞으로 가기로 생긴 주소 변화는 "대화 시작하기"가 아니다.
  // 다른 작품 소개를 보다가 뒤로 가기로 대화방에 돌아온 경우에 그 대화방을 엉뚱한 작품과 짝짓지 않게 표시해 둔다.
  let cameByHistory = false;
  addEventListener('popstate', () => {
    cameByHistory = true;
  });
  function watchNavigation() {
    const path = location.pathname;
    if (path === lastPath) return;
    const byHistory = cameByHistory;
    cameByHistory = false;
    const fromPlot = lastPath.match(PLOT_PATH)?.[1];
    const toRoom = path.match(ROOM_PATH)?.[1];
    if (fromPlot && toRoom && !byHistory) {
      // 서비스 워커는 이 신호로 이미 있는 짝을 덮지 않는다. 대화 목록에서 본 짝이 더 확실하기 때문이다.
      send({ type: 'room-links', source: 'nav', pairs: [{ roomId: toRoom.toLowerCase(), plotId: fromPlot.toLowerCase() }] });
    }
    lastPath = path;
  }

  // ── 캐릭터 버튼 ───────────────────────────────────
  // 가장 마지막에 대화한 캐릭터의 얼굴이 오른쪽 아래에 떠 있다. 대화방 안에서는 숨긴다.
  // 그리는 코드는 dock.js 에 있다. 제타 화면은 가운데 480px 기둥이라, 그 기둥의 오른쪽 아래, 아래 메뉴 위에 둔다.
  const tabVisible = () => document.visibilityState === 'visible' && document.hasFocus();
  const dock = createZetaDock({
    send,
    go: (url) => {
      location.href = url;
    },
    anchor: 'right: max(12px, calc((100vw - 480px) / 2 + 12px)); bottom: 72px;',
    visible: tabVisible,
  });

  const inRoom = () => ROOM_PATH.test(location.pathname);
  // 제타가 화면 아래에 띄우는 안내 창(로그아웃 첫 방문의 "동의하기" 등)이 떠 있으면 버튼이 그 창을 가린다.
  const sheetOpen = () => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '동의하기' && b.offsetParent !== null);

  let dockPath = null;
  let dockAccount;

  // 화면이 바뀔 때마다 누구 얼굴을 띄울지 서비스 워커에 묻는다. 방금 나온 대화방의 캐릭터로 바뀌어야 하기 때문이다.
  async function requestDock() {
    const askedOn = location.pathname;
    try {
      if (!chrome.runtime?.id) return;
      const res = await chrome.runtime.sendMessage({ type: 'dock-request', account: accountId() });
      if (!res?.ok || location.pathname !== askedOn || inRoom()) return;
      const found = res.result;
      if (!found) dock.remove();
      // 같은 캐릭터가 이미 떠 있으면 펼친 상태를 그대로 둔다.
      else if (found.plotId !== dock.plotId() || !dock.exists()) dock.show(found);
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }
  // 사이드 패널에서 캐릭터 버튼을 끄거나 켜면 바로 반영한다.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) dockPath = null;
  });

  every(() => {
    // 대화방에서는 대화를 방해하지 않게 지운다.
    if (inRoom() || sheetOpen()) {
      dock.remove();
      dockPath = null;
      return;
    }
    // 계정이 바뀌면 앞 계정의 캐릭터가 남아 보이지 않게 바로 다시 묻는다.
    const account = accountId();
    if (location.pathname === dockPath && account === dockAccount) return;
    dockPath = location.pathname;
    dockAccount = account;
    requestDock();
  }, 1000);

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
