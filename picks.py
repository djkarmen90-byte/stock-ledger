"""공시 숫자로 회사를 골라 site/data/ai/plans.json에 더합니다. 3·6·9·12월의 첫 미국 종가가 나오면 새로 고릅니다.

파일 모양: {"numbers": [{"at": 고른 시각, "day": 쓴 종가의 날짜, "picks": [{code, name, weight, score, ...}]}, ...]}
한 번 고른 목록은 고치지 않습니다. 앱은 고른 시각 뒤에 나온 종가로만 사고팝니다.

숫자 규칙: 다섯 가지를 회사끼리 견준 순위(0~100)로 바꿔 평균을 내고, 높은 10곳을 10%씩 담습니다.
최근 1년 매출 증가율, 이익률, 이익률이 1년 전보다 나아진 정도, 시가총액 대비 순이익, 시가총액 대비 잉여현금흐름.
"""
import json
from datetime import datetime, timezone
from pathlib import Path

PLANS = Path(__file__).parent / "site" / "data" / "ai" / "plans.json"
SIZE = 10
SCREEN = 20  # AI 분석에서 보고서를 읽을 회사 수


def period(day):
    """그날이 속한 분기의 첫 달. 12월에 고른 목록은 2월까지 쓴다."""
    year, month = int(day[:4]), int(day[5:7])
    return f"{year - (month < 3)}-{(month // 3 * 3) or 12:02d}"


def ranks(values):
    """가장 큰 값이 100, 가장 작은 값이 0. 값이 없으면 50."""
    known = sorted(v for v in values.values() if v is not None)
    place = lambda v: 100 * (sum(k < v for k in known) + sum(k <= v for k in known) - 1) / 2 / (len(known) - 1)
    return {code: 50 if v is None else place(v) for code, v in values.items()}


def facts(m, price):
    value = m["shares"] * price if m["shares"] else None
    part = lambda n: round(n / value, 4) if value and n is not None else None
    better = round(m["margin"] - m["marginBefore"], 4) if None not in (m["margin"], m["marginBefore"]) else None
    return {"growth": m["growth"], "margin": m["margin"], "better": better, "earnings": part(m["net"]), "cash": part(m["fcf"])}


def by_numbers(companies, stocks, size=SIZE):
    prices = {code: (name, price) for code, name, price in stocks}
    table = {code: facts(m, prices[code][1]) for code, m in companies.items() if code in prices}
    parts = [ranks({code: f[key] for code, f in table.items()}) for key in ("growth", "margin", "better", "earnings", "cash")]
    score = {code: sum(p[code] for p in parts) / len(parts) for code in table}
    best = sorted(score, key=lambda code: (-score[code], code))[:size]
    return [{"code": c, "name": prices[c][0], "weight": 100 // SIZE, "score": round(score[c]), **table[c]} for c in best]


def main(companies, book, now=None):
    plans = json.loads(PLANS.read_text(encoding="utf-8")) if PLANS.exists() else {}
    done = plans.setdefault("numbers", [])
    if done and period(done[-1]["day"]) == period(book["day"]):
        return
    at = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    done.append({"at": at, "day": book["day"], "picks": by_numbers(companies, book["stocks"])})
    PLANS.write_text(json.dumps(plans, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"새로 고른 회사: {', '.join(p['code'] for p in done[-1]['picks'])}")
