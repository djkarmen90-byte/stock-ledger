"""AI 분석에서 읽을 최근 10-K와 10-Q를 SEC에서 받아 글자만 남긴 파일로 저장합니다. 손으로 실행합니다.

python filings.py <저장할 폴더> [종목 코드 …]   코드를 적지 않으면 숫자 점수가 높은 20곳
<폴더>/<코드>-10-K.txt, <코드>-10-Q.txt와 목록 index.json을 만듭니다. 받은 보고서는 저장소에 넣지 않습니다.

www.sec.gov는 요청에 연락처를 적어야 문서를 줍니다. 환경 변수 SEC_CONTACT에서 읽어 그 주소로만 보내고, 화면이나 파일에 남기지 않습니다.
"""
import json
import os
import re
import sys
import time
import warnings
from pathlib import Path

import requests
from bs4 import BeautifulSoup, XMLParsedAsHTMLWarning

import fundamentals
import picks

ROOT = Path(__file__).parent
warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)


def screened():
    """숫자 점수가 높은 순서대로 종목 코드"""
    data = ROOT / "site" / "data"
    companies = json.loads((data / "ai" / "fundamentals.json").read_text(encoding="utf-8"))["companies"]
    stocks = json.loads((data / "us.json").read_text(encoding="utf-8"))["stocks"]
    return [p["code"] for p in picks.by_numbers(companies, stocks, picks.SCREEN)]


def document(url):
    if not url.startswith("https://www.sec.gov/Archives/"):
        raise ValueError("SEC 문서 주소가 아니에요.")
    contact = os.environ.get("SEC_CONTACT")
    if not contact:
        sys.exit("환경 변수 SEC_CONTACT에 연락처 이메일을 넣어 주세요.")
    time.sleep(0.3)
    # 다른 곳으로 넘겨 보내면 연락처도 따라가므로 따라가지 않는다.
    r = requests.get(url, headers={"User-Agent": f"stock-ledger research {contact}"}, timeout=60, allow_redirects=False)
    if r.status_code != 200:
        raise RuntimeError(f"{url}: {r.status_code}")
    return r.content


def text_of(html):
    soup = BeautifulSoup(html, "lxml")
    for tag in soup.find_all(["script", "style", "ix:header"]):
        tag.decompose()
    for tag in soup.find_all(["td", "th"]):
        tag.append(" ")
    for tag in soup.find_all(["p", "div", "tr", "br", "h1", "h2", "h3", "h4", "li"]):
        tag.append("\n")
    lines = (re.sub(r"[ \t\xa0]+", " ", line).strip() for line in soup.get_text().splitlines())
    return "\n".join(line for line in lines if line)


def latest(cik):
    """{"10-K": {...}, "10-Q": {...}}. 10-Q는 마지막 10-K보다 뒤에 나온 것만"""
    recent = fundamentals.get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json")["filings"]["recent"]
    found = {}
    for form, number, name, filed, period in zip(recent["form"], recent["accessionNumber"], recent["primaryDocument"], recent["filingDate"], recent["reportDate"]):
        if form in ("10-K", "10-Q") and form not in found and "10-K" not in found:
            found[form] = {"form": form, "filed": filed, "period": period,
                           "url": f"https://www.sec.gov/Archives/edgar/data/{cik}/{number.replace('-', '')}/{name}"}
    return found


def main(folder, codes):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    ciks = {c["code"]: c["cik"] for c in json.loads((ROOT / "research" / "universe.json").read_text(encoding="utf-8"))}
    index = {}
    for code in codes or screened():
        index[code] = list(latest(ciks[code]).values())
        for f in index[code]:
            text = text_of(document(f["url"]))
            (folder / f"{code}-{f['form']}.txt").write_text(text, encoding="utf-8")
            print(code, f["form"], f["period"], f["filed"], f"{len(text):,}자")
    (folder / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
