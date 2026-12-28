// AI 분석의 예측을 문장으로 바꾸고 채점 결과를 셉니다. 예측은 data/ai/reports.json, 결과는 data/ai/results.json에 있고
// 채점은 forecasts.py가 SEC 숫자로 합니다. 결과가 없는 예측은 아직 기다리는 중입니다.
export const ITEMS = { direction: '사업 방향', moat: '경쟁력', risk: '위험' };

const month = (day) => `${day.slice(0, 4)}년 ${Number(day.slice(5, 7))}월`;
export const percent = (v) => `${Number((v * 100).toFixed(1)).toLocaleString('ko-KR')}%`;

// 예측 한 줄과, 무엇이 나오면 틀린 것인지. basis는 이익률을 계산한 이익의 종류
export function describeForecast({ metric, compare, value, end, now }, basis) {
  const more = compare === '>=', over = more ? '이상' : '이하';
  const what = {
    quarterGrowth: [`${month(end)}에 끝나는 분기 매출이 1년 전 같은 분기보다`, '증가율'],
    growth: [`${month(end)}까지 1년 매출이 그 전 1년보다`, '증가율'],
    margin: [`${month(end)}까지 1년 이익률(매출 가운데 ${basis})이`, '이익률'],
  }[metric];
  const claim = metric === 'margin' ? `${percent(value)} ${over}이에요` : value === 0 ? (more ? '줄지 않아요' : '늘지 않아요') : `${percent(value)} ${over} 늘어요`;
  const wrong = metric !== 'margin' && value === 0 ? (more ? '조금이라도 줄면' : '조금이라도 늘면') : `${what[1]}이 ${percent(value)}보다 ${more ? '낮으면' : '높으면'}`;
  return { claim: `${what[0]} ${claim}.`, wrong: `${wrong} 틀린 거예요.`, now: `예측할 때 ${what[1]} ${percent(now)}` };
}

// 채점한 예측의 성적. brier는 (확률 - 결과)²의 평균으로 0이 가장 좋고, 모두 50%라고 하면 0.25다.
export function tally(predictions, results) {
  const of = (result) => predictions.filter((p) => results[p.id]?.result === result), hit = of('hit'), miss = of('miss'), done = [...hit, ...miss];
  const mean = (f) => (done.length ? done.reduce((n, p) => n + f(p), 0) / done.length : null);
  return {
    hit: hit.length, miss: miss.length, none: of('none').length, done: done.length,
    waiting: predictions.filter((p) => !results[p.id]).length,
    said: mean((p) => p.probability / 100), right: mean((p) => (hit.includes(p) ? 1 : 0)), brier: mean((p) => (p.probability / 100 - (hit.includes(p) ? 1 : 0)) ** 2),
  };
}
