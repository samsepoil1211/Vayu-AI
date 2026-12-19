window.vayuOffice = (function () {
  let canvas, ctx, rafId = 0, time = 0, last = performance.now();
  let assistantName = "VAYU", accent = "#2f7bff", agents = [];
  const sprites = new Map();

  function drawChar(x, y, color, bob, s) {
    ctx.fillStyle = "rgba(0,0,0,0.4)"; ctx.fillRect(x - 6 * s, y + 10 * s, 12 * s, 3 * s);
    ctx.fillStyle = "#1f2c44"; ctx.fillRect(x - 4 * s, y + 5 * s, 3 * s, 5 * s); ctx.fillRect(x + 1 * s, y + 5 * s, 3 * s, 5 * s);
    ctx.fillStyle = color; ctx.fillRect(x - 5 * s, y - 3 * s + bob, 10 * s, 8 * s);
    ctx.fillStyle = "#e6f0ff"; ctx.fillRect(x - s, y + bob, 2 * s, 2 * s);
    ctx.fillStyle = "#d9b59c"; ctx.fillRect(x - 4 * s, y - 10 * s + bob, 8 * s, 7 * s);
    ctx.fillStyle = "#04070f"; ctx.fillRect(x - 3 * s, y - 7 * s + bob, 2 * s, 2 * s); ctx.fillRect(x + s, y - 7 * s + bob, 2 * s, 2 * s);
  }

  function drawDesk(x, y, w, h, col, active, main) {
    ctx.fillStyle = "rgba(0,0,0,0.4)"; ctx.fillRect(x + 4, y + 6, w, h);
    ctx.fillStyle = main ? "#132744" : "#0f1f38"; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = active ? col : "#1e3a66"; ctx.lineWidth = active ? 2 : 1; ctx.strokeRect(x, y, w, h);
    const mw = Math.round(w * 0.44), mx = x + Math.round((w - mw) / 2);
    ctx.fillStyle = active ? col : "#163056"; ctx.fillRect(mx, y + 6, mw, 10);
    ctx.fillStyle = "#070e1a"; ctx.fillRect(mx + 4, y + 20, mw - 8, 5);
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
    if (canvas && ctx) {
      const W = canvas.width, H = canvas.height, s = Math.max(1.4, Math.min(2.6, W / 420));
      ctx.fillStyle = "#060d19"; ctx.fillRect(0, 0, W, H);
      const tile = Math.round(28 * s);
      ctx.strokeStyle = "rgba(47,139,255,0.08)"; ctx.lineWidth = 1;
      for (let x = 0; x < W; x += tile) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y < H; y += tile) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

      const mw = Math.round(128 * s * 0.72), mh = Math.round(42 * s * 0.72);
      const mx = Math.round(W / 2 - mw / 2), my = Math.round(H * 0.24);
      drawDesk(mx, my, mw, mh, accent, true, true);
      drawChar(W / 2, my - 8 * s, accent, Math.sin(time * 2.4) * 1.2, s * 0.9);
      ctx.fillStyle = "#e6f0ff"; ctx.textAlign = "center";
      ctx.font = `700 ${Math.round(11 * s * 0.78)}px Rajdhani, sans-serif`;
      ctx.fillText(assistantName.toUpperCase(), W / 2, my + mh + 16);

      const desks = [{ x: W * 0.2, y: H * 0.62 }, { x: W * 0.4, y: H * 0.62 }, { x: W * 0.6, y: H * 0.62 }, { x: W * 0.8, y: H * 0.62 }];
      const dw = Math.round(92 * s * 0.72), dh = Math.round(34 * s * 0.72);
      desks.forEach((d, idx) => {
        const ag = agents[idx], dx = Math.round(d.x - dw / 2), dy = Math.round(d.y);
        drawDesk(dx, dy, dw, dh, ag?.color || accent, Boolean(ag), false);
        ctx.fillStyle = ag ? "#e6f0ff" : "rgba(230,240,255,0.28)";
        ctx.font = `600 ${Math.round(10 * s * 0.78)}px Rajdhani, sans-serif`;
        ctx.fillText(ag ? ag.name.toUpperCase() : `DESK 0${idx + 1} · IDLE`, d.x, dy + dh + 14);
        if (ag) {
          let sp = sprites.get(ag.name + idx);
          if (!sp) { sp = { x: W * 0.06, y: H * 0.84 }; sprites.set(ag.name + idx, sp); }
          sp.x += (d.x - sp.x) * Math.min(1, dt * 3.5); sp.y += (dy - 6 * s - sp.y) * Math.min(1, dt * 3.5);
          drawChar(sp.x, sp.y, ag.color || accent, Math.sin(time * 3.5) * 1.4, s * 0.78);
        }
      });
    }
    rafId = requestAnimationFrame(loop);
  }

  return {
    init: (canvasId) => {
      canvas = document.getElementById(canvasId);
      if (!canvas) return;
      ctx = canvas.getContext("2d");
      const resize = () => {
        const r = canvas.parentElement.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(320, Math.round(r.width * dpr));
        canvas.height = Math.max(220, Math.round(r.height * dpr));
      };
      resize(); window.addEventListener("resize", resize);
      if (!rafId) rafId = requestAnimationFrame(loop);
    },
    update: (name, acc, list) => { assistantName = name || "VAYU"; accent = acc || "#2f7bff"; agents = list || []; },
  };
})();
