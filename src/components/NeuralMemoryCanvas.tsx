import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Search, Trash2, X } from 'lucide-react';

export type MemoryType =
  | 'identity'
  | 'relationship'
  | 'preference'
  | 'schedule'
  | 'project'
  | 'device'
  | 'other';

export interface MemoryRecord {
  id: string;
  category: MemoryType | string;
  content: string;
  topic?: string;
  pinned?: boolean;
  createdAt?: string;
}

export interface HabitRecord {
  id: string;
  label: string;
  bucket: string;
  count: number;
  confidence: number;
  pinned: boolean;
  muted: boolean;
}

interface NeuralMemoryCanvasProps {
  assistantName: string;
  accentHex: string;
  memories: MemoryRecord[];
  conversationCount: number;
  habits: HabitRecord[];
  habitEnabled: boolean;
  onToggleHabitEnabled: (enabled: boolean) => void;
  onUpdateMemory: (id: string, content: string, category: MemoryType) => void;
  onDeleteMemory: (id: string) => void;
  onWipeMemories: () => void;
  onToggleHabitPin: (id: string) => void;
  onToggleHabitMute: (id: string) => void;
  onDeleteHabit: (id: string) => void;
  onWipeHabits: () => void;
  onExportHabits: () => void;
}

const MEMORY_TYPES: MemoryType[] = [
  'identity',
  'relationship',
  'preference',
  'schedule',
  'project',
  'device',
  'other',
];

const TYPE_COLORS: Record<MemoryType, string> = {
  identity: '#ffc247',
  relationship: '#ec4899',
  preference: '#a855f7',
  schedule: '#1fd1b2',
  project: '#2f8bff',
  device: '#60a5fa',
  other: '#94a3b8',
};

interface NetNode {
  id: string;
  kind: 'topic' | 'memory' | 'type' | 'persona';
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  r: number;
  color: string;
  memory?: MemoryRecord;
}

interface NetEdge {
  from: string;
  to: string;
  color: string;
}

function normalizeType(cat: string): MemoryType {
  const low = cat.toLowerCase().trim();
  if (MEMORY_TYPES.includes(low as MemoryType)) return low as MemoryType;
  if (low === 'fact' || low === 'facts') return 'identity';
  return 'other';
}

export function NeuralMemoryCanvas({
  assistantName,
  accentHex,
  memories,
  conversationCount,
  habits,
  habitEnabled,
  onToggleHabitEnabled,
  onUpdateMemory,
  onDeleteMemory,
  onWipeMemories,
  onToggleHabitPin,
  onToggleHabitMute,
  onDeleteHabit,
  onWipeHabits,
  onExportHabits,
}: NeuralMemoryCanvasProps) {
  const [subTab, setSubTab] = useState<'network' | 'habits'>('network');
  const [selectedType, setSelectedType] = useState<MemoryType | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editType, setEditType] = useState<MemoryType>('identity');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodesRef = useRef<NetNode[]>([]);
  const edgesRef = useRef<NetEdge[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedMemoryId;

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      const mType = normalizeType(m.category);
      if (selectedType !== 'all' && mType !== selectedType) return false;
      if (q && !m.content.toLowerCase().includes(q) && !(m.topic || '').toLowerCase().includes(q) && !mType.includes(q)) {
        return false;
      }
      return true;
    });
  }, [memories, selectedType, searchQuery]);

  const selectedMemory = useMemo(
    () => memories.find((m) => m.id === selectedMemoryId) || null,
    [memories, selectedMemoryId],
  );

  useEffect(() => {
    if (selectedMemory) {
      setEditText(selectedMemory.content);
      setEditType(normalizeType(selectedMemory.category));
    }
  }, [selectedMemory]);

  const graphStats = useMemo(() => {
    const topics = new Set(
      memories.map((m) => (m.topic || m.content.split(/\s+/)[0] || 'general').toLowerCase()),
    );
    const activeTypes = new Set(memories.map((m) => normalizeType(m.category)));
    const neurons = 1 + MEMORY_TYPES.length + memories.length + topics.size;
    const synapses = MEMORY_TYPES.length + memories.length * 2 + Math.max(0, activeTypes.size);
    return {
      synapses,
      neurons,
      facts: memories.length,
      conversations: conversationCount,
    };
  }, [memories, conversationCount]);

  useEffect(() => {
    if (subTab !== 'network') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (!rect) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(360, Math.round(rect.width * dpr));
      canvas.height = Math.max(240, Math.round(rect.height * dpr));
    };
    resize();
    window.addEventListener('resize', resize);

    let rafId = 0;
    let t = 0;
    let last = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;

      const W = canvas.width;
      const H = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      // Compute layout columns: topics (12%) -> memories (38%) -> types (67%) -> persona (88%)
      const nodes: NetNode[] = [];
      const edges: NetEdge[] = [];

      const personaNode: NetNode = {
        id: 'persona-core',
        kind: 'persona',
        label: assistantName.toUpperCase(),
        x: W * 0.87,
        y: H * 0.5,
        r: 22 * dpr,
        color: accentHex,
      };
      nodes.push(personaNode);

      const typeGap = H / (MEMORY_TYPES.length + 1);
      MEMORY_TYPES.forEach((tp, idx) => {
        const y = typeGap * (idx + 1);
        const col = TYPE_COLORS[tp];
        const tn: NetNode = {
          id: `type-${tp}`,
          kind: 'type',
          label: tp.toUpperCase(),
          x: W * 0.66,
          y,
          r: (selectedType === tp ? 11 : 8) * dpr,
          color: col,
        };
        nodes.push(tn);
        edges.push({ from: tn.id, to: personaNode.id, color: col });
      });

      const displayMems = filteredMemories.slice(0, 18);
      const topicMap = new Map<string, string[]>();
      if (displayMems.length > 0) {
        const mGap = H / (displayMems.length + 1);
        displayMems.forEach((m, idx) => {
          const tp = normalizeType(m.category);
          const col = TYPE_COLORS[tp];
          const node: NetNode = {
            id: `mem-${m.id}`,
            kind: 'memory',
            label: m.content.length > 26 ? `${m.content.slice(0, 25)}…` : m.content,
            sublabel: tp,
            x: W * 0.38,
            y: mGap * (idx + 1) + Math.sin(t * 0.9 + idx) * 2.5 * dpr,
            r: (selectedIdRef.current === m.id ? 9.5 : 6.2) * dpr,
            color: col,
            memory: m,
          };
          nodes.push(node);
          edges.push({ from: node.id, to: `type-${tp}`, color: col });

          const topicKey = (m.topic || m.content.split(/\s+/)[0] || tp).slice(0, 14).toUpperCase();
          const list = topicMap.get(topicKey) || [];
          list.push(node.id);
          topicMap.set(topicKey, list);
        });

        const topics = Array.from(topicMap.entries()).slice(0, 10);
        const topGap = H / (topics.length + 1);
        topics.forEach(([topicLabel, memIds], idx) => {
          const tId = `topic-${topicLabel}`;
          nodes.push({
            id: tId,
            kind: 'topic',
            label: topicLabel,
            x: W * 0.13,
            y: topGap * (idx + 1),
            r: 5.5 * dpr,
            color: '#c084fc',
          });
          memIds.forEach((mId) => {
            edges.push({ from: tId, to: mId, color: '#ec4899' });
          });
        });
      }

      nodesRef.current = nodes;
      edgesRef.current = edges;
      const byId = new Map(nodes.map((n) => [n.id, n]));

      // Clear deep navy space background
      ctx.fillStyle = '#050a16';
      ctx.fillRect(0, 0, W, H);

      const bgGrad = ctx.createRadialGradient(W * 0.65, H * 0.5, 20, W * 0.65, H * 0.5, W * 0.55);
      bgGrad.addColorStop(0, 'rgba(139, 92, 246, 0.14)');
      bgGrad.addColorStop(0.5, 'rgba(236, 72, 153, 0.05)');
      bgGrad.addColorStop(1, 'rgba(5, 10, 22, 0)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Draw flowing purple-pink bezier synapses + travelling signal pulses
      edges.forEach((edge, i) => {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) return;
        const cx1 = a.x + (b.x - a.x) * 0.45;
        const cx2 = a.x + (b.x - a.x) * 0.58;
        const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
        grad.addColorStop(0, 'rgba(168, 85, 247, 0.28)');
        grad.addColorStop(0.5, 'rgba(236, 72, 153, 0.42)');
        grad.addColorStop(1, `${edge.color}77`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.2 * dpr;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.bezierCurveTo(cx1, a.y, cx2, b.y, b.x, b.y);
        ctx.stroke();

        // Travelling signal pulse dot along cubic bezier
        const u = (t * (0.28 + (i % 5) * 0.05) + i * 0.17) % 1;
        const inv = 1 - u;
        const px =
          inv * inv * inv * a.x +
          3 * inv * inv * u * cx1 +
          3 * inv * u * u * cx2 +
          u * u * u * b.x;
        const py =
          inv * inv * inv * a.y +
          3 * inv * inv * u * a.y +
          3 * inv * u * u * b.y +
          u * u * u * b.y;
        ctx.fillStyle = '#f9a8d4';
        ctx.beginPath();
        ctx.arc(px, py, 2.2 * dpr, 0, Math.PI * 2);
        ctx.fill();
      });

      // Draw neurons
      nodes.forEach((n) => {
        const glow = ctx.createRadialGradient(n.x, n.y, 1, n.x, n.y, n.r * 2.8);
        glow.addColorStop(0, `${n.color}cc`);
        glow.addColorStop(0.45, `${n.color}38`);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r * 2.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = n.kind === 'persona' ? '#e6f0ff' : n.color;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fill();

        if (n.kind === 'memory' && n.memory?.id === selectedIdRef.current) {
          ctx.strokeStyle = '#ffc247';
          ctx.lineWidth = 2 * dpr;
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.r + 5 * dpr, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.font = `${n.kind === 'persona' ? '700' : '600'} ${
          (n.kind === 'persona' ? 13 : 10.5) * dpr
        }px Rajdhani, system-ui, sans-serif`;
        ctx.fillStyle = n.kind === 'persona' ? '#e6f0ff' : 'rgba(230,240,255,0.88)';
        ctx.textAlign = n.kind === 'topic' ? 'right' : 'center';
        ctx.textBaseline = 'middle';
        if (n.kind === 'topic') {
          ctx.fillText(n.label, n.x - 12 * dpr, n.y);
        } else {
          ctx.fillText(n.label, n.x, n.y + n.r + 12 * dpr);
        }
      });

      // Column headers
      ctx.font = `600 ${10 * dpr}px Rajdhani, system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(148,163,184,0.52)';
      ctx.textAlign = 'center';
      ctx.fillText('TOPICS', W * 0.13, 18 * dpr);
      ctx.fillText('MEMORIES', W * 0.38, 18 * dpr);
      ctx.fillText('TYPES', W * 0.66, 18 * dpr);
      ctx.fillText('CORE', W * 0.87, 18 * dpr);

      if (displayMems.length === 0) {
        ctx.font = `500 ${14 * dpr}px Rajdhani, system-ui, sans-serif`;
        ctx.fillStyle = 'rgba(230,240,255,0.62)';
        ctx.textAlign = 'center';
        ctx.fillText(
          'No memories stored yet — speak "yaad rakhna ..." with mic active.',
          W * 0.36,
          H * 0.5,
        );
      }

      rafId = requestAnimationFrame(draw);
    };

    const handleClick = (evt: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const mx = (evt.clientX - rect.left) * dpr;
      const my = (evt.clientY - rect.top) * dpr;
      for (const n of nodesRef.current) {
        if (n.kind === 'memory' && n.memory && Math.hypot(mx - n.x, my - n.y) < 18 * dpr) {
          setSelectedMemoryId(n.memory.id);
          return;
        }
        if (n.kind === 'type' && Math.hypot(mx - n.x, my - n.y) < 18 * dpr) {
          const tp = n.id.replace('type-', '') as MemoryType;
          setSelectedType((prev) => (prev === tp ? 'all' : tp));
          return;
        }
      }
    };

    canvas.addEventListener('click', handleClick);
    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('click', handleClick);
    };
  }, [subTab, filteredMemories, assistantName, accentHex, selectedType]);

  return (
    <div className="h-full flex flex-col gap-2.5 overflow-hidden">
      {/* Top bar: stats + network/habits switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="office-glass px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[#7fa3d4]">Synapses</span>
            <strong className="text-[#e6f0ff]">{graphStats.synapses}</strong>
          </div>
          <div className="office-glass px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[#7fa3d4]">Neurons</span>
            <strong className="text-[#e6f0ff]">{graphStats.neurons}</strong>
          </div>
          <div className="office-glass px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[#7fa3d4]">Facts</span>
            <strong className="text-[#ffc247]">{graphStats.facts}</strong>
          </div>
          <div className="office-glass px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[#7fa3d4]">Conversations</span>
            <strong className="text-[#e6f0ff]">{graphStats.conversations}</strong>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('network')}
            className="px-2.5 py-1 text-xs font-semibold rounded-[8px] border cursor-pointer"
            style={{
              backgroundColor: subTab === 'network' ? `${accentHex}2a` : 'rgba(10,22,40,0.8)',
              borderColor: subTab === 'network' ? accentHex : '#17325a',
              color: subTab === 'network' ? '#e6f0ff' : '#8da9d4',
            }}
          >
            Neural Graph
          </button>
          <button
            type="button"
            onClick={() => setSubTab('habits')}
            className="px-2.5 py-1 text-xs font-semibold rounded-[8px] border cursor-pointer"
            style={{
              backgroundColor: subTab === 'habits' ? `${accentHex}2a` : 'rgba(10,22,40,0.8)',
              borderColor: subTab === 'habits' ? accentHex : '#17325a',
              color: subTab === 'habits' ? '#e6f0ff' : '#8da9d4',
            }}
          >
            Mere habits ({habits.length})
          </button>
        </div>
      </div>

      {subTab === 'network' ? (
        <>
          {/* Search + Type filter chips */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative flex-1 min-w-[160px] max-w-[260px]">
              <Search className="w-3.5 h-3.5 text-[#7fa3d4] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search memories..."
                className="w-full pl-8 pr-2.5 py-1 text-xs rounded-[8px] bg-[#07101f] border border-[#17325a] text-[#e6f0ff] placeholder:text-[#5c7ba6] focus:outline-none focus:border-[#2f8bff]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setSelectedType('all')}
                className="px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer"
                style={{
                  borderColor: selectedType === 'all' ? accentHex : '#17325a',
                  backgroundColor: selectedType === 'all' ? `${accentHex}24` : 'transparent',
                  color: selectedType === 'all' ? '#e6f0ff' : '#8da9d4',
                }}
              >
                all
              </button>
              {MEMORY_TYPES.map((tp) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => setSelectedType(tp)}
                  className="px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer"
                  style={{
                    borderColor: selectedType === tp ? TYPE_COLORS[tp] : '#17325a',
                    backgroundColor: selectedType === tp ? `${TYPE_COLORS[tp]}24` : 'transparent',
                    color: selectedType === tp ? TYPE_COLORS[tp] : '#8da9d4',
                  }}
                >
                  {tp}
                </button>
              ))}
            </div>
            {memories.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedMemoryId(null);
                  onWipeMemories();
                }}
                className="ml-auto px-2 py-0.5 text-[11px] rounded border border-red-500/40 text-red-300 hover:bg-red-500/15 cursor-pointer"
              >
                Wipe all
              </button>
            )}
          </div>

          {/* Living Canvas + Inspector */}
          <div className="relative flex-1 min-h-[210px] rounded-[10px] border border-[#17325a] overflow-hidden bg-[#050a16]">
            <canvas ref={canvasRef} className="w-full h-full block cursor-pointer" aria-label="Living Neural Memory Network" />

            {selectedMemory && (
              <div className="absolute right-3 top-3 w-[min(270px,90%)] office-glass p-3 space-y-2 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider font-semibold text-[#ffc247]">
                    Inspect Neuron
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedMemoryId(null)}
                    className="text-[#8da9d4] hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <textarea
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  rows={2}
                  className="w-full rounded bg-[#050c18] border border-[#17325a] p-1.5 text-xs text-[#e6f0ff] focus:outline-none focus:border-[#2f8bff]"
                />
                <select
                  value={editType}
                  onChange={(e) => setEditType(e.target.value as MemoryType)}
                  className="w-full rounded bg-[#050c18] border border-[#17325a] px-2 py-1 text-xs text-[#e6f0ff]"
                >
                  {MEMORY_TYPES.map((tp) => (
                    <option key={tp} value={tp}>
                      {tp}
                    </option>
                  ))}
                </select>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteMemory(selectedMemory.id);
                      setSelectedMemoryId(null);
                    }}
                    className="px-2 py-1 text-[11px] rounded border border-red-500/40 text-red-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (editText.trim()) {
                        onUpdateMemory(selectedMemory.id, editText.trim(), editType);
                      }
                    }}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded text-[#04070f] inline-flex items-center gap-1 cursor-pointer"
                    style={{ backgroundColor: accentHex }}
                  >
                    <Check className="w-3 h-3" />
                    Save
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="flex-1 overflow-y-auto office-glass p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#e6f0ff]">
                Main tumhare PC use karne ke tareeke se seekhun?
              </h3>
              <p className="text-xs text-[#8da9d4]">
                Local encrypted SQLite only (default OFF). Never records keystrokes, screen contents, private window titles, passwords, clipboard, or full URLs.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={habitEnabled}
                onChange={(e) => onToggleHabitEnabled(e.target.checked)}
              />
              <span style={{ color: habitEnabled ? '#1fd1b2' : '#8da9d4' }}>
                {habitEnabled ? 'ON (local)' : 'OFF'}
              </span>
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onExportHabits}
              className="px-2.5 py-1 text-xs rounded border border-[#17325a] hover:border-[#2f8bff] cursor-pointer"
            >
              Export JSON
            </button>
            <button
              type="button"
              onClick={onWipeHabits}
              className="px-2.5 py-1 text-xs rounded border border-red-500/40 text-red-300 cursor-pointer"
            >
              Sab clear karo
            </button>
          </div>
          <div className="space-y-2">
            {habits.length === 0 ? (
              <p className="text-xs text-[#7fa3d4] py-6 text-center">
                Abhi koi habit pattern record nahi hua hai. Windows .exe me opt-in enable hone par yahan real routines dikhengi.
              </p>
            ) : (
              habits.map((h) => (
                <div
                  key={h.id}
                  className="rounded-[8px] border border-[#17325a] bg-[#07101f] p-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-[#e6f0ff]">
                      {h.pinned ? '★ ' : ''}
                      {h.label}
                    </div>
                    <div className="text-[11px] text-[#7fa3d4]">
                      {h.bucket} · {h.count}x · {Math.round(h.confidence * 100)}%
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleHabitPin(h.id)}
                      className="px-2 py-0.5 rounded border border-[#17325a] cursor-pointer"
                    >
                      {h.pinned ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleHabitMute(h.id)}
                      className="px-2 py-0.5 rounded border border-[#17325a] cursor-pointer"
                    >
                      {h.muted ? 'Unmute' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteHabit(h.id)}
                      className="px-2 py-0.5 rounded border border-red-500/40 text-red-300 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3 inline mr-0.5" />
                      Del
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
