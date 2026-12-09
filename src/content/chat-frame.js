// 제타 대화 iframe(frame.pingpong.ai)에 들어가는 스크립트. 제타 대화 화면은 이 iframe 안에 그려진다.
// - 키 입력, 스크롤, 마우스 움직임이 있었다는 사실을 알린다. 바깥 문서와 합쳐 자리를 비웠는지 서비스 워커가 판단한다.
// - 메시지를 보내고 다른 탭으로 가 있는 사이 캐릭터의 답장이 오면 왔다는 사실만 알린다. 글자는 보내지 않는다.
// - 서비스 워커가 물으면 캐릭터가 마지막으로 한 말의 앞부분(120자까지)을 돌려준다. 사용자가 쓴 글은 읽지 않는다.
//
// iframe 은 제타와 저장소가 달라 계정을 모른다. 그래서 계정 ID 를 붙이지 않는다.

(() => {
  const TICK_MS = 15_000;
  const FRAME_ACTIVITY_MS = 10_000;
  const REPLY_MAX = 120;
  const SPEAKER_NAME_MAX = 20;
  // 답장은 한 글자씩 써진다. 화면이 이만큼 조용해지면 다 쓴 것으로 본다.
  const QUIET_MS = 2500;

  const link = connectExtension();
  const lastActivityAt = trackActivity();

  // 제타 대화 화면(실제 Chrome 에서 확인한 구조):
  // - 메시지 목록은 [role="log"] 안에 있고, 메시지마다 data-index 가 차례로 붙는다.
  // - 글자는 .chat 칸에 들어 있다. 내가 보낸 메시지는 오른쪽 정렬(.ml-auto) 안에 .chat 이 있다.
  // - 캐릭터의 대사는 흰 글자(.text-white), 해설은 회색 글자다.
  const messageItems = () => document.querySelectorAll('[role="log"] [data-index]');
  const isMine = (item) => Boolean(item.querySelector('.ml-auto .chat'));
  // 여러 칸의 공백을 하나로 줄인다.
  const clean = (value) => value.replace(/\s+/g, ' ').trim();

  function lastMessage() {
    let last = null;
    for (const item of messageItems()) {
      if (!last || Number(item.dataset.index) > Number(last.dataset.index)) last = item;
    }
    return last;
  }

  // 대사 칸 하나에서 실제로 한 말만 뽑는다.
  // 대사 칸 안에도 기울인 글자로 된 행동 묘사가 섞여 있다. 묘사는 빼고, 말이 없고 묘사뿐이면 묘사를 쓴다.
  function spokenText(chat) {
    // 묘사는 문단 안쪽의 기울임 표시에 들어 있어서, 글자 조각마다 자기를 감싼 요소가 기울임인지 본다.
    const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent.trim() && getComputedStyle(node.parentElement).fontStyle !== 'italic') parts.push(node.textContent);
    }
    return (clean(parts.join(' ')) || clean(chat.textContent)).slice(0, REPLY_MAX);
  }

  // 대사 칸에서 위로 올라가며 처음 만나는 이름표가 말한 캐릭터다. 한 메시지 안에 여러 캐릭터의 말이 차례로 들어 있다.
  function speakerOf(chat, item) {
    for (let node = chat.parentElement; node && node !== item.parentElement; node = node.parentElement) {
      const label = node.querySelector('span[class*="caption1"]');
      if (label) {
        const name = label.textContent.trim();
        return name.length <= SPEAKER_NAME_MAX ? name : '';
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
    const items = [...messageItems()].filter((item) => !isMine(item)).sort((a, b) => Number(b.dataset.index) - Number(a.dataset.index));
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

  // 답장 감지. 그 탭을 보고 있었는지는 서비스 워커가 판단한다. 보고 있었으면 아무 일도 하지 않는다.
  let seenIndex = -1;
  let primed = false;
  function checkReply() {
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
    link.send({ type: 'reply' });
  }

  let quiet;
  const observer = new MutationObserver(() => {
    clearTimeout(quiet);
    quiet = setTimeout(checkReply, QUIET_MS);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  // 스크립트가 실릴 때 이미 그려진 메시지가 있으면 그 위치를 기준으로 삼는다. 화면이 조용하면 첫 변화가 새 답장일 수 있다.
  checkReply();
  link.onStop(() => observer.disconnect());

  link.every(() => {
    if (Date.now() - lastActivityAt() < TICK_MS) link.send({ type: 'frame-activity' });
  }, FRAME_ACTIVITY_MS);
})();
