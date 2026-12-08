// 제타가 아닌 사이트에서 캐릭터 버튼을 띄운다. 사용자가 사이드 패널의 설정에서 "다른 사이트에서도 보기"를 켜고
// 브라우저 권한을 허락했을 때만 실린다. 페이지 내용은 읽지 않고, 버튼 하나만 그린다.
//
// 제타 안에서는 얼굴이 항상 떠 있지만, 여기서는 아직 읽지 않은 말이 있을 때만 띄운다.
// 열어 보거나 닫으면 그날은 다른 사이트에서 사라진다.

(() => {
  // 광고 같은 안쪽 프레임에는 그리지 않는다.
  if (window.top !== window) return;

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
    go: (url) => {
      send({ type: 'open-zeta', url });
      dock.remove();
    },
    anchor: 'right: 20px; bottom: 20px;',
    visible: () => document.visibilityState === 'visible',
    onClose: () => dock.remove(),
  });

  async function check() {
    if (document.visibilityState !== 'visible') return;
    try {
      if (!chrome.runtime?.id) return;
      const res = await chrome.runtime.sendMessage({ type: 'dock-request', anywhere: true });
      if (!res?.ok) return;
      // 펼쳐서 읽는 중이면 그대로 둔다. 읽음 처리가 되면서 서비스 워커가 "띄울 것 없음"으로 답하기 때문이다.
      if (!res.result) {
        if (!dock.isOpen()) dock.remove();
      } else if (res.result.plotId !== dock.plotId() || !dock.exists()) {
        // 다른 사이트에서는 스스로 펼치지 않는다. 보던 화면을 가리지 않게 얼굴만 둔다.
        dock.show({ ...res.result, open: false });
      }
    } catch {
      // 확장과 연결이 끊긴 옛 스크립트는 조용히 넘어간다.
    }
  }

  check();
  // 다른 탭에서 이미 읽었거나 설정을 껐으면 이 탭으로 돌아왔을 때 지운다.
  document.addEventListener('visibilitychange', check);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.account)) check();
  });
})();
