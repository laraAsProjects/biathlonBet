// Gentle falling snow on a full-screen canvas (switched off for "reduce motion").
(() => {
  const c = document.getElementById("snow");
  if (!c || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const ctx = c.getContext("2d");
  let w, h, flakes = [];
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(160, (w * h) / 9000));
    flakes = Array.from({ length: n }, () => newFlake(true));
  }
  function newFlake(anywhere) {
    const r = 1 + Math.random() * 2.8;
    return { x: Math.random() * w, y: anywhere ? Math.random() * h : -10, r, v: 0.3 + r * 0.25, drift: Math.random() * Math.PI * 2, o: 0.5 + Math.random() * 0.5 };
  }
  function tick() {
    ctx.clearRect(0, 0, w, h);
    for (const f of flakes) {
      f.y += f.v; f.drift += 0.01; f.x += Math.sin(f.drift) * 0.4;
      if (f.y > h + 10) Object.assign(f, newFlake(false));
      ctx.globalAlpha = f.o; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
    }
    requestAnimationFrame(tick);
  }
  addEventListener("resize", resize);
  resize(); tick();
})();
