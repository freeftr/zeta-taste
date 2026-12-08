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
  // 가장 마지막에 대화한 캐릭터의 얼굴이 오른쪽 아래에 항상 떠 있다. 누르면 펼쳐져 그 캐릭터가 말을 걸고,
  // 하던 대화방으로 가는 버튼과 추천 작품이 보인다. 제타 페이지 스타일과 섞이지 않게 Shadow DOM 에 그린다.

  const DOCK_ID = 'zeta-mbti-card';
  const DOCK_STYLE = `
    :host { all: initial; }
    /* 제타 화면은 가운데 480px 기둥이다. 그 기둥의 오른쪽 아래, 아래 메뉴 위에 둔다. */
    .wrap { position: fixed; right: max(12px, calc((100vw - 480px) / 2 + 12px)); bottom: 72px; z-index: 2147483647;
      font-family: 'Pretendard Variable', 'Pretendard', -apple-system, 'Apple SD Gothic Neo', sans-serif; color: #fff; }
    button { font: inherit; color: inherit; }
    .face { position: relative; display: block; width: 60px; height: 60px; margin-left: auto; padding: 0; border: 0;
      border-radius: 50%; background: transparent; cursor: pointer; }
    .face img { width: 100%; height: 100%; box-sizing: border-box; border-radius: 50%; object-fit: cover;
      background: #3e3e42; border: 2px solid #6728ff; box-shadow: 0 8px 20px rgba(0,0,0,.5); }
    /* 메신저의 안 읽은 메시지 표시처럼 얼굴 왼쪽 위에 붙인다 */
    .unread { position: absolute; top: -4px; left: -4px; min-width: 20px; height: 20px; box-sizing: border-box; padding: 0 6px;
      border-radius: 10px; background: #ff3b30; font-size: 12px; font-weight: 700; line-height: 20px; text-align: center; }
    .panel { width: min(320px, calc(100vw - 24px)); max-height: calc(100vh - 170px); margin-bottom: 10px; padding: 14px;
      box-sizing: border-box; overflow-y: auto; border-radius: 16px; background: #212122;
      box-shadow: 0 12px 32px rgba(0,0,0,.45); animation: up .25s ease-out; }
    @keyframes up { from { transform: translateY(16px); opacity: 0; } to { transform: none; opacity: 1; } }
    [hidden] { display: none !important; }
    .head { display: flex; align-items: center; gap: 10px; }
    .avatar { flex: none; width: 44px; height: 44px; border-radius: 50%; object-fit: cover; background: #3e3e42; }
    .who { flex: 1; min-width: 0; }
    .name { font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .badge { display: inline-block; margin-top: 2px; padding: 1px 6px; border-radius: 6px;
      background: rgba(62,62,66,.84); color: rgba(255,255,255,.7); font-size: 12px; font-weight: 500; }
    .close { border: 0; background: transparent; color: rgba(255,255,255,.5); font-size: 18px; cursor: pointer; padding: 4px; }
    .bubble { margin: 12px 0 6px; padding: 10px 12px; border-radius: 4px 12px 12px 12px;
      background: rgba(62,62,66,.84); font-size: 14px; line-height: 1.45; }
    .plot { color: rgba(255,255,255,.5); font-size: 12px; }
    .go { width: 100%; height: 44px; padding: 0 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 12px; border: 0; border-radius: 6px;
      background: #6728ff; font-size: 15px; font-weight: 500; cursor: pointer; }
    .recs h2 { margin: 16px 0 4px; font-size: 13px; font-weight: 600; color: rgba(255,255,255,.7); }
    .rec { display: flex; align-items: center; gap: 10px; width: 100%; padding: 6px; border: 0; border-radius: 10px;
      background: transparent; text-align: left; cursor: pointer; }
    .rec:hover { background: rgba(62,62,66,.6); }
    .rec img { flex: none; width: 40px; height: 40px; border-radius: 8px; object-fit: cover; background: #3e3e42; }
    .rec .text { min-width: 0; }
    .rec .title, .rec .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rec .title { font-size: 14px; font-weight: 500; }
    .rec .sub { color: rgba(255,255,255,.5); font-size: 12px; }
    :focus-visible { outline: 2px solid #8b5cff; outline-offset: 2px; }
  `;

  // 지금 떠 있는 버튼이 누구 것인지. 같은 캐릭터면 화면을 옮겨도 다시 그리지 않는다.
  let dockPlotId = null;
  const removeDock = () => {
    document.getElementById(DOCK_ID)?.remove();
    dockPlotId = null;
  };

  function showDock(dock) {
    removeDock();
    const host = document.createElement('div');
    host.id = DOCK_ID;
    const root = host.attachShadow({ mode: 'closed' });
    // 틀만 문자열로 만들고, 캐릭터 이름과 대사는 외부에서 온 글이라 textContent 로만 넣는다.
    root.innerHTML = `<style>${DOCK_STYLE}</style>
      <div class="wrap">
        <div class="panel" hidden>
          <div class="head"><img class="avatar" alt=""><div class="who"><div class="name"></div><span class="badge"></span></div>
            <button class="close" aria-label="접기">✕</button></div>
          <div class="bubble"></div><div class="plot"></div><button class="go"></button>
          <div class="recs" hidden><h2>이런 작품은 어때요?</h2><div class="list"></div></div>
        </div>
        <button class="face" aria-expanded="false"><img alt=""><span class="unread" hidden>1</span></button>
      </div>`;
    const $ = (sel) => root.querySelector(sel);
    $('.face img').src = dock.imageUrl ?? '';
    $('.face').setAttribute('aria-label', `${dock.name}의 메시지 열기`);
    $('.unread').hidden = !dock.unread;
    $('.avatar').src = dock.imageUrl ?? '';
    $('.name').textContent = dock.name;
    $('.go').textContent = `${dock.name} 만나러 가기`;
    $('.badge').textContent = dock.badge;
    $('.bubble').textContent = dock.line;
    $('.plot').textContent = dock.plotName ? `「${dock.plotName}」` : '';

    let recsLoaded = false;
    async function loadRecs() {
      if (recsLoaded) return;
      recsLoaded = true;
      let recs = [];
      try {
        recs = (await chrome.runtime.sendMessage({ type: 'dock-recs' }))?.result ?? [];
      } catch {
        // 확장과 연결이 끊겼으면 추천 없이 둔다.
      }
      if (!recs.length) return;
      for (const rec of recs) {
        const row = document.createElement('button');
        row.className = 'rec';
        const img = document.createElement('img');
        img.alt = '';
        img.src = rec.imageUrl ?? '';
        const text = document.createElement('div');
        text.className = 'text';
        const title = document.createElement('div');
        title.className = 'title';
        title.textContent = rec.name;
        text.append(title);
        // 작품 이름과 캐릭터 이름이 같은 작품이 많다. 다를 때만 둘째 줄을 그린다.
        if (rec.characterName && rec.characterName.replace(/\s/g, '') !== String(rec.name).replace(/\s/g, '')) {
          const sub = document.createElement('div');
          sub.className = 'sub';
          sub.textContent = rec.characterName;
          text.append(sub);
        }
        row.append(img, text);
        row.addEventListener('click', () => {
          send({ type: 'card-action', kind: 'recommend', plotId: rec.id, action: 'open' });
          location.href = rec.url;
        });
        $('.list').append(row);
      }
      $('.recs').hidden = false;
    }

    function setOpen(open, { auto = false } = {}) {
      $('.panel').hidden = !open;
      $('.face').setAttribute('aria-expanded', String(open));
      if (!open) return;
      loadRecs();
      // 스스로 펼쳐진 것은 읽은 것으로 치지 않는다. 사용자가 직접 열었을 때만 1 을 지운다.
      if (auto) {
        send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'shown' });
        return;
      }
      $('.unread').hidden = true;
      send({ type: 'dock-read', plotId: dock.plotId });
    }

    $('.face').addEventListener('click', () => setOpen($('.panel').hidden));
    $('.close').addEventListener('click', () => {
      setOpen(false);
      send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'close' });
    });
    $('.go').addEventListener('click', () => {
      send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'open' });
      location.href = dock.url;
    });

    document.documentElement.append(host);
    dockPlotId = dock.plotId;
    if (dock.open && tabVisible()) setOpen(true, { auto: true });
  }

  const inRoom = () => ROOM_PATH.test(location.pathname);
  const tabVisible = () => document.visibilityState === 'visible' && document.hasFocus();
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
      const dock = res.result;
      if (!dock) removeDock();
      // 같은 캐릭터가 이미 떠 있으면 펼친 상태를 그대로 둔다.
      else if (dock.plotId !== dockPlotId || !document.getElementById(DOCK_ID)) showDock(dock);
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }
  every(() => {
    // 대화방에서는 대화를 방해하지 않게 지운다.
    if (inRoom() || sheetOpen()) {
      removeDock();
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
