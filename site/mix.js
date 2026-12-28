// 자산배분: 여러 종목을 정한 비율로 담고, 정한 때마다 비율을 다시 맞춥니다.
// 국내와 미국은 거래일과 마감 시각이 달라서, 두 시장의 장 마감을 시간 순서로 늘어놓고 하나씩 계산합니다.
// 기업 분석(follow.js)도 같은 계산을 쓰는데, 비율이 정해져 있지 않고 새 목록이 나올 때마다 바뀝니다.
// 비율을 맞출 때는 많아진 종목을 먼저 팔고, 모두 체결되면 그 돈으로 모자란 종목을 삽니다(phase가 'buy'인 동안 기다림).
import { LEAST_DAYS, LONG, fxBefore, jumped, stopAuto } from './auto.js';
import { LedgerError, account, available, fillOrders, maxBuyable, open, orders, payDividends, placeOrder, toWon } from './ledger.js';

export const MAX_ASSETS = 6;
export const CYCLES = { month: '매달', quarter: '분기마다(3개월)', year: '1년마다' };

export function checkMix(r) {
  const need = (ok, message) => { if (!ok) throw new LedgerError(message); };
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
  need(Array.isArray(r.assets) && r.assets.length >= 2 && r.assets.length <= MAX_ASSETS, `종목을 2개에서 ${MAX_ASSETS}개까지 골라 주세요.`);
  need(r.assets.every((a) => a && str(a.code) && str(a.name) && ['kr', 'kr_etf', 'us'].includes(a.source) && a.market === (a.source === 'us' ? 'US' : 'KR')), '종목을 다시 골라 주세요.');
  need(new Set(r.assets.map((a) => a.code)).size === r.assets.length, '같은 종목이 두 번 들어 있어요.');
  need(r.assets.every((a) => Number.isInteger(a.weight) && a.weight >= 1 && a.weight <= 99), '비율은 1%에서 99% 사이로 입력해 주세요.');
  const sum = r.assets.reduce((n, a) => n + a.weight, 0);
  need(sum <= 100, `비율을 더하면 ${sum}%예요. 100%를 넘지 않게 맞춰 주세요.`);
  need(Object.hasOwn(CYCLES, r.cycle) || r.cycle === 'never', '비율을 다시 맞출 때를 골라 주세요.'); // never는 돌려보기에서 비교할 때만 쓴다.
  return { type: 'mix', cycle: r.cycle, assets: r.assets.map(({ code, name, market, source, weight }) => ({ code, name, market, source, weight })) };
}

export function describeMix(r) {
  const cash = 100 - r.assets.reduce((n, a) => n + a.weight, 0);
  const parts = [...r.assets.map((a) => `${a.name} ${a.weight}%`), ...(cash ? [`현금 ${cash}%`] : [])].join(', ');
  const when = { month: '매달 첫 거래일', quarter: '1·4·7·10월 첫 거래일', year: '해마다 첫 거래일' }[r.cycle];
  return `${parts}로 나눠 담아요. ${when ? `${when}에 비율을 다시 맞춰요.` : '비율은 다시 맞추지 않아요.'}`;
}

// 비율을 다시 맞추는 주기의 이름. 이 값이 바뀐 첫 거래일에 맞춘다.
const periodOf = (cycle, day) => ({
  month: day.slice(0, 7), quarter: `${day.slice(0, 4)}-${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`, year: day.slice(0, 4), never: '',
})[cycle];

// 그 시각에 쓰는 목록(기업 분석만)과 종목별 목표 비율(%), 지금 주기의 이름
const planAt = (r, t) => r.plans.findLast((p) => Date.parse(p.at) <= t) ?? r.plans[0];
const weightsAt = (r, t) => (r.plans ? r.assets.map((a) => planAt(r, t).weights[a.code] ?? 0) : r.assets.map((a) => a.weight));
const nowPeriod = (r, day, t) => (r.plans ? planAt(r, t).at : periodOf(r.cycle, day));

// 모든 종목의 장 마감을 시간 순서로. 한 시장의 종가가 늦게 들어와도 순서가 바뀌지 않게, 모두 들어온 때까지만 쓴다.
function timeline(series) {
  const events = new Map();
  series.forEach((s, k) => s.days.forEach(([day, closedAt], i) => {
    const t = Date.parse(closedAt), e = events.get(t) ?? { t, day, closedAt, prices: [] };
    e.prices[k] = s.closes[i];
    events.set(t, e);
  }));
  const ready = Math.min(...series.map((s) => (s.days.length ? Date.parse(s.days.at(-1)[1]) : 0)));
  return [...events.values()].filter((e) => e.t <= ready).sort((a, b) => a.t - b.t);
}

const withAuto = (ledger, change) => ({ ...ledger, auto: { ...ledger.auto, ...change } });

// 지금 총자산과 종목별 금액
function valueOf(ledger, prices, fxs) {
  const acc = account(ledger);
  const values = ledger.auto.rule.assets.map((a, k) => toWon(acc.holdings.get(a.code)?.qty ?? 0, prices[k], fxs[k]));
  return { values, total: acc.cash + values.reduce((a, b) => a + b, 0) };
}

const noteOf = (ledger, prices, fxs) => {
  const { values, total } = valueOf(ledger, prices, fxs), part = (v) => `${(v / total * 100).toFixed(1)}%`;
  if (ledger.auto.rule.plans) return `지금 ${values.filter((v) => v > 0).length}개 회사를 담고 있어요. 현금은 ${part(total - values.reduce((a, b) => a + b, 0))}예요.`;
  return `지금 비율: ${ledger.auto.rule.assets.map((a, k) => `${a.name} ${part(values[k])}`).join(', ')}, 현금 ${part(total - values.reduce((a, b) => a + b, 0))}`;
};

// 비율을 맞출 때가 됐으면 주문한다. 앞서 낸 주문이 남아 있으면 기다린다.
function balance(ledger, prices, fxs, rates, day, at, now = false) {
  const { rule: r, phase, period } = ledger.auto;
  if (orders(ledger).length) return ledger;
  const { values, total } = valueOf(ledger, prices, fxs);
  const weights = weightsAt(r, +at), gaps = weights.map((w, k) => total * w / 100 - values[k]), { qty: held } = available(ledger);
  const place = (l, k, side, qty) => (qty > 0 ? placeOrder(l, { side, ...r.assets[k], qty, price: prices[k], fx: fxs[k] }, rates, at) : l);
  if (phase !== 'buy') {
    if (!now && nowPeriod(r, day, +at) === period) return ledger;
    ledger = withAuto(ledger, { period: nowPeriod(r, day, +at) });
    gaps.forEach((gap, k) => { if (gap < 0) ledger = place(ledger, k, 'sell', weights[k] ? Math.floor(-gap / (prices[k] * fxs[k])) : held(r.assets[k].code)); });
    if (orders(ledger).length) return withAuto(ledger, { phase: 'buy' });
  }
  const { cash } = available(ledger), short = gaps.reduce((n, gap) => n + Math.max(0, gap), 0), scale = Math.min(1, cash / short);
  gaps.forEach((gap, k) => { if (gap > 0) ledger = place(ledger, k, 'buy', maxBuyable(Math.floor(gap * scale), prices[k], fxs[k], r.assets[k].market, rates)); });
  return withAuto(ledger, { phase: null });
}

const fxOf = (r, fxByDay, day) => r.assets.map((a) => fxBefore(a, fxByDay, day));

export function startMix(ledger, r, series, fxByDay, rates, now) {
  const known = series.map((s) => s.closes.findLast((c, i) => c && Date.parse(s.days[i][1]) <= now));
  const missing = r.assets.find((_, k) => !known[k]);
  if (missing) throw new LedgerError(`‘${missing.name}’은 지난 종가가 없어서 자동매매를 할 수 없어요.`);
  const fxs = fxOf(r, fxByDay, now.toISOString().slice(0, 10));
  if (fxs.some((fx) => !fx)) throw new LedgerError('환율을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  const next = { ...ledger, auto: { rule: r, on: true, since: now.toISOString(), last: null, note: '', seen: null, period: '', phase: null } };
  const { total } = valueOf(next, known, fxs);
  const weights = weightsAt(r, +now), poor = r.assets.find((a, k) => weights[k] > 0 && maxBuyable(Math.floor(total * weights[k] / 100), known[k], fxs[k], a.market, rates) < 1);
  if (poor) throw new LedgerError(`‘${poor.name}’ 몫이 1주 가격보다 적어요. 시작 금액${r.plans ? '을' : '이나 비율을'} 늘려 주세요.`);
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  return balance(withAuto(next, { note: noteOf(next, known, fxs) }), known, fxs, rates, today, now, true);
}

// watch(총자산, 종목별 마지막 종가, 종목별 환율)은 장 마감 하나를 계산할 때마다 불린다.
export function runMix(ledger, series, fxByDay, rates, watch) {
  const results = [], r = ledger.auto.rule, prices = [];
  const from = Math.max(Date.parse(ledger.auto.since), ledger.auto.seen ? Date.parse(ledger.auto.seen) : 0);
  for (const e of timeline(series)) {
    const before = [...prices];
    e.prices.forEach((p, k) => { if (p) prices[k] = p; });
    if (e.t <= from) continue;
    const fxs = fxOf(r, fxByDay, e.day);
    if (fxs.some((fx) => !fx)) break; // 환율을 받으면 이어서 한다.
    const odd = r.assets.find((a, k) => e.prices[k] && before[k] && jumped(a, before[k], e.prices[k]));
    if (odd) {
      ledger = withAuto(stopAuto(ledger, `${e.day}에 ‘${odd.name}’ 가격이 하루 만에 크게 바뀌어서 멈췄어요. 액면분할로 주식 수가 달라졌을 수 있으니 확인한 뒤 다시 켜 주세요.`), { phase: null });
      break;
    }
    r.assets.forEach((a, k) => { ledger = payDividends(ledger, a.code, series[k].pays, e.day, (d) => fxBefore(a, fxByDay, d), rates); });
    const fills = orders(ledger).flatMap((o) => {
      const k = r.assets.findIndex((a) => a.code === o.code);
      return e.prices[k] && Date.parse(o.at) < e.t ? [{ id: o.id, day: e.day, price: e.prices[k], fx: fxs[k] }] : [];
    });
    const filled = fillOrders(ledger, fills, rates);
    results.push(...filled.results);
    ledger = withAuto(filled.ledger, { last: e.day, seen: e.closedAt });
    ledger = withAuto(ledger, { note: noteOf(ledger, prices, fxs) });
    watch?.(valueOf(ledger, prices, fxs).total, [...prices], fxs);
    ledger = balance(ledger, prices, fxs, rates, e.day, new Date(e.t));
  }
  return { ledger, results };
}

// auto.js의 backtest와 같은 모양의 결과를 돌려줍니다.
export function backtestMix(rule, start, whole, fxByDay, rates, { from, to }) {
  const r = checkMix(rule);
  let cut = '';
  const series = whole.map((s, k) => {
    const rows = s.days.map((d, i) => [d, s.closes[i]]).filter(([[day], close]) => close && day <= to);
    const jump = rows.findLastIndex(([, close], i) => i > 0 && jumped(r.assets[k], rows[i - 1][1], close));
    if (jump > 0 && rows[jump][0][0] > cut) cut = rows[jump][0][0];
    const used = rows.slice(Math.max(0, jump));
    return { days: used.map(([d]) => d), closes: used.map(([, close]) => close), pays: s.pays };
  });
  const least = series.map((s) => s.days[LONG]?.[0] ?? '9999').sort().at(-1), begin = from > least ? from : least;
  const events = timeline(series), first = events.findIndex((e) => e.day >= begin), ran = first < 1 ? [] : events.slice(first);
  const days = new Set(ran.map((e) => e.day)).size, isCut = cut !== '' && from <= least;
  if (days < LEAST_DAYS) {
    throw new LedgerError(isCut ? '이 기간에 액면분할처럼 가격이 크게 바뀐 종목이 있어서 돌려볼 수 없어요. 기간을 바꿔 보세요.'
      : `돌려볼 수 있는 날이 ${LEAST_DAYS}거래일보다 적어요. 기간을 늘리거나 다른 종목을 골라 주세요.`);
  }
  let peak = start, worst = 0, total = start, last = [], fxs = [];
  const begun = startMix(open(start), r, series, fxByDay, rates, new Date(events[first - 1].t));
  const { ledger } = runMix(begun, series, fxByDay, rates, (...now) => {
    [total, last, fxs] = now;
    peak = Math.max(peak, total);
    worst = Math.min(worst, total / peak - 1);
  });
  if (ledger.auto.seen !== ran.at(-1).closedAt) throw new LedgerError('지난 환율이 모자라서 돌려볼 수 없어요.');
  const stocks = r.assets.map(({ name, code, market }, k) => ({ name, code, market, first: series[k].closes[series[k].days.findIndex(([day]) => day >= ran[0].day)], last: last[k], fx: fxs[k] }));
  return { from: ran[0].day, to: ran.at(-1).day, days, cut: isCut, ledger, stocks, total, worst };
}
