// 취향 통계 서버의 요청 처리. 저장소(db)를 넘겨받아 쓰므로 AWS 없이 테스트할 수 있다.
// 실제 저장소는 stats-dynamo.js 에 있다.
//
// 1. 입력을 검사한다. 정해진 칸 밖의 값은 거절한다.
// 2. 하루 한도를 확인한다. 한 곳에서 프로필을 마구 올려 집계를 흔들지 못하게 한다.
// 3. 프로필을 바꾸면서 집계에 그 차이만 더한다. 둘은 한 번에 함께 적용된다.
// 4. 집계에서 내려줄 값을 골라 돌려준다.

import { RequestSchema, STALE_DAYS, cohortView, deltas, sameProfile } from './stats.js';

const DAILY_PUT_PER_IP = Number(process.env.DAILY_PUT_PER_IP ?? 30);
const DAILY_GET_PER_IP = Number(process.env.DAILY_GET_PER_IP ?? 300);

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * @param db {
 *   getProfile(clientId)                      → { tags, plots, updatedAt } | null
 *   apply({ clientId, prev, next, changes })  → 프로필과 집계를 한 번에 바꾼다. 그사이 프로필이 바뀌었으면 Conflict 를 던진다
 *   read(tags)                                → { total, perTag }
 *   take(counter, limit)                      → 하루 한도 안이면 true
 *   staleProfiles(before)                     → [{ clientId, tags, plots, updatedAt }]
 * }
 */
export function makeHandler(db, { now = () => Date.now() } = {}) {
  const view = async (tags) => {
    const { total, perTag } = await db.read(tags);
    return cohortView(tags, total, perTag);
  };

  async function put(input) {
    const prev = await db.getProfile(input.clientId);
    const next = { tags: input.tags, plots: input.plots.map((p) => ({ id: p.id.toLowerCase(), level: p.level })), updatedAt: now() };
    // 내용이 같아도 갱신 시각은 새로 적는다. 아직 쓰고 있는 설치라는 표시다. 집계는 건드리지 않는다.
    const changes = sameProfile(prev, next) ? [] : deltas(prev, next);
    await db.apply({ clientId: input.clientId, prev, next, changes });
    return json(200, await view(input.tags));
  }

  async function remove(clientId) {
    const prev = await db.getProfile(clientId);
    if (prev) await db.apply({ clientId, prev, next: null, changes: deltas(prev, null) });
    return json(200, { deleted: Boolean(prev) });
  }

  // 오래 갱신이 없는 설치를 치운다. 하루에 한 번 예약된 호출로 돈다.
  async function sweep() {
    const stale = await db.staleProfiles(now() - STALE_DAYS * 86_400_000);
    let removed = 0;
    for (const { clientId, ...prev } of stale) {
      try {
        await db.apply({ clientId, prev, next: null, changes: deltas(prev, null) });
        removed += 1;
      } catch (error) {
        // 그사이 다시 올린 설치는 건너뛴다.
        if (error?.name !== 'Conflict') throw error;
      }
    }
    return { removed };
  }

  return async function handler(event) {
    if (event?.['detail-type'] === 'Scheduled Event') return sweep();

    if (event.requestContext?.http?.method !== 'POST') return json(405, { error: 'method' });
    let input;
    try {
      input = RequestSchema.parse(JSON.parse(event.body ?? ''));
    } catch {
      return json(400, { error: 'invalid' });
    }

    const ip = event.requestContext.http.sourceIp ?? 'unknown';
    const allowed = input.action === 'get' ? await db.take(`get#${ip}`, DAILY_GET_PER_IP) : await db.take(`put#${ip}`, DAILY_PUT_PER_IP);
    if (!allowed) return json(429, { error: 'limit' });

    try {
      if (input.action === 'put') return await put(input);
      if (input.action === 'delete') return await remove(input.clientId);
      return json(200, await view(input.tags));
    } catch (error) {
      // 같은 설치의 요청 둘이 겹쳤다. 확장은 다음 차례에 다시 올린다.
      if (error?.name === 'Conflict') return json(409, { error: 'busy' });
      console.error('stats failed', error?.name ?? '', error?.message ?? error);
      return json(500, { error: 'server' });
    }
  };
}
