// 콘텐츠 스크립트들이 함께 쓰는 도우미. 콘텐츠 스크립트는 모듈을 쓸 수 없어서 매니페스트에서 이 파일을 먼저 싣고,
// 뒤에 실리는 스크립트(zeta-page.js, chat-frame.js, anywhere.js)가 여기 함수를 부른다.
// 확장을 새로 고칠 때 이미 열린 탭에 같은 파일이 다시 실릴 수 있다. 맨 위에 const 를 두면 두 번째에 오류가 나서 function 선언만 둔다.

/**
 * 확장과의 연결. 확장을 새로 고치거나 지우면 이미 열려 있던 탭의 옛 스크립트는 확장과 연결이 끊긴다.
 * 이때 sendMessage 는 비동기 오류가 아니라 즉시 예외를 던진다. 그러면 반복 작업을 멈추고 화면에 남긴 것도 거둔다.
 * 페이지를 새로 고치면 새 스크립트가 다시 붙는다.
 *
 * @param decorate 보내기 전에 메시지에 덧붙일 것(제타 바깥 문서는 계정 ID 를 붙인다)
 */
// eslint-disable-next-line no-unused-vars
function connectExtension({ decorate = (message) => message } = {}) {
  const timers = [];
  const cleanups = [];
  const alive = () => Boolean(chrome.runtime?.id);

  function stop() {
    timers.splice(0).forEach(clearInterval);
    cleanups.splice(0).forEach((fn) => fn());
  }

  // 답을 기다리지 않는 알림
  function send(message) {
    try {
      if (!alive()) throw new Error('extension context invalidated');
      chrome.runtime.sendMessage(decorate(message)).catch(() => {});
    } catch {
      stop();
    }
  }

  // 답이 필요한 요청. 실패하면 null 이고, 연결이 끊긴 것이면 멈춘다.
  async function request(message) {
    try {
      return await chrome.runtime.sendMessage(decorate(message));
    } catch {
      if (!alive()) stop();
      return null;
    }
  }

  return {
    alive,
    send,
    request,
    stop,
    every: (fn, ms) => timers.push(setInterval(fn, ms)),
    // 연결이 끊겼을 때 치울 것
    onStop: (fn) => cleanups.push(fn),
  };
}

// 키 입력, 스크롤, 마우스 움직임이 마지막으로 있었던 시각을 돌려주는 함수를 만든다.
// eslint-disable-next-line no-unused-vars
function trackActivity() {
  let lastActivityAt = Date.now();
  const markActive = () => {
    lastActivityAt = Date.now();
  };
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'scroll', 'touchstart']) {
    addEventListener(type, markActive, { passive: true, capture: true });
  }
  return () => lastActivityAt;
}
