"""배당과 분배금을 받아 site/data/dividends/<이름>.json에 저장합니다. 거래일마다 한 번, update.py가 부릅니다.

파일 모양: {"from": 이날 뒤의 배당이 모두 있음, "day": 마지막으로 받은 거래일, "pays": {종목 코드: [[배당락일, 1주당 금액], …]}}
배당락일 전날까지 산 사람이 받습니다. 금액은 세금을 떼기 전이고, 국내는 원, 미국은 달러입니다.
종가와 달리 오래된 배당도 지우지 않습니다. 오래 가진 주식이 받은 배당을 계산하는 데 씁니다.

- 야후: 모든 종목의 배당. 국내 주식의 결산 배당처럼 금액이 나중에 정해지는 것은 몇 달 뒤에 들어오기도 합니다.
- 네이버: 야후에 빠진 국내 ETF 분배금이 많아서, 분배금만큼 낮춘 네이버의 지난 종가와 실제 종가를 비교해 채웁니다.
"""
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from statistics import median
from time import sleep
from zoneinfo import ZoneInfo

import requests

import prices

WINDOW = 40  # 네이버와 비교할 최근 거래일 수
MOST = 0.3  # 주가의 이만큼 넘게 주는 배당은 드물어서, 그날 주가도 그만큼 떨어졌는지 확인한다.

US_ADJUSTED = "2026-12-24"  # 이날까지 저장된 미국 종가는 그 전의 분할에 이미 맞춰져 있다.

local = threading.local()


def get(url, **params):
    """응답을 돌려준다. 그런 종목이 없으면 None, 여러 번 해도 안 되면 예외."""
    if not hasattr(local, "session"):  # 연결을 재사용해야 만 종목 넘게 빨리 받는다.
        local.session = requests.Session()
        local.session.headers["User-Agent"] = "Mozilla/5.0"
    for i in range(4):
        try:
            r = local.session.get(url, params=params, timeout=20)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r
        except requests.RequestException:
            if i == 3:
                raise
            sleep(3 * (i + 1))


def yahoo(symbol, zone, span="2y"):
    """([[배당락일, 금액], …], {주식 수가 바뀐 날: 배수}). 야후의 금액은 그 뒤의 분할과 병합에 맞춰 바뀐 값이다."""
    r = get(f"https://query2.finance.yahoo.com/v8/finance/chart/{symbol}", range=span, interval="1d", events="div|split")  # 간격이 길면 한 칸에 배당을 하나만 준다.
    events = (r.json()["chart"]["result"][0].get("events") or {}) if r is not None else {}

    def dated(name):
        return sorted((datetime.fromtimestamp(e["date"], zone).strftime("%Y-%m-%d"), e) for e in events.get(name, {}).values())

    pays = [[day, round(e["amount"], 6)] for day, e in dated("dividends") if e["amount"] > 0]
    return pays, {day: e["numerator"] / e["denominator"] for day, e in dated("splits") if e["numerator"] > 0 and e["denominator"] > 0}


def naver_adjusted(code):
    """{날짜: 분배금만큼 낮춘 종가}"""
    r = get("https://fchart.stock.naver.com/sise.nhn", symbol=code, timeframe="day", count=WINDOW, requestType=0)
    rows = [x.split("|") for x in re.findall(r'data="([^"]+)"', r.text if r is not None else "")]
    return {f"{x[0][:4]}-{x[0][4:6]}-{x[0][6:]}": int(x[4]) for x in rows if x[4].isdigit()}


def hidden(real, adjusted):
    """실제 종가와 조정 종가의 비율이 계단처럼 바뀐 날에서 [[배당락일, 금액], …]을 구한다."""
    rows = [(d, real[d], adjusted[d] / real[d]) for d in sorted(real) if real[d] and adjusted.get(d)]
    parts = [rows[:1]]
    for row in rows[1:]:
        before = parts[-1][-1]
        if row[2] - before[2] > 3.5 / min(row[1], before[1]):  # 원 단위 반올림으로 생기는 흔들림보다 클 때만
            parts.append([row])
        else:
            parts[-1].append(row)
    out = []
    for a, b in zip(parts, parts[1:]):
        close = a[-1][1]
        amount = close * (1 - median(x[2] for x in a[-10:]) / median(x[2] for x in b[:10]))
        if 3 < amount < close * MOST:
            # 네이버는 낮춘 값을 5원 단위로 올려서, 실제 금액은 구한 값과 같거나 4원까지 많다.
            out.append([b[0][0], round(amount + (2 if close >= 2000 else 0))])
    return out


def near(day, days):
    """자료마다 배당락일이 하루이틀 다를 수 있어, 사흘 안에 있으면 같은 배당으로 본다."""
    return next((d for d in days if abs((date.fromisoformat(d) - date.fromisoformat(day)).days) <= 3), None)


def merge(events, found):
    """앞의 배당에 뒤의 배당 중 없는 것만 더한다. 금액이 크게 다르면 야후의 단위 오류로 보고 found의 값을 쓴다."""
    out = dict(events)
    for day, amount in found:
        same = near(day, out)
        if same is None or not amount / 3 < out[same] < amount * 3:
            out[same or day] = amount
    return sorted([d, a] for d, a in out.items())


def plain(pays, splits, since=""):
    """야후가 나중에 있었던 분할과 병합에 맞춰 바꾼 금액을 그날 실제로 준 금액으로 되돌린다."""
    out = []
    for day, amount in pays:
        for when, ratio in splits.items():
            if when > max(day, since):
                amount *= ratio
        out.append([day, round(amount, 6)])
    return out


def believable(code, day, amount, closes):
    before = next((closes[d][code] for d in sorted(closes, reverse=True) if d < day and code in closes[d]), None)
    after = closes.get(day, {}).get(code)
    return not before or not after or amount < before * MOST or before - after > amount / 2


def symbols(name, day, codes):
    """종목 코드마다 야후에서 쓰는 이름들. 국내는 시장에 따라 뒤가 다르다."""
    if name != "kr":
        return {c: [c + (".KS" if name == "kr_etf" else "")] for c in codes}
    listed = prices.read_krx(day)
    markets = {} if listed is None else listed["Market"].to_dict()
    ends = lambda m: [".KQ"] if m.startswith("KOSDAQ") else [".KS"] if m == "KOSPI" else [".KS", ".KQ"]
    return {c: [c + end for end in ends(str(markets.get(c, "")))] for c in codes}


def collect(name, day, closes, old):
    """종목마다 배당을 받아 {종목 코드: [[배당락일, 금액], …]}로 돌려준다. closes: {날짜: {종목 코드: 종가}}, old: 전에 저장한 것"""
    zone = ZoneInfo("America/New_York" if name == "us" else "Asia/Seoul")
    first, names, failed = min(closes), symbols(name, day, list(closes[max(closes)])), []

    def one(code):
        saved = old.get(code, [])
        try:
            pays = []
            for symbol in names[code]:
                events, splits = yahoo(symbol, zone, "6mo" if old else "2y")
                pays = pays or plain(events, splits, US_ADJUSTED if name == "us" else "")
            pays = [p for p in pays if first < p[0] <= day and believable(code, *p, closes)]
            if name == "kr_etf":
                recent = {d: closes[d][code] for d in sorted(closes)[-WINDOW:] if code in closes[d]}
                pays = merge(pays, hidden(recent, naver_adjusted(code)))
            # 새로 받은 금액을 쓰되, 네이버에서만 찾아 저장해 둔 지난 분배금은 남긴다.
            known = [d for d, _ in pays]
            return code, sorted(pays + [p for p in saved if not known or p[0] < known[0] or near(p[0], known) is None])
        except Exception:
            failed.append(code)
            return code, saved

    with ThreadPoolExecutor(8) as pool:
        pays = {code: p for code, p in pool.map(one, names) if p}
    if len(failed) > len(names) / 5:
        raise prices.PriceError(f"배당 자료를 {len(failed)}종목이나 받지 못했어요.")
    return pays
