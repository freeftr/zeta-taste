// 서비스 워커. 시간 기록, 작품 정보 캐시, 추천 계산, 말 걸기 알림을 맡는다.

import * as store from './store.js';
import { isWatching } from './activity.js';
import { countByTags, getPlot, getTagCount, isGone, plotUrl, roomListUrl, roomUrl, searchByTags, searchPage } from './zeta-api.js';
import { computeTaste, describeType, tagLabel } from './taste.js';
import {
  buildQueries,
  buildRefillQueries,
  fetchSize,
  pickVariety,
  pruneShown,
  QUERY_TAGS,
  queryKey,
  rankCandidates,
  REFILL_BELOW,
  SHOW_COUNT,
  TARGET_CANDIDATES,
  tasteKeyOf,
} from './recommend.js';
import { calendarDaysSince, daysSince, IDLE_DAYS, nudgeMessage, nudgeStage, recentPlays } from './nudge.js';
import { cardSlots, emptyCards } from './card.js';
import { followRequest, LAST_LINE_MAX, VOICE_SERVER_URL, VOICE_VERSION, voiceRequest } from './voice.js';

const DAY = 24 * 60 * 60 * 1000;
const PLOT_CACHE_MS = 7 * DAY;
const TAG_COUNT_CACHE_MS = 30 * DAY;
const RECOMMEND_CACHE_MS = 6 * 60 * 60 * 1000;
// 지금 제타를 하고 있으면 방해하지 않는다.
const ACTIVE_NOW_MS = 10 * 60 * 1000;
const NUDGE_ALARM = 'nudge-check';
// 사이드 패널이 한 번에 요청할 수 있는 작품 수. sidepanel.js 도 같은 수로 나눠 보낸다.
const ENSURE_PLOTS_MAX = 20;
// 알림과 추천 클릭 기록은 최근 것만 남긴다.
const MAX_HISTORY = 300;

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

function setup() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

// 서비스 워커가 뜰 때마다 알람이 살아 있는지 확인한다. 확장을 새로 고치거나 알람이 지워진 경우에도 다시 건다.
chrome.alarms.get(NUDGE_ALARM, (alarm) => {
  if (!alarm) chrome.alarms.create(NUDGE_ALARM, { periodInMinutes: 60 });
});

// ── 메시지 ──────────────────────────────────────────

const handlers = {
  tick: (msg, sender) => recordTick(msg, sender),
  'frame-activity': (_msg, sender) => markFrameActivity(sender),
  'room-links': (msg) => linkRooms(msg.pairs, msg.source),
  'get-recommendations': (msg) => getRecommendations(msg.force),
  'open-recommendation': (msg) => openRecommendation(msg.plotId),
  // 사이드 패널의 순위와 기다리는 캐릭터 카드를 누르면 하던 대화방으로 돌아간다.
  'open-play': (msg) => openPlay(msg.plotId),
  'open-room-list': () => chrome.tabs.create({ url: roomListUrl }).then(() => true),
  'dock-request': () => dockFor(),
  'open-zeta': (msg) => openZeta(msg.url),
  'room-left': (_msg, sender) => markChatSeen(sender.tab),
  reply: (msg, sender) => recordReply(msg, sender),
  'dock-image': (msg) => dockImage(msg.url),
  'set-settings': (msg) => setSettings(msg.settings),
  'dock-recs': () => dockRecs(),
  'dock-read': (msg) => markDockRead(msg.plotId),
  'dock-extras': (msg) => dockExtras(msg.plotId),
  'dock-off': () => setSettings({ enabled: false }),
  // 확장 탭은 메시지를 받은 그 자리에서 이미 열었다(아래 리스너). 여기서는 답만 한다.
  'open-panel': () => true,
  'card-action': (msg) => recordCardAction(msg),
  'share-kakao': (msg) => shareKakao(msg),
  'share-x': (msg) => shareX(msg),
  // 받지 못한 작품의 ID 를 돌려준다. 사이드 패널이 그 작품만 "불러오지 못했어요"로 보여 준다.
  'ensure-plots': async (msg) => {
    const ids = (msg.plotIds ?? []).slice(0, ENSURE_PLOTS_MAX);
    const plots = await Promise.all(ids.map((id) => ensurePlot(id)));
    return ids.filter((_, i) => !plots[i]);
  },
  reset: async () => {
    recommendInFlight = null;
    // "어디까지 봤는지"도 지운다. 남아 있으면 같은 말이라 마지막 대사를 다시 적지 않는다.
    await chrome.storage.session.remove(SEEN_KEY);
    return store.reset();
  },
  // 계정이 바뀌었다는 것만 알리는 메시지. 계정 처리는 아래에서 모든 메시지에 똑같이 한다.
  account: () => true,
};

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 제타 페이지가 보낸 메시지에는 지금 계정 ID 가 붙어 있다. 기록을 읽거나 쓰기 전에 그 계정으로 맞춘다.
async function useAccount(msg, sender) {
  if (!('account' in msg) || !sender.tab?.url?.startsWith('https://zeta-ai.io/')) return;
  const id = ACCOUNT_ID.test(String(msg.account)) ? msg.account : null;
  // 계정이 바뀌면 앞 계정으로 하던 추천 계산을 이어 쓰지 않는다.
  if (await store.setAccount(id)) recommendInFlight = null;
}

// 사이드 패널만 보낼 수 있는 메시지. 콘텐츠 스크립트는 어느 사이트에나 실리므로, 탭에서 온 것은 받지 않는다.
const PANEL_ONLY = new Set(['reset', 'set-settings', 'get-recommendations', 'ensure-plots', 'open-recommendation', 'open-play', 'open-room-list', 'share-kakao', 'share-x']);
// 제타 화면에서만 보낼 수 있는 메시지. 다른 사이트에 실린 스크립트가 시간 기록이나 대화방 짝을 바꾸지 못하게 한다.
const ZETA_ONLY = new Set(['tick', 'frame-activity', 'room-links', 'room-left', 'reply', 'account']);
const fromZeta = (sender) => /^https:\/\/(zeta-ai\.io|frame\.pingpong\.ai)\//.test(sender.url ?? sender.tab?.url ?? '');

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  if ((PANEL_ONLY.has(msg.type) && sender.tab) || (ZETA_ONLY.has(msg.type) && !fromZeta(sender))) return false;
  // 확장 탭은 사용자가 누른 그 순간에만 열 수 있다. 저장소를 읽고 나면 늦으니 여기서 바로 연다.
  if (msg.type === 'open-panel' && sender.tab) openPanel(sender.tab, msg);
  useAccount(msg, sender)
    .then(() => handler(msg, sender))
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: String(error?.message ?? error) }));
  return true; // 비동기 응답
});

// ── 시간 기록 ────────────────────────────────────────

// 탭마다 대화 iframe 에서 마지막으로 움직임이 있었던 시각.
// 서비스 워커가 잠들면 비지만, 다음 움직임이 오면 다시 찬다.
const frameActivity = new Map();

function markFrameActivity(sender) {
  if (sender.tab?.id == null || !sender.tab.url?.startsWith('https://zeta-ai.io/')) return;
  frameActivity.set(sender.tab.id, Date.now());
}

async function recordTick({ seconds, roomId, activeAt }, sender) {
  const now = Date.now();
  if (!isWatching(activeAt, frameActivity.get(sender.tab?.id), now)) return;
  // 대화방을 보고 있으니 지금까지 온 말은 본 것이다.
  if (roomId) await markChatSeen(sender.tab);
  const plotId = await store.update((s) => {
    s.lastSeenAt = now;
    markReturned(s, now);
    if (!roomId) return null;

    const resolved = s.rooms[roomId] ?? null;
    const key = resolved ?? `room:${roomId}`;
    const play = (s.plays[key] ??= { seconds: 0, firstAt: now, lastAt: now, roomId });
    play.seconds += seconds;
    play.lastAt = now;
    play.roomId = roomId;
    return resolved;
  });
  if (plotId) await prepare(plotId);
}

// 시간이 쌓인 작품은 작품 정보와 말투 문구, 성별을 미리 받아 둔다. 성별은 말을 걸 캐릭터를 정하는 데 쓴다.
async function prepare(plotId) {
  const plot = await ensurePlot(plotId);
  if (plot && !plot.gone) await ensureVoice(plot);
}

// 대화 목록이나 작품 소개 페이지에서 알게 된 "대화방 → 작품" 짝을 저장한다.
// source 가 'nav'(작품 소개에서 대화방으로 넘어옴)면 이미 짝이 있는 대화방은 덮어쓰지 않는다.
// 다른 작품 소개를 보다가 뒤로 가기로 대화방에 돌아온 경우에도 같은 신호가 오기 때문이다.
// 대화 목록('list')에서 본 짝은 화면에 그려진 사실이라 덮어쓴다.
async function linkRooms(pairs = [], source = 'list') {
  const valid = pairs.filter((p) => UUID.test(p.roomId) && UUID.test(p.plotId));
  const merged = await store.update((s) => {
    const touched = [];
    for (const { roomId, plotId } of valid) {
      if (s.rooms[roomId] === plotId) continue;
      if (source === 'nav' && s.rooms[roomId]) continue;
      s.rooms[roomId] = plotId;
      if (mergeRoomInto(s, roomId, plotId)) touched.push(plotId);
    }
    return touched;
  });
  // 시간이 옮겨 간 작품만 정보를 받는다. 목록에 있는 작품을 전부 받지는 않는다.
  for (const plotId of merged) await prepare(plotId).catch(() => {});
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 작품을 찾기 전에 쌓인 시간을 작품 쪽으로 옮긴다. 옮긴 게 있으면 true.
function mergeRoomInto(s, roomId, plotId) {
  const pending = s.plays[`room:${roomId}`];
  if (!pending) return false;
  const play = (s.plays[plotId] ??= { seconds: 0, firstAt: pending.firstAt, lastAt: pending.lastAt });
  play.seconds += pending.seconds;
  play.firstAt = Math.min(play.firstAt, pending.firstAt);
  play.lastAt = Math.max(play.lastAt, pending.lastAt);
  play.roomId ??= roomId;
  delete s.plays[`room:${roomId}`];
  return true;
}

// 말 걸기를 받고 24시간 안에 제타에 돌아왔는지 기록한다.
function markReturned(s, now) {
  for (const n of s.nudges) {
    if (!n.preview && !n.returnedAt && now - n.sentAt < DAY) n.returnedAt = now;
  }
}

// ── 작품 정보 ────────────────────────────────────────

// 지워졌거나 비공개가 된 작품은 하루 동안, 잠깐 실패한 작품은 10분 동안 다시 묻지 않는다.
const GONE_RETRY_MS = DAY;
const PLOT_RETRY_MS = 10 * 60 * 1000;
const plotFailedAt = new Map();
const plotInFlight = new Map();

/**
 * 작품 정보를 캐시에서 주거나 새로 받는다. 던지지 않는다.
 * @returns 작품 정보. 지워진 작품은 { gone: true } 가 붙는다. 한 번도 못 받았으면 null.
 */
function ensurePlot(plotId) {
  // 같은 작품을 동시에 여러 곳에서 찾아도 요청은 한 번만 보낸다.
  if (!plotInFlight.has(plotId)) {
    plotInFlight.set(plotId, loadPlot(plotId).finally(() => plotInFlight.delete(plotId)));
  }
  return plotInFlight.get(plotId);
}

async function loadPlot(plotId) {
  const { plots } = await store.load();
  const cached = plots[plotId] ?? null;
  const now = Date.now();
  if (cached?.gone) {
    if (now - cached.fetchedAt < GONE_RETRY_MS) return cached;
  } else {
    // 첫 장면이나 캐릭터 사진이 없는 옛 캐시는 다시 받는다.
    const complete = cached?.intro !== undefined && cached?.characterImageUrl !== undefined && cached?.characterAbout !== undefined && cached?.characters !== undefined;
    if (complete && now - cached.fetchedAt < PLOT_CACHE_MS) return cached;
  }
  if (now - (plotFailedAt.get(plotId) ?? 0) < PLOT_RETRY_MS) return cached;

  const { epoch } = await store.load();
  let fresh;
  try {
    fresh = await getPlot(plotId);
  } catch (error) {
    if (isGone(error)) {
      // 이름과 사진은 화면에 계속 보여 줄 수 있게 남기고, 사라졌다는 표시만 붙인다.
      return store.update((s) => {
        s.plots[plotId] = { ...s.plots[plotId], id: plotId, gone: true, fetchedAt: now };
        return s.plots[plotId];
      });
    }
    // 제타가 잠깐 실패한 것이면 옛 캐시를 그대로 쓴다.
    plotFailedAt.set(plotId, now);
    return cached;
  }
  const plot = await store.update((s) => {
    // 받는 사이 기록 지우기를 했으면 저장하지 않는다.
    if (s.epoch !== epoch) return fresh;
    // 작품 정보를 새로 받아도 이미 만든 문구는 남긴다.
    s.plots[plotId] = { ...fresh, voice: s.plots[plotId]?.voice };
    return s.plots[plotId];
  });
  await ensureTagCounts(plot.tags);
  return plot;
}

// ── 캐릭터 말투 문구 ──────────────────────────────────

const VOICE_CACHE_MS = 30 * DAY;
const VOICE_TIMEOUT_MS = 15_000;

async function clientId() {
  return store.update((s) => (s.clientId ??= crypto.randomUUID()));
}

// 문구 서버에서 캐릭터 말투 문구와 성별을 받아 작품 정보에 붙인다.
// 서버가 없거나 실패하면 그대로 두고, 말 걸기는 템플릿 문구로 나간다.
// 서버가 실패한 작품은 한 시간 동안 다시 묻지 않는다. 시간이 15초마다 쌓일 때마다 서버를 부르지 않게 한다.
// 실패 시각은 저장소에 남긴다. 메모리에만 두면 서비스 워커가 다시 뜰 때마다 풀린다.
const VOICE_RETRY_MS = 60 * 60 * 1000;
// 서버가 "이 작품으로는 문구를 못 만든다"(422)고 한 작품은 이틀 뒤 다시 묻는다. 서버는 그 판단을 하루만 기억한다.
const VOICE_UNAVAILABLE_MS = 2 * DAY;
const voiceInFlight = new Set();

async function ensureVoice(plot) {
  if (!VOICE_SERVER_URL || !plot || plot.gone) return plot;
  const now = Date.now();
  const ttl = plot.voice?.unavailable ? VOICE_UNAVAILABLE_MS : VOICE_CACHE_MS;
  if (plot.voice?.v === VOICE_VERSION && now - plot.voice.fetchedAt < ttl) return plot;
  if (now - (plot.voiceFailedAt ?? 0) < VOICE_RETRY_MS) return plot;
  if (voiceInFlight.has(plot.id)) return plot;
  voiceInFlight.add(plot.id);

  let voice = null;
  try {
    const res = await fetch(VOICE_SERVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(voiceRequest(await clientId(), plot)),
      signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
    });
    if (res.ok) voice = { ...(await res.json()), v: VOICE_VERSION, fetchedAt: now };
    else if (res.status === 422) voice = { unavailable: true, v: VOICE_VERSION, fetchedAt: now };
  } catch {
    // 아래에서 실패 시각을 남긴다.
  } finally {
    voiceInFlight.delete(plot.id);
  }
  return store.update((s) => {
    if (!s.plots[plot.id]) return plot;
    if (voice) s.plots[plot.id] = { ...s.plots[plot.id], voice, voiceFailedAt: undefined };
    else s.plots[plot.id].voiceFailedAt = now;
    return s.plots[plot.id];
  });
}

async function ensureTagCounts(tags) {
  const { tagCounts } = await store.load();
  const now = Date.now();
  const missing = tags.filter((t) => !tagCounts[t] || now - tagCounts[t].fetchedAt > TAG_COUNT_CACHE_MS);
  for (const tag of missing) {
    const count = await getTagCount(tag).catch(() => null);
    // 0 은 검색이 실패했거나 방금 생긴 태그일 수 있어 저장하지 않는다.
    if (!count) continue;
    await store.update((s) => {
      s.tagCounts[tag] = { count, fetchedAt: now };
    });
  }
}

// ── 추천 ────────────────────────────────────────────

// 추천 계산은 제타 검색을 여러 번 부른다. 사이드 패널과 카드가 동시에 요청해도 한 번만 돌게 한다.
let recommendInFlight = null;

function getRecommendations(force = false) {
  if (recommendInFlight) {
    // 다시 찾기는 진행 중인 계산이 끝난 뒤 이어서 돈다. 그 밖의 요청은 진행 중인 결과를 같이 쓴다.
    return force ? recommendInFlight.catch(() => null).then(() => getRecommendations(true)) : recommendInFlight;
  }
  const run = computeRecommendations(force).finally(() => {
    // 계정 전환이나 초기화로 그사이 새 계산이 시작됐으면 그 표시는 건드리지 않는다.
    if (recommendInFlight === run) recommendInFlight = null;
  });
  recommendInFlight = run;
  return run;
}

async function computeRecommendations(force) {
  const state = await store.load();
  const plays = store.resolvedPlays(state);
  const taste = computeTaste(plays, state.plots, store.tagCountMap(state));
  // 대화 기록이 없어 취향을 모르는 것과, 찾았는데 없는 것을 구분한다.
  if (!taste.length) return { items: [], noTaste: true };

  const tasteTags = taste.map((t) => t.tag);
  const tasteKey = tasteKeyOf(tasteTags);
  const now = Date.now();
  const cached = state.recommendations?.tasteKey === tasteKey ? state.recommendations : null;
  if (cached?.items?.length && !force && now - cached.at < RECOMMEND_CACHE_MS) return cached;

  // 이미 대화한 작품과 최근 보여 준 작품은 후보에서 뺀다. 보여 준 기록은 취향이 바뀌어도 이어 쓴다.
  const shownAt = pruneShown({ ...state.recommendations?.shownAt, ...state.shownAt }, now);
  const excluded = new Set([...Object.keys(plays), ...Object.keys(shownAt)]);
  const pool = new Map((cached?.pool ?? []).filter((p) => !excluded.has(p.id)).map((p) => [p.id, p]));
  const cursors = { ...(cached?.cursors ?? {}) };
  const add = (plots) => plots.forEach((p) => !excluded.has(p.id) && pool.set(p.id, p));
  // 후보를 실제로 돌려주는 검색 요청의 성공과 실패를 센다. 작품 수 조회만 성공한 것은 성공으로 치지 않는다.
  let searched = 0;
  let failed = 0;
  const attempt = async (request, isSearch = true) => {
    try {
      const result = await request();
      if (isSearch) searched++;
      return result;
    } catch {
      failed++;
      return null;
    }
  };

  // 처음에는 좁은 조합부터 검색해 취향이 가장 잘 맞는 후보를 모은다.
  if (!cached?.narrowDone) {
    for (const tags of buildQueries(tasteTags)) {
      if (pool.size >= TARGET_CANDIDATES) break;
      const count = await attempt(() => countByTags(tags), false);
      const size = fetchSize(count ?? 0);
      if (!size) continue;
      add((await attempt(() => searchByTags(tags, size))) ?? []);
    }
  }

  // 후보가 떨어지면 넓은 조합의 다음 쪽을 돌아가며 받는다. 받은 곳까지는 커서로 기억한다.
  const refill = buildRefillQueries(tasteTags).filter((tags) => cursors[queryKey(tags)] !== null);
  for (let i = 0; pool.size < REFILL_BELOW && i < refill.length; i++) {
    const key = queryKey(refill[i]);
    const page = await attempt(() => searchPage(refill[i], cursors[key]));
    if (!page) continue;
    cursors[key] = page.nextCursor;
    add(page.plots);
  }

  // 요청이 실패했고 후보가 하나도 없으면 "맞는 작품 없음"이 아니라 오류다. 빈 결과를 저장하지 않는다.
  if (!pool.size && failed) {
    throw new Error('제타가 응답하지 않아요. 잠시 뒤 다시 시도해 주세요.');
  }

  const ranked = rankCandidates([...pool.values()], taste, [...excluded], Infinity);
  // 처음에는 가장 잘 맞는 작품을, 다시 찾기에서는 점수 가중 무작위로 고른다.
  const items = force ? pickVariety(ranked, [], SHOW_COUNT).items : ranked.slice(0, SHOW_COUNT);
  for (const p of items) shownAt[p.id] = now;
  const shownIds = new Set(items.map((p) => p.id));

  const recommendations = {
    at: now,
    tasteKey,
    // 좁은 조합 검색이 실패 없이 끝났을 때만 다음부터 건너뛴다.
    narrowDone: cached?.narrowDone || failed === 0,
    items,
    cursors,
    // 저장소가 너무 커지지 않게 남은 후보는 200개까지만 둔다.
    pool: ranked.filter((p) => !shownIds.has(p.id)).slice(0, 200),
  };
  await store.update((s) => {
    // 계산하는 사이 기록 지우기를 했으면 옛 기록으로 만든 결과를 저장하지 않는다.
    if (s.epoch !== state.epoch) return;
    s.recommendations = recommendations;
    s.shownAt = shownAt;
  });
  return recommendations;
}

async function openRecommendation(plotId) {
  await store.update((s) => {
    s.recClicks = [...s.recClicks, { plotId, clickedAt: Date.now(), secondsAtClick: s.plays[plotId]?.seconds ?? 0 }].slice(-MAX_HISTORY);
  });
  await chrome.tabs.create({ url: plotUrl(plotId) });
}

// 대화방을 알면 대화방으로, 모르면 작품 소개로 간다. 알림을 눌렀을 때와 같은 규칙이다.
async function openPlay(plotId) {
  if (!UUID.test(String(plotId))) return false;
  const state = await store.load();
  const roomId = state.plays[plotId]?.roomId;
  await chrome.tabs.create({ url: roomId ? roomUrl(roomId) : plotUrl(plotId) });
  return true;
}

// ── 말 걸기 ─────────────────────────────────────────

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== NUDGE_ALARM) return;
  checkNudge().catch((error) => console.warn('말 걸기 확인 실패', error?.message ?? error));
  pruneCache().catch(() => {});
});

// 대화한 적 없는 작품의 정보(추천 카드용으로 받은 것)는 30일 지나면 지운다. 저장소가 끝없이 커지지 않게 한다.
async function pruneCache() {
  const now = Date.now();
  await store.update((s) => {
    for (const [id, plot] of Object.entries(s.plots)) {
      if (!s.plays[id] && now - (plot.fetchedAt ?? 0) > 30 * DAY) delete s.plots[id];
    }
  });
}

// 후보가 지워졌거나 성별이 안 맞으면 다음 후보로 넘어간다. 이만큼까지 시도한다.
const MAX_PICK_TRIES = 8;

// 제타에 안 들어온 지 2, 4, 7, 14일째에 마지막에 하던 대화방의 캐릭터가 알림을 보낸다.
// 그 대화에서 캐릭터가 마지막으로 한 말을 알고 있으면, 그 말에서 이어지는 한 줄을 서버가 캐릭터 말투로 쓴다.
async function checkNudge() {
  // 설정에서 캐릭터 팝업과 알림을 껐으면 보내지 않는다.
  if (!(await store.loadSettings()).enabled) return null;
  const state = await store.load();
  const now = Date.now();
  const stage = nudgeStage(state.lastSeenAt, state.nudges, now);
  if (!stage) return null;

  // 지워졌거나 정보를 못 받은 작품은 건너뛰고 그 전에 하던 작품으로 넘어간다.
  let plotId = null;
  let plot = null;
  for (const candidate of recentPlays(store.resolvedPlays(state)).slice(0, MAX_PICK_TRIES)) {
    const found = await ensurePlot(candidate);
    if (found?.characterName && !found.gone) {
      plotId = candidate;
      plot = found;
      break;
    }
  }
  if (!plotId) return null;

  const days = daysSince(state.lastSeenAt, now);
  const last = state.plays[plotId].lastLine;
  // 등장인물이 여럿인 작품에서는 마지막에 말한 캐릭터가 알림을 보낸다.
  const cast = plot.characters ?? [];
  const speaker = (last?.name && cast.find((c) => c.name === last.name)) || { name: plot.characterName, imageUrl: plot.characterImageUrl, about: plot.characterAbout };
  // 마지막 대사를 알면 서버가 그 말에서 이어 쓴다. 대사를 모르거나 서버가 실패하면 캐릭터 말투로 미리 받아 둔 문구를 쓴다.
  // 마지막 대사를 그대로 인용하지는 않는다. 알림은 남이 볼 수 있는 화면에 뜨는데, 대화에서 나온 말은 서버의 거르기를 거치지 않았다.
  let message = last?.text ? await followLine(plot, speaker, last.text, days) : null;
  let title = speaker.name;
  let face = speaker.imageUrl;
  if (!message) {
    // 미리 받아 둔 문구는 작품의 첫 캐릭터 말투다. 얼굴과 이름도 그 캐릭터로 맞춘다.
    message = nudgeMessage(await ensureVoice(plot), days, now).message;
    title = plot.characterName;
    face = plot.characterImageUrl;
  }

  const options = { type: 'basic', title, message, contextMessage: plot.name, priority: 1 };
  const sentAt = Date.now();
  const id = `nudge:${plotId}:${sentAt}`;
  try {
    await chrome.notifications.create(id, { ...options, iconUrl: await notificationIcon(face || plot.characterImageUrl || plot.imageUrl) });
  } catch (error) {
    // 캐릭터 사진을 알림 아이콘으로 쓰지 못하면 확장 아이콘으로 다시 보낸다.
    console.warn('캐릭터 사진으로 알림 생성 실패, 확장 아이콘으로 다시 보냄', error?.message ?? error);
    await chrome.notifications.create(id, { ...options, iconUrl: chrome.runtime.getURL('icons/icon128.png') });
  }
  // 알림이 실제로 만들어진 뒤에만 기록한다.
  await store.update((s) => {
    s.nudges = [...s.nudges, { plotId, sentAt, stage }].slice(-MAX_HISTORY);
  });
  return plotId;
}

// 마지막 대사에서 이어지는 한 줄을 문구 서버에 부탁한다. 실패하면 null.
async function followLine(plot, speaker, lastLine, days) {
  if (!VOICE_SERVER_URL) return null;
  try {
    const res = await fetch(VOICE_SERVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(followRequest(await clientId(), plot, speaker, lastLine, days)),
      signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const { line } = await res.json();
    return typeof line === 'string' && line.trim() ? line.trim() : null;
  } catch {
    return null;
  }
}

// 알림 아이콘은 확장 안의 파일이나 data URL 만 받는다.
async function notificationIcon(imageUrl) {
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) throw new Error(String(res.status));
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:${res.headers.get('content-type') ?? 'image/png'};base64,${btoa(binary)}`;
  } catch {
    return chrome.runtime.getURL('icons/icon128.png');
  }
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  const [kind, plotId, sentAt] = notificationId.split(':');
  if (kind !== 'nudge') return;
  chrome.notifications.clear(notificationId);

  const state = await store.update((s) => {
    const nudge = s.nudges.find((n) => n.plotId === plotId && n.sentAt === Number(sentAt));
    if (nudge) nudge.clickedAt = Date.now();
    return s;
  });
  // 하다가 만 대화방으로 바로 돌아간다. 대화방을 모르면 작품 소개로 간다.
  const roomId = state.plays[plotId]?.roomId;
  await chrome.tabs.create({ url: roomId ? roomUrl(roomId) : plotUrl(plotId) });
});

// ── 제타 화면 안 캐릭터 버튼 ──────────────────────────
// 제타에 들어와 있으면 오른쪽 아래에 가장 마지막에 대화한 캐릭터의 얼굴이 항상 떠 있다.
// 얼굴을 누르면 그 캐릭터가 말을 걸고, 하던 대화방으로 가는 버튼과 추천 작품이 보인다.
// 제타 홈에는 하던 대화로 바로 가는 길이 없어서(대화 메뉴를 거쳐 두 번 눌러야 한다) 그 자리를 채운다.
// 그리기는 콘텐츠 스크립트가 한다.

const DOCK_RECS = 3;
const DOCK_VOICE_WAIT_MS = 2500;

async function dockFor() {
  const settings = await store.loadSettings();
  if (!settings.enabled) return null;
  const state = await store.load();
  const now = Date.now();
  const cards = { ...emptyCards(), ...state.cards };
  const recent = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.lastAt - a.lastAt);

  for (const [plotId, play] of recent.slice(0, MAX_PICK_TRIES)) {
    // 지워졌거나 정보를 못 받은 작품은 건너뛰고 그 전에 대화한 캐릭터로 넘어간다.
    const plot = await ensurePlot(plotId);
    if (!plot?.characterName || plot.gone) continue;
    // 캐릭터 말투 문구는 잠깐만 기다린다. 얼굴이 늦게 뜨면 안 되니, 그 안에 못 받으면 기본 문구로 띄우고
    // 받아 둔 문구는 다음에 열 때 쓴다. 옛 방식으로 만든 문구는 쓰지 않는다.
    const voiced = await Promise.race([
      ensureVoice(plot).catch(() => plot),
      new Promise((resolve) => setTimeout(() => resolve(plot), DOCK_VOICE_WAIT_MS)),
    ]);
    const speaker = voiced?.voice?.v === VOICE_VERSION ? voiced : { ...plot, voice: undefined };

    const days = daysSince(play.lastAt, now);
    // 같은 날에는 열 때마다 같은 말을 하게 날짜로 문구를 고른다.
    const text = nudgeMessage(speaker, days, Math.floor(now / DAY));
    const slots = cardSlots(cards, now);
    // 이 작품의 대화방이 탭으로 열려 있으면 실제로 마지막에 나온 말을 보여 준다.
    const lastChat = play.roomId ? await lastChatInRoom(play.roomId).catch(() => null) : null;
    // 등장인물이 여럿인 작품에서는 마지막에 말한 캐릭터의 얼굴로 바꾼다. 얼굴과 말이 어긋나지 않게 한다.
    const speakerFace = lastChat?.name ? plot.characters?.find((c) => c.name === lastChat.name) : null;
    const speakerName = lastChat?.name || text.title;
    // 대화방을 떠난 뒤에 온 말이면 새 답장이다.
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
      url: play.roomId ? roomUrl(play.roomId) : plotUrl(plotId),
      // 아직 열어 보지 않은 말이 있으면 메신저처럼 얼굴에 1 을 붙인다. 열어 보면 그날은 사라진다.
      // 다른 탭을 보는 사이 이 캐릭터의 대화방에 답장이 와 있으면 말풍선으로 띄운다.
      ...(reply ? { reply, unread: true } : { unread }),
      // 며칠 쉰 캐릭터는 스스로 펼쳐져 말을 건다. 같은 캐릭터는 하루 한 번, 30분 간격을 지킨다.
      open: days >= IDLE_DAYS && slots.comeback && !slots.resting.has(plotId),
    };
  }
  return null;
}

// 바깥 그림을 막는 사이트에서는 캐릭터 버튼이 제타 사진을 직접 못 불러온다.
// 여기서 대신 받아 작은 정사각형으로 줄여 base64 로 돌려준다. 제타 이미지 주소만 받는다.
const DOCK_IMAGE_SIZE = 160;

async function dockImage(url) {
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
  let binary = '';
  for (const byte of new Uint8Array(await blob.arrayBuffer())) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// 다른 사이트에 떠 있는 버튼에서 제타를 새 탭으로 연다. 제타 주소만 연다.
async function openZeta(url) {
  if (typeof url !== 'string' || !url.startsWith('https://zeta-ai.io/')) return false;
  // 그 주소가 이미 열려 있으면 새로 열지 않고 그 탭으로 옮겨 간다. 답장이 온 대화방으로 돌아갈 때 그렇다.
  // 대화방은 주소의 언어 경로(/ko, /en)가 달라도 같은 방이라 대화방 번호로 찾는다.
  const roomId = url.match(ROOM_URL)?.[1]?.toLowerCase();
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

// ── 대화방의 마지막 말과 새 답장 ──────────────────────
// 제타 대화방이 탭으로 열려 있으면 그 대화에서 마지막으로 나온 말을 캐릭터 팝업에 보여 준다.
// 그 말이 사용자가 대화방을 떠난 뒤에 온 것이면 새 답장으로 보고, 얼굴 옆에 말풍선과 1 을 띄운다.
//
// 대화 글자는 대화방 탭의 콘텐츠 스크립트에 물어서 받는다.
// "어디까지 봤는지"는 브라우저를 끄면 사라지는 저장소(chrome.storage.session)에 대화방마다 하나씩 둔다.
// 디스크에 남기는 것은 작품마다 캐릭터가 마지막으로 한 말 한 줄뿐이고, 오래 안 들어왔을 때 알림을 이어 쓰는 데만 쓴다.

const SEEN_KEY = 'chatSeen';
const REPLY_MAX = LAST_LINE_MAX;
const LAST_MESSAGE_WAIT_MS = 800;
const ROOM_URL = /^https:\/\/zeta-ai\.io\/[a-z-]+\/rooms\/([0-9a-f-]{36})/i;

// 캐릭터 팝업들이 다시 묻도록 신호를 준다.
const pingDocks = () => chrome.storage.local.set({ dockPing: Date.now() });

// 대화방 탭에 마지막 말을 묻는다. 확장을 새로 고친 뒤 새로 고치지 않은 탭은 답하지 못해 null 이 된다.
async function askLastMessage(tab) {
  const found = await Promise.race([
    chrome.tabs.sendMessage(tab.id, { type: 'last-message' }).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), LAST_MESSAGE_WAIT_MS)),
  ]);
  if (!found?.text) return null;
  return { text: String(found.text).slice(0, REPLY_MAX), name: String(found.name ?? '').slice(0, 20) };
}

const roomIdOf = (tab) => tab?.url?.match(ROOM_URL)?.[1]?.toLowerCase() ?? null;

// 이 대화방이 탭으로 열려 있으면 마지막 말을 가져온다. 같은 대화방이 여러 탭이면 가장 최근에 본 탭을 쓴다.
async function lastChatInRoom(roomId) {
  const tabs = (await chrome.tabs.query({ url: 'https://zeta-ai.io/*' }))
    .filter((tab) => roomIdOf(tab) === roomId)
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  for (const tab of tabs) {
    const found = await askLastMessage(tab);
    if (found) return found;
  }
  return null;
}

// 사용자가 대화방을 보고 있거나 방금 떠났다. 지금의 마지막 말을 "본 것"으로 적는다.
// 여러 탭의 대화방에서 동시에 불려도 서로의 기록을 덮지 않게 한 줄로 세운다.
let seenQueue = Promise.resolve();
function markChatSeen(tab) {
  const run = seenQueue.then(() => writeChatSeen(tab));
  seenQueue = run.catch(() => {});
  return run;
}

async function writeChatSeen(tab) {
  const roomId = roomIdOf(tab);
  if (!roomId) return;
  const found = await askLastMessage(tab);
  if (!found) return;
  const { [SEEN_KEY]: seen = {} } = await chrome.storage.session.get(SEEN_KEY);
  if (seen[roomId] === found.text) return;
  await chrome.storage.session.set({ [SEEN_KEY]: { ...seen, [roomId]: found.text } });
  await store.update((s) => {
    const plotId = s.rooms[roomId];
    const play = s.plays[plotId];
    if (!play) return;
    // 오래 안 들어왔을 때 보낼 알림을 이 말에서 이어 쓰려고, 작품마다 마지막 대사 한 줄만 남겨 둔다.
    play.lastLine = { name: found.name, text: found.text.slice(0, LAST_LINE_MAX), at: Date.now() };
    // 대화방에서 직접 읽었으니 캐릭터 팝업의 1 도 지운다.
    s.cards = { ...emptyCards(), ...s.cards, dockRead: { plotId, at: Date.now() } };
  });
  await pingDocks();
}

async function seenChat(roomId) {
  const { [SEEN_KEY]: seen = {} } = await chrome.storage.session.get(SEEN_KEY);
  return seen[roomId];
}

// 대화 iframe 이 새 답장을 알아챘다. 글자는 받아 두지 않고, 팝업들이 바로 다시 묻게만 한다.
async function recordReply(_msg, sender) {
  if (roomIdOf(sender.tab)) await pingDocks();
}

// 같은 말에는 같은 번호를 준다. 팝업이 새 답장인지 가릴 때 쓴다.
function textId(text) {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) | 0;
  return Math.abs(hash) + 1;
}

// ── 캐릭터 버튼 설정 ─────────────────────────────────
// 캐릭터 버튼은 크롬이 확장을 들여보내는 모든 화면에 뜬다(매니페스트의 content_scripts).
// 새 탭, chrome:// 화면, 크롬 웹 스토어에는 크롬이 어떤 확장도 들여보내지 않는다.
// 내 컴퓨터의 파일(file://)은 사용자가 확장 세부정보에서 "파일 URL에 대한 액세스 허용"을 켜야 한다.

const OTHER_SITES = ['http://*/*', 'https://*/*', 'file:///*'];
const ZETA_PAGE = /^https:\/\/(zeta-ai\.io|frame\.pingpong\.ai)\//;

// 콘텐츠 스크립트는 새로 여는 페이지부터 실린다. 확장을 설치하거나 새로 고친 순간 이미 열려 있던 탭에도
// 바로 보이게 직접 싣는다. 제타 탭은 시간 기록 스크립트까지 다시 붙어야 해서 새로 고침에 맡긴다.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: OTHER_SITES });
  await Promise.all(
    tabs
      .filter((tab) => tab.id != null && !ZETA_PAGE.test(tab.url ?? ''))
      .map((tab) =>
        // 확장이 들어갈 수 없는 페이지는 실패한다. 그 탭만 건너뛴다.
        chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/dock.js', 'src/dock-anywhere.js'] }).catch(() => {}),
      ),
  );
}

async function setSettings(patch) {
  return typeof patch?.enabled === 'boolean' ? store.saveSettings({ enabled: patch.enabled }) : store.loadSettings();
}

chrome.runtime.onInstalled.addListener(async () => {
  // 옛 버전은 다른 사이트용 스크립트를 따로 등록했다. 지금은 매니페스트로 실으니 지운다.
  await chrome.scripting.unregisterContentScripts({ ids: ['dock-anywhere'] }).catch(() => {});
  await injectIntoOpenTabs().catch(() => {});
});

// 펼쳤을 때 아래에 보여 줄 추천 작품. 이미 대화한 작품과 지워진 작품은 뺀다.
async function dockRecs() {
  const recs = await getRecommendations(false).catch(() => null);
  const state = await store.load();
  return (recs?.items ?? [])
    .filter((p) => !state.plays[p.id] && !state.plots[p.id]?.gone)
    .slice(0, DOCK_RECS)
    .map((p) => ({ id: p.id, name: p.name, characterName: p.characterName, imageUrl: p.imageUrl, url: plotUrl(p.id) }));
}

// 캐릭터 버튼에서 확장 탭을 연다. 어느 탭을 보여 줄지, 공유 카드를 바로 만들지는 잠깐 적어 두고 확장 탭이 읽는다.
function openPanel(tab, { tab: name, share }) {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const intent = { tab: ['taste', 'ranking', 'recommend', 'nudge'].includes(name) ? name : 'taste', share: Boolean(share), at: Date.now() };
  chrome.storage.session.set({ panelIntent: intent }).catch(() => {});
}

// 펼친 화면에 함께 보여 줄 것: 내 타입 한 줄과 자주 만난 캐릭터. 자세한 내용은 확장 탭에 있다.
const DOCK_FRIENDS = 4;

async function dockExtras(currentPlotId) {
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
      url: play.roomId ? roomUrl(play.roomId) : plotUrl(id),
    }));
  return {
    type: type && { name: type.name, focus: type.focus, tags: type.top.slice(0, 3).map((t) => `#${tagLabel(t.tag)}`) },
    friends,
  };
}

// 펼쳐서 말을 읽었다고 적는다. 그날은 얼굴의 1 이 사라진다.
async function markDockRead(plotId) {
  if (!UUID.test(plotId ?? '')) return;
  await store.update((s) => {
    s.cards = { ...emptyCards(), ...s.cards, dockRead: { plotId, at: Date.now() } };
  });
}

// 카드를 그렸는지, 눌렀는지, 닫았는지 기록한다. 추천 카드를 누르면 추천 전환율에도 넣는다.
async function recordCardAction({ kind, plotId, action }) {
  if (!['shown', 'open', 'close'].includes(action) || !['comeback', 'recommend'].includes(kind) || !UUID.test(plotId ?? '')) return;
  const now = Date.now();
  await store.update((s) => {
    const c = { ...emptyCards(), ...s.cards };
    if (action === 'shown') {
      c.lastAt = now;
      if (kind === 'comeback') c.comebackAt[plotId] = now;
      else {
        c.lastRecommendAt = now;
        c.recommendAt[plotId] = now;
      }
    }
    c.events = [...c.events, { kind, plotId, action, at: now }].slice(-200);
    s.cards = c;
    if (action === 'open' && kind === 'recommend') {
      s.recClicks = [...s.recClicks, { plotId, clickedAt: now, secondsAtClick: s.plays[plotId]?.seconds ?? 0 }].slice(-MAX_HISTORY);
    }
  });
}

// ── 카카오톡 공유 ──────────────────────────────────────
// 카카오톡 공유는 카카오에 등록한 웹 주소에서만 동작한다. 그래서 서버의 공유 페이지를 새 탭으로 열고,
// 다 열리면 그 페이지에 카드 그림을 직접 넘긴다. 그림은 그 탭에서 카카오로 바로 올라간다.
const SHARE_PAGE_TIMEOUT_MS = 15_000;

// 새 탭을 열고 다 열릴 때까지 기다린다.
async function openAndWait(url) {
  const tab = await chrome.tabs.create({ url });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('페이지가 열리지 않았습니다.'));
    }, SHARE_PAGE_TIMEOUT_MS);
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

// ── X 공유 ───────────────────────────────────────────
// X 글쓰기 주소는 글자만 받는다. 그래서 글쓰기 창이 열리면 그 창의 파일 칸에 카드 그림을 넣어 둔다.
// 글을 올리는 것은 사용자가 직접 누른다. 그림을 못 넣으면 사용자가 복사해 둔 그림을 붙여 넣는다.
async function shareX({ dataUrl, text }) {
  const tab = await openAndWait(`https://x.com/intent/post?text=${encodeURIComponent(String(text ?? '').slice(0, 200))}`);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return { attached: false };
  // 로그인 화면 같은 다른 주소로 옮겨 갔으면 넣지 않는다.
  if (!/^https:\/\/(x|twitter)\.com\//.test(tab.url ?? '')) return { attached: false };
  const [injected] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: async (image) => {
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
    },
    args: [dataUrl],
  });
  return { attached: Boolean(injected?.result) };
}

async function shareKakao({ dataUrl, title, description, width, height }) {
  if (!VOICE_SERVER_URL) throw new Error('공유 페이지 주소가 없습니다.');
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('그림이 없습니다.');
  const tab = await openAndWait(VOICE_SERVER_URL);
  // 그 사이 탭이 다른 주소로 옮겨 갔으면 넘기지 않는다.
  if (!tab.url?.startsWith(VOICE_SERVER_URL)) throw new Error('공유 페이지가 아닙니다.');
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: (card) => window.zetaShare?.(card),
    args: [{ dataUrl, title, description, width, height }],
  });
}
