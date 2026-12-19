import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Blocks,
  Bot,
  Brain,
  Code2,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  LayoutDashboard,
  Link2,
  ListTodo,
  Lock,
  MessageSquareText,
  Mic,
  MicOff,
  Power,
  Settings,
  Sparkles,
  Wrench,
  Workflow,
  X,
} from 'lucide-react';
import { GalaxyEngine, type GalaxyHotspot, type GalaxyLayout, type OrbAudioMode } from './components/GalaxyEngine';
import { NeuralMemoryCanvas, type HabitRecord, type MemoryRecord, type MemoryType } from './components/NeuralMemoryCanvas';
import { OnboardingSpec, type ScanCalloutItem } from './components/OnboardingSpec';
import { PixelOfficeCanvas, type OfficeAgent } from './components/PixelOfficeCanvas';
import { SourceDrawer } from './components/SourceDrawer';
import { WordSubtitle } from './components/WordSubtitle';
import {
  GEMINI_PREBUILT_VOICES,
  matchPersonaByPhrase,
  type PersonaConfig,
} from './utils/personas';
import { isNotepadCommand, isRiskyCommand } from './utils/onboardingScript';
import { APP_CONFIG, PERSONAS, PROJECT_FILES } from './utils/projectFiles';
import { buildZip } from './utils/zip';
import {
  INITIAL_BRAIN_STATES,
  connectClaudeBrowser,
  connectGeminiBrowser,
  formatBrainBadge,
  formatStatusChip,
  nowClock,
  scrubSecrets,
  validateVoiceSample,
  type BrainProvider,
  type BrainStatus,
} from './utils/brainConnect';

type AppMode = 'space' | 'office';
type OfficeTab = 'office' | 'list' | 'memory';
type TaskFilter = 'all' | 'working' | 'waiting' | 'done';

interface VoiceSession {
  id: string;
  date: string;
  title: string;
  lines: string[];
}

interface AgentTask {
  id: string;
  name: string;
  color: string;
  action: string;
  status: OfficeAgent['status'];
  progress: number;
  elapsed: string;
}

const DEFAULT_ASSISTANT_NAME = 'VAYU';

function Sparkline({ data, color }: { data: number[]; color: string }) {
  const max = Math.max(100, ...data);
  const w = 160;
  const h = 34;
  const pts = data
    .map((v, i) => {
      const x = (i / Math.max(1, data.length - 1)) * w;
      const y = h - (Math.min(max, Math.max(0, v)) / max) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[34px] block">
      <polyline fill="none" stroke={color} strokeWidth="1.6" points={pts} />
    </svg>
  );
}

export default function App() {
  const [onboardingDone, setOnboardingDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vayu_ob_done') === '1';
    } catch {
      return false;
    }
  });
  const [appMode, setAppMode] = useState<AppMode>('space');
  const [officeTab, setOfficeTab] = useState<OfficeTab>('office');
  const [rightTab, setRightTab] = useState<'chat' | 'activity'>('chat');
  const [activeNav, setActiveNav] = useState<string>('office');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');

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
    () => PERSONAS.find((p) => p.id === 'default') ?? PERSONAS[0],
  );
  const [accentPreview, setAccentPreview] = useState<{ accent: string; secondary: string } | null>(null);
  const [galaxyLayout, setGalaxyLayout] = useState<GalaxyLayout>('spiral');
  const [scanCallouts, setScanCallouts] = useState<ScanCalloutItem[]>([]);
  const [namePreview, setNamePreview] = useState('');
  const [burstKey, setBurstKey] = useState(0);

  const [audioMode, setAudioMode] = useState<OrbAudioMode>('idle');
  const [muted, setMuted] = useState(true);
  const [micAnalyser, setMicAnalyser] = useState<AnalyserNode | null>(null);
  const [subtitle, setSubtitle] = useState<string>(
    () => activePersona.greeting,
  );

  const [hotspotDrawer, setHotspotDrawer] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinStatus, setPinStatus] = useState('');

  const [sessions, setSessions] = useState<VoiceSession[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_voice_sessions');
      return raw ? (JSON.parse(raw) as VoiceSession[]) : [];
    } catch {
      return [];
    }
  });
  const [agents, setAgents] = useState<AgentTask[]>([]);
  const [activityLog, setActivityLog] = useState<string[]>([]);
  const [memories, setMemories] = useState<MemoryRecord[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_browser_memories');
      return raw ? (JSON.parse(raw) as MemoryRecord[]) : [];
    } catch {
      return [];
    }
  });
  const [habits, setHabits] = useState<HabitRecord[]>(() => {
    try {
      const raw = localStorage.getItem('vayu_browser_habits');
      return raw ? (JSON.parse(raw) as HabitRecord[]) : [];
    } catch {
      return [];
    }
  });
  const [habitEnabled, setHabitEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vayu_habit_enabled') === '1';
    } catch {
      return false;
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
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showClaudeKey, setShowClaudeKey] = useState(false);
  const [brainStates, setBrainStates] = useState<Record<BrainProvider, BrainStatus>>(INITIAL_BRAIN_STATES);
  const [brainRoute, setBrainRoute] = useState<'auto' | 'gemini' | 'claude'>('auto');
  const [selectedGeminiModel, setSelectedGeminiModel] = useState('');
  const [selectedGeminiLiveModel, setSelectedGeminiLiveModel] = useState('');
  const [selectedClaudeModel, setSelectedClaudeModel] = useState('');
  const [voiceThreshold, setVoiceThreshold] = useState(0.7);
  const [voiceTestStatus, setVoiceTestStatus] = useState('');
  const [voicePreviewNote, setVoicePreviewNote] = useState('');
  const [personaVoices, setPersonaVoices] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('vayu_persona_voices');
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [recentActions, setRecentActions] = useState<
    Array<{ time: string; persona: string; action: string; status: string; detail: string }>
  >([]);
  const [diagnosticsLog, setDiagnosticsLog] = useState<string[]>([]);

  // Live clock & real browser perf/memory sparklines (no Math.random fake values)
  const [clock, setClock] = useState(() => nowClock());
  const [memHistory, setMemHistory] = useState<number[]>([]);
  const [fpsHistory, setFpsHistory] = useState<number[]>([]);

  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const autoTestedRef = useRef(false);

  const effectiveAccent = accentPreview?.accent ?? activePersona.theme.accent;
  const effectiveSecondary = accentPreview?.secondary ?? activePersona.theme.secondary;

  const navInfo = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { effectiveType?: string };
  };
  const realCores = navigator.hardwareConcurrency || 0;
  const realRamGb = navInfo.deviceMemory || 0;
  const realNet = navInfo.connection?.effectiveType?.toUpperCase() || (navigator.onLine ? 'ONLINE' : 'OFFLINE');
  const brainBadge = useMemo(() => formatBrainBadge(brainStates), [brainStates]);

  const appendDiag = useCallback((line: string) => {
    const clean = scrubSecrets(line);
    setDiagnosticsLog((prev) => [`${nowClock()} ${clean}`, ...prev].slice(0, 60));
  }, []);

  const pushRecentAction = useCallback(
    (action: string, status: string, detail: string) => {
      setRecentActions((prev) =>
        [
          {
            time: nowClock(),
            persona: activePersona.name,
            action,
            status,
            detail,
          },
          ...prev,
        ].slice(0, 25),
      );
      appendDiag(`[action] ${action} (${status}) — ${detail}`);
    },
    [activePersona.name, appendDiag],
  );

  const previewPersonaVoice = useCallback(
    (persona: PersonaConfig, voiceName: string) => {
      const line = persona.sample_lines[0] || persona.sample_line || persona.greeting;
      setVoicePreviewNote(
        brainBadge.tone === 'green'
          ? `Previewing ${persona.name} · ${voiceName} (browser speech preview; Gemini Live audio runs in Windows .exe)`
          : `${persona.name} · ${voiceName}: Gemini Live not connected — browser speech preview`,
      );
      appendDiag(`[voice_picker] preview ${persona.id} -> ${voiceName}`);
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(line);
          u.lang = language === 'hinglish' ? 'hi-IN' : 'en-US';
          u.rate = persona.pace === 'brisk' ? 1.12 : persona.pace === 'deliberate-slow' ? 0.82 : 0.96;
          u.pitch = persona.id === 'venom' ? 0.65 : persona.id === 'jarvis' ? 0.86 : persona.id === 'ultron' ? 0.92 : 1.06;
          window.speechSynthesis.speak(u);
        } catch {
          // ignore synthesis errors
        }
      }
    },
    [appendDiag, brainBadge.tone, language],
  );

  const connectProvider = useCallback(
    async (provider: BrainProvider, rawKeyOverride?: string) => {
      const key =
        rawKeyOverride !== undefined
          ? rawKeyOverride.trim()
          : provider === 'gemini'
            ? geminiKey.trim()
            : provider === 'claude'
              ? claudeKey.trim()
              : '';

      if (provider === 'gemini' && key) {
        setGeminiKey(key);
        try {
          localStorage.setItem('vayu_preview_gemini_key', key);
        } catch {
          // ignore
        }
      }
      if (provider === 'claude' && key) {
        setClaudeKey(key);
        try {
          localStorage.setItem('vayu_preview_claude_key', key);
        } catch {
          // ignore
        }
      }

      setBrainStates((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], state: 'connecting', reason: '' },
      }));
      appendDiag(`[brain] connecting ${provider}…`);

      let result: BrainStatus;
      if (provider === 'gemini') {
        result = await connectGeminiBrowser(key);
        if (result.state === 'connected') {
          setSelectedGeminiModel((cur) => cur || result.model);
          setSelectedGeminiLiveModel((cur) => cur || result.liveModel || '');
        }
      } else if (provider === 'claude') {
        result = await connectClaudeBrowser(key);
        if (result.state === 'connected') {
          setSelectedClaudeModel((cur) => cur || result.model);
        }
      } else {
        result = {
          provider: 'claude_code',
          state: 'failed',
          model: '',
          models: [],
          latencyMs: 0,
          reason: 'Local claude CLI check runs inside Windows .exe',
          checkedAt: nowClock(),
        };
      }

      setBrainStates((prev) => ({ ...prev, [provider]: result }));
      appendDiag(
        result.state === 'connected'
          ? `[brain] ${provider} connected · ${result.model} · ${result.latencyMs}ms`
          : `[brain] ${provider} failed · ${result.reason}`,
      );
    },
    [geminiKey, claudeKey, appendDiag],
  );

  // Auto-test saved Gemini key on startup (real request, never faked)
  useEffect(() => {
    if (autoTestedRef.current) return;
    autoTestedRef.current = true;
    if (geminiKey.trim()) {
      void connectProvider('gemini', geminiKey);
    }
  }, [geminiKey, connectProvider]);

  useEffect(() => {
    let frames = 0;
    let lastTs = performance.now();
    let rafId = 0;
    const countFrame = () => {
      frames += 1;
      rafId = requestAnimationFrame(countFrame);
    };
    rafId = requestAnimationFrame(countFrame);

    const id = window.setInterval(() => {
      const now = performance.now();
      const elapsedSec = Math.max(0.1, (now - lastTs) / 1000);
      const realFps = Math.round(frames / elapsedSec);
      frames = 0;
      lastTs = now;
      setClock(nowClock());
      setFpsHistory((prev) => [...prev.slice(-17), realFps]);

      const perf = performance as Performance & {
        memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
      };
      if (perf.memory) {
        const heapPct = Math.round(
          (perf.memory.usedJSHeapSize / Math.max(1, perf.memory.jsHeapSizeLimit)) * 100,
        );
        setMemHistory((prev) => [...prev.slice(-17), heapPct]);
      }
    }, 1500);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  const persistMemories = (next: MemoryRecord[]) => {
    setMemories(next);
    try {
      localStorage.setItem('vayu_browser_memories', JSON.stringify(next));
    } catch {
      // Ignore storage error.
    }
  };

  const persistHabits = (next: HabitRecord[]) => {
    setHabits(next);
    try {
      localStorage.setItem('vayu_browser_habits', JSON.stringify(next));
    } catch {
      // Ignore storage error.
    }
  };

  const pushActivity = (entry: string) => {
    setActivityLog((prev) => [`${new Date().toLocaleTimeString([], { hour12: false })} · ${entry}`, ...prev].slice(0, 30));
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

  const switchTo = useCallback((persona: PersonaConfig, burst = true) => {
    setActivePersona(persona);
    if (burst) setBurstKey((k) => k + 1);
    setSubtitle(persona.greeting);
    setAudioMode('speaking');
    pushSessionLine(persona.name, persona.greeting);
    pushActivity(`Persona → ${persona.name}`);
    window.setTimeout(() => setAudioMode(micStreamRef.current ? 'listening' : 'idle'), 1800);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStop = () => {
    recognitionRef.current?.stop();
    setBurstKey((k) => k + 1);
    setAudioMode('idle');
    setAgents([]);
    setSubtitle(language === 'en' ? 'Stopped. Ready when you are.' : 'Theek hai, ruk gayi.');
    pushActivity('Rok do triggered');
  };

  const handleLanguage = (next: 'hinglish' | 'en') => {
    setLanguage(next);
    try {
      localStorage.setItem('vayu_lang', next);
    } catch {
      // Ignore storage error.
    }
  };

  const handleHabitToggle = (val: boolean) => {
    setHabitEnabled(val);
    try {
      localStorage.setItem('vayu_habit_enabled', val ? '1' : '0');
    } catch {
      // Ignore storage error.
    }
    pushActivity(`Habit learning → ${val ? 'ON' : 'OFF'}`);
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
      setAudioMode('idle');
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
      setAudioMode('listening');
      setSubtitle(
        language === 'en'
          ? 'Listening. Say "office dikhao", "space me aao", or "Hey Jarvis".'
          : 'Sun rahi hoon. Bolo "office dikhao", "space me aao", ya "Hey Jarvis".',
      );
      pushActivity('Mic active (voice only)');

      const win = window as Window & {
        SpeechRecognition?: new () => {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((evt: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
          start: () => void;
          stop: () => void;
        };
        webkitSpeechRecognition?: new () => {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((evt: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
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
          const text = evt.results[evt.results.length - 1]?.[0]?.transcript?.trim() || '';
          if (!text) return;
          pushSessionLine('Owner', text);
          const low = text.toLowerCase();

          if (low.includes('office dikhao') || low.includes('show office')) {
            setAppMode('office');
            setOfficeTab('office');
            setSubtitle('Office Mode khol diya.');
            pushActivity('Mode → Office');
            return;
          }
          if (low.includes('space me aao') || low.includes('space mode')) {
            setAppMode('space');
            setSubtitle('Space Mode me wapas aa gayi.');
            pushActivity('Mode → Space');
            return;
          }
          if (low.includes('meri aadatein dikhao') || low.includes('mere habits') || low.includes('memory dikhao')) {
            setAppMode('office');
            setOfficeTab('memory');
            return;
          }
          if (low.includes('habit learning band karo')) {
            handleHabitToggle(false);
            setSubtitle('Habit learning band kar diya.');
            return;
          }
          if (low.includes('sab kuch clear karo')) {
            persistHabits([]);
            setSubtitle('Saari habits clear kar di.');
            return;
          }
          if (isNotepadCommand(text)) {
            const honestLine = activePersona.helper_off_line;
            setSubtitle(honestLine);
            pushRecentAction(
              'open_notepad',
              'blocked',
              'Full-access helper is not running in browser preview (Windows .exe launches notepad.exe)',
            );
            return;
          }
          if (isRiskyCommand(text)) {
            const askLine = `Ye risky kaam hai. Kholun? Haan ya na — "${text}"`;
            setSubtitle(askLine);
            pushRecentAction('risky_action', 'waiting', `Asked confirmation: ${text}`);
            return;
          }
          if (low.includes('brain claude')) {
            setBrainRoute('claude');
            setSubtitle('Primary brain ab Claude set kar diya.');
            appendDiag('[voice] brain route → claude');
            return;
          }
          if (low.includes('brain gemini')) {
            setBrainRoute('gemini');
            setSubtitle('Primary brain ab Gemini set kar diya.');
            appendDiag('[voice] brain route → gemini');
            return;
          }
          const matched = matchPersonaByPhrase(PERSONAS, text);
          if (matched) {
            switchTo(matched, true);
            return;
          }
          if (low.includes('yaad rakhna')) {
            const note = text.replace(/yeh yaad rakhna|yaad rakhna/i, '').trim();
            if (note) {
              persistMemories([
                { id: `${Date.now()}`, category: 'identity', content: note, topic: note.split(/\s+/)[0] },
                ...memories,
              ]);
              setSubtitle('Yaad rakh liya.');
              pushActivity(`Memory saved: ${note}`);
            }
            return;
          }
          setSubtitle(`Heard: "${text}"`);
          setAgents([
            {
              id: `${Date.now()}`,
              name: activePersona.name,
              color: activePersona.theme.accent,
              action: text,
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

  const spaceHotspots = useMemo<GalaxyHotspot[]>(
    () => [
      { id: 'agents', label: 'Agents', value: `${agents.length}`, unit: 'ACTIVE', angle: -2.35, radiusFactor: 0.78 },
      { id: 'tasks', label: 'Tasks', value: `${agents.filter((a) => a.status !== 'done').length}`, unit: 'OPEN', angle: -0.78, radiusFactor: 0.76 },
      { id: 'files', label: 'Files', value: `${PROJECT_FILES.length}`, unit: 'BUNDLE', angle: 0.42, radiusFactor: 0.78 },
      { id: 'memory', label: 'Memory', value: `${memories.length}`, unit: 'FACTS', angle: 2.38, radiusFactor: 0.8 },
      { id: 'system', label: 'System', value: realRamGb ? `${realRamGb} GB` : `${realCores}T`, unit: realNet, angle: 1.48, radiusFactor: 0.7 },
      { id: 'connections', label: 'Connections', value: brainBadge.tone === 'green' ? 'LINKED' : 'OFFLINE', unit: 'BRAINS', angle: -1.56, radiusFactor: 0.68 },
    ],
    [agents, memories.length, realRamGb, realCores, realNet, brainBadge.tone],
  );

  const handleHotspotClick = useCallback((id: string) => {
    if (id === 'memory') {
      setAppMode('office');
      setOfficeTab('memory');
      return;
    }
    if (id === 'agents') {
      setAppMode('office');
      setOfficeTab('office');
      return;
    }
    setHotspotDrawer(id);
  }, []);

  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return agents;
    if (taskFilter === 'waiting') return agents.filter((a) => a.status === 'waiting for me');
    if (taskFilter === 'working') return agents.filter((a) => a.status === 'working' || a.status === 'planning');
    return agents.filter((a) => a.status === 'done' || a.status === 'failed');
  }, [agents, taskFilter]);

  const handleAccentPreview = useCallback((a: string | null, s: string | null) => {
    setAccentPreview(a && s ? { accent: a, secondary: s } : null);
  }, []);

  const latestLines = sessions[0]?.lines ?? [];

  const officeNavItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, tab: 'office' as OfficeTab },
    { id: 'office', label: 'Agent Office', icon: Sparkles, tab: 'office' as OfficeTab },
    { id: 'agents', label: 'Agents', icon: Bot, tab: 'list' as OfficeTab },
    { id: 'tasks', label: 'Tasks', icon: ListTodo, tab: 'list' as OfficeTab },
    { id: 'files', label: 'Files', icon: FolderOpen, tab: 'office' as OfficeTab },
    { id: 'comm', label: 'Communication', icon: MessageSquareText, tab: 'office' as OfficeTab },
    { id: 'connectivity', label: 'Connectivity', icon: Link2, tab: 'office' as OfficeTab },
    { id: 'plugins', label: 'Plugins', icon: Blocks, tab: 'office' as OfficeTab },
    { id: 'memory', label: 'Memory', icon: Brain, tab: 'memory' as OfficeTab },
    { id: 'automation', label: 'Automation', icon: Workflow, tab: 'list' as OfficeTab },
    { id: 'tools', label: 'Tools', icon: Wrench, tab: 'office' as OfficeTab },
    { id: 'settings', label: 'Settings', icon: Settings, tab: 'office' as OfficeTab },
  ];

  const handleExportHabits = () => {
    const blob = new Blob([JSON.stringify({ habits, habitEnabled }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vayu-habits.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="relative w-full h-full bg-[#04070f] text-[#e6f0ff] overflow-hidden select-none"
      data-persona={activePersona.id}
    >
      {/* Persistent full-screen Canvas 2D Galaxy Engine (onboarding + Space Mode) */}
      {(!onboardingDone || appMode === 'space') && (
        <GalaxyEngine
          layout={onboardingDone ? 'space' : galaxyLayout}
          accentHex={effectiveAccent}
          secondaryHex={effectiveSecondary}
          personaId={activePersona.id}
          audioMode={audioMode}
          analyser={micAnalyser}
          userNameText={namePreview || ownerName}
          hotspots={spaceHotspots}
          showHotspots={onboardingDone && appMode === 'space'}
          onHotspotClick={handleHotspotClick}
          burstKey={burstKey}
          scanCallouts={scanCallouts}
        />
      )}

      {/* 14-Step Cinematic Onboarding */}
      {!onboardingDone && (
        <OnboardingSpec
          assistantName={DEFAULT_ASSISTANT_NAME}
          personas={PERSONAS}
          activePersona={activePersona}
          language={language}
          habitEnabled={habitEnabled}
          brainStates={brainStates}
          geminiKey={geminiKey}
          claudeKey={claudeKey}
          onChangeGeminiKey={setGeminiKey}
          onChangeClaudeKey={setClaudeKey}
          onConnectProvider={(provider, key) => {
            void connectProvider(provider, key);
          }}
          onToggleLanguage={handleLanguage}
          onToggleHabitEnabled={handleHabitToggle}
          onSelectPersona={(p, b) => switchTo(p, Boolean(b))}
          onLayoutChange={setGalaxyLayout}
          onAccentPreview={handleAccentPreview}
          onScanCallouts={setScanCallouts}
          onNamePreview={setNamePreview}
          onBurst={() => setBurstKey((k) => k + 1)}
          onSkipToApp={() => {
            try { localStorage.setItem('vayu_ob_done', '1'); } catch { /* ignore */ }
            setAccentPreview(null);
            setOnboardingDone(true);
          }}
          onComplete={(name) => {
            if (name) setOwnerName(name);
            setAccentPreview(null);
            setOnboardingDone(true);
            setAppMode('space');
            setSubtitle(brainBadge.tone === 'green' ? activePersona.greeting : 'Not connected — Settings me brain connect karo.');
          }}
        />
      )}

      {/* ===================== A) SPACE MODE (default) ===================== */}
      {onboardingDone && appMode === 'space' && (
        <div className="fixed inset-0 z-10 flex flex-col justify-between pointer-events-none">
          {/* Top chrome */}
          <header className="flex items-center justify-between px-6 pt-5 pointer-events-auto">
            <div className="flex items-center gap-2.5">
              <div
                className="inline-flex items-center p-0.5 rounded-full bg-[#0a1628]/85 border backdrop-blur-md text-xs font-semibold"
                style={{ borderColor: `${effectiveAccent}66` }}
              >
                <button
                  type="button"
                  onClick={() => handleLanguage('hinglish')}
                  className="px-3 py-1 rounded-full cursor-pointer"
                  style={{
                    backgroundColor: language === 'hinglish' ? effectiveAccent : 'transparent',
                    color: language === 'hinglish' ? '#04070f' : '#cbd5e1',
                  }}
                >
                  Hinglish
                </button>
                <button
                  type="button"
                  onClick={() => handleLanguage('en')}
                  className="px-3 py-1 rounded-full cursor-pointer"
                  style={{
                    backgroundColor: language === 'en' ? effectiveAccent : 'transparent',
                    color: language === 'en' ? '#04070f' : '#cbd5e1',
                  }}
                >
                  English
                </button>
              </div>
              <button
                type="button"
                onClick={() => setAppMode('office')}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[#0a1628]/85 border border-[#17325a] hover:border-[#2f8bff] text-[#e6f0ff] cursor-pointer"
              >
                Office Mode
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className={`brain-badge cursor-pointer ${brainBadge.tone}`}
                title="Open Brain Connection Settings"
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    backgroundColor:
                      brainBadge.tone === 'green'
                        ? '#1fd1b2'
                        : brainBadge.tone === 'amber'
                          ? '#ffc247'
                          : '#64748b',
                  }}
                />
                {brainBadge.label}
              </button>
            </div>

            {/* Always visible Rok do pill */}
            <button
              type="button"
              onClick={handleStop}
              className="px-5 py-1.5 rounded-full bg-[#0a1628]/88 border border-white/20 backdrop-blur-md text-xs font-semibold tracking-wider text-[#e6f0ff] inline-flex items-center gap-2 hover:border-[#ef3b3b] cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-[#ef3b3b] shadow-[0_0_8px_#ef3b3b]" />
              Rok do
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleMic}
                aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
                className="p-2 rounded-full bg-[#0a1628]/85 border border-[#17325a] cursor-pointer"
                style={{ color: muted ? '#8da9d4' : effectiveAccent }}
              >
                {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Settings"
                className="p-2 rounded-full bg-[#0a1628]/85 border border-[#17325a] text-[#cbd5e1] cursor-pointer"
              >
                <Settings className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleDownloadZip}
                className="px-3 py-1.5 rounded-full text-xs font-bold text-[#04070f] inline-flex items-center gap-1 cursor-pointer"
                style={{ backgroundColor: effectiveAccent }}
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">.zip</span>
              </button>
            </div>
          </header>

          {/* Bottom live subtitle + persona switcher dots */}
          <footer className="pb-6 px-6 flex flex-col items-center gap-4 pointer-events-auto">
            <WordSubtitle
              text={subtitle}
              accentHex={effectiveAccent}
              highlightNames={PERSONAS.map((p) => p.name)}
              goldName={ownerName}
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              {PERSONAS.map((p) => {
                const active = p.id === activePersona.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => switchTo(p, true)}
                    className="px-3 py-1 rounded-full text-xs font-semibold border backdrop-blur-md cursor-pointer transition-all"
                    style={{
                      backgroundColor: active ? `${p.theme.accent}28` : 'rgba(10,22,40,0.72)',
                      borderColor: active ? p.theme.accent : '#17325a',
                      color: active ? p.theme.accent : '#b6cce8',
                    }}
                  >
                    <span
                      className="inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle"
                      style={{ backgroundColor: p.theme.accent }}
                    />
                    {p.name}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setSourceOpen(true)}
                className="px-3 py-1 rounded-full text-xs font-medium bg-[#0a1628]/72 border border-[#17325a] text-[#8da9d4] hover:text-white inline-flex items-center gap-1 cursor-pointer"
              >
                <Code2 className="w-3 h-3" />
                Source
              </button>
            </div>
          </footer>
        </div>
      )}

      {/* Hotspot detail drawer (Space Mode) */}
      {onboardingDone && appMode === 'space' && hotspotDrawer && (
        <aside className="fixed right-5 top-20 w-[min(320px,90vw)] z-20 office-glass p-4 space-y-3 shadow-2xl">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold uppercase tracking-wider text-[#ffc247]">
              {hotspotDrawer}
            </h3>
            <button
              type="button"
              onClick={() => setHotspotDrawer(null)}
              className="text-[#8da9d4] hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {hotspotDrawer === 'tasks' && (
            <p className="text-xs text-[#b9d2f5]">
              {agents.length === 0 ? 'No active tasks running right now.' : `${agents.length} task(s) in progress.`}
            </p>
          )}
          {hotspotDrawer === 'files' && (
            <p className="text-xs text-[#b9d2f5]">
              {PROJECT_FILES.length} real source files ready inside vayu-desktop-agent.zip.
            </p>
          )}
          {hotspotDrawer === 'system' && (
            <div className="space-y-1 text-xs text-[#b9d2f5]">
              <div>CPU Threads: <strong>{realCores || 'N/A'}</strong></div>
              <div>RAM Hint: <strong>{realRamGb ? `${realRamGb} GB` : 'N/A'}</strong></div>
              <div>Screen: <strong>{window.screen.width}×{window.screen.height}</strong></div>
              <div>Network: <strong>{realNet}</strong></div>
            </div>
          )}
          {hotspotDrawer === 'connections' && (
            <div className="space-y-1 text-xs text-[#b9d2f5]">
              <div>Gemini API: <strong>{formatStatusChip(brainStates.gemini).text}</strong></div>
              <div>Claude API: <strong>{formatStatusChip(brainStates.claude).text}</strong></div>
              <div>Route: <strong>{brainRoute}</strong></div>
              <div>Habit Learning: <strong>{habitEnabled ? 'ON (local)' : 'OFF (default)'}</strong></div>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setHotspotDrawer(null);
              setAppMode('office');
            }}
            className="w-full py-1.5 rounded-[8px] text-xs font-semibold text-[#04070f] cursor-pointer"
            style={{ backgroundColor: effectiveAccent }}
          >
            Open in Office Mode
          </button>
        </aside>
      )}

      {/* ===================== B) OFFICE MODE ===================== */}
      {onboardingDone && appMode === 'office' && (
        <div className="relative z-10 w-full h-full flex flex-col bg-[#04070f] text-[#e6f0ff] p-2.5 gap-2.5 overflow-hidden">
          {/* Top Bar */}
          <header className="office-glass h-12 px-3.5 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <strong className="text-sm font-bold tracking-[0.14em] text-[#e6f0ff] truncate">
                {DEFAULT_ASSISTANT_NAME} OS - AI OFFICE
              </strong>
              <span className="hidden md:inline text-xs text-[#7fa3d4] font-medium">{clock}</span>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className={`brain-badge cursor-pointer ${brainBadge.tone}`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    backgroundColor:
                      brainBadge.tone === 'green'
                        ? '#1fd1b2'
                        : brainBadge.tone === 'amber'
                          ? '#ffc247'
                          : '#64748b',
                  }}
                />
                {brainBadge.label}
              </button>
              <span
                className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                style={{
                  borderColor: `${effectiveAccent}77`,
                  color: effectiveAccent,
                  backgroundColor: `${effectiveAccent}1a`,
                }}
              >
                {activePersona.name}
              </span>
            </div>

            <div className="flex items-center gap-2 text-[11px]">
              <span className="hidden lg:inline text-[#8da9d4]">
                CPU <strong className="text-[#e6f0ff]">{realCores || '—'}t</strong>
              </span>
              <span className="hidden lg:inline text-[#8da9d4]">
                RAM <strong className="text-[#e6f0ff]">{realRamGb ? `${realRamGb}GB` : '—'}</strong>
              </span>
              <span className="hidden lg:inline text-[#8da9d4]">
                Agents <strong className="text-[#ffc247]">{agents.length}</strong>
              </span>
              <button
                type="button"
                onClick={() => setAppMode('space')}
                className="px-2.5 py-1 rounded-[8px] border border-[#2f8bff]/60 bg-[#2f8bff]/15 text-[#e6f0ff] font-semibold cursor-pointer"
              >
                Space Mode
              </button>
              <button
                type="button"
                onClick={handleStop}
                className="px-2.5 py-1 rounded-[8px] border border-white/15 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#ef3b3b]" />
                Rok do
              </button>
              <button type="button" onClick={() => setRightTab('activity')} aria-label="Notifications" className="p-1.5 text-[#8da9d4] hover:text-white cursor-pointer">
                <Bell className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => setSettingsOpen(true)} aria-label="Settings" className="p-1.5 text-[#8da9d4] hover:text-white cursor-pointer">
                <Settings className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => setAppMode('space')} aria-label="Power" className="p-1.5 text-[#8da9d4] hover:text-[#ef3b3b] cursor-pointer">
                <Power className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Main 3-column body */}
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[196px_1fr_272px] gap-2.5 overflow-hidden">
            {/* Left Nav */}
            <aside className="hidden lg:flex office-glass flex-col p-2 gap-0.5 overflow-y-auto">
              {officeNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNav(item.id);
                      if (item.id === 'settings') setSettingsOpen(true);
                      else setOfficeTab(item.tab);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-xs font-medium flex items-center gap-2 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? 'rgba(47,139,255,0.2)' : 'transparent',
                      color: active ? '#e6f0ff' : '#8da9d4',
                    }}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: active ? '#2f8bff' : '#6485b5' }} />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}

              <div className="mt-auto pt-2 border-t border-[#17325a] space-y-1">
                <div className="px-2 text-[10px] uppercase tracking-wider text-[#5c7ba6]">Quick create</div>
                <button
                  type="button"
                  onClick={() => setOfficeTab('memory')}
                  className="w-full px-2.5 py-1 rounded-[7px] text-xs text-left text-[#b9d2f5] hover:bg-white/5 cursor-pointer"
                >
                  + Memory view
                </button>
                <button
                  type="button"
                  onClick={() => setOnboardingDone(false)}
                  className="w-full px-2.5 py-1 rounded-[7px] text-xs text-left text-[#8da9d4] hover:bg-white/5 cursor-pointer"
                >
                  Replay 14-step setup
                </button>
              </div>
            </aside>

            {/* Center Panel: Tabs (Office View | List View | Memory) */}
            <main className="office-glass flex flex-col p-2.5 gap-2.5 min-h-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 shrink-0">
                <div className="inline-flex items-center gap-1 bg-[#060f1d] p-0.5 rounded-[8px] border border-[#17325a]">
                  {(
                    [
                      ['office', 'Office View'],
                      ['list', 'List View'],
                      ['memory', 'Memory'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setOfficeTab(id)}
                      className="px-3 py-1 rounded-[6px] text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundColor: officeTab === id ? '#2f8bff' : 'transparent',
                        color: officeTab === id ? '#04070f' : '#8da9d4',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  {PERSONAS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      title={`Switch to ${p.name}`}
                      onClick={() => switchTo(p, true)}
                      className="w-4 h-4 rounded-full cursor-pointer transition-transform hover:scale-110"
                      style={{
                        backgroundColor: p.theme.accent,
                        boxShadow: p.id === activePersona.id ? `0 0 0 2px #04070f, 0 0 0 3.5px ${p.theme.accent}` : undefined,
                      }}
                    />
                  ))}
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {officeTab === 'office' && (
                  <PixelOfficeCanvas
                    assistantName={activePersona.name}
                    accentHex={effectiveAccent}
                    agents={agents}
                  />
                )}
                {officeTab === 'list' && (
                  <div className="h-full overflow-y-auto space-y-2 pr-1">
                    {agents.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-xs text-[#7fa3d4]">
                        <Activity className="w-6 h-6 text-[#2f8bff]" />
                        <p>No active agents running. Speak a voice command using the mic button.</p>
                      </div>
                    ) : (
                      agents.map((a) => (
                        <div key={a.id} className="rounded-[8px] border border-[#17325a] bg-[#07101f] p-3 flex items-center justify-between gap-3">
                          <div>
                            <div className="text-sm font-semibold" style={{ color: a.color }}>{a.name}</div>
                            <div className="text-xs text-[#cbd5e1]">{a.action}</div>
                          </div>
                          <span className="text-[11px] uppercase px-2 py-0.5 rounded border border-[#17325a] text-[#ffc247]">
                            {a.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
                {officeTab === 'memory' && (
                  <NeuralMemoryCanvas
                    assistantName={activePersona.name}
                    accentHex={effectiveAccent}
                    memories={memories}
                    conversationCount={sessions.length}
                    habits={habits}
                    habitEnabled={habitEnabled}
                    onToggleHabitEnabled={handleHabitToggle}
                    onUpdateMemory={(id, content, category: MemoryType) => {
                      persistMemories(memories.map((m) => (m.id === id ? { ...m, content, category } : m)));
                    }}
                    onDeleteMemory={(id) => persistMemories(memories.filter((m) => m.id !== id))}
                    onWipeMemories={() => persistMemories([])}
                    onToggleHabitPin={(id) => persistHabits(habits.map((h) => (h.id === id ? { ...h, pinned: !h.pinned } : h)))}
                    onToggleHabitMute={(id) => persistHabits(habits.map((h) => (h.id === id ? { ...h, muted: !h.muted } : h)))}
                    onDeleteHabit={(id) => persistHabits(habits.filter((h) => h.id !== id))}
                    onWipeHabits={() => persistHabits([])}
                    onExportHabits={handleExportHabits}
                  />
                )}
              </div>
            </main>

            {/* Right Panel: Agent Chat & Activity (READ-ONLY voice transcript + mic button, NO text input) */}
            <aside className="hidden lg:flex office-glass flex-col p-2.5 gap-2 min-h-0 overflow-hidden">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold tracking-wider uppercase text-[#e6f0ff]">
                  Agent Chat &amp; Activity
                </h2>
                <button
                  type="button"
                  onClick={toggleMic}
                  aria-label="Toggle voice mic"
                  className="p-1.5 rounded-[7px] border border-[#17325a] cursor-pointer"
                  style={{ color: muted ? '#8da9d4' : '#1fd1b2' }}
                >
                  {muted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="flex gap-1 bg-[#060f1d] p-0.5 rounded-[7px] border border-[#17325a]">
                <button
                  type="button"
                  onClick={() => setRightTab('chat')}
                  className="flex-1 py-1 rounded-[5px] text-[11px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: rightTab === 'chat' ? 'rgba(47,139,255,0.28)' : 'transparent',
                    color: rightTab === 'chat' ? '#e6f0ff' : '#8da9d4',
                  }}
                >
                  Team Chat
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('activity')}
                  className="flex-1 py-1 rounded-[5px] text-[11px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: rightTab === 'activity' ? 'rgba(47,139,255,0.28)' : 'transparent',
                    color: rightTab === 'activity' ? '#e6f0ff' : '#8da9d4',
                  }}
                >
                  Activity
                </button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-1.5 text-xs pr-1">
                {rightTab === 'chat' ? (
                  latestLines.length === 0 ? (
                    <p className="text-[#6d8db8] text-[11px] leading-relaxed">
                      Read-only voice transcript. Tap the mic button to speak — there is intentionally no text chat box.
                    </p>
                  ) : (
                    latestLines.map((line, i) => (
                      <div key={i} className="rounded-[7px] border border-[#17325a] bg-[#07101f] px-2.5 py-1.5 text-[11px] text-[#dbeafe]">
                        {line}
                      </div>
                    ))
                  )
                ) : activityLog.length === 0 ? (
                  <p className="text-[#6d8db8] text-[11px]">No recent events yet.</p>
                ) : (
                  activityLog.map((ev, i) => (
                    <div key={i} className="text-[11px] text-[#9cb8df] border-b border-[#17325a]/60 pb-1">
                      {ev}
                    </div>
                  ))
                )}
              </div>
            </aside>
          </div>

          {/* Bottom 3 Glass Panels: File Manager | Task Manager | System Monitor */}
          <footer className="grid grid-cols-1 md:grid-cols-3 gap-2.5 shrink-0">
            <div className="office-glass p-2.5 flex flex-col gap-1.5 h-[96px]">
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#7fa3d4]">
                <span>File Manager</span>
                <button type="button" onClick={handleDownloadZip} className="text-[#2f8bff] cursor-pointer">
                  .zip
                </button>
              </div>
              <div className="text-xs text-[#cbd5e1] truncate">
                {PROJECT_FILES.length} source files bundled (Electron + Python + Renderer)
              </div>
              <div className="text-[11px] text-[#6d8db8] truncate">
                Generated docs (.docx/.xlsx/.pptx/.pdf) appear in Windows .exe.
              </div>
            </div>

            <div className="office-glass p-2.5 flex flex-col gap-1.5 h-[96px]">
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#7fa3d4]">
                <span>Task Manager</span>
                <div className="flex gap-1">
                  {(['all', 'working', 'waiting', 'done'] as TaskFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setTaskFilter(f)}
                      className="px-1.5 rounded text-[10px] cursor-pointer"
                      style={{
                        backgroundColor: taskFilter === f ? 'rgba(47,139,255,0.28)' : 'transparent',
                        color: taskFilter === f ? '#e6f0ff' : '#6d8db8',
                      }}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <div className="text-xs text-[#cbd5e1]">
                {filteredTasks.length === 0 ? '0 tasks in this filter.' : `${filteredTasks.length} task(s): ${filteredTasks[0].action}`}
              </div>
            </div>

            <div className="office-glass p-2.5 flex flex-col gap-1 h-[96px]">
              <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#7fa3d4]">
                <span>System Monitor</span>
                <span className="text-[#1fd1b2]">{realNet}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 items-center flex-1">
                <div>
                  <div className="text-[10px] text-[#7fa3d4]">
                    JS Heap {memHistory.length > 0 ? `${memHistory[memHistory.length - 1]}%` : 'N/A'}
                  </div>
                  <Sparkline data={memHistory.length > 0 ? memHistory : [0, 0]} color="#2f8bff" />
                </div>
                <div>
                  <div className="text-[10px] text-[#7fa3d4]">
                    Render FPS {fpsHistory.length > 0 ? fpsHistory[fpsHistory.length - 1] : '—'}
                  </div>
                  <Sparkline data={fpsHistory.length > 0 ? fpsHistory : [0, 0]} color="#1fd1b2" />
                </div>
              </div>
            </div>
          </footer>
        </div>
      )}

      {/* Settings Drawer (API keys, Habit Learning toggle, PIN pad) */}
      {settingsOpen && (
        <aside className="fixed top-14 right-4 bottom-4 w-[min(360px,92vw)] z-40 office-glass p-4 flex flex-col gap-3 overflow-y-auto shadow-2xl">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#e6f0ff]">Settings</h2>
            <button type="button" onClick={() => setSettingsOpen(false)} className="cursor-pointer text-[#8da9d4]">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Usage pattern learning (local)</strong>
              <span style={{ color: habitEnabled ? '#1fd1b2' : '#7fa3d4' }}>{habitEnabled ? 'ON' : 'OFF'}</span>
            </div>
            <label className="flex items-start gap-2 cursor-pointer text-[#dbeafe]">
              <input
                type="checkbox"
                checked={habitEnabled}
                onChange={(e) => handleHabitToggle(e.target.checked)}
                className="mt-0.5"
              />
              <span>Main tumhare PC use karne ke tareeke se seekhun?</span>
            </label>
            <p className="text-[11px] text-[#7fa3d4] leading-relaxed">
              Record hota hai: app focus time, task category, routines, domain only.
              Kabhi record NAHI hota: keystrokes, screen contents, private titles, messages, passwords, clipboard, full URLs.
            </p>
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <strong className="font-semibold">Gemini API</strong>
              <span className={formatStatusChip(brainStates.gemini).cls}>
                {formatStatusChip(brainStates.gemini).text}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type={showGeminiKey ? 'text' : 'password'}
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                onPaste={(e) => {
                  const p = e.clipboardData.getData('text').trim();
                  if (p) window.setTimeout(() => void connectProvider('gemini', p), 50);
                }}
                placeholder="Paste Gemini API key"
                className="flex-1 min-w-0 rounded bg-[#04070f] border border-[#17325a] px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                aria-label="Toggle Gemini key"
                onClick={() => setShowGeminiKey((v) => !v)}
                className="p-1.5 rounded border border-[#17325a] text-[#9cb8df] cursor-pointer"
              >
                {showGeminiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={brainStates.gemini.state === 'connecting'}
                onClick={() => void connectProvider('gemini', geminiKey)}
                className="gold-btn"
              >
                {brainStates.gemini.state === 'connecting'
                  ? 'Connecting…'
                  : brainStates.gemini.state === 'failed'
                    ? 'Retry'
                    : 'Connect'}
              </button>
              <span className="text-[10px] text-[#7fa3d4]">
                {brainStates.gemini.checkedAt ? `Checked ${brainStates.gemini.checkedAt}` : 'Not checked'}
              </span>
            </div>
            {brainStates.gemini.models.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-[#17325a]/60">
                <label className="block text-[10px] text-[#8da9d4]">
                  Text model (from list-models)
                  <select
                    value={selectedGeminiModel || brainStates.gemini.model}
                    onChange={(e) => setSelectedGeminiModel(e.target.value)}
                    className="mt-0.5 w-full rounded bg-[#04070f] border border-[#17325a] px-2 py-1 text-[11px]"
                  >
                    {brainStates.gemini.models.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </label>
                {brainStates.gemini.liveModels && brainStates.gemini.liveModels.length > 0 && (
                  <label className="block text-[10px] text-[#8da9d4]">
                    Live voice model (bidiGenerateContent)
                    <select
                      value={selectedGeminiLiveModel || brainStates.gemini.liveModel || ''}
                      onChange={(e) => setSelectedGeminiLiveModel(e.target.value)}
                      className="mt-0.5 w-full rounded bg-[#04070f] border border-[#17325a] px-2 py-1 text-[11px]"
                    >
                      {brainStates.gemini.liveModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <strong className="font-semibold">Claude API</strong>
              <span className={formatStatusChip(brainStates.claude).cls}>
                {formatStatusChip(brainStates.claude).text}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type={showClaudeKey ? 'text' : 'password'}
                value={claudeKey}
                onChange={(e) => setClaudeKey(e.target.value)}
                onPaste={(e) => {
                  const p = e.clipboardData.getData('text').trim();
                  if (p) window.setTimeout(() => void connectProvider('claude', p), 50);
                }}
                placeholder="Paste Claude API key"
                className="flex-1 min-w-0 rounded bg-[#04070f] border border-[#17325a] px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                aria-label="Toggle Claude key"
                onClick={() => setShowClaudeKey((v) => !v)}
                className="p-1.5 rounded border border-[#17325a] text-[#9cb8df] cursor-pointer"
              >
                {showClaudeKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={brainStates.claude.state === 'connecting'}
                onClick={() => void connectProvider('claude', claudeKey)}
                className="gold-btn"
              >
                {brainStates.claude.state === 'connecting'
                  ? 'Connecting…'
                  : brainStates.claude.state === 'failed'
                    ? 'Retry'
                    : 'Connect'}
              </button>
              <span className="text-[10px] text-[#7fa3d4]">
                {brainStates.claude.checkedAt ? `Checked ${brainStates.claude.checkedAt}` : 'Not checked'}
              </span>
            </div>
            {brainStates.claude.models.length > 0 && (
              <label className="block text-[10px] text-[#8da9d4]">
                Claude model
                <select
                  value={selectedClaudeModel || brainStates.claude.model}
                  onChange={(e) => setSelectedClaudeModel(e.target.value)}
                  className="mt-0.5 w-full rounded bg-[#04070f] border border-[#17325a] px-2 py-1 text-[11px]"
                >
                  {brainStates.claude.models.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Voice Lock</strong>
              <span className="text-[#ffc247] font-semibold">Threshold {voiceThreshold.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min="0.50"
              max="0.95"
              step="0.01"
              value={voiceThreshold}
              onChange={(e) => setVoiceThreshold(Number(e.target.value))}
              className="w-full"
            />
            <button
              type="button"
              onClick={async () => {
                setVoiceTestStatus('Listening (echoCancellation: false)…');
                try {
                  const stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                  });
                  const ctx = new AudioContext();
                  const src = ctx.createMediaStreamSource(stream);
                  const analyser = ctx.createAnalyser();
                  analyser.fftSize = 2048;
                  src.connect(analyser);
                  const buf = new Float32Array(analyser.fftSize);
                  await new Promise((r) => setTimeout(r, 900));
                  analyser.getFloatTimeDomainData(buf);
                  stream.getTracks().forEach((t) => t.stop());
                  await ctx.close();
                  const check = validateVoiceSample(buf);
                  if (!check.ok || check.rms === 0) {
                    const msg = check.rms === 0
                      ? 'Voice model load nahi hua — backup PIN use karo.'
                      : `Reject: ${check.reason}`;
                    setVoiceTestStatus(msg);
                    appendDiag(`[voice_lock] ${msg}`);
                    if (check.rms === 0) setPinModalOpen(true);
                  } else {
                    const msg = `Mic live · RMS ${check.rms.toFixed(3)} (DPAPI speaker sim runs in .exe)`;
                    setVoiceTestStatus(msg);
                    appendDiag(`[voice_lock] ${msg}`);
                  }
                } catch {
                  setVoiceTestStatus('Mic blocked ya unavailable — backup PIN use karo.');
                  appendDiag('[voice_lock] mic unavailable during self-test');
                }
              }}
              className="w-full py-1.5 rounded-[7px] border border-[#ffc247]/60 text-[#ffc247] text-xs font-semibold cursor-pointer hover:bg-[#ffc247]/10"
            >
              Test my voice
            </button>
            {voiceTestStatus && <p className="text-[11px] text-[#9cb8df]">{voiceTestStatus}</p>}
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Voice Picker (Gemini prebuilt)</strong>
              <span className="text-[10px] text-[#7fa3d4]">Pick by ear</span>
            </div>
            <div className="space-y-1.5">
              {PERSONAS.map((p) => {
                const chosenVoice = personaVoices[p.id] || p.voice;
                return (
                  <div key={p.id} className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold min-w-[48px]" style={{ color: p.theme.accent }}>
                      {p.name}
                    </span>
                    <select
                      aria-label={`Voice for ${p.name}`}
                      value={chosenVoice}
                      onChange={(e) => {
                        const next = { ...personaVoices, [p.id]: e.target.value };
                        setPersonaVoices(next);
                        try {
                          localStorage.setItem('vayu_persona_voices', JSON.stringify(next));
                        } catch {
                          // ignore
                        }
                        appendDiag(`[voice_picker] ${p.id} voice → ${e.target.value}`);
                      }}
                      className="flex-1 min-w-0 rounded bg-[#04070f] border border-[#17325a] px-2 py-1 text-[11px]"
                    >
                      {GEMINI_PREBUILT_VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => previewPersonaVoice(p, chosenVoice)}
                      className="px-2 py-1 rounded border border-[#17325a] text-[10.5px] hover:border-[#ffc247] text-[#e6f0ff] cursor-pointer"
                    >
                      Preview
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="pt-1.5 border-t border-[#17325a]/60">
              <div className="text-[10px] text-[#7fa3d4] mb-1">Preview any voice:</div>
              <div className="flex flex-wrap gap-1">
                {GEMINI_PREBUILT_VOICES.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => previewPersonaVoice(activePersona, v)}
                    className="px-2 py-0.5 rounded border border-[#17325a] bg-[#04070f] text-[10px] text-[#b9d2f5] hover:border-[#ffc247] cursor-pointer"
                  >
                    ▶ {v}
                  </button>
                ))}
              </div>
            </div>
            {voicePreviewNote && <p className="text-[10.5px] text-[#ffc247]">{voicePreviewNote}</p>}
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Recent actions</strong>
              <span className="text-[10px] text-[#7fa3d4]">{recentActions.length}</span>
            </div>
            <div className="diag-log" style={{ maxHeight: 96 }}>
              {recentActions.length === 0
                ? 'No actions yet. Say "Notepad kholo" via Mic (Windows .exe opens real Notepad via Full-access helper).'
                : recentActions
                    .map((a) => `[${a.time}] ${a.persona} · ${a.action} (${a.status}) — ${a.detail}`)
                    .join('\n')}
            </div>
          </div>

          <div className="rounded-[8px] border border-[#17325a] bg-[#060f1d] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Diagnostics (scrubbed)</strong>
              <button
                type="button"
                onClick={() => setDiagnosticsLog([])}
                className="text-[10px] text-[#7fa3d4] hover:text-white cursor-pointer"
              >
                Clear
              </button>
            </div>
            <div className="diag-log">
              {diagnosticsLog.length === 0
                ? 'No events logged yet. Desktop .exe writes to %APPDATA%\\Vayu\\logs\\vayu.log.'
                : diagnosticsLog.join('\n')}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPinModalOpen(true)}
            className="w-full py-2 rounded-[8px] border border-[#17325a] text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            Second-factor PIN pad
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setOnboardingDone(false);
            }}
            className="w-full py-2 rounded-[8px] border border-[#17325a] text-xs text-[#8da9d4] cursor-pointer"
          >
            Replay 14-step onboarding
          </button>

          <div className="text-[11px] text-[#6d8db8] text-center">
            {PROJECT_FILES.length} files · wake: {APP_CONFIG.wake_word} · route: {brainRoute}
          </div>
        </aside>
      )}

      {/* Second-Factor PIN Pad Modal */}
      {pinModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-xs office-glass p-5 space-y-3">
            <h3 className="text-sm font-bold">Second-Factor PIN</h3>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pinValue}
              onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ''))}
              placeholder="4–8 digits"
              className="w-full rounded bg-[#04070f] border border-[#17325a] px-3 py-2 text-center tracking-widest text-sm"
            />
            {pinStatus && <p className="text-xs text-[#9cb8df]">{pinStatus}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="px-3 py-1.5 text-xs rounded border border-[#17325a] cursor-pointer"
              >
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
                className="px-3 py-1.5 text-xs font-bold rounded text-[#04070f] cursor-pointer"
                style={{ backgroundColor: effectiveAccent }}
              >
                Verify
              </button>
            </div>
          </div>
        </div>
      )}

      <SourceDrawer open={sourceOpen} accent={effectiveAccent} onClose={() => setSourceOpen(false)} />
    </div>
  );
}
