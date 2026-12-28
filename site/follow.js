// 기업 분석: data/ai/plans.json에 올라온 회사 목록을 따라 담는 규칙. 사고파는 계산은 mix.js가 합니다.
// 규칙은 { type: 'follow', model, assets, plans }입니다. assets는 지금까지 고른 적이 있는 모든 회사,
// plans는 [{ at: 고른 시각, weights: { 종목 코드: 비율 } }]입니다. 새 목록이 나오면 그 뒤 종가로 바꿔 담습니다.
import { LedgerError } from './ledger.js';

export const MODELS = {
  numbers: { name: '숫자 규칙', about: '공시 숫자 다섯 가지로 순위를 매겨 높은 10곳을 똑같이 담아요.', when: '3·6·9·12월에 새로 고르고,' },
  ai: { name: 'AI 분석', about: '숫자로 20곳을 추린 뒤, AI가 사업보고서를 읽고 10곳을 골라 똑같이 담아요.', when: 'AI가 새로 분석한 목록이 올라오면' },
};

export function followRule(model, plans) {
  const list = plans?.[model] ?? [], assets = new Map();
  for (const { picks } of list) for (const { code, name } of picks) assets.set(code, { code, name, market: 'US', source: 'us' });
  return checkFollow({ type: 'follow', model, assets: [...assets.values()], plans: list.map(({ at, picks }) => ({ at, weights: Object.fromEntries(picks.map((p) => [p.code, p.weight])) })) });
}

export function checkFollow(r) {
  const str = (v) => typeof v === 'string' && v.length > 0 && v.length < 200, codes = new Set(Array.isArray(r.assets) ? r.assets.map((a) => a?.code) : []);
  const ok = Object.hasOwn(MODELS, r.model) && codes.size > 0 && codes.size === r.assets.length &&
    r.assets.every((a) => str(a.code) && str(a.name) && a.market === 'US' && a.source === 'us') &&
    Array.isArray(r.plans) && r.plans.length > 0 && r.plans.every((p) => p && !Number.isNaN(Date.parse(p.at)) && p.weights && typeof p.weights === 'object' &&
      Object.entries(p.weights).every(([code, w]) => codes.has(code) && Number.isInteger(w) && w > 0) && Object.values(p.weights).reduce((a, b) => a + b, 0) <= 100);
  if (!ok) throw new LedgerError('고른 회사 목록을 받지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요.');
  return { type: 'follow', model: r.model, assets: r.assets.map(({ code, name, market, source }) => ({ code, name, market, source })), plans: r.plans.map(({ at, weights }) => ({ at, weights: { ...weights } })) };
}

export const describeFollow = (r) => `${MODELS[r.model].about} ${MODELS[r.model].when} 다음 거래일 종가부터 바꿔 담아요.`;
