export interface PersonaTheme {
  accent: string;
  secondary: string;
  accent_soft: string;
  glow: string;
}

export type MotionStyle = 'concentric' | 'waves' | 'loose' | 'dripping' | 'balanced';

export interface PersonaConfig {
  id: string;
  name: string;
  archetype: string;
  aliases: string[];
  voice: string;
  motion_style: MotionStyle;
  style_instructions: string;
  greeting: string;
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
  return {
    id: parsed.id ?? fallbackId,
    name: parsed.name ?? fallbackId,
    archetype: parsed.archetype ?? '',
    aliases: Array.isArray(parsed.aliases) ? parsed.aliases : [fallbackId],
    voice: parsed.voice ?? 'Charon',
    motion_style: style,
    style_instructions: parsed.style_instructions ?? '',
    greeting: parsed.greeting ?? `${parsed.name ?? fallbackId} online.`,
    system_prompt: parsed.system_prompt ?? '',
    theme: {
      accent: parsed.theme?.accent ?? '#67e8f9',
      secondary: parsed.theme?.secondary ?? '#3b82f6',
      accent_soft: parsed.theme?.accent_soft ?? 'rgba(103, 232, 249, 0.16)',
      glow: parsed.theme?.glow ?? 'rgba(103, 232, 249, 0.38)',
    },
  };
}
