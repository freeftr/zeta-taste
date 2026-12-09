// 추천. 취향 태그로 제타를 검색해 후보를 모으고, 점수를 매겨 보여 줄 작품을 고른다.

import * as store from '../platform/store.js';
import { countByTags, plotUrl, searchByTags, searchPage } from '../platform/zeta-api.js';
import { computeTaste } from '../core/taste.js';
import {
  buildQueries,
  buildRefillQueries,
  fetchSize,
  pickVariety,
  pruneShown,
  queryKey,
  rankCandidates,
  REFILL_BELOW,
  SHOW_COUNT,
  TARGET_CANDIDATES,
  tasteKeyOf,
} from '../core/recommend.js';
import { MAX_HISTORY, playUrl, UUID } from './shared.js';

const RECOMMEND_CACHE_MS = 6 * 60 * 60 * 1000;
// 저장소가 너무 커지지 않게 남은 후보는 이만큼까지만 둔다.
const POOL_MAX = 200;

// 추천 계산은 제타 검색을 여러 번 부른다. 사이드 패널과 카드가 동시에 요청해도 한 번만 돌게 한다.
let recommendInFlight = null;

// 계정이 바뀌거나 기록을 지우면 앞 기록으로 하던 계산을 이어 쓰지 않는다.
export function cancelRecommendations() {
  recommendInFlight = null;
}

export function getRecommendations(force = false) {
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
  // 제타 요청이 실패한 횟수. 실패가 있으면 좁은 조합 검색을 다음에 다시 하고, 후보가 없을 때는 오류로 본다.
  let failed = 0;
  const attempt = async (request) => {
    try {
      return await request();
    } catch {
      failed++;
      return null;
    }
  };

  // 처음에는 좁은 조합부터 검색해 취향이 가장 잘 맞는 후보를 모은다.
  if (!cached?.narrowDone) {
    for (const tags of buildQueries(tasteTags)) {
      if (pool.size >= TARGET_CANDIDATES) break;
      const count = await attempt(() => countByTags(tags));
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
    pool: ranked.filter((p) => !shownIds.has(p.id)).slice(0, POOL_MAX),
  };
  await store.update((s) => {
    // 계산하는 사이 기록 지우기를 했으면 옛 기록으로 만든 결과를 저장하지 않는다.
    if (s.epoch !== state.epoch) return;
    s.recommendations = recommendations;
    s.shownAt = shownAt;
  });
  return recommendations;
}

// 추천 작품을 누른 기록. 누를 때까지 그 작품에 쌓인 시간도 함께 적어 추천 전환율을 본다.
export function pushRecClick(s, plotId, clickedAt) {
  s.recClicks = [...s.recClicks, { plotId, clickedAt, secondsAtClick: s.plays[plotId]?.seconds ?? 0 }].slice(-MAX_HISTORY);
}

export async function openRecommendation(plotId) {
  await store.update((s) => pushRecClick(s, plotId, Date.now()));
  await chrome.tabs.create({ url: plotUrl(plotId) });
}

export async function openPlay(plotId) {
  if (!UUID.test(String(plotId))) return false;
  const state = await store.load();
  await chrome.tabs.create({ url: playUrl(plotId, state.plays[plotId]) });
  return true;
}
