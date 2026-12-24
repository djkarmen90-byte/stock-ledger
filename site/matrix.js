// 영화 매트릭스처럼 좌우 반전된 반각 가타카나와 숫자가 비처럼 내려오는 배경. 배터리를 아끼려고 천천히 그리고, 앱이 안 보이면 멈춥니다.
const GLYPHS = [...'ｦｱｳｴｵｶｷｹｺｻｼｽｾｿﾀﾂﾃﾅﾆﾇﾈﾊﾋﾎﾏﾐﾑﾒﾓﾔﾕﾗﾘﾜｱｳｶｷｹｻｼｽｾﾀﾂﾃﾅﾆﾈﾊﾋﾎﾏﾐﾒﾓﾗﾘﾜ012345789Z:.=*+<>"'];
const FONT = "'Hiragino Kaku Gothic ProN', 'Yu Gothic', 'Noto Sans JP', 'Noto Sans CJK JP', monospace"; // Pretendard에는 가타카나가 없다.
const SIZE = 17, COLUMN = 13, FRAME = 70; // 글자 높이와 줄 간격(px), 한 칸 내려가는 간격(ms)
const canvas = document.querySelector('#matrix'), ctx = canvas.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const pick = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
let drops = [], rows = 0, width = 0, height = 0, last = 0, timer = 0;

const newDrop = (row) => ({ row, speed: Math.random() < 0.35 ? 1 : 0.5, length: 8 + Math.floor(Math.random() * 16), trail: [] });

function resize() {
  // 폰에서 주소창이 접히며 높이만 조금 바뀔 때는 처음부터 다시 그리지 않는다.
  if (innerWidth === width && innerHeight <= height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  width = innerWidth;
  height = innerHeight;
  canvas.width = width * scale;
  canvas.height = height * scale;
  ctx.setTransform(-scale, 0, 0, scale, canvas.width, 0); // 글자가 거울처럼 뒤집혀 보이게 좌우를 뒤집어 그린다.
  ctx.font = `600 ${SIZE}px ${FONT}`;
  ctx.textAlign = 'center';
  rows = Math.ceil(height / SIZE);
  drops = Array.from({ length: Math.ceil(width / COLUMN) }, () => newDrop(Math.floor(Math.random() * rows * 1.6) - rows * 0.6));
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
  ctx.clearRect(0, 0, width, height);
  drops.forEach((d, i) => d.trail.forEach((g, k) => {
    const y = (Math.floor(d.row) - k + 1) * SIZE;
    if (y < 0 || y > height + SIZE) return;
    ctx.fillStyle = k === 0 ? '#d8ffe4' : `rgba(0, 255, 102, ${(0.85 * (1 - k / d.length)).toFixed(2)})`;
    ctx.fillText(g, i * COLUMN + COLUMN / 2, y);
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
