window.CV_TEMPLATES = {
  partikel: {
    name: "Partikel",
    code: `/* props [
  {"key":"count","label":"Jumlah partikel","type":"range","min":20,"max":180,"step":10,"value":80},
  {"key":"speed","label":"Kecepatan","type":"range","min":0.2,"max":3,"step":0.1,"value":1},
  {"key":"bg","label":"Warna latar","type":"color","value":"#070912"},
  {"key":"glow","label":"Efek cahaya","type":"checkbox","value":true}
] */
// Partikel 2D bergerak dengan seed tetap (deterministik)
ctx.fillStyle = P.bg;
ctx.fillRect(0, 0, W, H);

const N = Math.round(P.count);
const colors = ["#60a5fa", "#a78bfa", "#38bdf8", "#f472b6", "#facc15"];

for (let i = 0; i < N; i++) {
  const sp = (0.25 + rnd(i + 1) * 0.9) * P.speed;
  const x0 = rnd(i + 101) * W;
  const y0 = rnd(i + 202) * H;
  const x = (x0 + Math.sin(t * sp * 1.4 + i) * W * 0.08 + W) % W;
  const y = (y0 - t * sp * H * 0.12 + H * 10) % H;
  const r = Math.max(1.5, Math.min(W, H) * (0.003 + rnd(i + 303) * 0.007));

  ctx.beginPath();
  ctx.fillStyle = colors[i % colors.length];
  if (P.glow) {
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = r * 4;
  } else {
    ctx.shadowBlur = 0;
  }
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}
ctx.shadowBlur = 0;`
  },

  kubus: {
    name: "Kubus 3D",
    code: `/* props [
  {"key":"color","label":"Warna garis","type":"color","value":"#60a5fa"},
  {"key":"speed","label":"Kecepatan putar","type":"range","min":0.2,"max":3,"step":0.1,"value":1},
  {"key":"dots","label":"Tampilkan titik sudut","type":"checkbox","value":true},
  {"key":"bg","label":"Warna latar","type":"color","value":"#06080f"}
] */
// Kubus wireframe 3D berputar
ctx.fillStyle = P.bg;
ctx.fillRect(0, 0, W, H);

const s = Math.min(W, H) * 0.24;
const V = [
  [-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],
  [-1,-1, 1],[1,-1, 1],[1,1, 1],[-1,1, 1]
];
const E = [
  [0,1],[1,2],[2,3],[3,0],
  [4,5],[5,6],[6,7],[7,4],
  [0,4],[1,5],[2,6],[3,7]
];

const ax = t * 0.9 * P.speed;
const ay = t * 1.2 * P.speed;
const cx = Math.cos(ax), sx = Math.sin(ax);
const cy = Math.cos(ay), sy = Math.sin(ay);

const pts = V.map(([x, y, z]) => {
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  const x2 = x * cy + z1 * sy;
  const z2 = -x * sy + z1 * cy;
  const p = 3.2 / (4.4 - z2);
  return [W / 2 + x2 * s * p, H / 2 + y1 * s * p];
});

ctx.strokeStyle = P.color;
ctx.lineWidth = Math.max(2, Math.min(W, H) * 0.005);
ctx.lineJoin = "round";
ctx.shadowColor = P.color;
ctx.shadowBlur = 14;

for (const [a, b] of E) {
  ctx.beginPath();
  ctx.moveTo(pts[a][0], pts[a][1]);
  ctx.lineTo(pts[b][0], pts[b][1]);
  ctx.stroke();
}

if (P.dots) {
  ctx.fillStyle = "#e0f2fe";
  for (const [x, y] of pts) {
    ctx.beginPath();
    ctx.arc(x, y, ctx.lineWidth * 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
}
ctx.shadowBlur = 0;`
  },

  gelombang: {
    name: "Gelombang",
    code: `/* props [
  {"key":"lines","label":"Jumlah gelombang","type":"range","min":2,"max":10,"step":1,"value":5},
  {"key":"speed","label":"Kecepatan","type":"range","min":0.3,"max":3,"step":0.1,"value":1.2},
  {"key":"colorA","label":"Warna utama","type":"color","value":"#38bdf8"},
  {"key":"colorB","label":"Warna aksen","type":"color","value":"#a78bfa"}
] */
// Gelombang sinus bertumpuk
ctx.fillStyle = "#06080f";
ctx.fillRect(0, 0, W, H);

const total = Math.round(P.lines);
const amp = Math.min(W, H) * 0.12;
const step = Math.max(4, Math.floor(W / 140));

for (let l = 0; l < total; l++) {
  const ratio = l / Math.max(1, total - 1);
  ctx.beginPath();
  for (let x = 0; x <= W; x += step) {
    const nx = x / W;
    const wave =
      Math.sin(nx * Math.PI * 4 + t * P.speed * 2 + l * 0.6) *
      Math.sin(nx * Math.PI);
    const y = H / 2 + wave * amp * (0.55 + ratio * 0.6);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = l % 2 === 0 ? P.colorA : P.colorB;
  ctx.globalAlpha = 0.35 + ratio * 0.6;
  ctx.lineWidth = Math.max(2, Math.min(W, H) * 0.004);
  ctx.stroke();
}
ctx.globalAlpha = 1;`
  },

  intro: {
    name: "Teks Intro",
    code: `/* props [
  {"key":"title","label":"Judul utama","type":"text","value":"CODE → VIDEO"},
  {"key":"subtitle","label":"Subjudul","type":"text","value":"Dibuat dari JavaScript di HP"},
  {"key":"accent","label":"Warna aksen","type":"color","value":"#7c3aed"},
  {"key":"bg","label":"Warna latar","type":"color","value":"#090b14"}
] */
// Intro teks minimalis dengan animasi fade + naik
ctx.fillStyle = P.bg;
ctx.fillRect(0, 0, W, H);

const grad = ctx.createRadialGradient(W/2, H/2, 10, W/2, H/2, Math.max(W, H) * 0.55);
grad.addColorStop(0, P.accent + "44");
grad.addColorStop(1, "transparent");
ctx.fillStyle = grad;
ctx.fillRect(0, 0, W, H);

const p = Math.min(1, t / 0.9);
const ease = 1 - Math.pow(1 - p, 3);
const offsetY = (1 - ease) * H * 0.06;

ctx.save();
ctx.globalAlpha = ease;
ctx.textAlign = "center";
ctx.textBaseline = "middle";

ctx.fillStyle = "#f8fafc";
ctx.font = \`800 \${Math.round(Math.min(W, H) * 0.095)}px system-ui, sans-serif\`;
ctx.fillText(P.title, W / 2, H / 2 - Math.min(W, H) * 0.03 + offsetY);

ctx.fillStyle = "#cbd5e1";
ctx.font = \`500 \${Math.round(Math.min(W, H) * 0.038)}px system-ui, sans-serif\`;
ctx.fillText(P.subtitle, W / 2, H / 2 + Math.min(W, H) * 0.06 + offsetY);

const barW = Math.min(W, H) * 0.35 * ease;
ctx.fillStyle = P.accent;
ctx.fillRect(W / 2 - barW / 2, H / 2 + Math.min(W, H) * 0.12, barW, Math.max(3, H * 0.004));
ctx.restore();`
  }
};
