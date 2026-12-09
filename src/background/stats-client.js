// 취향 통계 서버에 내 프로필을 올리고, 같은 태그를 즐겨 보는 사람들의 집계를 받아 둔다.
// 참여를 켠 사람만 올린다. 끄면 서버의 프로필을 지운다. 서버가 없거나 실패하면 화면에 그 칸만 비어 보인다.
//
// 서버는 프로필을 설치마다 하나만 둔다. 그래서 "무엇을 언제 올렸는지"는 계정 기록이 아니라 브라우저에 하나만 적는다.
// 받아 둔 집계는 계정마다 태그가 다르니 계정 기록(state.stats)에 둔다.

import * as store from '../platform/store.js';
import { STATS_SERVER_URL, cohortStale, profileKey, statsProfile, tagsKey, uploadDue } from '../core/stats.js';
import { ensurePlot } from './plots.js';

const STATS_TIMEOUT_MS = 10_000;

function post(body) {
  return fetch(STATS_SERVER_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STATS_TIMEOUT_MS),
  });
}

// 서버의 프로필을 지운다. 실패하면 올린 기록을 남겨 두어 다음 차례에 다시 지운다.
async function leave(sent) {
  if (!sent) return;
  try {
    const res = await post({ action: 'delete', clientId: await store.installId() });
    if (res.ok) await store.saveStatsSent(null);
  } catch {
    // 다음 차례(한 시간마다)에 다시 시도한다.
  }
}

async function run() {
  if (!STATS_SERVER_URL) return null;
  const { shareStats } = await store.loadSettings();
  const sent = await store.loadStatsSent();
  const state = await store.load();
  const profile = shareStats ? statsProfile(store.resolvedPlays(state), state.plots, store.tagCountMap(state)) : null;

  // 참여를 껐거나, 기록을 지워 올릴 것이 없으면 서버의 프로필도 지운다.
  if (!profile) {
    await leave(sent);
    if (state.stats) await store.update((s) => void (s.stats = null));
    return null;
  }

  const now = Date.now();
  const key = profileKey(profile);
  const forTags = tagsKey(profile);
  const upload = uploadDue(sent, key, now);
  if (!upload && !cohortStale(state.stats, forTags, now)) return state.stats.cohort;

  let cohort = null;
  try {
    // 올릴 때는 답으로 집계가 함께 온다. 올릴 때가 아니면 집계만 읽는다.
    const body = upload ? { action: 'put', clientId: await store.installId(), ...profile } : { action: 'get', tags: profile.tags };
    const res = await post(body);
    if (res.ok) cohort = await res.json();
  } catch {
    // 아래에서 실패로 적는다.
  }
  if (cohort && upload) await store.saveStatsSent({ key, at: now });
  // 목록에 그릴 작품의 이름과 사진을 받아 둔다.
  if (cohort?.ready) await Promise.all(cohort.plots.map((p) => ensurePlot(p.id)));
  await store.update((s) => {
    // 받는 사이 기록 지우기를 했으면 저장하지 않는다.
    if (s.epoch !== state.epoch) return;
    s.stats = cohort ? { cohort, cohortFor: forTags, checkedAt: now, failed: false } : { ...s.stats, checkedAt: now, failed: true };
  });
  return cohort;
}

// 동시에 여러 곳에서 불러도 서버에는 한 번만 간다.
let inFlight = null;
export function syncStats() {
  inFlight ??= run().finally(() => (inFlight = null));
  return inFlight;
}
