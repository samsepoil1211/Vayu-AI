window.vayuMemoryNet = (function () {
  const TYPES = ["identity", "relationship", "preference", "schedule", "project", "device", "other"];
  const COLORS = {
    identity: "#ffc247", relationship: "#ec4899", preference: "#a855f7",
    schedule: "#1fd1b2", project: "#2f8bff", device: "#60a5fa", other: "#94a3b8",
  };
  let canvas, ctx, rafId = 0, t = 0, last = performance.now();
  let memories = [], assistantName = "VAYU", accent = "#2f7bff";

  function normType(c) {
    const l = String(c || "").toLowerCase();
    return TYPES.includes(l) ? l : "other";
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; t += dt;
    if (canvas && ctx) {
      const W = canvas.width, H = canvas.height, dpr = Math.min(window.devicePixelRatio || 1, 2);
      ctx.fillStyle = "#050a16"; ctx.fillRect(0, 0, W, H);
      const persona = { x: W * 0.87, y: H * 0.5, r: 20 * dpr, color: accent };
      const tNodes = {};
      TYPES.forEach((tp, i) => {
        tNodes[tp] = { x: W * 0.65, y: (H / (TYPES.length + 1)) * (i + 1), color: COLORS[tp], label: tp.toUpperCase() };
        const a = tNodes[tp];
        ctx.strokeStyle = `${a.color}66`; ctx.lineWidth = 1.2 * dpr;
        ctx.beginPath(); ctx.moveTo(a.x, a.y);
        ctx.bezierCurveTo(a.x + (persona.x - a.x) * 0.45, a.y, a.x + (persona.x - a.x) * 0.58, persona.y, persona.x, persona.y);
        ctx.stroke();
        ctx.fillStyle = a.color; ctx.beginPath(); ctx.arc(a.x, a.y, 7 * dpr, 0, Math.PI * 2); ctx.fill();
        ctx.font = `600 ${10 * dpr}px Rajdhani, sans-serif`; ctx.textAlign = "center"; ctx.fillStyle = "#e6f0ff";
        ctx.fillText(a.label, a.x, a.y + 18 * dpr);
      });

      const list = memories.slice(0, 16);
      if (list.length === 0) {
        ctx.font = `500 ${14 * dpr}px Rajdhani, sans-serif`; ctx.fillStyle = "rgba(230,240,255,0.6)";
        ctx.textAlign = "center";
        ctx.fillText('No memories stored yet — speak "yaad rakhna ..." with mic active.', W * 0.34, H * 0.5);
      } else {
        list.forEach((m, i) => {
          const tp = normType(m.category), target = tNodes[tp];
          const mx = W * 0.36, my = (H / (list.length + 1)) * (i + 1);
          ctx.strokeStyle = "rgba(236,72,153,0.45)"; ctx.lineWidth = 1.1 * dpr;
          ctx.beginPath(); ctx.moveTo(mx, my);
          ctx.bezierCurveTo(mx + (target.x - mx) * 0.45, my, mx + (target.x - mx) * 0.58, target.y, target.x, target.y);
          ctx.stroke();
          ctx.fillStyle = target.color; ctx.beginPath(); ctx.arc(mx, my, 5.5 * dpr, 0, Math.PI * 2); ctx.fill();
          ctx.font = `500 ${10.5 * dpr}px Rajdhani, sans-serif`; ctx.textAlign = "center"; ctx.fillStyle = "#e6f0ff";
          const txt = String(m.content || "").slice(0, 26);
          ctx.fillText(txt, mx, my + 16 * dpr);
        });
      }

      const glow = ctx.createRadialGradient(persona.x, persona.y, 1, persona.x, persona.y, persona.r * 2.5);
      glow.addColorStop(0, `${accent}cc`); glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(persona.x, persona.y, persona.r * 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#e6f0ff"; ctx.beginPath(); ctx.arc(persona.x, persona.y, persona.r, 0, Math.PI * 2); ctx.fill();
      ctx.font = `700 ${12 * dpr}px Rajdhani, sans-serif`; ctx.textAlign = "center";
      ctx.fillText(assistantName.toUpperCase(), persona.x, persona.y + persona.r + 14 * dpr);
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
    update: (name, acc, items) => { assistantName = name || "VAYU"; accent = acc || "#2f7bff"; memories = items || []; },
  };
})();
