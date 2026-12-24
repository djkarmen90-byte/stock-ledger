import { LedgerError, account, maxBuyable, open, parseBackup, toWon, trade } from './ledger.js';

const KEY = 'stock-ledger';
const $ = (s) => document.querySelector(s);
const main = $('#main');
const state = { tab: 'home', market: 'KR', buyCode: null, sellCode: null, data: {}, loaded: false };

// ---- 저장
const load = () => {
  const text = localStorage.getItem(KEY);
  return text ? JSON.parse(text) : null;
};
const save = (ledger) => localStorage.setItem(KEY, JSON.stringify(ledger));

// ---- 표시
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => Math.round(n).toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
const signed = (n) => `${n > 0 ? '+' : ''}${won(n)}`;
const usd = (n) => '$' + n.toLocaleString('en-US', n >= 1
  ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const money = (n, market) => (market === 'US' ? usd(n) : won(n));
const rate = (fx) => `${fx.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원`;
const change = (amount, base) => {
  const pct = base ? (amount / base) * 100 : 0;
  const css = amount > 0 ? 'up' : amount < 0 ? 'down' : '';
  return `<span class="${css}">${signed(amount)} (${pct > 0 ? '+' : ''}${pct.toFixed(2)}%)</span>`;
};
const dayLabel = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${'일월화수목금토'[d.getUTCDay()]})`;
};
const basisOf = (q, market) =>
  `${dayLabel(q.day)} 종가 ${money(q.price, market)}${market === 'US' ? ` · 1달러 ${rate(q.fx)}` : ''}`;
const digits = (s) => Number(String(s).replace(/[^\d]/g, '') || 0);

let noticeTimer;
function notice(text, warn = false) {
  clearTimeout(noticeTimer);
  $('#notice').innerHTML = text ? `<p class="note${warn ? ' warn' : ''}">${esc(text)}</p>` : '';
  if (text) scrollTo({ top: 0 });
  if (text && !warn) noticeTimer = setTimeout(() => notice(''), 5000);
}

// ---- 종가
async function loadPrices() {
  await Promise.all(['kr', 'us', 'fx'].map(async (name) => {
    try {
      const r = await fetch(`data/${name}.json`, { cache: 'no-cache' });
      if (!r.ok) return;
      const json = await r.json();
      // 시가총액 순서가 유지되도록 객체 대신 Map을 쓴다. (객체는 숫자 모양 코드를 앞으로 옮긴다)
      if (json.stocks) json.stocks = new Map(json.stocks.map(([code, stockName, price]) => [code, [stockName, price]]));
      state.data[name] = json;
    } catch { /* 이미 받은 종가가 있으면 계속 쓴다. */ }
  }));
  state.loaded = true;
}

const book = (market) => state.data[market === 'US' ? 'us' : 'kr'];

function quote(code, market) {
  const stock = book(market)?.stocks.get(code);
  const fx = market === 'US' ? state.data.fx?.rate : 1;
  return stock && fx ? { day: book(market).day, price: stock[1], fx } : null;
}

const valueOf = (h) => {
  const q = quote(h.code, h.market) ?? { price: h.lastPrice, fx: h.lastFx };
  return toWon(h.qty, q.price, q.fx);
};

function search(market, text) {
  const words = text.trim().toLowerCase();
  const stocks = book(market)?.stocks;
  if (!words || !stocks) return [];
  const best = [], rest = [];
  // 자료가 시가총액 순서라, 같은 조건이면 큰 회사가 먼저 나온다.
  for (const [code, [name]] of stocks) {
    const c = code.toLowerCase(), n = name.toLowerCase();
    if (c === words || n === words) best.unshift(code);
    else if (n.startsWith(words) || c.startsWith(words)) best.push(code);
    else if (n.includes(words)) rest.push(code);
  }
  return [...best, ...rest].slice(0, 12);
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
    <p>가상의 돈으로 국내·미국 주식을 사고팔아 보는 장부예요. 얼마로 시작할까요?</p>
    <label>시작 금액 (원)<input type="text" id="start" inputmode="numeric" autocomplete="off" value="10,000,000"></label>
    <button class="primary" data-act="start">시작하기</button>${restoreButton}</div>`;
}

function homeView(acc) {
  const holdings = [...acc.holdings.values()].sort((a, b) => valueOf(b) - valueOf(a));
  const stock = holdings.reduce((sum, h) => sum + valueOf(h), 0);
  const total = acc.cash + stock;
  const row = (k, v) => `<div class="row"><span class="sub">${k}</span><span>${v}</span></div>`;
  main.innerHTML = `<section class="card"><p class="sub">총자산</p><p class="total">${won(total)}</p>
    <p>${change(total - acc.start, acc.start)}</p>
    <div class="rows">${row('현금', won(acc.cash))}${row('주식', won(stock))}${row('팔아서 확정한 손익', signed(acc.realized))}${row('시작 금액', won(acc.start))}</div></section>
    <h2>보유 종목</h2>
    ${holdings.map((h) => {
      const q = quote(h.code, h.market), value = valueOf(h);
      return `<section class="card"><div class="row"><b>${esc(h.name)}</b><b>${won(value)}</b></div>
        <div class="row"><span class="sub">${num(h.qty)}주 · 평균 ${money(h.localCost / h.qty, h.market)}</span><span>${change(value - h.cost, h.cost)}</span></div>
        <p class="sub">${q ? basisOf(q, h.market) : '종가가 없어 마지막 거래 가격으로 계산했어요.'}</p></section>`;
    }).join('') || '<p class="note">아직 가진 주식이 없어요. ‘사기’에서 첫 종목을 골라 보세요.</p>'}
    ${holdings.some((h) => h.market === 'US') ? '<p class="sub">미국 주식 손익에는 환율 변동도 들어 있어요.</p>' : ''}`;
}

function buyView() {
  main.innerHTML = `<div class="stack"><div class="seg">
      <button data-market="KR" aria-pressed="${state.market === 'KR'}">국내</button>
      <button data-market="US" aria-pressed="${state.market === 'US'}">미국</button></div>
    <label>종목<input type="text" id="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="종목 이름이나 코드로 검색"></label>
    <div id="found"></div><div id="order" class="stack"></div></div>`;
  const code = state.buyCode;
  if (code && book(state.market)?.stocks.has(code)) {
    $('#search').value = `${book(state.market).stocks.get(code)[0]} (${code})`;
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

// 지금 화면에서 사거나 팔려는 종목 정보. 가격은 화면에 보여 준 것(state.shown)을 끝까지 쓴다.
function current(side) {
  const acc = account(load());
  if (side === 'buy') {
    const code = state.buyCode, q = state.shown;
    return { acc, code, market: state.market, name: book(state.market).stocks.get(code)[0], q, most: q ? maxBuyable(acc.cash, q.price, q.fx) : 0 };
  }
  const h = acc.holdings.get(state.sellCode);
  return { acc, h, code: h.code, market: h.market, name: h.name, q: state.shown, most: h.qty };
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
  if (!c.most) { box.innerHTML = `${line}<p class="note">현금이 부족해서 1주도 살 수 없어요.</p>`; return; }
  box.innerHTML = `${line}
    <label>수량 (주)<span class="qty"><input type="text" id="qty" inputmode="numeric" autocomplete="off" value="${side === 'buy' ? 1 : c.most}">
      <button data-act="max">최대 ${num(c.most)}주</button></span></label>
    <div id="sum"></div><button class="primary" id="go" data-side="${side}"></button>`;
  updateSum(side);
}

function updateSum(side) {
  const c = current(side), qty = digits($('#qty').value), ok = qty >= 1 && qty <= c.most, go = $('#go');
  go.disabled = !ok;
  go.textContent = `${c.name} ${num(qty)}주 ${side === 'buy' ? '사기' : '팔기'}`;
  if (!ok) {
    $('#sum').innerHTML = `<p class="sub">${qty ? `최대 ${num(c.most)}주까지 ${side === 'buy' ? '살' : '팔'} 수 있어요.` : '수량을 입력해 주세요.'}</p>`;
    return;
  }
  const amount = toWon(qty, c.q.price, c.q.fx);
  if (side === 'buy') {
    $('#sum').innerHTML = `<div class="row"><span class="sub">사는 금액</span><b>${won(amount)}</b></div><div class="row"><span class="sub">남는 현금</span><span>${won(c.acc.cash - amount)}</span></div>`;
  } else {
    const cost = c.h.cost * qty / c.h.qty;
    $('#sum').innerHTML = `<div class="row"><span class="sub">받는 금액</span><b>${won(amount)}</b></div><div class="row"><span class="sub">예상 손익</span>${change(amount - cost, cost)}</div>`;
  }
}

function historyView(ledger) {
  const when = (at) => new Date(at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  main.innerHTML = `${[...ledger.trades].reverse().map((t) => `<section class="card">
      <div class="row"><b>${esc(t.name)}</b><b>${won(t.amount)}</b></div>
      <div class="row"><span class="sub">${num(t.qty)}주 × ${money(t.price, t.market)}${t.market === 'US' ? ` × ${rate(t.fx)}` : ''}</span><span class="${t.side === 'buy' ? 'up' : 'down'}">${t.side === 'buy' ? '샀어요' : '팔았어요'}</span></div>
      <p class="sub">${dayLabel(t.day)} 종가 · ${when(t.at)} 기록</p></section>`).join('') || '<p class="note">아직 거래가 없어요.</p>'}
    <h2>백업</h2><div class="stack"><p class="sub">장부는 이 폰에만 저장돼요. 폰을 바꾸거나 앱을 지우기 전에 백업해 두세요.</p>
      <button class="wide" data-act="backup">백업 파일 저장</button>${restoreButton}</div>
    <h2>새로 시작</h2><div class="stack"><label class="check"><input type="checkbox" id="sure">지금 장부를 지우고 시작 금액부터 다시 정할게요</label>
      <button class="wide" data-act="reset" id="reset" disabled>새로 시작</button></div>`;
}

function render() {
  const ledger = load();
  $('#nav').hidden = !ledger;
  const { kr, us } = state.data;
  $('#basis').textContent = [kr && `국내 ${dayLabel(kr.day)}`, us && `미국 ${dayLabel(us.day)}`].filter(Boolean).join(' · ') + (kr || us ? ' 종가 기준' : '');
  if (!ledger) { startView(); return; }
  document.querySelectorAll('[data-tab]').forEach((b) => (b.dataset.tab === state.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  const acc = account(ledger);
  ({ home: () => homeView(acc), buy: buyView, sell: () => sellView(acc), history: () => historyView(ledger) })[state.tab]();
}

function showFound() {
  const list = search(state.market, $('#search').value);
  $('#found').innerHTML = list.length
    ? `<div class="found">${list.map((c) => `<button data-code="${esc(c)}"><span>${esc(book(state.market).stocks.get(c)[0])}</span><span class="sub">${esc(c)}</span></button>`).join('')}</div>`
    : $('#search').value.trim() && book(state.market) ? '<p class="sub">찾는 종목이 없어요. ETF는 아직 지원하지 않아요.</p>' : '';
}

// ---- 동작
function submit(side) {
  const c = current(side), qty = digits($('#qty').value);
  save(trade(load(), { side, code: c.code, name: c.name, market: c.market, qty, price: c.q.price, fx: c.q.fx, day: c.q.day }));
  if (side === 'buy') state.buyCode = null;
  navigator.storage?.persist?.();
  render();
  notice(`${c.name} ${num(qty)}주를 ${money(c.q.price, c.market)}에 ${side === 'buy' ? '샀어요' : '팔았어요'}.`);
}

async function backup() {
  const name = `stock-ledger-backup-${new Date().toLocaleDateString('sv-SE')}.json`;
  const file = new File([JSON.stringify(load())], name, { type: 'application/json' });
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
  cancel() { state.restoring = null; notice(''); },
  replace() {
    save(state.restoring);
    Object.assign(state, { tab: 'home', buyCode: null, sellCode: null, restoring: null });
    render();
    notice('백업한 장부를 불러왔어요.');
  },
  reset() { localStorage.removeItem(KEY); Object.assign(state, { tab: 'home', buyCode: null, sellCode: null }); render(); notice('새 장부로 시작해요.'); },
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.tab) { state.tab = b.dataset.tab; notice(''); render(); scrollTo({ top: 0 }); }
    else if (b.dataset.market) { state.market = b.dataset.market; state.buyCode = null; render(); }
    else if (b.dataset.code) { state.buyCode = b.dataset.code; document.activeElement?.blur(); render(); }
    else if (b.dataset.hold) { state.sellCode = b.dataset.hold; render(); }
    else if (b.id === 'go') submit(b.dataset.side);
    else if (b.dataset.act) await actions[b.dataset.act]();
  } catch (err) {
    if (!(err instanceof LedgerError)) console.error(err);
    notice(err instanceof LedgerError ? err.message : '문제가 생겨 처리하지 못했어요. 앱을 닫았다가 다시 열어 주세요.', true);
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'search') { state.buyCode = null; $('#order').innerHTML = ''; showFound(); }
  if (t.id === 'qty') { const n = digits(t.value); t.value = n ? num(n) : ''; updateSum($('#go').dataset.side); }
  if (t.id === 'start') { const n = Math.min(digits(t.value), 1e12); t.value = n ? num(n) : ''; }
  if (t.id === 'sure') $('#reset').disabled = !t.checked;
});

document.addEventListener('focusin', (e) => { if (e.target.id === 'search') e.target.select(); });

document.addEventListener('change', async (e) => {
  if (e.target.id === 'file' && e.target.files[0]) {
    try {
      const l = parseBackup(await e.target.files[0].text());
      state.restoring = l;
      if (!load()) { actions.replace(); return; }
      notice('');
      $('#notice').innerHTML = `<div class="note stack"><p>지금 장부를 지우고 백업 내용(시작 금액 ${won(l.start)}, 거래 ${num(l.trades.length)}건)으로 바꿀까요?</p>
        <div class="seg"><button data-act="cancel">취소</button><button data-act="replace">바꾸기</button></div></div>`;
      scrollTo({ top: 0 });
    } catch (err) {
      if (!(err instanceof LedgerError)) console.error(err);
      notice(err instanceof LedgerError ? err.message : '파일을 읽지 못했어요.', true);
    } finally { e.target.value = ''; }
  }
});

// 앱을 다시 열었을 때 새 종가를 받는다. 입력 중인 주문은 건드리지 않는다.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.loaded) return;
  await loadPrices();
  if (state.tab === 'home') render();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
await loadPrices();
render();
if (load() && !state.data.kr && !state.data.us) notice('종가를 받지 못했어요. 인터넷 연결을 확인해 주세요.', true);
