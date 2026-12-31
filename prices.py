"""국내·미국 종가와 환율을 가져옵니다.

[국내]

네이버의 날짜별 시세(read_market)는 종가에 장 마감 뒤 거래가 섞여 공식 종가와 다릅니다.
그래서 종가는 FinanceDataReader 프로젝트가 올려 두는 거래소 자료에서 읽습니다.
이 자료는 장중 값이거나 다른 날짜의 값일 때가 있어, 네이버의 거래일·시가·거래량으로 검증합니다.

[국내 ETF]
StockListing('ETF/KR')(네이버)로 전 종목을 한 번에 받습니다. 목록에 날짜가 없어서 네이버의 날짜별 종가와
맞춰 보고 어느 날의 종가인지 정합니다.

[미국]
네이버 증권의 미국 주식·ETF 목록에서 정규장 종가를 한 번에 받습니다. 장이 열려 있을 때는 받지 않습니다.

[환율]
DataReader(야후)의 원/달러 환율 중 하루가 끝난 마지막 값을 씁니다.
"""
import io
import math
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta, timezone
from time import sleep
from zoneinfo import ZoneInfo

import FinanceDataReader as fdr
import pandas as pd
import requests

KST = ZoneInfo("Asia/Seoul")
KRX_URL = (
    "https://raw.githubusercontent.com/FinanceData/fdr_krx_data_cache"
    "/refs/heads/master/data/listing/krx/{}.csv"
)
CHECK_CODES = ["005930", "000660"]  # 매일 거래가 많은 삼성전자, SK하이닉스
MARKET_CLOSED = time(15, 40)
CHECK_ETFS = ["069500", "360750", "133690"]  # KODEX 200, TIGER 미국S&P500, TIGER 미국나스닥100
US_LISTS = [
    "https://api.stock.naver.com/stock/exchange/NASDAQ/marketValue",
    "https://api.stock.naver.com/stock/exchange/NYSE/marketValue",
    "https://api.stock.naver.com/stock/exchange/AMEX/marketValue",
    "https://api.stock.naver.com/etf/marketValue",
]
LOOKBACK_DAYS = 12


KR_CLOSE = "{}T15:30:00+09:00"

# 종가 자료는 모두 (장 마감 시각, 종목별 name·close 표)의 목록이고, 최근 날짜가 먼저입니다.


class PriceError(Exception):
    """확정된 종가를 구하지 못했을 때."""


class MarketOpen(PriceError):
    """장이 열려 있어 새 종가가 아직 없을 때. 고장이 아니다."""


def read_market(code, start):
    """네이버의 날짜별 시세. fdr.DataReader는 늘 6000일치를 달라고 해서 네이버가 거절한다(403)."""
    r = requests.get("https://fchart.stock.naver.com/sise.nhn", timeout=20, headers={"User-Agent": "Mozilla/5.0"},
                     params={"symbol": code, "timeframe": "day", "count": 60, "requestType": 0})
    r.raise_for_status()
    rows = [item.split("|") for item in re.findall(r'<item data="(.*?)"', r.text)]
    if not rows:
        raise ValueError(f"{code}: 날짜별 시세가 비어 있어요.")
    df = pd.DataFrame(rows, columns=["Date", "Open", "High", "Low", "Close", "Volume"])
    df = df.set_index(pd.to_datetime(df.pop("Date"), format="%Y%m%d")).astype(int).sort_index()
    return df.loc[start:]


def read_krx(day):
    """하루치 전 종목 자료. 파일이 없거나 아직 값이 비어 있으면 None."""
    r = requests.get(KRX_URL.format(day), timeout=20)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    df = pd.read_csv(io.BytesIO(r.content), dtype={"Code": str}).set_index("Code")
    for col in ["Open", "Close", "Changes", "Volume"]:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    if df.reindex(CHECK_CODES)["Close"].isna().any():
        return None
    return df


def read_official(day, tries=3):
    """거래소 사이트에서 직접 받은 하루치 전 종목 자료. 받지 못하면 None."""
    for i in range(tries):
        try:
            r = requests.post(
                "https://data.krx.co.kr/comm/bldAttendant/getJsonData.cmd", timeout=25,
                data={"bld": "dbms/MDC/STAT/standard/MDCSTAT01501", "locale": "ko_KR", "mktId": "ALL",
                      "trdDd": day.replace("-", ""), "share": "1", "money": "1", "csvxls_isNo": "false"},
                headers={"User-Agent": "Mozilla/5.0",
                         "Referer": "https://data.krx.co.kr/contents/MDC/MDI/mdiLoader/index.cmd?menuId=MDC0201020101"},
            )
            r.raise_for_status()
            df = pd.DataFrame(r.json()["OutBlock_1"]).set_index("ISU_SRT_CD")
            df = df[["ISU_ABBRV", "TDD_CLSPRC", "ACC_TRDVOL", "MKTCAP"]].set_axis(["Name", "Close", "Volume", "Marcap"], axis=1)
            for col in ["Close", "Volume", "Marcap"]:
                df[col] = pd.to_numeric(df[col].str.replace(",", ""), errors="coerce")
            df = df.sort_values("Marcap", ascending=False)  # 앱의 검색이 이 순서를 쓴다.
            return None if df.reindex(CHECK_CODES)["Close"].isna().any() else df
        except (requests.RequestException, ValueError, KeyError, AttributeError):  # 가끔 응답하지 않는다.
            if i < tries - 1:
                sleep(3)
    return None


def _matches(krx, market, day, col):
    ts = pd.Timestamp(day)
    return all(
        ts in market[c].index and krx.at[c, col] == market[c].at[ts, col]
        for c in CHECK_CODES
    )


def _book(names, close):
    df = pd.DataFrame({"name": names, "close": close}).dropna()
    df = df[df["close"] > 0]
    df["close"] = df["close"].astype(int)
    return df


def kr_stocks(now=None):
    """검증을 통과한 최근 거래일들의 국내 주식 종가."""
    now = now or datetime.now(KST)
    start = (now - timedelta(days=40)).strftime("%Y-%m-%d")
    today = now.strftime("%Y-%m-%d")
    try:
        with ThreadPoolExecutor(6) as pool:
            market = dict(zip(CHECK_CODES, pool.map(lambda c: read_market(c, start), CHECK_CODES)))
            days = [d.strftime("%Y-%m-%d") for d in market[CHECK_CODES[0]].index]
            days = [d for d in days if d <= today][-LOOKBACK_DAYS:]
            files = dict(zip(days, pool.map(read_krx, days)))
    except Exception as e:
        raise PriceError("시세 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.") from e

    found = []
    for i in range(len(days) - 1, -1, -1):
        day, krx = days[i], files[days[i]]
        closed = day < today or now.time() >= MARKET_CLOSED
        # 1) 거래량이 그날 최종 거래량과 같으면 마감 뒤 자료다.
        if closed and krx is not None and _matches(krx, market, day, "Volume"):
            found.append((KR_CLOSE.format(day), _book(krx["Name"], krx["Close"])))
            continue
        # 2) 아니면 거래소 사이트에서 그날 자료를 직접 받는다.
        official = read_official(day) if closed else None
        # 지난 날의 값은 확정된 것이고, 오늘 값은 아직 바뀔 수 있어 거래량으로 확인한다.
        if official is not None and (day < today or _matches(official, market, day, "Volume")):
            found.append((KR_CLOSE.format(day), _book(official["Name"], official["Close"])))
            continue
        # 3) 그것도 안 되면 다음 거래일 자료의 '종가 - 전일 대비'로 구한다.
        #    권리락이나 액면병합이 있던 종목은 기준가가 바뀌어 틀릴 수 있어서 마지막 방법으로만 쓴다.
        if i + 1 < len(days):
            nxt = files[days[i + 1]]
            if nxt is not None and _matches(nxt, market, days[i + 1], "Open"):
                close = nxt["Close"] - nxt["Changes"]
                if krx is not None:  # 다음 날 새로 상장한 종목은 뺀다.
                    close = close[close.index.isin(krx.index)]
                book = _book(nxt["Name"], close).reindex(nxt.index).dropna().astype({"close": int})
                found.append((KR_CLOSE.format(day), book))
    if found:
        return found
    raise PriceError("확정된 종가를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.")


def kr_etfs(now=None):
    """확정된 마지막 거래일과 그 전날의 국내 ETF 종가."""
    now = now or datetime.now(KST)
    today = now.strftime("%Y-%m-%d")
    start = (now - timedelta(days=30)).strftime("%Y-%m-%d")
    try:
        with ThreadPoolExecutor(3) as pool:
            closes = list(pool.map(lambda c: read_market(c, start)["Close"], CHECK_ETFS))
        etfs = fdr.StockListing("ETF/KR").set_index("Symbol")
    except Exception as e:
        raise PriceError("국내 ETF 목록을 받지 못했어요.") from e

    def is_close_of(price, day):
        return all(day in c.index and price.get(code) == c[day] for code, c in zip(CHECK_ETFS, closes))

    last, before = closes[0].index[-1], closes[0].index[-2]
    finished = last.strftime("%Y-%m-%d") < today or now.time() >= MARKET_CLOSED
    price, previous = etfs["Price"], etfs["Price"] - etfs["Change"]
    found = []
    if finished and is_close_of(price, last):
        found.append((KR_CLOSE.format(last.strftime("%Y-%m-%d")), _book(etfs["Name"], price)))
    if is_close_of(previous, before):  # '현재가 - 전일 대비'가 전날 종가다.
        found.append((KR_CLOSE.format(before.strftime("%Y-%m-%d")), _book(etfs["Name"], previous)))
    if found:
        return found
    raise PriceError("국내 ETF 종가의 날짜를 확인하지 못했어요.")


def usd_krw(now=None):
    """하루가 끝나 더는 바뀌지 않는 {날짜: 1달러의 원화 가격}."""
    now = now or datetime.now(timezone.utc)
    start = (now - timedelta(days=20)).strftime("%Y-%m-%d")
    try:
        close = fdr.DataReader("USD/KRW", start)["Close"].dropna()
    except Exception as e:
        raise PriceError("환율을 받지 못했어요.") from e
    rates = {d.strftime("%Y-%m-%d"): round(float(v), 4) for d, v in close.items() if d.date() < now.date() and v > 0}
    if not rates:
        raise PriceError("최근 환율을 찾지 못했어요.")
    return rates


def us_prices():
    """마지막 거래일의 미국 주식·ETF 달러 종가. 시가총액이 큰 순서입니다."""
    session = requests.Session()  # 연결을 재사용해야 100쪽 넘는 목록을 빨리 받는다.

    def page(job):
        r = session.get(
            job[0], params={"page": job[1], "pageSize": 60},
            headers={"User-Agent": "Mozilla/5.0"}, timeout=20,
        )
        r.raise_for_status()
        return r.json()

    try:
        with ThreadPoolExecutor(6) as pool:
            pages = list(pool.map(page, [(url, 1) for url in US_LISTS]))
            rest = [
                (url, n) for url, first in zip(US_LISTS, pages)
                for n in range(2, math.ceil(first["totalCount"] / 60) + 1)
            ]
            pages += pool.map(page, rest)
    except Exception as e:
        raise PriceError("미국 종목 목록을 받지 못했어요.") from e
    return us_book([s for p in pages for s in p.get("stocks") or p.get("etfs") or []])


def us_book(stocks):
    def number(text):
        try:
            return float(text.replace(",", ""))
        except (AttributeError, ValueError):  # 값이 없으면 None이나 '-'로 온다.
            return 0.0

    # 보통주와 ETF(AAPL, BRK B, SPY)만 쓰고 우선주나 유닛은 뺀다.
    stocks = [s for s in stocks if re.fullmatch(r"[A-Z]+( [A-Z])?", s["symbolCode"]) and s["localTradedAt"]]
    if not stocks:
        raise PriceError("미국 종목 목록이 비어 있어요.")
    if any(s["marketStatus"] == "OPEN" for s in stocks):
        raise MarketOpen("미국 장이 열려 있어 종가가 아직 없어요.")
    # 주식을 합치거나 나누는 종목은 장이 열리기 전에 날짜만 먼저 바뀐다. 가장 많은 종목이 거래된 날을 쓰고 그런 종목은 뺀다.
    day = Counter(s["localTradedAt"][:10] for s in stocks).most_common(1)[0][0]
    stocks = [s for s in stocks if s["localTradedAt"][:10] <= day]
    # 일찍 닫는 날도 있어서, 그날 가장 많은 종목이 끝난 시각을 마감 시각으로 본다.
    closed_at = Counter(s["localTradedAt"] for s in stocks if s["localTradedAt"][:10] == day).most_common(1)[0][0]
    if closed_at[11:13] < "12":  # 일찍 닫는 날도 오후 1시에 닫는다.
        raise PriceError(f"미국 장 마감 시각이 이상해요: {closed_at}")
    # 거래가 뜸한 종목은 마지막 종가를 쓰되, 열흘 넘게 거래가 없으면 뺀다.
    oldest = (datetime.strptime(day, "%Y-%m-%d") - timedelta(days=10)).strftime("%Y-%m-%d")
    rows = {}
    for s in sorted(stocks, key=lambda s: -number(s["marketValue"])):
        if number(s["closePrice"]) > 0 and s["localTradedAt"][:10] >= oldest:
            rows.setdefault(s["symbolCode"].replace(" ", "-"), (s["stockName"], number(s["closePrice"])))
    return [(closed_at, pd.DataFrame.from_dict(rows, orient="index", columns=["name", "close"]))]
