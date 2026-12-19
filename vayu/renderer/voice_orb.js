(function () {
  function hexToRgb(hex) {
    const clean = String(hex || "#60a5fa").replace("#", "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return [96, 165, 250];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function clamp01(v) {
    return !Number.isFinite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function computeRms(samples) {
    if (!samples || !samples.length) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / samples.length);
  }

  function computeBands(bins) {
    const n = bins.length;
    if (!n) return { bass: 0, mid: 0, treble: 0 };
    const bEnd = Math.max(1, Math.floor(n * 0.14));
    const mEnd = Math.max(bEnd + 1, Math.floor(n * 0.52));
    let b = 0, m = 0, t = 0;
    for (let i = 0; i < bEnd; i++) b += bins[i];
    for (let i = bEnd; i < mEnd; i++) m += bins[i];
    for (let i = mEnd; i < n; i++) t += bins[i];
    return {
      bass: clamp01(b / (bEnd * 255)),
      mid: clamp01(m / ((mEnd - bEnd) * 255)),
      treble: clamp01(t / (Math.max(1, n - mEnd) * 255)),
    };
  }

  function detectPitchHz(samples, sampleRate) {
    const n = samples.length;
    if (n < 256 || !sampleRate) return 0;
    if (computeRms(samples) < 0.015) return 0;
    const minLag = Math.max(2, Math.floor(sampleRate / 500));
    const maxLag = Math.min(Math.floor(n / 2), Math.floor(sampleRate / 60));
    let bestLag = -1, bestCorr = 0, prevCorr = 0, climbing = false;
    const peaks = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
      let cross = 0, ea = 0, eb = 0;
      for (let i = 0; i < n - lag; i += 2) {
        const x = samples[i], y = samples[i + lag];
        cross += x * y;
        ea += x * x;
        eb += y * y;
      }
      const denom = Math.sqrt(ea * eb);
      if (denom <= 1e-8) continue;
      const corr = cross / denom;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
      if (corr > prevCorr) {
        climbing = true;
      } else if (climbing && prevCorr >= 0.6) {
        peaks.push({ lag: lag - 1, corr: prevCorr });
        climbing = false;
      }
      prevCorr = corr;
    }
    if (bestLag <= 0 || bestCorr < 0.55) return 0;
    const firstStrong = peaks.find((p) => p.corr >= bestCorr * 0.9);
    const hz = sampleRate / (firstStrong ? firstStrong.lag : bestLag);
    return hz >= 60 && hz <= 500 ? hz : 0;
  }

  function detectBudget() {
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 8;
    if (cores <= 4 || mem <= 4) return 44;
    if (cores >= 8 && mem >= 8) return 96;
    return 68;
  }

  const state = {
    accent: "#60a5fa",
    secondary: "#2563eb",
    motionStyle: "balanced",
    mode: "idle",
    compact: false,
    energyHint: 0,
    analyserProvider: null,
  };

  let canvas = null;
  let wrap = null;
  let ctx = null;
  let dpr = 1;
  let maxParticles = detectBudget();
  const particles = Array.from({ length: 100 }, (_, i) => ({
    angle: (Math.PI * 2 * i) / 100 + Math.random() * 0.25,
    orbit: 0.72 + (i % 7) * 0.08 + Math.random() * 0.05,
    speed: (0.28 + Math.random() * 0.45) * (i % 2 === 0 ? 1 : -1),
    size: 1.1 + (i % 3) * 0.65,
    phase: Math.random() * Math.PI * 2,
    band: i % 3,
  }));
  const ripples = [];
  let sRms = 0.06, prevRms = 0, sBass = 0.05, sMid = 0.05, sTreble = 0.05, sPitch = 0.35;
  let lastPeakMs = 0, time = 0, lastFrameMs = performance.now(), fpsAcc = 0, fpsFrames = 0;
  let freqBuf = null, waveBuf = null;

  function tick(nowMs) {
    if (!ctx || !canvas) return;
    const dt = Math.min(0.05, (nowMs - lastFrameMs) / 1000);
    lastFrameMs = nowMs;
    time += dt;
    fpsAcc += dt;
    fpsFrames += 1;
    if (fpsAcc >= 2.0) {
      if (fpsFrames / fpsAcc < 45 && maxParticles > 32) maxParticles = Math.max(32, maxParticles - 16);
      fpsAcc = 0;
      fpsFrames = 0;
    }

    const [ar, ag, ab] = hexToRgb(state.accent);
    const [sr, sg, sb] = hexToRgb(state.secondary);
    const node = state.analyserProvider ? state.analyserProvider(state.mode) : null;

    let tRms = 0.05, tBass = 0.05, tMid = 0.04, tTreble = 0.03, tPitch = 0.35;
    if (node) {
      if (!freqBuf || freqBuf.length !== node.frequencyBinCount) freqBuf = new Uint8Array(node.frequencyBinCount);
      if (!waveBuf || waveBuf.length !== node.fftSize) waveBuf = new Float32Array(node.fftSize);
      node.getByteFrequencyData(freqBuf);
      node.getFloatTimeDomainData(waveBuf);
      tRms = Math.min(1, computeRms(waveBuf) * (state.mode === "listening" ? 3.2 : 2.6));
      const bands = computeBands(freqBuf);
      tBass = bands.bass;
      tMid = bands.mid;
      tTreble = bands.treble;
      const hz = detectPitchHz(waveBuf, node.context.sampleRate);
      tPitch = hz > 0 ? clamp01((hz - 85) / 265) : 0.35;
    } else if (state.mode === "speaking") {
      tRms = Math.max(0.08, 0.22 + 0.16 * Math.sin(time * 7.2) + state.energyHint * 0.25);
      tBass = 0.24 + 0.14 * Math.sin(time * 5.4);
      tMid = 0.3 + 0.18 * Math.sin(time * 8.1);
      tTreble = 0.22 + 0.14 * Math.sin(time * 13.3);
      tPitch = 0.45 + 0.22 * Math.sin(time * 3.1);
    } else if (state.mode === "thinking") {
      tRms = 0.11 + 0.05 * Math.sin(time * 2.4);
      tBass = 0.15;
      tMid = 0.12 + 0.06 * Math.cos(time * 2.0);
      tTreble = 0.08;
      tPitch = 0.32;
    } else if (state.mode === "listening") {
      tRms = 0.08 + state.energyHint * 0.4;
      tBass = 0.09 + state.energyHint * 0.25;
      tMid = 0.08 + state.energyHint * 0.22;
      tTreble = 0.06 + state.energyHint * 0.18;
      tPitch = 0.28;
    } else {
      tRms = 0.05 + 0.025 * Math.sin(time * 1.4);
    }

    const alpha = state.mode === "speaking" ? 0.2 : state.mode === "listening" ? 0.16 : 0.09;
    sRms += (tRms - sRms) * alpha;
    sBass += (tBass - sBass) * alpha;
    sMid += (tMid - sMid) * alpha;
    sTreble += (tTreble - sTreble) * alpha;
    sPitch += (tPitch - sPitch) * 0.12;

    if ((state.mode === "speaking" || state.mode === "listening") && nowMs - lastPeakMs > 190 && tRms > 0.09 && tRms - prevRms > 0.045) {
      lastPeakMs = nowMs;
      ripples.push({ radius: 52, alpha: 0.72, lineWidth: state.motionStyle === "dripping" ? 2.6 : 1.5 });
    }
    prevRms = tRms;

    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
    ctx.clearRect(0, 0, w, h);

    const pitchTight = (sPitch - 0.35) * 14 * dpr;
    const baseR = (state.mode === "idle" ? 44 : 50) * dpr + sRms * 18 * dpr - pitchTight * 0.35;
    const boost = state.mode === "listening" ? 0.72 : 0.75 + sPitch * 0.35;
    const coreA = Math.min(0.45, 0.16 + sRms * 0.38);

    const glow = ctx.createRadialGradient(cx, cy, baseR * 0.15, cx, cy, baseR * 1.9);
    glow.addColorStop(0, `rgba(${ar},${ag},${ab},${coreA})`);
    glow.addColorStop(0.55, `rgba(${sr},${sg},${sb},${coreA * 0.35})`);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR * 1.9, 0, Math.PI * 2);
    ctx.fill();

    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.radius += (1.1 + sTreble * 1.8) * dpr;
      rp.alpha *= 0.945;
      if (rp.alpha < 0.02 || rp.radius > w * 0.49) {
        ripples.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},${rp.alpha})`;
      ctx.lineWidth = rp.lineWidth * dpr;
      ctx.beginPath();
      ctx.arc(cx, cy, rp.radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    const segs = 72;
    const st = state.motionStyle;
    if (st === "concentric") {
      for (let ring = 0; ring < 3; ring++) {
        const r = baseR + (ring - 1) * (10 + sMid * 8) * dpr;
        ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(0.85 - ring * 0.22) * boost})`;
        ctx.lineWidth = (ring === 1 ? 2.1 : 1.1) * dpr;
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const ang = (Math.PI * 2 * i) / segs;
          const wob = Math.sin(ang * (6 + ring * 2) + time * (ring === 1 ? 2.2 : -1.4)) * sRms * 5 * dpr;
          const x = cx + Math.cos(ang) * (r + wob);
          const y = cy + Math.sin(ang) * (r + wob);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    } else if (st === "waves") {
      for (let layer = 0; layer < 2; layer++) {
        ctx.strokeStyle = layer === 0 ? `rgba(${ar},${ag},${ab},${0.88 * boost})` : `rgba(${sr},${sg},${sb},${0.55 * boost})`;
        ctx.lineWidth = (layer === 0 ? 2.2 : 1.5) * dpr;
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const ang = (Math.PI * 2 * i) / segs;
          const flow = Math.sin(ang * 4 + time * 2.6 + layer * 1.6) * (4 + sBass * 10) * dpr + Math.sin(ang * 7 - time * 1.9) * sMid * 5 * dpr;
          const r = baseR + flow;
          const x = cx + Math.cos(ang) * r;
          const y = cy + Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    } else if (st === "dripping") {
      ctx.beginPath();
      for (let i = 0; i <= segs; i++) {
        const ang = (Math.PI * 2 * i) / segs;
        const drip = Math.max(0, Math.sin(ang)) * Math.abs(Math.sin(ang * 5 + time * 2.8)) * (6 + sBass * 15) * dpr;
        const pulse = Math.sin(ang * 3 - time * 2.2) * (3 + sMid * 8) * dpr;
        const r = baseR + pulse + drip;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = `rgba(${Math.round(ar * 0.2)},${Math.round(ag * 0.14)},${Math.round(ab * 0.26)},0.75)`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},${Math.min(1, 0.92 * boost)})`;
      ctx.lineWidth = 2.6 * dpr;
      ctx.stroke();
    } else {
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(st === "loose" ? 0.58 : 0.85) * boost})`;
      ctx.lineWidth = (st === "loose" ? 1.3 : 2.0) * dpr;
      ctx.beginPath();
      for (let i = 0; i <= segs; i++) {
        const ang = (Math.PI * 2 * i) / segs;
        let off = 0;
        if (waveBuf && state.mode !== "idle") off = waveBuf[Math.floor((i / segs) * (waveBuf.length - 1))] * 26 * dpr;
        else off = Math.sin(ang * (st === "loose" ? 5 : 6) + time * 2.8) * (3 + sRms * 10) * dpr;
        const r = baseR + off;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }

    const speedScale = state.mode === "thinking" ? 1.45 : state.mode === "speaking" ? 1 + sMid * 2.6 : state.mode === "listening" ? 0.85 + sRms * 1.4 : 0.45;
    const spreadScale = st === "loose" ? 1.32 : st === "concentric" ? 0.96 : 1.1;
    for (let i = 0; i < maxParticles; i++) {
      const p = particles[i];
      p.angle += p.speed * dt * speedScale * (st === "loose" ? 0.8 : 0.55);
      const bv = p.band === 0 ? sBass : p.band === 1 ? sMid : sTreble;
      const r = baseR * p.orbit * spreadScale + Math.sin(time * 2.1 + p.phase) * (st === "loose" ? 11 : 4) * dpr + bv * 16 * dpr;
      const px = cx + Math.cos(p.angle) * r;
      const py = cy + Math.sin(p.angle) * r;
      const pa = Math.min(0.95, 0.25 + bv * 0.7 + (state.mode === "speaking" ? 0.12 : 0));
      ctx.fillStyle = p.band === 2 ? `rgba(${sr},${sg},${sb},${pa})` : `rgba(${ar},${ag},${ab},${pa})`;
      ctx.beginPath();
      ctx.arc(px, py, (p.size + bv * 1.2) * dpr, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = `rgba(${ar},${ag},${ab},${Math.min(1, 0.5 + sRms * 0.6)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, (10 + sBass * 10) * dpr, 0, Math.PI * 2);
    ctx.fill();

    requestAnimationFrame(tick);
  }

  function init(canvasId, wrapId, analyserProvider) {
    canvas = document.getElementById(canvasId);
    wrap = document.getElementById(wrapId);
    if (!canvas) return;
    ctx = canvas.getContext("2d");
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(220 * dpr);
    canvas.height = Math.round(220 * dpr);
    state.analyserProvider = analyserProvider || null;
    lastFrameMs = performance.now();
    requestAnimationFrame(tick);
  }

  window.vayuVoiceOrb = {
    init,
    setTheme(accent, secondary, motionStyle) {
      if (accent) state.accent = accent;
      if (secondary) state.secondary = secondary;
      if (motionStyle) state.motionStyle = motionStyle;
    },
    setMode(mode) {
      if (mode) state.mode = mode;
    },
    setCompact(compact) {
      state.compact = Boolean(compact);
      if (wrap) wrap.classList.toggle("compact", state.compact);
    },
    setEnergy(lvl) {
      state.energyHint = Math.max(0, Math.min(1, Number(lvl) || 0));
    },
  };
})();
