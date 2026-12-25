// 여러 모의투자 계좌. 백업 파일에 들어 있는 계좌 목록을 확인합니다.
import { LedgerError, parseLedger } from './ledger.js';
import { checkAuto } from './auto.js';

export const MAX_ACCOUNTS = 10;

// { current, list: [{ id, name, ledger }] }를 확인해 돌려줍니다. 맞지 않으면 LedgerError.
export function parseAccounts(data) {
  const bad = new LedgerError('백업 파일의 계좌 내용이 올바르지 않아요.');
  const list = data?.list;
  const ok = Array.isArray(list) && list.length > 0 && list.length <= MAX_ACCOUNTS &&
    list.every((a) => a && /^[1-9]\d{0,8}$/.test(a.id) && typeof a.name === 'string' && a.name.length > 0 && a.name.length <= 60) &&
    new Set(list.map((a) => a.id)).size === list.length && list.some((a) => a.id === data.current);
  if (!ok) throw bad;
  return {
    current: data.current,
    list: list.map(({ id, name, ledger }) => ({ id, name, ledger: { ...parseLedger(ledger), ...(ledger.auto && { auto: checkAuto(ledger.auto) }) } })),
  };
}
