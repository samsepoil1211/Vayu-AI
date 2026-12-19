import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { matchPersonaByPhrase, parsePersonaJson } from './personas';
import {
  computeBands,
  computeRms,
  detectPitchHz,
  detectSyllablePeak,
  easeValue,
  estimateSpeechDurationMs,
  estimateWordIndex,
  normalizePitch,
} from './audioAnalysis';
import { buildZip, crc32 } from './zip';
import {
  isSubscriptionOAuthToken,
  mapHttpError,
  pickGeminiModels,
  scrubSecrets,
  validateVoiceSample,
} from './brainConnect';
import {
  ONBOARDING_NARRATION,
  isNotepadCommand,
  isRiskyCommand,
} from './onboardingScript';

const personas = ['jarvis', 'friday', 'ultron', 'venom', 'default'].map((id) =>
  parsePersonaJson(fs.readFileSync(path.resolve('vayu/personas', `${id}.json`), 'utf8'), id),
);

test('loads all five persona JSON configs with voice and theme', () => {
  assert.equal(personas.length, 5);
  assert.deepEqual(
    personas.map((p) => p.name),
    ['Jarvis', 'Friday', 'Ultron', 'Venom', 'Vayu'],
  );
  const expectedAccents: Record<string, string> = {
    default: '#2f7bff',
    friday: '#1fd1b2',
    venom: '#8b5cf6',
    jarvis: '#f5a524',
    ultron: '#ef3b3b',
  };
  for (const p of personas) {
    assert.ok(p.voice.length > 0);
    assert.equal(p.theme.accent, expectedAccents[p.id]);
    assert.ok(p.tagline.length > 5);
    assert.ok(p.system_prompt.length > 20);
    assert.ok(p.style.length > 10);
    assert.ok(p.pace.length > 3);
    assert.ok(p.pauses.length > 5);
    assert.ok(p.sample_lines.length >= 1);
    assert.ok(p.recommended_voices.length >= 1);
    assert.ok(p.confirm_notepad.length > 5);
    assert.ok(p.helper_off_line.length > 10);
  }
  const vayu = personas.find((p) => p.id === 'default')!;
  assert.equal(vayu.voice, 'Aoede');
});

test('matches voice switching and Hey <persona> wake phrases in English and Hinglish', () => {
  assert.equal(matchPersonaByPhrase(personas, 'Jarvis mode')?.id, 'jarvis');
  assert.equal(matchPersonaByPhrase(personas, 'Hey Jarvis, क्या तुम online हो?')?.id, 'jarvis');
  assert.equal(matchPersonaByPhrase(personas, 'Friday ko bulao')?.id, 'friday');
  assert.equal(matchPersonaByPhrase(personas, 'Venom ban jao')?.id, 'venom');
  assert.equal(matchPersonaByPhrase(personas, 'Hey Ultron')?.id, 'ultron');
  assert.equal(matchPersonaByPhrase(personas, 'Hey Vayu')?.id, 'default');
  assert.equal(matchPersonaByPhrase(personas, 'what time is it'), null);
});

test('buildZip produces valid PK zip header and deterministic CRC32', () => {
  const bytes = buildZip([{ path: 'vayu/README.md', content: 'Hello Vayu' }]);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('runtime config files parse with expected adaptive canvas and tool fields', () => {
  const appCfgRaw = fs.readFileSync(path.resolve('vayu/config/app.json'), 'utf8');
  const appCfg = JSON.parse(appCfgRaw);
  const toolsCfg = JSON.parse(fs.readFileSync(path.resolve('vayu/config/tools.json'), 'utf8'));
  assert.ok(appCfg.wake_word.length > 0);
  assert.ok(appCfg.canvas.budgets.low < appCfg.canvas.budgets.high);
  assert.ok(appCfg.reconnect.max_attempts >= 1);
  assert.equal(appCfg.voice_auth.default_strictness, 0.7);
  assert.equal(/gemini-helium|gemini-4-live|claude-sonnet-4-20250514/.test(appCfgRaw), false);
  assert.ok(Array.isArray(toolsCfg.disabled));
  assert.ok(Array.isArray(toolsCfg.require_confirmation));
});

test('all five personas define expected motion_style for voice-reactive center', () => {
  const byId = Object.fromEntries(personas.map((p) => [p.id, p.motion_style]));
  assert.equal(byId.jarvis, 'concentric');
  assert.equal(byId.friday, 'waves');
  assert.equal(byId.ultron, 'loose');
  assert.equal(byId.venom, 'dripping');
  assert.equal(byId.default, 'balanced');
});

test('audioAnalysis computes RMS, frequency bands, pitch, easing, peaks, and word timing', () => {
  const sampleRate = 16000;
  const freqHz = 220;
  const sine = new Float32Array(1024);
  for (let i = 0; i < sine.length; i++) {
    sine[i] = 0.5 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  const rms = computeRms(sine);
  assert.ok(rms > 0.34 && rms < 0.37);

  const detectedHz = detectPitchHz(sine, sampleRate);
  assert.ok(Math.abs(detectedHz - freqHz) < 12, `expected ~220Hz, got ${detectedHz}`);
  assert.equal(detectPitchHz(new Float32Array(1024), sampleRate), 0);
  assert.ok(normalizePitch(detectedHz) > 0.4 && normalizePitch(detectedHz) < 0.6);

  const bins = new Uint8Array(64);
  bins.fill(200, 0, 8);
  bins.fill(100, 8, 33);
  bins.fill(50, 33, 64);
  const bands = computeBands(bins);
  assert.ok(bands.bass > bands.mid && bands.mid > bands.treble);

  assert.equal(easeValue(0, 1, 0.25), 0.25);
  assert.equal(detectSyllablePeak(0.22, 0.08, 180, 1000, 500), true);
  assert.equal(detectSyllablePeak(0.22, 0.08, 180, 1000, 900), false);
  assert.equal(estimateWordIndex(4, 0, 1000), 0);
  assert.equal(estimateWordIndex(4, 520, 1000), 2);
  assert.equal(estimateWordIndex(4, 1500, 1000), 3);
  assert.ok(estimateSpeechDurationMs('one two three four') >= 1200);
});

test('brainConnect maps errors, picks real models, rejects OAuth tokens, scrubs secrets, and validates audio', () => {
  assert.equal(mapHttpError(400), 'Key galat hai');
  assert.equal(mapHttpError(401), 'Key reject hui');
  assert.equal(mapHttpError(403), 'Key reject hui');
  assert.equal(mapHttpError(404), 'Model nahi mila');
  assert.equal(mapHttpError(429), 'Quota khatam');
  assert.equal(mapHttpError(0), 'Internet nahi hai');

  assert.equal(isSubscriptionOAuthToken('sk-ant-oat01-abc'), true);
  assert.equal(isSubscriptionOAuthToken('sk-ant-api03-realkey'), false);

  const picked = pickGeminiModels([
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-native-audio-preview-12-2025', supportedGenerationMethods: ['bidiGenerateContent'] },
  ]);
  assert.equal(picked.textModel, 'gemini-2.5-flash');
  assert.equal(picked.liveModel, 'gemini-2.5-flash-native-audio-preview-12-2025');

  const scrubbed = scrubSecrets('bad AIzaSyFakeKey12345678901234567890 and sk-ant-api03-secretvalue?key=abc');
  assert.equal(scrubbed.includes('AIza'), false);
  assert.equal(scrubbed.includes('sk-ant-api03'), false);
  assert.equal(scrubbed.includes('key=abc'), false);

  assert.equal(validateVoiceSample(new Float32Array(2048)).ok, false);
  const clipped = new Float32Array(2048).fill(0.99);
  assert.equal(validateVoiceSample(clipped).ok, false);
  const speech = new Float32Array(2048);
  for (let i = 0; i < speech.length; i++) speech[i] = 0.2 * Math.sin(i * 0.1);
  assert.equal(validateVoiceSample(speech).ok, true);
});

test('onboarding narration has 13 Devanagari+Latin Hinglish beats and command classifiers work', () => {
  assert.equal(ONBOARDING_NARRATION.length, 13);
  assert.ok(/[\u0900-\u097F]/.test(ONBOARDING_NARRATION[0].hi));
  assert.ok(ONBOARDING_NARRATION[0].hi.includes('Vayu'));
  assert.equal(isNotepadCommand('Notepad kholo'), true);
  assert.equal(isNotepadCommand('please open notepad'), true);
  assert.equal(isNotepadCommand('what time is it'), false);
  assert.equal(isRiskyCommand('delete my files'), true);
  assert.equal(isRiskyCommand('read private file'), true);
  assert.equal(isRiskyCommand('Notepad kholo'), false);
});



