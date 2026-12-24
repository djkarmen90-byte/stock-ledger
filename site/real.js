// 실제로 보유한 주식. 종목마다 수량과 평단가만 저장하고, 모의투자 장부와 섞지 않습니다.
// avg는 그 나라 통화(국내는 원, 미국은 달러), fx는 살 때의 환율입니다. fx가 null이면 지금 환율로 계산합니다.
import { LedgerError, toWon } from './ledger.js';

const positive = (v, max) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max;

export function checkHolding(h) {
  if (!positive(h.qty, 1e9)) throw new LedgerError('수량을 0보다 크게 입력해 주세요.');
  if (!positive(h.avg, 1e9)) throw new LedgerError('평단가를 0보다 크게 입력해 주세요.');
  if (h.market === 'US' && h.fx !== null && !(positive(h.fx, 5000) && h.fx >= 500)) throw new LedgerError('산 환율은 500원에서 5,000원 사이로 입력하거나 비워 두세요.');
  return { code: h.code, name: h.name, market: h.market, qty: h.qty, avg: h.avg, fx: h.market === 'US' ? h.fx : null };
}

// 같은 종목이 있으면 바꾸고, 없으면 더합니다.
export function putHolding(list, h) {
  const next = checkHolding(h);
  return list.some((x) => x.code === h.code) ? list.map((x) => (x.code === h.code ? next : x)) : [...list, next];
}

// 원화로 계산한 산 금액과 평가 금액. 미국 주식인데 환율이 없으면 null.
export function valueHolding(h, price, fxNow) {
  const fx = h.market === 'US' ? fxNow : 1;
  if (!fx) return null;
  return { cost: toWon(h.qty, h.avg, h.fx ?? fx), value: toWon(h.qty, price ?? h.avg, fx) };
}

export function parseHoldings(list) {
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200;
  if (!Array.isArray(list) || !list.every((h) => h && str(h.code) && str(h.name) && ['KR', 'US'].includes(h.market)) ||
    new Set(list.map((h) => h.code)).size !== list.length) throw new LedgerError('실제 보유 내용이 올바르지 않아요.');
  return list.map((h) => checkHolding({ ...h, fx: h.fx ?? null }));
}
