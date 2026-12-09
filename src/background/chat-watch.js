// 대화방의 마지막 말과 새 답장.
// 제타 대화방이 탭으로 열려 있으면 그 대화에서 마지막으로 나온 말을 캐릭터 팝업에 보여 준다.
// 그 말이 사용자가 대화방을 떠난 뒤에 온 것이면 새 답장으로 보고, 얼굴 옆에 말풍선과 1 을 띄운다.
//
// 대화 글자는 대화방 탭의 콘텐츠 스크립트에 물어서 받는다.
// "어디까지 봤는지"는 브라우저를 끄면 사라지는 저장소(chrome.storage.session)에 대화방마다 하나씩 둔다.
// 디스크에 남기는 것은 작품마다 캐릭터가 마지막으로 한 말 한 줄뿐이고, 오래 안 들어왔을 때 알림을 이어 쓰는 데만 쓴다.

import * as store from '../platform/store.js';
import { emptyCards } from '../core/card.js';
import { LAST_LINE_MAX } from '../core/voice.js';
import { roomIdOf, withTimeout } from './shared.js';

const SEEN_KEY = 'chatSeen';
const LAST_MESSAGE_WAIT_MS = 800;
// 콘텐츠 스크립트가 이름표로 읽는 캐릭터 이름의 최대 길이. 더 길면 이름표가 아니다.
const SPEAKER_NAME_MAX = 20;

// 캐릭터 팝업들이 다시 묻도록 신호를 준다.
export const pingDocks = () => chrome.storage.local.set({ dockPing: Date.now() });

// 대화방 탭에 마지막 말을 묻는다. 확장을 새로 고친 뒤 새로 고치지 않은 탭은 답하지 못해 null 이 된다.
async function askLastMessage(tab) {
  const found = await withTimeout(chrome.tabs.sendMessage(tab.id, { type: 'last-message' }).catch(() => null), LAST_MESSAGE_WAIT_MS, null);
  if (!found?.text) return null;
  return { text: String(found.text).slice(0, LAST_LINE_MAX), name: String(found.name ?? '').slice(0, SPEAKER_NAME_MAX) };
}

// 이 대화방이 탭으로 열려 있으면 마지막 말을 가져온다. 같은 대화방이 여러 탭이면 가장 최근에 본 탭을 쓴다.
export async function lastChatInRoom(roomId) {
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
export function markChatSeen(tab) {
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
  const newlySeen = seen[roomId] !== found.text;
  if (newlySeen) await chrome.storage.session.set({ [SEEN_KEY]: { ...seen, [roomId]: found.text } });
  // "본 말"과 따로 본다. 대화방이 아직 작품과 짝지어지지 않았을 때 본 말은 저장할 곳이 없어서, 짝이 생긴 뒤에 남긴다.
  const saved = await store.update((s) => {
    const plotId = s.rooms[roomId];
    const play = s.plays[plotId];
    if (!play || play.lastLine?.text === found.text) return false;
    // 오래 안 들어왔을 때 보낼 알림을 이 말에서 이어 쓰려고, 작품마다 마지막 대사 한 줄만 남겨 둔다.
    play.lastLine = { name: found.name, text: found.text, at: Date.now() };
    // 대화방에서 직접 읽었으니 캐릭터 팝업의 1 도 지운다.
    s.cards = { ...emptyCards(), ...s.cards, dockRead: { plotId, at: Date.now() } };
    return true;
  });
  if (newlySeen || saved) await pingDocks();
}

// 이 대화방에서 마지막으로 "본" 말. 본 적이 없으면 undefined.
export async function seenChat(roomId) {
  const { [SEEN_KEY]: seen = {} } = await chrome.storage.session.get(SEEN_KEY);
  return seen[roomId];
}

// 기록을 지울 때 "어디까지 봤는지"도 지운다. 남아 있으면 같은 말이라 마지막 대사를 다시 적지 않는다.
export const forgetSeenChats = () => chrome.storage.session.remove(SEEN_KEY);

// 대화 iframe 이 새 답장을 알아챘다. 글자는 받아 두지 않고, 팝업들이 바로 다시 묻게만 한다.
export async function recordReply(_msg, sender) {
  if (roomIdOf(sender.tab)) await pingDocks();
}

// 같은 말에는 같은 번호를 준다. 팝업이 새 답장인지 가릴 때 쓴다.
export function textId(text) {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) | 0;
  return Math.abs(hash) + 1;
}
