// 영화 매트릭스의 컴퓨터 화면처럼, 좌우 반전된 반각 가타카나와 숫자가 거친 도트로 내려오는 배경.
// 배터리를 아끼려고 천천히 그리고, 앱이 안 보이면 멈춥니다.
const GLYPHS = [...'ｦｱｳｴｵｶｷｹｺｻｼｽｾｿﾀﾂﾃﾅﾆﾇﾈﾊﾋﾎﾏﾐﾑﾒﾓﾔﾕﾗﾘﾜｱｳｶｷｹｻｼｽｾﾀﾂﾃﾅﾆﾈﾊﾋﾎﾏﾐﾒﾓﾗﾘﾜ012345789Z:.=*+<>"'];
const FONT = "'Hiragino Kaku Gothic ProN', 'Yu Gothic', 'Noto Sans JP', 'Noto Sans CJK JP', monospace"; // Pretendard에는 가타카나가 없다.
const DOT = 1.5, CELL_W = 9, CELL_H = 12, FRAME = 70; // 점 하나의 크기(px), 글자 한 칸의 점 개수, 한 칸 내려가는 간격(ms)
const COLORS = ['#dcffe8', '#3dff8b', '#00d95a', '#00a344', '#006e2e', '#00401b']; // 맨 앞 글자부터 꼬리까지, 계단처럼 끊어지는 밝기
const canvas = document.querySelector('#matrix'), ctx = canvas.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const pick = () => Math.floor(Math.random() * GLYPHS.length);
let drops = [], rows = 0, width = 0, height = 0, last = 0, timer = 0;

// 글자를 크게 그린 뒤 점으로 줄여 도트 글자로 만든다. 색마다 한 줄씩 미리 그려 두고 복사해서 쓴다.
const atlas = (() => {
  const big = 6, src = document.createElement('canvas'), out = document.createElement('canvas');
  src.width = CELL_W * big * GLYPHS.length;
  src.height = CELL_H * big;
  const s = src.getContext('2d', { willReadFrequently: true });
  s.font = `600 ${CELL_H * big * 0.92}px ${FONT}`;
  s.textAlign = 'center';
  s.textBaseline = 'middle';
  GLYPHS.forEach((g, i) => {
    s.save();
    s.translate((i + 0.5) * CELL_W * big, src.height / 2);
    s.scale(-1, 1); // 거울처럼 좌우를 뒤집는다.
    s.fillText(g, 0, 0, (CELL_W - 1) * big);
    s.restore();
  });
  const pixels = s.getImageData(0, 0, src.width, src.height).data;
  out.width = CELL_W * GLYPHS.length;
  out.height = CELL_H * COLORS.length;
  const o = out.getContext('2d');
  for (let y = 0; y < CELL_H; y++) for (let x = 0; x < out.width; x++) {
    let ink = 0;
    for (let dy = 0; dy < big; dy++) for (let dx = 0; dx < big; dx++) ink += pixels[((y * big + dy) * src.width + x * big + dx) * 4 + 3];
    if (ink / (big * big * 255) < 0.4) continue;
    COLORS.forEach((color, row) => { o.fillStyle = color; o.fillRect(x, row * CELL_H + y, 1, 1); });
  }
  return out;
})();

const newDrop = (row) => ({ row, speed: Math.random() < 0.35 ? 1 : 0.5, length: 8 + Math.floor(Math.random() * 16), trail: [] });

function resize() {
  // 폰에서 주소창이 접히며 높이만 조금 바뀔 때는 처음부터 다시 그리지 않는다.
  if (innerWidth === width && innerHeight <= height) return;
  width = innerWidth;
  height = innerHeight;
  canvas.width = Math.ceil(width / DOT);
  canvas.height = Math.ceil(height / DOT);
  rows = Math.ceil(canvas.height / CELL_H);
  drops = Array.from({ length: Math.ceil(canvas.width / CELL_W) }, () => newDrop(Math.floor(Math.random() * rows * 1.6) - rows * 0.6));
  for (const d of drops) for (let i = 0; i < d.length; i++) d.trail.push(pick());
  draw();
}

function step() {
  drops.forEach((d, i) => {
    const before = Math.floor(d.row);
    d.row += d.speed;
    if (Math.floor(d.row) > before) {
      d.trail.unshift(pick());
      d.trail.length = Math.min(d.trail.length, d.length);
    }
    if (Math.random() < 0.08) d.trail[Math.floor(Math.random() * d.trail.length)] = pick();
    if (d.row - d.length > rows) drops[i] = newDrop(-Math.floor(Math.random() * 14));
  });
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drops.forEach((d, i) => d.trail.forEach((g, k) => {
    const row = Math.floor(d.row) - k;
    if (row < 0 || row > rows) return;
    const shade = k === 0 ? 0 : 1 + Math.floor((k - 1) / d.length * (COLORS.length - 1));
    ctx.drawImage(atlas, g * CELL_W, shade * CELL_H, CELL_W, CELL_H, i * CELL_W, row * CELL_H, CELL_W, CELL_H);
  }));
}

function loop(now) {
  if (now - last >= FRAME) {
    last = now;
    step();
    draw();
  }
  timer = requestAnimationFrame(loop);
}

// 화면이 보일 때만 움직인다. 폰에서 '동작 줄이기'를 켰으면 멈춘 그림만 보여 준다.
function play() {
  cancelAnimationFrame(timer);
  if (!document.hidden && !calm.matches) timer = requestAnimationFrame(loop);
}

resize();
play();
addEventListener('resize', resize);
document.addEventListener('visibilitychange', play);
calm.addEventListener('change', play);
