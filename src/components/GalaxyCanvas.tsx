import { useEffect, useRef } from 'react';
import { APP_CONFIG } from '../utils/projectFiles';

interface GalaxyCanvasProps {
  accentHex: string;
  secondaryHex: string;
  energy: number;
  burstKey: number;
}

function hexToRgb(hex: string) {
  const clean = (hex || '#67e8f9').replace('#', '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean;
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

interface Particle {
  baseDist: number;
  angle: number;
  speed: number;
  size: number;
  alpha: number;
  phase: number;
}

function detectInitialBudget(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency || 4;
  const mem = nav.deviceMemory || 8;
  if (cores <= 4 || mem <= 4) return APP_CONFIG.canvas.budgets.low;
  if (cores >= 8 && mem >= 8) return APP_CONFIG.canvas.budgets.high;
  return APP_CONFIG.canvas.budgets.balanced;
}

export function GalaxyCanvas({ accentHex, secondaryHex, energy, burstKey }: GalaxyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    target: hexToRgb(accentHex),
    secondary: hexToRgb(secondaryHex),
    current: hexToRgb(accentHex),
    energy: 0,
    targetEnergy: 0,
    pulseRadius: 0,
    pulseAlpha: 0,
  });

  useEffect(() => {
    stateRef.current.target = hexToRgb(accentHex);
    stateRef.current.secondary = hexToRgb(secondaryHex);
    stateRef.current.pulseRadius = 18;
    stateRef.current.pulseAlpha = 0.72;
  }, [accentHex, secondaryHex]);

  useEffect(() => {
    stateRef.current.targetEnergy = Math.max(stateRef.current.targetEnergy, Math.min(1, energy));
  }, [energy]);

  useEffect(() => {
    if (burstKey === 0) return;
    stateRef.current.pulseRadius = 14;
    stateRef.current.pulseAlpha = 0.9;
    stateRef.current.targetEnergy = 0.85;
  }, [burstKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const buildParticles = (count: number): Particle[] =>
      Array.from({ length: count }, (_, i) => {
        const arm = i % 3;
        const dist = 28 + Math.pow(Math.random(), 0.72) * 340;
        const angle = (arm * Math.PI * 2) / 3 + dist * 0.012 + (Math.random() - 0.5) * 0.9;
        return {
          baseDist: dist,
          angle,
          speed: (0.0012 + (1 - Math.min(dist, 340) / 360) * 0.0032) * (Math.random() * 0.4 + 0.8),
          size: 0.7 + Math.random() * 1.9,
          alpha: 0.25 + Math.random() * 0.65,
          phase: Math.random() * Math.PI * 2,
        };
      });

    let activeBudget = detectInitialBudget();
    let particles = buildParticles(activeBudget);
    let width = 0;
    let height = 0;
    let rafId = 0;
    let lastFrame = performance.now();
    let fpsAccum = 0;
    let fpsFrames = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, activeBudget <= 100 ? 1 : 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
    };

    const tick = (t: number) => {
      const dt = Math.max(1, t - lastFrame);
      lastFrame = t;
      fpsAccum += 1000 / dt;
      fpsFrames += 1;

      if (fpsFrames >= 60) {
        const avg = fpsAccum / fpsFrames;
        fpsAccum = 0;
        fpsFrames = 0;
        if (avg < APP_CONFIG.canvas.min_fps_before_step_down && activeBudget > 70) {
          activeBudget = Math.max(60, Math.floor(activeBudget * 0.78));
          particles = buildParticles(activeBudget);
          resize();
        }
      }

      const s = stateRef.current;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
      ctx.fillRect(0, 0, width, height);

      s.current.r += (s.target.r - s.current.r) * 0.06;
      s.current.g += (s.target.g - s.current.g) * 0.06;
      s.current.b += (s.target.b - s.current.b) * 0.06;
      s.energy += (s.targetEnergy - s.energy) * 0.14;
      s.targetEnergy *= 0.92;

      const r = Math.round(s.current.r);
      const g = Math.round(s.current.g);
      const b = Math.round(s.current.b);
      const cx = width / 2;
      const cy = height * 0.44;

      const coreRadius = 24 + s.energy * 34 + Math.sin(t * 0.0024) * 3;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius * 3.4);
      grad.addColorStop(0, `rgba(${r},${g},${b},${0.32 + s.energy * 0.28})`);
      grad.addColorStop(
        0.35,
        `rgba(${s.secondary.r},${s.secondary.g},${s.secondary.b},${0.1 + s.energy * 0.12})`,
      );
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius * 3.4, 0, Math.PI * 2);
      ctx.fill();

      const scale = Math.max(Math.min(width, height) / 760, 0.55);
      const boost = 1 + s.energy * 2.2;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.angle += p.speed * boost;
        const radialWave = Math.sin(t * 0.0018 + p.phase) * (3 + s.energy * 26);
        const d = (p.baseDist + radialWave + s.energy * 42) * scale;
        const x = cx + Math.cos(p.angle) * d;
        const y = cy + Math.sin(p.angle) * d * 0.56;
        const alpha = Math.min(1, p.alpha * (0.65 + s.energy * 0.8));

        ctx.fillStyle =
          i % 4 === 0 ? `rgba(255,255,255,${alpha * 0.9})` : `rgba(${r},${g},${b},${alpha})`;
        ctx.beginPath();
        ctx.arc(x, y, p.size + s.energy * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }

      if (s.pulseAlpha > 0.01) {
        s.pulseRadius += 9;
        s.pulseAlpha *= 0.93;
        ctx.strokeStyle = `rgba(${r},${g},${b},${s.pulseAlpha})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, s.pulseRadius, 0, Math.PI * 2);
        ctx.stroke();
      }

      rafId = requestAnimationFrame(tick);
    };

    window.addEventListener('resize', resize);
    resize();
    rafId = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('resize', resize);
      cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-testid="galaxy-canvas"
      aria-hidden="true"
      className="fixed inset-0 w-full h-full pointer-events-none"
    />
  );
}
