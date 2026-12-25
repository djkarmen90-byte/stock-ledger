// 모의투자 장부. 거래 기록만 저장하고, 현금과 보유 종목은 기록에서 계산합니다.
// 주문은 orders에 대기로 두었다가, 주문한 뒤 처음 나온 종가로 체결되면 trades로 옮깁니다.
// 현금은 원화 하나로 관리합니다. 미국 주식은 거래할 때의 환율로 바꾼 원화 금액(amount)을 남깁니다.
// 배당과 분배금은 dividends에 따로 남기고, 배당락일에 세금을 뺀 금액이 현금으로 들어온 것으로 봅니다.
// 수수료(fee)와 세금(tax)은 체결할 때 계산해 거래에 남깁니다. 이 값이 없는 예전 거래는 0으로 봅니다.

export class LedgerError extends Error {}

export const toWon = (qty, price, fx = 1) => Math.round(qty * price * fx);

// 주식 금액에 붙는 수수료와 세금(원 미만 버림). 세금은 팔 때만 내고, 국내 ETF에는 없습니다.
export function charges({ side, market, source }, amount, rates) {
  const cut = (percent) => Math.floor(amount * percent / 100 + 1e-6);
  return { fee: cut(rates[market].fee), tax: side === 'sell' && source !== 'kr_etf' ? cut(rates[market].tax) : 0 };
}

// 수수료까지 낼 수 있는 최대 수량
export function maxBuyable(cash, price, fx, market, rates) {
  const total = (qty) => { const a = toWon(qty, price, fx); return a + charges({ side: 'buy', market }, a, rates).fee; };
  let qty = Math.floor(cash / (price * fx * (1 + rates[market].fee / 100))) + 1;
  while (qty > 0 && total(qty) > cash) qty--;
  return qty;
}

export function open(start) {
  if (!Number.isSafeInteger(start) || start <= 0) throw new LedgerError('시작 금액은 0원보다 커야 해요.');
  return { version: 1, start, trades: [] };
}

export function account(ledger) {
  const acc = { start: ledger.start, cash: ledger.start, realized: 0, paid: 0, dividends: 0, dividendTax: 0, holdings: new Map() };
  const waiting = [...ledger.dividends ?? []].sort((a, b) => a.day.localeCompare(b.day));
  const receive = (d) => { acc.cash += d.amount - d.tax; acc.dividends += d.amount - d.tax; acc.dividendTax += d.tax; };
  for (const t of ledger.trades) {
    while (waiting.length && waiting[0].day <= t.day) receive(waiting.shift());
    const extra = (t.fee ?? 0) + (t.tax ?? 0);
    acc.paid += extra;
    const h = acc.holdings.get(t.code) ??
      { code: t.code, name: t.name, market: t.market, qty: 0, cost: 0, localCost: 0 };
    h.lastPrice = t.price;
    h.lastFx = t.fx;
    if (t.side === 'buy') {
      if (t.amount + extra > acc.cash) throw new LedgerError('현금이 부족해요.');
      acc.cash -= t.amount + extra;
      h.qty += t.qty;
      h.cost += t.amount + extra; // 산 수수료까지 산 금액으로 본다.
      h.localCost += t.qty * t.price;
      acc.holdings.set(t.code, h);
    } else {
      if (t.qty > h.qty) throw new LedgerError(`가진 수량보다 많아요. 최대 ${h.qty.toLocaleString()}주까지 팔 수 있어요.`);
      const soldCost = Math.round(h.cost * t.qty / h.qty);
      acc.cash += t.amount - extra;
      acc.realized += t.amount - extra - soldCost;
      h.localCost -= h.localCost / h.qty * t.qty;
      h.cost -= soldCost;
      h.qty -= t.qty;
      if (h.qty === 0) acc.holdings.delete(t.code);
    }
  }
  waiting.forEach(receive);
  return acc;
}

// 그날 전에 산 수량에서 판 수량을 뺀 것. 배당락일 전날까지 산 주식만 배당을 받는다.
const heldBefore = (trades, code, day) => trades.reduce((n, t) => (t.code === code && t.day < day ? n + (t.side === 'buy' ? t.qty : -t.qty) : n), 0);
const NEAR = 3 * 86400000; // 자료의 배당락일이 나중에 하루이틀 고쳐져도 두 번 받지 않게 한다.

// 아직 받지 않은 배당을 넣습니다. pays: [[배당락일, 1주당 금액], …], upTo: 마감된 마지막 거래일, fxOf(day): 그날의 환율
export function payDividends(ledger, code, pays, upTo, fxOf, rates) {
  for (const [day, per] of pays ?? []) {
    const had = ledger.dividends ?? [], t = ledger.trades.find((x) => x.code === code), fx = day <= upTo && t && fxOf(day);
    if (!fx || had.some((d) => d.code === code && (d.day === day || (Math.abs(Date.parse(d.day) - Date.parse(day)) <= NEAR && !pays.some(([known]) => known === d.day))))) continue;
    const qty = heldBefore(ledger.trades, code, day), amount = toWon(qty, per, fx);
    if (amount <= 0) continue;
    const tax = Math.floor(amount * rates[t.market].dividend / 100 + 1e-6);
    ledger = { ...ledger, dividends: [...had, { day, code, name: t.name, market: t.market, qty, per, fx, amount, tax }] };
  }
  return ledger;
}

// 판 거래마다 { avg, cost, profit }: 판 주식의 평단가(그 나라 통화), 산 금액, 수수료와 세금을 뺀 손익. 산 거래는 null
export const sellResults = (ledger) => ledger.trades.map((t, i) => {
  if (t.side === 'buy') return null;
  const h = account({ ...ledger, trades: ledger.trades.slice(0, i) }).holdings.get(t.code), cost = Math.round(h.cost * t.qty / h.qty);
  return { avg: h.localCost / h.qty, cost, profit: t.amount - (t.fee ?? 0) - (t.tax ?? 0) - cost };
});

export const orders = (ledger) => ledger.orders ?? [];

// 대기 중인 주문에 묶인 몫을 뺀, 지금 주문할 수 있는 현금과 수량.
export function available(ledger) {
  const acc = account(ledger), sum = (list, f) => list.reduce((n, o) => n + f(o), 0);
  return {
    cash: Math.max(0, acc.cash - sum(orders(ledger).filter((o) => o.side === 'buy'), (o) => o.estimate)),
    qty: (code) => (acc.holdings.get(code)?.qty ?? 0) - sum(orders(ledger).filter((o) => o.side === 'sell' && o.code === code), (o) => o.qty),
  };
}

// 대기 주문을 더한 장부를 돌려줍니다. price와 fx는 예상 금액을 잡는 마지막 종가와 환율입니다.
export function placeOrder(ledger, { side, code, name, market, source, qty, price, fx }, rates, at = new Date()) {
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new LedgerError('수량은 1주 이상이어야 해요.');
  const free = available(ledger), amount = toWon(qty, price, fx), { fee, tax } = charges({ side, market, source }, amount, rates);
  const estimate = side === 'buy' ? amount + fee : Math.max(0, amount - fee - tax);
  if (side === 'buy' && estimate > free.cash) throw new LedgerError(`현금이 부족해요. 최대 ${maxBuyable(free.cash, price, fx, market, rates).toLocaleString()}주까지 주문할 수 있어요.`);
  if (side === 'sell' && qty > free.qty(code)) throw new LedgerError(`가진 수량보다 많아요. 최대 ${free.qty(code).toLocaleString()}주까지 주문할 수 있어요.`);
  const id = 1 + Math.max(0, ...orders(ledger).map((o) => o.id));
  return { ...ledger, orders: [...orders(ledger), { id, at: at.toISOString(), side, code, name, market, source, qty, estimate }] };
}

export const cancelOrder = (ledger, id) => ({ ...ledger, orders: orders(ledger).filter((o) => o.id !== id) });

// 주문이 체결될 거래일: 주문한 뒤에 장이 마감된 첫날. days는 [[날짜, 마감 시각], …]이고 날짜순입니다.
export const daysAfter = (order, days) => days.filter(([, closedAt]) => Date.parse(closedAt) > Date.parse(order.at)).map(([day]) => day);

// 대기 주문을 체결합니다. fills: [{ id, day, price, fx }]. 이미 처리된 주문은 건너뜁니다.
// 종가가 올라 현금이 모자라면 살 수 있는 만큼만 삽니다.
export function fillOrders(ledger, fills, rates) {
  const results = [];
  for (const f of [...fills].sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id)) {
    const o = orders(ledger).find((x) => x.id === f.id);
    if (!o) continue;
    const acc = account(ledger);
    const most = o.side === 'buy' ? maxBuyable(acc.cash, f.price, f.fx, o.market, rates) : acc.holdings.get(o.code)?.qty ?? 0;
    const qty = Math.min(o.qty, most);
    ledger = cancelOrder(ledger, o.id);
    if (qty > 0) {
      const amount = toWon(qty, f.price, f.fx);
      const t = { at: o.at, day: f.day, side: o.side, code: o.code, name: o.name, market: o.market, qty, price: f.price, fx: f.fx, amount, ...charges(o, amount, rates), ordered: o.qty };
      ledger = { ...ledger, trades: [...ledger.trades, t] };
    }
    results.push({ order: o, qty, price: f.price });
  }
  return { ledger, results };
}

// 주문 없이 바로 체결되던 예전 방식의 거래를 지웁니다. 뒤의 거래와 맞지 않게 되면 LedgerError.
export function removeOldTrade(ledger, i) {
  if (ledger.trades[i]?.ordered) throw new LedgerError('체결된 주문은 지울 수 없어요.');
  const next = { ...ledger, trades: ledger.trades.filter((_, k) => k !== i) };
  if (ledger.dividends) { // 줄어든 수량만큼 받은 배당도 줄인다.
    next.dividends = ledger.dividends.map((d) => {
      const qty = heldBefore(next.trades, d.code, d.day);
      return qty === d.qty ? d : { ...d, qty, amount: toWon(qty, d.per, d.fx), tax: Math.floor(d.tax * qty / d.qty) };
    }).filter((d) => d.amount > 0);
  }
  try {
    account(next);
  } catch {
    throw new LedgerError('이 주식을 이미 팔았거나 그 돈을 써서 지울 수 없어요.');
  }
  return next;
}

// 백업 파일을 읽습니다. 다른 파일이거나 내용이 맞지 않으면 LedgerError.
export function parseBackup(text) {
  let l;
  try { l = JSON.parse(text); } catch { l = null; }
  return parseLedger(l);
}

export function parseLedger(l) {
  const bad = new LedgerError('모의투자 장부 백업 파일이 아니에요.');
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
  const cut = (v) => v === undefined || (Number.isSafeInteger(v) && v >= 0);
  const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const ok = l?.version === 1 && Number.isSafeInteger(l.start) && l.start > 0 && Array.isArray(l.trades) &&
    l.trades.every((t) => t && ['buy', 'sell'].includes(t.side) && ['KR', 'US'].includes(t.market) &&
      str(t.code) && str(t.name) && /^\d{4}-\d\d-\d\d$/.test(t.day) && !Number.isNaN(Date.parse(t.at)) &&
      Number.isSafeInteger(t.qty) && t.qty > 0 && pos(t.price) && pos(t.fx) && cut(t.fee) && cut(t.tax) && t.amount === toWon(t.qty, t.price, t.fx)) &&
    (l.dividends === undefined || (Array.isArray(l.dividends) && l.dividends.every((d) => d && ['KR', 'US'].includes(d.market) &&
      str(d.code) && str(d.name) && /^\d{4}-\d\d-\d\d$/.test(d.day) && Number.isSafeInteger(d.qty) && d.qty > 0 && pos(d.per) && pos(d.fx) &&
      cut(d.tax) && d.tax <= d.amount && d.amount === toWon(d.qty, d.per, d.fx)))) &&
    (l.orders === undefined || (Array.isArray(l.orders) && new Set(l.orders.map((o) => o?.id)).size === l.orders.length &&
      l.orders.every((o) => o && Number.isSafeInteger(o.id) && o.id > 0 && ['buy', 'sell'].includes(o.side) &&
        ['kr', 'kr_etf', 'us'].includes(o.source) && o.market === (o.source === 'us' ? 'US' : 'KR') && str(o.code) && str(o.name) &&
        !Number.isNaN(Date.parse(o.at)) && Number.isSafeInteger(o.qty) && o.qty > 0 && Number.isSafeInteger(o.estimate) && o.estimate >= 0)));
  if (!ok) throw bad;
  try { account(l); } catch { throw bad; }
  return { version: 1, start: l.start, trades: l.trades, ...(l.dividends && { dividends: l.dividends }), ...(l.orders && { orders: l.orders }) };
}
