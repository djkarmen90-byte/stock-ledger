// 모의투자 장부. 거래 기록만 저장하고, 현금과 보유 종목은 기록에서 계산합니다.
// 현금은 원화 하나로 관리합니다. 미국 주식은 거래할 때의 환율로 바꾼 원화 금액(amount)을 남깁니다.

export class LedgerError extends Error {}

export const toWon = (qty, price, fx = 1) => Math.round(qty * price * fx);

export function maxBuyable(cash, price, fx = 1) {
  let qty = Math.floor(cash / (price * fx));
  while (qty > 0 && toWon(qty, price, fx) > cash) qty--;
  return qty;
}

export function open(start) {
  if (!Number.isSafeInteger(start) || start <= 0) throw new LedgerError('시작 금액은 0원보다 커야 해요.');
  return { version: 1, start, trades: [] };
}

export function account(ledger) {
  const acc = { start: ledger.start, cash: ledger.start, realized: 0, holdings: new Map() };
  for (const t of ledger.trades) {
    const h = acc.holdings.get(t.code) ??
      { code: t.code, name: t.name, market: t.market, qty: 0, cost: 0, localCost: 0 };
    h.lastPrice = t.price;
    h.lastFx = t.fx;
    if (t.side === 'buy') {
      if (t.amount > acc.cash) throw new LedgerError(`현금이 부족해요. 최대 ${maxBuyable(acc.cash, t.price, t.fx).toLocaleString()}주까지 살 수 있어요.`);
      acc.cash -= t.amount;
      h.qty += t.qty;
      h.cost += t.amount;
      h.localCost += t.qty * t.price;
      acc.holdings.set(t.code, h);
    } else {
      if (t.qty > h.qty) throw new LedgerError(`가진 수량보다 많아요. 최대 ${h.qty.toLocaleString()}주까지 팔 수 있어요.`);
      const soldCost = Math.round(h.cost * t.qty / h.qty);
      acc.cash += t.amount;
      acc.realized += t.amount - soldCost;
      h.localCost -= h.localCost / h.qty * t.qty;
      h.cost -= soldCost;
      h.qty -= t.qty;
      if (h.qty === 0) acc.holdings.delete(t.code);
    }
  }
  return acc;
}

// 새 거래를 더한 장부를 돌려줍니다. 할 수 없는 거래면 LedgerError.
export function trade(ledger, { side, code, name, market, qty, price, fx, day }) {
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new LedgerError('수량은 1주 이상이어야 해요.');
  const t = { at: new Date().toISOString(), day, side, code, name, market, qty, price, fx, amount: toWon(qty, price, fx) };
  const next = { ...ledger, trades: [...ledger.trades, t] };
  account(next);
  return next;
}

// 백업 파일을 읽습니다. 다른 파일이거나 내용이 맞지 않으면 LedgerError.
export function parseBackup(text) {
  const bad = new LedgerError('모의투자 장부 백업 파일이 아니에요.');
  let l;
  try { l = JSON.parse(text); } catch { throw bad; }
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
  const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const ok = l?.version === 1 && Number.isSafeInteger(l.start) && l.start > 0 && Array.isArray(l.trades) &&
    l.trades.every((t) => t && ['buy', 'sell'].includes(t.side) && ['KR', 'US'].includes(t.market) &&
      str(t.code) && str(t.name) && /^\d{4}-\d\d-\d\d$/.test(t.day) && !Number.isNaN(Date.parse(t.at)) &&
      Number.isSafeInteger(t.qty) && t.qty > 0 && pos(t.price) && pos(t.fx) && t.amount === toWon(t.qty, t.price, t.fx));
  if (!ok) throw bad;
  try { account(l); } catch { throw bad; }
  return { version: 1, start: l.start, trades: l.trades };
}
