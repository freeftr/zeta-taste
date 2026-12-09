// 미접속 알림. 제타에 안 들어온 지 2, 4, 7, 14일째에 마지막에 하던 대화방의 캐릭터가 알림을 보낸다.
// 그 대화에서 캐릭터가 마지막으로 한 말을 알고 있으면, 그 말에서 이어지는 한 줄을 서버가 캐릭터 말투로 쓴다.

import * as store from '../platform/store.js';
import { daysSince, nudgeMessage, nudgeStage, recentPlays } from '../core/nudge.js';
import { ensurePlot } from './plots.js';
import { ensureVoice, followLine, usableVoice } from './voice-client.js';
import { MAX_HISTORY, MAX_PICK_TRIES, playUrl, toBase64 } from './shared.js';

const FALLBACK_ICON = 'icons/icon128.png';

export async function checkNudge() {
  // 설정에서 캐릭터 팝업과 알림을 껐으면 보내지 않는다.
  if (!(await store.loadSettings()).enabled) return null;
  const state = await store.load();
  const now = Date.now();
  const stage = nudgeStage(state.lastSeenAt, state.nudges, now);
  if (!stage) return null;

  const picked = await pickNudgePlot(state);
  if (!picked) return null;
  const { plotId, plot } = picked;

  const days = daysSince(state.lastSeenAt, now);
  const { title, message, face } = await composeNudge(plot, state.plays[plotId].lastLine, days, now);

  const options = { type: 'basic', title, message, contextMessage: plot.name, priority: 1 };
  const sentAt = Date.now();
  const id = `nudge:${plotId}:${sentAt}`;
  try {
    await chrome.notifications.create(id, { ...options, iconUrl: await notificationIcon(face || plot.characterImageUrl || plot.imageUrl) });
  } catch (error) {
    // 캐릭터 사진을 알림 아이콘으로 쓰지 못하면 확장 아이콘으로 다시 보낸다.
    console.warn('캐릭터 사진으로 알림 생성 실패, 확장 아이콘으로 다시 보냄', error?.message ?? error);
    await chrome.notifications.create(id, { ...options, iconUrl: chrome.runtime.getURL(FALLBACK_ICON) });
  }
  // 알림이 실제로 만들어진 뒤에만 기록한다.
  await store.update((s) => {
    s.nudges = [...s.nudges, { plotId, sentAt, stage }].slice(-MAX_HISTORY);
  });
  return plotId;
}

// 최근에 하던 작품부터 보며, 지워졌거나 정보를 못 받은 작품은 건너뛰고 그 전에 하던 작품으로 넘어간다.
async function pickNudgePlot(state) {
  for (const plotId of recentPlays(store.resolvedPlays(state)).slice(0, MAX_PICK_TRIES)) {
    const plot = await ensurePlot(plotId);
    if (plot?.characterName && !plot.gone) return { plotId, plot };
  }
  return null;
}

// 누가 무슨 말을 할지 정한다.
// 마지막 대사를 알면 서버가 그 말에서 이어 쓴다. 대사를 모르거나 서버가 실패하면 캐릭터 말투로 미리 받아 둔 문구를 쓴다.
// 마지막 대사를 그대로 인용하지는 않는다. 알림은 남이 볼 수 있는 화면에 뜨는데, 대화에서 나온 말은 서버의 거르기를 거치지 않았다.
async function composeNudge(plot, last, days, now) {
  // 등장인물이 여럿인 작품에서는 마지막에 말한 캐릭터가 알림을 보낸다.
  const speaker = (last?.name && plot.characters?.find((c) => c.name === last.name)) || {
    name: plot.characterName,
    imageUrl: plot.characterImageUrl,
    about: plot.characterAbout,
  };
  const followed = last?.text ? await followLine(plot, speaker, last.text, days) : null;
  if (followed) return { title: speaker.name, message: followed, face: speaker.imageUrl };
  // 미리 받아 둔 문구는 작품의 첫 캐릭터 말투다. 얼굴과 이름도 그 캐릭터로 맞춘다.
  const { message } = nudgeMessage(usableVoice(await ensureVoice(plot)), days, now);
  return { title: plot.characterName, message, face: plot.characterImageUrl };
}

// 알림 아이콘은 확장 안의 파일이나 data URL 만 받는다.
async function notificationIcon(imageUrl) {
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) throw new Error(String(res.status));
    return `data:${res.headers.get('content-type') ?? 'image/png'};base64,${toBase64(await res.arrayBuffer())}`;
  } catch {
    return chrome.runtime.getURL(FALLBACK_ICON);
  }
}

// 알림을 누르면 누른 시각을 적고 하다가 만 대화방으로 바로 돌아간다.
export async function onNudgeClicked(notificationId) {
  const [kind, plotId, sentAt] = notificationId.split(':');
  if (kind !== 'nudge') return;
  chrome.notifications.clear(notificationId);

  const state = await store.update((s) => {
    const nudge = s.nudges.find((n) => n.plotId === plotId && n.sentAt === Number(sentAt));
    if (nudge) nudge.clickedAt = Date.now();
    return s;
  });
  await chrome.tabs.create({ url: playUrl(plotId, state.plays[plotId]) });
}
