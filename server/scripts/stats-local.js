// 취향 통계 서버를 내 컴퓨터에서 띄운다. 저장소는 메모리라 끄면 사라진다.
// 배포하지 않고 확장을 시험할 때 쓴다. 확장의 STATS_SERVER_URL(src/core/stats.js)을 이 주소로 바꾸면 된다.
//
//   npm run stats:local            → http://localhost:8787/
//   GET /debug                     → 지금 저장된 프로필과 집계, 받은 요청(시험용)

import http from 'node:http';
import { makeHandler } from '../src/stats-handler.js';
import { memoryDb } from '../tests/memory-db.js';

const PORT = Number(process.env.PORT ?? 8787);
const db = memoryDb();
const handler = makeHandler(db);
const requests = [];

http
  .createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'GET' && req.url === '/debug') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ profiles: Object.fromEntries(db.profiles), counters: Object.fromEntries(db.counters), requests }));
      return;
    }
    if (body) requests.push(body);
    const out = await handler({ requestContext: { http: { method: req.method, sourceIp: req.headers['x-test-ip'] ?? req.socket.remoteAddress } }, body });
    res.writeHead(out.statusCode, out.headers);
    res.end(out.body);
  })
  .listen(PORT, () => console.log(`취향 통계 서버(메모리): http://localhost:${PORT}/`));
