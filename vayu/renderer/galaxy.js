window.vayuGalaxy = (function () {
  let canvas, ctx, rafId = 0;
  let width = 1280, height = 720, dpr = 1;
  let layout = "spiral";
  let personaId = "default";
  let targetAcc = { r: 47, g: 123, b: 255 };
  let targetSec = { r: 77, g: 178, b: 255 };
  let curAcc = { r: 47, g: 123, b: 255 };
  let curSec = { r: 77, g: 178, b: 255 };
  let energy = 0.08, smoothEnergy = 0.08, speaking = false;
  let burstFlash = 0, time = 0, angleRot = 0, lastMs = performance.now();
  let mouseX = 0, mouseY = 0, pmx = 0, pmy = 0;
  let particles = [], activeBudget = 720;
  let burstSeeds = [], tickSeeds = [], nameDots = [], lastName = "";
  let scanCallouts = [], hotspots = [], showHotspots = false, onHotspot = null;

  function hexToRgb(hex) {
    const c = String(hex || "#2f7bff").replace("#", "");
    const f = c.length === 3 ? c.split("").map((x) => x + x).join("") : c;
    const n = parseInt(f, 16);
    if (isNaN(n)) return { r: 47, g: 123, b: 255 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function sampleNameDots(name) {
    const txt = String(name || "VAYU").trim().slice(0, 18).toUpperCase();
    const off = document.createElement("canvas");
    off.width = 640; off.height = 180;
    const octx = off.getContext("2d");
    octx.fillStyle = "#fff"; octx.textAlign = "center"; octx.textBaseline = "middle";
    const fs = txt.length > 10 ? 78 : txt.length > 6 ? 104 : 126;
    octx.font = `700 ${fs}px Rajdhani, system-ui, sans-serif`;
    octx.fillText(txt, 320, 90);
    const data = octx.getImageData(0, 0, 640, 180).data;
    const pts = [];
    for (let y = 0; y < 180; y += 4) {
      for (let x = 0; x < 640; x += 4) {
        if (data[(y * 640 + x) * 4 + 3] > 140) pts.push({ x: (x - 320) / 320, y: (y - 90) / 90 });
      }
    }
    const max = 2200, stride = Math.max(1, pts.length / max), out = [];
    for (let i = 0; i < Math.min(max, pts.length); i++) {
      const p = pts[Math.floor(i * stride)];
      out.push({ x: p.x, y: p.y, cx: (Math.random() - 0.5) * 420, cy: (Math.random() - 0.5) * 200 });
    }
    return out;
  }

  function init(canvasId, hotspotCb) {
    canvas = document.getElementById(canvasId);
    if (!canvas) return;
    ctx = canvas.getContext("2d");
    onHotspot = hotspotCb || null;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth; height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("mousemove", (e) => {
      mouseX = (e.clientX / width) * 2 - 1;
      mouseY = (e.clientY / height) * 2 - 1;
    });
    canvas.addEventListener("click", (e) => {
      if (!showHotspots || !onHotspot) return;
      const cxCss = width / 2 + pmx * 18, cyCss = height * 0.46 + pmy * 12;
      const rxCss = width * 0.305, ryCss = rxCss / 1.75;
      for (const hs of hotspots) {
        const hx = cxCss + Math.cos(hs.angle + angleRot * 0.25) * rxCss * hs.radiusFactor;
        const hy = cyCss + Math.sin(hs.angle + angleRot * 0.25) * ryCss * hs.radiusFactor;
        if (Math.hypot(e.clientX - hx, e.clientY - hy) < 42) { onHotspot(hs.id); return; }
      }
    });

    particles = Array.from({ length: 920 }, (_, i) => {
      const roll = Math.random();
      return {
        arm: i % 2, spiralT: Math.pow(Math.random(), 0.78),
        jx: (Math.random() - 0.5) * 0.54, jy: (Math.random() - 0.5) * 0.54,
        kind: roll < 0.08 ? "gold" : roll < 0.28 ? "blue" : "white",
        size: 1.0 + Math.random() * 1.4, speed: 0.7 + Math.random() * 0.65,
        streak: 60 + Math.random() * 60, phase: Math.random() * Math.PI * 2,
        cx: 0, cy: 0,
      };
    });
    burstSeeds = Array.from({ length: 300 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 300 + (Math.random() - 0.5) * 0.04,
      len: 0.45 + Math.random() * 0.6, alpha: 0.16 + Math.random() * 0.2,
    }));
    tickSeeds = Array.from({ length: 140 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 140, len: i % 5 === 0 ? 18 : i % 2 === 0 ? 11 : 6,
      alpha: i % 5 === 0 ? 0.5 : 0.26,
    }));
    rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastMs) / 1000));
    lastMs = now; time += dt; angleRot += dt * 0.022;
    const cl = Math.min(1, dt * 3.8);
    curAcc.r += (targetAcc.r - curAcc.r) * cl;
    curAcc.g += (targetAcc.g - curAcc.g) * cl;
    curAcc.b += (targetAcc.b - curAcc.b) * cl;
    curSec.r += (targetSec.r - curSec.r) * cl;
    curSec.g += (targetSec.g - curSec.g) * cl;
    curSec.b += (targetSec.b - curSec.b) * cl;
    const ar = Math.round(curAcc.r), ag = Math.round(curAcc.g), ab = Math.round(curAcc.b);
    const sr = Math.round(curSec.r), sg = Math.round(curSec.g), sb = Math.round(curSec.b);

    smoothEnergy += (Math.min(1, speaking ? Math.max(energy, 0.22 + 0.14 * Math.sin(time * 8)) : energy) - smoothEnergy) * 0.14;
    burstFlash = Math.max(0, burstFlash - dt * 0.65);
    pmx += (mouseX - pmx) * 0.06; pmy += (mouseY - pmy) * 0.06;

    const W = canvas.width, H = canvas.height;
    const cx = W / 2 + pmx * 18 * dpr, cy = H * 0.46 + pmy * 12 * dpr;
    const rx = W * 0.305 * (1 + smoothEnergy * 0.08), ry = rx / 1.75;
    const calibR = W * 0.15;
    const dim = layout === "dim" ? 0.25 : 1;

    ctx.fillStyle = "#04070f"; ctx.fillRect(0, 0, W, H);
    const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, W * 0.52);
    bg.addColorStop(0, `rgba(${ar},${ag},${ab},${0.13 * dim})`);
    bg.addColorStop(1, "rgba(4,7,15,0)");
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Space persona signatures
    if (layout === "space") {
      if (personaId === "friday") {
        for (let l = 0; l < 4; l++) {
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${0.2 + l * 0.07})`;
          ctx.lineWidth = (1.2 + l * 0.45) * dpr; ctx.beginPath();
          for (let x = 0; x <= W; x += 24 * dpr) {
            const y = cy + Math.sin((x / W) * Math.PI * 3.5 + time * (1.2 + l * 0.28) + l) * (ry * (0.28 + l * 0.09));
            x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      } else if (personaId === "venom") {
        for (let i = 0; i < 64; i++) {
          const a = (Math.PI * 2 * i) / 64 + time * 0.08 * (i % 2 === 0 ? 1 : -1);
          const ro = rx * 0.92, ri = Math.max(24 * dpr, ro * (0.2 + 0.08 * Math.sin(time * 3 + i)));
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},0.22)`; ctx.lineWidth = 1.6 * dpr;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * ro, cy + Math.sin(a) * (ro / 1.4));
          ctx.lineTo(cx + Math.cos(a) * ri, cy + Math.sin(a) * (ri / 1.4));
          ctx.stroke();
        }
      } else if (personaId === "jarvis") {
        for (let r = 0; r < 5; r++) {
          const rad = (72 + r * 42 + smoothEnergy * 24) * dpr;
          const rot = time * (r % 2 === 0 ? 0.18 : -0.14);
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${0.46 - r * 0.07})`;
          ctx.lineWidth = (r === 1 ? 2.2 : 1.1) * dpr;
          for (let s = 0; s < 3; s++) {
            const st = rot + (Math.PI * 2 * s) / 3;
            ctx.beginPath(); ctx.arc(cx, cy, rad, st, st + 1.0); ctx.stroke();
          }
        }
      } else if (personaId === "ultron") {
        const sp = (time * 0.55) % 1;
        ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(1 - sp) * 0.42})`;
        ctx.lineWidth = 2 * dpr; ctx.beginPath();
        ctx.ellipse(cx, cy, sp * rx * 1.25, (sp * rx * 1.25) / 1.75, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }

    if (layout === "burst" || burstFlash > 0.02) {
      const ba = layout === "burst" ? 0.25 : burstFlash * 0.34;
      for (const s of burstSeeds) {
        ctx.strokeStyle = `rgba(${ar},${ag},${ab},${ba})`;
        ctx.lineWidth = dpr; ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(s.angle) * rx * (0.65 + s.len * 0.55), cy + Math.sin(s.angle) * ry * (0.65 + s.len * 0.55));
        ctx.stroke();
      }
    }

    if (layout === "calibration") {
      for (const tk of tickSeeds) {
        const a = tk.angle + time * 0.05;
        const r1 = calibR + 14 * dpr, r2 = r1 + tk.len * dpr;
        ctx.strokeStyle = `rgba(255,255,255,${tk.alpha})`;
        ctx.lineWidth = dpr; ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); ctx.stroke();
      }
    }

    const mr = Math.min(1, dt * 3.6);
    const count = layout === "calibration" ? Math.min(600, activeBudget) : Math.min(particles.length, activeBudget);
    for (let i = 0; i < count; i++) {
      const pt = particles[i];
      let tx = 0, ty = 0;
      if (layout === "dot") {
        tx = Math.cos(pt.phase + time) * 6 * dpr; ty = Math.sin(pt.phase + time) * 6 * dpr;
      } else if (layout === "calibration") {
        const a = (Math.PI * 2 * i) / count + time * 0.09;
        tx = Math.cos(a) * (calibR + Math.sin(pt.phase * 3 + time * 1.4) * 9 * dpr);
        ty = Math.sin(a) * (calibR + Math.sin(pt.phase * 3 + time * 1.4) * 9 * dpr);
      } else if (layout === "orbital") {
        const ri = i % 3;
        const rX = rx * (0.48 + ri * 0.28 + smoothEnergy * 0.14);
        const a = pt.phase + time * (0.24 - ri * 0.05);
        tx = Math.cos(a) * rX; ty = Math.sin(a) * (rX / 2.2);
      } else if (layout === "name") {
        const a = pt.phase + angleRot * pt.speed;
        tx = Math.cos(a) * rx; ty = Math.sin(a) * ry;
      } else {
        const spin = angleRot * pt.speed + pt.arm * Math.PI + pt.spiralT * 4.4;
        const dist = (0.08 + pt.spiralT * 0.96) * (1 + smoothEnergy * 0.16);
        tx = Math.cos(spin) * rx * dist + pt.jx * rx * 0.45;
        ty = Math.sin(spin) * ry * dist + pt.jy * ry * 0.45;
      }
      pt.cx += (tx - pt.cx) * mr; pt.cy += (ty - pt.cy) * mr;
      const px = cx + pt.cx, py = cy + pt.cy;
      const alpha = layout === "name" ? 0.16 : (0.44 + (1 - pt.spiralT) * 0.46) * dim;
      ctx.fillStyle = pt.kind === "gold" ? `rgba(255,194,71,${alpha})` : pt.kind === "blue" ? `rgba(${ar},${ag},${ab},${alpha})` : `rgba(226,238,255,${alpha})`;
      ctx.beginPath(); ctx.arc(px, py, pt.size * dpr, 0, Math.PI * 2); ctx.fill();
    }

    if (layout === "name" && nameDots.length) {
      const tw = Math.min(W * 0.72, 680 * dpr), th = tw * 0.28;
      ctx.fillStyle = "#ffc247";
      for (const nd of nameDots) {
        nd.cx += (nd.x * tw * 0.5 - nd.cx) * Math.min(1, dt * 4.5);
        nd.cy += (nd.y * th * 0.5 - nd.cy) * Math.min(1, dt * 4.5);
        ctx.beginPath(); ctx.arc(cx + nd.cx, cy + nd.cy, 1.45 * dpr, 0, Math.PI * 2); ctx.fill();
      }
    }

    const coreR = (layout === "calibration" ? 28 : 50) * dpr * (1 + smoothEnergy * 0.4);
    const core = ctx.createRadialGradient(cx, cy, 1, cx, cy, coreR);
    core.addColorStop(0, `rgba(235,246,255,${0.75 * dim})`);
    core.addColorStop(0.35, `rgba(${sr},${sg},${sb},${0.5 * dim})`);
    core.addColorStop(1, "rgba(4,7,15,0)");
    ctx.fillStyle = core; ctx.beginPath(); ctx.arc(cx, cy, coreR, 0, Math.PI * 2); ctx.fill();

    if (layout === "scan" && scanCallouts.length) {
      for (const item of scanCallouts) {
        const sx = cx + Math.cos(item.angle) * rx * item.radiusFactor;
        const sy = cy + Math.sin(item.angle) * ry * item.radiusFactor;
        const ex = cx + Math.cos(item.angle) * (rx * 0.96 + 44 * dpr);
        const ey = cy + Math.sin(item.angle) * (ry * 1.04 + 28 * dpr);
        const right = ex >= cx, hx = ex + (right ? 24 : -24) * dpr;
        ctx.strokeStyle = "rgba(255,194,71,0.58)"; ctx.lineWidth = dpr;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.lineTo(hx, ey); ctx.stroke();
        ctx.fillStyle = "#ffc247"; ctx.beginPath(); ctx.arc(sx, sy, 3.6 * dpr, 0, Math.PI * 2); ctx.fill();
        ctx.textAlign = right ? "left" : "right";
        ctx.font = `700 ${19 * dpr}px Rajdhani, sans-serif`; ctx.fillStyle = "#e6f0ff";
        ctx.fillText(item.value, hx + (right ? 8 : -8) * dpr, ey - 5 * dpr);
        ctx.font = `500 ${12 * dpr}px Rajdhani, sans-serif`; ctx.fillStyle = "#ffc247";
        ctx.fillText(item.unit, hx + (right ? 8 : -8) * dpr, ey + 10 * dpr);
      }
    }

    if (showHotspots && hotspots.length) {
      for (const hs of hotspots) {
        const px = cx + Math.cos(hs.angle + angleRot * 0.25) * rx * hs.radiusFactor;
        const py = cy + Math.sin(hs.angle + angleRot * 0.25) * ry * hs.radiusFactor;
        const right = px >= cx, ex = px + (right ? 34 : -34) * dpr, ey = py + (py >= cy ? 20 : -20) * dpr;
        const hx = ex + (right ? 24 : -24) * dpr;
        ctx.strokeStyle = "rgba(255,194,71,0.5)"; ctx.lineWidth = dpr;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ex, ey); ctx.lineTo(hx, ey); ctx.stroke();
        ctx.fillStyle = "#ffc247"; ctx.beginPath(); ctx.arc(px, py, 4 * dpr, 0, Math.PI * 2); ctx.fill();
        ctx.textAlign = right ? "left" : "right";
        ctx.font = `700 ${16 * dpr}px Rajdhani, sans-serif`; ctx.fillStyle = "#e6f0ff";
        ctx.fillText(hs.value, hx + (right ? 8 : -8) * dpr, ey - 4 * dpr);
        ctx.font = `500 ${11 * dpr}px Rajdhani, sans-serif`; ctx.fillStyle = "rgba(230,240,255,0.68)";
        ctx.fillText(hs.label.toUpperCase(), hx + (right ? 8 : -8) * dpr, ey + 9 * dpr);
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  return {
    init,
    setLayout: (l) => { layout = l; },
    setPersonaId: (id) => { personaId = id || "default"; },
    setTheme: (acc, sec) => { targetAcc = hexToRgb(acc); targetSec = hexToRgb(sec || acc); },
    setEnergy: (e) => { energy = Math.max(0, Math.min(1, Number(e) || 0)); },
    setSpeaking: (s) => { speaking = Boolean(s); },
    setBudget: (b) => { if (b && b.high) activeBudget = b.high; else if (b && b.tier === "low") activeBudget = 520; },
    setName: (n) => { if (n && n !== lastName) { lastName = n; nameDots = sampleNameDots(n); } },
    setScanCallouts: (arr) => { scanCallouts = arr || []; },
    setHotspots: (arr, visible) => { hotspots = arr || []; showHotspots = Boolean(visible); },
    burst: () => { burstFlash = 1.0; },
  };
})();
