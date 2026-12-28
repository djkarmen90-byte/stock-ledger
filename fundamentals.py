"""미국 기업의 공시 숫자를 SEC(data.sec.gov)에서 받아 site/data/ai/fundamentals.json에 저장합니다.
미국 종가가 새로 나온 날마다 update.py가 부릅니다. {"day": 종가 날짜, "companies": {종목 코드: 숫자}}

회사 목록은 research/universe.json입니다. 분기 값은 공시에 있는 기간 값에서 구하고(4분기 = 1년 - 9개월),
최근 1년은 마지막 네 분기를 더한 것입니다. 회사마다 쓰는 항목 이름이 달라서 여러 이름을 차례로 찾습니다.
"""
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import requests

ROOT = Path(__file__).parent
OUT = ROOT / "site" / "data" / "ai" / "fundamentals.json"

REVENUE = ["Revenues", "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"]
OPERATING = ["OperatingIncomeLoss"]
PRETAX = ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
          "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"]
NET = ["ProfitLoss", "NetIncomeLoss"]
CASH_IN = ["NetCashProvidedByUsedInOperatingActivitiesContinuingOperations", "NetCashProvidedByUsedInOperatingActivities"]
CAPEX = ["PaymentsToAcquireOtherPropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquirePropertyPlantAndEquipment"]
SHARES = ["WeightedAverageNumberOfDilutedSharesOutstanding"]

lock, last = threading.Lock(), [0.0]


def get(url):
    for i in range(4):
        with lock:  # SEC는 1초에 10번까지 허용한다. 넉넉히 6번 아래로 보낸다.
            time.sleep(max(0, last[0] + 0.17 - time.time()))
            last[0] = time.time()
        try:
            r = requests.get(url, headers={"User-Agent": "stock-ledger research script"}, timeout=30)
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError):
            if i == 3:
                raise
            time.sleep(3 * (i + 1))


def days(a, b):
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def quarters(facts, tags, unit="USD"):
    """{분기가 끝난 날: 값}. 뒤에 적은 이름의 값을 먼저 쓰고, 고쳐서 다시 낸 값은 마지막 것을 쓴다."""
    out = {}
    for tag in tags:
        spans = {}
        for f in sorted(facts.get(tag, {}).get("units", {}).get(unit, []), key=lambda f: f["filed"]):
            if f.get("start") and f["form"][:4] in ("10-K", "10-Q"):
                spans[f["start"], f["end"]] = f["val"]
        found = {}
        for (start, end), value in spans.items():
            if days(start, end) > 120 and unit == "USD":  # 누적 값에서 앞 기간을 뺀다.
                before = [(e, v) for (s, e), v in spans.items() if s == start and 80 <= days(e, end) <= 120]
                if before:
                    found.setdefault(end, value - before[0][1])
        found.update({end: value for (start, end), value in spans.items() if 80 <= days(start, end) <= 120})
        out.update(found)
    return dict(sorted(out.items()))


def last_year(q, back=0):
    """마지막 네 분기의 합. back=1이면 그 앞의 1년. 분기가 비어 있으면 None."""
    ends = list(q)[len(q) - 4 * back - 4:len(q) - 4 * back]
    if len(ends) < 4 or any(not 80 <= days(a, b) <= 120 for a, b in zip(ends, ends[1:])):
        return None
    return sum(q[e] for e in ends)


def trailing(facts, tags):
    """최근 1년 합. 분기로 나눌 수 없으면 '지난 1년 + 올해 누적 - 지난해 같은 때까지 누적'으로 구한다."""
    total = last_year(quarters(facts, tags))
    if total is not None:
        return total
    for tag in reversed(tags):
        spans = {(f["start"], f["end"]): f["val"] for f in facts.get(tag, {}).get("units", {}).get("USD", []) if f.get("start")}
        if not spans:
            continue
        now = max(spans, key=lambda x: (x[1], days(*x)))
        year = [v for (a, b), v in spans.items() if 350 <= days(a, b) <= 380 and abs(days(b, now[0])) <= 7]
        same = [v for (a, b), v in spans.items() if abs(days(a, b) - days(*now)) <= 7 and 355 <= days(b, now[1]) <= 375]
        if 350 <= days(*now) <= 380:
            return spans[now]
        if year and same:
            return year[0] + spans[now] - same[0]
    return None


def share_count(facts):
    """{날짜: 주식 수}. 주식 수를 하나로 적지 않는 회사는 순이익을 주당 순이익으로 나눈다."""
    found = quarters(facts, SHARES, "shares")
    if found:
        return {end: n * 1e6 if n < 1e6 else n for end, n in found.items()}  # 백만 주 단위로 적은 회사가 있다.
    profit = {(f["start"], f["end"]): f["val"] for f in facts["NetIncomeLoss"]["units"]["USD"] if f.get("start")}
    eps = facts.get("EarningsPerShareDiluted", {}).get("units", {}).get("USD/shares", [])
    return dict(sorted((f["end"], profit[f["start"], f["end"]] / f["val"]) for f in eps if f["val"] and (f.get("start"), f["end"]) in profit))


def balance(facts, tags, end):
    """그날의 잔액. 앞에 적은 이름부터 찾는다."""
    for tag in tags:
        for f in facts.get(tag, {}).get("units", {}).get("USD", []):
            if f["end"] == end and not f.get("start"):
                return f["val"]
    return None


def ratio(a, b):
    return round(a / b, 4) if a is not None and b else None


def measure(facts):
    g = facts["facts"]["us-gaap"]
    revenue, net = quarters(g, REVENUE), quarters(g, NET)
    operating, basis = quarters(g, OPERATING), "영업이익"
    if last_year(operating) is None or list(operating)[-1] != list(revenue)[-1]:
        operating, basis = quarters(g, PRETAX), "세전이익"  # 영업이익을 따로 적지 않는 회사
    flow, spent, shares = trailing(g, CASH_IN), trailing(g, CAPEX), share_count(g)
    end = list(revenue)[-1]
    year_ago = next((v for e, v in revenue.items() if 355 <= days(e, end) <= 375), None)
    ends = list(revenue)[-9:]
    growth = [ratio(revenue[e] - p, p) for e in ends if (p := next((v for x, v in revenue.items() if 355 <= days(x, e) <= 375), None))]
    ttm, before, op, op_before = last_year(revenue), last_year(revenue, 1), last_year(operating), last_year(operating, 1)
    cash = (balance(g, ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"], end) or 0) + \
        (balance(g, ["MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent", "OtherShortTermInvestments"], end) or 0) + \
        (balance(g, ["MarketableSecuritiesNoncurrent", "LongTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"], end) or 0)
    long_debt = balance(g, ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermDebt", "LongTermNotesAndLoans"], end)
    whole = balance(g, ["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], end)
    debt = whole if long_debt is None else long_debt + (balance(g, ["LongTermDebtCurrent", "DebtCurrent", "NotesPayableCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"], end) or 0)
    old_shares = next((v for e, v in shares.items() if 355 <= days(e, list(shares)[-1]) <= 375), None) if shares else None
    return {
        "end": end, "revenue": ttm, "growth": ratio(ttm - before, before) if ttm and before else None,
        "quarterGrowth": ratio(revenue[end] - year_ago, year_ago) if year_ago else None, "growths": growth[-5:],
        "basis": basis, "margin": ratio(op, ttm), "marginBefore": ratio(op_before, before),
        "quarterMargin": ratio(operating.get(end), revenue[end]), "net": last_year(net),
        "fcf": flow - spent if flow is not None and spent is not None else None, "capex": spent,
        "cash": cash, "debt": debt, "shares": round(list(shares.values())[-1]) if shares else None,
        "sharesGrowth": ratio(list(shares.values())[-1] - old_shares, old_shares) if old_shares else None,
    }


def main(day):
    """숫자를 새로 받아 저장하고 돌려준다. 이미 받은 날이면 저장한 것을 쓴다."""
    companies = json.loads((ROOT / "research" / "universe.json").read_text(encoding="utf-8"))
    saved = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"day": "", "companies": {}}
    old = saved["companies"]
    if saved["day"] >= day:
        return old

    def one(c):
        try:
            return c["code"], measure(get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c['cik']:010d}.json"))
        except Exception as e:  # 하나가 실패하면 그 회사만 예전 값을 둔다.
            print(f"::warning::{c['code']} 공시: {e!r}")
            return c["code"], old.get(c["code"])

    with ThreadPoolExecutor(4) as pool:
        out = {code: m for code, m in pool.map(one, companies) if m}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"day": day, "companies": out}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"공시 숫자: {len(out)}개 회사")
    return out
