// 제타 화면 오른쪽 아래에 떠 있는 캐릭터 버튼을 그린다. 콘텐츠 스크립트는 모듈을 쓸 수 없어서
// 이 파일을 먼저 싣고, 뒤에 실리는 스크립트(content.js, dock-anywhere.js)가 createZetaDock 을 부른다.
//
// 가장 마지막에 대화한 캐릭터의 얼굴이 떠 있고, 누르면 펼쳐져 그 캐릭터가 말을 건다.
// 그 아래에 하던 대화방으로 가는 버튼, 자주 만난 캐릭터, 내 타입 요약, 추천 작품이 보인다. 자세한 기록은 확장 탭에 있다. 페이지 스타일과 섞이지 않게 Shadow DOM 에 그린다.

/**
 * @param send    서비스 워커로 메시지를 보내는 함수
 * @param go      주소로 이동하는 함수 (url, toReply). 제타 안에서는 같은 탭에서, 다른 사이트에서는 새 탭으로 연다.
 *                toReply 가 참이면 답장이 온 대화방으로 가는 것이라, 그 대화방이 열린 탭으로 옮겨 간다.
 * @param anchor  화면 어디에 둘지 정하는 CSS (right, bottom)
 * @param visible 지금 탭이 보이는지
 * @param onClose 사용자가 펼친 화면을 접었을 때 부른다
 * @param guest   제타가 아닌 사이트에 그릴 때 참. 그 사이트가 사용자의 제타 사용을 알아채지 못하게 조심한다.
 */
// eslint-disable-next-line no-unused-vars
function createZetaDock({ send, go, anchor, visible, onClose = () => {}, guest = false }) {
  // 제타 화면에서는 확장을 새로 고친 뒤 남은 옛 버튼을 찾아 지우려고 id 를 붙인다.
  // 다른 사이트에서는 id 를 붙이지 않는다. 그 사이트의 스크립트가 id 로 확장 사용자를 가려낼 수 있기 때문이다.
  const DOCK_ID = 'zeta-mbti-card';
  let host = null;
  const DOCK_STYLE = `
    :host { all: initial; }
      .wrap { position: fixed; ${anchor} z-index: 2147483647;
      font-family: 'Pretendard Variable', 'Pretendard', -apple-system, 'Apple SD Gothic Neo', sans-serif; color: #fff; }
    button { font: inherit; color: inherit; }
    .row { display: flex; justify-content: flex-end; align-items: flex-end; gap: 10px; }
    /* 다른 탭을 보는 사이 온 답장. 얼굴 왼쪽에 말풍선으로 뜬다. */
    .toast { max-width: min(280px, calc(100vw - 120px)); margin-bottom: 8px; padding: 10px 14px; border: 0;
      border-radius: 16px 16px 4px 16px; background: #212122; box-shadow: 0 8px 24px rgba(0,0,0,.45);
      text-align: left; cursor: pointer; animation: up .25s ease-out; }
    .toast .from { display: block; margin-bottom: 2px; color: rgba(255,255,255,.6); font-size: 12px; }
    .toast .said { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
      font-size: 15px; line-height: 1.45; word-break: break-word; }
    .face { position: relative; flex: none; display: block; width: 72px; height: 72px; padding: 0; border: 0;
      border-radius: 50%; background: transparent; cursor: pointer; }
    .face img, .face canvas { width: 100%; height: 100%; box-sizing: border-box; border-radius: 50%; object-fit: cover;
      background: #3e3e42; border: 2px solid #6728ff; box-shadow: 0 8px 20px rgba(0,0,0,.5); }
    /* 메신저의 안 읽은 메시지 표시처럼 얼굴 왼쪽 위에 붙인다 */
    .unread { position: absolute; top: -4px; left: -4px; min-width: 24px; height: 24px; box-sizing: border-box; padding: 0 7px;
      border-radius: 12px; background: #ff3b30; font-size: 14px; font-weight: 700; line-height: 24px; text-align: center; }
    .panel { width: min(400px, calc(100vw - 24px)); max-height: calc(100vh - 180px); margin-bottom: 12px; padding: 18px;
      box-sizing: border-box; overflow-y: auto; border-radius: 20px; background: #212122;
      box-shadow: 0 12px 32px rgba(0,0,0,.45); animation: up .25s ease-out; }
    @keyframes up { from { transform: translateY(16px); opacity: 0; } to { transform: none; opacity: 1; } }
    [hidden] { display: none !important; }
    .head { display: flex; align-items: center; gap: 12px; }
    .avatar { flex: none; width: 56px; height: 56px; border-radius: 50%; object-fit: cover; background: #3e3e42; }
    .who { flex: 1; min-width: 0; }
    .name { font-size: 18px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .badge { display: inline-block; margin-top: 2px; padding: 1px 6px; border-radius: 6px;
      background: rgba(62,62,66,.84); color: rgba(255,255,255,.7); font-size: 13px; font-weight: 500; }
    .close { border: 0; background: transparent; color: rgba(255,255,255,.5); font-size: 20px; cursor: pointer; padding: 6px; }
    .bubble { margin: 14px 0 8px; padding: 13px 15px; border-radius: 4px 14px 14px 14px;
      background: rgba(62,62,66,.84); font-size: 16px; line-height: 1.5; }
    .plot { color: rgba(255,255,255,.5); font-size: 13px; }
    .go { width: 100%; height: 50px; padding: 0 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 12px; border: 0; border-radius: 6px;
      background: #6728ff; font-size: 16px; font-weight: 600; cursor: pointer; }
    h2 { margin: 20px 0 8px; font-size: 14px; font-weight: 600; color: rgba(255,255,255,.7); }
    /* 자주 만난 캐릭터: 얼굴을 한 줄에 네 명까지 */
    .friends .faces { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    .friend { min-width: 0; padding: 6px 2px; border: 0; border-radius: 12px; background: transparent; cursor: pointer; }
    .friend:hover { background: rgba(62,62,66,.6); }
    .friend img, .friend canvas { display: block; width: 56px; height: 56px; margin: 0 auto 6px; border-radius: 50%;
      object-fit: cover; background: #3e3e42; }
    .friend span { display: block; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* 내 타입 요약. 누르면 확장 탭이 열린다. */
    .mine { display: flex; align-items: center; gap: 10px; width: 100%; padding: 14px 16px; border: 0; border-radius: 14px;
      background: linear-gradient(135deg, rgba(103,40,255,.45), rgba(103,40,255,.16)); text-align: left; cursor: pointer; }
    .mine:hover { background: linear-gradient(135deg, rgba(103,40,255,.6), rgba(103,40,255,.24)); }
    .mine .text { flex: 1; min-width: 0; }
    .mine .type { display: block; font-size: 18px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mine .tags { display: block; margin-top: 3px; color: rgba(255,255,255,.7); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mine .more { flex: none; color: rgba(255,255,255,.6); font-size: 20px; }
    .share { width: 100%; height: 42px; margin-top: 8px; border: 1px solid rgba(255,255,255,.18); border-radius: 6px;
      background: transparent; font-size: 14px; font-weight: 500; cursor: pointer; }
    .share:hover { background: rgba(62,62,66,.6); }
    .title-row { display: flex; justify-content: space-between; align-items: baseline; }
    .more-recs { padding: 4px; border: 0; background: transparent; color: rgba(255,255,255,.55); font-size: 13px; cursor: pointer; }
    .more-recs:hover { color: #fff; }
    /* 맨 아래: 끄기와 전체 보기 */
    .foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 16px; padding-top: 12px;
      border-top: 1px solid rgba(255,255,255,.08); color: rgba(255,255,255,.55); font-size: 13px; }
    .foot button { padding: 6px 4px; border: 0; background: transparent; color: inherit; font-size: 13px; cursor: pointer; }
    .foot button:hover { color: #fff; }
    .foot .danger { color: #ff6b61; }
    .foot .ask { flex: 1; }
    .rec { display: flex; align-items: center; gap: 12px; width: 100%; padding: 7px; border: 0; border-radius: 10px;
      background: transparent; text-align: left; cursor: pointer; }
    .rec:hover { background: rgba(62,62,66,.6); }
    .rec img, .rec canvas { flex: none; width: 52px; height: 52px; border-radius: 10px; object-fit: cover; background: #3e3e42; }
    .rec .text { min-width: 0; }
    .rec .title, .rec .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rec .title { font-size: 15px; font-weight: 500; }
    .rec .sub { color: rgba(255,255,255,.5); font-size: 13px; }
    :focus-visible { outline: 2px solid #8b5cff; outline-offset: 2px; }
  `;

  // 지금 떠 있는 버튼이 누구 것인지. 같은 캐릭터면 화면을 옮겨도 다시 그리지 않는다.
  let dockPlotId = null;
  let dockReplyAt = 0;
  let dockName = '';
  // 답장 말풍선을 보여 주는 시간
  const TOAST_MS = 12_000;
  let isOpen = () => false;
  const removeDock = () => {
    host?.remove();
    host = null;
    if (!guest) document.getElementById(DOCK_ID)?.remove();
    dockPlotId = null;
    dockReplyAt = 0;
    isOpen = () => false;
  };

  // 보안 정책으로 바깥 그림을 막는 사이트가 있다(img-src). 그런 곳에서는 <img> 가 제타 사진을 못 불러온다.
  // 그때는 서비스 워커가 사진을 받아 작게 줄여 보내 주고, 여기서는 캔버스에 그린다. 캔버스는 그 정책에 걸리지 않는다.
  //
  // 다른 사이트에서는 처음부터 이 길로만 그린다. <img> 로 부르면 요청이 그 사이트 문서의 이름으로 나가서,
  // 그 사이트의 스크립트가 불러온 자원 목록에서 제타 사진 주소(어떤 캐릭터와 대화하는지)를 볼 수 있다.
  function setImage(img, url) {
    if (!url) return;
    if (guest) {
      drawOnCanvas(img, url);
      return;
    }
    img.addEventListener('error', () => drawOnCanvas(img, url), { once: true });
    img.src = url;
  }

  async function drawOnCanvas(img, url) {
    try {
      if (!chrome.runtime?.id) return;
      const res = await chrome.runtime.sendMessage({ type: 'dock-image', url });
      if (!res?.ok || !res.result) return;
      const bytes = Uint8Array.from(atob(res.result), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.className = img.className;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      img.replaceWith(canvas);
    } catch {
      // 사진을 못 그리면 빈 동그라미로 둔다.
    }
  }

  function showDock(dock) {
    removeDock();
    host = document.createElement('div');
    if (!guest) host.id = DOCK_ID;
    const root = host.attachShadow({ mode: 'closed' });
    // 틀만 문자열로 만들고, 캐릭터 이름과 대사는 외부에서 온 글이라 textContent 로만 넣는다.
    root.innerHTML = `<style>${DOCK_STYLE}</style>
      <div class="wrap">
        <div class="panel" hidden>
          <div class="head"><img class="avatar" alt=""><div class="who"><div class="name"></div><span class="badge"></span></div>
            <button class="close" aria-label="접기">✕</button></div>
          <div class="bubble"></div><div class="plot"></div><button class="go"></button>
          <div class="friends" hidden><h2>자주 만난 캐릭터</h2><div class="faces"></div></div>
          <div class="taste" hidden><h2>내 Zeta MBTI</h2>
            <button class="mine"><span class="text"><span class="type"></span><span class="tags"></span></span><span class="more" aria-hidden="true">›</span></button>
            <button class="share">내 ZBTI 공유하기</button></div>
          <div class="recs" hidden><div class="title-row"><h2>이런 작품은 어때요?</h2><button class="more-recs">더 보기 ›</button></div><div class="list"></div></div>
          <div class="foot">
            <button class="off">팝업 끄기</button>
            <span class="ask" hidden>알림도 함께 꺼져요. 설정 탭에서 다시 켤 수 있어요.</span>
            <button class="off-yes danger" hidden>끄기</button>
            <button class="off-no" hidden>취소</button>
            <button class="all">전체 기록 보기 ›</button>
          </div>
        </div>
        <div class="row">
          <button class="toast" hidden aria-live="polite"><span class="from"></span><span class="said"></span></button>
          <button class="face" aria-expanded="false"><img alt=""><span class="unread" hidden aria-hidden="true">1</span></button>
        </div>
      </div>`;
    const $ = (sel) => root.querySelector(sel);
    setImage($('.face img'), dock.imageUrl);
    $('.face').setAttribute('aria-label', dock.unread ? `${dock.name}의 읽지 않은 메시지 열기` : `${dock.name}의 메시지 열기`);
    $('.unread').hidden = !dock.unread;
    // 다른 탭을 보는 사이 답장이 왔으면 얼굴 옆에 말풍선으로 띄운다. 조금 뒤 말풍선은 사라지고 1 은 남는다.
    if (dock.reply) {
      $('.toast .from').textContent = dock.reply.name || dock.name;
      $('.toast .said').textContent = dock.reply.text;
      $('.toast').hidden = false;
      $('.toast').addEventListener('click', () => {
        send({ type: 'dock-read', plotId: dock.plotId });
        go(dock.url, true);
      });
      setTimeout(() => ($('.toast').hidden = true), TOAST_MS);
    }
    setImage($('.avatar'), dock.imageUrl);
    $('.name').textContent = dock.name;
    $('.go').textContent = `${dock.name} 만나러 가기`;
    $('.badge').textContent = dock.badge;
    $('.bubble').textContent = dock.reply?.text ?? dock.line;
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
        setImage(img, rec.imageUrl);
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
          go(rec.url);
        });
        $('.list').append(row);
      }
      $('.recs').hidden = false;
    }

    // 내 타입 한 줄과 자주 만난 캐릭터. 처음 펼칠 때 한 번 받는다.
    let extrasLoaded = false;
    async function loadExtras() {
      if (extrasLoaded) return;
      extrasLoaded = true;
      let extras = null;
      try {
        extras = (await chrome.runtime.sendMessage({ type: 'dock-extras', plotId: dock.plotId }))?.result;
      } catch {
        // 확장과 연결이 끊겼으면 이 구역 없이 둔다.
      }
      if (extras?.friends?.length) {
        for (const friend of extras.friends) {
          const button = document.createElement('button');
          button.className = 'friend';
          button.setAttribute('aria-label', `${friend.name} 만나러 가기`);
          const img = document.createElement('img');
          img.alt = '';
          setImage(img, friend.imageUrl);
          const name = document.createElement('span');
          name.textContent = friend.name;
          button.append(img, name);
          button.addEventListener('click', () => {
            send({ type: 'card-action', kind: 'comeback', plotId: friend.id, action: 'open' });
            go(friend.url);
          });
          $('.faces').append(button);
        }
        $('.friends').hidden = false;
      }
      if (extras?.type) {
        $('.mine .type').textContent = extras.type.name;
        $('.mine .tags').textContent = extras.type.tags.join(' ');
        $('.mine').setAttribute('aria-label', `내 Zeta MBTI ${extras.type.name} 자세히 보기`);
        $('.taste').hidden = false;
      }
    }

    // 확장 탭은 누른 그 순간에만 열 수 있어서, 기다리지 않고 바로 메시지를 보낸다.
    const openPanel = (tab, share = false) => send({ type: 'open-panel', tab, share });
    $('.mine').addEventListener('click', () => openPanel('taste'));
    $('.share').addEventListener('click', () => openPanel('taste', true));
    $('.all').addEventListener('click', () => openPanel('ranking'));
    $('.more-recs').addEventListener('click', () => openPanel('recommend'));

    // 끄기는 한 번 더 묻는다. 팝업과 알림이 함께 꺼지고 설정 탭에서만 다시 켤 수 있기 때문이다.
    const askOff = (asking) => {
      $('.off').hidden = asking;
      $('.all').hidden = asking;
      $('.ask').hidden = !asking;
      $('.off-yes').hidden = !asking;
      $('.off-no').hidden = !asking;
    };
    $('.off').addEventListener('click', () => askOff(true));
    $('.off-no').addEventListener('click', () => askOff(false));
    $('.off-yes').addEventListener('click', () => {
      send({ type: 'dock-off' });
      removeDock();
      onClose();
    });

    // 펼칠 때마다 대사를 다시 받는다. 제타 대화방이 열려 있으면 그사이 온 마지막 말로 바뀐다.
    async function refreshLine() {
      if (dock.reply) return;
      try {
        if (!chrome.runtime?.id) return;
        const fresh = (await chrome.runtime.sendMessage({ type: 'dock-request' }))?.result;
        if (fresh?.plotId === dock.plotId && fresh.name === dock.name && fresh.line) $('.bubble').textContent = fresh.line;
      } catch {
        // 확장과 연결이 끊겼으면 처음 받은 대사를 그대로 둔다.
      }
    }

    function setOpen(open, { auto = false } = {}) {
      $('.panel').hidden = !open;
      $('.face').setAttribute('aria-expanded', String(open));
      if (!open) return;
      loadExtras();
      loadRecs();
      refreshLine();
      // 스스로 펼쳐진 것은 읽은 것으로 치지 않는다. 사용자가 직접 열었을 때만 1 을 지운다.
      if (auto) {
        send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'shown' });
        return;
      }
      $('.toast').hidden = true;
      // 답장이 와 있으면 대화방에 돌아가 읽을 때까지 1 을 남긴다.
      if (dock.reply) return;
      $('.unread').hidden = true;
      send({ type: 'dock-read', plotId: dock.plotId });
    }

    $('.face').addEventListener('click', () => {
      const open = $('.panel').hidden;
      setOpen(open);
      if (!open) onClose();
    });
    $('.close').addEventListener('click', () => {
      setOpen(false);
      send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'close' });
      onClose();
    });
    $('.go').addEventListener('click', () => {
      send({ type: 'card-action', kind: 'comeback', plotId: dock.plotId, action: 'open' });
      send({ type: 'dock-read', plotId: dock.plotId });
      go(dock.url, Boolean(dock.reply));
    });

    document.documentElement.append(host);
    dockPlotId = dock.plotId;
    dockReplyAt = dock.reply?.at ?? 0;
    dockName = dock.name;
    if (dock.open && visible()) setOpen(true, { auto: true });
    isOpen = () => !$('.panel').hidden;
  }

  return {
    show: showDock,
    remove: removeDock,
    exists: () => Boolean(host?.isConnected),
    isOpen: () => isOpen(),
    plotId: () => dockPlotId,
    replyAt: () => dockReplyAt,
    // 같은 작품이어도 마지막에 말한 캐릭터가 바뀌면 얼굴을 다시 그려야 한다.
    name: () => dockName,
  };
}
