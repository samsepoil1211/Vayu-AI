import { useEffect, useRef, useState } from 'react';
import {
  Brain,
  Code2,
  Download,
  Lock,
  Mic,
  MicOff,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { GalaxyCanvas } from './components/GalaxyCanvas';
import { OnboardingFlow } from './components/OnboardingFlow';
import { SourceDrawer } from './components/SourceDrawer';
import { VoiceOrb } from './components/VoiceOrb';
import { estimateSpeechDurationMs, estimateWordIndex } from './utils/audioAnalysis';
import { matchPersonaByPhrase, type PersonaConfig } from './utils/personas';
import { APP_CONFIG, PERSONAS, PROJECT_FILES } from './utils/projectFiles';
import { buildZip } from './utils/zip';

type DrawerKind = 'memory' | 'settings' | null;

interface VoiceSession {
  id: string;
  date: string;
  title: string;
  lines: string[];
}

interface AgentTaskCard {
  id: string;
  name: string;
  color: string;
  action: string;
  status: 'planning' | 'working' | 'waiting for me' | 'done' | 'failed';
  progress: number;
  elapsed: string;
}

interface MemoryItem {
  id: string;
  category: string;
  content: string;
  pinned: boolean;
}

interface HabitItem {
  id: string;
  label: string;
  bucket: string;
  count: number;
  confidence: number;
  pinned: boolean;
  muted: boolean;
}

export default function App() {
  const [onboardingDone, setOnboardingDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vayu_ob_done') === '1';
    } catch {
      return false;
    }
  });
  const [language, setLanguage] = useState<'hinglish' | 'en'>(() => {
    try {
      return localStorage.getItem('vayu_lang') === 'en' ? 'en' : 'hinglish';
    } catch {
      return 'hinglish';
    }
  });
  const [ownerName, setOwnerName] = useState<string>(() => {
    try {
      return localStorage.getItem('vayu_owner_name') || '';
    } catch {
      return '';
    }
  });
  const [activePersona, setActivePersona] = useState<PersonaConfig>(
    () => PERSONAS.find((p) => p.id === 'jarvis') ?? PERSONAS[0],
  );
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinStatus, setPinStatus] = useState('');
  const [muted, setMuted] = useState(true);
  const [presence, setPresence] = useState<'listening' | 'thinking' | 'speaking' | 'idle'>('idle');
  const [subtitle, setSubtitle] = useState<string>(() => activePersona.greeting);
  const [activeWordIdx, setActiveWordIdx] = useState<number>(-1);
  const [micAnalyser, setMicAnalyser] = useState<AnalyserNode | null>(null);
  const [energy, setEnergy] = useState(0.12);
  const [burstKey, setBurstKey] = useState(0);
  const [sessions, setSessions] = useState<VoiceSession[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_voice_sessions');
      return raw ? (JSON.parse(raw) as VoiceSession[]) : [];
    } catch {
      return [];
    }
  });
  const [openSession, setOpenSession] = useState<VoiceSession | null>(null);
  const [agents, setAgents] = useState<AgentTaskCard[]>([]);
  const [timeline, setTimeline] = useState<string[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_browser_memories');
      return raw ? (JSON.parse(raw) as MemoryItem[]) : [];
    } catch {
      return [];
    }
  });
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
  const [keyStatus, setKeyStatus] = useState('');
  const [memoryTab, setMemoryTab] = useState<'memories' | 'habits'>('memories');
  const [habitEnabled, setHabitEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vayu_habit_enabled') === '1';
    } catch {
      return false;
    }
  });
  const [habitAutoOpen, setHabitAutoOpen] = useState<boolean>(false);
  const [habitMaxSug, setHabitMaxSug] = useState<number>(2);
  const [habits, setHabits] = useState<HabitItem[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_browser_habits');
      return raw ? (JSON.parse(raw) as HabitItem[]) : [];
    } catch {
      return [];
    }
  });
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const wordTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const accent = activePersona.theme.accent;
  const hasWorkingAgent = agents.some((a) => a.status === 'working' || a.status === 'planning');
  const subtitleWords = subtitle.trim().split(/\s+/).filter(Boolean);

  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { effectiveType?: string };
  };
  const liveSysSummary = [
    navigator.hardwareConcurrency ? `CPU ${navigator.hardwareConcurrency}t` : 'CPU N/A',
    nav.deviceMemory ? `RAM ${nav.deviceMemory}GB` : 'RAM N/A',
    `${window.screen.width}×${window.screen.height}`,
    nav.connection?.effectiveType ? `Net ${nav.connection.effectiveType}` : 'Net N/A',
  ].join(' · ');

  useEffect(() => {
    return () => {
      if (wordTimerRef.current !== null) window.clearInterval(wordTimerRef.current);
      recognitionRef.current?.stop();
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  const stopWordHighlight = () => {
    if (wordTimerRef.current !== null) {
      window.clearInterval(wordTimerRef.current);
      wordTimerRef.current = null;
    }
    setActiveWordIdx(-1);
  };

  const speakSubtitle = (text: string) => {
    stopWordHighlight();
    setSubtitle(text);
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return;
    const duration = estimateSpeechDurationMs(text);
    const started = performance.now();
    setActiveWordIdx(0);
    setPresence('speaking');
    wordTimerRef.current = window.setInterval(() => {
      const elapsed = performance.now() - started;
      const idx = estimateWordIndex(words.length, elapsed, duration);
      setActiveWordIdx(idx);
      if (elapsed >= duration) {
        stopWordHighlight();
        setPresence(micStreamRef.current ? 'listening' : 'idle');
      }
    }, 60);
  };

  const toggleLanguage = () => {
    const next = language === 'en' ? 'hinglish' : 'en';
    setLanguage(next);
    try {
      localStorage.setItem('vayu_lang', next);
    } catch {
      // Ignore storage error.
    }
  };

  const pushTimeline = (entry: string) => {
    setTimeline((prev) => [`${new Date().toLocaleTimeString()} · ${entry}`, ...prev].slice(0, 10));
  };

  const pushSessionLine = (role: string, line: string) => {
    const today = new Date().toISOString().slice(0, 10);
    setSessions((prev) => {
      const next = [...prev];
      if (!next[0] || next[0].date !== today) {
        next.unshift({
          id: `${Date.now()}`,
          date: today,
          title: `${activePersona.name} · ${today}`,
          lines: [`${role}: ${line}`],
        });
      } else {
        next[0] = { ...next[0], lines: [...next[0].lines, `${role}: ${line}`] };
      }
      try {
        localStorage.setItem('vayu_voice_sessions', JSON.stringify(next.slice(0, 20)));
      } catch {
        // Ignore storage error.
      }
      return next.slice(0, 20);
    });
  };

  const switchTo = (persona: PersonaConfig) => {
    setActivePersona(persona);
    setBurstKey((k) => k + 1);
    setEnergy(0.7);
    speakSubtitle(persona.greeting);
    pushSessionLine(persona.name, persona.greeting);
    pushTimeline(`Persona switched → ${persona.name} (${persona.motion_style})`);
  };

  const handleStop = () => {
    stopWordHighlight();
    recognitionRef.current?.stop();
    setBurstKey((k) => k + 1);
    setEnergy(0.06);
    setPresence('idle');
    setAgents([]);
    setSubtitle(language === 'en' ? 'Stopped.' : 'ठीक है, रुक गया।');
    pushTimeline('Rok do triggered');
  };

  const toggleMic = async () => {
    if (!muted) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
      setMicAnalyser(null);
      setMuted(true);
      stopWordHighlight();
      setPresence('idle');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.76;
      src.connect(analyser);
      audioCtxRef.current = ctx;
      setMicAnalyser(analyser);
      setMuted(false);
      setPresence('listening');
      setSubtitle(
        language === 'en'
          ? 'Mic active (voice only). Say "Hey Jarvis", "Hey Friday", "Hey Ultron", "Hey Venom", or "Hey Vayu".'
          : 'Mic active (voice only). Bolo "Hey Jarvis", "Hey Friday", "Hey Ultron", "Hey Venom", ya "Hey Vayu".',
      );
      pushTimeline('Mic enabled (voice only)');

      const win = window as Window & {
        SpeechRecognition?: new () => {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((evt: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
          start: () => void;
          stop: () => void;
        };
        webkitSpeechRecognition?: new () => {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((evt: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
          start: () => void;
          stop: () => void;
        };
      };
      const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (SR) {
        const rec = new SR();
        rec.continuous = true;
        rec.interimResults = false;
        rec.lang = 'en-IN';
        rec.onresult = (evt) => {
          const last = evt.results[evt.results.length - 1];
          const text = last?.[0]?.transcript?.trim() || '';
          if (!text) return;
          pushSessionLine('Owner', text);
          const matched = matchPersonaByPhrase(PERSONAS, text);
          if (matched) {
            switchTo(matched);
            return;
          }
          const low = text.toLowerCase();
          if (low.includes('habit learning band karo') || low.includes('aadat seekhna band karo')) {
            setHabitEnabled(false);
            try { localStorage.setItem('vayu_habit_enabled', '0'); } catch { /* ignore */ }
            speakSubtitle('Habit learning band kar diya — ab kuch record nahi hoga.');
            pushTimeline('Habit learning turned OFF (voice)');
            return;
          }
          if (low.includes('sab kuch clear karo') || low.includes('saari aadatein clear karo')) {
            setHabits([]);
            try { localStorage.removeItem('vayu_browser_habits'); } catch { /* ignore */ }
            speakSubtitle('Saare usage patterns aur habits clear kar diye.');
            pushTimeline('Habits cleared (voice)');
            return;
          }
          if (low.includes('meri aadatein dikhao') || low.includes('mere habits')) {
            setMemoryTab('habits');
            setDrawer('memory');
            return;
          }
          if (low.includes('yeh aadat bhool jao') || low.includes('ye aadat bhool jao')) {
            const target = low.replace(/yeh aadat bhool jao|ye aadat bhool jao/g, '').trim();
            if (target) {
              setHabits((prev) => {
                const next = prev.filter((h) => !h.label.toLowerCase().includes(target));
                try { localStorage.setItem('vayu_browser_habits', JSON.stringify(next)); } catch { /* ignore */ }
                return next;
              });
              speakSubtitle('Theek hai, yeh aadat bhool gaya.');
            }
            return;
          }
          if (low.includes('yaad rakhna')) {
            const note = text.replace(/yeh yaad rakhna|yaad rakhna/i, '').trim();
            if (note) {
              const item: MemoryItem = { id: `${Date.now()}`, category: 'facts', content: note, pinned: false };
              setMemories((prev) => {
                const updated = [item, ...prev];
                localStorage.setItem('vayu_browser_memories', JSON.stringify(updated));
                return updated;
              });
              setSubtitle('yaad kar liya');
              pushTimeline(`Saved memory: ${note}`);
            }
            return;
          }
          setSubtitle(`Heard: "${text}" · Full PC tool execution runs in the Windows .exe.`);
          setAgents([
            {
              id: `${Date.now()}`,
              name: activePersona.name,
              color: activePersona.theme.accent,
              action: `Voice request: ${text}`,
              status: 'waiting for me',
              progress: 100,
              elapsed: '0s',
            },
          ]);
        };
        rec.start();
        recognitionRef.current = rec;
      }
    } catch {
      setSubtitle('Microphone permission blocked in browser.');
    }
  };

  const handleDownloadZip = () => {
    const zipBytes = buildZip(
      PROJECT_FILES.map((f) => ({ path: `vayu/${f.path}`, content: f.content })),
    );
    const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vayu-desktop-agent.zip';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="relative w-full h-full bg-black text-zinc-100 overflow-hidden select-none"
      data-persona={activePersona.id}
    >
      <GalaxyCanvas
        accentHex={accent}
        secondaryHex={activePersona.theme.secondary}
        energy={energy}
        burstKey={burstKey}
      />

      {!onboardingDone && (
        <OnboardingFlow
          personas={PERSONAS}
          activePersona={activePersona}
          language={language}
          onToggleLanguage={toggleLanguage}
          onSelectPersona={(p) => switchTo(p)}
          onComplete={(name) => {
            if (name) setOwnerName(name);
            setOnboardingDone(true);
          }}
        />
      )}

      {/* Top Bar: Language Toggle Left · Rok do + Mute Top Right */}
      <header className="fixed top-0 left-0 right-0 h-12 px-4 flex items-center justify-between z-20 bg-black/75 border-b border-white/10 backdrop-blur-md">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={toggleLanguage}
            className="px-2 py-1 text-[11px] rounded border border-white/15 text-zinc-200 hover:border-white/40 cursor-pointer"
          >
            {language === 'en' ? 'EN' : 'HI/EN'}
          </button>
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: accent, boxShadow: `0 0 12px ${activePersona.theme.glow}` }}
          />
          <span className="text-xs font-semibold tracking-[0.28em]">VAYU</span>
          <span className="text-xs truncate" style={{ color: accent }}>
            {activePersona.name}
          </span>
          {ownerName && <span className="hidden md:inline text-xs text-amber-400">· {ownerName}</span>}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleStop}
            className="px-3 py-1 rounded-md text-xs font-medium border border-red-500/70 text-red-300 bg-black/80 hover:bg-red-600 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
            Rok do
          </button>
          <button
            type="button"
            onClick={toggleMic}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            className="p-1.5 rounded-md border border-white/15 hover:border-white/40 cursor-pointer"
            style={{ color: muted ? '#a1a1aa' : accent }}
          >
            {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setSourceOpen(true)}
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-white/15 hover:border-white/40 cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5" />
            Source
          </button>
          <button
            type="button"
            onClick={handleDownloadZip}
            aria-label="Download full Vayu project ZIP"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-black cursor-pointer"
            style={{ backgroundColor: accent }}
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">.zip</span>
          </button>
        </div>
      </header>

      {/* Main Voice-Only Shell (Zero text chat box / message composer) */}
      <div className="relative z-10 h-full pt-12 grid grid-cols-1 md:grid-cols-[248px_1fr]">
        {/* Left Sidebar: Read-Only Voice History + Memory + Settings + Persona Switcher */}
        <aside className="hidden md:flex flex-col border-r border-white/10 bg-black/70 backdrop-blur-md p-3 gap-3 overflow-y-auto">
          <div>
            <div className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-2">
              Voice History (Read-only)
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {sessions.length === 0 ? (
                <p className="text-xs text-zinc-500">No voice sessions yet.</p>
              ) : (
                sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setOpenSession(s)}
                    className="w-full text-left px-2.5 py-1.5 rounded-md border border-white/10 bg-white/[0.03] hover:border-white/30 text-xs truncate cursor-pointer"
                  >
                    {s.date} · {s.title}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1.5 border-t border-white/10 pt-3">
            <button
              type="button"
              onClick={() => { setMemoryTab('memories'); setDrawer(drawer === 'memory' && memoryTab === 'memories' ? null : 'memory'); }}
              className="w-full px-2.5 py-1.5 rounded-md border border-white/10 hover:border-white/30 text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <Brain className="w-3.5 h-3.5" style={{ color: accent }} />
              Memory ({memories.length})
            </button>
            <button
              type="button"
              onClick={() => { setMemoryTab('habits'); setDrawer(drawer === 'memory' && memoryTab === 'habits' ? null : 'memory'); }}
              className="w-full px-2.5 py-1.5 rounded-md border border-white/10 hover:border-white/30 text-xs inline-flex items-center justify-between cursor-pointer"
            >
              <span>Mere habits</span>
              <span className="text-[10px] text-zinc-500">{habitEnabled ? `ON · ${habits.length}` : 'OFF'}</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'settings' ? null : 'settings')}
              className="w-full px-2.5 py-1.5 rounded-md border border-white/10 hover:border-white/30 text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Settings
            </button>
            <button
              type="button"
              onClick={() => setOnboardingDone(false)}
              className="w-full px-2.5 py-1.5 rounded-md border border-white/10 hover:border-white/30 text-xs text-left text-zinc-400 cursor-pointer"
            >
              Replay 13-step setup
            </button>
          </div>

          <div className="border-t border-white/10 pt-3">
            <div className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-2">
              Personas (5 Orbs)
            </div>
            <div className="flex flex-col gap-1.5">
              {PERSONAS.map((p) => {
                const isActive = p.id === activePersona.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => switchTo(p)}
                    className="w-full px-2.5 py-1.5 rounded-md border text-xs flex items-center justify-between cursor-pointer bg-black/50"
                    style={{
                      borderColor: isActive ? p.theme.accent : 'rgba(255,255,255,0.12)',
                      color: isActive ? p.theme.accent : '#d4d4d8',
                    }}
                  >
                    <span>{p.name}</span>
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p.theme.accent }} />
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Center: Compact Orb Presence + Live Subtitle + Agents at Work + Timeline + Bottom Strip */}
        <main className="grid grid-rows-[auto_1fr_auto] h-full overflow-hidden p-4 gap-4">
          {/* Voice-Reactive Center Visual & Word-Synced Live Subtitle */}
          <section className="flex flex-col items-center text-center gap-2.5 pt-1">
            <VoiceOrb
              accentHex={accent}
              secondaryHex={activePersona.theme.secondary}
              motionStyle={activePersona.motion_style}
              mode={presence}
              compact={hasWorkingAgent && presence !== 'speaking'}
              analyser={micAnalyser}
              energyHint={energy}
            />
            <div className="w-full max-w-2xl rounded-xl border border-white/12 bg-black/70 backdrop-blur-md px-4 py-2.5">
              <p className="text-sm sm:text-base leading-relaxed select-text" aria-live="polite">
                {activeWordIdx >= 0
                  ? subtitleWords.map((word, idx) => (
                      <span
                        key={`${idx}-${word}`}
                        className="transition-colors duration-100"
                        style={
                          idx === activeWordIdx
                            ? { color: accent, fontWeight: 600, textShadow: `0 0 12px ${activePersona.theme.glow}` }
                            : idx < activeWordIdx
                              ? { color: 'rgba(244,244,245,0.92)' }
                              : { color: 'rgba(244,244,245,0.45)' }
                        }
                      >
                        {word}
                        {idx < subtitleWords.length - 1 ? ' ' : ''}
                      </span>
                    ))
                  : <span className="text-zinc-100">{subtitle}</span>}
              </p>
            </div>
          </section>

          {/* Agents at Work + Recent Actions Timeline */}
          <section className="overflow-y-auto space-y-4 pr-1">
            <div>
              <div className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-2">
                Agents at Work
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {agents.length === 0 ? (
                  <div className="rounded-xl border border-white/10 bg-black/65 backdrop-blur-md p-4">
                    <div className="flex items-center justify-between">
                      <strong className="text-sm">{activePersona.name} · Standby</strong>
                      <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded border border-white/15 text-zinc-400">
                        voice only
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1.5">
                      No active agent task running. Tap the top-right mic icon and speak naturally in Hinglish or English.
                    </p>
                  </div>
                ) : (
                  agents.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-xl border bg-black/75 backdrop-blur-md p-4 space-y-2 transition-all"
                      style={{
                        borderColor: a.color,
                        boxShadow: a.status === 'waiting for me' ? `0 0 22px ${activePersona.theme.glow}` : undefined,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <strong className="text-sm" style={{ color: a.color }}>{a.name}</strong>
                        <span className="text-[10px] uppercase px-2 py-0.5 rounded border border-white/15">{a.status}</span>
                      </div>
                      <p className="text-xs text-zinc-200">{a.action}</p>
                      <div className="h-1.5 rounded bg-white/10 overflow-hidden">
                        <div className="h-full" style={{ width: `${a.progress}%`, backgroundColor: a.color }} />
                      </div>
                      <div className="text-[11px] text-zinc-500">Elapsed: {a.elapsed} · Window capture active in Windows .exe</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-2">
                Recent Actions Timeline
              </div>
              <div className="rounded-xl border border-white/10 bg-black/60 p-3 space-y-1.5 min-h-[76px]">
                {timeline.length === 0 ? (
                  <p className="text-xs text-zinc-500">Actions will appear here live as Vayu executes commands.</p>
                ) : (
                  timeline.map((item, idx) => (
                    <div key={idx} className="text-xs text-zinc-300">
                      {item}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* Compact Bottom Strip: Tasks · Recent Files · Live System Monitor */}
          <footer className="grid grid-cols-2 lg:grid-cols-4 gap-3 border-t border-white/10 pt-2.5 text-xs bg-black/50">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Tasks</div>
              <div className="truncate font-medium">{agents.length} running</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Recent Files</div>
              <div className="truncate font-medium">None created yet</div>
            </div>
            <div className="col-span-2 lg:col-span-1">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">System Monitor</div>
              <div className="truncate font-medium">{liveSysSummary}</div>
            </div>
            <div className="hidden lg:block">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Project Bundle</div>
              <div className="truncate font-medium">{PROJECT_FILES.length} files · wake: {APP_CONFIG.wake_word}</div>
            </div>
          </footer>
        </main>
      </div>

      {/* Read-Only Transcript Modal */}
      {openSession && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-white/15 bg-[#0a0d12] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">{openSession.title}</h2>
              <button type="button" onClick={() => setOpenSession(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <pre className="text-xs text-zinc-300 whitespace-pre-wrap max-h-72 overflow-y-auto bg-black/60 rounded p-3 border border-white/10">
              {openSession.lines.join('\n')}
            </pre>
          </div>
        </div>
      )}

      {/* Memory & Mere Habits Drawer */}
      {drawer === 'memory' && (
        <aside className="fixed top-14 right-4 bottom-4 w-[min(360px,92vw)] z-30 rounded-xl bg-[#090b10]/95 border border-white/15 backdrop-blur-xl p-4 flex flex-col gap-3 overflow-y-auto">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Memory &amp; Mere Habits</h2>
            <button type="button" onClick={() => setDrawer(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMemoryTab('memories')}
              className="flex-1 py-1 text-xs rounded border cursor-pointer"
              style={{ borderColor: memoryTab === 'memories' ? accent : 'rgba(255,255,255,0.14)', color: memoryTab === 'memories' ? accent : '#a1a1aa' }}
            >
              Memories ({memories.length})
            </button>
            <button
              type="button"
              onClick={() => setMemoryTab('habits')}
              className="flex-1 py-1 text-xs rounded border cursor-pointer"
              style={{ borderColor: memoryTab === 'habits' ? accent : 'rgba(255,255,255,0.14)', color: memoryTab === 'habits' ? accent : '#a1a1aa' }}
            >
              Mere habits ({habits.length})
            </button>
          </div>

          {memoryTab === 'memories' ? (
            <>
              <p className="text-xs text-zinc-400">Voice only: say &ldquo;yaad rakhna …&rdquo; while mic is active. Full SQLite FTS5 graph runs in the Windows .exe.</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMemories([]);
                    localStorage.removeItem('vayu_browser_memories');
                  }}
                  className="px-2.5 py-1 text-xs rounded border border-red-500/40 text-red-300 cursor-pointer"
                >
                  Wipe all
                </button>
              </div>
              <div className="space-y-2">
                {memories.length === 0 ? (
                  <p className="text-xs text-zinc-500">No memories stored yet.</p>
                ) : (
                  memories.map((m) => (
                    <div key={m.id} className="rounded border border-white/10 bg-black/50 p-2 text-xs flex justify-between gap-2">
                      <span>[{m.category}] {m.content}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = memories.filter((x) => x.id !== m.id);
                          setMemories(next);
                          localStorage.setItem('vayu_browser_memories', JSON.stringify(next));
                        }}
                        className="text-zinc-500 hover:text-red-300 cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-zinc-400">
                Learning: <strong className="text-zinc-200">{habitEnabled ? 'ON (local only)' : 'OFF (default)'}</strong>.
                Voice: &ldquo;meri aadatein dikhao&rdquo;, &ldquo;yeh aadat bhool jao&rdquo;, &ldquo;habit learning band karo&rdquo;, &ldquo;sab kuch clear karo&rdquo;.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([JSON.stringify({ habits, habitEnabled }, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'vayu-habits.json';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="px-2.5 py-1 text-xs rounded border border-white/20 cursor-pointer"
                >
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHabits([]);
                    try { localStorage.removeItem('vayu_browser_habits'); } catch { /* ignore */ }
                  }}
                  className="px-2.5 py-1 text-xs rounded border border-red-500/40 text-red-300 cursor-pointer"
                >
                  Wipe all
                </button>
              </div>
              <div className="space-y-2">
                {habits.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    Abhi koi habit pattern recorded nahi hai. Encrypted SQLite foreground tracking Windows .exe me opt-in ke baad chalta hai.
                  </p>
                ) : (
                  habits.map((h) => (
                    <div key={h.id} className="rounded border border-white/10 bg-black/50 p-2.5 text-xs space-y-1.5">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium">{h.pinned ? '★ ' : ''}{h.label}</span>
                        <span className="text-zinc-500">{h.count}x · {Math.round(h.confidence * 100)}%</span>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setHabits((prev) => prev.map((x) => (x.id === h.id ? { ...x, pinned: !x.pinned } : x)))}
                          className="px-2 py-0.5 rounded border border-white/15 cursor-pointer"
                        >
                          {h.pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHabits((prev) => prev.map((x) => (x.id === h.id ? { ...x, muted: !x.muted } : x)))}
                          className="px-2 py-0.5 rounded border border-white/15 cursor-pointer"
                        >
                          {h.muted ? 'Unmute' : 'Mute'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHabits((prev) => prev.filter((x) => x.id !== h.id))}
                          className="px-2 py-0.5 rounded border border-red-500/40 text-red-300 cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </aside>
      )}

      {/* Settings Drawer (API Key boxes, opt-in usage pattern learning toggle, PIN pad) */}
      {drawer === 'settings' && (
        <aside className="fixed top-14 right-4 bottom-4 w-[min(360px,92vw)] z-30 rounded-xl bg-[#090b10]/95 border border-white/15 backdrop-blur-xl p-4 flex flex-col gap-3 overflow-y-auto">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Settings</h2>
            <button type="button" onClick={() => setDrawer(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/50 p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-medium">Usage pattern learning (local only)</strong>
              <span className="text-[10px]" style={{ color: habitEnabled ? accent : '#71717a' }}>{habitEnabled ? 'ON' : 'OFF'}</span>
            </div>
            <label className="flex items-start gap-2 cursor-pointer text-zinc-200">
              <input
                type="checkbox"
                checked={habitEnabled}
                onChange={(e) => {
                  const val = e.target.checked;
                  setHabitEnabled(val);
                  try { localStorage.setItem('vayu_habit_enabled', val ? '1' : '0'); } catch { /* ignore */ }
                }}
                className="mt-0.5"
              />
              <span>Main tumhare PC use karne ke tareeke se seekhun?</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer text-zinc-400">
              <input
                type="checkbox"
                checked={habitAutoOpen}
                onChange={(e) => setHabitAutoOpen(e.target.checked)}
                className="mt-0.5"
              />
              <span>Auto-open routines (still announces before opening)</span>
            </label>
            <label className="flex items-center justify-between text-zinc-400">
              <span>Max suggestions/day</span>
              <input
                type="number"
                min={0}
                max={10}
                value={habitMaxSug}
                onChange={(e) => setHabitMaxSug(Math.max(0, Math.min(10, Number(e.target.value) || 0)))}
                className="w-14 rounded bg-zinc-950 border border-white/15 px-1.5 py-0.5 text-xs text-right"
              />
            </label>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Record hota hai: app focus time, task category, repeated sequences, folder/file/domain (sirf domain).
              Kabhi record NAHI hota: keystrokes, screen contents, private window titles, messages, passwords, clipboard, full URLs.
              Default excluded: password managers, banking apps, incognito windows.
            </p>
            <button
              type="button"
              onClick={() => { setMemoryTab('habits'); setDrawer('memory'); }}
              className="px-2.5 py-1 text-[11px] rounded border border-white/20 cursor-pointer"
            >
              Open Mere habits
            </button>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/50 p-3 space-y-2">
            <div className="text-xs font-medium">Gemini API Key (browser preview)</div>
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
                localStorage.setItem('vayu_preview_gemini_key', geminiKey.trim());
                setKeyStatus('Saved in localStorage (desktop .exe uses DPAPI).');
              }}
              className="px-2.5 py-1 text-[11px] rounded border border-white/20 cursor-pointer"
            >
              Save
            </button>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/50 p-3 space-y-2">
            <div className="text-xs font-medium">Claude API Key (browser preview)</div>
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
                localStorage.setItem('vayu_preview_claude_key', claudeKey.trim());
                setKeyStatus('Saved in localStorage (desktop .exe uses DPAPI).');
              }}
              className="px-2.5 py-1 text-[11px] rounded border border-white/20 cursor-pointer"
            >
              Save
            </button>
          </div>
          {keyStatus && <p className="text-xs" style={{ color: accent }}>{keyStatus}</p>}
          <button
            type="button"
            onClick={() => setPinModalOpen(true)}
            className="w-full py-2 rounded-lg border border-white/20 text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            Second-factor PIN pad
          </button>
        </aside>
      )}

      {/* Second-Factor PIN Pad Modal (Only appears when triggered) */}
      {pinModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-xs rounded-xl border border-white/15 bg-[#0a0d12] p-5 space-y-3">
            <h3 className="text-sm font-semibold">Second-Factor PIN</h3>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pinValue}
              onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ''))}
              placeholder="4–8 digits"
              className="w-full rounded bg-black border border-white/15 px-3 py-2 text-center tracking-widest text-sm"
            />
            {pinStatus && <p className="text-xs text-zinc-400">{pinStatus}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPinModalOpen(false)} className="px-3 py-1.5 text-xs rounded border border-white/15 cursor-pointer">
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pinValue.length < 4) {
                    setPinStatus('Enter 4–8 digits.');
                    return;
                  }
                  setPinStatus('PIN format verified (Windows DPAPI scrypt hash runs in .exe).');
                  setPinValue('');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded text-black cursor-pointer"
                style={{ backgroundColor: accent }}
              >
                Verify
              </button>
            </div>
          </div>
        </div>
      )}

      <SourceDrawer open={sourceOpen} accent={accent} onClose={() => setSourceOpen(false)} />
    </div>
  );
}
