// 리텐션 지표를 계산한다. 순수 함수.

const DAY = 24 * 60 * 60 * 1000;
// 추천을 누른 뒤 이만큼 머물러야 "추천이 먹혔다"고 본다.
export const CONVERSION_SECONDS = 5 * 60;

const rate = (part, whole) => (whole ? part / whole : null);

/**
 * @param nudges   [{ plotId, sentAt, clickedAt, returnedAt, preview }] preview 는 옛 버전의 미리보기 알림에만 있다.
 * @param recClicks [{ plotId, clickedAt, secondsAtClick }]
 * @param plays    { [plotId]: { seconds } }
 */
export function computeMetrics(nudges, recClicks, plays, now) {
  // 옛 버전이 남긴 미리보기 알림 기록은 지표에서 뺀다. 지금은 preview 를 붙이는 곳이 없다. 24시간이 안 지난 알림은 복귀 여부가 아직 확정되지 않아 분모에서 뺀다.
  const real = nudges.filter((n) => !n.preview);
  const settled = real.filter((n) => n.returnedAt || now - n.sentAt >= DAY);
  const clicked = real.filter((n) => n.clickedAt);
  const returned = settled.filter((n) => n.returnedAt && n.returnedAt - n.sentAt < DAY);

  // 같은 작품을 카드와 사이드 패널에서 각각 눌러도 한 번으로 센다. 첫 클릭을 기준으로 본다.
  const firstClicks = [...new Map([...recClicks].reverse().map((r) => [r.plotId, r])).values()];
  const converted = firstClicks.filter(
    (r) => (plays[r.plotId]?.seconds ?? 0) - (r.secondsAtClick ?? 0) >= CONVERSION_SECONDS,
  );

  const byPlot = new Map();
  for (const n of real) {
    const row = byPlot.get(n.plotId) ?? { plotId: n.plotId, sent: 0, clicked: 0 };
    row.sent += 1;
    if (n.clickedAt) row.clicked += 1;
    byPlot.set(n.plotId, row);
  }

  return {
    nudgeSent: real.length,
    nudgeClickRate: rate(clicked.length, real.length),
    returnRate: rate(returned.length, settled.length),
    recClicked: firstClicks.length,
    recConversionRate: rate(converted.length, firstClicks.length),
    byPlot: [...byPlot.values()].sort((a, b) => b.clicked - a.clicked || b.sent - a.sent),
  };
}
