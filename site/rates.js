// 모의투자 매매 수수료, 매도 세금, 배당 세금의 비율(%). 설정에서 바꾸고, 새로 체결되는 거래와 새로 받는 배당에만 씁니다.
import { LedgerError } from './ledger.js';

export const DEFAULT_RATES = {
  KR: { fee: 0.015, tax: 0.2, dividend: 15.4 }, // 배당 세금: 배당소득세 14 + 지방소득세 1.4. 매도 세금: 2026년 코스피(거래세 0.05 + 농어촌특별세 0.15), 코스닥(0.20)
  US: { fee: 0.25, tax: 0.00206, dividend: 15 }, // 배당 세금: 미국에서 떼는 15. 매도 세금: 미국 SEC 수수료, 100만 달러당 20.60달러 (2026년 4월부터)
};

// 배당 세금이 없던 때 저장한 비율에는 기본값을 넣습니다.
export function checkRates(r) {
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10;
  if (!['KR', 'US'].every((m) => r?.[m] && ok(r[m].fee) && ok(r[m].tax))) throw new LedgerError('비율은 0%에서 10% 사이로 입력해 주세요.');
  const [KR, US] = ['KR', 'US'].map((m) => ({ fee: r[m].fee, tax: r[m].tax, dividend: r[m].dividend ?? DEFAULT_RATES[m].dividend }));
  if (![KR, US].every(({ dividend: v }) => typeof v === 'number' && v >= 0 && v <= 50)) throw new LedgerError('배당 세금은 0%에서 50% 사이로 입력해 주세요.');
  return { KR, US };
}
