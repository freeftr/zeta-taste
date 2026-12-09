// 캐릭터 팝업에 보여 줄 것을 만든다. 그리기는 콘텐츠 스크립트(content/dock-ui.js)가 한다.
//
// 제타에 들어와 있으면 오른쪽 아래에 가장 마지막에 대화한 캐릭터의 얼굴이 항상 떠 있다.
// 얼굴을 누르면 그 캐릭터가 말을 걸고, 하던 대화방으로 가는 버튼과 추천 작품이 보인다.
// 제타 홈에는 하던 대화로 바로 가는 길이 없어서(대화 메뉴를 거쳐 두 번 눌러야 한다) 그 자리를 채운다.
//
// 캐릭터 버튼은 크롬이 확장을 들여보내는 모든 화면에 뜬다(매니페스트의 content_scripts).
// 새 탭, chrome:// 화면, 크롬 웹 스토어에는 크롬이 어떤 확장도 들여보내지 않는다.
// 내 컴퓨터의 파일(file://)은 사용자가 확장 세부정보에서 "파일 URL에 대한 액세스 허용"을 켜야 한다.

import * as store from '../platform/store.js';
import { plotUrl } from '../platform/zeta-api.js';
import { describeType, computeTaste, tagLabel } from '../core/taste.js';
import { calendarDaysSince, daysSince, IDLE_DAYS, nudgeMessage } from '../core/nudge.js';
import { cardSlots, emptyCards } from '../core/card.js';
import { PANEL_TABS } from '../core/protocol.js';
import { lastChatInRoom, pingDocks, seenChat, textId } from './chat-watch.js';
import { ensurePlot } from './plots.js';
import { getRecommendations, pushRecClick } from './recommendations.js';
import { ensureVoice, usableVoice } from './voice-client.js';
import { DAY, MAX_PICK_TRIES, playUrl, roomIdOf, roomIdOfUrl, toBase64, UUID, withTimeout, ZETA_PAGE } from './shared.js';

const DOCK_RECS = 3;
const DOCK_FRIENDS = 4;
const DOCK_VOICE_WAIT_MS = 2500;
// 바깥 그림을 막는 사이트에 보낼 얼굴 사진의 크기(정사각형 한 변)
const DOCK_IMAGE_SIZE = 160;
const CARD_EVENTS_MAX = 200;
// 다른 사이트에 싣는 스크립트. 매니페스트의 세 번째 content_scripts 와 같은 순서다.
const ANYWHERE_SCRIPTS = ['src/content/common.js', 'src/content/dock-ui.js', 'src/content/anywhere.js'];
const OTHER_SITES = ['http://*/*', 'https://*/*', 'file:///*'];

const markRead = (s, plotId) => {
  s.cards = { ...emptyCards(), ...s.cards, dockRead: { plotId, at: Date.now() } };
};

// 지금 띄울 캐릭터. 가장 최근에 대화한 작품부터 보며, 지워졌거나 정보를 못 받은 작품은 건너뛴다.
export async function dockFor() {
  const settings = await store.loadSettings();
  if (!settings.enabled) return null;
  const state = await store.load();
  const now = Date.now();
  const recent = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.lastAt - a.lastAt);

  for (const [plotId, play] of recent.slice(0, MAX_PICK_TRIES)) {
    const plot = await ensurePlot(plotId);
    if (!plot?.characterName || plot.gone) continue;
    return describeDock(state, plotId, play, plot, now);
  }
  return null;
}

async function describeDock(state, plotId, play, plot, now) {
  const cards = { ...emptyCards(), ...state.cards };
  // 캐릭터 말투 문구는 잠깐만 기다린다. 얼굴이 늦게 뜨면 안 되니, 그 안에 못 받으면 기본 문구로 띄우고
  // 받아 둔 문구는 다음에 열 때 쓴다. 옛 방식으로 만든 문구는 쓰지 않는다.
  const voiced = usableVoice(await withTimeout(ensureVoice(plot).catch(() => plot), DOCK_VOICE_WAIT_MS, plot));

  const days = daysSince(play.lastAt, now);
  // 같은 날에는 열 때마다 같은 말을 하게 날짜로 문구를 고른다.
  const text = nudgeMessage(voiced, days, Math.floor(now / DAY));
  const slots = cardSlots(cards, now);
  // 이 작품의 대화방이 탭으로 열려 있으면 실제로 마지막에 나온 말을 보여 준다.
  const lastChat = play.roomId ? await lastChatInRoom(play.roomId).catch(() => null) : null;
  // 등장인물이 여럿인 작품에서는 마지막에 말한 캐릭터의 얼굴로 바꾼다. 얼굴과 말이 어긋나지 않게 한다.
  const speakerFace = lastChat?.name ? plot.characters?.find((c) => c.name === lastChat.name) : null;
  const speakerName = lastChat?.name || text.title;
  // 대화방을 떠난 뒤에 온 말이면 새 답장이다. at 은 시각이 아니라 같은 말인지 가리는 번호다(textId).
  const seen = lastChat ? await seenChat(play.roomId) : undefined;
  const reply = lastChat && seen !== undefined && seen !== lastChat.text ? { name: speakerName, text: lastChat.text, at: textId(lastChat.text) } : null;
  const unread = !(cards.dockRead?.plotId === plotId && calendarDaysSince(cards.dockRead.at, now) === 0);
  return {
    plotId,
    name: speakerName,
    line: lastChat ? lastChat.text : text.message,
    plotName: text.context,
    badge: days ? `${days}일째` : '오늘',
    imageUrl: speakerFace?.imageUrl || plot.characterImageUrl || plot.imageUrl,
    url: playUrl(plotId, play),
    // 아직 열어 보지 않은 말이 있으면 메신저처럼 얼굴에 1 을 붙인다. 열어 보면 그날은 사라진다.
    // 다른 탭을 보는 사이 이 캐릭터의 대화방에 답장이 와 있으면 말풍선으로 띄운다.
    ...(reply ? { reply, unread: true } : { unread }),
    // 며칠 쉰 캐릭터는 스스로 펼쳐져 말을 건다. 같은 캐릭터는 하루 한 번, 30분 간격을 지킨다.
    open: days >= IDLE_DAYS && slots.comeback && !slots.resting.has(plotId),
  };
}

// 펼쳤을 때 아래에 보여 줄 추천 작품. 이미 대화한 작품과 지워진 작품은 뺀다.
export async function dockRecs() {
  const recs = await getRecommendations(false).catch(() => null);
  const state = await store.load();
  return (recs?.items ?? [])
    .filter((p) => !state.plays[p.id] && !state.plots[p.id]?.gone)
    .slice(0, DOCK_RECS)
    .map((p) => ({ id: p.id, name: p.name, characterName: p.characterName, imageUrl: p.imageUrl, url: plotUrl(p.id) }));
}

// 펼친 화면에 함께 보여 줄 것: 내 타입 한 줄과 자주 만난 캐릭터. 자세한 내용은 확장 탭에 있다.
export async function dockExtras(currentPlotId) {
  const state = await store.load();
  const plays = store.resolvedPlays(state);
  const type = describeType(computeTaste(plays, state.plots, store.tagCountMap(state)));
  const friends = Object.entries(plays)
    .sort(([, a], [, b]) => b.seconds - a.seconds)
    // 지금 얼굴로 떠 있는 캐릭터는 위에 이미 있으니 뺀다.
    .filter(([id]) => id !== currentPlotId && state.plots[id]?.characterName && !state.plots[id].gone)
    .slice(0, DOCK_FRIENDS)
    .map(([id, play]) => ({
      id,
      name: state.plots[id].characterName,
      imageUrl: state.plots[id].characterImageUrl || state.plots[id].imageUrl,
      url: playUrl(id, play),
    }));
  return {
    type: type && { name: type.name, focus: type.focus, tags: type.top.slice(0, 3).map((t) => `#${tagLabel(t.tag)}`) },
    friends,
  };
}

// 바깥 그림을 막는 사이트에서는 캐릭터 버튼이 제타 사진을 직접 못 불러온다.
// 여기서 대신 받아 작은 정사각형으로 줄여 base64 로 돌려준다. 제타 이미지 주소만 받는다.
export async function dockImage(url) {
  if (typeof url !== 'string' || !url.startsWith('https://image.zeta-ai.io/')) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const bitmap = await createImageBitmap(await res.blob());
  // 가운데를 기준으로 정사각형에 꽉 채운다(object-fit: cover 와 같다).
  const scale = Math.max(DOCK_IMAGE_SIZE / bitmap.width, DOCK_IMAGE_SIZE / bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  const canvas = new OffscreenCanvas(DOCK_IMAGE_SIZE, DOCK_IMAGE_SIZE);
  canvas.getContext('2d').drawImage(bitmap, (DOCK_IMAGE_SIZE - width) / 2, (DOCK_IMAGE_SIZE - height) / 2, width, height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  return toBase64(await blob.arrayBuffer());
}

// 다른 사이트에 떠 있는 버튼에서 제타를 새 탭으로 연다. 제타 주소만 연다.
export async function openZeta(url) {
  if (typeof url !== 'string' || !url.startsWith('https://zeta-ai.io/')) return false;
  // 그 주소가 이미 열려 있으면 새로 열지 않고 그 탭으로 옮겨 간다. 답장이 온 대화방으로 돌아갈 때 그렇다.
  // 대화방은 주소의 언어 경로(/ko, /en)가 달라도 같은 방이라 대화방 번호로 찾는다.
  const roomId = roomIdOfUrl(url);
  const open = (await chrome.tabs.query({ url: 'https://zeta-ai.io/*' })).find((tab) =>
    roomId ? roomIdOf(tab) === roomId : tab.url?.split(/[?#]/)[0] === url,
  );
  if (open) {
    await chrome.tabs.update(open.id, { active: true });
    await chrome.windows.update(open.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
  return true;
}

// 캐릭터 버튼에서 확장 탭을 연다. 어느 탭을 보여 줄지, 공유 카드를 바로 만들지는 잠깐 적어 두고 확장 탭이 읽는다.
// 확장 탭은 사용자가 누른 그 순간에만 열 수 있어서, 메시지를 받은 자리에서 바로 부른다.
export function openPanel(tab, { tab: name, share }) {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const intent = { tab: PANEL_TABS.includes(name) ? name : 'taste', share: Boolean(share), at: Date.now() };
  chrome.storage.session.set({ panelIntent: intent }).catch(() => {});
}

// 펼쳐서 말을 읽었다고 적는다. 그날은 얼굴의 1 이 사라진다.
export async function markDockRead(plotId) {
  if (!UUID.test(plotId ?? '')) return;
  const changed = await store.update((s) => {
    const read = s.cards?.dockRead;
    if (read?.plotId === plotId && calendarDaysSince(read.at, Date.now()) === 0) return false;
    markRead(s, plotId);
    return true;
  });
  // 다른 탭에 떠 있는 같은 얼굴의 1 도 지워지게 알린다. 이미 읽은 것을 또 읽을 때는 알리지 않는다.
  if (changed) await pingDocks();
}

// 카드를 그렸는지, 눌렀는지, 닫았는지 기록한다. 추천 카드를 누르면 추천 전환율에도 넣는다.
export async function recordCardAction({ kind, plotId, action }) {
  if (!['shown', 'open', 'close'].includes(action) || !['comeback', 'recommend'].includes(kind) || !UUID.test(plotId ?? '')) return;
  const now = Date.now();
  await store.update((s) => {
    const c = { ...emptyCards(), ...s.cards };
    // 'shown' 은 다시 온 캐릭터 카드만 보낸다. 추천 카드는 누를 때('open')만 온다.
    if (action === 'shown' && kind === 'comeback') {
      c.lastAt = now;
      c.comebackAt[plotId] = now;
    }
    c.events = [...c.events, { kind, plotId, action, at: now }].slice(-CARD_EVENTS_MAX);
    s.cards = c;
    if (action === 'open' && kind === 'recommend') pushRecClick(s, plotId, now);
  });
}

// 콘텐츠 스크립트는 새로 여는 페이지부터 실린다. 확장을 설치하거나 새로 고친 순간 이미 열려 있던 탭에도
// 바로 보이게 직접 싣는다. 제타 탭은 시간 기록 스크립트까지 다시 붙어야 해서 새로 고침에 맡긴다.
export async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: OTHER_SITES });
  await Promise.all(
    tabs
      .filter((tab) => tab.id != null && !ZETA_PAGE.test(tab.url ?? ''))
      // 확장이 들어갈 수 없는 페이지는 실패한다. 그 탭만 건너뛴다.
      .map((tab) => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ANYWHERE_SCRIPTS }).catch(() => {})),
  );
}
