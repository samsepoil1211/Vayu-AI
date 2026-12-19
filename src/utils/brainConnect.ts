export type BrainProvider = 'gemini' | 'claude' | 'claude_code';
export type BrainConnectionState = 'idle' | 'connecting' | 'connected' | 'failed';

export interface BrainStatus {
  provider: BrainProvider;
  state: BrainConnectionState;
  model: string;
  liveModel?: string;
  models: string[];
  liveModels?: string[];
  latencyMs: number;
  reason: string;
  checkedAt: string;
}

export const INITIAL_BRAIN_STATES: Record<BrainProvider, BrainStatus> = {
  gemini: {
    provider: 'gemini',
    state: 'idle',
    model: '',
    liveModel: '',
    models: [],
    liveModels: [],
    latencyMs: 0,
    reason: '',
    checkedAt: '',
  },
  claude: {
    provider: 'claude',
    state: 'idle',
    model: '',
    models: [],
    latencyMs: 0,
    reason: '',
    checkedAt: '',
  },
  claude_code: {
    provider: 'claude_code',
    state: 'idle',
    model: '',
    models: [],
    latencyMs: 0,
    reason: '',
    checkedAt: '',
  },
};

export function nowClock(): string {
  return new Date().toLocaleTimeString([], { hour12: false });
}

export function scrubSecrets(text: string): string {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-ant-[0-9A-Za-z_-]{10,}/g, '[REDACTED_CLAUDE_KEY]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
}

export function mapHttpError(status: number, detail = ''): string {
  if (status === 400) return 'Key galat hai';
  if (status === 401 || status === 403) return 'Key reject hui';
  if (status === 404) return 'Model nahi mila';
  if (status === 429) return 'Quota khatam';
  if (status === 0) return 'Internet nahi hai';
  return detail ? scrubSecrets(detail).slice(0, 80) : `HTTP ${status}`;
}

export function isSubscriptionOAuthToken(key: string): boolean {
  const k = key.trim();
  return k.startsWith('sk-ant-oat') || k.startsWith('oauth_') || k.includes('.eyJ');
}

export function pickGeminiModels(
  rawModels: Array<{ name?: string; supportedGenerationMethods?: string[] }>,
): { textModel: string; liveModel: string; textModels: string[]; liveModels: string[] } {
  const textModels: string[] = [];
  const liveModels: string[] = [];

  for (const m of rawModels) {
    const rawName = String(m.name || '');
    const id = rawName.startsWith('models/') ? rawName.slice(7) : rawName;
    if (!id) continue;
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    if (methods.includes('generateContent')) textModels.push(id);
    if (methods.includes('bidiGenerateContent')) liveModels.push(id);
  }

  const preferredText = 'gemini-2.5-flash';
  const textModel = textModels.includes(preferredText)
    ? preferredText
    : textModels.find((m) => m.includes('flash') && !m.includes('lite') && !m.includes('tts')) ||
      textModels[0] ||
      '';

  const preferredLive = 'gemini-2.5-flash-native-audio-preview-12-2025';
  const liveModel = liveModels.includes(preferredLive)
    ? preferredLive
    : [...liveModels].sort().reverse()[0] || '';

  return { textModel, liveModel, textModels, liveModels };
}

export async function connectGeminiBrowser(rawKey: string): Promise<BrainStatus> {
  const key = rawKey.trim();
  const checkedAt = nowClock();
  if (!key) {
    return {
      provider: 'gemini',
      state: 'failed',
      model: '',
      liveModel: '',
      models: [],
      liveModels: [],
      latencyMs: 0,
      reason: 'Key daalo pehle',
      checkedAt,
    };
  }

  const started = performance.now();
  try {
    const listRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: { 'x-goog-api-key': key },
    });
    if (!listRes.ok) {
      let msg = '';
      try {
        const body = (await listRes.json()) as { error?: { message?: string } };
        msg = body.error?.message || '';
      } catch {
        // ignore parse failure
      }
      return {
        provider: 'gemini',
        state: 'failed',
        model: '',
        liveModel: '',
        models: [],
        liveModels: [],
        latencyMs: Math.round(performance.now() - started),
        reason: mapHttpError(listRes.status, msg),
        checkedAt,
      };
    }

    const listData = (await listRes.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const picked = pickGeminiModels(listData.models || []);
    if (!picked.textModel) {
      return {
        provider: 'gemini',
        state: 'failed',
        model: '',
        liveModel: '',
        models: [],
        liveModels: [],
        latencyMs: Math.round(performance.now() - started),
        reason: 'Model nahi mila',
        checkedAt,
      };
    }

    const genRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(picked.textModel)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'ok' }] }],
          generationConfig: { maxOutputTokens: 4 },
        }),
      },
    );
    const latencyMs = Math.round(performance.now() - started);
    if (!genRes.ok) {
      let msg = '';
      try {
        const body = (await genRes.json()) as { error?: { message?: string } };
        msg = body.error?.message || '';
      } catch {
        // ignore parse failure
      }
      return {
        provider: 'gemini',
        state: 'failed',
        model: picked.textModel,
        liveModel: picked.liveModel,
        models: picked.textModels,
        liveModels: picked.liveModels,
        latencyMs,
        reason: mapHttpError(genRes.status, msg),
        checkedAt,
      };
    }

    return {
      provider: 'gemini',
      state: 'connected',
      model: picked.textModel,
      liveModel: picked.liveModel,
      models: picked.textModels,
      liveModels: picked.liveModels,
      latencyMs,
      reason: '',
      checkedAt,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Internet nahi hai';
    return {
      provider: 'gemini',
      state: 'failed',
      model: '',
      liveModel: '',
      models: [],
      liveModels: [],
      latencyMs: Math.round(performance.now() - started),
      reason: raw.toLowerCase().includes('fetch') ? 'Internet nahi hai' : scrubSecrets(raw).slice(0, 80),
      checkedAt,
    };
  }
}

export async function connectClaudeBrowser(rawKey: string): Promise<BrainStatus> {
  const key = rawKey.trim();
  const checkedAt = nowClock();
  if (!key) {
    return {
      provider: 'claude',
      state: 'failed',
      model: '',
      models: [],
      latencyMs: 0,
      reason: 'Key daalo pehle',
      checkedAt,
    };
  }
  if (isSubscriptionOAuthToken(key)) {
    return {
      provider: 'claude',
      state: 'failed',
      model: '',
      models: [],
      latencyMs: 0,
      reason: 'Subscription OAuth token not allowed — use Anthropic API key',
      checkedAt,
    };
  }

  const started = performance.now();
  try {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      method: 'GET',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return {
        provider: 'claude',
        state: 'failed',
        model: '',
        models: [],
        latencyMs,
        reason: mapHttpError(res.status),
        checkedAt,
      };
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data || []).map((m) => String(m.id || '')).filter(Boolean);
    const chosen = models.includes('claude-sonnet-5-5')
      ? 'claude-sonnet-5-5'
      : models.find((m) => m.includes('sonnet')) || models[0] || '';
    return {
      provider: 'claude',
      state: 'connected',
      model: chosen,
      models,
      latencyMs,
      reason: '',
      checkedAt,
    };
  } catch {
    return {
      provider: 'claude',
      state: 'failed',
      model: '',
      models: [],
      latencyMs: Math.round(performance.now() - started),
      reason: 'Browser CORS blocks Anthropic API — desktop .exe connects directly',
      checkedAt,
    };
  }
}

export function formatBrainBadge(states: Record<BrainProvider, BrainStatus>): {
  label: string;
  tone: 'green' | 'amber' | 'grey';
} {
  const g = states.gemini.state === 'connected';
  const c = states.claude.state === 'connected' || states.claude_code.state === 'connected';
  if (g && c) return { label: 'Brain: Both ✓', tone: 'green' };
  if (g) return { label: 'Brain: Gemini ✓', tone: 'green' };
  if (c) return { label: 'Brain: Claude ✓', tone: 'green' };
  if (
    states.gemini.state === 'connecting' ||
    states.claude.state === 'connecting' ||
    states.claude_code.state === 'connecting'
  ) {
    return { label: 'Brain: Connecting…', tone: 'amber' };
  }
  return { label: 'Brain: Offline', tone: 'grey' };
}

export function formatStatusChip(st: BrainStatus): { cls: string; text: string } {
  if (st.state === 'connecting') return { cls: 'status-chip connecting', text: 'Connecting…' };
  if (st.state === 'connected') {
    return {
      cls: 'status-chip connected',
      text: `Connected · ${st.model || 'ok'} · ${st.latencyMs} ms`,
    };
  }
  if (st.state === 'failed') {
    return { cls: 'status-chip failed', text: `Failed · ${st.reason || 'Error'}` };
  }
  return { cls: 'status-chip', text: 'Not connected' };
}

export function validateVoiceSample(pcm: Float32Array): { ok: boolean; rms: number; reason: string } {
  if (pcm.length < 1600) {
    return { ok: false, rms: 0, reason: 'Sample bahut chhota hai' };
  }
  let sumSq = 0;
  let clipped = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sumSq += v * v;
    if (Math.abs(v) >= 0.98) clipped += 1;
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  if (rms < 0.004) return { ok: false, rms, reason: 'Awaaz nahi aayi (silent)' };
  if (clipped / pcm.length > 0.02) return { ok: false, rms, reason: 'Mic clip ho raha hai — thoda door bolo' };
  return { ok: true, rms, reason: '' };
}
