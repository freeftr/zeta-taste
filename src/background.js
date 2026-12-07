// 서비스 워커. 시간 기록, 작품 정보 캐시, 추천 계산, 말 걸기 알림을 맡는다.

import * as store from './store.js';
import { countByTags, getPlot, getTagCount, plotUrl, roomUrl, searchByTags } from './zeta-api.js';
import { computeTaste } from './taste.js';
import { buildQueries, fetchSize, QUERY_TAGS, rankCandidates, TARGET_CANDIDATES } from './recommend.js';
import { daysSince, nudgeMessage, pickNudge } from './nudge.js';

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
  tick: (msg) => recordTick(msg),
  'get-recommendations': (msg) => getRecommendations(msg.force),
  'nudge-preview': () => checkNudge({ preview: true }),
  'open-recommendation': (msg) => openRecommendation(msg.plotId),
  'update-settings': (msg) => store.update((s) => Object.assign(s.settings, msg.settings)),
  reset: () => store.reset(),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve(handler(msg))
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: String(error?.message ?? error) }));
  return true; // 비동기 응답
});

// ── 시간 기록 ────────────────────────────────────────

async function recordTick({ seconds, roomId, plotHint }) {
  const now = Date.now();
  const plotId = await store.update((s) => {
    s.lastSeenAt = now;
    markReturned(s, now);
    if (!roomId) return null;

    if (plotHint && !s.rooms[roomId]) {
      s.rooms[roomId] = plotHint;
      mergeRoomInto(s, roomId, plotHint);
    }
    const resolved = s.rooms[roomId] ?? null;
    const key = resolved ?? `room:${roomId}`;
    const play = (s.plays[key] ??= { seconds: 0, firstAt: now, lastAt: now, roomId });
    play.seconds += seconds;
    play.lastAt = now;
    play.roomId = roomId;
    return resolved;
  });
  if (plotId) await ensurePlot(plotId);
}

// 작품을 찾기 전에 쌓인 시간을 작품 쪽으로 옮긴다.
function mergeRoomInto(s, roomId, plotId) {
  const pending = s.plays[`room:${roomId}`];
  if (!pending) return;
  const play = (s.plays[plotId] ??= { seconds: 0, firstAt: pending.firstAt, lastAt: pending.lastAt });
  play.seconds += pending.seconds;
  play.firstAt = Math.min(play.firstAt, pending.firstAt);
  play.lastAt = Math.max(play.lastAt, pending.lastAt);
  delete s.plays[`room:${roomId}`];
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
  if (plots[plotId] && Date.now() - plots[plotId].fetchedAt < PLOT_CACHE_MS) return plots[plotId];
  const plot = await getPlot(plotId);
  await store.update((s) => {
    s.plots[plotId] = plot;
  });
  await ensureTagCounts(plot.tags);
  return plot;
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
  if (!force && cached?.tasteKey === tasteKey && Date.now() - cached.at < RECOMMEND_CACHE_MS) {
    return cached;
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

  const items = rankCandidates([...pool.values()], taste, [...played]);
  const recommendations = { at: Date.now(), tasteKey, searches, items };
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
    if (!state.settings.nudgeEnabled) return null;
    if (now - state.lastSeenAt < ACTIVE_NOW_MS) return null;
  }

  const plotId = pickNudge(store.resolvedPlays(state), state.nudges, now, {
    idleDays: state.settings.idleDays,
    ignoreCooldown: preview,
  });
  if (!plotId) return null;

  const plot = await ensurePlot(plotId);
  const sentAt = Date.now();
  await store.update((s) => {
    s.nudges.push({ plotId, sentAt, preview });
  });

  const days = daysSince(state.plays[plotId].lastAt, sentAt);
  const text = nudgeMessage(plot, days, sentAt, { discreet: state.settings.discreet });
  await chrome.notifications.create(`nudge:${plotId}:${sentAt}`, {
    type: 'basic',
    iconUrl: text.showCharacter ? await notificationIcon(plot.imageUrl) : chrome.runtime.getURL('icons/icon128.png'),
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
