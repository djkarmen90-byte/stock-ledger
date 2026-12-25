"""날짜별 종가를 종목별로 다시 묶어 site/data/series에 씁니다. 자동매매가 한 종목의 지난 종가를 가볍게 받는 데 씁니다.

배포할 때마다 새로 만들고 저장소에는 올리지 않습니다.
series/<이름>/<번호>.json = {"days": [[날짜, 마감 시각], …], "closes": {종목 코드: [날짜 순서대로의 종가, 없으면 null]},
                             "pays": {종목 코드: [[배당락일, 1주당 금액], …]}, "paysFrom": 이날 뒤의 배당이 모두 있음}
번호는 종목 코드로 정합니다. shard_of는 site/auto.js의 shardOf와 같아야 합니다.
"""
import shutil

from update import DATA, read, write

SHARDS = 256
SERIES = DATA / "series"


def shard_of(code):
    number = 0
    for c in code:
        number = (number * 31 + ord(c)) % SHARDS
    return number


def main():
    shutil.rmtree(SERIES, ignore_errors=True)
    for name, days in read(DATA / "history" / "index.json", {}).items():
        dividends = read(DATA / "dividends" / f"{name}.json", {"from": "", "pays": {}})
        shards = [{"days": days, "closes": {}, "pays": {}, "paysFrom": dividends["from"]} for _ in range(SHARDS)]
        for i, (day, _) in enumerate(days):
            for code, close in read(DATA / "history" / name / f"{day}.json", {}).items():
                shards[shard_of(code)]["closes"].setdefault(code, [None] * len(days))[i] = close
        for code, pays in dividends["pays"].items():
            shards[shard_of(code)]["pays"][code] = pays
        for n, shard in enumerate(shards):
            write(SERIES / name / f"{n}.json", shard)


if __name__ == "__main__":
    main()
