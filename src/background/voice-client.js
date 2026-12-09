// 문구 서버에 캐릭터 말투 문구를 부탁하고 작품 정보에 붙여 둔다.
// 서버가 없거나 실패하면 그대로 두고, 화면과 알림은 템플릿 문구로 나간다.

import * as store from '../platform/store.js';
import { followRequest, VOICE_SERVER_URL, VOICE_VERSION, voiceRequest } from '../core/voice.js';
import { DAY } from './shared.js';

const VOICE_CACHE_MS = 30 * DAY;
const VOICE_TIMEOUT_MS = 15_000;
// 서버가 실패한 작품은 한 시간 동안 다시 묻지 않는다. 시간이 15초마다 쌓일 때마다 서버를 부르지 않게 한다.
// 실패 시각은 저장소에 남긴다. 메모리에만 두면 서비스 워커가 다시 뜰 때마다 풀린다.
const VOICE_RETRY_MS = 60 * 60 * 1000;
// 서버가 "이 작품으로는 문구를 못 만든다"(422)고 한 작품은 이틀 뒤 다시 묻는다. 서버는 그 판단을 하루만 기억한다.
const VOICE_UNAVAILABLE_MS = 2 * DAY;

const voiceInFlight = new Set();

async function clientId() {
  return store.update((s) => (s.clientId ??= crypto.randomUUID()));
}

// 문구 서버에 부탁한다. 응답을 그대로 돌려주니 상태 코드는 부른 쪽이 본다.
function postVoice(body) {
  return fetch(VOICE_SERVER_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
  });
}

// 옛 방식(VOICE_VERSION 이 다른)으로 만든 문구는 쓰지 않는다. 문구를 떼고 넘기면 템플릿 문구로 나간다.
// 서버가 실패하면 ensureVoice 가 옛 문구가 붙은 작품을 그대로 돌려주므로, 문구를 쓰는 곳은 이것을 거친다.
export const usableVoice = (plot) => (plot?.voice?.v === VOICE_VERSION ? plot : { ...plot, voice: undefined });

// 작품에 말투 문구가 없거나 오래됐으면 새로 받아 붙인다. 문구가 붙은(또는 그대로인) 작품을 돌려준다.
export async function ensureVoice(plot) {
  if (!VOICE_SERVER_URL || !plot || plot.gone) return plot;
  const now = Date.now();
  const ttl = plot.voice?.unavailable ? VOICE_UNAVAILABLE_MS : VOICE_CACHE_MS;
  if (plot.voice?.v === VOICE_VERSION && now - plot.voice.fetchedAt < ttl) return plot;
  if (now - (plot.voiceFailedAt ?? 0) < VOICE_RETRY_MS) return plot;
  if (voiceInFlight.has(plot.id)) return plot;
  voiceInFlight.add(plot.id);

  let voice = null;
  try {
    const res = await postVoice(voiceRequest(await clientId(), plot));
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

// 마지막 대사에서 이어지는 한 줄을 문구 서버에 부탁한다. 실패하면 null.
export async function followLine(plot, speaker, lastLine, days) {
  if (!VOICE_SERVER_URL) return null;
  try {
    const res = await postVoice(followRequest(await clientId(), plot, speaker, lastLine, days));
    if (!res.ok) return null;
    const { line } = await res.json();
    return typeof line === 'string' && line.trim() ? line.trim() : null;
  } catch {
    return null;
  }
}
