// 제타 페이지에 들어가는 스크립트. "대화방을 실제로 보고 있는 시간"을 재고, 대화방에서 캐릭터가 마지막으로 한 말을 읽어 준다.
// 대화 내용 중 읽는 것은 캐릭터가 마지막으로 한 말의 앞부분(120자까지)뿐이다. 사용자가 쓴 글은 읽지 않는다.
// 그 한 줄은 캐릭터 팝업에 띄우고, 서비스 워커가 작품마다 하나씩 저장해 오래 안 들어왔을 때의 알림을 이어 쓰는 데 쓴다.
// 콘텐츠 스크립트는 모듈을 쓸 수 없어서 이 파일만으로 동작하게 둔다.
//
// 제타 대화 화면은 frame.pingpong.ai iframe 안에 그려진다. 그래서 이 스크립트는 두 곳에서 돈다.
// - 바깥 문서(zeta-ai.io): 주소로 대화방 ID 를 알고, 대화 목록과 작품 소개 페이지에서 작품 ID 를 찾는다.
// - 대화 iframe(frame.pingpong.ai): 키 입력, 스크롤, 마우스 움직임이 있었다는 사실과 새 답장이 도착한 것을 알린다.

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
  // 확장과 연결이 끊겼을 때 치울 것들
  const cleanups = [];
  const every = (fn, ms) => timers.push(setInterval(fn, ms));
  const IN_FRAME = location.hostname === 'frame.pingpong.ai';

  // 반복을 멈추고, 화면에 남은 버튼과 지켜보던 것도 함께 거둔다. 죽은 버튼이 대화방 위에 남지 않게 한다.
  function stop() {
    timers.forEach(clearInterval);
    cleanups.forEach((fn) => fn());
  }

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
      stop();
    }
  }

  // ── 대화 iframe ─────────────────────────────────────

  // 답장 감지. 메시지를 보내고 다른 탭으로 가 있는 사이 캐릭터의 답장이 오면 서비스 워커에 알린다.
  // 그 탭을 보고 있었는지는 서비스 워커가 판단한다. 보고 있었으면 아무 일도 하지 않는다.
  //
  // 제타 대화 화면(실제 Chrome 에서 확인한 구조):
  // - 메시지 목록은 [role="log"] 안에 있고, 메시지마다 data-index 가 차례로 붙는다.
  // - 글자는 .chat 칸에 들어 있다. 내가 보낸 메시지는 오른쪽 정렬(.ml-auto) 안에 .chat 이 있다.
  // - 캐릭터의 대사는 흰 글자(.text-white), 해설은 회색 글자다.
  function watchReplies() {
    const REPLY_MAX = 120;
    // 답장은 한 글자씩 써진다. 화면이 이만큼 조용해지면 다 쓴 것으로 본다.
    const QUIET_MS = 2500;
    let seenIndex = -1;
    let primed = false;
    let quiet;

    const messageItems = () => document.querySelectorAll('[role="log"] [data-index]');
    const isMine = (item) => Boolean(item.querySelector('.ml-auto .chat'));

    function lastMessage() {
      let last = null;
      for (const item of messageItems()) {
        if (!last || Number(item.dataset.index) > Number(last.dataset.index)) last = item;
      }
      return last;
    }

    // 여러 칸의 공백을 하나로 줄인다.
    const clean = (value) => value.replace(/\s+/g, ' ').trim();

    // 대사 칸 하나에서 실제로 한 말만 뽑는다.
    // 대사 칸 안에도 기울인 글자로 된 행동 묘사가 섞여 있다. 묘사는 빼고, 말이 없고 묘사뿐이면 묘사를 쓴다.
    function spokenText(chat) {
      // 묘사는 문단 안쪽의 기울임 표시에 들어 있어서, 글자 조각마다 자기를 감싼 요소가 기울임인지 본다.
      const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
      const parts = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent.trim() && getComputedStyle(node.parentElement).fontStyle !== 'italic') parts.push(node.textContent);
      }
      const spoken = parts.join(' ');
      return (clean(spoken) || clean(chat.textContent)).slice(0, REPLY_MAX);
    }

    // 대사 칸에서 위로 올라가며 처음 만나는 이름표가 말한 캐릭터다. 한 메시지 안에 여러 캐릭터의 말이 차례로 들어 있다.
    function speakerOf(chat, item) {
      for (let node = chat.parentElement; node && node !== item.parentElement; node = node.parentElement) {
        const label = node.querySelector('span[class*="caption1"]');
        if (label) {
          const name = label.textContent.trim();
          return name.length <= 20 ? name : '';
        }
      }
      return '';
    }

    // 한 메시지에 든 캐릭터들의 말을 나온 순서대로 돌려준다. 회색 글자인 해설은 뺀다.
    function speeches(item) {
      return [...item.querySelectorAll('.chat.text-white')]
        .map((chat) => ({ name: speakerOf(chat, item), text: spokenText(chat) }))
        .filter((speech) => speech.text);
    }

    // 답장에 글자가 들어왔는지 본다. 캐릭터의 말이 있거나, 말이 없으면 해설에 글자가 있으면 참이다.
    function hasText(item) {
      if (speeches(item).length) return true;
      const narration = item.querySelector('.chat');
      return Boolean(narration && clean(narration.textContent));
    }

    // 서비스 워커가 "이 대화에서 마지막으로 나온 말이 뭐냐"고 물으면 말한 캐릭터와 함께 돌려준다.
    // 등장인물이 여럿인 작품에서는 팝업의 얼굴을 마지막에 말한 캐릭터로 맞춘다. msg.name 을 주면 그 캐릭터의 말만 찾는다.
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type !== 'last-message') return false;
      const wanted = clean(String(msg.name ?? ''));
      const items = [...messageItems()]
        .filter((item) => !isMine(item))
        .sort((a, b) => Number(b.dataset.index) - Number(a.dataset.index));
      for (const item of items) {
        const found = speeches(item)
          .reverse()
          .find((speech) => !wanted || speech.name === wanted);
        if (found) {
          sendResponse(found);
          return false;
        }
      }
      sendResponse(null);
      return false;
    });

    function check() {
      const item = lastMessage();
      if (!item) return;
      const index = Number(item.dataset.index);
      // 대화방을 열 때 이미 있던 메시지는 새 답장이 아니다. 처음 본 위치를 기준으로 삼는다.
      if (!primed) {
        primed = true;
        seenIndex = index;
        return;
      }
      if (index <= seenIndex) return;
      // 내가 보낸 메시지는 넘어간다.
      if (isMine(item)) {
        seenIndex = index;
        return;
      }
      // 아직 글자가 없으면 쓰는 중이다. 다음 변화 때 다시 본다.
      if (!hasText(item)) return;
      seenIndex = index;
      // 서비스 워커는 답장이 왔다는 사실만 쓴다. 글자는 보내지 않는다.
      send({ type: 'reply' });
    }

    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(check, QUIET_MS);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    cleanups.push(() => observer.disconnect());
  }

  if (IN_FRAME) {
    every(() => {
      if (Date.now() - lastActivityAt < TICK_SECONDS * 1000) send({ type: 'frame-activity' });
    }, 10_000);
    watchReplies();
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
    // 다른 탭에 온 답장을 보러 갈 때는 그 대화방이 열려 있는 탭으로 옮겨 간다. 그 밖에는 이 탭에서 이동한다.
    go: (url, toReply) => {
      if (toReply) send({ type: 'open-zeta', url });
      else location.href = url;
    },
    anchor: 'right: max(12px, calc((100vw - 480px) / 2 + 12px)); bottom: 72px;',
    visible: tabVisible,
  });
  cleanups.push(() => dock.remove());

  const inRoom = () => ROOM_PATH.test(location.pathname);
  // 제타가 화면 아래에 띄우는 안내 창(로그아웃 첫 방문의 "동의하기" 등)이 떠 있으면 버튼이 그 창을 가린다.
  const sheetOpen = () => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '동의하기' && b.offsetParent !== null);

  const DOCK_POLL_MS = 5000;
  let dockPath = null;
  let dockAccount;
  // 요청마다 번호를 붙인다. 서비스 워커가 답하는 데 걸리는 시간이 들쭉날쭉해서 응답이 보낸 순서대로 오지 않는다.
  let dockRequestNo = 0;

  // 화면이 바뀔 때마다 누구 얼굴을 띄울지 서비스 워커에 묻는다. 방금 나온 대화방의 캐릭터로 바뀌어야 하기 때문이다.
  async function requestDock() {
    const myNo = ++dockRequestNo;
    const askedOn = location.pathname;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'dock-request', account: accountId() });
      // 그사이 새 요청을 보냈으면 이 응답은 옛것이다. 늦게 와서 새 화면을 덮지 않게 버린다.
      if (myNo !== dockRequestNo) return;
      if (!res?.ok || location.pathname !== askedOn || inRoom()) return;
      const found = res.result;
      if (!found) dock.remove();
      // 같은 캐릭터가 이미 떠 있으면 펼친 상태를 그대로 둔다.
      else if (!dock.isShowing(found)) dock.show(found);
    } catch {
      // 확장과 연결이 끊겼으면 버튼을 치우고 멈춘다.
      if (!chrome.runtime?.id) stop();
    }
  }
  // 사이드 패널에서 캐릭터 버튼을 끄거나 켜면 바로 반영한다.
  chrome.storage.onChanged.addListener((changes, area) => {
    // dockPing 은 답장이 도착했거나 읽혔을 때 서비스 워커가 바꾸는 값이다.
    if (area === 'local' && (changes.settings || changes.dockPing)) dockPath = null;
  });

  every(() => {
    // 확장을 새로 고치면 이 탭의 스크립트는 연결이 끊긴다. 누를 수 없는 버튼이 남지 않게 바로 치우고 멈춘다.
    // 서비스 워커는 제타 탭에 새 스크립트를 다시 싣지 않아서, 그대로 두면 페이지를 새로 고칠 때까지 남는다.
    if (!chrome.runtime?.id) {
      stop();
      return;
    }
    // 대화방에서는 대화를 방해하지 않게 지운다.
    if (inRoom() || sheetOpen()) {
      dock.remove();
      dockPath = null;
      return;
    }
    // 계정이 바뀌면 앞 계정의 캐릭터가 남아 보이지 않게 바로 다시 묻는다.
    // 가려진 탭에서는 묻지 않는다. 보기 전에 답장 말풍선이 떴다가 사라지지 않게 한다.
    if (document.visibilityState !== 'visible') return;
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

  // 대화방에 있다가 다른 탭으로 가거나 창을 가리면 알린다. 서비스 워커가 그때의 마지막 말을 "본 것"으로 적어 두고,
  // 그 뒤에 온 답장만 새 답장으로 친다.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && inRoom()) send({ type: 'room-left' });
  });

  // 다른 탭의 대화방에 답장이 왔는지는 물어봐야 안다. 보이는 탭에서만 몇 초마다 다시 묻는다.
  every(() => {
    if (!inRoom() && document.visibilityState === 'visible' && document.hasFocus()) dockPath = null;
  }, DOCK_POLL_MS);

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
