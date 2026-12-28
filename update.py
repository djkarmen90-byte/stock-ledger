"""종가와 환율을 받아 site/data에 저장합니다. GitHub Actions가 하루 네 번 실행합니다.

- kr.json, kr_etf.json, us.json, fx.json: 가장 최근 값 (화면 표시용)
- history/<이름>/<날짜>.json: 날짜별 종가 (대기 중인 주문을 맞는 날의 종가로 체결하는 데 씀)
- dividends/<이름>.json: 종목별 배당과 분배금 (dividends.py)
- ai/: 미국 기업의 공시 숫자, 고른 회사, AI 예측의 채점 결과 (fundamentals.py, picks.py, forecasts.py)
- history/index.json: 저장된 날짜와 장 마감 시각, history/fx.json: 날짜별 환율
"""
import json
import sys
from datetime import date, timedelta
from pathlib import Path

import dividends
import forecasts
import fundamentals
import picks
import prices

DATA = Path(__file__).parent / "site" / "data"
TOO_OLD = timedelta(days=12)  # 명절 연휴보다 길게 멈추면 고장으로 본다.
KEEP_DAYS = 272  # 날짜별 종가를 보관할 거래일 수 (1년 + 20일 평균을 내는 데 쓰는 앞의 20일)

# 이름: (받는 함수, 이보다 적으면 자료가 덜 온 것으로 보는 종목 수)
BOOKS = {
    "kr": (prices.kr_stocks, 2000),
    "kr_etf": (prices.kr_etfs, 800),
    "us": (prices.us_prices, 10000),
}


def read(path, default=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def copied(name, day, book, saved):
    """앞날 가격이 날짜만 바뀌어 온 것인지. 보통은 열에 아홉 종목의 가격이 바뀐다."""
    before = max((d for d in saved if d < day), default=None)
    old = read(DATA / "history" / name / f"{before}.json", {}) if before else {}
    both = [(old[code], price) for code, price in book["close"].items() if code in old]
    return len(both) > 0 and sum(a == b for a, b in both) > 0.8 * len(both)


def update_book(name, fetch, least):
    index = read(DATA / "history" / "index.json", {})
    saved = dict(index.get(name, []))
    snapshots = [(at, book) for at, book in fetch() if len(book) >= least]
    snapshots = [(at, book) for at, book in snapshots if at[:10] in saved or not copied(name, at[:10], book, saved)]
    if not snapshots:
        raise prices.PriceError("종목 수가 너무 적거나 앞날과 가격이 같아요. 자료가 덜 온 것 같아요.")
    for closed_at, book in snapshots:
        day = closed_at[:10]
        if day not in saved:  # 확정된 종가는 다시 쓰지 않는다.
            write(DATA / "history" / name / f"{day}.json", dict(zip(book.index, book["close"].tolist())))
            saved[day] = closed_at
    for day in sorted(saved)[:-KEEP_DAYS]:
        del saved[day]
        (DATA / "history" / name / f"{day}.json").unlink(missing_ok=True)
    index[name] = sorted(saved.items())
    write(DATA / "history" / "index.json", index)

    closed_at, book = snapshots[0]
    old = read(DATA / f"{name}.json")
    if old is None or closed_at[:10] > old["day"]:
        write(DATA / f"{name}.json", {"day": closed_at[:10], "stocks": [[c, r["name"], r["close"]] for c, r in book.iterrows()]})


def update_dividends(name):
    """새 거래일이 저장됐을 때만 받는다. 종목마다 한 번씩 물어봐야 해서 몇 분 걸린다."""
    days = [day for day, _ in read(DATA / "history" / "index.json", {}).get(name, [])]
    path = DATA / "dividends" / f"{name}.json"
    old = read(path, {"day": "", "pays": {}})
    if not days or old["day"] >= days[-1]:
        return
    closes = {day: read(DATA / "history" / name / f"{day}.json") for day in [days[0], *days[-dividends.WINDOW:]]}
    write(path, {"from": old.get("from", days[0]), "day": days[-1], "pays": dividends.collect(name, days[-1], closes, old["pays"])})


def update_fx():
    path = DATA / "history" / "fx.json"
    rates = {**prices.usd_krw(), **read(path, {})}
    rates = dict(sorted(rates.items())[-(KEEP_DAYS + 40):])  # 환율은 휴장일에도 있어서 넉넉히 둔다.
    write(path, rates)
    day = max(rates)
    write(DATA / "fx.json", {"day": day, "rate": rates[day]})


def main():
    jobs = {name: lambda name=name, job=job: update_book(name, *job) for name, job in BOOKS.items()}
    jobs["fx"] = update_fx
    broken = []
    for name, job in jobs.items():
        error = ""
        try:
            job()
        except Exception as e:  # 하나가 실패해도 나머지는 새로 받고, 실패한 것은 예전 값을 둔다.
            error = f" ::warning::{name}: {e}"
        latest = read(DATA / f"{name}.json")
        print(f"{name}: {latest['day'] if latest else '없음'}")
        if error:
            print(error.strip())
        if latest is None or date.today() - date.fromisoformat(latest["day"]) > TOO_OLD:
            broken.append(name)
    for name in BOOKS:
        try:
            update_dividends(name)
        except Exception as e:  # 다음 실행에서 다시 받는다.
            print(f"::warning::{name} 배당: {e}")
        print(f"{name} 배당: {read(DATA / 'dividends' / f'{name}.json', {'day': '없음'})['day']}")
    try:
        book = read(DATA / "us.json")
        companies = fundamentals.main(book["day"])
        picks.main(companies, book)
        forecasts.grade(companies)
    except Exception as e:  # 다음 실행에서 다시 한다.
        print(f"::warning::기업 분석: {e}")
    if broken:
        sys.exit(f"종가를 오래 받지 못했어요: {', '.join(broken)}")


if __name__ == "__main__":
    main()
