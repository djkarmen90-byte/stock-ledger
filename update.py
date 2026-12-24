"""종가와 환율을 받아 site/data에 저장합니다. GitHub Actions가 하루 네 번 실행합니다."""
import json
import sys
from datetime import date, timedelta
from pathlib import Path

import prices

DATA = Path(__file__).parent / "site" / "data"
TOO_OLD = timedelta(days=12)  # 명절 연휴보다 길게 멈추면 고장으로 본다.


def book_json(result, least):
    day, book = result
    if len(book) < least:
        raise prices.PriceError(f"종목이 {len(book)}개뿐이에요. 자료가 덜 온 것 같아요.")
    return {"day": day, "stocks": [[c, r["name"], r["close"]] for c, r in book.iterrows()]}


def fx_json(result):
    return {"day": result[0], "rate": result[1]}


JOBS = {
    "kr.json": lambda: book_json(prices.official_close(), 2000),
    "kr_etf.json": lambda: book_json(prices.kr_etfs(), 800),
    "us.json": lambda: book_json(prices.us_prices(), 10000),
    "fx.json": lambda: fx_json(prices.usd_krw()),
}


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    broken = []
    for name, job in JOBS.items():
        path = DATA / name
        old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        try:
            new = job()
            if old is None or new["day"] >= old["day"]:
                path.write_text(json.dumps(new, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                old = new
            print(f"{name}: {old['day']}")
        except Exception as e:  # 하나가 실패해도 나머지는 새로 받고, 실패한 것은 예전 값을 둔다.
            print(f"::warning::{name}: {e} (저장된 날짜: {old['day'] if old else '없음'})")
        if old is None or date.today() - date.fromisoformat(old["day"]) > TOO_OLD:
            broken.append(name)
    if broken:
        sys.exit(f"종가를 오래 받지 못했어요: {', '.join(broken)}")


if __name__ == "__main__":
    main()
