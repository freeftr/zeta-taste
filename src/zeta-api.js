// 제타 웹이 쓰는 API 중 로그인 없이 열리는 것만 부른다. 제타 API 호출은 이 파일에만 둔다.
// 공식 공개 API 가 아니라서 응답 모양이 바뀌면 여기만 고치면 된다.

import { cleanTags, normalizeTag } from './taste.js';

const API = 'https://api.zeta-ai.io';
const WEB = 'https://zeta-ai.io/ko';

export const plotUrl = (plotId) => `${WEB}/plots/${plotId}/profile`;
export const roomUrl = (roomId) => `${WEB}/rooms/${roomId}`;

async function get(path) {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`제타 API ${res.status}: ${path}`);
  return res.json();
}

// 상세 조회와 검색 결과의 모양이 조금 달라서 하나로 맞춘다.
export function normalizePlot(plot) {
  const creator = plot.creator ?? {};
  return {
    id: plot.id,
    name: plot.name,
    characterName: plot.firstCharacterName ?? plot.characters?.[0]?.name ?? plot.name,
    imageUrl: plot.imageUrl,
    tags: cleanTags(plot.hashtags, [creator.nickname, creator.username].filter(Boolean)),
    // 한 줄 소개는 대부분 캐릭터가 직접 하는 대사라 말 걸기 문구로 쓴다.
    line: plot.shortDescription ?? '',
    interactionCount: plot.interactionCount ?? 0,
    fetchedAt: Date.now(),
  };
}

export async function getPlot(plotId) {
  return normalizePlot(await get(`/v1/plots/${plotId}`));
}

export async function searchByTag(tag) {
  const keyword = encodeURIComponent(`#${normalizeTag(tag)}`);
  const body = await get(`/v2/plots/search?keyword=${keyword}`);
  return (body.items ?? []).filter((item) => item.plot).map((item) => normalizePlot(item.plot));
}

// 이 태그가 붙은 제타 전체 작품 수. 흔한 태그를 깎는 데 쓴다.
export async function getTagCount(tag) {
  const keyword = encodeURIComponent(`#${normalizeTag(tag)}`);
  const body = await get(`/v2/plots/search/plot-count?keyword=${keyword}`);
  return body.count ?? 0;
}
