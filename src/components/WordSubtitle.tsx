import { useEffect, useMemo, useState } from 'react';

interface WordSubtitleProps {
  text: string;
  accentHex: string;
  highlightNames?: string[];
  goldName?: string;
  glassPill?: boolean;
  className?: string;
  wordIntervalMs?: number;
  maxWidthClass?: string;
}

function cleanToken(word: string): string {
  return word.replace(/[.,!?;:"'()…]/g, '').toLowerCase();
}

export function WordSubtitle({
  text,
  accentHex,
  highlightNames = [],
  goldName = '',
  glassPill = false,
  className = '',
  wordIntervalMs = 115,
  maxWidthClass = 'max-w-4xl',
}: WordSubtitleProps) {
  const words = useMemo(() => text.trim().split(/\s+/).filter(Boolean), [text]);
  const [shown, setShown] = useState(words.length);

  useEffect(() => {
    setShown(0);
    if (words.length === 0) return;
    let count = 0;
    const step = () => {
      count += 1;
      setShown(count);
      if (count < words.length) {
        timer = window.setTimeout(step, wordIntervalMs);
      }
    };
    let timer = window.setTimeout(step, 40);
    return () => window.clearTimeout(timer);
  }, [text, wordIntervalMs, words.length]);

  const accentSet = useMemo(
    () => new Set(highlightNames.map((n) => n.trim().toLowerCase()).filter(Boolean)),
    [highlightNames],
  );
  const goldTokens = useMemo(
    () => new Set(goldName.trim().toLowerCase().split(/\s+/).filter(Boolean)),
    [goldName],
  );

  return (
    <div
      className={`${maxWidthClass} mx-auto text-center px-4 ${
        glassPill
          ? 'py-2.5 px-6 rounded-full bg-[#0a1628]/80 border border-white/15 backdrop-blur-md shadow-[0_0_28px_rgba(4,7,15,0.65)]'
          : ''
      } ${className}`}
      aria-live="polite"
    >
      <p
        className={`${glassPill ? 'text-[18px] sm:text-[22px] text-[#e6f0ff] font-medium leading-snug' : 'vayu-subtitle-glow'} line-clamp-2`}
      >
        {words.slice(0, shown).map((w, i) => {
          const norm = cleanToken(w);
          const isGold = goldTokens.size > 0 && goldTokens.has(norm);
          const isAccent = !isGold && accentSet.has(norm);
          const style = isGold
            ? { color: '#ffc247', textShadow: '0 0 22px rgba(255,194,71,0.55)' }
            : isAccent
              ? { color: accentHex, textShadow: `0 0 24px ${accentHex}aa` }
              : undefined;
          return (
            <span
              key={`${text.slice(0, 12)}-${i}-${w}`}
              className="vayu-word-reveal mr-[0.26em] last:mr-0"
              style={style}
            >
              {w}
            </span>
          );
        })}
      </p>
    </div>
  );
}
