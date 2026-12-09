// 시간 기록. 제타 대화방을 실제로 보고 있는 시간을 작품마다 쌓고, 대화방과 작품을 짝짓는다.

import * as store from '../platform/store.js';
import { isWatching } from '../core/activity.js';
import { markChatSeen } from './chat-watch.js';
import { ensurePlot } from './plots.js';
import { ensureVoice } from './voice-client.js';
import { DAY, UUID } from './shared.js';

// 탭마다 대화 iframe 에서 마지막으로 움직임이 있었던 시각.
// 서비스 워커가 잠들면 비지만, 다음 움직임이 오면 다시 찬다.
const frameActivity = new Map();

export function markFrameActivity(sender) {
  if (sender.tab?.id == null || !sender.tab.url?.startsWith('https://zeta-ai.io/')) return;
  frameActivity.set(sender.tab.id, Date.now());
}

export async function recordTick({ seconds, roomId, activeAt }, sender) {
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
  // 대화방을 보고 있으니 지금까지 온 말은 본 것이다. 시간을 먼저 적어야 처음 들어간 대화방에도 마지막 말을 남길 기록이 있다.
  if (roomId) await markChatSeen(sender.tab);
  if (plotId) await prepare(plotId);
}

// 시간이 쌓인 작품은 작품 정보와 말투 문구를 미리 받아 둔다.
async function prepare(plotId) {
  const plot = await ensurePlot(plotId);
  if (plot && !plot.gone) await ensureVoice(plot);
}

// 대화 목록이나 작품 소개 페이지에서 알게 된 "대화방 → 작품" 짝을 저장한다.
// source 가 'nav'(작품 소개에서 대화방으로 넘어옴)면 이미 짝이 있는 대화방은 덮어쓰지 않는다.
// 다른 작품 소개를 보다가 뒤로 가기로 대화방에 돌아온 경우에도 같은 신호가 오기 때문이다.
// 대화 목록('list')에서 본 짝은 화면에 그려진 사실이라 덮어쓴다.
export async function linkRooms(pairs = [], source = 'list') {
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
    // 옛 버전이 남긴 미리보기 기록은 빼고 센다.
    if (!n.preview && !n.returnedAt && now - n.sentAt < DAY) n.returnedAt = now;
  }
}
