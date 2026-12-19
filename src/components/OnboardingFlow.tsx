import { useEffect, useRef, useState } from 'react';
import { Check, Mic, ShieldCheck } from 'lucide-react';
import type { PersonaConfig } from '../utils/personas';

interface OnboardingFlowProps {
  personas: PersonaConfig[];
  activePersona: PersonaConfig;
  language: 'hinglish' | 'en';
  onToggleLanguage: () => void;
  onSelectPersona: (p: PersonaConfig) => void;
  onComplete: (ownerName: string) => void;
}

const TOTAL_STEPS = 13;

interface BrowserHardware {
  cores: string;
  ram: string;
  gpu: string;
  screen: string;
}

function detectBrowserHardware(): BrowserHardware {
  let gpu = 'Unavailable in this browser';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl && 'getExtension' in gl) {
      const ext = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        gpu = String((gl as WebGLRenderingContext).getParameter(ext.UNMASKED_RENDERER_WEBGL));
      }
    }
  } catch {
    // Keep honest unavailable label.
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    cores: navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} logical cores` : 'Unavailable',
    ram: nav.deviceMemory ? `${nav.deviceMemory} GB (reported by browser)` : 'Unavailable in this browser',
    gpu,
    screen: `${window.screen.width}×${window.screen.height} @ ${window.devicePixelRatio || 1}x DPR`,
  };
}

export function OnboardingFlow({
  personas,
  activePersona,
  language,
  onToggleLanguage,
  onSelectPersona,
  onComplete,
}: OnboardingFlowProps) {
  const [step, setStep] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('vayu_ob_step') || '1');
      return saved >= 1 && saved <= TOTAL_STEPS ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [hw] = useState<BrowserHardware>(() => detectBrowserHardware());
  const [micDb, setMicDb] = useState<number | null>(null);
  const [micNote, setMicNote] = useState('');
  const [wakeHits, setWakeHits] = useState(0);
  const [ownerName, setOwnerName] = useState<string>(() => {
    try {
      return localStorage.getItem('vayu_owner_name') || '';
    } catch {
      return '';
    }
  });
  const [listeningName, setListeningName] = useState(false);
  const [geminiKey, setGeminiKey] = useState<string>(() => {
    try {
      return localStorage.getItem('vayu_preview_gemini_key') || '';
    } catch {
      return '';
    }
  });
  const [claudeKey, setClaudeKey] = useState<string>(() => {
    try {
      return localStorage.getItem('vayu_preview_claude_key') || '';
    } catch {
      return '';
    }
  });
  const [brainMsg, setBrainMsg] = useState('');
  const [toolCount, setToolCount] = useState(0);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('vayu_ob_step', String(step));
    } catch {
      // Ignore storage failures.
    }
  }, [step]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (step !== 3) return;
    // Count only capabilities actually verifiable in this browser environment.
    const realBrowserTools = [
      Boolean(navigator.mediaDevices?.getUserMedia),
      Boolean(window.AudioContext),
      Boolean(window.screen?.width),
      Boolean(navigator.hardwareConcurrency),
      Boolean(typeof localStorage !== 'undefined'),
    ].filter(Boolean).length;
    setToolCount(0);
    let cur = 0;
    const t = window.setInterval(() => {
      cur += 1;
      setToolCount(Math.min(cur, realBrowserTools));
      if (cur >= realBrowserTools) window.clearInterval(t);
    }, 120);
    return () => window.clearInterval(t);
  }, [step]);

  const tr = (hi: string, en: string) => (language === 'en' ? en : hi);
  const accent = activePersona.theme.accent;

  const probeMic = async (recordWake = false) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      src.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      let peak = 0;
      const end = Date.now() + 900;
      while (Date.now() < end) {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        peak = Math.max(peak, Math.sqrt(sum / buf.length));
        await new Promise((r) => setTimeout(r, 60));
      }
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
      const db = peak > 0.0001 ? Math.round(20 * Math.log10(peak)) : -80;
      setMicDb(db);
      if (recordWake) {
        setWakeHits((w) => Math.min(3, w + 1));
        setMicNote(tr(`Sample captured (${db} dB)`, `Sample captured (${db} dB)`));
      } else {
        setMicNote(db < -28 ? 'Kamra shaant hai. Badhiya.' : `Room noise ${db} dB — thoda paas se bolo.`);
      }
    } catch {
      setMicNote('Mic permission unavailable in this browser.');
    }
  };

  const captureNameByVoice = () => {
    const win = window as Window & {
      SpeechRecognition?: new () => { lang: string; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; start: () => void };
      webkitSpeechRecognition?: new () => { lang: string; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; start: () => void };
    };
    const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SR) {
      setMicNote(tr('Is browser me SpeechRecognition nahi hai — skip kar sakte ho.', 'SpeechRecognition unavailable in this browser — you can skip.'));
      return;
    }
    setListeningName(true);
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.onresult = (evt) => {
      const heard = evt.results?.[0]?.[0]?.transcript?.trim() || '';
      if (heard) {
        setOwnerName(heard);
        try {
          localStorage.setItem('vayu_owner_name', heard);
        } catch {
          // Ignore storage error.
        }
      }
    };
    rec.onend = () => setListeningName(false);
    rec.start();
  };

  const finish = () => {
    try {
      localStorage.setItem('vayu_ob_done', '1');
      localStorage.setItem('vayu_ob_step', '13');
    } catch {
      // Ignore storage error.
    }
    onComplete(ownerName);
  };

  const next = () => (step >= TOTAL_STEPS ? finish() : setStep((s) => s + 1));

  const subtitleByStep: Record<number, string> = {
    1: tr('Browser environment check ho raha hai.', 'Checking browser environment.'),
    2: tr('Real browser hardware readings (full PC scan installed app me chalega).', 'Real browser hardware readings (full scan runs in the installed app).'),
    3: tr('Sirf real browser-verifiable checks count kiye hain.', 'Counting only capabilities verifiable in this browser.'),
    4: tr('Yeh step installed app me chalega.', 'This step runs in the installed Windows app.'),
    5: tr('Awaaz, Kaan aur Roshni live test karo.', 'Test audio, microphone, and display live.'),
    6: tr('Mic check karo aur 3 baar wake word bolo.', 'Check room noise and say the wake word 3 times.'),
    7: tr('Main tumhe kya bulaun? (Voice se batao)', 'What should I call you? (Voice only)'),
    8: tr('Apna persona orb chuno — galaxy rang badlega.', 'Choose a persona orb — the galaxy recolours live.'),
    9: tr('Brain keys browser preview me localStorage me rahengi; .exe me Windows DPAPI.', 'Keys save in localStorage here; Windows DPAPI in the .exe.'),
    10: tr('Jo chaho; baaki baad me bhi.', 'Connect what you want; skip the rest for later.'),
    11: tr('Yeh step installed app me chalega (UAC helper).', 'This step runs in the installed app (UAC helper).'),
    12: tr('Default OFF hai — jab tak tum haan nahi kahoge, kuch record nahi hoga.', 'Default OFF — nothing is recorded until you say yes.'),
    13: tr('Yeh step installed app me chalega (Windows startup).', 'This step runs in the installed app (Windows startup).'),
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-black/85 backdrop-blur-md px-4 py-6">
      <div className="w-full max-w-2xl rounded-2xl border border-white/15 bg-[#080a0f]/95 p-6 shadow-2xl flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onToggleLanguage}
            className="px-2.5 py-1 text-[11px] rounded border border-white/15 text-zinc-300 hover:border-white/40 cursor-pointer"
          >
            {language === 'en' ? 'EN' : 'HI/EN'}
          </button>
          <span className="text-[11px] uppercase tracking-[0.22em]" style={{ color: accent }}>
            Setup {step}/{TOTAL_STEPS}
          </span>
          <button
            type="button"
            onClick={finish}
            className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
          >
            Skip to main
          </button>
        </div>

        {/* Step Content */}
        {step === 1 && (
          <div className="space-y-2">
            <h1 className="text-xl font-semibold">OS &amp; Browser Preview Check</h1>
            <p className="text-xs text-zinc-400">
              Running in browser preview mode. In the installed Windows `.exe`, Windows versions older than 10 are politely blocked on launch.
            </p>
            <div className="rounded-lg border border-white/10 bg-black/60 p-3 text-xs text-zinc-300">
              User Agent: {navigator.userAgent}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-2.5">
            <h1 className="text-xl font-semibold">Hardware Scan (Browser APIs)</h1>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-white/10 bg-black/60 p-3">
                <div className="text-zinc-500">CPU Threads</div>
                <div className="text-zinc-100 mt-0.5">{hw.cores}</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3">
                <div className="text-zinc-500">Memory</div>
                <div className="text-zinc-100 mt-0.5">{hw.ram}</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3 sm:col-span-2">
                <div className="text-zinc-500">WebGL GPU Renderer</div>
                <div className="text-zinc-100 mt-0.5 break-words">{hw.gpu}</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3 sm:col-span-2">
                <div className="text-zinc-500">Screen</div>
                <div className="text-zinc-100 mt-0.5">{hw.screen}</div>
              </div>
            </div>
            <p className="text-xs text-amber-300/90">
              Yeh step installed app me chalega: registry installed apps, Downloads/Desktop scan, disks, and Windows Settings &gt; Installed apps.
            </p>
          </div>
        )}

        {step === 3 && (
          <div className="text-center py-4 space-y-2">
            <h1 className="text-xl font-semibold">Verified Browser Capabilities</h1>
            <div className="text-5xl font-bold" style={{ color: accent }}>
              {toolCount}
            </div>
            <p className="text-xs text-zinc-400">Full PC tools (48+ including pywinauto, pycaw &amp; WMI brightness) run inside the Windows .exe.</p>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-2 text-center py-4">
            <h1 className="text-xl font-semibold">App Wheel</h1>
            <p className="text-sm text-amber-300/90">Yeh step installed app me chalega</p>
            <p className="text-xs text-zinc-400">In Windows, detected registry apps appear in a circular wheel and launch by voice.</p>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">Calibration</h1>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-white/10 bg-black/60 p-3">Haath (apps) · Yeh step installed app me chalega</div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3">Aankhen (files) · Yeh step installed app me chalega</div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3">Roshni (display) · {hw.screen}</div>
              <button
                type="button"
                onClick={() => probeMic(false)}
                className="rounded-lg border border-white/20 bg-black/60 p-3 text-left hover:border-white/50 cursor-pointer"
              >
                Kaan (mic dB test) {micDb !== null ? `· ${micDb} dB` : '· Tap to probe'}
              </button>
            </div>
            {micNote && <p className="text-xs" style={{ color: accent }}>{micNote}</p>}
          </div>
        )}

        {step === 6 && (
          <div className="space-y-3 text-center">
            <h1 className="text-xl font-semibold">Voice Enrollment</h1>
            <p className="text-xs text-zinc-400">Room-noise check + wake word 3 times (speaker embedding encrypts in Windows DPAPI inside the .exe).</p>
            <div className="flex justify-center gap-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="w-10 h-10 rounded-full border flex items-center justify-center text-xs"
                  style={{
                    borderColor: wakeHits >= i ? accent : 'rgba(255,255,255,0.2)',
                    color: wakeHits >= i ? accent : '#71717a',
                  }}
                >
                  {wakeHits >= i ? <Check className="w-4 h-4" /> : i}
                </div>
              ))}
            </div>
            <div className="flex justify-center gap-2">
              <button type="button" onClick={() => probeMic(false)} className="px-3 py-1.5 text-xs rounded border border-white/20 cursor-pointer">
                Check room noise
              </button>
              <button type="button" onClick={() => probeMic(true)} className="px-3 py-1.5 text-xs rounded text-black font-medium cursor-pointer" style={{ backgroundColor: accent }}>
                Record wake sample ({wakeHits}/3)
              </button>
            </div>
            {micNote && <p className="text-xs" style={{ color: accent }}>{micNote}</p>}
          </div>
        )}

        {step === 7 && (
          <div className="space-y-3 text-center py-2">
            <h1 className="text-xl font-semibold">Main tumhe kya bulaun?</h1>
            <div className="text-4xl font-bold text-amber-400 min-h-[48px]">{ownerName || '—'}</div>
            <button
              type="button"
              onClick={captureNameByVoice}
              className="px-4 py-2 rounded-lg text-xs font-medium text-black inline-flex items-center gap-2 cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              <Mic className="w-4 h-4" />
              {listeningName ? 'Listening…' : 'Speak your name (voice only)'}
            </button>
            {micNote && <p className="text-xs text-zinc-400">{micNote}</p>}
          </div>
        )}

        {step === 8 && (
          <div className="space-y-3 text-center">
            <h1 className="text-xl font-semibold">Choose Your Persona</h1>
            <div className="flex flex-wrap justify-center gap-3 py-2">
              {personas.map((p) => {
                const selected = p.id === activePersona.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelectPersona(p)}
                    className="w-24 h-24 rounded-full border-2 text-xs font-semibold transition-transform hover:scale-105 cursor-pointer bg-black/60"
                    style={{
                      borderColor: p.theme.accent,
                      color: p.theme.accent,
                      boxShadow: selected ? `0 0 26px ${p.theme.glow}` : `0 0 10px ${p.theme.accent_soft}`,
                    }}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
            <p className="text-sm text-zinc-200">{activePersona.greeting}</p>
          </div>
        )}

        {step === 9 && (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">Connect Your Brain</h1>
            <p className="text-xs text-zinc-400">
              API key inputs are allowed here only. In the Windows installer, keys are encrypted via Electron safeStorage (DPAPI).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-lg border border-white/10 bg-black/60 p-3 space-y-2">
                <strong className="text-xs">Gemini API Key</strong>
                <input
                  type="password"
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  placeholder="Paste key"
                  className="w-full rounded bg-zinc-950 border border-white/15 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    try {
                      localStorage.setItem('vayu_preview_gemini_key', geminiKey.trim());
                      setBrainMsg('Gemini key saved in localStorage (browser preview).');
                    } catch {
                      setBrainMsg('Storage blocked.');
                    }
                  }}
                  className="px-2.5 py-1 text-[11px] rounded border border-white/20 cursor-pointer"
                >
                  Save
                </button>
              </div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-3 space-y-2">
                <strong className="text-xs">Claude API Key</strong>
                <input
                  type="password"
                  value={claudeKey}
                  onChange={(e) => setClaudeKey(e.target.value)}
                  placeholder="Paste key"
                  className="w-full rounded bg-zinc-950 border border-white/15 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    try {
                      localStorage.setItem('vayu_preview_claude_key', claudeKey.trim());
                      setBrainMsg('Claude key saved in localStorage (browser preview).');
                    } catch {
                      setBrainMsg('Storage blocked.');
                    }
                  }}
                  className="px-2.5 py-1 text-[11px] rounded border border-white/20 cursor-pointer"
                >
                  Save
                </button>
              </div>
            </div>
            {brainMsg && <p className="text-xs" style={{ color: accent }}>{brainMsg}</p>}
          </div>
        )}

        {step === 10 && (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">Connect Your Accounts</h1>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              {['Gmail', 'Calendar', 'YouTube', 'Contacts'].map((acc) => (
                <div key={acc} className="rounded-lg border border-white/10 bg-black/60 p-3">
                  <div className="font-medium">{acc}</div>
                  <div className="text-zinc-500 mt-0.5">Optional · Skip for later</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 11 && (
          <div className="space-y-2 text-center py-4">
            <ShieldCheck className="w-8 h-8 mx-auto" style={{ color: accent }} />
            <h1 className="text-xl font-semibold">Give full system access? I will only act when you tell me.</h1>
            <p className="text-sm text-amber-300/90">Yeh step installed app me chalega</p>
            <p className="text-xs text-zinc-400">Uses a separate UAC-elevated helper over an authenticated local pipe — voice only, revocable with &ldquo;access band karo&rdquo;.</p>
          </div>
        )}

        {step === 12 && (
          <div className="space-y-3 py-2">
            <h1 className="text-xl font-semibold">Main tumhare PC use karne ke tareeke se seekhun?</h1>
            <p className="text-xs text-zinc-400">
              Default <strong className="text-zinc-200">OFF</strong> — sirf tumhare haan kehne par local encrypted SQLite me record hota hai (kabhi upload nahi).
            </p>
            <div className="rounded-lg border border-emerald-500/25 bg-black/60 p-3 text-xs text-zinc-200 space-y-1">
              <div className="text-emerald-400 font-medium">Kya record hoga:</div>
              <p>App launches &amp; focus time, task intent category, repeated app sequences (e.g. Chrome → Teams → Excel), frequent folders/files/websites (sirf domain).</p>
            </div>
            <div className="rounded-lg border border-red-500/25 bg-black/60 p-3 text-xs text-zinc-200 space-y-1">
              <div className="text-red-400 font-medium">Kabhi record NAHI hoga:</div>
              <p>Keystrokes, screen contents, private window titles (messages, emails, banking), passwords, clipboard, full URLs ya search queries. Password managers, banking apps aur incognito windows excluded hain.</p>
            </div>
            <div className="flex justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('vayu_habit_enabled', '0');
                  } catch {
                    // Ignore storage error.
                  }
                  next();
                }}
                className="px-3.5 py-1.5 text-xs rounded-lg border border-white/20 cursor-pointer"
              >
                Nahi (OFF rakho)
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('vayu_habit_enabled', '1');
                  } catch {
                    // Ignore storage error.
                  }
                  next();
                }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-black cursor-pointer"
                style={{ backgroundColor: accent }}
              >
                Haan, local seekho
              </button>
            </div>
          </div>
        )}

        {step === 13 && (
          <div className="space-y-2 text-center py-4">
            <h1 className="text-xl font-semibold">Start With Windows</h1>
            <p className="text-sm text-amber-300/90">Yeh step installed app me chalega</p>
            <p className="text-xs text-zinc-400">Enter the voice-only main screen below.</p>
          </div>
        )}

        <p className="text-center text-xs" style={{ color: accent }}>
          {subtitleByStep[step]}
        </p>

        <div className="flex items-center justify-between pt-2 border-t border-white/10">
          <div className="flex items-center gap-1.5" aria-label="Onboarding progress">
            {Array.from({ length: TOTAL_STEPS }).map((_, idx) => {
              const n = idx + 1;
              return (
                <span
                  key={n}
                  className="w-2 h-2 rounded-full transition-colors"
                  style={{
                    backgroundColor: n === step ? accent : n < step ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.16)',
                  }}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                className="px-3 py-1.5 text-xs rounded-lg border border-white/15 cursor-pointer"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={next}
              className="px-4 py-1.5 text-xs font-medium rounded-lg text-black cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              {step === TOTAL_STEPS ? 'Enter Vayu' : step === 10 ? 'Aage chalo' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
