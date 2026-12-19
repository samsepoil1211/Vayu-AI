(function () {
  let inputCtx = null;
  let outputCtx = null;
  let micStream = null;
  let processor = null;
  let sourceNode = null;
  let inputAnalyser = null;
  let outputAnalyser = null;
  let nextStartTime = 0;
  let activeSources = [];
  let micActive = false;
  let speakerCooldownUntil = 0;

  function floatToPcm16Base64(float32) {
    const pcm = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const bytes = new Uint8Array(pcm.buffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function base64Pcm16ToFloat32(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const view = new Int16Array(bytes.buffer);
    const out = new Float32Array(view.length);
    for (let i = 0; i < view.length; i++) out[i] = view[i] / 0x8000;
    return out;
  }

  function ensureOutputCtx() {
    if (!outputCtx) {
      outputCtx = new AudioContext({ sampleRate: 24000 });
      outputAnalyser = outputCtx.createAnalyser();
      outputAnalyser.fftSize = 1024;
      outputAnalyser.smoothingTimeConstant = 0.72;
      outputAnalyser.connect(outputCtx.destination);
    }
    if (outputCtx.state === "suspended") outputCtx.resume();
    return outputCtx;
  }

  function isSpeakerActive() {
    return activeSources.length > 0 || Date.now() < speakerCooldownUntil;
  }

  async function startMic(onChunk, onLevel) {
    if (micActive) return;
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 16000,
      },
    });
    inputCtx = new AudioContext({ sampleRate: 16000 });
    sourceNode = inputCtx.createMediaStreamSource(micStream);
    inputAnalyser = inputCtx.createAnalyser();
    inputAnalyser.fftSize = 1024;
    inputAnalyser.smoothingTimeConstant = 0.76;
    processor = inputCtx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (evt) => {
      if (!micActive) return;
      // Ignore audio played by the PC's own speakers (+350ms tail cooldown).
      if (isSpeakerActive()) return;
      const samples = evt.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      if (onLevel) onLevel(rms);
      if (onChunk) onChunk(floatToPcm16Base64(samples), rms);
    };
    sourceNode.connect(inputAnalyser);
    sourceNode.connect(processor);
    processor.connect(inputCtx.destination);
    micActive = true;
  }

  function stopMic() {
    micActive = false;
    if (processor) {
      processor.disconnect();
      processor.onaudioprocess = null;
      processor = null;
    }
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (inputCtx) {
      inputCtx.close().catch(() => {});
      inputCtx = null;
    }
    inputAnalyser = null;
  }

  function playPcm24(b64, onLevel) {
    const ctx = ensureOutputCtx();
    const samples = base64Pcm16ToFloat32(b64);
    const buffer = ctx.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(samples, 0);

    let peak = 0;
    for (let i = 0; i < samples.length; i += 8) {
      const v = Math.abs(samples[i]);
      if (v > peak) peak = v;
    }
    if (onLevel) onLevel(peak);

    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(outputAnalyser || ctx.destination);
    const now = ctx.currentTime;
    if (nextStartTime < now + 0.02) nextStartTime = now + 0.04;
    node.start(nextStartTime);
    nextStartTime += buffer.duration;
    speakerCooldownUntil = Math.max(speakerCooldownUntil, Date.now() + buffer.duration * 1000 + 350);
    activeSources.push(node);
    node.onended = () => {
      activeSources = activeSources.filter((s) => s !== node);
      speakerCooldownUntil = Date.now() + 350;
    };
  }

  function stopPlayback() {
    activeSources.forEach((node) => {
      try {
        node.stop();
      } catch {
        // Already stopped.
      }
    });
    activeSources = [];
    nextStartTime = 0;
    speakerCooldownUntil = Date.now() + 250;
  }

  async function recordSample(durationMs = 2400) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, sampleRate: 16000 },
    });
    const ctx = new AudioContext({ sampleRate: 16000 });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const chunks = [];
    let total = 0;
    proc.onaudioprocess = (evt) => {
      const copy = new Float32Array(evt.inputBuffer.getChannelData(0));
      chunks.push(copy);
      total += copy.length;
    };
    src.connect(proc);
    proc.connect(ctx.destination);
    await new Promise((r) => setTimeout(r, durationMs));
    proc.disconnect();
    src.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();

    const merged = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return floatToPcm16Base64(merged);
  }

  async function probeMicLevel(durationMs = 1800) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let maxRms = 0;
    const end = Date.now() + durationMs;
    while (Date.now() < end) {
      analyser.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const rms = Math.sqrt(s / buf.length);
      if (rms > maxRms) maxRms = rms;
      await new Promise((r) => setTimeout(r, 60));
    }
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();
    const db = maxRms > 0.0001 ? Math.round(20 * Math.log10(maxRms)) : -80;
    return { rms: Number(maxRms.toFixed(4)), db };
  }

  function playTestChime() {
    const ctx = ensureOutputCtx();
    const now = ctx.currentTime;
    [440, 660].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.28);
    });
  }

  function speakLocal(text) {
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "hi-IN";
      u.rate = 0.98;
      speakerCooldownUntil = Date.now() + 2600;
      window.speechSynthesis.speak(u);
    } catch {
      // Ignore if OS speech synthesis unavailable.
    }
  }

  window.vayuAudio = {
    startMic,
    stopMic,
    playPcm24,
    stopPlayback,
    recordSample,
    probeMicLevel,
    playTestChime,
    speakLocal,
    isSpeakerActive,
    isMicActive: () => micActive,
    getInputAnalyser: () => inputAnalyser,
    getOutputAnalyser: () => outputAnalyser,
  };
})();
