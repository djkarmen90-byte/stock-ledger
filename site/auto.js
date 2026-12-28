// 자동매매 규칙과, 지난 종가를 하루씩 따라가며 규칙대로 주문하고 체결하는 계산.
// 앱이 꺼져 있던 날도 다시 열었을 때 순서대로 계산합니다. 그날까지의 종가만 보고 정하고, 체결은 그다음 거래일 종가로 합니다.
// (정기 매수만 날짜가 미리 정해져 있어 그날 종가로 삽니다.)
// 자동매매 계좌는 장부에 auto = { rule, on, since, last, note }가 붙습니다. last는 마지막으로 계산한 거래일입니다.
// 자산배분과 기업 분석은 mix.js에서 계산하고 seen, period, phase가 더 붙습니다.
import { checkFollow, describeFollow } from './follow.js';
import { backtestMix, checkMix, describeMix, runMix, startMix } from './mix.js';
import { LedgerError, account, available, cancelOrder, fillOrders, maxBuyable, open, orders, payDividends, placeOrder, toWon } from './ledger.js';

export const HIGH_DAYS = 20, SHORT = 5, LONG = 20;
// 종목별 종가 파일의 번호. series.py의 shard_of와 같아야 한다.
export const shardOf = (code) => [...code].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 256, 0);

export const RULES = {
  hold: { name: '사서 그대로 두기', about: '처음에 한 번 사고 계속 가지고 있어요. 다른 전략과 비교하는 기준으로 좋아요.', fields: [] },
  dca: { name: '정기 매수', about: '매주나 매달 정한 날에 정한 금액만큼 사요.', fields: ['every', 'amount'] },
  target: { name: '목표 수익·손절', about: '한 번에 사고, 정한 만큼 오르거나 내리면 모두 팔아요.', fields: ['up', 'down', 'again'] },
  dip: { name: '떨어지면 사기', about: '최근 높은 가격에서 정한 만큼 떨어지면 나눠 사고, 오르면 모두 팔아요.', fields: ['drop', 'amount', 'up'] },
  ma: { name: '이동평균', about: `최근 ${SHORT}일 평균이 ${LONG}일 평균보다 높으면 사고, 낮아지면 모두 팔아요.`, fields: [] },
  mix: { name: '자산배분', about: '여러 종목을 정한 비율로 나눠 담고, 정한 때마다 비율을 다시 맞춰요.', fields: [] },
  follow: { name: '기업 분석', about: '미국 기업 50곳의 실적을 보고 고른 회사를 담아요. 숫자 규칙과 AI 분석 가운데 골라요.', fields: [] },
};

// 규칙에 들어 있는 종목들. 자산배분과 기업 분석만 여러 개다.
export const assetsOf = (rule) => rule.assets ?? [rule];

// 규칙이 올바른지 확인하고 필요한 값만 남깁니다. 틀리면 LedgerError.
export function checkRule(r) {
  const need = (ok, message) => { if (!ok) throw new LedgerError(message); };
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
  const between = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
  need(r && Object.hasOwn(RULES, r.type), '전략을 골라 주세요.');
  if (r.type === 'mix') return checkMix(r);
  if (r.type === 'follow') return checkFollow(r);
  need(str(r.code) && str(r.name) && ['kr', 'kr_etf', 'us'].includes(r.source) && r.market === (r.source === 'us' ? 'US' : 'KR'), '종목을 골라 주세요.');
  const out = { type: r.type, code: r.code, name: r.name, market: r.market, source: r.source };
  const has = (f) => RULES[r.type].fields.includes(f);
  if (has('every')) {
    need(['week', 'month'].includes(r.every), '매주와 매달 중에서 골라 주세요.');
    need(Number.isInteger(r.day) && between(r.day, 1, r.every === 'week' ? 5 : 28), r.every === 'week' ? '요일을 골라 주세요.' : '날짜는 1일에서 28일 사이로 입력해 주세요.');
    Object.assign(out, { every: r.every, day: r.day });
  }
  if (has('drop')) { need(between(r.drop, 0.5, 90), '떨어진 비율은 0.5%에서 90% 사이로 입력해 주세요.'); out.drop = r.drop; }
  if (has('up')) { need(between(r.up, 0.5, 1000), '목표 수익은 0.5%에서 1000% 사이로 입력해 주세요.'); out.up = r.up; }
  if (has('down')) { need(between(r.down, 0.5, 90), '손절은 0.5%에서 90% 사이로 입력해 주세요.'); out.down = r.down; }
  if (has('amount')) { need(Number.isSafeInteger(r.amount) && r.amount > 0, '한 번에 살 금액을 입력해 주세요.'); out.amount = r.amount; }
  if (has('again')) out.again = r.again === true;
  return out;
}

export function checkAuto(a) {
  const day = (v) => v === null || (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v));
  if (!a || typeof a.on !== 'boolean' || Number.isNaN(Date.parse(a.since)) || !day(a.last) || typeof a.note !== 'string' || a.note.length > 1000) throw new LedgerError('자동매매 설정이 올바르지 않아요.');
  const out = { rule: checkRule(a.rule), on: a.on, since: a.since, last: a.last, note: a.note };
  if (!out.rule.assets) return out;
  if (!(a.seen === null || !Number.isNaN(Date.parse(a.seen))) || typeof a.period !== 'string' || a.period.length > 40 || ![null, 'buy'].includes(a.phase)) throw new LedgerError('자동매매 설정이 올바르지 않아요.');
  return { ...out, seen: a.seen, period: a.period, phase: a.phase };
}

const WEEKDAYS = '일월화수목금토';
const wonText = (n) => `${n.toLocaleString('ko-KR')}원`;
// 규칙을 한 문장으로
export function describe(r) {
  return {
    hold: () => '처음에 현금으로 모두 사서 그대로 둬요.',
    dca: () => `${r.every === 'week' ? `매주 ${WEEKDAYS[r.day]}요일` : `매달 ${r.day}일`}에 ${wonText(r.amount)}어치씩 사요. 휴장일이면 다음 거래일에 사요.`,
    target: () => `현금으로 모두 사고, 산 가격보다 ${r.up}% 오르거나 ${r.down}% 떨어지면 모두 팔아요. 판 뒤에는 ${r.again ? '다시 사요' : '쉬어요'}.`,
    dip: () => `최근 ${HIGH_DAYS}거래일 최고 종가보다 ${r.drop}% 떨어지면 ${wonText(r.amount)}어치 사고, 마지막에 산 가격보다 또 ${r.drop}% 떨어질 때마다 더 사요. 평균보다 ${r.up}% 오르면 모두 팔아요.`,
    mix: () => describeMix(r),
    follow: () => describeFollow(r),
    ma: () => `최근 ${SHORT}일 평균이 ${LONG}일 평균보다 높으면 현금으로 모두 사고, 낮아지면 모두 팔아요.`,
  }[r.type]();
}

const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const EPS = 1e-9;

// 지금까지의 종가(closes, 오래된 것부터)만 보고 { side, cash } 또는 null을 정합니다. cash는 살 때 쓸 돈입니다.
export function decide(r, ledger, closes) {
  const price = closes.at(-1), h = account(ledger).holdings.get(r.code), avg = h && h.localCost / h.qty;
  const buy = (cash = Infinity) => ({ side: 'buy', cash }), sell = { side: 'sell' };
  const rose = h && price >= avg * (1 + r.up / 100) - EPS;
  if (r.type === 'hold') return ledger.trades.length ? null : buy();
  if (r.type === 'target') {
    if (!h) return !ledger.trades.length || r.again ? buy() : null;
    return rose || price <= avg * (1 - r.down / 100) + EPS ? sell : null;
  }
  if (r.type === 'dip') {
    if (rose) return sell;
    const from = h ? ledger.trades.findLast((t) => t.side === 'buy').price : Math.max(...closes.slice(-HIGH_DAYS));
    return price <= from * (1 - r.drop / 100) + EPS ? buy(r.amount) : null;
  }
  if (r.type === 'ma' && closes.length >= LONG) {
    const short = average(closes.slice(-SHORT)), long = average(closes.slice(-LONG));
    if (!h && short > long + EPS) return buy();
    if (h && short < long - EPS) return sell;
  }
  return null;
}

// 화면에 보여 줄 지금 상태
function noteOf(r, ledger, closes) {
  const price = closes.at(-1), h = account(ledger).holdings.get(r.code), avg = h && h.localCost / h.qty;
  const pct = (v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  if (r.type === 'ma') {
    if (closes.length < LONG) return `종가가 ${LONG}일치 쌓이면 시작해요. 지금 ${closes.length}일치예요.`;
    const gap = average(closes.slice(-SHORT)) / average(closes.slice(-LONG)) - 1;
    return `지금 ${SHORT}일 평균이 ${LONG}일 평균보다 ${Math.abs(gap * 100).toFixed(1)}% ${gap > 0 ? '높아요' : '낮아요'}.`;
  }
  if (r.type === 'dip' && !h) return `지금 최근 최고 종가 대비 ${pct(price / Math.max(...closes.slice(-HIGH_DAYS)) - 1)}예요.`;
  if (['dip', 'target'].includes(r.type) && h) return `지금 산 가격 대비 ${pct(price / avg - 1)}예요.`;
  if (r.type === 'target' && ledger.trades.length && !r.again) return '팔고 나서 쉬고 있어요.';
  return '';
}

function order(ledger, r, choice, price, fx, rates, at) {
  if (!choice) return ledger;
  const free = available(ledger);
  const qty = choice.side === 'sell' ? free.qty(r.code) : maxBuyable(Math.min(choice.cash, free.cash), price, fx, r.market, rates);
  if (qty <= 0) return choice.side === 'buy' ? withNote(ledger, '현금이나 한 번에 살 금액이 1주 가격보다 적어서 사지 못했어요.') : ledger;
  return placeOrder(ledger, { side: choice.side, code: r.code, name: r.name, market: r.market, source: r.source, qty, price, fx }, rates, at);
}

const withNote = (ledger, note) => ({ ...ledger, auto: { ...ledger.auto, note } });
export const fxBefore = (r, fxByDay, day) => (r.market === 'US' ? fxByDay[Object.keys(fxByDay).filter((d) => d < day).sort().at(-1)] : 1);
const localDay = (r, at) => new Date(at).toLocaleDateString('sv-SE', { timeZone: r.market === 'US' ? 'America/New_York' : 'Asia/Seoul' });

// 정기 매수일이 지난 계산일(after, 포함 안 함)과 이 거래일(day) 사이에 있는지
function isDue(r, after, day) {
  for (let t = Date.parse(day); t > Date.parse(after); t -= 86400000) {
    const d = new Date(t);
    if ((r.every === 'week' ? d.getUTCDay() : d.getUTCDate()) === r.day) return true;
  }
  return false;
}

// 하루 사이에 있을 수 없을 만큼 가격이 바뀌면 액면분할처럼 주식 수가 달라진 것으로 본다.
// 국내 주식은 하루 30%, 국내 레버리지 ETF는 60%까지 움직일 수 있다. 미국은 제한이 없어서 넉넉히 잡는다.
export const jumped = (r, before, now) => {
  const [low, high] = r.market === 'US' ? [0.6, 1.9] : r.source === 'kr_etf' && /레버리지|2X/i.test(r.name) ? [0.39, 1.61] : [0.69, 1.31];
  return now / before <= low || now / before >= high;
};

// 판단에 쓸 종가: 그런 변화가 있었으면 그 뒤의 종가만 쓴다. 앞뒤 가격을 섞으면 평균과 최고가가 엉뚱해진다.
export const steady = (r, closes) => closes.slice(Math.max(0, closes.findLastIndex((c, i) => i > 0 && jumped(r, closes[i - 1], c))));

// 자동매매를 켭니다. 날짜가 정해진 정기 매수가 아니면 지금까지의 종가로 바로 첫 판단을 합니다.
// series: { days: [[날짜, 마감 시각], …], closes: [종가 또는 null, …], pays: [[배당락일, 1주당 금액], …] }. 자산배분은 종목 순서대로 담은 배열
export function startAuto(ledger, rule, series, fxByDay, rates, now = new Date()) {
  const r = checkRule(rule);
  if (r.assets) return startMix(ledger, r, series, fxByDay, rates, now);
  const closes = steady(r, series.closes.filter((c, i) => c && Date.parse(series.days[i][1]) <= now));
  if (!closes.length) throw new LedgerError('이 종목은 지난 종가가 없어서 자동매매를 할 수 없어요.');
  const next = { ...ledger, auto: { rule: r, on: true, since: now.toISOString(), last: null, note: '' } };
  const fx = fxBefore(r, fxByDay, now.toISOString().slice(0, 10));
  if (!fx) throw new LedgerError('환율을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  if (r.amount && maxBuyable(r.amount, closes.at(-1), fx, r.market, rates) < 1) throw new LedgerError(`한 번에 살 금액이 1주 가격보다 적어요. 수수료까지 ${wonText(Math.ceil(closes.at(-1) * fx * (1 + rates[r.market].fee / 100)))}보다 많아야 해요.`);
  return order(withNote(next, noteOf(r, next, closes)), r, decide(r, next, closes), closes.at(-1), fx, rates, now);
}

export function stopAuto(ledger, note = '') {
  return orders(ledger).reduce((l, o) => cancelOrder(l, o.id), { ...ledger, auto: { ...ledger.auto, on: false, note } });
}

// 아직 계산하지 않은 거래일을 차례로 계산합니다. { ledger, results }를 돌려줍니다.
export function runAuto(ledger, series, fxByDay, rates) {
  if (ledger.auto.rule.assets) return runMix(ledger, series, fxByDay, rates);
  const results = [];
  for (let i = 0; i < series.days.length && ledger.auto.on; i++) {
    const { rule: r, since, last } = ledger.auto, [day, closedAt] = series.days[i], price = series.closes[i];
    if (Date.parse(closedAt) <= Date.parse(since) || (last && day <= last)) continue;
    if (!price) continue; // 거래가 없던 날. 주문과 정기 매수는 다음 거래일로 넘어간다.
    const fx = fxBefore(r, fxByDay, day);
    if (!fx) break; // 환율을 받으면 이어서 한다.
    const all = series.closes.slice(0, i + 1).filter(Boolean), closes = steady(r, all);
    if (all.length > 1 && jumped(r, all.at(-2), price)) {
      ledger = stopAuto(ledger, `${day}에 가격이 하루 만에 크게 바뀌어서 멈췄어요. 액면분할로 주식 수가 달라졌을 수 있으니 확인한 뒤 다시 켜 주세요.`);
      break;
    }
    ledger = payDividends(ledger, r.code, series.pays, day, (d) => fxBefore(r, fxByDay, d), rates);
    if (r.type === 'dca') {
      const after = last ?? new Date(Date.parse(localDay(r, since)) - 86400000).toISOString().slice(0, 10);
      const opened = new Date(Math.max(Date.parse(since), Date.parse(closedAt) - 6.5 * 3600000));
      ledger = withNote(ledger, '');
      if (isDue(r, after, day)) ledger = order(ledger, r, { side: 'buy', cash: r.amount }, price, fx, rates, opened);
    }
    const filled = fillOrders(ledger, orders(ledger).filter((o) => Date.parse(o.at) < Date.parse(closedAt)).map((o) => ({ id: o.id, day, price, fx })), rates);
    results.push(...filled.results);
    ledger = { ...filled.ledger, auto: { ...filled.ledger.auto, last: day } };
    if (r.type !== 'dca') {
      ledger = withNote(ledger, noteOf(r, ledger, closes));
      ledger = order(ledger, r, decide(r, ledger, closes), price, fx, rates, new Date(closedAt));
    }
  }
  return { ledger, results };
}

export const LEAST_DAYS = 5;
// 규칙을 지난 종가로 돌려 봅니다. 실제 자동매매와 같은 계산을 쓰고, 첫 판단은 from 바로 앞 거래일 종가로 합니다.
// 평균과 최고가를 내려면 그 앞에 20일이 있어야 해서, from이 너무 이르면 돌릴 수 있는 첫날부터 돌립니다.
// 액면분할처럼 가격이 크게 바뀐 날이 있으면 그날 뒤만 씁니다(cut).
// { from, to, days, cut, stocks, ledger, total, worst }: 첫날과 마지막 날, 돌려 본 거래일 수, 끝난 장부, 마지막 총자산, 가장 높을 때보다 가장 많이 줄었던 비율(0 이하)
// stocks는 종목마다 { name, code, market, first, last, fx }: 첫날과 마지막 날의 종가, 마지막 환율
export function backtest(rule, start, whole, fxByDay, rates, { from = '', to = '9999' } = {}) {
  if (from > to) throw new LedgerError('끝나는 날이 시작하는 날보다 빨라요.');
  if (rule.type === 'follow') throw new LedgerError('기업 분석은 지난 종가로 돌려볼 수 없어요. 지금 아는 실적으로 과거를 고르게 되기 때문이에요.');
  if (rule.type === 'mix') return backtestMix(rule, start, whole, fxByDay, rates, { from, to });
  const all = whole.days.map(([day, closedAt], i) => ({ day, closedAt, close: whole.closes[i] })).filter((d) => d.close && d.day <= to);
  const traded = all.slice(all.length - steady(rule, all.map((d) => d.close)).length);
  const first = traded.findIndex((d, i) => i >= LONG && d.day >= from), ran = first < 0 ? [] : traded.slice(first);
  const cut = traded.length < all.length && traded.length > 0 && from <= (traded[LONG]?.day ?? '9999');
  if (ran.length < LEAST_DAYS) {
    throw new LedgerError(cut ? '이 종목은 이 기간에 액면분할처럼 가격이 크게 바뀐 날이 있어서 돌려볼 수 없어요. 기간을 바꿔 보세요.'
      : `돌려볼 수 있는 날이 ${LEAST_DAYS}거래일보다 적어요. 기간을 늘리거나 다른 종목을 골라 주세요.`);
  }
  const series = { days: traded.map((d) => [d.day, d.closedAt]), closes: traded.map((d) => d.close), pays: whole.pays };
  const begun = startAuto(open(start), rule, series, fxByDay, rates, new Date(traded[first - 1].closedAt));
  const { ledger } = runAuto(begun, series, fxByDay, rates), r = ledger.auto.rule;
  if (ledger.auto.last !== ran.at(-1).day) throw new LedgerError('지난 환율이 모자라서 돌려볼 수 없어요.');
  let peak = start, worst = 0, total = start;
  for (const { day, close } of ran) {
    const acc = account({ start, trades: ledger.trades.filter((t) => t.day <= day), dividends: ledger.dividends?.filter((d) => d.day <= day) });
    total = acc.cash + toWon(acc.holdings.get(r.code)?.qty ?? 0, close, fxBefore(r, fxByDay, day));
    peak = Math.max(peak, total);
    worst = Math.min(worst, total / peak - 1);
  }
  return { from: ran[0].day, to: ran.at(-1).day, days: ran.length, cut, ledger, stocks: [{ name: r.name, code: r.code, market: r.market, first: ran[0].close, last: ran.at(-1).close, fx: fxBefore(r, fxByDay, ran.at(-1).day) }], total, worst };
}
