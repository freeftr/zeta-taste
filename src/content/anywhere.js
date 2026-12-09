// 제타가 아닌 사이트에서 캐릭터 버튼을 띄운다. 페이지 내용은 읽지 않고, 버튼 하나만 그린다.
// 제타 안에서와 같이 얼굴이 항상 떠 있다. 다만 스스로 펼쳐지지는 않는다.
// 설정 탭에서 캐릭터 팝업과 알림을 끄면 서비스 워커가 띄울 것이 없다고 답해 사라진다.

(() => {
  const DOCK_POLL_MS = 5000;

  // 광고 같은 안쪽 프레임에는 그리지 않는다. 매니페스트와 executeScript 모두 맨 위 문서에만 싣지만,
  // 설정이 바뀔 때를 대비해 한 번 더 막는다.
  if (window.top !== window) return;
  // 확장을 설치하거나 새로 고칠 때 열려 있던 탭에는 직접 싣는다. 같은 페이지에 두 번 실리지 않게 한다.
  if (window.__zetaMbtiDock) return;
  window.__zetaMbtiDock = true;

  const link = connectExtension();
  const dock = createZetaDock({
    send: link.send,
    request: link.request,
    // 보던 사이트를 떠나지 않게 제타는 새 탭으로 연다.
    go: (url) => link.send({ type: 'open-zeta', url }),
    anchor: 'right: 20px; bottom: 20px;',
    visible: () => document.visibilityState === 'visible',
    guest: true,
  });
  // 확장을 새로 고치거나 지우면 죽은 버튼을 남기지 않고 스스로 멈춘다.
  link.onStop(() => dock.remove());

  // 요청마다 번호를 붙인다. 서비스 워커가 답하는 데 걸리는 시간이 들쭉날쭉해서 응답이 보낸 순서대로 오지 않는다.
  let requestNo = 0;

  async function check() {
    if (!link.alive()) {
      link.stop();
      return;
    }
    if (document.visibilityState !== 'visible') return;
    const myNo = ++requestNo;
    const res = await link.request({ type: 'dock-request' });
    // 그사이 새 요청을 보냈으면 이 응답은 옛것이다. 늦게 와서 "팝업 끄기" 같은 새 결과를 덮지 않게 버린다.
    if (myNo !== requestNo) return;
    if (!res?.ok) return;
    if (!res.result) dock.remove();
    // 다른 사이트에서는 스스로 펼치지 않는다. 보던 화면을 가리지 않게 얼굴만 둔다.
    else if (!dock.isShowing(res.result)) dock.show({ ...res.result, open: false });
    // 같은 얼굴이 이미 떠 있으면 다시 그리지 않는다. 다른 탭에서 읽었으면 1 만 지운다.
    else if (!res.result.unread) dock.clearUnread();
  }

  check();
  // 제타 대화방에 답장이 왔는지는 물어봐야 안다. 보이는 탭에서만 몇 초마다 다시 묻는다.
  // 창에 초점이 없을 때는 묻지 않는다. 열어 둔 창마다 서비스 워커를 깨우지 않게 한다.
  link.every(() => {
    if (!link.alive() || document.hasFocus()) check();
  }, DOCK_POLL_MS);
  // 그사이 다른 캐릭터와 대화했거나 설정을 껐으면 이 탭으로 돌아왔을 때 맞춘다.
  document.addEventListener('visibilitychange', check);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.account || changes.dockPing)) check();
  });
})();
