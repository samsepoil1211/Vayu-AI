import { useState } from 'react';
import { Check, Copy, Download, FileCode2, X } from 'lucide-react';
import { PROJECT_FILES, type ProjectFile } from '../utils/projectFiles';
import { buildZip } from '../utils/zip';

interface SourceDrawerProps {
  open: boolean;
  accent: string;
  onClose: () => void;
}

export function SourceDrawer({ open, accent, onClose }: SourceDrawerProps) {
  const [selected, setSelected] = useState<ProjectFile>(PROJECT_FILES[0]);
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const groups = Array.from(new Set(PROJECT_FILES.map((f) => f.group)));

  const handleCopy = async () => {
    await navigator.clipboard.writeText(selected.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const handleDownloadFile = () => {
    const blob = new Blob([selected.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = selected.path.split('/').pop() ?? 'file.txt';
    a.click();
    URL.revokeObjectURL(url);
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
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Vayu Complete Source Code"
    >
      <div className="w-full max-w-5xl h-[84vh] bg-[#080a0f] border border-white/15 rounded-xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <FileCode2 className="w-4 h-4" style={{ color: accent }} />
            <h2 className="text-sm font-medium tracking-wide">
              Vayu Desktop Source ({PROJECT_FILES.length} files)
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadZip}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-black cursor-pointer transition-opacity hover:opacity-90"
              style={{ backgroundColor: accent }}
            >
              <Download className="w-3.5 h-3.5" />
              Download ZIP
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close source viewer"
              className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex min-h-0 flex-col md:flex-row">
          <nav
            aria-label="Project files"
            className="w-full md:w-64 border-b md:border-b-0 md:border-r border-white/10 overflow-y-auto p-3 space-y-4 max-h-48 md:max-h-none"
          >
            {groups.map((group) => (
              <div key={group}>
                <div className="text-[10px] uppercase tracking-[0.14em] text-zinc-500 px-2 mb-1.5">
                  {group}
                </div>
                <ul className="space-y-0.5">
                  {PROJECT_FILES.filter((f) => f.group === group).map((file) => {
                    const active = file.path === selected.path;
                    return (
                      <li key={file.path}>
                        <button
                          type="button"
                          onClick={() => setSelected(file)}
                          className={`w-full text-left px-2 py-1.5 rounded text-xs truncate cursor-pointer transition-colors ${
                            active
                              ? 'bg-white/10 text-white'
                              : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
                          }`}
                          style={active ? { borderLeft: `2px solid ${accent}` } : undefined}
                        >
                          {file.path}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="flex items-center justify-between px-4 py-2 border-b border-white/10 bg-black/40">
              <span className="font-mono text-xs text-zinc-300 truncate">{selected.path}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border border-white/15 text-zinc-300 hover:text-white cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadFile}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border border-white/15 text-zinc-300 hover:text-white cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  File
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-4 text-[12px] leading-relaxed font-mono text-zinc-200 bg-black select-text">
              <code>{selected.content}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
