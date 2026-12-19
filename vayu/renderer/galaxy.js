(function () {
  const canvas = document.getElementById("galaxy");
  const ctx = canvas.getContext("2d");

  let width = 0;
  let height = 0;
  let cx = 0;
  let cy = 0;
  let energy = 0;
  let targetEnergy = 0;
  let pulseRadius = 0;
  let pulseAlpha = 0;
  let speaking = false;

  let activeBudget = 160;
  let minFpsStepDown = 45;
  let lastFrame = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;

  const currentColor = { r: 103, g: 232, b: 249 };
  const targetColor = { r: 103, g: 232, b: 249 };
  const secondaryColor = { r: 56, g: 189, b: 248 };

  const particles = [];

  function hexToRgb(hex) {
    const clean = (hex || "#67e8f9").replace("#", "");
    const n = parseInt(clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, activeBudget <= 100 ? 1 : 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = width / 2;
    cy = height * 0.44;
  }

  function seed(count) {
    particles.length = 0;
    const n = Math.max(60, Math.min(340, count));
    for (let i = 0; i < n; i++) {
      const arm = i % 3;
      const dist = 28 + Math.pow(Math.random(), 0.72) * 340;
      const angle = (arm * Math.PI * 2) / 3 + dist * 0.012 + (Math.random() - 0.5) * 0.9;
      particles.push({
        baseDist: dist,
        angle,
        speed: (0.0012 + (1 - Math.min(dist, 340) / 360) * 0.0032) * (Math.random() * 0.4 + 0.8),
        size: 0.7 + Math.random() * 1.9,
        alpha: 0.25 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function tick(t) {
    const dt = Math.max(1, t - lastFrame);
    lastFrame = t;
    fpsAccum += 1000 / dt;
    fpsFrames += 1;

    // Adaptive FPS watchdog: trim particle count gracefully on weak GPUs/CPUs.
    if (fpsFrames >= 60) {
      const avgFps = fpsAccum / fpsFrames;
      fpsAccum = 0;
      fpsFrames = 0;
      if (avgFps < minFpsStepDown && particles.length > 70) {
        activeBudget = Math.max(60, Math.floor(particles.length * 0.78));
        seed(activeBudget);
        resize();
      }
    }

    ctx.fillStyle = "rgba(0, 0, 0, 0.26)";
    ctx.fillRect(0, 0, width, height);

    currentColor.r += (targetColor.r - currentColor.r) * 0.05;
    currentColor.g += (targetColor.g - currentColor.g) * 0.05;
    currentColor.b += (targetColor.b - currentColor.b) * 0.05;
    energy += (targetEnergy - energy) * 0.14;
    targetEnergy *= 0.92;

    const r = Math.round(currentColor.r);
    const g = Math.round(currentColor.g);
    const b = Math.round(currentColor.b);

    const coreRadius = 24 + energy * 34 + Math.sin(t * 0.0024) * 3;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius * 3.4);
    grad.addColorStop(0, `rgba(${r},${g},${b},${0.32 + energy * 0.3})`);
    grad.addColorStop(0.35, `rgba(${secondaryColor.r},${secondaryColor.g},${secondaryColor.b},${0.1 + energy * 0.12})`);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreRadius * 3.4, 0, Math.PI * 2);
    ctx.fill();

    const scale = Math.min(width, height) / 760;
    const boost = speaking ? 1.9 : 1 + energy * 2.2;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.angle += p.speed * boost;
      const radialWave = Math.sin(t * 0.0018 + p.phase) * (3 + energy * 26);
      const d = (p.baseDist + radialWave + energy * 45) * Math.max(scale, 0.55);
      const x = cx + Math.cos(p.angle) * d;
      const y = cy + Math.sin(p.angle) * d * 0.56;
      const alpha = Math.min(1, p.alpha * (0.65 + energy * 0.8));

      ctx.fillStyle =
        i % 4 === 0
          ? `rgba(255,255,255,${alpha * 0.9})`
          : `rgba(${r},${g},${b},${alpha})`;
      ctx.beginPath();
      ctx.arc(x, y, p.size + energy * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }

    if (pulseAlpha > 0.01) {
      pulseRadius += 9;
      pulseAlpha *= 0.93;
      ctx.strokeStyle = `rgba(${r},${g},${b},${pulseAlpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();
    }

    requestAnimationFrame(tick);
  }

  window.addEventListener("resize", resize);
  resize();
  seed(activeBudget);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);
  requestAnimationFrame(tick);

  window.vayuGalaxy = {
    setBudget(budget) {
      if (!budget || !budget.particle_budget) return;
      activeBudget = Number(budget.particle_budget);
      minFpsStepDown = Number(budget.min_fps_before_step_down || 45);
      seed(activeBudget);
      resize();
    },
    setTheme(primaryHex, secondaryHex) {
      const p = hexToRgb(primaryHex);
      const s = hexToRgb(secondaryHex || primaryHex);
      targetColor.r = p.r;
      targetColor.g = p.g;
      targetColor.b = p.b;
      secondaryColor.r = s.r;
      secondaryColor.g = s.g;
      secondaryColor.b = s.b;
      pulseRadius = 18;
      pulseAlpha = 0.7;
    },
    setEnergy(val) {
      targetEnergy = Math.max(targetEnergy, Math.min(1, val));
    },
    setSpeaking(active) {
      speaking = Boolean(active);
    },
    burst() {
      pulseRadius = 16;
      pulseAlpha = 0.85;
      targetEnergy = 0.85;
    },
    getParticleCount: () => particles.length,
  };
})();
