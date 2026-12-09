// 제타 바깥 문서(zeta-ai.io)에 들어가는 스크립트.
// - 대화방을 실제로 보고 있는 시간을 15초마다 알린다.
// - 대화 목록과 작품 소개 페이지에서 "대화방 → 작품" 짝을 찾는다.
// - 지금 제타 계정을 알아내 기록을 계정마다 나눈다.
// - 가장 마지막에 대화한 캐릭터의 얼굴을 오른쪽 아래에 띄운다(그리기는 dock-ui.js).
// 대화 내용은 대화 iframe 의 chat-frame.js 가 맡는다. 이 문서에서는 읽지 않는다.

(() => {
  const TICK_SECONDS = 15;
  const ACCOUNT_POLL_MS = 3000;
  const DOCK_CHECK_MS = 1000;
  const DOCK_POLL_MS = 5000;
  const NAV_POLL_MS = 1000;
  const LEAVE_POLL_MS = 1000;
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const ACCOUNT_ID = new RegExp(`^${UUID}$`, 'i');
  const ROOM_PATH = new RegExp(`/rooms/(${UUID})`, 'i');
  const PLOT_PATH = new RegExp(`/plots/(${UUID})`, 'i');
  // 작품 이미지 주소의 첫 ID 가 작품 ID 다.
  // 예: image.zeta-ai.io/plot-cover-image/{작품ID}/..., image.zeta-ai.io/profile-image/{작품ID}/{캐릭터ID}...
  const IMAGE_PLOT = new RegExp(`image\\.zeta-ai\\.io/(?:profile-image|plot-cover-image)/(${UUID})/`, 'i');

  // 기록을 제타 계정마다 따로 두려고 지금 계정의 ID 를 읽는다.
  // 제타 웹이 이 브라우저의 저장소(USER_QUERY_SNAPSHOT)에 적어 둔 값이다. 로그인 토큰은 읽지 않고 제타 서버에 묻지도 않는다.
  // 로그인하지 않은 상태에도 제타가 임시 계정 ID 를 주므로 그 기록도 따로 쌓인다.
  // ID 는 이 브라우저 안에서 기록을 나누는 데만 쓰고 밖으로 보내지 않는다.
  function accountId() {
    try {
      const id = JSON.parse(localStorage.getItem('USER_QUERY_SNAPSHOT'))?.userId;
      return typeof id === 'string' && ACCOUNT_ID.test(id) ? id.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  // 서비스 워커는 메시지에 붙은 계정으로 기록을 고른다.
  const link = connectExtension({ decorate: (message) => ({ ...message, account: accountId() }) });
  const lastActivityAt = trackActivity();
  const roomIdNow = () => location.pathname.match(ROOM_PATH)?.[1]?.toLowerCase() ?? null;
  const inRoom = () => ROOM_PATH.test(location.pathname);
  const focused = () => document.visibilityState === 'visible' && document.hasFocus();

  // 대화방과 작품의 짝 가운데 이미 알린 것. 한 번 알린 짝은 다시 보내지 않는다.
  // 계정이 바뀌거나 기록을 지우면 서비스 워커에 짝이 없으니 비우고 처음부터 다시 알린다.
  const reported = new Set();
  const forgetReportedRooms = () => reported.clear();

  // ── 계정 ──────────────────────────────────────────
  // 로그인하거나 로그아웃하면 바로 그 계정의 기록으로 바뀌게 계정을 자주 확인한다.
  let lastAccount;
  function reportAccount() {
    const id = accountId();
    if (id === lastAccount) return;
    lastAccount = id;
    forgetReportedRooms();
    link.send({ type: 'account' });
  }
  reportAccount();
  link.every(reportAccount, ACCOUNT_POLL_MS);

  // ── 대화방과 작품 짝짓기 ───────────────────────────
  // 기록 지우기(MBTI 초기화)는 사이드 패널에서 일어난다. 그때 계정 기록의 epoch 가 바뀌는 것으로 알아챈다.
  // 처음 보는 계정의 기록이 새로 생길 때도 epoch 가 바뀐다.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith('state:') && change.oldValue?.epoch !== change.newValue?.epoch) forgetReportedRooms();
    }
  });
  // 대화 목록의 항목은 대화방 링크 안에 작품 이미지가 들어 있다. 목록을 열기만 해도 짝을 알 수 있다.
  function reportRoomLinks() {
    const pairs = [];
    for (const anchor of document.querySelectorAll('a[href*="/rooms/"]')) {
      const roomId = anchor.getAttribute('href').match(ROOM_PATH)?.[1];
      const img = anchor.querySelector('img');
      const plotId = img && (img.currentSrc || img.src).match(IMAGE_PLOT)?.[1];
      if (!roomId || !plotId || reported.has(roomId)) continue;
      reported.add(roomId);
      pairs.push({ roomId: roomId.toLowerCase(), plotId: plotId.toLowerCase() });
    }
    if (pairs.length) link.send({ type: 'room-links', source: 'list', pairs });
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
      link.send({ type: 'room-links', source: 'nav', pairs: [{ roomId: toRoom.toLowerCase(), plotId: fromPlot.toLowerCase() }] });
    }
    lastPath = path;
  }

  link.every(() => {
    watchNavigation();
    reportRoomLinks();
  }, NAV_POLL_MS);

  // ── 시간 기록 ─────────────────────────────────────
  // 탭이 보이고 창에 초점이 있을 때만 알린다. 자리를 비웠는지는 iframe 활동과 합쳐 서비스 워커가 판단한다.
  // document.hasFocus() 는 초점이 iframe 안에 있어도 참이다.
  link.every(() => {
    if (!focused()) return;
    link.send({ type: 'tick', seconds: TICK_SECONDS, roomId: roomIdNow(), activeAt: lastActivityAt() });
  }, TICK_SECONDS * 1000);

  // 대화방을 보다가 떠나면 알린다. 서비스 워커가 그때의 마지막 말을 "본 것"으로 적어 두고,
  // 그 뒤에 온 답장만 새 답장으로 친다.
  // 다른 탭으로 가는 것뿐 아니라 다른 창이나 사이드 패널로 초점만 옮긴 것도 떠난 것이다. 탭은 여전히 보이는 상태라
  // visibilitychange 가 나지 않고, 초점이 대화 iframe 안에 있었으면 이 문서에는 blur 도 오지 않아서 직접 지켜본다.
  let watching = focused();
  function watchLeaving() {
    const now = focused();
    if (watching && !now && inRoom()) link.send({ type: 'room-left' });
    watching = now;
  }
  document.addEventListener('visibilitychange', watchLeaving);
  link.every(watchLeaving, LEAVE_POLL_MS);

  // ── 캐릭터 버튼 ───────────────────────────────────
  // 가장 마지막에 대화한 캐릭터의 얼굴이 오른쪽 아래에 떠 있다. 대화방 안에서는 숨긴다.
  // 제타 화면은 가운데 480px 기둥이라, 그 기둥의 오른쪽 아래, 아래 메뉴 위에 둔다.
  const dock = createZetaDock({
    send: link.send,
    request: link.request,
    // 다른 탭에 온 답장을 보러 갈 때는 그 대화방이 열려 있는 탭으로 옮겨 간다. 그 밖에는 이 탭에서 이동한다.
    go: (url, toReply) => {
      if (toReply) link.send({ type: 'open-zeta', url });
      else location.href = url;
    },
    anchor: 'right: max(12px, calc((100vw - 480px) / 2 + 12px)); bottom: 72px;',
    visible: focused,
  });
  link.onStop(() => dock.remove());

  // 제타가 화면 아래에 띄우는 안내 창(로그아웃 첫 방문의 "동의하기" 등)이 떠 있으면 버튼이 그 창을 가린다.
  const sheetOpen = () => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '동의하기' && b.offsetParent !== null);

  // 마지막으로 물어본 화면과 계정. 둘 중 하나가 바뀌거나 null 로 지우면 다시 묻는다.
  let dockPath = null;
  let dockAccount;
  const askAgain = () => {
    dockPath = null;
  };
  // 요청마다 번호를 붙인다. 서비스 워커가 답하는 데 걸리는 시간이 들쭉날쭉해서 응답이 보낸 순서대로 오지 않는다.
  let dockRequestNo = 0;

  // 화면이 바뀔 때마다 누구 얼굴을 띄울지 서비스 워커에 묻는다. 방금 나온 대화방의 캐릭터로 바뀌어야 하기 때문이다.
  async function requestDock() {
    const myNo = ++dockRequestNo;
    const askedOn = location.pathname;
    const res = await link.request({ type: 'dock-request' });
    // 그사이 새 요청을 보냈으면 이 응답은 옛것이다. 늦게 와서 새 화면을 덮지 않게 버린다.
    if (myNo !== dockRequestNo) return;
    if (!res?.ok || location.pathname !== askedOn || inRoom()) return;
    const found = res.result;
    if (!found) dock.remove();
    // 같은 캐릭터가 이미 떠 있으면 펼친 상태를 그대로 둔다. 다른 탭에서 읽었으면 1 만 지운다.
    else if (!dock.isShowing(found)) dock.show(found);
    else if (!found.unread) dock.clearUnread();
  }

  // 사이드 패널에서 캐릭터 버튼을 끄거나 켜면 바로 반영한다.
  // dockPing 은 답장이 도착했거나 읽혔을 때 서비스 워커가 바꾸는 값이다.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.dockPing)) askAgain();
  });

  link.every(() => {
    // 확장을 새로 고치면 이 탭의 스크립트는 연결이 끊긴다. 누를 수 없는 버튼이 남지 않게 바로 치우고 멈춘다.
    // 서비스 워커는 제타 탭에 새 스크립트를 다시 싣지 않아서, 그대로 두면 페이지를 새로 고칠 때까지 남는다.
    if (!link.alive()) {
      link.stop();
      return;
    }
    // 대화방에서는 대화를 방해하지 않게 지운다.
    if (inRoom() || sheetOpen()) {
      dock.remove();
      askAgain();
      return;
    }
    // 가려진 탭에서는 묻지 않는다. 보기 전에 답장 말풍선이 떴다가 사라지지 않게 한다.
    if (document.visibilityState !== 'visible') return;
    // 계정이 바뀌면 앞 계정의 캐릭터가 남아 보이지 않게 바로 다시 묻는다.
    const account = accountId();
    if (location.pathname === dockPath && account === dockAccount) return;
    dockPath = location.pathname;
    dockAccount = account;
    requestDock();
  }, DOCK_CHECK_MS);

  // 다른 탭의 대화방에 답장이 왔는지는 물어봐야 안다. 보이는 탭에서만 몇 초마다 다시 묻는다.
  link.every(() => {
    if (!inRoom() && focused()) askAgain();
  }, DOCK_POLL_MS);
})();
