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

  // ── 캐릭터 메시지 카드 ─────────────────────────────
  // 서비스 워커가 고른 캐릭터가 오른쪽 아래에서 말을 건다. 제타 페이지 스타일과 섞이지 않게 Shadow DOM 에 그린다.

  const CARD_STYLE = `
    :host { all: initial; }
    /* 제타 웹은 가운데 480px 기둥에 그려진다. 카드는 그 기둥 안쪽 오른쪽 아래, 하단 탭 위에 둔다. */
    .wrap { position: fixed; right: max(12px, calc((100vw - 480px) / 2 + 12px)); bottom: 72px; z-index: 2147483647;
      font-family: 'Pretendard Variable', 'Pretendard', -apple-system, 'Apple SD Gothic Neo', sans-serif; color: #fff;
      animation: up .35s cubic-bezier(.2,.9,.3,1.2); }
    @keyframes up { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
    .card { width: 320px; padding: 14px; border-radius: 16px; background: #212122;
      box-shadow: 0 12px 32px rgba(0,0,0,.45); }
    .head { display: flex; align-items: center; gap: 10px; }
    .avatar { width: 52px; height: 52px; border-radius: 50%; object-fit: cover; background: #3e3e42;
      border: 2px solid #6728ff; flex: none; cursor: pointer; }
    .who { flex: 1; min-width: 0; }
    .name { font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .badge { display: inline-block; margin-top: 2px; padding: 1px 6px; border-radius: 6px;
      background: rgba(62,62,66,.84); color: rgba(255,255,255,.7); font-size: 12px; font-weight: 500; }
    .close { border: 0; background: transparent; color: rgba(255,255,255,.5); font-size: 18px; cursor: pointer; padding: 4px; }
    .bubble { margin: 12px 0 6px; padding: 10px 12px; border-radius: 4px 12px 12px 12px;
      background: rgba(62,62,66,.84); font-size: 14px; line-height: 1.45; }
    .plot { color: rgba(255,255,255,.5); font-size: 12px; }
    .go { width: 100%; height: 44px; margin-top: 12px; border: 0; border-radius: 6px;
      background: #6728ff; color: #fff; font: inherit; font-size: 15px; font-weight: 500; cursor: pointer; }
    .mini .card { width: auto; padding: 0; background: transparent; box-shadow: none; }
    .mini .who, .mini .close, .mini .bubble, .mini .plot, .mini .go { display: none; }
    .mini .avatar { width: 60px; height: 60px; box-shadow: 0 8px 20px rgba(0,0,0,.5); }
  `;

  function showCard(card) {
    document.getElementById('zeta-mbti-card')?.remove();
    const host = document.createElement('div');
    host.id = 'zeta-mbti-card';
    const root = host.attachShadow({ mode: 'closed' });
    // 틀만 문자열로 만들고, 캐릭터 이름과 대사는 외부에서 온 글이라 textContent 로만 넣는다.
    root.innerHTML = `<style>${CARD_STYLE}</style>
      <div class="wrap"><div class="card">
        <div class="head"><img class="avatar" alt=""><div class="who"><div class="name"></div><span class="badge"></span></div>
          <button class="close" aria-label="닫기">✕</button></div>
        <div class="bubble"></div><div class="plot"></div><button class="go"></button>
      </div></div>`;
    const $ = (sel) => root.querySelector(sel);
    $('.avatar').src = card.imageUrl ?? '';
    $('.name').textContent = card.name;
    $('.badge').textContent = card.badge;
    $('.bubble').textContent = card.line;
    $('.plot').textContent = card.plotName ? `「${card.plotName}」` : '';
    $('.go').textContent = card.button;

    const wrap = $('.wrap');
    let collapse = setTimeout(() => wrap.classList.add('mini'), 8000);
    send({ type: 'card-action', kind: card.kind, plotId: card.plotId, action: 'shown' });
    $('.avatar').addEventListener('click', () => {
      clearTimeout(collapse);
      wrap.classList.toggle('mini');
    });
    $('.close').addEventListener('click', () => {
      host.remove();
      send({ type: 'card-action', kind: card.kind, plotId: card.plotId, action: 'close' });
    });
    $('.go').addEventListener('click', () => {
      send({ type: 'card-action', kind: card.kind, plotId: card.plotId, action: 'open' });
      location.href = card.url;
    });
    document.documentElement.append(host);
  }

  const inRoom = () => ROOM_PATH.test(location.pathname);
  // 보이지 않는 배경 탭에서는 카드를 띄우지 않는다. 사용자가 보기 전에 카드가 접히고 간격만 써 버린다.
  const tabVisible = () => document.visibilityState === 'visible' && document.hasFocus();
  // 제타가 화면 아래에 띄우는 안내 창(로그아웃 첫 방문의 "동의하기" 등)이 떠 있으면 카드가 그 버튼을 가린다.
  const sheetOpen = () => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '동의하기' && b.offsetParent !== null);

  let cardPath = '';

  // 주소가 바뀔 때마다 카드를 띄울지 서비스 워커에 묻는다. 간격과 횟수는 서비스 워커가 정한다.
  async function requestCard() {
    const askedOn = location.pathname;
    try {
      if (!chrome.runtime?.id) return;
      const res = await chrome.runtime.sendMessage({ type: 'card-request' });
      // 서비스 워커가 다른 요청을 처리하는 중이면 다음 틱에 다시 묻는다.
      if (res?.result?.busy) {
        cardPath = '';
        return;
      }
      // 답을 기다리는 사이 다른 화면이나 대화방으로 넘어갔거나 탭이 가려졌으면 그리지 않는다.
      if (res?.ok && res.result && location.pathname === askedOn && !inRoom() && tabVisible()) showCard(res.result);
      else if (res?.ok && res.result) cardPath = '';
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }
  every(() => {
    // 대화방에서는 대화를 방해하지 않게 떠 있던 카드도 지운다.
    if (inRoom()) {
      document.getElementById('zeta-mbti-card')?.remove();
      cardPath = location.pathname;
      return;
    }
    if (location.pathname === cardPath) return;
    // 탭이 보이고 안내 창이 닫힐 때까지 기다렸다가 묻는다.
    if (!tabVisible() || sheetOpen()) return;
    cardPath = location.pathname;
    requestCard();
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
