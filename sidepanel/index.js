// 사이드 패널의 진입점. 탭을 고르고, 저장소가 바뀌면 지금 탭을 다시 그린다.
// 탭마다 tabs/ 의 모듈이 화면을 만든다. 모듈은 render(state, options, ctx) 를 내보내고, 기록 주인이 바뀔 때 버릴 것이 있으면 forget() 도 내보낸다.

import * as store from '../src/platform/store.js';
import { empty, retryButton } from './ui.js';
import { hasCard } from './share-section.js';
import * as ranking from './tabs/ranking.js';
import * as taste from './tabs/taste.js';
import * as recommend from './tabs/recommend.js';
import * as settings from './tabs/settings.js';

// 키는 PANEL_TABS(src/core/protocol.js)와 index.html 의 data-tab 과 같다.
const tabs = { taste, ranking, recommend, nudge: settings };
// 캐릭터 버튼에서 열어 달라는 요청은 이만큼 안에 온 것만 따른다.
const INTENT_FRESH_MS = 10_000;

const view = document.getElementById('view');
let currentTab = 'taste';
// 요청마다 번호를 매겨, 늦게 끝난 옛 요청이 화면을 덮지 않게 한다.
let renderSeq = 0;

// 기록 주인이 바뀌면 이전 기록에서 나온 것을 모두 버린다.
const forgetAll = () => Object.values(tabs).forEach((tab) => tab.forget?.());

// 탭 모듈에 넘기는 도구
const ctx = {
  view,
  rerender: (options) => render(options),
  isCurrent: (name) => currentTab === name,
  forgetAll,
};

async function render(options) {
  const seq = ++renderSeq;
  const tab = currentTab;
  let content;
  try {
    content = await tabs[tab].render(await store.load(), options, ctx);
  } catch (error) {
    content = [empty(`화면을 그리지 못했어요. ${error?.message ?? ''}`), retryButton(() => render())];
  }
  if (seq !== renderSeq || tab !== currentTab) return;
  view.classList.remove('busy');
  view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  if (options?.force) window.scrollTo(0, 0);
}

function selectTab(button) {
  currentTab = button.dataset.tab;
  window.scrollTo(0, 0);
  for (const b of document.querySelectorAll('[role="tab"]')) {
    b.setAttribute('aria-selected', String(b === button));
    b.tabIndex = b === button ? 0 : -1;
  }
  view.setAttribute('aria-labelledby', button.id);
  return render();
}

for (const button of document.querySelectorAll('[role="tab"]')) {
  button.addEventListener('click', () => selectTab(button));
}

// 탭 목록에서는 좌우 화살표로 옮겨 다닌다.
document.querySelector('[role="tablist"]').addEventListener('keydown', (event) => {
  const buttons = [...document.querySelectorAll('[role="tab"]')];
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length];
  next.focus();
  next.click();
});

// 캐릭터 버튼에서 "자세히 보기"나 "공유하기"를 눌러 열렸으면 그 탭을 보여 주고, 공유면 카드를 바로 만든다.
async function applyIntent() {
  const { panelIntent } = await chrome.storage.session.get('panelIntent').catch(() => ({}));
  if (!panelIntent) return false;
  await chrome.storage.session.remove('panelIntent').catch(() => {});
  if (Date.now() - panelIntent.at > INTENT_FRESH_MS) return false;
  const button = document.querySelector(`[role="tab"][data-tab="${panelIntent.tab}"]`);
  if (!button) return false;
  await selectTab(button);
  if (panelIntent.share && !hasCard()) view.querySelector('.share-make')?.click();
  return true;
}

// 패널이 열려 있는 동안 캐릭터 버튼을 다시 누르면 그 요청을 바로 따른다.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.panelIntent?.newValue) applyIntent();
});

// 알림을 껐다 켜면 설정 탭을 다시 그린다.
chrome.notifications.onPermissionLevelChanged.addListener(() => {
  if (currentTab === 'nudge') render();
});

// 대화 중에 시간이 쌓이면 화면도 따라 바뀐다. 추천 탭은 검색을 다시 하지 않도록 직접 누를 때만 바꾼다.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.keys(changes).some(store.isStateKey)) return;
  // 제타 계정이 바뀌면 다른 사람의 기록이 남아 보이지 않게 어느 탭이든 바로 다시 그린다.
  if (changes.account) {
    forgetAll();
    render();
    return;
  }
  if (currentTab !== 'recommend') render();
});

applyIntent().then((applied) => applied || render());
