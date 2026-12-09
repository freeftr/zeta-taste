// 테스트와 로컬 실행에 쓰는 메모리 저장소. stats-dynamo.js 의 db 와 같은 약속을 지킨다.
export function memoryDb() {
  const profiles = new Map();
  const counters = new Map();
  const quotas = new Map();
  return {
    profiles,
    counters,
    async getProfile(clientId) {
      return profiles.get(clientId.toLowerCase()) ?? null;
    },
    async apply({ clientId, prev, next, changes }) {
      const id = clientId.toLowerCase();
      const current = profiles.get(id) ?? null;
      if ((current?.updatedAt ?? null) !== (prev?.updatedAt ?? null)) throw Object.assign(new Error('profile changed'), { name: 'Conflict' });
      if (next) profiles.set(id, next);
      else profiles.delete(id);
      for (const { pk, sk, n, score } of changes) {
        const key = `${pk}|${sk}`;
        const item = counters.get(key) ?? { n: 0, score: 0 };
        counters.set(key, { n: item.n + n, score: item.score + score });
      }
    },
    async read(tags) {
      const perTag = {};
      for (const t of tags) {
        const plots = [];
        for (const [key, item] of counters) {
          if (key.startsWith(`tag#${t}|plot#`)) plots.push({ id: key.split('|plot#')[1], ...item });
        }
        perTag[t] = { count: counters.get(`tag#${t}|count`)?.n ?? 0, plots };
      }
      return { total: counters.get('total|total')?.n ?? 0, perTag };
    },
    async take(counter, limit) {
      const used = quotas.get(counter) ?? 0;
      if (used >= limit) return false;
      quotas.set(counter, used + 1);
      return true;
    },
    async staleProfiles(before) {
      return [...profiles].filter(([, p]) => p.updatedAt < before).map(([clientId, p]) => ({ clientId, ...p }));
    },
  };
}
