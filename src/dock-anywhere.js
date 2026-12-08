// 제타가 아닌 사이트에서 캐릭터 버튼을 띄운다. 페이지 내용은 읽지 않고, 버튼 하나만 그린다.
// 제타 안에서와 같이 얼굴이 항상 떠 있다. 다만 스스로 펼쳐지지는 않는다.
// 설정 탭에서 캐릭터 팝업과 알림을 끄면 서비스 워커가 띄울 것이 없다고 답해 사라진다.

(() => {
  // 광고 같은 안쪽 프레임에는 그리지 않는다.
  if (window.top !== window) return;
  // 확장을 설치하거나 새로 고칠 때 열려 있던 탭에는 직접 싣는다. 같은 페이지에 두 번 실리지 않게 한다.
  if (window.__zetaMbtiDock) return;
  window.__zetaMbtiDock = true;

  function send(message) {
    try {
      if (chrome.runtime?.id) chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }

  const dock = createZetaDock({
    send,
    // 보던 사이트를 떠나지 않게 제타는 새 탭으로 연다.
    go: (url) => send({ type: 'open-zeta', url }),
    anchor: 'right: 20px; bottom: 20px;',
    visible: () => document.visibilityState === 'visible',
    guest: true,
  });

  let timer = 0;
  async function check() {
    // 확장을 새로 고치거나 지우면 이 스크립트는 확장과 연결이 끊긴다. 죽은 버튼을 남기지 않고 스스로 멈춘다.
    if (!chrome.runtime?.id) {
      dock.remove();
      clearInterval(timer);
      return;
    }
    if (document.visibilityState !== 'visible') return;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'dock-request' });
      if (!res?.ok) return;
      if (!res.result) dock.remove();
      else if (res.result.plotId !== dock.plotId() || res.result.name !== dock.name() || (res.result.reply?.at ?? 0) !== dock.replyAt() || !dock.exists()) {
        // 다른 사이트에서는 스스로 펼치지 않는다. 보던 화면을 가리지 않게 얼굴만 둔다.
        dock.show({ ...res.result, open: false });
      }
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }

  check();
  // 제타 대화방에 답장이 왔는지는 물어봐야 안다. 보이는 탭에서만 몇 초마다 다시 묻는다.
  // 창에 초점이 없을 때는 묻지 않는다. 열어 둔 창마다 서비스 워커를 깨우지 않게 한다.
  timer = setInterval(() => {
    if (!chrome.runtime?.id || document.hasFocus()) check();
  }, 5000);
  // 그사이 다른 캐릭터와 대화했거나 설정을 껐으면 이 탭으로 돌아왔을 때 맞춘다.
  document.addEventListener('visibilitychange', check);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.account || changes.dockPing)) check();
  });
})();
