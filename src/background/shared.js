// 서비스 워커의 여러 모듈이 함께 쓰는 값과 작은 도우미.

import { plotUrl, roomUrl } from '../platform/zeta-api.js';

export const DAY = 24 * 60 * 60 * 1000;
// 알림과 추천 클릭 기록은 최근 것만 남긴다.
export const MAX_HISTORY = 300;
// 작품, 대화방, 계정 ID 는 모두 UUID 다.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// 제타 화면. 대화는 frame.pingpong.ai 의 iframe 안에서 열린다.
export const ZETA_PAGE = /^https:\/\/(zeta-ai\.io|frame\.pingpong\.ai)\//;
// 대화방 주소. 언어 경로(/ko, /en)가 달라도 같은 방이다.
const ROOM_URL = /^https:\/\/zeta-ai\.io\/[a-z-]+\/rooms\/([0-9a-f-]{36})/i;
// 후보가 지워졌거나 정보를 못 받았으면 다음 후보로 넘어간다. 이만큼까지 시도한다.
export const MAX_PICK_TRIES = 8;

export const roomIdOfUrl = (url) => url?.match(ROOM_URL)?.[1]?.toLowerCase() ?? null;
export const roomIdOf = (tab) => roomIdOfUrl(tab?.url);

// 하던 작품으로 돌아가는 주소. 대화방을 알면 대화방으로, 모르면 작품 소개로 간다.
// 사이드 패널, 알림, 캐릭터 버튼이 모두 이 규칙을 따른다.
export const playUrl = (plotId, play) => (play?.roomId ? roomUrl(play.roomId) : plotUrl(plotId));

// 바이트를 base64 글자로 바꾼다. 한꺼번에 넘기면 인자 수 한도를 넘으니 32KB 씩 끊어 바꾼다.
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// 정해 둔 시간 안에 끝나지 않으면 fallback 으로 넘어간다.
export const withTimeout = (promise, ms, fallback) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
