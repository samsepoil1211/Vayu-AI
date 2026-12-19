export interface AudioBands {
  bass: number;
  mid: number;
  treble: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function computeRms(samples: Float32Array | ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

export function computeBands(freqBins: Uint8Array | ArrayLike<number>): AudioBands {
  const n = freqBins.length;
  if (n === 0) return { bass: 0, mid: 0, treble: 0 };

  const bassEnd = Math.max(1, Math.floor(n * 0.14));
  const midEnd = Math.max(bassEnd + 1, Math.floor(n * 0.52));

  let bassSum = 0;
  for (let i = 0; i < bassEnd; i++) bassSum += freqBins[i];

  let midSum = 0;
  for (let i = bassEnd; i < midEnd; i++) midSum += freqBins[i];

  let trebleSum = 0;
  for (let i = midEnd; i < n; i++) trebleSum += freqBins[i];

  const trebleCount = Math.max(1, n - midEnd);
  return {
    bass: clamp01(bassSum / (bassEnd * 255)),
    mid: clamp01(midSum / ((midEnd - bassEnd) * 255)),
    treble: clamp01(trebleSum / (trebleCount * 255)),
  };
}

/**
 * Lightweight normalized autocorrelation pitch estimator for voice (60–500 Hz).
 * Returns 0 when silent or unvoiced.
 */
export function detectPitchHz(
  samples: Float32Array | ArrayLike<number>,
  sampleRate: number,
): number {
  const n = samples.length;
  if (n < 256 || !Number.isFinite(sampleRate) || sampleRate <= 0) return 0;

  const rms = computeRms(samples);
  if (rms < 0.015) return 0;

  const minLag = Math.max(2, Math.floor(sampleRate / 500));
  const maxLag = Math.min(Math.floor(n / 2), Math.floor(sampleRate / 60));
  if (maxLag <= minLag) return 0;

  let bestLag = -1;
  let bestCorr = 0;
  let prevCorr = 0;
  let climbing = false;
  const corrs: Array<{ lag: number; corr: number }> = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let cross = 0;
    let energyA = 0;
    let energyB = 0;
    for (let i = 0; i < n - lag; i += 2) {
      const a = samples[i];
      const b = samples[i + lag];
      cross += a * b;
      energyA += a * a;
      energyB += b * b;
    }
    const denom = Math.sqrt(energyA * energyB);
    if (denom <= 1e-8) continue;
    const corr = cross / denom;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
    if (corr > prevCorr) {
      climbing = true;
    } else if (climbing && prevCorr >= 0.6) {
      corrs.push({ lag: lag - 1, corr: prevCorr });
      climbing = false;
    }
    prevCorr = corr;
  }

  if (bestCorr < 0.55 || bestLag <= 0) return 0;
  const firstStrong = corrs.find((p) => p.corr >= bestCorr * 0.9);
  const chosenLag = firstStrong ? firstStrong.lag : bestLag;
  const hz = sampleRate / chosenLag;
  return hz >= 60 && hz <= 500 ? hz : 0;
}

export function normalizePitch(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) return 0.35;
  return clamp01((hz - 85) / 265);
}

export function easeValue(current: number, target: number, alpha: number): number {
  const k = clamp01(alpha);
  return current + (target - current) * k;
}

export function detectSyllablePeak(
  rms: number,
  prevRms: number,
  cooldownMs: number,
  nowMs: number,
  lastPeakMs: number,
): boolean {
  if (nowMs - lastPeakMs < cooldownMs) return false;
  return rms > 0.09 && rms - prevRms > 0.045;
}

export function estimateWordIndex(
  wordCount: number,
  elapsedMs: number,
  durationMs: number,
): number {
  if (wordCount <= 0) return -1;
  if (durationMs <= 0 || elapsedMs <= 0) return 0;
  if (elapsedMs >= durationMs) return wordCount - 1;
  const idx = Math.floor((elapsedMs / durationMs) * wordCount);
  return Math.max(0, Math.min(wordCount - 1, idx));
}

export function estimateSpeechDurationMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(900, words * 330);
}
