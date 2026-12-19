import { useEffect, useRef } from 'react';
import {
  computeBands,
  computeRms,
  detectPitchHz,
  detectSyllablePeak,
  easeValue,
  normalizePitch,
} from '../utils/audioAnalysis';
import type { MotionStyle } from '../utils/personas';

export type OrbMode = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VoiceOrbProps {
  accentHex: string;
  secondaryHex: string;
  motionStyle: MotionStyle;
  mode: OrbMode;
  compact: boolean;
  analyser: AnalyserNode | null;
  energyHint?: number;
}

interface OrbParticle {
  angle: number;
  orbit: number;
  speed: number;
  size: number;
  phase: number;
  band: 0 | 1 | 2;
}

interface Ripple {
  radius: number;
  alpha: number;
  lineWidth: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = Number.parseInt(full, 16);
  if (Number.isNaN(n)) return [96, 165, 250];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function detectParticleCount(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = navigator.hardwareConcurrency || 4;
  const mem = nav.deviceMemory || 8;
  if (cores <= 4 || mem <= 4) return 44;
  if (cores >= 8 && mem >= 8) return 96;
  return 68;
}

export function VoiceOrb({
  accentHex,
  secondaryHex,
  motionStyle,
  mode,
  compact,
  analyser,
  energyHint = 0,
}: VoiceOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ accentHex, secondaryHex, motionStyle, mode, compact, analyser, energyHint });
  propsRef.current = { accentHex, secondaryHex, motionStyle, mode, compact, analyser, energyHint };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const sizeCss = 220;
    canvas.width = Math.round(sizeCss * dpr);
    canvas.height = Math.round(sizeCss * dpr);

    let maxParticles = detectParticleCount();
    const particles: OrbParticle[] = Array.from({ length: 100 }, (_, i) => ({
      angle: (Math.PI * 2 * i) / 100 + Math.random() * 0.25,
      orbit: 0.72 + (i % 7) * 0.08 + Math.random() * 0.05,
      speed: (0.28 + Math.random() * 0.45) * (i % 2 === 0 ? 1 : -1),
      size: 1.1 + (i % 3) * 0.65,
      phase: Math.random() * Math.PI * 2,
      band: (i % 3) as 0 | 1 | 2,
    }));

    const ripples: Ripple[] = [];
    let smoothRms = 0.06;
    let prevRms = 0;
    let smoothBass = 0.05;
    let smoothMid = 0.05;
    let smoothTreble = 0.05;
    let smoothPitch = 0.35;
    let lastPeakMs = 0;
    let time = 0;
    let rafId = 0;
    let lastFrameMs = performance.now();
    let fpsAccum = 0;
    let fpsFrames = 0;

    let freqBuf: Uint8Array<ArrayBuffer> | null = null;
    let waveBuf: Float32Array<ArrayBuffer> | null = null;

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;
      time += dt;

      // Adaptive step-down for weak PCs.
      fpsAccum += dt;
      fpsFrames += 1;
      if (fpsAccum >= 2.0) {
        const fps = fpsFrames / fpsAccum;
        if (fps < 45 && maxParticles > 32) maxParticles = Math.max(32, maxParticles - 16);
        fpsAccum = 0;
        fpsFrames = 0;
      }

      const {
        accentHex: acc,
        secondaryHex: sec,
        motionStyle: style,
        mode: activeMode,
        analyser: node,
        energyHint: hint,
      } = propsRef.current;

      const [ar, ag, ab] = hexToRgb(acc);
      const [sr, sg, sb] = hexToRgb(sec);

      let targetRms = 0.05;
      let targetBass = 0.05;
      let targetMid = 0.04;
      let targetTreble = 0.03;
      let targetPitch = 0.35;

      if (node) {
        if (!freqBuf || freqBuf.length !== node.frequencyBinCount) {
          freqBuf = new Uint8Array(new ArrayBuffer(node.frequencyBinCount));
        }
        if (!waveBuf || waveBuf.length !== node.fftSize) {
          waveBuf = new Float32Array(new ArrayBuffer(node.fftSize * 4));
        }
        node.getByteFrequencyData(freqBuf);
        node.getFloatTimeDomainData(waveBuf);

        const rawRms = Math.min(1, computeRms(waveBuf) * (activeMode === 'listening' ? 3.2 : 2.6));
        const bands = computeBands(freqBuf);
        const hz = detectPitchHz(waveBuf, node.context.sampleRate);

        targetRms = rawRms;
        targetBass = bands.bass;
        targetMid = bands.mid;
        targetTreble = bands.treble;
        targetPitch = normalizePitch(hz);
      } else if (activeMode === 'speaking') {
        const synth = 0.22 + 0.16 * Math.sin(time * 7.2) + 0.12 * Math.sin(time * 11.7) + hint * 0.25;
        targetRms = Math.max(0.08, synth);
        targetBass = 0.24 + 0.14 * Math.sin(time * 5.4);
        targetMid = 0.3 + 0.18 * Math.sin(time * 8.1);
        targetTreble = 0.22 + 0.14 * Math.sin(time * 13.3);
        targetPitch = 0.45 + 0.22 * Math.sin(time * 3.1);
      } else if (activeMode === 'thinking') {
        targetRms = 0.11 + 0.05 * Math.sin(time * 2.4);
        targetBass = 0.15;
        targetMid = 0.12 + 0.06 * Math.cos(time * 2.0);
        targetTreble = 0.08;
        targetPitch = 0.32;
      } else if (activeMode === 'listening') {
        targetRms = 0.08 + hint * 0.4;
        targetBass = 0.09 + hint * 0.25;
        targetMid = 0.08 + hint * 0.22;
        targetTreble = 0.06 + hint * 0.18;
        targetPitch = 0.28;
      } else {
        targetRms = 0.05 + 0.025 * Math.sin(time * 1.4);
        targetBass = 0.06;
        targetMid = 0.04;
        targetTreble = 0.03;
        targetPitch = 0.3;
      }

      const easing = activeMode === 'speaking' ? 0.2 : activeMode === 'listening' ? 0.16 : 0.09;
      smoothRms = easeValue(smoothRms, targetRms, easing);
      smoothBass = easeValue(smoothBass, targetBass, easing);
      smoothMid = easeValue(smoothMid, targetMid, easing);
      smoothTreble = easeValue(smoothTreble, targetTreble, easing);
      smoothPitch = easeValue(smoothPitch, targetPitch, 0.12);

      if (
        (activeMode === 'speaking' || activeMode === 'listening') &&
        detectSyllablePeak(targetRms, prevRms, 190, nowMs, lastPeakMs)
      ) {
        lastPeakMs = nowMs;
        ripples.push({ radius: 52, alpha: 0.72, lineWidth: style === 'dripping' ? 2.6 : 1.5 });
      }
      prevRms = targetRms;

      const w = canvas.width;
      const h = canvas.height;
      const cx = w / 2;
      const cy = h / 2;
      ctx.clearRect(0, 0, w, h);

      // Pitch shifts radius tighter/brighter when high, wider/deeper when low.
      const pitchTight = (smoothPitch - 0.35) * 14 * dpr;
      const baseRadius = (activeMode === 'idle' ? 44 : 50) * dpr + smoothRms * 18 * dpr - pitchTight * 0.35;
      const colorBoost = activeMode === 'listening' ? 0.72 : 0.75 + smoothPitch * 0.35;
      const alphaCore = Math.min(0.45, 0.16 + smoothRms * 0.38);

      // Ambient radial glow.
      const glow = ctx.createRadialGradient(cx, cy, baseRadius * 0.15, cx, cy, baseRadius * 1.9);
      glow.addColorStop(0, `rgba(${ar},${ag},${ab},${alphaCore})`);
      glow.addColorStop(0.55, `rgba(${sr},${sg},${sb},${alphaCore * 0.35})`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // Syllable-peak ripples.
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.radius += (1.1 + smoothTreble * 1.8) * dpr;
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

      // Per-persona motion style rings & waveforms.
      const segs = 72;
      if (style === 'concentric') {
        // Jarvis: precise concentric rings.
        for (let ring = 0; ring < 3; ring++) {
          const r = baseRadius + (ring - 1) * (10 + smoothMid * 8) * dpr;
          ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(0.85 - ring * 0.22) * colorBoost})`;
          ctx.lineWidth = (ring === 1 ? 2.1 : 1.1) * dpr;
          ctx.beginPath();
          for (let i = 0; i <= segs; i++) {
            const ang = (Math.PI * 2 * i) / segs;
            const wob = Math.sin(ang * (6 + ring * 2) + time * (ring === 1 ? 2.2 : -1.4)) * smoothRms * 5 * dpr;
            const x = cx + Math.cos(ang) * (r + wob);
            const y = cy + Math.sin(ang) * (r + wob);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.stroke();
        }
      } else if (style === 'waves') {
        // Friday: soft flowing ribbon waves.
        for (let layer = 0; layer < 2; layer++) {
          ctx.strokeStyle =
            layer === 0
              ? `rgba(${ar},${ag},${ab},${0.88 * colorBoost})`
              : `rgba(${sr},${sg},${sb},${0.55 * colorBoost})`;
          ctx.lineWidth = (layer === 0 ? 2.2 : 1.5) * dpr;
          ctx.beginPath();
          for (let i = 0; i <= segs; i++) {
            const ang = (Math.PI * 2 * i) / segs;
            const flow =
              Math.sin(ang * 4 + time * 2.6 + layer * 1.6) * (4 + smoothBass * 10) * dpr +
              Math.sin(ang * 7 - time * 1.9) * smoothMid * 5 * dpr;
            const r = baseRadius + flow;
            const x = cx + Math.cos(ang) * r;
            const y = cy + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.stroke();
        }
      } else if (style === 'dripping') {
        // Venom: heavy dark-outlined drooping pulse lobes.
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const ang = (Math.PI * 2 * i) / segs;
          const drip =
            Math.max(0, Math.sin(ang)) * Math.abs(Math.sin(ang * 5 + time * 2.8)) * (6 + smoothBass * 15) * dpr;
          const pulse = Math.sin(ang * 3 - time * 2.2) * (3 + smoothMid * 8) * dpr;
          const r = baseRadius + pulse + drip;
          const x = cx + Math.cos(ang) * r;
          const y = cy + Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = `rgba(${Math.round(ar * 0.2)},${Math.round(ag * 0.14)},${Math.round(ab * 0.26)},0.75)`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${ar},${ag},${ab},${Math.min(1, 0.92 * colorBoost)})`;
        ctx.lineWidth = 2.6 * dpr;
        ctx.stroke();
      } else {
        // Balanced (Vayu) & Loose (Ultron): waveform ring driven by FFT/wave samples.
        ctx.strokeStyle = `rgba(${ar},${ag},${ab},${(style === 'loose' ? 0.58 : 0.85) * colorBoost})`;
        ctx.lineWidth = (style === 'loose' ? 1.3 : 2.0) * dpr;
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const ang = (Math.PI * 2 * i) / segs;
          let sampleOffset = 0;
          if (waveBuf && activeMode !== 'idle') {
            const idx = Math.floor((i / segs) * (waveBuf.length - 1));
            sampleOffset = waveBuf[idx] * 26 * dpr;
          } else {
            sampleOffset = Math.sin(ang * (style === 'loose' ? 5 : 6) + time * 2.8) * (3 + smoothRms * 10) * dpr;
          }
          const r = baseRadius + sampleOffset;
          const x = cx + Math.cos(ang) * r;
          const y = cy + Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }

      // Orbiting audio-reactive particles.
      const speedScale =
        activeMode === 'thinking'
          ? 1.45
          : activeMode === 'speaking'
            ? 1.0 + smoothMid * 2.6
            : activeMode === 'listening'
              ? 0.85 + smoothRms * 1.4
              : 0.45;
      const spreadScale = style === 'loose' ? 1.32 : style === 'concentric' ? 0.96 : 1.1;

      for (let i = 0; i < maxParticles; i++) {
        const p = particles[i];
        p.angle += p.speed * dt * speedScale * (style === 'loose' ? 0.8 : 0.55);
        const bandVal = p.band === 0 ? smoothBass : p.band === 1 ? smoothMid : smoothTreble;
        const r =
          baseRadius * p.orbit * spreadScale +
          Math.sin(time * 2.1 + p.phase) * (style === 'loose' ? 11 : 4) * dpr +
          bandVal * 16 * dpr;
        const px = cx + Math.cos(p.angle) * r;
        const py = cy + Math.sin(p.angle) * r;
        const pAlpha = Math.min(0.95, 0.25 + bandVal * 0.7 + (activeMode === 'speaking' ? 0.12 : 0));

        ctx.fillStyle = p.band === 2 ? `rgba(${sr},${sg},${sb},${pAlpha})` : `rgba(${ar},${ag},${ab},${pAlpha})`;
        ctx.beginPath();
        ctx.arc(px, py, (p.size + bandVal * 1.2) * dpr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Inner core indicator dot.
      ctx.fillStyle = `rgba(${ar},${ag},${ab},${Math.min(1, 0.5 + smoothRms * 0.6)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, (10 + smoothBass * 10) * dpr, 0, Math.PI * 2);
      ctx.fill();

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div
      className={`relative flex items-center justify-center transition-all duration-500 ease-out shrink-0 ${
        compact ? 'w-[116px] h-[116px]' : 'w-[192px] h-[192px] sm:w-[220px] sm:h-[220px]'
      }`}
      data-orb-mode={mode}
      data-motion-style={motionStyle}
      aria-label={`Voice visual (${mode}, ${motionStyle})`}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
      <span
        className="absolute bottom-1 text-[9px] uppercase tracking-[0.22em] pointer-events-none opacity-80"
        style={{ color: accentHex }}
      >
        {mode}
      </span>
    </div>
  );
}
