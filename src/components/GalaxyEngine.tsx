import { useEffect, useRef, useState } from 'react';
import {
  computeBands,
  computeRms,
  detectPitchHz,
  easeValue,
  normalizePitch,
} from '../utils/audioAnalysis';

export type GalaxyLayout =
  | 'dot'
  | 'spiral'
  | 'scan'
  | 'dim'
  | 'calibration'
  | 'orbital'
  | 'name'
  | 'burst'
  | 'space';

export type OrbAudioMode = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface GalaxyHotspot {
  id: string;
  label: string;
  value: string;
  unit: string;
  /** Normalized angle (radians) around the tilted ellipse. */
  angle: number;
  /** Radial multiplier relative to galaxy radius. */
  radiusFactor: number;
}

interface GalaxyEngineProps {
  layout: GalaxyLayout;
  accentHex: string;
  secondaryHex: string;
  personaId: string;
  audioMode?: OrbAudioMode;
  analyser?: AnalyserNode | null;
  energyHint?: number;
  userNameText?: string;
  hotspots?: GalaxyHotspot[];
  onHotspotClick?: (id: string) => void;
  showHotspots?: boolean;
  /** Forces dim intensity (0..1) when needed. */
  dimFactor?: number;
  burstKey?: number;
  /** Callout nodes for onboarding Step 2 hardware scan. */
  scanCallouts?: Array<{ value: string; unit: string; angle: number; radiusFactor: number }>;
}

interface Particle {
  // Base spiral parameters
  arm: number;
  spiralT: number;
  jitterX: number;
  jitterY: number;
  size: number;
  kind: 'white' | 'blue' | 'gold';
  speed: number;
  streakLen: number;
  phase: number;
  // Current morphed position (normalized offset from center in px relative to ref width)
  cx: number;
  cy: number;
  // Assigned name dot coordinates (normalized -1..1 of text box)
  tx: number;
  ty: number;
  hasTextSlot: boolean;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): RGB {
  const c = hex.replace('#', '');
  const full = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  const n = Number.parseInt(full, 16);
  if (Number.isNaN(n)) return { r: 47, g: 123, b: 255 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function detectParticleBudget(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = navigator.hardwareConcurrency || 4;
  const mem = nav.deviceMemory || 8;
  if (cores <= 4 || mem <= 4) return 520;
  if (cores >= 8 && mem >= 8) return 920;
  return 720;
}

function sampleNameDots(name: string, maxDots: number): Array<{ x: number; y: number }> {
  const text = (name || 'VAYU').trim().slice(0, 18).toUpperCase();
  const off = document.createElement('canvas');
  off.width = 640;
  off.height = 180;
  const octx = off.getContext('2d');
  if (!octx) return [];
  octx.clearRect(0, 0, off.width, off.height);
  octx.fillStyle = '#ffffff';
  octx.textAlign = 'center';
  octx.textBaseline = 'middle';
  const fontSize = text.length > 10 ? 78 : text.length > 6 ? 104 : 126;
  octx.font = `700 ${fontSize}px Rajdhani, system-ui, sans-serif`;
  octx.fillText(text, off.width / 2, off.height / 2);
  const img = octx.getImageData(0, 0, off.width, off.height).data;
  const pts: Array<{ x: number; y: number }> = [];
  const step = 4;
  for (let y = 0; y < off.height; y += step) {
    for (let x = 0; x < off.width; x += step) {
      if (img[(y * off.width + x) * 4 + 3] > 140) {
        pts.push({
          x: (x - off.width / 2) / (off.width / 2),
          y: (y - off.height / 2) / (off.height / 2),
        });
      }
    }
  }
  if (pts.length <= maxDots) return pts;
  const sampled: Array<{ x: number; y: number }> = [];
  const stride = pts.length / maxDots;
  for (let i = 0; i < maxDots; i++) {
    sampled.push(pts[Math.floor(i * stride)]);
  }
  return sampled;
}

export function GalaxyEngine({
  layout,
  accentHex,
  secondaryHex,
  personaId,
  audioMode = 'idle',
  analyser = null,
  energyHint = 0,
  userNameText = '',
  hotspots = [],
  onHotspotClick,
  showHotspots = false,
  dimFactor,
  burstKey = 0,
  scanCallouts = [],
}: GalaxyEngineProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoveredHotspotId, setHoveredHotspotId] = useState<string | null>(null);
  const mouseRef = useRef({ x: 0, y: 0, px: 0, py: 0, inside: false });
  const hoveredRef = useRef<string | null>(null);
  hoveredRef.current = hoveredHotspotId;

  const propsRef = useRef({
    layout,
    accentHex,
    secondaryHex,
    personaId,
    audioMode,
    analyser,
    energyHint,
    userNameText,
    hotspots,
    showHotspots,
    dimFactor,
    burstKey,
    scanCallouts,
  });
  propsRef.current = {
    layout,
    accentHex,
    secondaryHex,
    personaId,
    audioMode,
    analyser,
    energyHint,
    userNameText,
    hotspots,
    showHotspots,
    dimFactor,
    burstKey,
    scanCallouts,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    let activeBudget = detectParticleBudget();
    const maxPool = 920;
    const particles: Particle[] = Array.from({ length: maxPool }, (_, i) => {
      const arm = i % 2;
      const spiralT = Math.pow(Math.random(), 0.78);
      const roll = Math.random();
      const kind: Particle['kind'] = roll < 0.08 ? 'gold' : roll < 0.28 ? 'blue' : 'white';
      return {
        arm,
        spiralT,
        jitterX: (Math.random() - 0.5) * (0.48 + spiralT * 0.55),
        jitterY: (Math.random() - 0.5) * (0.48 + spiralT * 0.55),
        size: 0.9 + Math.random() * 1.65,
        kind,
        speed: 0.65 + Math.random() * 0.6,
        streakLen: 60 + Math.random() * 60,
        phase: Math.random() * Math.PI * 2,
        cx: 0,
        cy: 0,
        tx: 0,
        ty: 0,
        hasTextSlot: false,
      };
    });

    // Gold name dot overlay pool (~3000 dots sampled when entering 'name' layout).
    let nameDots: Array<{ x: number; y: number; cx: number; cy: number; alpha: number }> = [];
    let lastNameText = '';

    // ~300 burst streak seeds.
    const burstSeeds = Array.from({ length: 300 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 300 + (Math.random() - 0.5) * 0.04,
      lenScale: 0.45 + Math.random() * 0.6,
      alpha: 0.14 + Math.random() * 0.2,
    }));

    // ~140 calibration tick marks.
    const tickSeeds = Array.from({ length: 140 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 140,
      len: i % 5 === 0 ? 18 : i % 2 === 0 ? 11 : 6,
      alpha: i % 5 === 0 ? 0.5 : 0.26,
    }));

    let currentAcc = hexToRgb(propsRef.current.accentHex);
    let currentSec = hexToRgb(propsRef.current.secondaryHex);
    let smoothRms = 0.05;
    let smoothBass = 0.04;
    let smoothMid = 0.04;
    let smoothTreble = 0.03;
    let smoothPitch = 0.35;
    let smoothDim = 1.0;
    let lastBurstSeen = propsRef.current.burstKey;
    let burstFlash = 0;
    let time = 0;
    let angleRot = 0;
    let lastMs = performance.now();
    let fpsAcc = 0;
    let fpsFrames = 0;
    let rafId = 0;

    let freqBuf: Uint8Array<ArrayBuffer> | null = null;
    let waveBuf: Float32Array<ArrayBuffer> | null = null;

    const getHotspotScreenPos = (hs: GalaxyHotspot, cx: number, cy: number, rx: number, ry: number) => ({
      x: cx + Math.cos(hs.angle + angleRot * 0.25) * rx * hs.radiusFactor,
      y: cy + Math.sin(hs.angle + angleRot * 0.25) * ry * hs.radiusFactor,
    });

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      time += dt;
      angleRot += dt * 0.022;

      fpsAcc += dt;
      fpsFrames += 1;
      if (fpsAcc >= 2.2) {
        const fps = fpsFrames / fpsAcc;
        if (fps < 45 && activeBudget > 320) activeBudget = Math.max(320, activeBudget - 100);
        fpsAcc = 0;
        fpsFrames = 0;
      }

      const p = propsRef.current;

      // Smooth ~800ms color interpolation.
      const colLerp = Math.min(1, dt * 3.8);
      const tAcc = hexToRgb(p.accentHex);
      const tSec = hexToRgb(p.secondaryHex);
      currentAcc = {
        r: currentAcc.r + (tAcc.r - currentAcc.r) * colLerp,
        g: currentAcc.g + (tAcc.g - currentAcc.g) * colLerp,
        b: currentAcc.b + (tAcc.b - currentAcc.b) * colLerp,
      };
      currentSec = {
        r: currentSec.r + (tSec.r - currentSec.r) * colLerp,
        g: currentSec.g + (tSec.g - currentSec.g) * colLerp,
        b: currentSec.b + (tSec.b - currentSec.b) * colLerp,
      };
      const ar = Math.round(currentAcc.r);
      const ag = Math.round(currentAcc.g);
      const ab = Math.round(currentAcc.b);
      const sr = Math.round(currentSec.r);
      const sg = Math.round(currentSec.g);
      const sb = Math.round(currentSec.b);

      if (p.burstKey !== lastBurstSeen) {
        lastBurstSeen = p.burstKey;
        burstFlash = 1.0;
      }
      burstFlash = Math.max(0, burstFlash - dt * 0.65);

      // Audio analysis (real AnalyserNode when available).
      let targetRms = 0.05;
      let targetBass = 0.04;
      let targetMid = 0.04;
      let targetTreble = 0.03;
      let targetPitch = 0.35;
      if (p.analyser) {
        if (!freqBuf || freqBuf.length !== p.analyser.frequencyBinCount) {
          freqBuf = new Uint8Array(new ArrayBuffer(p.analyser.frequencyBinCount));
        }
        if (!waveBuf || waveBuf.length !== p.analyser.fftSize) {
          waveBuf = new Float32Array(new ArrayBuffer(p.analyser.fftSize * 4));
        }
        p.analyser.getByteFrequencyData(freqBuf);
        p.analyser.getFloatTimeDomainData(waveBuf);
        targetRms = Math.min(1, computeRms(waveBuf) * (p.audioMode === 'listening' ? 3.2 : 2.5));
        const bands = computeBands(freqBuf);
        targetBass = bands.bass;
        targetMid = bands.mid;
        targetTreble = bands.treble;
        targetPitch = normalizePitch(detectPitchHz(waveBuf, p.analyser.context.sampleRate));
      } else if (p.audioMode === 'speaking') {
        targetRms = 0.22 + 0.16 * Math.sin(time * 7.1) + 0.12 * Math.sin(time * 12.2) + p.energyHint * 0.2;
        targetBass = 0.22 + 0.14 * Math.sin(time * 5.0);
        targetMid = 0.28 + 0.16 * Math.sin(time * 8.4);
        targetTreble = 0.2 + 0.14 * Math.sin(time * 13.7);
        targetPitch = 0.48 + 0.2 * Math.sin(time * 2.8);
      } else if (p.audioMode === 'listening') {
        targetRms = 0.09 + p.energyHint * 0.35;
        targetBass = 0.1 + p.energyHint * 0.2;
        targetMid = 0.09 + p.energyHint * 0.2;
      } else if (p.audioMode === 'thinking') {
        targetRms = 0.12 + 0.05 * Math.sin(time * 2.4);
        targetMid = 0.16;
      }

      const audioAlpha = p.audioMode === 'speaking' ? 0.2 : 0.12;
      smoothRms = easeValue(smoothRms, targetRms, audioAlpha);
      smoothBass = easeValue(smoothBass, targetBass, audioAlpha);
      smoothMid = easeValue(smoothMid, targetMid, audioAlpha);
      smoothTreble = easeValue(smoothTreble, targetTreble, audioAlpha);
      smoothPitch = easeValue(smoothPitch, targetPitch, 0.1);

      const targetDim = p.dimFactor !== undefined ? p.dimFactor : p.layout === 'dim' ? 0.25 : 1.0;
      smoothDim = easeValue(smoothDim, targetDim, 0.08);

      // Mouse parallax easing.
      mouseRef.current.px = easeValue(mouseRef.current.px, mouseRef.current.x, 0.06);
      mouseRef.current.py = easeValue(mouseRef.current.py, mouseRef.current.y, 0.06);

      const W = canvas.width;
      const H = canvas.height;
      const cx = W / 2 + mouseRef.current.px * 18 * dpr;
      const cy = H * 0.46 + mouseRef.current.py * 12 * dpr;

      // Tilted ellipse geometry: ~61% of screen width, aspect ~1.75.
      const rx = W * 0.305 * (1 + smoothRms * 0.08);
      const ry = rx / 1.75;
      const calibR = W * 0.15;

      // Background #04070f + subtle vignette.
      ctx.fillStyle = '#04070f';
      ctx.fillRect(0, 0, W, H);
      const bgGlow = ctx.createRadialGradient(cx, cy, 10, cx, cy, W * 0.52);
      bgGlow.addColorStop(0, `rgba(${ar},${ag},${ab},${0.13 * smoothDim})`);
      bgGlow.addColorStop(0.45, `rgba(${sr},${sg},${sb},${0.045 * smoothDim})`);
      bgGlow.addColorStop(1, 'rgba(4,7,15,0)');
      ctx.fillStyle = bgGlow;
      ctx.fillRect(0, 0, W, H);

      // Sample gold name dots when layout === 'name'.
      if (p.layout === 'name' && p.userNameText.trim() && p.userNameText !== lastNameText) {
        lastNameText = p.userNameText;
        const pts = sampleNameDots(p.userNameText, 2400);
        nameDots = pts.map((pt) => ({
          x: pt.x,
          y: pt.y,
          cx: (Math.random() - 0.5) * rx * 1.4,
          cy: (Math.random() - 0.5) * ry * 1.4,
          alpha: 0.72 + Math.random() * 0.28,
        }));
      }

      // Per-persona Space signature visuals behind particles.
      if (p.layout === 'space') {
        if (p.personaId === 'friday') {
          // Flowing teal sinusoidal wave ribbons.
          for (let l = 0; l < 4; l++) {
            ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(0.18 + l * 0.07) * smoothDim})`;
            ctx.lineWidth = (1.2 + l * 0.45) * dpr;
            ctx.beginPath();
            for (let x = 0; x <= W; x += 22 * dpr) {
              const t = x / W;
              const y =
                cy +
                Math.sin(t * Math.PI * 3.5 + time * (1.2 + l * 0.28) + l * 1.3) *
                  (ry * (0.28 + smoothBass * 0.22 + l * 0.09)) +
                Math.cos(t * Math.PI * 6 - time * 0.9) * 14 * dpr * smoothMid;
              if (x === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
        } else if (p.personaId === 'venom') {
          // Dense purple radial tendrils pulsing inward.
          const tendrils = 68;
          for (let i = 0; i < tendrils; i++) {
            const ang = (Math.PI * 2 * i) / tendrils + time * 0.08 * (i % 2 === 0 ? 1 : -1);
            const rOuter = rx * (0.9 + 0.16 * Math.sin(time * 2.1 + i * 0.7));
            const rInner = Math.max(24 * dpr, rOuter * (0.22 - smoothBass * 0.12 + 0.08 * Math.sin(time * 3 + i)));
            const ctrlAng = ang + Math.sin(time * 1.9 + i) * 0.2;
            const ctrlR = (rOuter + rInner) * 0.52;
            ctx.strokeStyle = `rgba(${ar},${ag},${ab},${0.22 * smoothDim})`;
            ctx.lineWidth = (1.4 + (i % 3) * 0.7) * dpr;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(ang) * rOuter, cy + Math.sin(ang) * (rOuter / 1.4));
            ctx.quadraticCurveTo(
              cx + Math.cos(ctrlAng) * ctrlR,
              cy + Math.sin(ctrlAng) * (ctrlR / 1.4),
              cx + Math.cos(ang) * rInner,
              cy + Math.sin(ang) * (rInner / 1.4),
            );
            ctx.stroke();
          }
        } else if (p.personaId === 'jarvis') {
          // Rotating amber concentric HUD rings with arc segments.
          for (let r = 0; r < 5; r++) {
            const rad = (72 + r * 42 + smoothRms * 26) * dpr;
            const segs = 3 + (r % 3);
            const rot = time * (r % 2 === 0 ? 0.18 : -0.14) * (1 + r * 0.12);
            ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(0.46 - r * 0.07) * smoothDim})`;
            ctx.lineWidth = (r === 1 ? 2.2 : 1.1) * dpr;
            for (let s = 0; s < segs; s++) {
              const start = rot + (Math.PI * 2 * s) / segs;
              ctx.beginPath();
              ctx.arc(cx, cy, rad, start, start + (Math.PI * 1.1) / segs);
              ctx.stroke();
            }
          }
        } else if (p.personaId === 'ultron') {
          // Red radial burst streaks with periodic shockwaves.
          const shockPhase = (time * 0.55) % 1;
          const shockR = shockPhase * rx * 1.25;
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(1 - shockPhase) * 0.42 * smoothDim})`;
          ctx.lineWidth = 2.0 * dpr;
          ctx.beginPath();
          ctx.ellipse(cx, cy, shockR, shockR / 1.75, 0, 0, Math.PI * 2);
          ctx.stroke();
          for (let i = 0; i < 84; i++) {
            const seed = burstSeeds[i * 3];
            const inner = (46 + smoothBass * 18) * dpr;
            const outer = rx * (0.55 + seed.lenScale * 0.55 + smoothTreble * 0.25);
            ctx.strokeStyle = `rgba(${ar},${ag},${ab},${seed.alpha * 0.9 * smoothDim})`;
            ctx.lineWidth = 1.1 * dpr;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(seed.angle) * inner, cy + Math.sin(seed.angle) * (inner / 1.75));
            ctx.lineTo(cx + Math.cos(seed.angle) * outer, cy + Math.sin(seed.angle) * (outer / 1.75));
            ctx.stroke();
          }
        }
      }

      // Persona burst streaks (Step 13 confirm or theme switch).
      if (p.layout === 'burst' || burstFlash > 0.02) {
        const bAlpha = p.layout === 'burst' ? 0.25 : burstFlash * 0.34;
        for (let i = 0; i < burstSeeds.length; i++) {
          const s = burstSeeds[i];
          const x2 = cx + Math.cos(s.angle) * rx * (0.65 + s.lenScale * 0.55);
          const y2 = cy + Math.sin(s.angle) * ry * (0.65 + s.lenScale * 0.55);
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${bAlpha * (0.5 + s.lenScale * 0.5)})`;
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      }

      // Calibration outer ticks (~140 thin radial ticks, varying lengths, 30% white).
      if (p.layout === 'calibration') {
        for (let i = 0; i < tickSeeds.length; i++) {
          const tk = tickSeeds[i];
          const a = tk.angle + time * 0.05;
          const r1 = calibR + 14 * dpr;
          const r2 = r1 + tk.len * dpr;
          ctx.strokeStyle = `rgba(255,255,255,${tk.alpha * smoothDim})`;
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
          ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
          ctx.stroke();
        }
      }

      // Persistent morphing particles (~900 eased over ~900ms).
      const morphRate = Math.min(1, dt * 3.6);
      const count = p.layout === 'calibration' ? Math.min(600, activeBudget) : activeBudget;
      const pitchGlowBoost = 0.78 + smoothPitch * 0.42;

      for (let i = 0; i < count; i++) {
        const pt = particles[i];
        let tx = 0;
        let ty = 0;

        if (p.layout === 'dot') {
          tx = Math.cos(pt.phase + time) * 6 * dpr;
          ty = Math.sin(pt.phase + time) * 6 * dpr;
        } else if (p.layout === 'calibration') {
          const ang = (Math.PI * 2 * i) / count + time * 0.09;
          const band = Math.sin(pt.phase * 3 + time * 1.4) * 9 * dpr;
          tx = Math.cos(ang) * (calibR + band);
          ty = Math.sin(ang) * (calibR + band);
        } else if (p.layout === 'orbital') {
          const ringIdx = i % 3;
          const radX = rx * (0.48 + ringIdx * 0.28 + smoothRms * 0.14);
          const radY = radX / 2.2;
          const ang = pt.phase + time * (0.24 - ringIdx * 0.05) * (ringIdx % 2 === 0 ? 1 : -1);
          tx = Math.cos(ang) * radX;
          ty = Math.sin(ang) * radY;
        } else if (p.layout === 'name') {
          // Drift subtly as ambient dust behind the gold name dots.
          const ang = pt.phase + angleRot * pt.speed;
          tx = Math.cos(ang) * rx * 1.05;
          ty = Math.sin(ang) * ry * 1.1;
        } else {
          // 2-arm logarithmic spiral viewed tilted as an ellipse with fuller nebula spread.
          const spin = angleRot * pt.speed + pt.arm * Math.PI + pt.spiralT * 4.2;
          const dist = (0.06 + pt.spiralT * 0.98) * (1 + smoothRms * 0.16);
          tx = Math.cos(spin) * rx * dist + pt.jitterX * rx * 0.26;
          ty = Math.sin(spin) * ry * dist + pt.jitterY * ry * 0.28;
        }

        pt.cx += (tx - pt.cx) * morphRate;
        pt.cy += (ty - pt.cy) * morphRate;

        const px = cx + pt.cx;
        const py = cy + pt.cy;
        const alphaBase =
          p.layout === 'name'
            ? 0.16
            : p.layout === 'calibration'
              ? 0.65
              : (0.42 + (1 - pt.spiralT) * 0.48) * smoothDim * pitchGlowBoost;

        // Thin curved trailing streak (~60 to 120px along orbit direction) on spiral/space layouts.
        if ((p.layout === 'spiral' || p.layout === 'scan' || p.layout === 'space') && i % 3 === 0) {
          const theta = Math.atan2(pt.cy / (ry || 1), pt.cx / (rx || 1));
          const radScale = Math.hypot(pt.cx / (rx || 1), pt.cy / (ry || 1));
          const dTheta = Math.min(0.24, (pt.streakLen * dpr) / Math.max(120 * dpr, rx * radScale * 1.4));
          const xPrev = cx + Math.cos(theta - dTheta) * rx * radScale;
          const yPrev = cy + Math.sin(theta - dTheta) * ry * radScale;
          ctx.strokeStyle =
            pt.kind === 'gold'
              ? `rgba(255,194,71,${0.18 * smoothDim})`
              : pt.kind === 'blue'
                ? `rgba(${ar},${ag},${ab},${0.2 * smoothDim})`
                : `rgba(210,230,255,${0.14 * smoothDim})`;
          ctx.lineWidth = 0.85 * dpr;
          ctx.beginPath();
          ctx.moveTo(xPrev, yPrev);
          ctx.lineTo(px, py);
          ctx.stroke();
        }

        ctx.fillStyle =
          pt.kind === 'gold'
            ? `rgba(255,194,71,${Math.min(1, alphaBase * 1.15)})`
            : pt.kind === 'blue'
              ? `rgba(${ar},${ag},${ab},${Math.min(1, alphaBase * 1.1)})`
              : `rgba(226,238,255,${Math.min(1, alphaBase)})`;
        ctx.beginPath();
        ctx.arc(px, py, (pt.size + smoothTreble * 0.6) * dpr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Gold particle text formation (~2400 dots) for Step 12.
      if (p.layout === 'name' && nameDots.length > 0) {
        const textW = Math.min(W * 0.72, 680 * dpr);
        const textH = textW * 0.28;
        for (let i = 0; i < nameDots.length; i++) {
          const nd = nameDots[i];
          const tx = nd.x * (textW * 0.5);
          const ty = nd.y * (textH * 0.5);
          nd.cx += (tx - nd.cx) * Math.min(1, dt * 4.5);
          nd.cy += (ty - nd.cy) * Math.min(1, dt * 4.5);
          ctx.fillStyle = `rgba(255,194,71,${nd.alpha})`;
          ctx.beginPath();
          ctx.arc(cx + nd.cx, cy + nd.cy, 1.45 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Center bright core bloom (~50px radius).
      const coreSize =
        (p.layout === 'calibration' ? 28 : p.layout === 'dot' ? 22 : 52) * dpr * (1 + smoothRms * 0.45);
      const coreAlpha = p.layout === 'name' ? 0.16 : 0.72 * smoothDim;
      const core = ctx.createRadialGradient(cx, cy, 1, cx, cy, coreSize);
      core.addColorStop(0, `rgba(235,246,255,${Math.min(1, coreAlpha * 1.1)})`);
      core.addColorStop(0.28, `rgba(${sr},${sg},${sb},${coreAlpha * 0.85})`);
      core.addColorStop(0.65, `rgba(${ar},${ag},${ab},${coreAlpha * 0.28})`);
      core.addColorStop(1, 'rgba(4,7,15,0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, coreSize, 0, Math.PI * 2);
      ctx.fill();

      // Step 2: Hardware scan gold leader lines & labels.
      if (p.layout === 'scan' && p.scanCallouts.length > 0) {
        ctx.textBaseline = 'middle';
        for (const item of p.scanCallouts) {
          const sx = cx + Math.cos(item.angle) * rx * item.radiusFactor;
          const sy = cy + Math.sin(item.angle) * ry * item.radiusFactor;
          const ex = cx + Math.cos(item.angle) * (rx * 0.96 + 44 * dpr);
          const ey = cy + Math.sin(item.angle) * (ry * 1.04 + 28 * dpr);
          const rightSide = ex >= cx;
          const hx = ex + (rightSide ? 24 : -24) * dpr;

          ctx.strokeStyle = 'rgba(255,194,71,0.58)';
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.lineTo(hx, ey);
          ctx.stroke();

          ctx.fillStyle = '#ffc247';
          ctx.beginPath();
          ctx.arc(sx, sy, 3.6 * dpr, 0, Math.PI * 2);
          ctx.fill();

          ctx.textAlign = rightSide ? 'left' : 'right';
          const lx = hx + (rightSide ? 8 : -8) * dpr;
          ctx.font = `700 ${20 * dpr}px Rajdhani, system-ui, sans-serif`;
          ctx.fillStyle = '#e6f0ff';
          ctx.fillText(item.value, lx, ey - 6 * dpr);
          ctx.font = `500 ${12 * dpr}px Rajdhani, system-ui, sans-serif`;
          ctx.fillStyle = '#ffc247';
          ctx.fillText(item.unit.toUpperCase(), lx, ey + 10 * dpr);
        }
      }

      // Space mode: interactive clickable gold node hotspots.
      if (p.showHotspots && p.hotspots.length > 0) {
        for (const hs of p.hotspots) {
          const pos = getHotspotScreenPos(hs, cx, cy, rx, ry);
          const isHover = hoveredRef.current === hs.id;
          const pulse = 1 + 0.25 * Math.sin(time * 3 + hs.angle);

          ctx.strokeStyle = isHover ? `rgba(255,194,71,0.95)` : 'rgba(255,194,71,0.45)';
          ctx.lineWidth = (isHover ? 1.6 : 1) * dpr;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, (isHover ? 13 : 9) * dpr * pulse, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = '#ffc247';
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, (isHover ? 5.2 : 3.8) * dpr, 0, Math.PI * 2);
          ctx.fill();

          // Leader line + callout label.
          const right = pos.x >= cx;
          const ex = pos.x + (right ? 34 : -34) * dpr;
          const ey = pos.y + (pos.y >= cy ? 22 : -22) * dpr;
          const hx = ex + (right ? 26 : -26) * dpr;

          ctx.strokeStyle = isHover ? 'rgba(255,194,71,0.9)' : 'rgba(255,194,71,0.42)';
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.moveTo(pos.x, pos.y);
          ctx.lineTo(ex, ey);
          ctx.lineTo(hx, ey);
          ctx.stroke();

          ctx.textAlign = right ? 'left' : 'right';
          const lx = hx + (right ? 8 : -8) * dpr;
          ctx.font = `700 ${(isHover ? 19 : 16) * dpr}px Rajdhani, system-ui, sans-serif`;
          ctx.fillStyle = isHover ? '#ffc247' : '#e6f0ff';
          ctx.fillText(hs.value, lx, ey - 5 * dpr);
          ctx.font = `500 ${11 * dpr}px Rajdhani, system-ui, sans-serif`;
          ctx.fillStyle = isHover ? '#e6f0ff' : 'rgba(230,240,255,0.68)';
          ctx.fillText(`${hs.label.toUpperCase()} ${hs.unit ? `· ${hs.unit}` : ''}`, lx, ey + 9 * dpr);
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    const handleMove = (e: MouseEvent) => {
      mouseRef.current.x = (e.clientX / width) * 2 - 1;
      mouseRef.current.y = (e.clientY / height) * 2 - 1;
      mouseRef.current.inside = true;
      const p = propsRef.current;
      if (!p.showHotspots || p.hotspots.length === 0) {
        if (hoveredRef.current !== null) setHoveredHotspotId(null);
        return;
      }
      const cxCss = width / 2 + mouseRef.current.px * 18;
      const cyCss = height * 0.46 + mouseRef.current.py * 12;
      const rxCss = width * 0.305;
      const ryCss = rxCss / 1.75;
      let hit: string | null = null;
      for (const hs of p.hotspots) {
        const hx = cxCss + Math.cos(hs.angle + angleRot * 0.25) * rxCss * hs.radiusFactor;
        const hy = cyCss + Math.sin(hs.angle + angleRot * 0.25) * ryCss * hs.radiusFactor;
        if (Math.hypot(e.clientX - hx, e.clientY - hy) < 42) {
          hit = hs.id;
          break;
        }
      }
      if (hit !== hoveredRef.current) setHoveredHotspotId(hit);
    };

    const handleClick = (e: MouseEvent) => {
      const p = propsRef.current;
      if (!p.showHotspots || !onHotspotClick || p.hotspots.length === 0) return;
      const cxCss = width / 2 + mouseRef.current.px * 18;
      const cyCss = height * 0.46 + mouseRef.current.py * 12;
      const rxCss = width * 0.305;
      const ryCss = rxCss / 1.75;
      for (const hs of p.hotspots) {
        const hx = cxCss + Math.cos(hs.angle + angleRot * 0.25) * rxCss * hs.radiusFactor;
        const hy = cyCss + Math.sin(hs.angle + angleRot * 0.25) * ryCss * hs.radiusFactor;
        if (Math.hypot(e.clientX - hx, e.clientY - hy) < 44) {
          onHotspotClick(hs.id);
          return;
        }
      }
    };

    window.addEventListener('mousemove', handleMove);
    canvas.addEventListener('click', handleClick);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', handleMove);
      canvas.removeEventListener('click', handleClick);
    };
  }, [onHotspotClick]);

  return (
    <canvas
      ref={canvasRef}
      className={`fixed inset-0 w-full h-full z-0 ${hoveredHotspotId ? 'cursor-pointer' : 'cursor-default'}`}
      aria-label="Vayu Galaxy Canvas Engine"
    />
  );
}
