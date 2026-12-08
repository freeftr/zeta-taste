// 제타 화면 오른쪽 아래에 떠 있는 캐릭터 버튼을 그린다. 콘텐츠 스크립트는 모듈을 쓸 수 없어서
// 이 파일을 먼저 싣고, 뒤에 실리는 스크립트(content.js, dock-anywhere.js)가 createZetaDock 을 부른다.
//
// 가장 마지막에 대화한 캐릭터의 얼굴이 떠 있고, 누르면 펼쳐져 그 캐릭터가 말을 건다.
// 그 아래에 하던 대화방으로 가는 버튼과 추천 작품이 보인다. 페이지 스타일과 섞이지 않게 Shadow DOM 에 그린다.

/**
 * @param send    서비스 워커로 메시지를 보내는 함수
 * @param go      주소로 이동하는 함수. 제타 안에서는 같은 탭에서, 다른 사이트에서는 새 탭으로 연다.
 * @param anchor  화면 어디에 둘지 정하는 CSS (right, bottom)
 * @param visible 지금 탭이 보이는지
 * @param onClose 사용자가 펼친 화면을 접었을 때 부른다
 */
// eslint-disable-next-line no-unused-vars
function createZetaDock({ send, go, anchor, visible, onClose = () => {} }) {
  const DOCK_ID = 'zeta-mbti-card';
  const DOCK_STYLE = `
    :host { all: initial; }
      .wrap { position: fixed; ${anchor} z-index: 2147483647;
      font-family: 'Pretendard Variable', 'Pretendard', -apple-system, 'Apple SD Gothic Neo', sans-serif; color: #fff; }
    button { font: inherit; color: inherit; }
    .face { position: relative; display: block; width: 60px; height: 60px; margin-left: auto; padding: 0; border: 0;
      border-radius: 50%; background: transparent; cursor: pointer; }
    .face img, .face canvas { width: 100%; height: 100%; box-sizing: border-box; border-radius: 50%; object-fit: cover;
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
    .rec img, .rec canvas { flex: none; width: 40px; height: 40px; border-radius: 8px; object-fit: cover; background: #3e3e42; }
    .rec .text { min-width: 0; }
    .rec .title, .rec .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rec .title { font-size: 14px; font-weight: 500; }
    .rec .sub { color: rgba(255,255,255,.5); font-size: 12px; }
    :focus-visible { outline: 2px solid #8b5cff; outline-offset: 2px; }
  `;

  // 지금 떠 있는 버튼이 누구 것인지. 같은 캐릭터면 화면을 옮겨도 다시 그리지 않는다.
  let dockPlotId = null;
  let isOpen = () => false;
  const removeDock = () => {
    document.getElementById(DOCK_ID)?.remove();
    dockPlotId = null;
    isOpen = () => false;
  };

  // 보안 정책으로 바깥 그림을 막는 사이트가 있다(img-src). 그런 곳에서는 <img> 가 제타 사진을 못 불러온다.
  // 그때는 서비스 워커가 사진을 받아 작게 줄여 보내 주고, 여기서는 캔버스에 그린다. 캔버스는 그 정책에 걸리지 않는다.
  function setImage(img, url) {
    if (!url) return;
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
    setImage($('.face img'), dock.imageUrl);
    $('.face').setAttribute('aria-label', `${dock.name}의 메시지 열기`);
    $('.unread').hidden = !dock.unread;
    setImage($('.avatar'), dock.imageUrl);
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
      go(dock.url);
    });

    document.documentElement.append(host);
    dockPlotId = dock.plotId;
    if (dock.open && visible()) setOpen(true, { auto: true });
    isOpen = () => !$('.panel').hidden;
  }

  return {
    show: showDock,
    remove: removeDock,
    exists: () => Boolean(document.getElementById(DOCK_ID)),
    isOpen: () => isOpen(),
    plotId: () => dockPlotId,
  };
}
