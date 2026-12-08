// Pioggia di coriandoli dorati per i colpi grossi.

const COLORS = ['#f2c96b', '#e3b458', '#fff6dc', '#d2283c', '#f7f1e1'];

export function burst(canvas, strength = 1) {
  if (!canvas || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = (canvas.width = innerWidth * dpr);
  const h = (canvas.height = innerHeight * dpr);
  const g = canvas.getContext('2d');
  const n = Math.round(110 * strength);
  const parts = [];
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? 1 : -1;
    parts.push({
      x: w / 2 + side * w * 0.18 * Math.random(),
      y: h * 0.62,
      vx: (Math.random() - 0.5) * 16 * dpr,
      vy: -(7 + Math.random() * 13) * dpr,
      s: (4 + Math.random() * 6) * dpr,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      c: COLORS[i % COLORS.length],
      life: 90 + Math.random() * 50,
    });
  }
  let frame = 0;
  canvas.style.display = 'block';
  (function step() {
    g.clearRect(0, 0, w, h);
    let alive = 0;
    for (const p of parts) {
      if (frame > p.life) continue;
      alive++;
      p.vy += 0.42 * dpr;
      p.vx *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.globalAlpha = Math.min(1, (p.life - frame) / 25);
      g.fillStyle = p.c;
      g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      g.restore();
    }
    frame++;
    if (alive) requestAnimationFrame(step);
    else {
      g.clearRect(0, 0, w, h);
      canvas.style.display = 'none';
    }
  })();
}
