// 서비스 워커의 진입점. 크롬 이벤트를 받아 역할별 모듈로 넘긴다.
//
//   tracking.js         제타 대화방을 보고 있는 시간 기록, 대화방과 작품 짝짓기
//   plots.js            작품 정보와 태그별 작품 수 캐시
//   voice-client.js     문구 서버에서 캐릭터 말투 문구 받기
//   recommendations.js  취향에 맞는 작품 추천
//   chat-watch.js       대화방의 마지막 말과 새 답장
//   dock.js             캐릭터 팝업에 띄울 것
//   nudges.js           미접속 알림
//   share.js            X 공유
//   stats-client.js     취향 통계(참여를 켠 사람만)
//
// 크롬은 서비스 워커가 깨어날 때 리스너가 바로 등록돼 있어야 이벤트를 넘겨준다. 그래서 리스너는 모두 여기서 맨 위에 건다.

import * as store from '../platform/store.js';
import { roomListUrl } from '../platform/zeta-api.js';
import { ENSURE_PLOTS_MAX } from '../core/protocol.js';
import { forgetSeenChats, markChatSeen, recordReply } from './chat-watch.js';
import { dockExtras, dockFor, dockImage, dockRecs, injectIntoOpenTabs, markDockRead, openPanel, openZeta, recordCardAction } from './dock.js';
import { checkNudge, onNudgeClicked } from './nudges.js';
import { ensurePlot, pruneCache } from './plots.js';
import { cancelRecommendations, getRecommendations, openPlay, openRecommendation } from './recommendations.js';
import { shareX } from './share.js';
import { syncStats } from './stats-client.js';
import { linkRooms, markFrameActivity, recordTick } from './tracking.js';
import { UUID, ZETA_PAGE } from './shared.js';

// 이미 설치된 브라우저에 이 이름으로 알람이 걸려 있다. 값을 바꾸면 옛 알람이 남아 한 시간마다 헛되이 깨어나니 그대로 둔다.
const HOURLY_ALARM = 'nudge-check';

// ── 설치와 시작 ──────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  setup();
  // 옛 버전은 다른 사이트용 스크립트를 따로 등록했다. 지금은 매니페스트로 실으니 지운다.
  await chrome.scripting.unregisterContentScripts({ ids: ['dock-anywhere'] }).catch(() => {});
  await injectIntoOpenTabs().catch(() => {});
});
chrome.runtime.onStartup.addListener(setup);

function setup() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

// 서비스 워커가 뜰 때마다 알람이 살아 있는지 확인한다. 확장을 새로 고치거나 알람이 지워진 경우에도 다시 건다.
chrome.alarms.get(HOURLY_ALARM, (alarm) => {
  if (!alarm) chrome.alarms.create(HOURLY_ALARM, { periodInMinutes: 60 });
});

// 한 시간마다 미접속 알림을 보낼 때인지 보고, 오래된 캐시를 치운다.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== HOURLY_ALARM) return;
  checkNudge().catch((error) => console.warn('말 걸기 확인 실패', error?.message ?? error));
  pruneCache().catch(() => {});
  syncStats().catch(() => {});
});

chrome.notifications.onClicked.addListener(onNudgeClicked);

// ── 메시지 ──────────────────────────────────────────

// 스위치 값만 받는다. 취향 통계 참여를 켜면 바로 올리고, 끄면 바로 서버의 프로필을 지운다.
async function setSettings(patch) {
  const next = {};
  if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch?.shareStats === 'boolean') next.shareStats = patch.shareStats;
  if (!Object.keys(next).length) return store.loadSettings();
  const saved = await store.saveSettings(next);
  if ('shareStats' in next) await syncStats().catch(() => {});
  return saved;
}

const handlers = {
  // 제타 화면(content/zeta-page.js, content/chat-frame.js)
  tick: (msg, sender) => recordTick(msg, sender),
  'frame-activity': (_msg, sender) => markFrameActivity(sender),
  'room-links': (msg) => linkRooms(msg.pairs, msg.source),
  'room-left': (_msg, sender) => markChatSeen(sender.tab),
  reply: (msg, sender) => recordReply(msg, sender),
  // 계정이 바뀌었다는 것만 알리는 메시지. 계정 처리는 아래에서 모든 메시지에 똑같이 한다.
  account: () => true,

  // 캐릭터 팝업(content/dock-ui.js). 제타와 다른 사이트 모두에서 온다.
  'dock-request': () => dockFor(),
  'dock-recs': () => dockRecs(),
  'dock-extras': (msg) => dockExtras(msg.plotId),
  'dock-read': (msg) => markDockRead(msg.plotId),
  'dock-image': (msg) => dockImage(msg.url),
  'dock-off': () => setSettings({ enabled: false }),
  'open-zeta': (msg) => openZeta(msg.url),
  'card-action': (msg) => recordCardAction(msg),
  // 확장 탭은 메시지를 받은 그 자리에서 이미 열었다(아래 리스너). 여기서는 답만 한다.
  'open-panel': () => true,

  // 사이드 패널
  'get-recommendations': (msg) => getRecommendations(msg.force),
  'open-recommendation': (msg) => openRecommendation(msg.plotId),
  // 사이드 패널의 순위와 기다리는 캐릭터 카드를 누르면 하던 대화방으로 돌아간다.
  'open-play': (msg) => openPlay(msg.plotId),
  'open-room-list': () => chrome.tabs.create({ url: roomListUrl }).then(() => true),
  'set-settings': (msg) => setSettings(msg.settings),
  'share-x': (msg) => shareX(msg),
  // 받아 둔 집계가 낡았을 때 사이드 패널이 부른다. 결과는 저장소에 적히고 패널은 그것을 읽는다.
  'sync-stats': () => syncStats().then(() => true),
  // 받지 못한 작품의 ID 를 돌려준다. 사이드 패널이 그 작품만 "불러오지 못했어요"로 보여 준다.
  'ensure-plots': async (msg) => {
    const ids = (msg.plotIds ?? []).slice(0, ENSURE_PLOTS_MAX);
    const plots = await Promise.all(ids.map((id) => ensurePlot(id)));
    return ids.filter((_, i) => !plots[i]);
  },
  reset: async () => {
    cancelRecommendations();
    await forgetSeenChats();
    await store.reset();
    // 기록이 없어졌으니 서버에 올려 둔 프로필도 지운다.
    await syncStats().catch(() => {});
  },
};

// 사이드 패널만 보낼 수 있는 메시지. 콘텐츠 스크립트는 어느 사이트에나 실리므로, 확장 자신의 페이지에서 온 것만 받는다.
// 탭 정보가 있는지로 가리지 않는다. 사이드 패널 페이지를 탭으로 열어도 확장 페이지이고, 콘텐츠 스크립트의 sender.url 은 그 웹 페이지 주소다.
const PANEL_ONLY = new Set(['reset', 'set-settings', 'get-recommendations', 'ensure-plots', 'open-recommendation', 'open-play', 'open-room-list', 'share-x', 'sync-stats']);
// 제타 화면에서만 보낼 수 있는 메시지. 다른 사이트에 실린 스크립트가 시간 기록이나 대화방 짝을 바꾸지 못하게 한다.
const ZETA_ONLY = new Set(['tick', 'frame-activity', 'room-links', 'room-left', 'reply', 'account']);
const fromZeta = (sender) => ZETA_PAGE.test(sender.url ?? sender.tab?.url ?? '');
const fromExtension = (sender) => sender.id === chrome.runtime.id && (sender.url ?? '').startsWith(chrome.runtime.getURL(''));

function allowed(type, sender) {
  if (PANEL_ONLY.has(type)) return fromExtension(sender);
  if (ZETA_ONLY.has(type)) return fromZeta(sender);
  return true;
}

// 제타 페이지가 보낸 메시지에는 지금 계정 ID 가 붙어 있다. 기록을 읽거나 쓰기 전에 그 계정으로 맞춘다.
async function useAccount(msg, sender) {
  if (!('account' in msg) || !sender.tab?.url?.startsWith('https://zeta-ai.io/')) return;
  const id = UUID.test(String(msg.account)) ? msg.account : null;
  // 계정이 바뀌면 앞 계정으로 하던 추천 계산을 이어 쓰지 않는다.
  if (await store.setAccount(id)) cancelRecommendations();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler || !allowed(msg.type, sender)) return false;
  // 확장 탭은 사용자가 누른 그 순간에만 열 수 있다. 저장소를 읽고 나면 늦으니 여기서 바로 연다.
  if (msg.type === 'open-panel' && sender.tab) openPanel(sender.tab, msg);
  useAccount(msg, sender)
    .then(() => handler(msg, sender))
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: String(error?.message ?? error) }));
  return true; // 비동기 응답
});
