export interface NarrationBeat {
  id: number;
  key: string;
  hi: string;
  en: string;
}

export const ONBOARDING_NARRATION: NarrationBeat[] = [
  { id: 1, key: 'wake', hi: 'नमस्ते, मैं Vayu हूँ। आज पहली बार जाग रही हूँ।', en: 'Hello, I am Vayu. Waking up for the very first time.' },
  { id: 2, key: 'scan', hi: 'तुम्हारा PC देख लिया। अब ये सारे काम मेरे हाथ में हैं।', en: 'I checked your PC. All of these actions are ready now.' },
  { id: 3, key: 'calibrate', hi: 'अब मैं खुद को इस PC के साथ calibrate करती हूँ।', en: 'Now I am calibrating myself to this PC.' },
  { id: 4, key: 'apps', hi: 'ये रहे तुम्हारे apps। इनमें से कोई भी बोलो, मैं खोल दूँगी।', en: 'Here are your apps. Name any one and I will open it.' },
  { id: 5, key: 'downloads', hi: 'पहले Downloads देख रही हूँ... काफ़ी कचरा जमा है। मैं ठीक कर दूँगी, बस तुम हाँ बोलो।', en: 'Checking Downloads first... quite cluttered. Say yes and I will tidy it up.' },
  { id: 6, key: 'desktop', hi: 'Desktop साफ़-सुथरा है। अच्छा लगा।', en: 'Your Desktop is neat and clean. Nice.' },
  { id: 7, key: 'volume', hi: 'अब मेरी आवाज़, थोड़ी धीरे... और थोड़ी तेज़।', en: 'Testing my voice — a little softer... and a little louder.' },
  { id: 8, key: 'voice_lock', hi: 'अब सबसे ज़रूरी चीज़, तुम्हारी आवाज़।', en: 'Now the most important part — your voice.' },
  { id: 9, key: 'room_check', hi: 'कमरा शांत है। बढ़िया।', en: 'The room is quiet. Perfect.' },
  { id: 10, key: 'wake_word', hi: 'सुन लिया। अब तुम कहीं से भी बुलाओ, मैं आ जाऊँगी।', en: 'Got it. Call me from anywhere and I will answer.' },
  { id: 11, key: 'name', hi: 'मैं तुम्हें क्या बुलाऊँ?', en: 'What should I call you?' },
  { id: 12, key: 'persona_picker', hi: 'अब तुम चुनो। मैं कैसी लगूँ?', en: 'Now you choose. Who should I be?' },
  { id: 13, key: 'connect', hi: 'अब मुझे अपनी दुनिया से जोड़ो।', en: 'Now connect me to your world.' },
];

export const NAME_CAPTURED_LINE_HI = 'अब ये नाम कभी नहीं भूलूँगी।';
export const NAME_CAPTURED_LINE_EN = 'I will never forget that name.';

export function isNotepadCommand(text: string): boolean {
  const low = text.trim().toLowerCase();
  return low.includes('notepad kholo') || low.includes('open notepad') || low.includes('notepad open');
}

export function isRiskyCommand(text: string): boolean {
  const low = text.trim().toLowerCase();
  const verbs = ['delete', 'hata do', 'mitao', 'send email', 'mail bhejo', 'private file', 'read private', 'password'];
  return verbs.some((v) => low.includes(v));
}
