export interface PersonaTheme {
  accent: string;
  secondary: string;
  accent_soft: string;
  glow: string;
}

export type MotionStyle = 'concentric' | 'waves' | 'loose' | 'dripping' | 'balanced';

export const GEMINI_PREBUILT_VOICES = [
  'Aoede',
  'Kore',
  'Leda',
  'Zephyr',
  'Puck',
  'Charon',
  'Fenrir',
  'Orus',
] as const;

export type GeminiVoiceName = (typeof GEMINI_PREBUILT_VOICES)[number];

export interface PersonaConfig {
  id: string;
  name: string;
  archetype: string;
  tagline: string;
  sample_line: string;
  sample_lines: string[];
  aliases: string[];
  voice: string;
  recommended_voices: string[];
  motion_style: MotionStyle;
  style: string;
  pace: string;
  pauses: string;
  style_instructions: string;
  greeting: string;
  confirm_notepad: string;
  helper_off_line: string;
  system_prompt: string;
  theme: PersonaTheme;
}

export function matchPersonaByPhrase(
  personas: PersonaConfig[],
  input: string,
): PersonaConfig | null {
  const low = input.trim().toLowerCase();
  if (!low) return null;

  for (const p of personas) {
    const tokens = [p.id.toLowerCase(), p.name.toLowerCase(), ...p.aliases.map((a) => a.toLowerCase())];
    for (const t of tokens) {
      if (t.length < 3) continue;
      if (
        low === t ||
        low.includes(`hey ${t}`) ||
        low.includes(`hi ${t}`) ||
        low.includes(`${t} mode`) ||
        low.includes(`${t} ko bulao`) ||
        low.includes(`${t} ban jao`) ||
        low.includes(`switch to ${t}`) ||
        low.includes(`call ${t}`)
      ) {
        return p;
      }
    }
  }
  return null;
}

export function parsePersonaJson(raw: string, fallbackId: string): PersonaConfig {
  const parsed = JSON.parse(raw) as Partial<PersonaConfig>;
  const validStyles: MotionStyle[] = ['concentric', 'waves', 'loose', 'dripping', 'balanced'];
  const style = parsed.motion_style && validStyles.includes(parsed.motion_style) ? parsed.motion_style : 'balanced';
  const defaultSample = parsed.sample_line ?? parsed.greeting ?? `${parsed.name ?? fallbackId} online.`;
  return {
    id: parsed.id ?? fallbackId,
    name: parsed.name ?? fallbackId,
    archetype: parsed.archetype ?? '',
    tagline: parsed.tagline ?? parsed.archetype ?? '',
    sample_line: defaultSample,
    sample_lines: Array.isArray(parsed.sample_lines) && parsed.sample_lines.length > 0 ? parsed.sample_lines : [defaultSample],
    aliases: Array.isArray(parsed.aliases) ? parsed.aliases : [fallbackId],
    voice: parsed.voice ?? 'Aoede',
    recommended_voices: Array.isArray(parsed.recommended_voices) && parsed.recommended_voices.length > 0 ? parsed.recommended_voices : [parsed.voice ?? 'Aoede'],
    motion_style: style,
    style: parsed.style ?? parsed.style_instructions ?? '',
    pace: parsed.pace ?? 'natural',
    pauses: parsed.pauses ?? 'Short breath pause after each sentence.',
    style_instructions: parsed.style_instructions ?? '',
    greeting: parsed.greeting ?? `${parsed.name ?? fallbackId} online.`,
    confirm_notepad: parsed.confirm_notepad ?? 'Notepad खोल दिया है।',
    helper_off_line: parsed.helper_off_line ?? 'Full-access helper अभी चल नहीं रहा है। Settings से Grant करो पहले।',
    system_prompt: parsed.system_prompt ?? '',
    theme: {
      accent: parsed.theme?.accent ?? '#2f7bff',
      secondary: parsed.theme?.secondary ?? '#4db2ff',
      accent_soft: parsed.theme?.accent_soft ?? 'rgba(47, 123, 255, 0.16)',
      glow: parsed.theme?.glow ?? 'rgba(77, 178, 255, 0.42)',
    },
  };
}
