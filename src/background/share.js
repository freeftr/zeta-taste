// X 공유. X 글쓰기 주소는 글자만 받는다. 그래서 글쓰기 창이 열리면 그 창의 파일 칸에 카드 그림을 넣어 둔다.
// 글을 올리는 것은 사용자가 직접 누른다. 그림을 못 넣으면 사용자가 복사해 둔 그림을 붙여 넣는다.

const X_TAB_TIMEOUT_MS = 15_000;
const X_TEXT_MAX = 200;

// 탭을 열고 다 열릴 때까지 기다린다. 너무 오래 걸리면 포기한다.
async function openTabAndWait(url) {
  const tab = await chrome.tabs.create({ url });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('페이지가 열리지 않았습니다.'));
    }, X_TAB_TIMEOUT_MS);
    const listener = (id, info) => {
      if (id !== tab.id || info.status !== 'complete') return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  return chrome.tabs.get(tab.id);
}

// X 탭 안에서 돈다. 글쓰기 창의 파일 칸에 그림을 넣는다. 다른 함수를 부를 수 없어 혼자 동작한다.
async function attachImageInPage(image) {
  // 글쓰기 창은 늦게 그려진다. 파일 칸이 나올 때까지 잠깐 기다린다.
  let input = null;
  for (let i = 0; i < 40 && !input; i++) {
    input = document.querySelector('input[data-testid="fileInput"]');
    if (!input) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!input) return false;
  const blob = await (await fetch(image)).blob();
  const files = new DataTransfer();
  files.items.add(new File([blob], 'zeta-mbti.png', { type: blob.type }));
  input.files = files.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

export async function shareX({ dataUrl, text }) {
  const tab = await openTabAndWait(`https://x.com/intent/post?text=${encodeURIComponent(String(text ?? '').slice(0, X_TEXT_MAX))}`);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return { attached: false };
  // 로그인 화면 같은 다른 주소로 옮겨 갔으면 넣지 않는다.
  if (!/^https:\/\/(x|twitter)\.com\//.test(tab.url ?? '')) return { attached: false };
  const [injected] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: attachImageInPage, args: [dataUrl] });
  return { attached: Boolean(injected?.result) };
}
