// 서비스 워커. 시간 기록, 작품 정보 캐시, 추천 계산, 말 걸기 알림을 맡는다.

import * as store from './store.js';
import { isWatching } from './activity.js';
import { countByTags, getPlot, getTagCount, plotUrl, roomUrl, searchByTags } from './zeta-api.js';
import { computeTaste } from './taste.js';
import { buildQueries, fetchSize, pickVariety, QUERY_TAGS, rankCandidates, SHOW_COUNT, TARGET_CANDIDATES } from './recommend.js';
import { daysSince, nudgeMessage, pickNudge } from './nudge.js';
import { matchesGender, preferredGender, VOICE_SERVER_URL, voiceRequest } from './voice.js';

const DAY = 24 * 60 * 60 * 1000;
const PLOT_CACHE_MS = 7 * DAY;
const TAG_COUNT_CACHE_MS = 30 * DAY;
const RECOMMEND_CACHE_MS = 6 * 60 * 60 * 1000;
// 지금 제타를 하고 있으면 방해하지 않는다.
const ACTIVE_NOW_MS = 10 * 60 * 1000;
const NUDGE_ALARM = 'nudge-check';

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

function setup() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  chrome.alarms.create(NUDGE_ALARM, { periodInMinutes: 60 });
}

// ── 메시지 ──────────────────────────────────────────

const handlers = {
  tick: (msg, sender) => recordTick(msg, sender),
  'frame-activity': (_msg, sender) => markFrameActivity(sender),
  'room-links': (msg) => linkRooms(msg.pairs),
  'get-recommendations': (msg) => getRecommendations(msg.force),
  'nudge-preview': () => checkNudge({ preview: true }),
  'open-recommendation': (msg) => openRecommendation(msg.plotId),
  'ensure-plots': (msg) => Promise.all((msg.plotIds ?? []).map((id) => ensurePlot(id).catch(() => null))),
  reset: () => store.reset(),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg, sender))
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
  await ensureVoice(await ensurePlot(plotId));
}

// 대화 목록이나 작품 소개 페이지에서 알게 된 "대화방 → 작품" 짝을 저장한다.
async function linkRooms(pairs = []) {
  const valid = pairs.filter((p) => UUID.test(p.roomId) && UUID.test(p.plotId));
  const merged = await store.update((s) => {
    const touched = [];
    for (const { roomId, plotId } of valid) {
      if (s.rooms[roomId] === plotId) continue;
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

async function ensurePlot(plotId) {
  const { plots } = await store.load();
  const cached = plots[plotId];
  // 첫 장면이나 캐릭터 사진이 없는 옛 캐시는 다시 받는다.
  const complete = cached?.intro !== undefined && cached?.characterImageUrl !== undefined;
  if (complete && Date.now() - cached.fetchedAt < PLOT_CACHE_MS) return cached;
  const fresh = await getPlot(plotId);
  const plot = await store.update((s) => {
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
// 서버가 실패한 작품은 한동안 다시 묻지 않는다. 시간이 15초마다 쌓일 때마다 서버를 부르지 않게 한다.
const VOICE_RETRY_MS = 60 * 60 * 1000;
const voiceTriedAt = new Map();

async function ensureVoice(plot) {
  if (!VOICE_SERVER_URL) return plot;
  if (plot.voice && Date.now() - plot.voice.fetchedAt < VOICE_CACHE_MS) return plot;
  if (Date.now() - (voiceTriedAt.get(plot.id) ?? 0) < VOICE_RETRY_MS) return plot;
  voiceTriedAt.set(plot.id, Date.now());

  let voice;
  try {
    const res = await fetch(VOICE_SERVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(voiceRequest(await clientId(), plot)),
      signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
    });
    if (res.ok) voice = { ...(await res.json()), fetchedAt: Date.now() };
    // 422 는 서버가 이 작품으로는 문구를 못 만든다는 뜻이라 한동안 다시 묻지 않는다.
    else if (res.status === 422) voice = { unavailable: true, fetchedAt: Date.now() };
    else return plot;
  } catch {
    return plot;
  }
  return store.update((s) => {
    s.plots[plot.id] = { ...s.plots[plot.id], voice };
    return s.plots[plot.id];
  });
}

async function ensureTagCounts(tags) {
  const { tagCounts } = await store.load();
  const now = Date.now();
  const missing = tags.filter((t) => !tagCounts[t] || now - tagCounts[t].fetchedAt > TAG_COUNT_CACHE_MS);
  for (const tag of missing) {
    const count = await getTagCount(tag).catch(() => null);
    if (count == null) continue;
    await store.update((s) => {
      s.tagCounts[tag] = { count, fetchedAt: now };
    });
  }
}

// ── 추천 ────────────────────────────────────────────

async function getRecommendations(force = false) {
  const state = await store.load();
  const plays = store.resolvedPlays(state);
  const taste = computeTaste(plays, state.plots, store.tagCountMap(state));
  if (!taste.length) return { items: [], searches: [] };

  const topTags = taste.slice(0, QUERY_TAGS).map((t) => t.tag);
  const tasteKey = topTags.join(',');
  const cached = state.recommendations;
  const fresh = cached?.pool && cached.tasteKey === tasteKey && Date.now() - cached.at < RECOMMEND_CACHE_MS;
  if (fresh && !force) return cached;
  // "다시 찾기"는 검색을 다시 하지 않고, 모아 둔 후보에서 아직 안 보여 준 작품을 섞어 고른다.
  if (fresh && force) {
    const { items, shown } = pickVariety(cached.pool, cached.shown ?? []);
    const next = { ...cached, items, shown };
    await store.update((s) => {
      s.recommendations = next;
    });
    return next;
  }

  const played = new Set(Object.keys(plays));
  const pool = new Map();
  const searches = [];
  const unplayedCount = () => [...pool.keys()].filter((id) => !played.has(id)).length;

  // 좁은 조합부터 검색하고, 안 해 본 후보가 충분히 모이면 멈춘다.
  for (const tags of buildQueries(topTags)) {
    if (unplayedCount() >= TARGET_CANDIDATES) break;
    const count = await countByTags(tags).catch(() => 0);
    const size = fetchSize(count);
    if (!size) continue;
    const plots = await searchByTags(tags, size).catch(() => []);
    for (const plot of plots) pool.set(plot.id, plot);
    searches.push({ tags, count, fetched: plots.length });
  }

  // 점수순 후보를 묶음으로 보관하고, 처음에는 상위 작품을 보여 준다.
  const ranked = rankCandidates([...pool.values()], taste, [...played], TARGET_CANDIDATES);
  const items = ranked.slice(0, SHOW_COUNT);
  const recommendations = { at: Date.now(), tasteKey, searches, pool: ranked, items, shown: items.map((p) => p.id) };
  await store.update((s) => {
    s.recommendations = recommendations;
  });
  return recommendations;
}

async function openRecommendation(plotId) {
  await store.update((s) => {
    s.recClicks.push({ plotId, clickedAt: Date.now(), secondsAtClick: s.plays[plotId]?.seconds ?? 0 });
  });
  await chrome.tabs.create({ url: plotUrl(plotId) });
}

// ── 말 걸기 ─────────────────────────────────────────

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === NUDGE_ALARM) checkNudge();
});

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
  for (let tries = 0; tries < 5; tries++) {
    plotId = pickNudge(store.resolvedPlays(state), state.nudges, now, {
      ignoreCooldown: preview,
      exclude,
    });
    if (!plotId) return null;
    plot = await ensureVoice(await ensurePlot(plotId));
    if (matchesGender(plot, gender)) break;
    exclude.add(plotId);
    plotId = null;
  }
  if (!plotId) return null;

  const sentAt = Date.now();
  await store.update((s) => {
    s.nudges.push({ plotId, sentAt, preview });
  });

  const days = daysSince(state.plays[plotId].lastAt, sentAt);
  const text = nudgeMessage(plot, days, sentAt);
  await chrome.notifications.create(`nudge:${plotId}:${sentAt}`, {
    type: 'basic',
    iconUrl: await notificationIcon(plot.characterImageUrl || plot.imageUrl),
    title: text.title,
    message: text.message,
    contextMessage: text.context,
    priority: 1,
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
