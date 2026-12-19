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

const personas = ['jarvis', 'friday', 'ultron', 'venom', 'default'].map((id) =>
  parsePersonaJson(fs.readFileSync(path.resolve('vayu/personas', `${id}.json`), 'utf8'), id),
);

test('loads all five persona JSON configs with voice and theme', () => {
  assert.equal(personas.length, 5);
  assert.deepEqual(
    personas.map((p) => p.name),
    ['Jarvis', 'Friday', 'Ultron', 'Venom', 'Vayu'],
  );
  for (const p of personas) {
    assert.ok(p.voice.length > 0);
    assert.ok(p.theme.accent.startsWith('#'));
    assert.ok(p.system_prompt.length > 20);
  }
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
  const appCfg = JSON.parse(fs.readFileSync(path.resolve('vayu/config/app.json'), 'utf8'));
  const toolsCfg = JSON.parse(fs.readFileSync(path.resolve('vayu/config/tools.json'), 'utf8'));
  assert.ok(appCfg.wake_word.length > 0);
  assert.ok(appCfg.canvas.budgets.low < appCfg.canvas.budgets.high);
  assert.ok(appCfg.reconnect.max_attempts >= 1);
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

