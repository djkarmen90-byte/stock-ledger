import {
  LedgerError, account, available, cancelOrder, charges, daysAfter, fillOrders, maxBuyable, open, orders, parseBackup, payDividends, placeOrder, removeOldTrade, sellResults, toWon,
} from './ledger.js';
import { DEFAULT_RATES, checkRates } from './rates.js';
import { parseHoldings, putHolding, realDividends, valueHolding } from './real.js';
import { LONG, RULES, assetsOf, backtest, checkRule, describe, fxBefore, runAuto, shardOf, startAuto, stopAuto } from './auto.js';
import { CYCLES, MAX_ASSETS } from './mix.js';
import { MODELS, followRule } from './follow.js';
import { ITEMS, describeForecast, percent, tally } from './forecast.js';
import { MAX_ACCOUNTS, parseAccounts } from './accounts.js';

const KEY = 'stock-ledger'; // 첫 계좌의 장부. 다른 계좌는 뒤에 ':번호'를 붙인다.
const ACCOUNTS_KEY = 'stock-ledger-accounts'; // { current, list: [{ id, name }] }. 계좌가 하나뿐이던 때의 장부에는 없다.
const REAL_KEY = 'stock-ledger-real';
const RATES_KEY = 'stock-ledger-rates';
const VIEW_KEY = 'stock-ledger-view';
const VERSION = '__VERSION__'; // 배포할 때 version.json과 같은 값으로 바뀐다.
const $ = (s) => document.querySelector(s);
const main = $('#main');
const state = { tab: 'home', market: 'KR', buyCode: null, sellCode: null, edit: null, draft: null, report: null, period: null, data: {}, books: {}, pays: {}, loaded: false };

// ---- 저장
const keyOf = (id) => (id === '1' ? KEY : `${KEY}:${id}`);
const accounts = () => {
  const saved = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) ?? 'null') ?? { current: '1', list: [{ id: '1', name: '직접 매매' }] };
  const list = saved.list.filter((a) => localStorage.getItem(keyOf(a.id)));
  return { current: list.some((a) => a.id === saved.current) ? saved.current : list[0]?.id ?? '1', list };
};
const saveAccounts = ({ current, list }) => localStorage.setItem(ACCOUNTS_KEY, JSON.stringify({ current, list: list.map(({ id, name }) => ({ id, name })) }));
const load = (id = accounts().current) => JSON.parse(localStorage.getItem(keyOf(id)) ?? 'null');
const save = (ledger, id = accounts().current) => localStorage.setItem(keyOf(id), JSON.stringify(ledger));
const accountName = (id = accounts().current) => accounts().list.find((a) => a.id === id)?.name;
const editing = () => state.edit || state.draft || state.report; // 입력하거나 펼쳐 읽는 화면은 새로 그리지 않는다.
const loadReal = () => JSON.parse(localStorage.getItem(REAL_KEY) ?? '[]');
const saveReal = (list) => localStorage.setItem(REAL_KEY, JSON.stringify(list));

const loadRates = () => checkRates(JSON.parse(localStorage.getItem(RATES_KEY) ?? 'null') ?? DEFAULT_RATES);
const saveRates = (r) => localStorage.setItem(RATES_KEY, JSON.stringify(r));

// ---- 표시
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => Math.round(n).toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
// 읽기 쉬운 금액: 50000000 → 5천만원, 125000000 → 1억 2천5백만원, 200000000000 → 2000억원
const wonWords = (n) => {
  // 만 단위는 천·백으로 딱 떨어질 때만 '2천5백만'처럼 쓰고, 아니면 '5424만'처럼 숫자로 쓴다.
  const man = (g) => (g % 100 ? g : [[1000, '천'], [100, '백']].map(([unit, word]) => {
    const d = Math.floor(g / unit) % 10;
    return d ? d + word : '';
  }).join(''));
  const parts = [[1e12, '조'], [1e8, '억'], [1e4, '만']].map(([unit, word]) => {
    const g = Math.floor(n / unit) % 1e4;
    return g ? (word === '만' ? man(g) : g) + word : '';
  });
  if (n % 1e4) parts.push(num(n % 1e4));
  return n ? `${parts.filter(Boolean).join(' ')}원` : '';
};
// 1천만원 이상이면 읽기 쉬운 금액을 덧붙인다. 만원 아래는 반올림하고 '약'을 붙인다.
const aboutWords = (n) => {
  const size = Math.abs(Math.round(n)), near = Math.round(size / 1e4) * 1e4;
  return size >= 1e7 ? `${near === size ? '' : '약 '}${n < 0 ? '-' : ''}${wonWords(near)}` : '';
};
const withWords = (text, n) => text + (aboutWords(n) && `<small>${aboutWords(n)}</small>`); // 숫자 아래에
const wonBox = (n) => withWords(won(n), n);
const wonLine = (n) => won(n) + (aboutWords(n) && ` (${aboutWords(n)})`); // 문장 안에
const signed = (n) => `${n > 0 ? '+' : ''}${won(n)}`;
const usd = (n) => '$' + n.toLocaleString('en-US', n >= 1
  ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const money = (n, market) => (market === 'US' ? usd(n) : won(n));
const rate = (fx) => `${fx.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원`;
const change = (amount, base) => {
  const pct = base ? (amount / base) * 100 : 0;
  const css = amount > 0 ? 'up' : amount < 0 ? 'down' : '';
  return `<span class="${css}">${signed(amount)} (${pct > 0 ? '+' : ''}${pct.toFixed(2)}%)${aboutWords(amount) && `<small>${aboutWords(amount)}</small>`}</span>`;
};
const dayLabel = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${'일월화수목금토'[d.getUTCDay()]})`;
};
const basisOf = (q, market) =>
  `${dayLabel(q.day)} 종가 ${money(q.price, market)}${market === 'US' ? ` · 1달러 ${rate(q.fx)}` : ''}`;
const qtyText = (n) => n.toLocaleString('ko-KR', { maximumFractionDigits: 6 });
const avgText = (n, market) => (market === 'US' ? usd(n) : `${n.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원`);
// 소수점까지 받는 입력칸. 글자를 다듬어 돌려주는 것과 숫자로 바꾸는 것.
const decimalText = (s) => {
  const [int, ...rest] = String(s).replace(/[^\d.]/g, '').split('.');
  const head = int ? Number(int).toLocaleString('ko-KR', { maximumFractionDigits: 0 }) : rest.length ? '0' : '';
  return rest.length ? `${head}.${rest.join('').slice(0, 6)}` : head;
};
const decimal = (s) => Number(String(s).replace(/,/g, '') || 0);
const digits = (s) => Number(String(s).replace(/[^\d]/g, '') || 0);

let noticeTimer;
function notice(text, warn = false) {
  clearTimeout(noticeTimer);
  $('#notice').innerHTML = text ? `<p class="note${warn ? ' warn' : ''}">${esc(text)}</p>` : '';
  if (text) scrollTo({ top: 0 });
  if (text && !warn) noticeTimer = setTimeout(() => notice(''), 5000);
}

// ---- 종가
async function getJson(name) {
  try {
    const r = await fetch(`data/${name}.json`, { cache: 'no-cache' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function loadPrices() {
  await Promise.all(['kr', 'kr_etf', 'us', 'fx'].map(async (name) => {
    state.data[name] = await getJson(name) ?? state.data[name]; // 못 받으면 이미 받은 종가를 계속 쓴다.
  }));
  await Promise.all(Object.entries({ days: 'history/index', plans: 'ai/plans', reports: 'ai/reports', results: 'ai/results' }).map(async ([key, name]) => {
    state[key] = await getJson(name) ?? state[key];
  }));
  state.books = { KR: toBook('kr', 'kr_etf'), US: toBook('us') };
  await loadPays(loadReal());
  state.loaded = true;
}

// 종목 코드 → { name, price, day, source }. 시가총액 순서가 유지되도록 객체 대신 Map을 쓴다.
// (객체는 숫자 모양 코드를 앞으로 옮긴다)
function toBook(...sources) {
  const all = sources.filter((s) => state.data[s]).flatMap((source) => state.data[source].stocks.map(([code, name, price]) =>
    [code, { name, price, day: state.data[source].day, source }]));
  return all.length ? new Map(all) : null;
}

const book = (market) => state.books[market];

function quote(code, market) {
  const stock = book(market)?.get(code);
  const fx = market === 'US' ? state.data.fx?.rate : 1;
  return stock && fx ? { day: stock.day, price: stock.price, fx } : null;
}

// 종목 하나의 지난 종가와 배당. { days, closes, pays } 또는 null
async function getSeries({ source, code }) {
  const shard = await getJson(`series/${source}/${shardOf(code)}`);
  return shard?.closes[code] ? { days: shard.days, closes: shard.closes[code], pays: shard.pays?.[code], paysFrom: shard.paysFrom } : null;
}

// 산 날짜를 넣은 실제 보유 종목의 배당을 받아 state.pays에 둔다. 받지 못하면 전에 받은 것을 쓰고, 그것도 없으면 null
async function loadPays(holdings) {
  const need = holdings.filter((h) => h.bought);
  if (need.some((h) => h.market === 'US')) state.fxDays = await getJson('history/fx') ?? state.fxDays;
  await Promise.all(need.map(async ({ code, market }) => {
    const source = book(market)?.get(code)?.source, s = source && await getSeries({ source, code });
    state.pays[code] = s && (market === 'KR' || state.fxDays) ? { pays: s.pays, first: s.paysFrom, last: s.days.at(-1)[0] } : state.pays[code] ?? null;
  }));
}

// 기업 분석은 새로 올라온 회사 목록으로 바꾼 규칙. 받지 못했으면 전에 받은 목록을 그대로 쓴다.
const freshRule = (rule) => (rule.model && state.plans?.[rule.model]?.length >= rule.plans.length ? followRule(rule.model, state.plans) : rule);

// 규칙에 쓰는 지난 종가. 하나라도 받지 못하면 null
async function ruleSeries(rule) {
  const all = await Promise.all(assetsOf(rule).map(getSeries));
  return all.every(Boolean) ? (rule.assets ? all : all[0]) : null;
}
const stocksOf = (rule) => rule.model ? MODELS[rule.model].name : assetsOf(rule)[0].name + (rule.assets ? ` 외 ${rule.assets.length - 1}종목` : '');

// 배당을 확인할 종목. 결산 배당은 배당락일이 몇 달 지나 금액이 정해지기도 해서, 다 판 종목도 반년은 본다.
const LATE = 183 * 86400000;
const payers = (ledger) => {
  const held = account(ledger).holdings, last = new Map(ledger.trades.map((t) => [t.code, t]));
  return [...last.values()].filter((t) => held.has(t.code) || Date.now() - Date.parse(t.day) < LATE)
    .map(({ code, market }) => ({ code, market, source: book(market)?.get(code)?.source })).filter((t) => t.source);
};

// 모든 계좌에서 대기 중인 주문을 체결하고, 배당을 넣고, 자동매매를 계산한다. 자료를 다 받은 뒤 한 번에 읽고 저장해서, 받는 사이에 바뀐 것과 섞이지 않는다.
async function settle() {
  const { list } = accounts(), books = {}, fills = {}, series = {}, results = [];
  const ledgers = list.map((a) => [a.id, load(a.id)]);
  const waiting = ledgers.filter(([, l]) => !l.auto && orders(l).length), autos = ledgers.filter(([, l]) => l.auto?.on);
  if (!waiting.length && !ledgers.some(([, l]) => l.trades.length || l.auto?.on)) return [];
  const [index, rates] = await Promise.all([getJson('history/index'), getJson('history/fx')]);
  if (!index || !rates) return [];
  await Promise.all(autos.map(async ([id, l]) => { series[id] = { rule: freshRule(l.auto.rule) }; series[id].data = await ruleSeries(series[id].rule); }));
  for (const [id, l] of waiting) {
    fills[id] = [];
    for (const o of orders(l)) {
      for (const day of daysAfter(o, index[o.source] ?? [])) {
        const path = `history/${o.source}/${day}`;
        const prices = books[path] ??= await getJson(path);
        if (!prices) break; // 받지 못한 날을 건너뛰면 다른 날 종가로 체결되므로 다음에 다시 한다.
        const fx = o.market === 'US' ? rates[Object.keys(rates).filter((d) => d < day).sort().at(-1)] : 1;
        if (!prices[o.code] || !fx) continue;
        fills[id].push({ id: o.id, day, price: prices[o.code], fx });
        break;
      }
    }
  }
  // 체결될 주문까지 포함해, 종목마다 한 번만 받는다. (켜진 자동매매는 규칙의 자료에 배당이 들어 있다)
  const paying = new Map(ledgers.filter(([, l]) => !l.auto?.on)
    .flatMap(([id, l]) => payers(fills[id]?.length ? fillOrders(l, fills[id], loadRates()).ledger : l)).map((t) => [t.code, t]));
  await Promise.all([...paying.values()].map(async (t) => { t.series = await getSeries(t); }));
  for (const { id, name } of accounts().list) {
    let l = load(id);
    if (l.auto?.on && series[id]?.data) l = { ...l, auto: { ...l.auto, rule: series[id].rule } };
    // 받는 사이에 취소한 주문이나 멈춘 자동매매는 여기서 걸러진다.
    const done = l.auto?.on && series[id]?.data ? runAuto(l, series[id].data, rates, loadRates())
      : !l.auto && fills[id]?.length ? fillOrders(l, fills[id], loadRates()) : { ledger: l, results: [] };
    if (!l.auto?.on) {
      for (const t of payers(done.ledger)) {
        const found = paying.get(t.code)?.series;
        if (found) done.ledger = payDividends(done.ledger, t.code, found.pays, found.days.at(-1)[0], (day) => fxBefore(t, rates, day), loadRates());
      }
    }
    if (done.ledger === l) continue;
    save(done.ledger, id);
    results.push(...done.results.map((r) => ({ ...r, account: name })));
    if (l.auto?.on && !done.ledger.auto.on) results.push({ account: name, stopped: true });
    const paid = account(done.ledger).dividends - account(l).dividends;
    if (paid > 0) results.push({ account: name, paid });
  }
  return results;
}

const MAX_LINES = 4;
function showResults(results) {
  if (!results.length) return;
  const many = accounts().list.length > 1;
  const lines = results.slice(-MAX_LINES).map(({ order: o, qty, price, account: name, stopped, paid }) => {
    const who = many ? `[${name}] ` : '';
    if (paid) return `${who}배당금 ${won(paid)}이 들어왔어요. (세금을 뺀 금액)`;
    if (stopped) return `${who}자동매매를 멈췄어요. 계좌에서 이유를 확인해 주세요.`;
    if (!qty) return `${who}${o.name} 주문은 현금이 부족해서 취소됐어요.`;
    const less = qty < o.qty ? ` (현금이 모자라 ${num(o.qty)}주 중 ${num(qty)}주만)` : '';
    return `${who}${o.name} ${num(qty)}주를 ${money(price, o.market)}에 ${o.side === 'buy' ? '샀어요' : '팔았어요'}${less}.`;
  });
  notice((results.length > MAX_LINES ? `새 소식이 ${num(results.length)}건 있어요. 최근 것만 보여 드려요.\n` : '') + lines.join('\n'));
}

// 지금 주문하면 체결될 장 마감일 (그 나라 날짜). 휴장일은 알 수 없어 화면에서 따로 안내한다.
const MARKETS = { KR: ['Asia/Seoul', 15 * 60 + 30], US: ['America/New_York', 16 * 60] };
function nextClose(market, now = new Date()) {
  const [zone, close] = MARKETS[market];
  const [date, time] = now.toLocaleString('sv-SE', { timeZone: zone }).split(' ');
  const [h, m] = time.split(':').map(Number), d = new Date(`${date}T00:00:00Z`);
  if (h * 60 + m >= close) d.setUTCDate(d.getUTCDate() + 1);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const closeLabel = (market, at) => `${market === 'US' ? '미국 ' : ''}${dayLabel(nextClose(market, at))} 장 마감 종가`;

const waitingCards = (ledger) => orders(ledger).map((o) => `<section class="card">
    <div class="row"><b>${esc(o.name)}</b><b class="${o.side === 'buy' ? 'up' : 'down'}">${num(o.qty)}주 ${o.side === 'buy' ? '사기' : '팔기'}</b></div>
    <div class="row foot"><span class="sub">${closeLabel(o.market, new Date(o.at))}로 체결 예정<br>(휴장일이면 다음 거래일)<br>예상 ${wonLine(o.estimate)}</span>
      ${ledger.auto ? '' : `<button class="small" data-cancel="${o.id}" aria-label="${esc(o.name)} 주문 취소">취소</button>`}</div></section>`).join('');

const valueOf = (h) => {
  const q = quote(h.code, h.market) ?? { price: h.lastPrice, fx: h.lastFx };
  return toWon(h.qty, q.price, q.fx);
};

function search(market, text) {
  // 띄어쓰기가 달라도 찾는다. 'kodex200', 'tiger s&p' 모두 된다.
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), joined = words.join('');
  const stocks = book(market);
  if (!joined || !stocks) return [];
  const exact = [], best = [], rest = [];
  // 자료가 시가총액 순서라, 같은 조건이면 큰 회사가 먼저 나온다.
  for (const [code, { name }] of stocks) {
    const c = code.toLowerCase(), n = name.toLowerCase().replace(/\s+/g, '');
    if (c === joined || n === joined) exact.push(code);
    else if (c.startsWith(joined)) best.push(code);
    else if (words.every((w) => n.includes(w))) (n.startsWith(words[0]) ? best : rest).push(code);
  }
  return [...exact, ...best, ...rest].slice(0, 30);
}

// ---- 화면
const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installHint = () => {
  if (isInstalled) return '';
  return isApple
    ? `<p class="note warn"><b>시작하기 전에 홈 화면에 추가해 주세요.</b><br>사파리의 공유 버튼 → ‘홈 화면에 추가’를 누르고, 홈 화면에 생긴 앱에서 시작하세요. 사파리와 홈 화면 앱은 장부를 따로 저장해요.</p>`
    : `<p class="note">브라우저 메뉴에서 ‘홈 화면에 추가’를 누르면 앱처럼 쓸 수 있어요.</p>`;
};

const restoreButton = '<button class="wide" data-act="restore">백업 파일 불러오기</button><input type="file" id="file" accept=".json,application/json" hidden>';

function startView() {
  main.innerHTML = `<div class="stack">${installHint()}
    <p>가상의 돈으로 국내·미국 주식과 ETF를 사고팔아 보는 장부예요. 얼마로 시작할까요?</p>
    <label>시작 금액 (원)<span class="amount"><input type="text" id="start" inputmode="numeric" autocomplete="off" value="10,000,000"><output id="words" for="start">${wonWords(10_000_000)}</output></span></label>
    <button class="primary" data-act="start">시작하기</button>${restoreButton}</div>`;
}

const viewSwitch = (view) => `<div class="seg view">
  <button data-view="mock" aria-pressed="${view === 'mock'}">모의투자</button>
  <button data-view="real" aria-pressed="${view === 'real'}">실제 보유</button></div>`;
const summaryRow = (k, v) => `<div class="row"><span class="sub">${k}</span><span>${v}</span></div>`;

// 실제 보유 종목의 평가. 손익에는 산 날짜 뒤에 받은 배당(세금 뺀 금액)도 넣는다.
function valueReal(h, q) {
  const v = valueHolding(h, q?.price, state.data.fx?.rate, loadRates(), book(h.market)?.get(h.code)?.source), p = state.pays[h.code];
  if (!v) return null;
  const list = p ? realDividends(h, p.pays, p.last, (day) => fxBefore(h, state.fxDays ?? {}, day), loadRates()) : [];
  const dividends = list.reduce((n, d) => n + d.amount - d.tax, 0), dividendTax = list.reduce((n, d) => n + d.tax, 0);
  return { ...v, list, dividends, dividendTax, profit: v.profit + dividends };
}

function realView() {
  const items = loadReal().map((h) => {
    const q = quote(h.code, h.market);
    return { h, q, v: valueReal(h, q) };
  }).sort((a, b) => (b.v?.value ?? 0) - (a.v?.value ?? 0));
  const known = items.filter((i) => i.v), missing = items.map((i) => i.h).filter((h) => h.bought && state.pays[h.code] === undefined);
  // 방금 넣거나 백업에서 불러온 종목의 배당은 받은 뒤에 다시 그린다.
  if (missing.length) loadPays(missing).then(() => { if (state.tab === 'home' && !editing() && localStorage.getItem(VIEW_KEY) === 'real') render(); });
  const sum = (key) => known.reduce((s, i) => s + i.v[key], 0), value = sum('value'), cost = sum('cost');
  main.innerHTML = `${viewSwitch('real')}
    ${items.length ? `<section class="card"><p class="sub">평가 금액</p><p class="total">${wonBox(value)}</p><p>${change(sum('profit'), cost)}</p>
      <div class="rows">${summaryRow('산 금액', wonBox(cost))}${sum('dividends') ? paidRow({ dividends: sum('dividends'), dividendTax: sum('dividendTax') }) : ''}${summaryRow('수수료와 세금(예상)', wonBox(sum('paid')))}</div></section>`
    : '<p class="note">증권사에서 실제로 가진 주식의 수량과 평단가를 넣으면 수익률을 보여 드려요. 모의투자 현금과는 섞이지 않아요.</p>'}
    <button class="primary" data-act="addReal">보유 주식 추가</button>
    ${items.length ? '<h2>보유 종목</h2>' : ''}
    ${items.map(({ h, q, v }) => `<section class="card"><div class="row"><b>${esc(h.name)}</b><b>${v ? wonBox(v.value) : '환율 없음'}</b></div>
      <div class="row"><span class="sub">${qtyText(h.qty)}주 · 평단 ${avgText(h.avg, h.market)}</span><span>${v ? change(v.profit, v.cost) : ''}</span></div>
      ${h.bought ? `<p class="sub">${longDay(h.bought)}에 샀어요.${state.pays[h.code] === null ? ' 배당 자료를 받지 못해 배당금이 빠져 있어요.' : v?.list.length ? '' : state.pays[h.code] ? ' 그 뒤로 나온 배당은 없어요.' : ''}</p>` : ''}
      ${v?.list.length ? `<details><summary>받은 배당금 ${won(v.dividends)} (${num(v.list.length)}번)</summary>${payRows(v.list)}</details>` : ''}
      <div class="row foot"><span class="sub">${q ? basisOf(q, h.market) : '종가가 없어 평단가로 계산했어요.'}</span><button class="small" data-edit="${esc(h.code)}" aria-label="${esc(h.name)} 수정">수정</button></div></section>`).join('')}
    ${items.length ? `<p class="sub">손익은 살 때 낸 수수료와, 지금 모두 팔면 낼 수수료·세금을 뺀 값이에요.${items.some(({ h }) => h.bought) ? ' 산 날짜를 넣은 종목은 받은 배당금도 더했어요.' : ''} 비율은 설정에서 바꿀 수 있어요.</p>` : ''}
    ${items.some(({ h }) => !h.bought) ? '<p class="sub">산 날짜가 없는 종목은 배당금이 빠져 있어요. ‘수정’에서 산 날짜를 넣으면 더해져요.</p>' : ''}
    ${items.some(({ h }) => state.pays[h.code]?.first > h.bought) ? `<p class="sub">배당 자료는 ${longDay(items.map(({ h }) => state.pays[h.code]?.first).filter(Boolean).sort().at(-1))}부터 있어요. 그 전에 받은 배당금은 빠져 있어요.</p>` : ''}
    ${items.some(({ h }) => h.market === 'US' && !h.fx) ? '<p class="sub">산 환율을 넣지 않은 미국 종목은 지금 환율로 계산해서 환율 손익이 빠져 있어요.</p>' : ''}`;
}

function realForm() {
  const e = state.edit, us = e.market === 'US', saved = loadReal().find((h) => h.code === e.code);
  const name = e.code && (book(e.market)?.get(e.code)?.name ?? saved?.name);
  main.innerHTML = `<div class="stack"><h2 class="first">${saved ? '보유 주식 수정' : '보유 주식 추가'}</h2>
    ${e.code ? `<div class="card row pick"><b>${esc(name)}</b><span class="sub">${esc(e.code)}</span></div>
      <label>수량 (주)<input type="text" id="rqty" data-decimal inputmode="decimal" autocomplete="off" placeholder="예: 10" value="${saved ? decimalText(saved.qty) : ''}"></label>
      <label>평단가 (${us ? '달러' : '원'})<input type="text" id="ravg" data-decimal inputmode="decimal" autocomplete="off" placeholder="${us ? '예: 210.5' : '예: 71,200'}" value="${saved ? decimalText(saved.avg) : ''}"></label>
      ${us ? `<label>산 환율 (원, 몰라도 돼요)<input type="text" id="rfx" data-decimal inputmode="decimal" autocomplete="off" placeholder="비우면 지금 환율로 계산" value="${saved?.fx ? decimalText(saved.fx) : ''}"></label>` : ''}
      <label>산 날짜 (몰라도 돼요)<input type="date" id="rbought" max="${new Date().toLocaleDateString('sv-SE')}" value="${saved?.bought ?? ''}"></label>
      <p class="sub">넣으면 그 뒤에 받은 배당금을 더해요. 여러 번 나눠 샀어도 지금 수량을 그날 모두 산 것으로 계산해요.</p>
      <div id="preview"></div>
      <button class="primary" data-act="saveReal">저장</button>
      ${saved ? '<button class="wide" data-act="deleteReal">이 종목 삭제</button>' : ''}`
    : `<div class="seg"><button data-market="KR" aria-pressed="${!us}">국내</button><button data-market="US" aria-pressed="${us}">미국</button></div>
      <label>종목<input type="text" id="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="종목 이름이나 코드로 검색"></label>
      <div id="found"></div>${book(e.market) ? '' : '<p class="note warn">종목 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요.</p>'}`}
    <button class="wide" data-act="closeReal">취소</button></div>`;
  if (e.code) preview();
}

const formHolding = () => ({
  code: state.edit.code, market: state.edit.market,
  name: book(state.edit.market)?.get(state.edit.code)?.name ?? loadReal().find((h) => h.code === state.edit.code)?.name,
  qty: decimal($('#rqty').value), avg: decimal($('#ravg').value), fx: decimal($('#rfx')?.value ?? '') || null, bought: $('#rbought').value || null,
});

// 저장하기 전에 손익을 미리 보여 줘서 잘못 넣은 값을 알아차리게 한다.
function preview() {
  const h = formHolding(), q = quote(h.code, h.market), v = h.qty > 0 && h.avg > 0 && q && valueReal(h, q);
  $('#preview').innerHTML = !v ? '' : `<p class="sub">${basisOf(q, h.market)}</p>
    <div class="row"><span class="sub">평가 금액</span><b>${wonBox(v.value)}</b></div><div class="row"><span class="sub">수수료와 세금(예상)</span><span>${won(v.paid)}</span></div>${v.dividends ? `<div class="row"><span class="sub">받은 배당금 ${num(v.list.length)}번</span><span>${won(v.dividends)}</span></div>` : ''}<div class="row"><span class="sub">손익</span>${change(v.profit, v.cost)}</div>
    ${h.market === 'US' && h.avg > q.price * 50 ? '<p class="note warn">평단가가 지금 가격보다 훨씬 커요. 원이 아니라 달러로 넣었는지 확인해 주세요.</p>' : ''}`;
}

const worth = (acc) => [...acc.holdings.values()].reduce((sum, h) => sum + valueOf(h), acc.cash);

// 계좌 목록. 계좌마다 수익률을 나란히 보여 주고, 누르면 그 계좌로 바꾼다.
function accountList() {
  const { current, list } = accounts();
  const rows = list.map(({ id, name }) => {
    const l = load(id), profit = worth(account(l)) / l.start - 1, r = l.auto?.rule;
    return `<button data-account="${id}" aria-pressed="${id === current}"><span>${esc(name)}<small>${r ? `${name === RULES[r.type].name ? '' : `${RULES[r.type].name} · `}${esc(stocksOf(r))}${l.auto.on ? '' : ' · 멈춤'}` : '직접 사고팔아요'}</small></span>
      <b class="${profit > 0 ? 'up' : profit < 0 ? 'down' : ''}">${profit > 0 ? '+' : ''}${(profit * 100).toFixed(2)}%</b></button>`;
  }).join('');
  return `<div class="accounts">${list.length > 1 ? `<div class="found">${rows}</div>` : ''}
    ${list.length < MAX_ACCOUNTS ? `<button class="wide" data-act="addAccount">${list.length > 1 ? '계좌 추가' : '자동매매 계좌 추가'}</button>` : ''}</div>`;
}

const autoCard = ({ rule, on, note, last }) => `<h2>자동매매</h2><section class="card stack">
    <div class="row"><b>${RULES[rule.type].name}</b><b class="${on ? 'on' : 'sub'}">${on ? '켜짐' : '멈춤'}</b></div>
    <p>${rule.assets ? '' : `${esc(rule.name)} · `}${esc(describe(rule))}</p>
    ${note ? `<p class="sub">${esc(note)}</p>` : ''}
    <p class="sub">${last ? `${dayLabel(last)} 종가까지 계산했어요.` : on ? '다음 종가가 나오면 시작해요.' : '아직 계산한 날이 없어요.'}</p>
    <button class="wide" data-act="toggleAuto">${on ? '자동매매 멈추기' : '자동매매 다시 켜기'}</button></section>
  ${rule.model ? `<h2>고른 회사</h2>${pickCards(rule.model)}` : `<h2>지난 종가로 돌려보기</h2><div class="stack">${testForm(assetsOf(rule).map((a) => a.source))}</div>`}`;

// 마지막으로 고른 회사와 고른 까닭
function pickCards(model) {
  if (model === 'ai') return aiCards();
  const plan = state.plans?.[model]?.at(-1), pct = (v) => (v === null ? '모름' : `${(v * 100).toFixed(1)}%`);
  if (!plan) return '<p class="note">고른 회사 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요.</p>';
  return `<p class="sub">${longDay(plan.day)} 종가와 그때까지 나온 공시로 골랐어요. 점수는 50곳 가운데 순위로 매겨서 100이 가장 높아요.</p>
    ${plan.picks.map((p) => `<section class="card"><details class="pick-why"><summary><span>${esc(p.name)}<small>${esc(p.code)}</small></span><b>${p.score}점</b></summary>
      <div class="rows">${summaryRow('1년 매출 증가', pct(p.growth))}${summaryRow('이익률', pct(p.margin))}${summaryRow('이익률 변화(1년 전보다)', p.better === null ? '모름' : `${p.better > 0 ? '+' : ''}${(p.better * 100).toFixed(1)}%p`)}
      ${summaryRow('시가총액 대비 순이익', pct(p.earnings))}${summaryRow('시가총액 대비 남는 현금', pct(p.cash))}</div></details></section>`).join('')}`;
}

// ---- AI 분석
const NO_REPORT = '<p class="note">AI 분석을 받지 못했어요. 인터넷 연결을 확인해 주세요.</p>';
// 숫자로 추린 것과 보고서를 어디까지 읽었는지 밝힌다.
const howRead = (r) => `${longDay(r.day)}까지 나온 공시로 미국 큰 회사 ${r.from}곳을 숫자로 견주어 ${r.companies.length}곳을 추렸어요. AI는 이 ${r.companies.length}곳의 사업보고서에서 주요 부분을 읽고 ${r.companies.filter((c) => c.picked).length}곳을 골랐어요. 나머지 ${r.from - r.companies.length}곳의 보고서는 읽지 않았어요.`;
const HOW_SCORED = '점수는 숫자 점수(50곳 가운데 순위)와 글 점수를 반씩 섞었어요. 글 점수는 사업 방향, 경쟁력, 위험을 각각 1~5점으로 매겨 100점으로 바꾼 거예요. 위험은 점수가 높을수록 덜 위험해요.';

const scoreRows = (c) => `<div class="rows">${summaryRow('숫자 점수', `${c.numbers}점`)}${summaryRow('글 점수', `${c.text}점`)}</div>
  <div class="rows">${Object.entries(ITEMS).map(([k, name]) => `<div class="row"><b>${name}</b><b>${c.scores[k].score} / 5</b></div><p class="sub">${esc(c.scores[k].why)}</p>`).join('')}</div>`;

function aiCards() {
  const report = state.reports?.at(-1);
  if (!report) return NO_REPORT;
  return `<p class="sub">${howRead(report)} ${HOW_SCORED}</p><button class="wide" data-act="openReport">회사별 예측과 확률 보기</button>
    ${report.companies.filter((c) => c.picked).map((c) => `<section class="card"><details class="pick-why"><summary><span>${esc(c.name)}<small>${esc(c.code)}</small></span><b>${c.score}점</b></summary>${scoreRows(c)}</details></section>`).join('')}`;
}

const RESULT = { hit: ['맞음', 'hit'], miss: ['틀림', 'miss'], none: ['채점 못 함', 'sub'] };
function forecastRow(p, basis) {
  const text = describeForecast(p, basis), done = state.results?.[p.id], [label, css] = RESULT[done?.result] ?? ['기다리는 중', 'sub'];
  return `<div class="forecast"><div class="row"><span>${text.claim}</span><b class="chance"><small>확률</small>${p.probability}%</b></div>
    <p class="sub">${text.now} · ${text.wrong}</p>
    <p class="${css}">${label}${done?.value === undefined ? '' : ` · 실제 ${percent(done.value)}`}</p></div>`;
}

// 채점 성적. 아직 채점한 것이 없으면 언제 시작하는지 알려 준다.
function scoreCard(reports) {
  const all = reports.flatMap((r) => r.companies.flatMap((c) => c.predictions)), t = tally(all, state.results ?? {});
  const next = all.filter((p) => !state.results?.[p.id]).map((p) => p.end).sort()[0];
  return `<section class="card"><div class="row"><b>채점 결과${reports.length > 1 ? ' (모든 분기)' : ''}</b><b>${t.done ? `${t.done}개 가운데 ${t.hit}개 맞음` : '아직 없어요'}</b></div>
    ${t.done ? `<div class="rows">${summaryRow('AI가 말한 확률(평균)', percent(t.said))}${summaryRow('실제로 맞은 비율', percent(t.right))}${summaryRow('예측 점수', t.brier.toFixed(3))}</div>
      <p class="sub">두 비율이 비슷할수록 확률을 잘 매긴 거예요. 예측 점수는 0에 가까울수록 좋아요. 모두 50%라고 찍으면 0.25예요.</p>` : ''}
    <div class="rows">${summaryRow('기다리는 예측', `${t.waiting}개`)}${t.none ? summaryRow('채점하지 못한 예측', `${t.none}개`) : ''}</div>
    ${next ? `<p class="sub">가장 이른 예측은 ${longDay(next)}에 끝나는 분기예요. 회사가 그 분기 실적을 SEC에 내면(보통 한두 달 뒤) 자동으로 채점해요.</p>` : ''}</section>`;
}

function forecastView() {
  const reports = state.reports ?? [], report = reports.find((r) => r.period === state.report);
  const back = '<button class="wide" data-act="closeReport">돌아가기</button>';
  if (!report) { main.innerHTML = `<div class="stack">${NO_REPORT}${back}</div>`; return; }
  const card = (c) => `<section class="card"><div class="row"><b>${esc(c.name)} <span class="sub">${esc(c.code)}</span></b><b>${c.score}점</b></div>
    <p class="sub">${esc(c.why)}</p>${c.predictions.map((p) => forecastRow(p, c.basis)).join('')}
    <details><summary>점수와 근거 보기</summary>${scoreRows(c)}
      <div class="rows"><p class="sub">읽은 보고서 (영어)</p>${c.filings.map((f) => `<a href="${esc(f.url)}" target="_blank" rel="noopener">${f.form === '10-K' ? '연간 보고서' : '분기 보고서'} ${esc(f.form)} · ${longDay(f.period)}까지</a>`).join('')}</div></details></section>`;
  const list = (picked) => report.companies.filter((c) => c.picked === picked).map(card).join('');
  main.innerHTML = `<h2 class="first">AI 예측과 채점</h2>${back}
    ${reports.length > 1 ? `<div class="seg months periods">${reports.map((r) => `<button data-period-report="${r.period}" aria-pressed="${r === report}">${r.period.replace('-', '.')}</button>`).join('')}</div>` : ''}
    ${scoreCard(reports)}
    <section class="card"><details class="test"><summary>어떻게 골랐나요?</summary><div class="stack"><p class="sub">${howRead(report)}</p>
      <p class="sub">보고서를 처음부터 끝까지 읽은 것은 아니에요. 사업 소개, 위험 요인, 실적 설명과 계약·큰 고객·소송·특허를 다룬 부분을 골라 읽었어요.</p>
      <p class="sub">${HOW_SCORED}</p><p class="sub">한 번 올린 점수와 예측은 고치지 않아요. 채점은 회사가 SEC에 낸 숫자로 해요.</p></div></details></section>
    <p class="note">% 숫자는 AI가 어림한 확률이에요. 투자 권유가 아니고, 틀릴 수 있어요.</p>
    <h2>담은 회사 ${report.companies.filter((c) => c.picked).length}곳</h2>${list(true)}
    <h2>읽었지만 담지 않은 회사 ${report.companies.filter((c) => !c.picked).length}곳</h2>${list(false)}${back}`;
}

// ---- 계좌 추가
const newDraft = () => ({ type: 'ma', name: '', start: num(load().start), market: 'KR', code: null, every: 'month', monthday: '1', weekday: 1, amount: '300,000', up: '10', down: '5', drop: '5', again: false, assets: [], cycle: 'month', equal: true, model: 'numbers', twin: !accounts().list.some(({ id }) => { const r = load(id).auto?.rule; return r?.type === 'hold' && r.code === 'SPY'; }) }); // 비교 계좌가 이미 있으면 또 만들지 않는다.

function draftRule() {
  if (state.draft.type === 'follow') return followRule(state.draft.model, state.plans);
  if (state.draft.type === 'mix') {
    const { assets, cycle } = state.draft;
    return { type: 'mix', cycle, assets: assets.map((a) => ({ ...a, ...stockOf(a), weight: digits(a.weight) })) };
  }
  const d = state.draft, stock = book(d.market)?.get(d.code);
  const day = d.every === 'week' ? d.weekday : digits(d.monthday);
  return { ...d, day, name: stock?.name, source: stock?.source, amount: digits(d.amount), up: decimal(d.up), down: decimal(d.down), drop: decimal(d.drop) };
}

const stockOf = ({ market, code }) => { const s = book(market)?.get(code); return { name: s?.name, source: s?.source }; };

// 자산배분에 담을 종목과 비율. 비율을 직접 고치기 전까지는 똑같이 나눈다.
function splitEvenly(d) {
  const n = d.assets.length, each = Math.floor(100 / n);
  if (d.equal) d.assets.forEach((a, i) => { a.weight = String(each + (i < 100 - each * n ? 1 : 0)); });
}
function addAsset(code) {
  const d = state.draft;
  if (d.assets.some((a) => a.code === code)) throw new LedgerError('이미 담은 종목이에요.');
  const left = 100 - d.assets.reduce((n, a) => n + digits(a.weight), 0);
  d.assets.push({ market: d.market, code, weight: String(Math.max(0, left)) });
  splitEvenly(d);
  document.activeElement?.blur();
  render();
}
function mixFields(d) {
  return `<label>종목과 비율 (${d.assets.length}/${MAX_ASSETS})</label>${d.assets.length ? `<div class="mix">${d.assets.map((a, i) => `<div class="card row pick"><b>${esc(stockOf(a).name ?? a.code)}</b>
      <span class="weight"><input type="text" data-weight="${i}" inputmode="numeric" autocomplete="off" aria-label="${esc(stockOf(a).name ?? a.code)} 비율" value="${a.weight}">%<button class="small" data-drop="${i}" aria-label="${esc(stockOf(a).name ?? a.code)} 빼기">빼기</button></span></div>`).join('')}</div><p class="sub" id="left"></p>`
    : '<p class="sub">2개 이상 골라 주세요. 주식과 채권 ETF처럼 서로 다르게 움직이는 종목을 섞으면 덜 출렁여요.</p>'}`;
}
function showLeft() {
  if (!$('#left')) return;
  const left = 100 - state.draft.assets.reduce((n, a) => n + digits(a.weight), 0);
  $('#left').textContent = left > 0 ? `나머지 ${left}%는 현금으로 둬요.` : left < 0 ? `100%보다 ${-left}% 많아요.` : '비율을 더하면 100%예요.';
}

function accountForm() {
  const d = state.draft, manual = d.type === 'manual', mix = d.type === 'mix', follow = d.type === 'follow', room = accounts().list.length < MAX_ACCOUNTS - 1, has = (f) => !manual && RULES[d.type].fields.includes(f);
  const pick = (attr, value, on, title, about) => `<button data-${attr}="${value}" aria-pressed="${on}"><span>${title}${about ? `<small>${about}</small>` : ''}</span></button>`;
  const won = (key, label) => `<label>${label}<span class="amount"><input type="text" data-draft="${key}" data-won inputmode="numeric" autocomplete="off" value="${d[key]}"><output>${wonWords(digits(d[key]))}</output></span></label>`;
  const percent = (key, label) => `<label>${label}<input type="text" data-draft="${key}" data-decimal inputmode="decimal" autocomplete="off" value="${d[key]}"></label>`;
  main.innerHTML = `<div class="stack"><h2 class="first">계좌 추가</h2>
    ${won('start', '시작 금액 (원)')}
    <label>전략</label><div class="found rules">${Object.entries(RULES).map(([k, r]) => pick('rule', k, d.type === k, r.name, r.about)).join('')}${pick('rule', 'manual', manual, '직접 매매', '자동매매 없이 내가 직접 사고팔아요.')}</div>
    ${mix ? mixFields(d) : ''}
    ${follow ? `<label>고르는 방법</label><div class="found rules">${Object.entries(MODELS).map(([k, m]) => pick('model', k, d.model === k, m.name, m.about)).join('')}</div>${room ? `<label class="check"><input type="checkbox" data-twin${d.twin ? ' checked' : ''}>비교 계좌도 함께 만들기<small>같은 돈으로 미국 S&amp;P500 ETF(SPY)를 사서 그대로 둬요.</small></label>` : ''}<h2>고른 회사</h2>${pickCards(d.model)}` : ''}
    ${manual || follow || (mix && d.assets.length >= MAX_ASSETS) ? '' : !mix && d.code ? `<label>종목</label><div class="card row pick"><b>${esc(book(d.market)?.get(d.code)?.name ?? d.code)}</b><button class="small" data-act="otherStock">바꾸기</button></div>`
      : `<div class="seg"><button data-market="KR" aria-pressed="${d.market === 'KR'}">국내</button><button data-market="US" aria-pressed="${d.market === 'US'}">미국</button></div>
        <label>${mix ? '종목 더하기' : '종목'}<input type="text" id="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="종목 이름이나 코드로 검색"></label><div id="found"></div>`}
    ${mix ? `<label>비율을 다시 맞출 때</label><div class="seg cycles">${Object.entries(CYCLES).map(([k, text]) => `<button data-cycle="${k}" aria-pressed="${d.cycle === k}">${text.replace('(3개월)', '')}</button>`).join('')}</div>` : ''}
    ${has('every') ? `<div class="seg"><button data-every="month" aria-pressed="${d.every === 'month'}">매달</button><button data-every="week" aria-pressed="${d.every === 'week'}">매주</button></div>
      ${d.every === 'month' ? '<label>사는 날 (1~28일)<input type="text" data-draft="monthday" data-num inputmode="numeric" autocomplete="off" value="' + d.monthday + '"></label>'
        : `<label>사는 요일</label><div class="seg days">${[1, 2, 3, 4, 5].map((n) => `<button data-weekday="${n}" aria-pressed="${d.weekday === n}">${'일월화수목금토'[n]}</button>`).join('')}</div>`}` : ''}
    ${has('drop') ? percent('drop', '얼마나 떨어지면 살까요? (%)') : ''}
    ${has('amount') ? won('amount', '한 번에 살 금액 (원)') : ''}
    ${has('up') ? percent('up', '얼마나 오르면 팔까요? (%)') : ''}
    ${has('down') ? percent('down', '얼마나 떨어지면 팔까요? (손절, %)') : ''}
    ${has('again') ? `<label class="check"><input type="checkbox" data-again${d.again ? ' checked' : ''}>판 뒤에 다시 사기</label>` : ''}
    <label>계좌 이름 (비우면 자동으로 정해요)<input type="text" data-draft="name" maxlength="20" autocomplete="off" value="${esc(d.name)}"></label>
    <div id="rule"></div>
    ${manual ? '' : follow ? '<p class="sub">기업 분석은 지난 종가로 돌려볼 수 없어요. 지금 아는 실적으로 과거를 고르게 되기 때문이에요. 오늘부터 쌓이는 결과로 비교해요.</p>' : `<h2>지난 종가로 돌려보기</h2>${testForm(mix && d.assets.length ? d.assets.map((a) => stockOf(a).source ?? 'kr') : [book(d.market)?.get(d.code)?.source ?? (d.market === 'US' ? 'us' : 'kr')])}`}
    <button class="primary" data-act="createAccount">계좌 만들기</button><button class="wide" data-act="closeDraft">취소</button></div>`;
  showRule();
}

// 고른 회사를 모두 1주 이상 담는 데 드는 금액. 주가와 환율이 조금 움직여도 되게 3%를 더해 10만원 단위로 올린다.
const needFor = (rule) => Math.ceil(Math.max(...Object.entries(rule.plans.at(-1).weights).map(([code, w]) => { const q = quote(code, 'US'); return q ? q.price * q.fx * 103 / w : 0; })) / 1e5) * 1e5;

// 만들기 전에 어떻게 움직일지 문장으로 보여 준다.
function showRule() {
  if ($('#test')) $('#test').innerHTML = ''; // 값을 바꾸면 앞서 돌려 본 결과는 맞지 않는다.
  showLeft();
  let text = '', warn = false;
  const mix = state.draft.type === 'mix', follow = state.draft.type === 'follow';
  if (follow || (mix ? state.draft.assets.length > 1 : state.draft.type !== 'manual' && state.draft.code)) {
    try { text = `${mix || follow ? '' : `${esc(draftRule().name)} · `}${esc(describe(checkRule(draftRule())))}${follow ? ` 회사마다 1주 이상 사려면 지금은 ${wonWords(needFor(draftRule()))}쯤 있어야 해요.` : ''}`; } catch (e) { if (!(e instanceof LedgerError)) throw e; text = esc(e.message); warn = true; }
  }
  $('#rule').innerHTML = text && `<p class="note${warn ? ' warn' : ''}">${text}${warn ? '' : `<br><span class="sub">${state.draft.type === 'dca' ? '정한 날의 종가로 사요.' : mix || follow ? '비율이 커진 종목을 먼저 팔고, 체결되면 그 돈으로 모자란 종목을 사요. 주문은 다음 거래일 종가로 체결돼요.' : '그날 종가를 보고 정하고, 다음 거래일 종가로 체결돼요.'} 앱을 안 열어도 다음에 열 때 밀린 날까지 계산해요.</span>`}</p>`;
}

// 돌려볼 기간. 고르지 않으면 할 수 있는 가장 긴 기간이다.
const testRange = (sources) => {
  const all = sources.map((source) => (state.days?.[source] ?? []).map(([day]) => day));
  return all.every((days) => days.length > LONG) ? { min: all.map((d) => d[LONG]).sort().at(-1), max: all.map((d) => d.at(-1)).sort()[0] } : null;
};
const testSources = () => $('[data-act=testRule]').dataset.source.split(',');
// state.period: 버튼으로 고르면 { months }, 날짜를 직접 고치면 { from, to }, 고르기 전에는 null(전체)
const pickedMonths = () => (state.period ? state.period.months : 0);
const testPeriod = (source) => {
  const range = testRange(source), { months, to } = state.period ?? {}, from = months && range ? monthsBefore(range.max, months) : state.period?.from;
  const inside = (day) => (day < range.min ? range.min : day > range.max ? range.max : day);
  return range && { from: inside(from || range.min), to: inside(to || range.max) };
};
const monthsBefore = (day, months) => {
  const d = new Date(`${day}T00:00:00Z`), date = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() - months);
  if (d.getUTCDate() !== date) d.setUTCDate(0); // 31일이 없는 달은 말일로
  return d.toISOString().slice(0, 10);
};

function testForm(source) {
  const range = testRange(source), p = testPeriod(source);
  if (!range) return '<p class="sub">지난 종가를 받지 못했어요. 인터넷 연결을 확인해 주세요.</p>';
  const date = (key, label) => `<label>${label}<input type="date" data-period="${key}" min="${range.min}" max="${range.max}" value="${p[key]}"></label>`;
  return `<div class="seg months">${[[1, '1개월'], [3, '3개월'], [6, '6개월'], [0, '전체']].map(([n, text]) => `<button data-months="${n}" aria-pressed="${n === pickedMonths()}">${text}</button>`).join('')}</div>
    <div class="seg dates">${date('from', '시작하는 날')}${date('to', '끝나는 날')}</div>
    <button class="wide" data-act="testRule" data-source="${source}">돌려보기</button><div id="test"></div>`;
}
const showPeriod = () => {
  const p = testPeriod(testSources());
  for (const key of ['from', 'to']) $(`[data-period=${key}]`).value = p[key];
  document.querySelectorAll('[data-months]').forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.months) === pickedMonths()));
  $('#test').innerHTML = '';
};
const longDay = (day) => `${day.slice(0, 4)}년 ${dayLabel(day)}`;

// 지난 종가로 돌려 본 결과. 같은 돈으로 처음에 사서 그대로 둔 것과 비교한다. 자산배분은 비율을 다시 맞추지 않은 것과 비교한다.
function testCard(t, hold, rule) {
  const css = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : ''), percent = (v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(2)}%`;
  const pct = (v) => `<b class="${css(v)}">${percent(v)}</b>`;
  const { ledger, total } = t, start = ledger.start, acc = account(ledger), sells = ledger.trades.filter((x) => x.side === 'sell').length, many = t.stocks.length > 1;
  // 전략과 비교 대상을 같은 모양으로: 수익률, 마지막 총자산, 손익 금액
  const side = (name, value) => `<div><div class="row"><b>${name}</b>${pct(value / start - 1)}</div>
      <div class="row"><span>${wonBox(value)}</span><span class="${css(value - start)}">${withWords(signed(value - start), value - start)}</span></div></div>`;
  // 첫날과 마지막 날의 주가, 그리고 마지막에 가진 주식의 평단가와 손익
  const stock = (s) => {
    const h = acc.holdings.get(s.code), value = h && toWon(h.qty, s.last, s.fx), avg = h && h.localCost / h.qty;
    return `<div class="rows">${many ? `<b>${esc(s.name)}</b>` : ''}
      <div class="row"><span class="sub">이 기간 주가</span><span>${money(s.first, s.market)} → ${money(s.last, s.market)}<br>${pct(s.last / s.first - 1)}</span></div>
      ${h ? `${summaryRow('마지막에 가진 수량', `${num(h.qty)}주`)}${summaryRow('평단가', avgText(avg, s.market))}
        <div class="row"><span class="sub">평단가보다 주가가</span>${pct(s.last / avg - 1)}</div>
        ${summaryRow('산 금액 → 지금 금액', `${won(h.cost)}<br>→ ${won(value)}`)}<div class="row"><span class="sub">가진 주식 손익</span>${change(value - h.cost, h.cost)}</div>`
    : `<p class="sub">${ledger.trades.some((x) => x.code === s.code) ? '모두 팔아서 마지막 날에는 가진 주식이 없어요.' : '이 기간에는 한 번도 사지 않았어요.'}</p>`}
      ${many ? summaryRow('받은 배당금', won(dividendsOf(ledger, s.code))) : ''}</div>`;
  };
  const results = sellResults(ledger);
  const trade = (x, k) => `<div class="trade"><div class="row"><span class="sub">${x.day.replaceAll('-', '.')}${many ? ` ${esc(x.name)}` : ''}</span><b class="${x.side === 'buy' ? 'up' : 'down'}">${num(x.qty)}주 ${x.side === 'buy' ? '사기' : '팔기'}</b></div>
      ${x.side === 'buy' ? `<div class="row"><span>1주 ${money(x.price, x.market)}</span><span>${won(x.amount)}</span></div>`
    : `<div class="row"><span>평단 ${avgText(results[k].avg, x.market)} → ${money(x.price, x.market)}</span><span class="${css(results[k].profit)}">${signed(results[k].profit)} (${percent(results[k].profit / results[k].cost)})</span></div>`}</div>`;
  return `<section class="card test"><b>지난 종가로 돌려본 결과</b><p class="sub">${longDay(t.from)}부터<br>${longDay(t.to)}까지 ${num(t.days)}거래일${t.cut ? '<br>그 전에 액면분할처럼 가격이 크게 바뀐 날이 있어서, 그 뒤부터 돌렸어요.' : ''}</p>
    <div class="rows versus">${side(RULES[rule.type].name, total)}${hold ? side(rule.assets ? '비율을 안 맞추고 두기' : RULES.hold.name, hold.total) : ''}</div>
    <div class="rows">${summaryRow('시작 금액', wonBox(start))}${summaryRow('마지막 현금', wonBox(acc.cash))}${sells ? `<div class="row"><span class="sub">팔아서 확정한 손익</span><span class="${css(acc.realized)}">${withWords(signed(acc.realized), acc.realized)}</span></div>` : ''}${summaryRow('사고판 횟수', `사기 ${num(ledger.trades.length - sells)}번 · 팔기 ${num(sells)}번`)}${paidRow(acc)}${summaryRow('낸 수수료와 세금', wonBox(acc.paid))}${summaryRow('가장 많이 줄었을 때', `${(t.worst * 100).toFixed(2)}%`)}</div>
    ${t.stocks.map(stock).join('')}
    ${ledger.trades.length ? `<details><summary>거래 ${num(ledger.trades.length)}건 보기</summary>${ledger.trades.map(trade).join('')}</details>` : ''}
    ${ledger.dividends ? `<details><summary>배당 ${num(ledger.dividends.length)}번 보기</summary>${payRows(ledger.dividends, many)}</details>` : ''}
    <p class="sub">손익은 수수료와 세금을 뺀 값이에요. 배당금은 배당락일에 현금으로 들어온 것으로 보고 총자산에 넣어요.${t.stocks.some((s) => s.market === 'US') ? ' 미국 종목은 환율 변동도 들어 있어요.' : ''} 지난 일이에요. 앞으로도 이렇게 된다는 뜻은 아니에요.</p></section>`;
}

// 배당: 세금을 뺀 합계, 종목별 합계, 1주당 금액
const paidRow = (acc) => summaryRow('받은 배당금', wonBox(acc.dividends) + (acc.dividendTax ? `<small>세금 ${won(acc.dividendTax)} 뺌</small>` : ''));
const dividendsOf = (ledger, code) => (ledger.dividends ?? []).reduce((n, d) => (d.code === code ? n + d.amount - d.tax : n), 0);
const perText = (d) => (d.market === 'US' ? `$${d.per.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}` : avgText(d.per, 'KR'));

const payRows = (list, named) => list.map((d) => `<div class="trade"><div class="row"><span class="sub">${d.day.replaceAll('-', '.')}${named ? ` ${esc(d.name)}` : ''}</span><b class="up">${signed(d.amount - d.tax)}</b></div>
      <div class="row"><span>1주 ${perText(d)} × ${qtyText(d.qty)}주</span><span class="sub">세금 ${won(d.tax)}</span></div></div>`).join('');

async function autoData(rule) {
  const [series, fx] = await Promise.all([ruleSeries(rule), getJson('history/fx')]);
  if (!series || !fx) throw new LedgerError('이 종목의 지난 종가를 받지 못했어요. 인터넷 연결을 확인하거나 다른 종목을 골라 주세요.');
  return [series, fx];
}

function homeView(acc) {
  if (state.report) { forecastView(); return; }
  if (state.draft) { accountForm(); return; }
  if (state.edit) { realForm(); return; }
  if (localStorage.getItem(VIEW_KEY) === 'real') { realView(); return; }
  const holdings = [...acc.holdings.values()].sort((a, b) => valueOf(b) - valueOf(a));
  const stock = holdings.reduce((sum, h) => sum + valueOf(h), 0);
  const total = acc.cash + stock, ledger = load(), free = available(ledger).cash;
  const row = summaryRow;
  main.innerHTML = `${viewSwitch('mock')}${accountList()}<section class="card"><p class="sub">총자산</p><p class="total">${wonBox(total)}</p>
    <p>${change(total - acc.start, acc.start)}</p>
    <div class="rows">${row('현금', wonBox(acc.cash))}${acc.cash > free ? row('주문에 묶인 현금(예상)', wonBox(acc.cash - free)) : ''}${row('주식', wonBox(stock))}${row('팔아서 확정한 손익', withWords(signed(acc.realized), acc.realized))}${acc.dividends ? paidRow(acc) : ''}${acc.paid ? row('낸 수수료와 세금', wonBox(acc.paid)) : ''}${row('시작 금액', wonBox(acc.start))}</div></section>
    ${ledger.auto ? autoCard(ledger.auto) : ''}
    ${orders(ledger).length ? `<h2>대기 중인 주문</h2>${waitingCards(ledger)}` : ''}
    <h2>보유 종목</h2>
    ${holdings.map((h) => {
      const q = quote(h.code, h.market), value = valueOf(h);
      return `<section class="card"><div class="row"><b>${esc(h.name)}</b><b>${wonBox(value)}</b></div>
        <div class="row"><span class="sub">${num(h.qty)}주 · 평균 ${money(h.localCost / h.qty, h.market)}</span><span>${change(value - h.cost, h.cost)}</span></div>
        ${dividendsOf(ledger, h.code) ? `<p class="sub">받은 배당금 ${won(dividendsOf(ledger, h.code))}</p>` : ''}
        <p class="sub">${q ? basisOf(q, h.market) : '종가가 없어 마지막 거래 가격으로 계산했어요.'}</p></section>`;
    }).join('') || `<p class="note">${ledger.auto ? '지금 가진 주식이 없어요. 규칙에 맞으면 자동으로 사요.' : '아직 가진 주식이 없어요. ‘사기’에서 첫 종목을 골라 보세요.'}</p>`}
    ${holdings.some((h) => h.market === 'US') ? '<p class="sub">미국 종목 손익에는 환율 변동도 들어 있어요.</p>' : ''}${holdings.length ? '<p class="sub">손익에는 살 때 낸 수수료만 들어 있어요. 팔 때 낼 수수료와 세금은 팔 때 빠져요. 받은 배당금은 현금에 들어 있어요.</p>' : ''}`;
}

function buyView() {
  main.innerHTML = `<div class="stack"><div class="seg">
      <button data-market="KR" aria-pressed="${state.market === 'KR'}">국내</button>
      <button data-market="US" aria-pressed="${state.market === 'US'}">미국</button></div>
    <label>종목<input type="text" id="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="종목 이름이나 코드로 검색"></label>
    <div id="found"></div><div id="order" class="stack"></div></div>`;
  const code = state.buyCode;
  if (code && book(state.market)?.has(code)) {
    $('#search').value = `${book(state.market).get(code).name} (${code})`;
    orderForm('buy');
  } else if (!book(state.market)) {
    $('#order').innerHTML = `<p class="note warn">종가를 받지 못했어요. 인터넷 연결을 확인해 주세요.</p><button class="wide" data-act="reload">다시 시도</button>`;
  }
}

function sellView(acc) {
  const held = [...acc.holdings.values()];
  if (!held.length) { main.innerHTML = '<p class="note">팔 수 있는 주식이 없어요.</p>'; return; }
  if (!acc.holdings.has(state.sellCode)) state.sellCode = held[0].code;
  main.innerHTML = `<div class="stack"><div class="found">${held.map((h) =>
    `<button data-hold="${esc(h.code)}" aria-pressed="${h.code === state.sellCode}"><span>${esc(h.name)}</span><span class="sub">${num(h.qty)}주</span></button>`).join('')}</div>
    <div id="order" class="stack"></div></div>`;
  orderForm('sell');
}

// 지금 화면에서 주문하려는 종목 정보. 예상 금액은 화면에 보여 준 종가(state.shown)로 계산한다.
function current(side) {
  const ledger = load(), acc = account(ledger), free = available(ledger), q = state.shown;
  if (side === 'buy') {
    const code = state.buyCode, { name, source } = book(state.market).get(code);
    return { free, code, market: state.market, name, source, q, most: q ? maxBuyable(free.cash, q.price, q.fx, state.market, loadRates()) : 0 };
  }
  const h = acc.holdings.get(state.sellCode);
  return { free, h, code: h.code, market: h.market, name: h.name, source: book(h.market)?.get(h.code)?.source, q, most: free.qty(h.code) };
}

function orderForm(side) {
  state.shown = side === 'buy' ? quote(state.buyCode, state.market)
    : quote(state.sellCode, account(load()).holdings.get(state.sellCode).market);
  const c = current(side), box = $('#order');
  if (!c.q) {
    box.innerHTML = `<p class="note warn">${side === 'buy' ? '환율을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.' : '이 종목은 종가를 찾을 수 없어 지금은 팔 수 없어요.'}</p>`;
    return;
  }
  const line = `<p>${basisOf(c.q, c.market)}</p>`;
  if (!c.most) {
    box.innerHTML = `${line}<p class="note">${side === 'buy' ? '현금이 부족해서 1주도 살 수 없어요.' : '가진 수량을 모두 팔기로 주문해 두었어요.'}</p>`;
    return;
  }
  box.innerHTML = `${line}
    <label>수량 (주)<span class="qty"><input type="text" id="qty" inputmode="numeric" autocomplete="off" value="${side === 'buy' ? 1 : c.most}">
      <button data-act="max">최대 ${num(c.most)}주</button></span></label>
    <div id="sum"></div>
    <p class="note"><b>${closeLabel(c.market)}로 체결돼요.</b><br><span class="sub">그날이 휴장일이거나 장이 이미 끝났으면 다음 거래일 종가로 체결돼요. 금액은 마지막 종가로 계산한 예상이에요.</span></p>
    <button class="primary" id="go" data-side="${side}"></button>`;
  updateSum(side);
}

function updateSum(side) {
  const c = current(side), qty = digits($('#qty').value), ok = qty >= 1 && qty <= c.most, go = $('#go');
  go.disabled = !ok;
  go.textContent = `${c.name} ${num(qty)}주 ${side === 'buy' ? '사기' : '팔기'} 주문`;
  if (!ok) {
    $('#sum').innerHTML = `<p class="sub">${qty ? `최대 ${num(c.most)}주까지 주문할 수 있어요.` : '수량을 입력해 주세요.'}</p>`;
    return;
  }
  const amount = toWon(qty, c.q.price, c.q.fx), { fee, tax } = charges({ side, market: c.market, source: c.source }, amount, loadRates());
  const line = (k, v) => `<div class="row"><span class="sub">${k}</span>${v}</div>`, total = side === 'buy' ? amount + fee : amount - fee - tax;
  const cost = side === 'sell' ? c.h.cost * qty / c.h.qty : 0;
  $('#sum').innerHTML = `${line('주식 금액', `<span>${wonBox(amount)}</span>`)}${line('수수료', `<span>${won(fee)}</span>`)}${tax ? line('세금', `<span>${won(tax)}</span>`) : ''}
    ${side === 'buy' ? line('예상 금액', `<b>${wonBox(total)}</b>`) + line('주문 뒤 쓸 수 있는 현금', `<span>${wonBox(c.free.cash - total)}</span>`)
    : line('예상 받는 금액', `<b>${wonBox(total)}</b>`) + line('예상 손익', change(total - cost, cost))}`;
}

function settingsView() {
  const r = loadRates();
  const field = (id, label, v) => `<label>${label}<input type="text" id="${id}" data-decimal inputmode="decimal" autocomplete="off" value="${decimalText(v.toFixed(6).replace(/\.?0+$/, ''))}"></label>`;
  main.innerHTML = `<h2 class="first">수수료와 세금</h2><div class="stack">
    <p class="sub">모의투자는 새로 체결되는 거래와 새로 받는 배당부터 적용되고, 이미 남은 기록은 바뀌지 않아요. 실제 보유 손익에는 바로 적용돼요. 쓰는 증권사의 비율로 바꿔 보세요.</p>
    <section class="card stack"><b>국내</b>${field('kfee', '매매 수수료 (%)', r.KR.fee)}${field('ktax', '팔 때 세금 (%)', r.KR.tax)}${field('kdiv', '배당 세금 (%)', r.KR.dividend)}
      <p class="sub">국내 ETF를 팔 때는 세금을 빼지 않아요.</p></section>
    <section class="card stack"><b>미국</b>${field('ufee', '매매 수수료 (%)', r.US.fee)}${field('utax', '팔 때 내는 비용 (%)', r.US.tax)}${field('udiv', '배당 세금 (%)', r.US.dividend)}
      <p class="sub">팔 때 내는 비용은 미국 SEC 수수료예요. 1년에 한 번 따로 신고하는 양도소득세와 환전 비용은 계산하지 않아요.</p></section>
    <button class="primary" data-act="saveRates">저장</button><button class="wide" data-act="resetRates">기본값으로 되돌리기</button></div>`;
}

function historyView(ledger) {
  const when = (at) => new Date(at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const many = accounts().list.length > 1, waiting = [...ledger.dividends ?? []].sort((a, b) => a.day.localeCompare(b.day)).map((d) => [d, null]);
  // 배당은 같은 날의 거래 앞에 끼워 넣는다.
  const timeline = ledger.trades.flatMap((t, i) => [...waiting.splice(0, waiting.filter(([d]) => d.day <= t.day).length), [t, i]]).concat(waiting);
  main.innerHTML = `${orders(ledger).length ? `<h2 class="first">대기 중인 주문</h2>${waitingCards(ledger)}<h2>체결된 거래</h2>` : ''}
    ${timeline.reverse().map(([t, i]) => (i === null ? `<section class="card">
      <div class="row"><b>${esc(t.name)}</b><b>${wonBox(t.amount - t.tax)}</b></div>
      <div class="row"><span class="sub">1주 ${perText(t)} × ${num(t.qty)}주${t.market === 'US' ? ` × ${rate(t.fx)}` : ''}</span><span class="up">배당금</span></div>
      <p class="sub">세금 ${won(t.tax)} 뺌 · ${dayLabel(t.day)} 배당락일</p></section>` : `<section class="card">
      <div class="row"><b>${esc(t.name)}</b><b>${wonBox(t.amount)}</b></div>
      <div class="row"><span class="sub">${num(t.qty)}주 × ${money(t.price, t.market)}${t.market === 'US' ? ` × ${rate(t.fx)}` : ''}</span><span class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? '샀어요' : '팔았어요'}</span></div>
      ${t.fee || t.tax ? `<p class="sub">수수료 ${won(t.fee ?? 0)}${t.tax ? ` · 세금 ${won(t.tax)}` : ''}</p>` : ''}
      ${t.ordered ? `<p class="sub">${dayLabel(t.day)} 종가 · ${when(t.at)} 주문</p>`
        : `<div class="row foot"><span class="sub">${dayLabel(t.day)} 종가 · 바로 체결된 예전 거래</span><button class="small" data-remove="${i}" aria-label="${esc(t.name)} 거래 지우기">지우기</button></div>`}</section>`)).join('') || '<p class="note">아직 거래가 없어요.</p>'}
    <h2>백업</h2><div class="stack"><p class="sub">모의투자 장부와 실제 보유는 이 폰에만 저장돼요. 폰을 바꾸거나 앱을 지우기 전에 백업해 두세요.</p>
      <button class="wide" data-act="backup">백업 파일 저장</button>${restoreButton}</div>
    <h2>${many ? '계좌 지우기' : '새로 시작'}</h2><div class="stack"><label class="check"><input type="checkbox" id="sure">${many ? `‘${esc(accountName())}’ 계좌와 거래 기록을 지울게요` : '모의투자 장부를 지우고 시작 금액부터 다시 정할게요'}</label>
      <p class="sub">${many ? '다른 계좌와 실제 보유는' : '실제 보유는'} 지워지지 않아요.</p>
      <button class="wide" data-act="reset" id="reset" disabled>${many ? '계좌 지우기' : '새로 시작'}</button></div>`;
}

function render() {
  const ledger = load();
  $('#nav').hidden = $('#settings').hidden = !ledger;
  const { kr, us } = state.data;
  $('#basis').textContent = [kr && `국내 ${dayLabel(kr.day)}`, us && `미국 ${dayLabel(us.day)}`].filter(Boolean).join(' · ') + (kr || us ? ' 종가 기준' : '');
  if (!ledger) { startView(); return; }
  // 설정 화면에서는 같은 자리의 버튼이 내 계좌로 돌아가는 '닫기'가 된다.
  const inSettings = state.tab === 'settings';
  $('#settings').textContent = inSettings ? '닫기' : '설정';
  $('#settings').dataset.tab = inSettings ? 'home' : 'settings';
  document.querySelectorAll('[data-tab]').forEach((b) => (b.dataset.tab === state.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  if (ledger.auto && ['buy', 'sell'].includes(state.tab)) {
    main.innerHTML = `<div class="stack"><p class="note">‘${esc(accountName())}’ 계좌는 자동매매로만 사고팔아요. 직접 사고팔려면 내 계좌에서 다른 계좌를 골라 주세요.</p><button class="wide" data-tab="home">내 계좌로 가기</button></div>`;
    return;
  }
  const acc = account(ledger);
  ({ home: () => homeView(acc), buy: buyView, sell: () => sellView(acc), history: () => historyView(ledger), settings: settingsView })[state.tab]();
  if (accounts().list.length > 1 && ['buy', 'sell', 'history'].includes(state.tab)) main.insertAdjacentHTML('afterbegin', `<p class="sub where">‘${esc(accountName())}’ 계좌</p>`);
}

function showFound() {
  const market = (state.edit ?? state.draft)?.market ?? state.market;
  const list = search(market, $('#search').value);
  $('#found').innerHTML = list.length
    ? `<div class="found">${list.map((c) => `<button data-code="${esc(c)}"><span>${esc(book(market).get(c).name)}</span><span class="sub">${esc(c)}</span></button>`).join('')}</div>`
    : $('#search').value.trim() && book(market) ? '<p class="sub">찾는 종목이 없어요.</p>' : '';
}

// ---- 동작
function submit(side) {
  const c = current(side), qty = digits($('#qty').value);
  save(placeOrder(load(), { side, code: c.code, name: c.name, market: c.market, source: c.source, qty, price: c.q.price, fx: c.q.fx }, loadRates()));
  state.tab = 'home';
  state.buyCode = null;
  localStorage.setItem(VIEW_KEY, 'mock');
  navigator.storage?.persist?.();
  render();
  notice(`${c.name} ${num(qty)}주 ${side === 'buy' ? '사기' : '팔기'}를 주문했어요. ${closeLabel(c.market)}로 체결돼요.`);
}

async function backup() {
  const name = `stock-ledger-backup-${new Date().toLocaleDateString('sv-SE')}.json`;
  const { current, list } = accounts(), all = { current, list: list.map((a) => ({ ...a, ledger: load(a.id) })) };
  const file = new File([JSON.stringify({ ...load(all.list[0].id), accounts: all, real: loadReal(), rates: loadRates() })], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

const actions = {
  start() { save(open(digits($('#start').value))); state.tab = 'home'; navigator.storage?.persist?.(); render(); },
  max() { $('#qty').value = num(current($('#go').dataset.side).most); updateSum($('#go').dataset.side); },
  async reload() { await loadPrices(); render(); },
  backup,
  restore() { $('#file').click(); },
  saveRates() {
    const value = (id) => ($(id).value.trim() ? decimal($(id).value) : NaN);
    saveRates(checkRates({ KR: { fee: value('#kfee'), tax: value('#ktax'), dividend: value('#kdiv') }, US: { fee: value('#ufee'), tax: value('#utax'), dividend: value('#udiv') } }));
    document.activeElement?.blur();
    render();
    notice('저장했어요. 모의투자는 새 거래와 새 배당부터 적용돼요.');
  },
  resetRates() { localStorage.removeItem(RATES_KEY); render(); notice('기본값으로 되돌렸어요.'); },
  addReal() { state.edit = { market: 'KR', code: null }; render(); scrollTo({ top: 0 }); },
  closeReal() { state.edit = null; render(); },
  saveReal() {
    const h = formHolding();
    saveReal(putHolding(loadReal(), h));
    state.edit = null;
    navigator.storage?.persist?.();
    render();
    notice(`${h.name} ${qtyText(h.qty)}주를 저장했어요.`);
  },
  deleteReal() {
    const { name } = formHolding();
    saveReal(loadReal().filter((h) => h.code !== state.edit.code));
    state.edit = null;
    render();
    notice(`${name} 기록을 지웠어요.`);
  },
  cancel() { state.restoring = null; notice(''); },
  replace() {
    const { real, rates, accounts: all, ...ledger } = state.restoring, old = accounts().list;
    const next = all ?? { current: '1', list: [{ id: '1', name: '직접 매매', ledger }] };
    for (const a of next.list) save(a.ledger, a.id);
    saveAccounts(next);
    for (const { id } of old) if (!next.list.some((a) => a.id === id)) localStorage.removeItem(keyOf(id));
    if (real) saveReal(real);
    if (rates) saveRates(rates);
    Object.assign(state, { edit: null, draft: null, report: null, tab: 'home', buyCode: null, sellCode: null, restoring: null });
    render();
    notice('백업한 장부를 불러왔어요.');
  },
  reset() {
    const { current, list } = accounts(), rest = list.filter((a) => a.id !== current), name = accountName();
    if (rest.length) saveAccounts({ current: rest[0].id, list: rest });
    else localStorage.removeItem(ACCOUNTS_KEY);
    localStorage.removeItem(keyOf(current));
    Object.assign(state, { tab: 'home', buyCode: null, sellCode: null });
    render();
    notice(rest.length ? `‘${name}’ 계좌를 지웠어요.` : '새 장부로 시작해요.');
  },
  addAccount() { state.draft = newDraft(); notice(''); render(); scrollTo({ top: 0 }); },
  // 계좌를 만들다가 열어도 입력하던 값과 보던 자리로 돌아온다.
  openReport() { state.back = scrollY; state.report = state.reports.at(-1).period; notice(''); render(); scrollTo({ top: 0 }); },
  closeReport() { state.report = null; render(); scrollTo({ top: state.back }); },
  closeDraft() { state.draft = null; render(); scrollTo({ top: 0 }); },
  otherStock() { state.draft.code = null; render(); $('#search').focus(); },
  async testRule() {
    const period = testPeriod(testSources());
    const box = $('#test'), auto = state.draft ? null : load().auto, rule = auto ? auto.rule : checkRule(draftRule());
    const start = auto ? load().start : open(digits(state.draft.start)).start, asked = JSON.stringify([state.draft, state.period]);
    const data = await autoData(rule);
    if (!box.isConnected || JSON.stringify([state.draft, state.period]) !== asked) return; // 받는 사이에 화면이나 값이 바뀌었다.
    const run = (r) => backtest(r, start, ...data, loadRates(), period);
    box.innerHTML = testCard(run(rule), rule.type !== 'hold' && run(rule.assets ? { ...rule, cycle: 'never' } : { ...rule, type: 'hold' }), rule);
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
  async createAccount() {
    const d = state.draft;
    if (d.busy) return;
    d.busy = true;
    try {
      let ledger = open(digits(d.start)), name = d.name.trim(), twin = null;
      if (d.type === 'manual') name ||= '직접 매매';
      else {
        const rule = checkRule(draftRule());
        ledger = startAuto(ledger, rule, ...await autoData(rule), loadRates());
        name ||= rule.model ? MODELS[rule.model].name : RULES[rule.type].name;
        if (rule.model && d.twin && accounts().list.length < MAX_ACCOUNTS - 1) {
          const spy = checkRule({ type: 'hold', code: 'SPY', name: book('US')?.get('SPY')?.name, market: 'US', source: 'us' });
          twin = startAuto(open(digits(d.start)), spy, ...await autoData(spy), loadRates());
        }
      }
      if (state.draft !== d) return; // 받는 사이에 취소했다.
      const { list } = accounts(), id = String(1 + Math.max(...list.map((a) => Number(a.id))));
      const added = [{ id, name }];
      save(ledger, id);
      if (twin) { const next = String(Number(id) + 1); save(twin, next); added.push({ id: next, name: 'S&P500 그대로 두기' }); }
      saveAccounts({ current: id, list: [...list, ...added] });
      Object.assign(state, { draft: null, buyCode: null, sellCode: null });
      navigator.storage?.persist?.();
      render();
      notice(`‘${name}’ 계좌를 만들었어요.`);
    } finally { d.busy = false; }
  },
  async toggleAuto() {
    const { current } = accounts(), { on } = load().auto, rule = freshRule(load().auto.rule);
    if (on) save(stopAuto(load()));
    else {
      const data = await autoData(rule);
      if (!load(current)?.auto || load(current).auto.on) return;
      save(startAuto(load(current), rule, ...data, loadRates()), current);
    }
    render();
    notice(on ? '자동매매를 멈췄어요. 가진 주식은 그대로 있어요.' : '자동매매를 다시 켰어요.');
  },
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.tab) { state.tab = b.dataset.tab; state.edit = state.draft = state.report = null; notice(''); render(); scrollTo({ top: 0 }); }
    else if (b.dataset.view) { localStorage.setItem(VIEW_KEY, b.dataset.view); render(); }
    else if (b.dataset.edit) {
      const h = loadReal().find((x) => x.code === b.dataset.edit);
      state.edit = { market: h.market, code: h.code };
      render();
      scrollTo({ top: 0 });
    }
    else if (b.dataset.account) { saveAccounts({ ...accounts(), current: b.dataset.account }); Object.assign(state, { buyCode: null, sellCode: null }); render(); }
    else if (b.dataset.rule) { state.draft.type = b.dataset.rule; render(); }
    else if (b.dataset.model) { state.draft.model = b.dataset.model; render(); }
    else if (b.dataset.periodReport) { state.report = b.dataset.periodReport; render(); }
    else if (b.dataset.cycle) { state.draft.cycle = b.dataset.cycle; render(); }
    else if (b.dataset.drop) { state.draft.assets.splice(Number(b.dataset.drop), 1); splitEvenly(state.draft); render(); }
    else if (state.draft?.type === 'mix' && b.dataset.code) addAsset(b.dataset.code);
    else if (b.dataset.every) { state.draft.every = b.dataset.every; render(); }
    else if (b.dataset.months) { state.period = { months: Number(b.dataset.months) }; showPeriod(); }
    else if (b.dataset.weekday) { state.draft.weekday = Number(b.dataset.weekday); render(); }
    else if (state.draft && b.dataset.market) { state.draft.market = b.dataset.market; render(); }
    else if (state.draft && b.dataset.code) { state.draft.code = b.dataset.code; document.activeElement?.blur(); render(); }
    else if (state.edit && b.dataset.market) { state.edit.market = b.dataset.market; render(); }
    else if (state.edit && b.dataset.code) { state.edit.code = b.dataset.code; render(); scrollTo({ top: 0 }); $('#rqty').focus(); }
    else if (b.dataset.market) { state.market = b.dataset.market; state.buyCode = null; render(); }
    else if (b.dataset.code) { state.buyCode = b.dataset.code; document.activeElement?.blur(); render(); }
    else if (b.dataset.hold) { state.sellCode = b.dataset.hold; render(); }
    else if (b.dataset.cancel) { save(cancelOrder(load(), Number(b.dataset.cancel))); render(); notice('주문을 취소했어요.'); }
    else if (b.dataset.remove) { save(removeOldTrade(load(), Number(b.dataset.remove))); render(); notice('거래를 지웠어요.'); }
    else if (b.id === 'go') submit(b.dataset.side);
    else if (b.dataset.act) await actions[b.dataset.act]();
  } catch (err) {
    if (!(err instanceof LedgerError)) console.error(err);
    notice(err instanceof LedgerError ? err.message : '문제가 생겨 처리하지 못했어요. 앱을 닫았다가 다시 열어 주세요.', true);
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'search') { if (!editing()) { state.buyCode = null; $('#order').innerHTML = ''; } showFound(); }
  if ('decimal' in t.dataset) { t.value = decimalText(t.value); if (state.edit?.code) preview(); }
  if (t.id === 'qty') { const n = digits(t.value); t.value = n ? num(n) : ''; updateSum($('#go').dataset.side); }
  if (t.id === 'start') { const n = Math.min(digits(t.value), 1e12); t.value = n ? num(n) : ''; $('#words').textContent = wonWords(n); }
  if ('won' in t.dataset) { const n = Math.min(digits(t.value), 1e12); t.value = n ? num(n) : ''; t.nextElementSibling.textContent = wonWords(n); }
  if ('num' in t.dataset) t.value = t.value.replace(/\D/g, '').slice(0, 2);
  if (t.dataset.weight) {
    t.value = t.value.replace(/\D/g, '').slice(0, 2);
    Object.assign(state.draft, { equal: false }).assets[Number(t.dataset.weight)].weight = t.value;
    showRule();
  }
  if (t.dataset.draft) { state.draft[t.dataset.draft] = t.value; showRule(); }
  if (t.id === 'sure') $('#reset').disabled = !t.checked;
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if ('twin' in t.dataset) state.draft.twin = t.checked;
  if ('again' in t.dataset) { state.draft.again = t.checked; showRule(); }
  if (t.id === 'rbought') { const code = state.edit.code; loadPays([formHolding()]).then(() => { if (state.edit?.code === code) preview(); }); }
  if (t.dataset.period) { state.period = { ...testPeriod(testSources()), [t.dataset.period]: t.value }; showPeriod(); }
});
document.addEventListener('focusin', (e) => { if (e.target.id === 'search') e.target.select(); });

document.addEventListener('change', async (e) => {
  if (e.target.id === 'file' && e.target.files[0]) {
    try {
      const text = await e.target.files[0].text(), l = parseBackup(text), { real, rates, accounts: all } = JSON.parse(text);
      if (all !== undefined) l.accounts = parseAccounts(all); // 예전 백업에는 계좌가 하나뿐이다.
      if (real !== undefined) l.real = parseHoldings(real); // 예전 백업에는 실제 보유와 비율이 없다.
      if (rates !== undefined) l.rates = checkRates(rates);
      state.restoring = l;
      if (!load()) { actions.replace(); return; }
      notice('');
      $('#notice').innerHTML = `<div class="note stack"><p>지금 ${accounts().list.length > 1 ? '모의투자 계좌를 모두' : '장부를'} 지우고 백업 내용(${l.accounts?.list.length > 1 ? `계좌 ${l.accounts.list.length}개` : `시작 금액 ${wonLine(l.start)}, 거래 ${num(l.trades.length)}건`}${l.real ? `, 실제 보유 ${num(l.real.length)}종목` : ''})으로 바꿀까요?</p>
        <div class="seg"><button data-act="cancel">취소</button><button data-act="replace">바꾸기</button></div></div>`;
      scrollTo({ top: 0 });
    } catch (err) {
      if (!(err instanceof LedgerError)) console.error(err);
      notice(err instanceof LedgerError ? err.message : '파일을 읽지 못했어요.', true);
    } finally { e.target.value = ''; }
  }
});

// 새 버전이 올라왔으면 앱을 다시 불러온다. 같은 버전으로는 한 번만 시도해서 되풀이되지 않게 한다.
async function updateApp() {
  if (VERSION.startsWith('__')) return false;
  const latest = await fetch('version.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!latest || latest.version === VERSION || sessionStorage.getItem('updated-to') === latest.version) return false;
  sessionStorage.setItem('updated-to', latest.version);
  await (await navigator.serviceWorker?.getRegistration())?.update().catch(() => {});
  // 브라우저에 남은 예전 파일을 새 파일로 바꿔 놓고 다시 연다.
  await Promise.all(['./', 'app.js', 'matrix.js', 'ledger.js', 'rates.js', 'real.js', 'auto.js', 'mix.js', 'follow.js', 'forecast.js', 'accounts.js', 'style.css'].map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
  location.reload();
  return true;
}

// 새 종가를 받고 대기 주문을 체결한다. 입력 중인 화면은 건드리지 않는다.
async function refresh() {
  await loadPrices();
  const results = await settle();
  if (['home', 'history'].includes(state.tab) && !editing()) render();
  showResults(results);
}

// 앱을 다시 열었을 때도 새로 받는다.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.loaded) return;
  if (!editing() && !document.activeElement?.matches('input') && ['home', 'history'].includes(state.tab) && await updateApp()) return;
  await refresh();
});

// 화면을 아래로 당겼다 놓으면 새로고침한다. 홈 화면에 추가한 앱에는 이 기능이 없어서 직접 만든다.
const PULL = 60; // 이만큼(px) 내려오면 새로고침
const pull = { from: null, height: 0, busy: false };
const showPull = (height, text = '') => {
  pull.height = height;
  $('#pull').style.height = `${height}px`;
  if ($('#pull').textContent !== text) $('#pull').textContent = text;
};
const canPull = () => !pull.busy && state.loaded && load() && !editing() && ['home', 'history'].includes(state.tab) && scrollY <= 0;

function dragPull(e) {
  const dx = e.touches[0].clientX - pull.from.x, dy = e.touches[0].clientY - pull.from.y;
  // 위로 밀거나 옆으로 밀거나 두 손가락이면 평소처럼 움직이게 둔다.
  if (e.touches.length > 1 || (!pull.height && (dy <= 0 || Math.abs(dx) > dy))) return endPull();
  if (e.cancelable) e.preventDefault();
  const height = Math.max(1, Math.min(dy * 0.5, PULL + 20));
  showPull(height, height >= PULL ? '놓으면 새로고침' : '당겨서 새로고침');
}
function endPull() {
  removeEventListener('touchmove', dragPull);
  pull.from = null;
  if (!pull.busy) showPull(0);
}
async function dropPull() {
  if (!pull.from) return;
  const go = pull.height >= PULL;
  pull.busy = go;
  endPull();
  if (!go) return;
  showPull(PULL - 16, '새 종가 확인 중…');
  try {
    // 너무 빨리 끝나면 확인했는지 알 수 없어서 잠깐은 보여 준다.
    const [updating] = await Promise.all([updateApp(), new Promise((done) => setTimeout(done, 500))]);
    if (updating) return;
    if (!navigator.onLine) return notice('인터넷이 끊겨 있어요. 연결한 뒤 다시 당겨 주세요.', true);
    notice(''); // 체결 소식이 있으면 refresh가 다시 채운다.
    await refresh();
    if (!$('#notice').textContent) notice(`새로고침했어요. ${$('#basis').textContent}이에요.`);
  } finally { pull.busy = false; showPull(0); }
}
addEventListener('touchstart', (e) => {
  if (e.touches.length > 1 || !canPull()) return;
  pull.from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  addEventListener('touchmove', dragPull, { passive: false }); // 당길 때만 붙여서 평소 스크롤은 느려지지 않는다.
}, { passive: true });
addEventListener('touchend', dropPull);
addEventListener('touchcancel', endPull);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
await loadPrices();
const filled = await settle();
render();
showResults(filled);
updateApp();
if (load() && !state.books.KR && !state.books.US) notice('종가를 받지 못했어요. 인터넷 연결을 확인해 주세요.', true);
