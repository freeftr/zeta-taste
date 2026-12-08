// 서비스 워커. 시간 기록, 작품 정보 캐시, 추천 계산, 말 걸기 알림을 맡는다.

import * as store from './store.js';
import { isWatching } from './activity.js';
import { countByTags, getPlot, getTagCount, isGone, plotUrl, roomListUrl, roomUrl, searchByTags, searchPage } from './zeta-api.js';
import { computeTaste } from './taste.js';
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
import { daysSince, firstMeetMessage, IDLE_DAYS, nudgeMessage, pickNudge } from './nudge.js';
import { cardSlots, emptyCards } from './card.js';
import { matchesGender, preferredGender, VOICE_SERVER_URL, voiceRequest } from './voice.js';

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
  'nudge-preview': () => checkNudge({ preview: true }),
  'open-recommendation': (msg) => openRecommendation(msg.plotId),
  // 사이드 패널의 순위와 기다리는 캐릭터 카드를 누르면 하던 대화방으로 돌아간다.
  'open-play': (msg) => openPlay(msg.plotId),
  'open-room-list': () => chrome.tabs.create({ url: roomListUrl }).then(() => true),
  'card-request': (msg) => cardFor({ force: msg.force }),
  'card-action': (msg) => recordCardAction(msg),
  // 받지 못한 작품의 ID 를 돌려준다. 사이드 패널이 그 작품만 "불러오지 못했어요"로 보여 준다.
  'ensure-plots': async (msg) => {
    const ids = (msg.plotIds ?? []).slice(0, ENSURE_PLOTS_MAX);
    const plots = await Promise.all(ids.map((id) => ensurePlot(id)));
    return ids.filter((_, i) => !plots[i]);
  },
  reset: () => {
    recommendInFlight = null;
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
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
    const complete = cached?.intro !== undefined && cached?.characterImageUrl !== undefined;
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
  if (plot.voice && now - plot.voice.fetchedAt < ttl) return plot;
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
    if (res.ok) voice = { ...(await res.json()), fetchedAt: now };
    else if (res.status === 422) voice = { unavailable: true, fetchedAt: now };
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
  recommendInFlight = computeRecommendations(force).finally(() => {
    recommendInFlight = null;
  });
  return recommendInFlight;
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

async function checkNudge({ preview = false } = {}) {
  const state = await store.load();
  const now = Date.now();
  if (!preview) {
    if (now - state.lastSeenAt < ACTIVE_NOW_MS) return null;
  }

  // 내가 오래 머문 캐릭터들과 성별이 다른 캐릭터는 빼고 다시 고른다. 성별은 문구 서버가 알려 준다.
  const gender = preferredGender(store.resolvedPlays(state), state.plots);
  const exclude = new Set();
  let plotId = null;
  let plot = null;
  for (let tries = 0; tries < MAX_PICK_TRIES; tries++) {
    plotId = pickNudge(store.resolvedPlays(state), state.nudges, now, {
      ignoreCooldown: preview,
      exclude,
    });
    if (!plotId) return null;
    // 지워졌거나 정보를 못 받은 작품은 건너뛰고 다음 후보로 넘어간다.
    plot = await ensureVoice(await ensurePlot(plotId));
    if (plot?.characterName && !plot.gone && matchesGender(plot, gender)) break;
    exclude.add(plotId);
    plotId = null;
  }
  if (!plotId) return null;

  const sentAt = Date.now();
  const days = daysSince(state.plays[plotId].lastAt, sentAt);
  const text = nudgeMessage(plot, days, sentAt);
  const options = {
    type: 'basic',
    title: text.title,
    message: text.message,
    contextMessage: text.context,
    priority: 1,
  };
  const id = `nudge:${plotId}:${sentAt}`;
  try {
    await chrome.notifications.create(id, { ...options, iconUrl: await notificationIcon(plot.characterImageUrl || plot.imageUrl) });
  } catch (error) {
    // 캐릭터 사진을 알림 아이콘으로 쓰지 못하면 확장 아이콘으로 다시 보낸다.
    console.warn('캐릭터 사진으로 알림 생성 실패, 확장 아이콘으로 다시 보냄', error?.message ?? error);
    await chrome.notifications.create(id, { ...options, iconUrl: chrome.runtime.getURL('icons/icon128.png') });
  }
  // 알림이 실제로 만들어진 뒤에만 기록한다.
  await store.update((s) => {
    s.nudges = [...s.nudges, { plotId, sentAt, preview }].slice(-MAX_HISTORY);
  });
  return plotId;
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

// ── 제타 화면 안 메시지 카드 ───────────────────────────
// 제타에 들어와 있을 때 오른쪽 아래에 캐릭터 카드를 띄운다. 그리기는 콘텐츠 스크립트가 한다.

// 3일 넘게 쉰 작품 중 내가 오래 머문 캐릭터들과 성별이 맞는 상대역을 고른다.
async function pickComeback(state, now, resting, { force }) {
  const plays = store.resolvedPlays(state);
  const gender = preferredGender(plays, state.plots);
  const exclude = new Set(resting);
  for (let tries = 0; tries < MAX_PICK_TRIES; tries++) {
    const plotId = pickNudge(plays, [], now, { idleDays: IDLE_DAYS, ignoreCooldown: force, exclude });
    if (!plotId) return null;
    // 지워졌거나 정보를 못 받은 작품은 건너뛰고 다음 후보로 넘어간다.
    const plot = await ensureVoice(await ensurePlot(plotId));
    if (plot?.characterName && !plot.gone && matchesGender(plot, gender)) return { plotId, plot };
    exclude.add(plotId);
  }
  return null;
}

// 여러 탭이나 빠른 화면 전환으로 카드 요청이 겹치면 하나만 처리한다. 겹친 요청은 카드를 받지 않는다.
let cardInFlight = false;

async function cardFor(options = {}) {
  // 다른 요청을 처리하는 중이면 그렇다고 알려 준다. 콘텐츠 스크립트가 잠시 뒤 다시 묻는다.
  if (cardInFlight) return { busy: true };
  cardInFlight = true;
  try {
    return await buildCard(options);
  } finally {
    cardInFlight = false;
  }
}

async function buildCard({ force = false } = {}) {
  const state = await store.load();
  const now = Date.now();
  const cards = { ...emptyCards(), ...state.cards };
  const slots = cardSlots(cards, now, { force });
  let card = null;

  if (slots.comeback) {
    const found = await pickComeback(state, now, slots.resting, { force: false }).catch(() => null);
    if (found) {
      const { plotId, plot } = found;
      const days = daysSince(state.plays[plotId].lastAt, now);
      const text = nudgeMessage(plot, days, now);
      const roomId = state.plays[plotId].roomId;
      card = {
        kind: 'comeback',
        plotId,
        name: text.title,
        line: text.message,
        plotName: text.context,
        badge: `${days}일째`,
        imageUrl: plot.characterImageUrl || plot.imageUrl,
        url: roomId ? roomUrl(roomId) : plotUrl(plotId),
        button: '이어서 대화하기',
      };
    }
  }

  if (!card && slots.recommend) {
    const recs = await getRecommendations(false).catch(() => null);
    // 이미 카드로 보여 준 작품, 그사이 대화를 시작한 작품, 사이드 패널에서 눌러 본 작품은 뺀다.
    const clicked = new Set(state.recClicks.map((r) => r.plotId));
    const fresh = (recs?.items ?? []).filter((p) => !cards.recommendAt[p.id] && !state.plays[p.id] && !clicked.has(p.id));
    const candidates = fresh.length || !force ? fresh : (recs?.items ?? []).slice(0, 1);
    for (const candidate of candidates.slice(0, MAX_PICK_TRIES)) {
      // 검색 결과에는 캐릭터 사진이 없어서 작품 상세를 받아 캐릭터 얼굴을 쓴다.
      const plot = (await ensurePlot(candidate.id)) ?? candidate;
      // 그사이 지워진 작품은 건너뛰고 다음 후보를 본다.
      if (plot.gone) continue;
      const text = firstMeetMessage(plot, now);
      card = {
        kind: 'recommend',
        plotId: candidate.id,
        name: text.title,
        line: text.message,
        plotName: text.context,
        badge: '추천',
        imageUrl: plot.characterImageUrl || plot.imageUrl,
        url: plotUrl(candidate.id),
        button: '만나러 가기',
      };
      break;
    }
  }

  if (!card && force) {
    const found = await pickComeback(state, now, new Set(), { force: true }).catch(() => null);
    if (found) {
      const text = nudgeMessage(found.plot, 0, now);
      card = {
        kind: 'comeback',
        plotId: found.plotId,
        name: text.title,
        line: text.message,
        plotName: text.context,
        badge: '미리보기',
        imageUrl: found.plot.characterImageUrl || found.plot.imageUrl,
        url: plotUrl(found.plotId),
        button: '이어서 대화하기',
      };
    }
  }

  // 간격과 표시 기록은 여기서 적지 않는다. 콘텐츠 스크립트가 카드를 실제로 그린 뒤 'shown' 을 보내면 그때 적는다.
  // 답을 기다리는 사이 사용자가 다른 화면으로 넘어가 카드를 그리지 못한 경우에 간격을 써 버리지 않기 위해서다.
  return card;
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
