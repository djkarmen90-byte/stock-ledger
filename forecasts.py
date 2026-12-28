"""AI 분석을 앱에 올리고, 예측을 SEC 숫자로 채점합니다.

올리기는 분기마다 한 번 손으로 합니다: python forecasts.py <분석.json> <filings.py가 만든 index.json>
분석.json: [{code, scores: {direction, moat, risk: {score: 1~5, why}}, why, predictions: [{metric, compare, value, end, probability}]}]
기준은 research/rubric.md에 있습니다. 올릴 때 두 파일에 한 덩어리씩 더하고, 한 번 올린 것은 고치지 않습니다.

- site/data/ai/plans.json의 "ai": 담을 10곳. picks.py의 "numbers"와 같은 모양
- site/data/ai/reports.json: 읽은 20곳의 점수, 근거, 예측
- site/data/ai/results.json: {예측 id: {result, value, end, at}}. 채점은 update.py가 날마다 부르고, 한 번 채점한 것은 다시 쓰지 않습니다.
"""
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import picks

DATA = Path(__file__).parent / "site" / "data"
REPORTS = DATA / "ai" / "reports.json"
RESULTS = DATA / "ai" / "results.json"
ITEMS = ("direction", "moat", "risk")
COMPARE = {">=": lambda a, b: a >= b, "<=": lambda a, b: a <= b}
METRICS = ("quarterGrowth", "growth", "margin")
NEAR = 20  # 회계 분기가 끝나는 날은 해마다 며칠씩 움직인다.
TOO_LATE = 200  # 분기가 끝나고 이만큼 지나도 숫자가 없으면 채점하지 못한 것으로 둔다.


def read(path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def stamp(now):
    return now.strftime("%Y-%m-%dT%H:%M:%SZ")


def check(company, today):
    code, scores, predictions = company["code"], company["scores"], company["predictions"]
    ok = set(scores) == set(ITEMS) and all(s["score"] in range(1, 6) and s["why"] for s in scores.values()) and company["why"] and predictions and \
        all(p["metric"] in METRICS and p["compare"] in COMPARE and 5 <= p["probability"] <= 95 and isinstance(p["value"], (int, float)) for p in predictions)
    if not ok:
        raise ValueError(f"{code}: 점수나 예측이 기준표와 달라요.")
    # 이미 끝난 분기도 회사가 실적을 내기 전이면 예측이다. 숫자가 나와 있는 분기는 publish에서 막는다.
    if any((today - date.fromisoformat(p["end"])).days > 60 for p in predictions):
        raise ValueError(f"{code}: 기한이 지난 예측이 있어요.")


def publish(analysis, filings, now=None):
    now = now or datetime.now(timezone.utc)
    book, companies = read(DATA / "us.json", None), read(DATA / "ai" / "fundamentals.json", None)["companies"]
    plans, reports = read(picks.PLANS, {}), read(REPORTS, [])
    period = picks.period(book["day"])
    if any(r["period"] == period for r in reports) or any(picks.period(p["day"]) == period for p in plans.get("ai", [])):
        raise ValueError(f"{period} 분석은 이미 올렸어요. 한 번 올린 것은 고치지 않아요.")
    screened = {p["code"]: p for p in picks.by_numbers(companies, book["stocks"], picks.SCREEN)}
    if sorted(screened) != sorted(c["code"] for c in analysis):
        raise ValueError("숫자로 추린 20곳과 분석한 회사가 달라요.")
    rows = []
    for c in analysis:
        code, m, pick = c["code"], companies[c["code"]], screened[c["code"]]
        check(c, now.date())
        if any(p["end"] <= m["end"] or m[p["metric"]] is None for p in c["predictions"]):
            raise ValueError(f"{code}: 이미 숫자가 나온 분기를 예측했어요.")
        text = sum(s["score"] for s in c["scores"].values()) / (5 * len(ITEMS)) * 100
        rows.append({
            "code": code, "name": pick["name"], "score": round((pick["score"] + text) / 2, 1), "numbers": pick["score"], "text": round(text, 1),
            "scores": {k: c["scores"][k] for k in ITEMS}, "why": c["why"], "basis": m["basis"], "end": m["end"],
            "filings": [{k: f[k] for k in ("form", "filed", "period", "url")} for f in filings[code]],
            "predictions": [{"id": f"{period}:{code}:{i}", **{k: p[k] for k in ("metric", "compare", "value", "end", "probability")}, "now": m[p["metric"]]}
                            for i, p in enumerate(c["predictions"], 1)],
        })
    rows.sort(key=lambda r: (-(r["numbers"] + r["text"]), -r["text"], r["code"]))
    for i, r in enumerate(rows):
        r["picked"] = i < picks.SIZE
    at = stamp(now)
    plans.setdefault("ai", []).append({"at": at, "day": book["day"], "picks": [{**screened[r["code"]], "score": round(r["score"])} for r in rows if r["picked"]]})
    reports.append({"at": at, "day": book["day"], "period": period, "from": len(companies), "companies": rows})
    write(REPORTS, reports)
    write(picks.PLANS, plans)
    write(RESULTS, read(RESULTS, {}))  # 채점한 것이 없어도 앱이 읽을 파일은 있어야 한다.
    for r in rows:
        print("담음" if r["picked"] else "    ", r["code"], r["numbers"], r["text"], r["score"])


def judge(p, basis, m, today):
    """채점 결과. 아직 숫자가 없으면 None"""
    gap = (date.fromisoformat(m["end"]) - date.fromisoformat(p["end"])).days if m else -NEAR - 1
    if gap < -NEAR:
        return {"result": "none"} if (today - date.fromisoformat(p["end"])).days > TOO_LATE else None
    # 기한이 지난 분기의 숫자만 있거나, 이익률을 계산하는 이익의 종류가 바뀌면 견줄 수 없다.
    if gap > NEAR or p["metric"] == "margin" and m["basis"] != basis:
        return {"result": "none"}
    value = m[p["metric"]]
    if value is None:
        return {"result": "none"} if (today - date.fromisoformat(p["end"])).days > TOO_LATE else None
    return {"result": "hit" if COMPARE[p["compare"]](value, p["value"]) else "miss", "value": value, "end": m["end"]}


def grade(companies, now=None):
    now = now or datetime.now(timezone.utc)
    results, new = read(RESULTS, {}), {}
    for report in read(REPORTS, []):
        for c in report["companies"]:
            for p in c["predictions"]:
                if p["id"] not in results and (found := judge(p, c["basis"], companies.get(c["code"]), now.date())):
                    new[p["id"]] = {**found, "at": stamp(now)}
    if new:
        write(RESULTS, {**results, **new})
        print(f"채점한 예측: {len(new)}개")


if __name__ == "__main__":
    publish(*(json.loads(Path(p).read_text(encoding="utf-8")) for p in sys.argv[1:3]))
