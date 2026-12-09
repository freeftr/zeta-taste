// 작품 정보와 태그별 작품 수를 제타에서 받아 캐시한다.

import * as store from '../platform/store.js';
import { getPlot, getTagCount, isGone } from '../platform/zeta-api.js';
import { DAY } from './shared.js';

const PLOT_CACHE_MS = 7 * DAY;
const TAG_COUNT_CACHE_MS = 30 * DAY;
// 지워졌거나 비공개가 된 작품은 하루 동안, 잠깐 실패한 작품은 10분 동안 다시 묻지 않는다.
const GONE_RETRY_MS = DAY;
const PLOT_RETRY_MS = 10 * 60 * 1000;
// 대화한 적 없는 작품의 정보(추천 카드용으로 받은 것)는 이만큼 지나면 지운다.
const UNPLAYED_PLOT_TTL_MS = 30 * DAY;

const plotFailedAt = new Map();
const plotInFlight = new Map();

/**
 * 작품 정보를 캐시에서 주거나 새로 받는다. 던지지 않는다.
 * @returns 작품 정보. 지워진 작품은 { gone: true } 가 붙는다. 한 번도 못 받았으면 null.
 */
export function ensurePlot(plotId) {
  // 같은 작품을 동시에 여러 곳에서 찾아도 요청은 한 번만 보낸다.
  if (!plotInFlight.has(plotId)) {
    plotInFlight.set(plotId, loadPlot(plotId).finally(() => plotInFlight.delete(plotId)));
  }
  return plotInFlight.get(plotId);
}

// 첫 장면이나 캐릭터 사진이 없는 옛 캐시는 다시 받는다.
const isComplete = (plot) =>
  plot?.intro !== undefined && plot?.characterImageUrl !== undefined && plot?.characterAbout !== undefined && plot?.characters !== undefined;

async function loadPlot(plotId) {
  const { plots, epoch } = await store.load();
  const cached = plots[plotId] ?? null;
  const now = Date.now();
  if (cached?.gone) {
    if (now - cached.fetchedAt < GONE_RETRY_MS) return cached;
  } else if (isComplete(cached) && now - cached.fetchedAt < PLOT_CACHE_MS) {
    return cached;
  }
  if (now - (plotFailedAt.get(plotId) ?? 0) < PLOT_RETRY_MS) return cached;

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

// 저장소가 끝없이 커지지 않게 대화한 적 없는 작품의 오래된 정보를 지운다.
export async function pruneCache() {
  const now = Date.now();
  await store.update((s) => {
    for (const [id, plot] of Object.entries(s.plots)) {
      if (!s.plays[id] && now - (plot.fetchedAt ?? 0) > UNPLAYED_PLOT_TTL_MS) delete s.plots[id];
    }
  });
}
