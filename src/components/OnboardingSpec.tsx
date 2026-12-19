import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  Globe,
  Mail,
  Mic,
  PenTool,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
  Youtube,
} from 'lucide-react';
import type { GalaxyLayout } from './GalaxyEngine';
import { WordSubtitle } from './WordSubtitle';
import type { PersonaConfig } from '../utils/personas';
import {
  formatStatusChip,
  validateVoiceSample,
  type BrainProvider,
  type BrainStatus,
} from '../utils/brainConnect';
import {
  NAME_CAPTURED_LINE_EN,
  NAME_CAPTURED_LINE_HI,
  ONBOARDING_NARRATION,
} from '../utils/onboardingScript';

export interface ScanCalloutItem {
  value: string;
  unit: string;
  angle: number;
  radiusFactor: number;
}

interface OnboardingSpecProps {
  assistantName: string;
  personas: PersonaConfig[];
  activePersona: PersonaConfig;
  language: 'hinglish' | 'en';
  habitEnabled: boolean;
  brainStates: Record<BrainProvider, BrainStatus>;
  geminiKey: string;
  claudeKey: string;
  onChangeGeminiKey: (val: string) => void;
  onChangeClaudeKey: (val: string) => void;
  onConnectProvider: (provider: BrainProvider, rawKey?: string) => void;
  onToggleLanguage: (lang: 'hinglish' | 'en') => void;
  onToggleHabitEnabled: (enabled: boolean) => void;
  onSelectPersona: (persona: PersonaConfig, triggerBurst?: boolean) => void;
  onLayoutChange: (layout: GalaxyLayout) => void;
  onAccentPreview: (accentHex: string | null, secondaryHex: string | null) => void;
  onScanCallouts: (callouts: ScanCalloutItem[]) => void;
  onNamePreview: (name: string) => void;
  onBurst: () => void;
  onComplete: (ownerName: string) => void;
  onSkipToApp: () => void;
}

const TOTAL_STEPS = 14;

const CALIB_LABELS = [
  { id: 'apps', hi: 'Apps', en: 'Apps', descHi: ONBOARDING_NARRATION[3].hi, descEn: ONBOARDING_NARRATION[3].en },
  { id: 'downloads', hi: 'Downloads', en: 'Downloads', descHi: ONBOARDING_NARRATION[4].hi, descEn: ONBOARDING_NARRATION[4].en },
  { id: 'desktop', hi: 'Desktop', en: 'Desktop', descHi: ONBOARDING_NARRATION[5].hi, descEn: ONBOARDING_NARRATION[5].en },
  { id: 'volume', hi: 'Awaaz', en: 'Volume', descHi: ONBOARDING_NARRATION[6].hi, descEn: ONBOARDING_NARRATION[6].en },
];

export function OnboardingSpec({
  assistantName,
  personas,
  activePersona,
  language,
  habitEnabled,
  brainStates,
  geminiKey,
  claudeKey,
  onChangeGeminiKey,
  onChangeClaudeKey,
  onConnectProvider,
  onToggleLanguage,
  onToggleHabitEnabled,
  onSelectPersona,
  onLayoutChange,
  onAccentPreview,
  onScanCallouts,
  onNamePreview,
  onBurst,
  onComplete,
  onSkipToApp,
}: OnboardingSpecProps) {
  const [step, setStep] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('vayu_ob_step') || '1');
      return saved >= 1 && saved <= TOTAL_STEPS ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [introBeat, setIntroBeat] = useState(0);
  const [mutedAudio, setMutedAudio] = useState(false);
  const [hoveredPersonaId, setHoveredPersonaId] = useState<string | null>(null);
  const [chosenPersona, setChosenPersona] = useState<PersonaConfig>(activePersona);
  const [ownerName, setOwnerName] = useState<string>(() => {
    try {
      return localStorage.getItem('vayu_owner_name') || '';
    } catch {
      return '';
    }
  });
  const [wakeHits, setWakeHits] = useState(0);
  const [micDb, setMicDb] = useState(-60);
  const [micActive, setMicActive] = useState(false);
  const [enrollStatus, setEnrollStatus] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showClaudeKey, setShowClaudeKey] = useState(false);
  const [fullAccessChoice, setFullAccessChoice] = useState<'granted' | 'later' | null>(null);
  const [startWithWin, setStartWithWin] = useState(true);
  const [calibDone, setCalibDone] = useState<Record<string, boolean>>({
    apps: false,
    downloads: false,
    desktop: false,
    volume: false,
  });

  const amoebaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rmsRef = useRef(0.05);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const effectivePersona = useMemo(
    () => personas.find((p) => p.id === hoveredPersonaId) || chosenPersona,
    [personas, hoveredPersonaId, chosenPersona],
  );
  const accent = effectivePersona.theme.accent;

  const speakLine = (text: string) => {
    if (mutedAudio || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = language === 'hinglish' ? 'hi-IN' : 'en-US';
      u.rate = 0.98;
      window.speechSynthesis.speak(u);
    } catch {
      // Ignore synthesis errors in headless environments.
    }
  };

  // Real browser hardware readings for Step 3
  const hardwareCallouts = useMemo<ScanCalloutItem[]>(() => {
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { effectiveType?: string };
    };
    let gpu = 'WebGL N/A';
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (gl && 'getExtension' in gl) {
        const wgl = gl as WebGLRenderingContext;
        const dbg = wgl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          const raw = String(wgl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
          gpu = raw.replace(/ANGLE \(|\)|Direct3D.*|vs_.*/g, '').trim().slice(0, 18) || 'GPU Ready';
        } else {
          gpu = 'WebGL GPU';
        }
      }
    } catch {
      gpu = 'GPU N/A';
    }
    return [
      { value: nav.deviceMemory ? `${nav.deviceMemory} GB` : 'N/A', unit: 'RAM', angle: -2.4, radiusFactor: 0.72 },
      { value: `${navigator.hardwareConcurrency || 'N/A'}`, unit: 'CPU CORES', angle: -0.7, radiusFactor: 0.74 },
      { value: gpu, unit: 'GPU', angle: 0.45, radiusFactor: 0.7 },
      { value: `${window.screen.width}×${window.screen.height}`, unit: 'SCREEN', angle: 2.35, radiusFactor: 0.72 },
      { value: 'Ready', unit: 'SPEAKERS', angle: 1.45, radiusFactor: 0.65 },
      { value: micActive ? 'Live' : 'Mic Check', unit: 'MICROPHONE', angle: -1.55, radiusFactor: 0.64 },
      { value: navigator.onLine ? (nav.connection?.effectiveType?.toUpperCase() || 'ONLINE') : 'OFFLINE', unit: 'INTERNET', angle: 3.05, radiusFactor: 0.78 },
    ];
  }, [micActive]);

  useEffect(() => {
    try {
      localStorage.setItem('vayu_ob_step', String(step));
    } catch {
      // Ignore storage error.
    }

    if (step === 1) {
      setIntroBeat(0);
      onLayoutChange('dot');
      const t1 = window.setTimeout(() => {
        onLayoutChange('spiral');
        setIntroBeat(1);
      }, 650);
      const t2 = window.setTimeout(() => setIntroBeat(2), 2000);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    if (step === 3) {
      onLayoutChange('scan');
      onScanCallouts(hardwareCallouts);
      return;
    }
    onScanCallouts([]);
    if (step >= 4 && step <= 8) {
      onLayoutChange('calibration');
      if (step >= 5) {
        const idx = step - 5;
        const item = CALIB_LABELS[idx];
        if (item) setCalibDone((prev) => ({ ...prev, [item.id]: true }));
      }
      return;
    }
    if (step === 9) {
      onLayoutChange('orbital');
      return;
    }
    if (step === 10) {
      onLayoutChange('name');
      onNamePreview(ownerName || 'DOST');
      return;
    }
    onLayoutChange('spiral');
  }, [step, hardwareCallouts, onLayoutChange, onScanCallouts, onNamePreview, ownerName]);

  useEffect(() => {
    if (step === 11 && hoveredPersonaId) {
      const p = personas.find((x) => x.id === hoveredPersonaId);
      if (p) {
        onAccentPreview(p.theme.accent, p.theme.secondary);
        return;
      }
    }
    onAccentPreview(null, null);
  }, [step, hoveredPersonaId, personas, onAccentPreview]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  // Gold-outlined amoeba blob for Step 9 (Voice Lock Enrollment)
  useEffect(() => {
    if (step !== 9) return;
    const canvas = amoebaCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let t = 0;
    const render = () => {
      t += 0.04;
      const W = canvas.width;
      const H = canvas.height;
      const cx = W / 2;
      const cy = H / 2;
      const rms = rmsRef.current;
      ctx.clearRect(0, 0, W, H);
      ctx.beginPath();
      const pts = 72;
      for (let i = 0; i <= pts; i++) {
        const a = (Math.PI * 2 * i) / pts;
        const wobble =
          Math.sin(a * 3 + t * 1.8) * (7 + rms * 28) +
          Math.cos(a * 5 - t * 2.4) * (4 + rms * 18);
        const r = 64 + wobble + rms * 26;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      const fill = ctx.createRadialGradient(cx, cy, 8, cx, cy, 100);
      fill.addColorStop(0, 'rgba(255,194,71,0.22)');
      fill.addColorStop(1, 'rgba(255,194,71,0.02)');
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = '#ffc247';
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(255,194,71,0.55)';
      ctx.shadowBlur = 16;
      ctx.stroke();
      ctx.shadowBlur = 0;
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [step]);

  // Real microphone enrollment with echoCancellation: false
  const runRealVoiceSample = async () => {
    if (enrolling) return;
    setEnrolling(true);
    setEnrollStatus('Mic khul raha hai (echoCancellation: false)…');
    try {
      const stream =
        streamRef.current ||
        (await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        }));
      streamRef.current = stream;
      const ctx = audioCtxRef.current || new AudioContext();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      src.connect(analyser);
      setMicActive(true);

      const chunks: Float32Array[] = [];
      const buf = new Float32Array(analyser.fftSize);
      const started = performance.now();
      setEnrollStatus(`Bolo "Hey ${assistantName}"… (${wakeHits + 1}/3)`);

      await new Promise<void>((resolve) => {
        const tick = () => {
          analyser.getFloatTimeDomainData(buf);
          chunks.push(new Float32Array(buf));
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          rmsRef.current = Math.min(1, rms * 5);
          const db = rms > 1e-5 ? Math.max(-60, Math.round(20 * Math.log10(rms))) : -60;
          setMicDb(db);
          if (performance.now() - started >= 1800) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(totalLen);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.length;
      }

      const check = validateVoiceSample(merged);
      if (!check.ok) {
        setEnrollStatus(`Reject: ${check.reason}. Dobara bolo.`);
      } else {
        const nextHits = Math.min(3, wakeHits + 1);
        setWakeHits(nextHits);
        setEnrollStatus(`Sample ${nextHits}/3 accepted (RMS ${check.rms.toFixed(3)}).`);
        if (nextHits >= 3) {
          setEnrollStatus('3/3 samples valid! (Windows .exe saves DPAPI embedding.)');
        }
      }
    } catch {
      setEnrollStatus('Mic permission denied ya hardware unavailable.');
    } finally {
      setEnrolling(false);
    }
  };

  const captureVoiceName = () => {
    const win = window as Window & {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((evt: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((evt: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SR) {
      setEnrollStatus('Speech API unavailable — Windows .exe me local Whisper chalega.');
      return;
    }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setVoiceListening(true);
    rec.onresult = (evt) => {
      const txt = evt.results[evt.results.length - 1]?.[0]?.transcript?.trim() || '';
      if (txt) {
        const cleaned = txt.replace(/my name is|mera naam|main|hoon/gi, '').trim() || txt;
        setOwnerName(cleaned);
        onNamePreview(cleaned);
      }
    };
    rec.onerror = () => setVoiceListening(false);
    rec.onend = () => setVoiceListening(false);
    rec.start();
    recognitionRef.current = rec;
  };

  const next = () => setStep((s) => Math.min(TOTAL_STEPS, s + 1));
  const back = () => setStep((s) => Math.max(1, s - 1));

  const isCalibrationOverlay = step >= 5 && step <= 8;
  const activeCalibIndex = Math.max(0, Math.min(3, step - 5));
  const activeCalib = CALIB_LABELS[activeCalibIndex];

  const handleConfirmPersona = () => {
    onSelectPersona(chosenPersona, true);
    onLayoutChange('burst');
    onBurst();
    const who = ownerName.trim() || (language === 'hinglish' ? 'dost' : 'friend');
    speakLine(
      language === 'hinglish'
        ? `Theek hai, ${who}. Ab main ${chosenPersona.name} hoon.`
        : `Alright, ${who}. I am ${chosenPersona.name} now.`,
    );
    window.setTimeout(() => setStep(12), 900);
  };

  const renderBrainCard = (
    provider: BrainProvider,
    title: string,
    isCli: boolean,
  ) => {
    const st = brainStates[provider];
    const chip = formatStatusChip(st);
    const val = provider === 'gemini' ? geminiKey : claudeKey;
    const isVisible = provider === 'gemini' ? showGeminiKey : showClaudeKey;

    return (
      <div
        key={provider}
        className="office-glass p-4 flex flex-col gap-2.5 text-left"
        style={{ borderColor: st.state === 'connected' ? 'rgba(31,209,178,0.55)' : `${accent}55` }}
      >
        <div className="flex items-center justify-between gap-2">
          <strong className="text-sm font-bold text-[#e6f0ff]">{title}</strong>
          <span className={chip.cls} title={chip.text}>
            {chip.text}
          </span>
        </div>

        {!isCli ? (
          <div className="flex items-center gap-1.5">
            <input
              type={isVisible ? 'text' : 'password'}
              value={val}
              onChange={(e) => {
                if (provider === 'gemini') onChangeGeminiKey(e.target.value);
                else onChangeClaudeKey(e.target.value);
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text').trim();
                if (pasted) {
                  window.setTimeout(() => onConnectProvider(provider, pasted), 50);
                }
              }}
              placeholder={`Paste ${title} key`}
              className="flex-1 min-w-0 rounded-[8px] bg-[#04070f] border border-[#17325a] px-3 py-1.5 text-xs text-[#e6f0ff]"
            />
            <button
              type="button"
              aria-label={`Toggle ${title} key visibility`}
              onClick={() => {
                if (provider === 'gemini') setShowGeminiKey((v) => !v);
                else setShowClaudeKey((v) => !v);
              }}
              className="p-1.5 rounded-[8px] border border-[#17325a] text-[#9cb8df] hover:text-white cursor-pointer"
            >
              {isVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-[#8da9d4] leading-snug">
            Uses your local <code className="text-[#ffc247]">claude</code> CLI login via{' '}
            <code>claude -p &quot;ok&quot;</code> inside Windows .exe.
          </p>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            disabled={st.state === 'connecting'}
            onClick={() => onConnectProvider(provider, isCli ? '' : val)}
            className="gold-btn"
          >
            {st.state === 'connecting' ? 'Connecting…' : st.state === 'failed' ? 'Retry' : 'Connect'}
          </button>
          <span className="text-[10.5px] text-[#7fa3d4] truncate">
            {st.checkedAt ? `Last checked ${st.checkedAt}` : 'Not checked yet'}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-between pointer-events-none select-none">
      {/* FIXED CHROME: Top-left Hinglish|English pill · Top-right Speaker & X (40%) */}
      {!isCalibrationOverlay ? (
        <div className="flex items-center justify-between px-6 pt-5 pointer-events-auto">
          <div
            className="inline-flex items-center p-0.5 rounded-full bg-[#0a1628]/85 border backdrop-blur-md text-xs font-semibold"
            style={{ borderColor: `${accent}66` }}
          >
            <button
              type="button"
              onClick={() => onToggleLanguage('hinglish')}
              className="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
              style={{
                backgroundColor: language === 'hinglish' ? accent : 'transparent',
                color: language === 'hinglish' ? '#04070f' : '#cbd5e1',
              }}
            >
              Hinglish
            </button>
            <button
              type="button"
              onClick={() => onToggleLanguage('en')}
              className="px-3.5 py-1 rounded-full transition-colors cursor-pointer"
              style={{
                backgroundColor: language === 'en' ? accent : 'transparent',
                color: language === 'en' ? '#04070f' : '#cbd5e1',
              }}
            >
              English
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMutedAudio((m) => !m)}
              aria-label="Toggle voice output"
              className="p-2 text-[#e6f0ff] opacity-40 hover:opacity-100 transition-opacity cursor-pointer"
            >
              {mutedAudio ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onSkipToApp}
              aria-label="Skip setup"
              className="p-2 text-[#e6f0ff] opacity-40 hover:opacity-100 transition-opacity cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="relative flex items-start justify-between px-6 pt-5 pointer-events-auto">
          <div className="w-32" />
          <button
            type="button"
            onClick={() => setStep(9)}
            className="px-5 py-1.5 rounded-full bg-[#0a1628]/88 border border-white/20 backdrop-blur-md text-xs font-semibold tracking-wider text-[#e6f0ff] inline-flex items-center gap-2 cursor-pointer"
          >
            <span className="w-2 h-2 rounded-full bg-[#ef3b3b] shadow-[0_0_8px_#ef3b3b]" />
            Rok do
          </button>
          <div className="flex flex-col items-end gap-2.5">
            <div className="px-3 py-1 rounded-full bg-[#0a1628]/80 border border-white/15 text-[11px] font-semibold tracking-wider text-[#b9d2f5]">
              {window.screen.width} × {window.screen.height}
            </div>
            <div className="w-56 office-glass p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold tracking-wider text-[#ffc247]">
                <span>Calibration {activeCalibIndex + 1}/4</span>
                <span className="text-[#8da9d4]">Preview</span>
              </div>
              <div className="space-y-1.5">
                {CALIB_LABELS.slice(0, 4).map((item, idx) => {
                  const isDone = Boolean(calibDone[item.id]);
                  const isCurrent = idx === activeCalibIndex;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between text-xs"
                      style={{ color: isCurrent ? '#e6f0ff' : isDone ? '#8da9d4' : '#4a648a' }}
                    >
                      <span className="font-medium">
                        {language === 'hinglish' ? item.hi : item.en}
                      </span>
                      <span
                        className="w-4 h-4 rounded-full border flex items-center justify-center"
                        style={{
                          borderColor: isDone ? '#1fd1b2' : isCurrent ? '#ffc247' : '#24416b',
                          backgroundColor: isDone ? 'rgba(31,209,178,0.18)' : 'transparent',
                        }}
                      >
                        {isDone && <Check className="w-2.5 h-2.5 text-[#1fd1b2]" />}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CENTER STAGE CONTENT */}
      <div
        key={step}
        className="vayu-step-enter flex-1 flex flex-col items-center justify-end pb-8 px-6 pointer-events-auto"
      >
        {step === 1 && (
          <div className="flex flex-col items-center gap-6 mb-6">
            <WordSubtitle
              text={
                introBeat < 2
                  ? language === 'hinglish'
                    ? ONBOARDING_NARRATION[0].hi
                    : ONBOARDING_NARRATION[0].en
                  : language === 'hinglish'
                    ? 'पहले ज़रा देख लूँ, कहाँ आ गई हूँ।'
                    : `I am ${assistantName}. Let me look around first.`
              }
              accentHex={accent}
              highlightNames={[assistantName, 'Vayu']}
            />
            <button
              type="button"
              onClick={next}
              className="px-7 py-2 rounded-full text-sm font-semibold tracking-wider text-[#04070f] cursor-pointer transition-transform hover:scale-105"
              style={{ backgroundColor: accent, boxShadow: `0 0 24px ${accent}88` }}
            >
              {language === 'hinglish' ? 'Chalo shuru karein' : 'Begin'}
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="w-full max-w-xl flex flex-col items-center gap-5 mb-4">
            <div className="w-full office-glass p-5 text-center space-y-2">
              <div className="flex items-center justify-center gap-2 text-sm font-bold text-[#e6f0ff]">
                <ShieldCheck className="w-4 h-4 text-[#ffc247]" />
                Give full system access? I will only act when you tell me.
              </div>
              <p className="text-xs text-[#9cb8df]">
                {language === 'hinglish'
                  ? 'Windows .exe me ek baar UAC prompt aayega aur idle elevated helper chalega. Kabhi bhi "access band karo" bolke band kar sakte ho.'
                  : 'Starts an idle elevated helper via Windows UAC once inside the desktop .exe. Revoke anytime.'}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setFullAccessChoice('granted');
                  next();
                }}
                className="gold-btn px-6 py-2"
              >
                {fullAccessChoice === 'granted' ? 'Granted (in .exe)' : 'Grant'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFullAccessChoice('later');
                  next();
                }}
                className="px-6 py-2 rounded-full text-xs font-semibold border border-white/20 text-[#cbd5e1] bg-[#0a1628]/75 cursor-pointer"
              >
                Not now
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="flex flex-col items-center gap-5 mb-4">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? ONBOARDING_NARRATION[1].hi : ONBOARDING_NARRATION[1].en}
              accentHex={accent}
            />
            <button
              type="button"
              onClick={next}
              className="px-7 py-2 rounded-full text-sm font-semibold border border-[#ffc247]/70 text-[#ffc247] bg-[#0a1628]/70 hover:bg-[#ffc247]/15 cursor-pointer"
            >
              {language === 'hinglish' ? 'Aage chalo' : 'Continue'}
            </button>
          </div>
        )}

        {step === 4 && (
          <div className="flex flex-col items-center gap-5 mb-6">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? ONBOARDING_NARRATION[2].hi : ONBOARDING_NARRATION[2].en}
              accentHex={accent}
            />
            <button
              type="button"
              onClick={next}
              className="px-7 py-2 rounded-full text-sm font-semibold text-[#04070f] cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              {language === 'hinglish' ? 'Calibration shuru' : 'Start Calibration'}
            </button>
          </div>
        )}

        {isCalibrationOverlay && activeCalib && (
          <div className="w-full flex flex-col items-center gap-4 mb-2 relative">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? activeCalib.descHi : activeCalib.descEn}
              accentHex={accent}
            />
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={back}
                className="px-4 py-1.5 rounded-full text-xs border border-white/20 text-[#cbd5e1] bg-[#0a1628]/70 cursor-pointer"
              >
                {language === 'hinglish' ? 'Peeche' : 'Back'}
              </button>
              <button
                type="button"
                onClick={next}
                className="px-6 py-1.5 rounded-full text-xs font-semibold text-[#04070f] cursor-pointer"
                style={{ backgroundColor: accent }}
              >
                {activeCalibIndex < 3
                  ? language === 'hinglish'
                    ? 'Agla test'
                    : 'Next check'
                  : language === 'hinglish'
                    ? 'Aage chalo'
                    : 'Continue'}
              </button>
            </div>
          </div>
        )}

        {step === 9 && (
          <div className="flex flex-col items-center gap-3.5 mb-2">
            <canvas ref={amoebaCanvasRef} width={220} height={180} className="block" />
            <div className="flex items-center gap-3">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-3 h-3 rounded-full border border-[#ffc247] transition-all"
                  style={{
                    backgroundColor: i < wakeHits ? '#ffc247' : 'transparent',
                    boxShadow: i < wakeHits ? '0 0 12px rgba(255,194,71,0.8)' : undefined,
                  }}
                />
              ))}
              <span className="text-xs font-semibold text-[#ffc247] ml-2">{micDb} dB</span>
            </div>
            <WordSubtitle
              glassPill
              text={
                wakeHits >= 3
                  ? language === 'hinglish'
                    ? ONBOARDING_NARRATION[9].hi
                    : ONBOARDING_NARRATION[9].en
                  : language === 'hinglish'
                    ? ONBOARDING_NARRATION[7].hi
                    : ONBOARDING_NARRATION[7].en
              }
              accentHex={accent}
              goldName={assistantName}
            />
            <p className="text-[11px] text-[#9cb8df]">
              {enrollStatus || `${language === 'hinglish' ? ONBOARDING_NARRATION[8].hi : ONBOARDING_NARRATION[8].en} · echoCancellation: false`}
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={enrolling}
                onClick={runRealVoiceSample}
                className="gold-btn px-5 py-2 inline-flex items-center gap-2"
              >
                <Mic className="w-3.5 h-3.5" />
                {enrolling ? 'Recording…' : wakeHits < 3 ? `Record sample (${wakeHits}/3)` : 'Record again'}
              </button>
              <button
                type="button"
                onClick={next}
                className="px-5 py-2 rounded-full text-xs border border-white/25 text-[#cbd5e1] cursor-pointer"
              >
                {wakeHits >= 3 ? 'Aage chalo' : 'Abhi nahi'}
              </button>
            </div>
          </div>
        )}

        {step === 10 && (
          <div className="flex flex-col items-center gap-4 mb-2">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? ONBOARDING_NARRATION[10].hi : ONBOARDING_NARRATION[10].en}
              accentHex={accent}
              goldName={ownerName}
            />
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={captureVoiceName}
                className="gold-btn px-5 py-2 inline-flex items-center gap-2"
              >
                <Mic className="w-4 h-4" />
                {voiceListening ? 'Sun rahi hoon...' : 'Apna naam bolo'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const finalName = ownerName.trim() || 'Boss';
                  setOwnerName(finalName);
                  try {
                    localStorage.setItem('vayu_owner_name', finalName);
                  } catch {
                    // Ignore storage error.
                  }
                  speakLine(language === 'hinglish' ? NAME_CAPTURED_LINE_HI : NAME_CAPTURED_LINE_EN);
                  onNamePreview(finalName);
                  next();
                }}
                className="px-6 py-2 rounded-full text-sm font-semibold border border-white/20 text-[#e6f0ff] bg-[#0a1628]/75 cursor-pointer"
              >
                {language === 'hinglish' ? 'Naam pakka' : 'Confirm name'}
              </button>
            </div>
            {ownerName && (
              <p className="text-xs font-semibold text-[#ffc247]">
                {language === 'hinglish' ? NAME_CAPTURED_LINE_HI : NAME_CAPTURED_LINE_EN} ({ownerName})
              </p>
            )}
          </div>
        )}

        {step === 11 && (
          <div className="w-full max-w-5xl flex flex-col items-center gap-7 mb-4">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? ONBOARDING_NARRATION[11].hi : ONBOARDING_NARRATION[11].en}
              accentHex={accent}
            />
            <div className="flex flex-wrap items-start justify-center gap-7 md:gap-12">
              {personas.map((p) => {
                const isHovered = hoveredPersonaId === p.id;
                const isSelected = chosenPersona.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onMouseEnter={() => {
                      setHoveredPersonaId(p.id);
                      speakLine(p.sample_lines[0] || p.sample_line);
                    }}
                    onMouseLeave={() => setHoveredPersonaId(null)}
                    onClick={() => {
                      setChosenPersona(p);
                      onSelectPersona(p, false);
                      speakLine(p.sample_lines[0] || p.sample_line);
                    }}
                    className="flex flex-col items-center gap-3 group cursor-pointer focus:outline-none"
                  >
                    <div
                      className="relative flex items-center justify-center rounded-full transition-transform duration-300 will-change-transform"
                      style={{
                        width: 97,
                        height: 97,
                        transform: isHovered ? 'scale(1.16)' : isSelected ? 'scale(1.08)' : 'scale(1)',
                        background: `radial-gradient(circle at 32% 30%, #ffffffdd 0%, ${p.theme.secondary} 28%, ${p.theme.accent} 62%, #04070f 100%)`,
                        border: isHovered || isSelected ? `2px solid ${p.theme.accent}` : `1px solid ${p.theme.accent}66`,
                        boxShadow:
                          isHovered || isSelected
                            ? `0 0 32px ${p.theme.accent}aa`
                            : `0 0 18px ${p.theme.accent}44`,
                      }}
                    />
                    <div className="text-center">
                      <div
                        className="text-base font-bold tracking-wide"
                        style={{ color: isHovered || isSelected ? p.theme.accent : '#e6f0ff' }}
                      >
                        {p.name}
                      </div>
                      <div className="text-xs text-[#9cb8df] whitespace-pre-line leading-tight mt-0.5">
                        {p.tagline}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={handleConfirmPersona}
              className="px-8 py-2.5 rounded-full text-sm font-bold tracking-wider text-[#04070f] cursor-pointer transition-transform hover:scale-105"
              style={{
                backgroundColor: chosenPersona.theme.accent,
                boxShadow: `0 0 28px ${chosenPersona.theme.accent}aa`,
              }}
            >
              {chosenPersona.name} pakki
            </button>
          </div>
        )}

        {step === 12 && (
          <div className="w-full max-w-5xl flex flex-col items-center gap-5 mb-2">
            <WordSubtitle
              glassPill
              text={language === 'hinglish' ? ONBOARDING_NARRATION[12].hi : ONBOARDING_NARRATION[12].en}
              accentHex={accent}
            />
            <div className="w-full grid grid-cols-1 md:grid-cols-3 gap-4">
              {renderBrainCard('gemini', 'Gemini API', false)}
              {renderBrainCard('claude', 'Claude API', false)}
              {renderBrainCard('claude_code', 'Claude Code', true)}
            </div>
            <p className="text-[11px] text-[#7fa3d4] text-center max-w-2xl">
              Real list-models discovery &amp; tiny generate check — zero hardcoded fake statuses. Windows .exe encrypts keys with DPAPI (safeStorage).
            </p>
            <button
              type="button"
              onClick={next}
              className="px-7 py-2 rounded-full text-sm font-semibold text-[#04070f] cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              {language === 'hinglish' ? 'Aage chalo' : 'Continue'}
            </button>
          </div>
        )}

        {step === 13 && (
          <div className="w-full max-w-4xl flex flex-col items-center gap-5 mb-2">
            <WordSubtitle
              text={
                language === 'hinglish'
                  ? 'Apni duniya jodo.'
                  : 'Connect your world.'
              }
              accentHex={accent}
            />
            <div className="w-full grid grid-cols-2 md:grid-cols-4 gap-3.5">
              {[
                { id: 'gmail', label: 'Gmail', icon: Mail },
                { id: 'youtube', label: 'Mera YouTube', icon: Youtube },
                { id: 'google', label: 'Google Search', icon: Globe },
                { id: 'signature', label: 'Mera Signature', icon: PenTool },
              ].map((svc) => {
                const Icon = svc.icon;
                return (
                  <div
                    key={svc.id}
                    className="rounded-[10px] p-4 bg-[#0a1628]/65 backdrop-blur-md flex flex-col items-center gap-2.5"
                    style={{ border: `1px solid ${accent}77` }}
                  >
                    <Icon className="w-6 h-6" style={{ color: accent }} />
                    <span className="text-sm font-semibold text-[#e6f0ff]">{svc.label}</span>
                    <span className="status-chip">Not connected</span>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={next}
              className="px-7 py-2 rounded-full text-sm font-semibold text-[#04070f] cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              {language === 'hinglish' ? 'Aage chalo' : 'Continue'}
            </button>
          </div>
        )}

        {step === 14 && (
          <div className="w-full max-w-2xl flex flex-col items-center gap-4 mb-2">
            <WordSubtitle
              text={
                language === 'hinglish'
                  ? 'Sab taiyaar hai.'
                  : 'Everything is ready.'
              }
              accentHex={accent}
            />
            <div className="w-full office-glass p-4 space-y-3 text-xs">
              <div className="space-y-1.5">
                <label className="flex items-start gap-2 cursor-pointer font-semibold text-[#e6f0ff]">
                  <input
                    type="checkbox"
                    checked={habitEnabled}
                    onChange={(e) => onToggleHabitEnabled(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Main tumhare PC use karne ke tareeke se seekhun? (Default OFF)</span>
                </label>
                <p className="text-[11px] text-[#8da9d4] leading-relaxed pl-5">
                  Sirf app focus time, task category, routines aur domain record hota hai (local encrypted SQLite). Keystrokes, screen contents, private titles, messages, passwords, clipboard ya full URLs kabhi record NAHI hote.
                </p>
              </div>
              <label className="flex items-center gap-2 border-t border-[#17325a] pt-3 cursor-pointer text-[#cbd5e1]">
                <input
                  type="checkbox"
                  checked={startWithWin}
                  onChange={(e) => setStartWithWin(e.target.checked)}
                />
                <span>Start {assistantName} with Windows</span>
              </label>
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem('vayu_ob_done', '1');
                  localStorage.setItem('vayu_ob_step', String(TOTAL_STEPS));
                  if (ownerName.trim()) localStorage.setItem('vayu_owner_name', ownerName.trim());
                } catch {
                  // Ignore storage error.
                }
                onComplete(ownerName.trim());
              }}
              className="px-8 py-2.5 rounded-full text-sm font-bold tracking-wider text-[#04070f] cursor-pointer"
              style={{ backgroundColor: accent, boxShadow: `0 0 28px ${accent}aa` }}
            >
              {language === 'hinglish' ? 'Space Mode kholo' : 'Enter Space Mode'}
            </button>
          </div>
        )}
      </div>

      {/* BOTTOM-CENTER 14 PROGRESS DOTS (5px, past #2f6fd0, active gold #ffc247 larger, 24px spacing) */}
      <div className="pb-5 flex items-center justify-center pointer-events-auto" style={{ gap: 24 }}>
        {Array.from({ length: TOTAL_STEPS }, (_, idx) => {
          const n = idx + 1;
          const active = n === step;
          const past = n < step;
          return (
            <button
              key={n}
              type="button"
              aria-label={`Onboarding step ${n}`}
              onClick={() => setStep(n)}
              className="rounded-full transition-all cursor-pointer"
              style={{
                width: active ? 9 : 5,
                height: active ? 9 : 5,
                backgroundColor: active ? '#ffc247' : past ? '#2f6fd0' : '#0f1f38',
                boxShadow: active ? '0 0 12px rgba(255,194,71,0.9)' : undefined,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
