window.vayuOnboarding = (function () {
  const TOTAL = 14;
  const CALIB = [
    { id: "haath", hi: "Haath", en: "Hands" },
    { id: "aankhen", hi: "Aankhen", en: "Eyes" },
    { id: "awaaz", hi: "Awaaz", en: "Voice" },
    { id: "kaan", hi: "Kaan", en: "Ears" },
    { id: "roshni", hi: "Roshni", en: "Light" },
  ];

  let root, send, getCtx, onDone, step = 1, lang = "hinglish", ownerName = "";
  let calibDone = {};
  const NARRATION = {
    1: "नमस्ते, मैं Vayu हूँ। आज पहली बार जाग रही हूँ।",
    2: "तुम्हारा PC देख लिया। अब ये सारे काम मेरे हाथ में हैं।",
    3: "अब मैं खुद को इस PC के साथ calibrate करती हूँ।",
    4: "ये रहे तुम्हारे apps। इनमें से कोई भी बोलो, मैं खोल दूँगी।",
    5: "पहले Downloads देख रही हूँ... काफ़ी कचरा जमा है। मैं ठीक कर दूँगी, बस तुम हाँ बोलो।",
    6: "Desktop साफ़-सुथरा है। अच्छा लगा।",
    7: "अब मेरी आवाज़, थोड़ी धीरे... और थोड़ी तेज़।",
    8: "अब सबसे ज़रूरी चीज़, तुम्हारी आवाज़।",
    9: "कमरा शांत है। बढ़िया।",
    10: "सुन लिया। अब तुम कहीं से भी बुलाओ, मैं आ जाऊँगी।",
    11: "मैं तुम्हें क्या बुलाऊँ?",
    12: "अब तुम चुनो। मैं कैसी लगूँ?",
    13: "अब मुझे अपनी दुनिया से जोड़ो।",
  };
  function narrate(text, personaId) {
    if (send && text) send({ type: "speak_narration", text, persona_id: personaId || "default", rephrase: true });
  }

  function setLang(l) {
    lang = l === "en" ? "en" : "hinglish";
    send({ type: "save_settings", language: lang });
    render();
  }

  function next() {
    if (step >= TOTAL) {
      send({ type: "save_settings", onboarding_done: true, onboarding_step: TOTAL });
      root.classList.add("hidden");
      window.vayuGalaxy.setLayout("space");
      if (onDone) onDone();
      return;
    }
    step += 1;
    send({ type: "save_settings", onboarding_step: step });
    render();
  }

  function formatStatusChip(st) {
    if (!st || st.state === "idle") return { cls: "status-chip", text: "Not connected" };
    if (st.state === "connecting") return { cls: "status-chip connecting", text: "Connecting…" };
    if (st.state === "connected") return { cls: "status-chip connected", text: `Connected · ${st.model || "ok"} · ${st.latency_ms || 0} ms` };
    return { cls: "status-chip failed", text: `Failed · ${st.reason || "Error"}` };
  }

  function renderDots() {
    const dots = document.createElement("div");
    dots.className = "ob-dots";
    for (let i = 1; i <= TOTAL; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ob-dot" + (i === step ? " active" : i < step ? " past" : "");
      b.onclick = () => { step = i; send({ type: "save_settings", onboarding_step: step }); render(); };
      dots.appendChild(b);
    }
    return dots;
  }

  function buildBrainCard(provider, title, isCli) {
    const ctx = getCtx();
    const st = (ctx.brainStates && ctx.brainStates[provider]) || { state: "idle" };
    const chipInfo = formatStatusChip(st);
    const card = document.createElement("div");
    card.className = "office-glass";
    card.style.cssText = "padding:14px;display:flex;flex-direction:column;gap:8px;";

    const head = document.createElement("div");
    head.className = "row-between";
    const hTitle = document.createElement("strong"); hTitle.textContent = title;
    const chip = document.createElement("span"); chip.className = chipInfo.cls; chip.textContent = chipInfo.text;
    chip.id = `ob-chip-${provider}`;
    head.append(hTitle, chip);
    card.appendChild(head);

    let inp = null;
    if (!isCli) {
      const row = document.createElement("div"); row.className = "key-row";
      inp = document.createElement("input"); inp.type = "password"; inp.className = "field-input";
      inp.placeholder = `Paste ${title} API key`;
      inp.onpaste = () => setTimeout(() => {
        const val = inp.value.trim();
        if (val) {
          window.vayu.setSecret(provider === "gemini" ? "gemini_key" : "claude_key", val);
          send({ type: "connect_brain", provider, api_key: val });
        }
      }, 60);
      const eye = document.createElement("button"); eye.type = "button"; eye.className = "icon-btn"; eye.textContent = "👁";
      eye.onclick = () => { inp.type = inp.type === "password" ? "text" : "password"; };
      row.append(inp, eye);
      card.appendChild(row);
    } else {
      const p = document.createElement("div"); p.style.cssText = "font-size:11.5px;color:#8da9d4;";
      p.textContent = "Uses local claude CLI login via `claude -p \"ok\"`.";
      card.appendChild(p);
    }

    const foot = document.createElement("div"); foot.className = "row-between";
    const btn = document.createElement("button"); btn.type = "button"; btn.className = "gold-btn";
    btn.textContent = st.state === "failed" ? "Retry" : "Connect";
    btn.onclick = async () => {
      const val = inp ? inp.value.trim() : "";
      if (!isCli && val) {
        await window.vayu.setSecret(provider === "gemini" ? "gemini_key" : "claude_key", val);
      }
      send({ type: "connect_brain", provider, api_key: val });
    };
    const meta = document.createElement("span");
    meta.id = `ob-meta-${provider}`;
    meta.style.cssText = "font-size:10.5px;color:#7fa3d4;";
    meta.textContent = st.checked_at ? `Last checked ${st.checked_at}` : "";
    foot.append(btn, meta);
    card.appendChild(foot);
    return card;
  }

  function render() {
    const ctx = getCtx();
    const personas = ctx.personas || [];
    const active = ctx.activePersona || personas[0] || { id: "default", name: "VAYU", theme: { accent: "#2f7bff", secondary: "#4db2ff" } };
    const accent = active.theme?.accent || "#2f7bff";
    document.documentElement.style.setProperty("--accent", accent);
    window.vayuGalaxy.setTheme(accent, active.theme?.secondary || "#4db2ff");

    root.innerHTML = "";
    const top = document.createElement("div"); top.className = "ob-top";
    const isCalib = step >= 5 && step <= 8;

    if (!isCalib) {
      const pill = document.createElement("div"); pill.className = "pill-toggle";
      const bHi = document.createElement("button"); bHi.textContent = "Hinglish"; if (lang === "hinglish") bHi.className = "active"; bHi.onclick = () => setLang("hinglish");
      const bEn = document.createElement("button"); bEn.textContent = "English"; if (lang === "en") bEn.className = "active"; bEn.onclick = () => setLang("en");
      pill.append(bHi, bEn);
      const skip = document.createElement("button"); skip.className = "win-btn"; skip.textContent = "×";
      skip.onclick = () => { send({ type: "save_settings", onboarding_done: true }); root.classList.add("hidden"); window.vayuGalaxy.setLayout("space"); if (onDone) onDone(); };
      top.append(pill, skip);
    } else {
      const sp = document.createElement("div"); sp.style.width = "120px";
      const rok = document.createElement("button"); rok.className = "rok-pill"; rok.innerHTML = '<span class="rok-dot"></span>Rok do';
      rok.onclick = () => { send({ type: "stop" }); step = 9; render(); };
      const panel = document.createElement("div"); panel.className = "office-glass calib-panel";
      panel.innerHTML = `<div class="row-between"><strong style="color:#ffc247;font-size:12px;">Calibration ${step - 4}/5</strong><span style="font-size:11px;color:#8da9d4;">${window.screen.width}×${window.screen.height}</span></div>`;
      CALIB.forEach((c, idx) => {
        const row = document.createElement("div");
        row.className = "calib-row" + (calibDone[c.id] ? " done" : idx === step - 5 ? " active" : "");
        row.innerHTML = `<span>${lang === "hinglish" ? c.hi : c.en}</span><span>${calibDone[c.id] ? "✓" : "○"}</span>`;
        panel.appendChild(row);
      });
      top.append(sp, rok, panel);
    }

    const stage = document.createElement("div"); stage.className = "ob-stage";
    window.vayuGalaxy.setScanCallouts([]);

    if (step === 1) {
      window.vayuGalaxy.setLayout("spiral");
      stage.innerHTML = `<div class="subtitle-glow">${lang === "hinglish" ? NARRATION[1] : 'Hello, I am <span class="sub-word accent">Vayu</span>. Waking up for the first time.'}</div>`;
      narrate(NARRATION[1], "default");
      const btn = document.createElement("button"); btn.className = "cta-btn"; btn.textContent = lang === "hinglish" ? "Chalo shuru karein" : "Begin"; btn.onclick = next;
      stage.appendChild(btn);
    } else if (step === 2) {
      window.vayuGalaxy.setLayout("spiral");
      const card = document.createElement("div"); card.className = "office-glass"; card.style.cssText = "padding:18px;width:min(540px,92vw);text-align:center;";
      card.innerHTML = `<strong>Give full system access? I will only act when you tell me.</strong><p style="font-size:12px;color:#9cb8df;margin-top:6px;">Starts an idle elevated helper via Windows UAC once. You can revoke anytime.</p>`;
      const row = document.createElement("div"); row.style.cssText = "display:flex;gap:10px;";
      const gBtn = document.createElement("button"); gBtn.className = "gold-btn"; gBtn.textContent = "Grant Full Access";
      gBtn.onclick = async () => { const res = await window.vayu.grantFullAccess(); if (res.ok) send({ type: "bind_full_access", pipeName: res.pipeName, pipeToken: res.pipeToken }); next(); };
      const lBtn = document.createElement("button"); lBtn.className = "ghost-btn"; lBtn.textContent = "Not now"; lBtn.onclick = next;
      row.append(gBtn, lBtn); stage.append(card, row);
    } else if (step === 3) {
      window.vayuGalaxy.setLayout("scan");
      const s = ctx.scan || {};
      window.vayuGalaxy.setScanCallouts([
        { value: s.ram_total_gb ? `${s.ram_total_gb} GB` : "Scanning", unit: "RAM", angle: -2.4, radiusFactor: 0.72 },
        { value: s.physical_cores ? `${s.physical_cores}` : "—", unit: "CPU CORES", angle: -0.7, radiusFactor: 0.72 },
        { value: `${window.screen.width}×${window.screen.height}`, unit: "SCREEN", angle: 2.35, radiusFactor: 0.72 },
        { value: String((s.installed_apps || []).length), unit: "APPS", angle: 1.5, radiusFactor: 0.68 },
      ]);
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[2]}</div>`;
      narrate(NARRATION[2], "default");
      const btn = document.createElement("button"); btn.className = "cta-btn"; btn.textContent = "Aage chalo"; btn.onclick = next;
      stage.appendChild(btn);
    } else if (step === 4) {
      window.vayuGalaxy.setLayout("calibration");
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[3]}</div>`;
      narrate(NARRATION[3], "default");
      const btn = document.createElement("button"); btn.className = "cta-btn"; btn.textContent = "Calibration shuru"; btn.onclick = next;
      stage.appendChild(btn);
    } else if (isCalib) {
      window.vayuGalaxy.setLayout("calibration");
      const cur = CALIB[step - 5];
      calibDone[cur.id] = true;
      const line = NARRATION[step - 1] || `${cur.hi} check — real Windows desktop probe.`;
      stage.innerHTML = `<div class="subtitle-glow subtitle-pill">${line}</div>`;
      narrate(line, "default");
      const btn = document.createElement("button"); btn.className = "cta-btn"; btn.textContent = "Agla test";
      btn.onclick = () => { send({ type: "calibrate", test: cur.id }); next(); };
      stage.appendChild(btn);
    } else if (step === 9) {
      window.vayuGalaxy.setLayout("orbital");
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[8]}</div>`;
      narrate(NARRATION[8], "default");
      const out = document.createElement("div"); out.style.cssText = "font-size:12px;color:#ffc247;";
      const row = document.createElement("div"); row.style.cssText = "display:flex;gap:10px;";
      const eBtn = document.createElement("button"); eBtn.className = "gold-btn"; eBtn.textContent = "Enroll Voice (3x)";
      eBtn.onclick = async () => {
        const samples = [];
        for (let i = 1; i <= 3; i++) {
          out.textContent = `Recording sample ${i}/3 — bolo "Hey VAYU"…`;
          samples.push(await window.vayuAudio.recordSample(2300));
        }
        out.textContent = "Verifying real speech energy & building embedding…";
        narrate(NARRATION[10], "default");
        send({ type: "enroll_voice", slot: 1, samples });
      };
      const sBtn = document.createElement("button"); sBtn.className = "ghost-btn"; sBtn.textContent = "Aage chalo"; sBtn.onclick = next;
      row.append(eBtn, sBtn); stage.append(out, row);
    } else if (step === 10) {
      ownerName = ownerName || "Boss";
      window.vayuGalaxy.setLayout("name");
      window.vayuGalaxy.setName(ownerName);
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[11]}</div>`;
      narrate(NARRATION[11], "default");
      const btn = document.createElement("button"); btn.className = "cta-btn"; btn.textContent = "Naam pakka";
      btn.onclick = () => { narrate("अब ये नाम कभी नहीं भूलूँगी।", "default"); next(); };
      stage.appendChild(btn);
    } else if (step === 11) {
      window.vayuGalaxy.setLayout("spiral");
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[12]}</div>`;
      narrate(NARRATION[12], "default");
      const row = document.createElement("div"); row.className = "persona-row";
      personas.forEach((p) => {
        const btn = document.createElement("button");
        btn.className = "orb-choice" + (p.id === active.id ? " selected" : "");
        const col = p.theme?.accent || "#2f7bff";
        btn.innerHTML = `<div class="orb-sphere" style="background:radial-gradient(circle at 32% 30%,#fff,${p.theme?.secondary || col} 28%,${col} 62%,#04070f 100%);box-shadow:0 0 28px ${col}88;"></div><div class="orb-name" style="color:${col};">${p.name}</div><div class="orb-tag">${p.tagline || p.archetype || ""}</div>`;
        btn.onmouseenter = () => { window.vayuGalaxy.setTheme(col, p.theme?.secondary || col); send({ type: "preview_voice", persona_id: p.id, text: (p.sample_lines && p.sample_lines[0]) || p.sample_line || p.greeting }); };
        btn.onclick = () => { send({ type: "switch_persona", name: p.id, greet: false }); send({ type: "preview_voice", persona_id: p.id, text: (p.sample_lines && p.sample_lines[0]) || p.sample_line || p.greeting }); render(); };
        row.appendChild(btn);
      });
      const ok = document.createElement("button"); ok.className = "cta-btn"; ok.textContent = `${active.name} pakki`;
      ok.onclick = () => { window.vayuGalaxy.setLayout("burst"); window.vayuGalaxy.burst(); setTimeout(next, 600); };
      stage.append(row, ok);
    } else if (step === 12) {
      window.vayuGalaxy.setLayout("spiral");
      stage.innerHTML = `<div class="subtitle-glow">${NARRATION[13]}</div>`;
      narrate(NARRATION[13], "default");
      const grid = document.createElement("div"); grid.className = "ob-cards-3";
      grid.append(
        buildBrainCard("gemini", "Gemini API", false),
        buildBrainCard("claude", "Claude API", false),
        buildBrainCard("claude_code", "Claude Code", true),
      );
      const ok = document.createElement("button"); ok.className = "cta-btn"; ok.textContent = "Aage chalo"; ok.onclick = next;
      stage.append(grid, ok);
    } else if (step === 13) {
      window.vayuGalaxy.setLayout("spiral");
      const grid = document.createElement("div"); grid.className = "ob-cards-4";
      ["Gmail", "Mera YouTube", "Google Search", "Mera Signature"].forEach((label) => {
        const c = document.createElement("div"); c.className = "office-glass";
        c.style.cssText = `padding:18px 10px;text-align:center;border-color:${accent};`;
        c.innerHTML = `<strong>${label}</strong><div style="font-size:11px;color:#8da9d4;margin-top:4px;">Not connected</div>`;
        grid.appendChild(c);
      });
      const ok = document.createElement("button"); ok.className = "cta-btn"; ok.textContent = "Aage chalo"; ok.onclick = next;
      stage.append(grid, ok);
    } else {
      window.vayuGalaxy.setLayout("space");
      stage.innerHTML = `<div class="subtitle-glow">Sab taiyaar hai.</div>`;
      const ok = document.createElement("button"); ok.className = "cta-btn"; ok.textContent = "Space Mode kholo"; ok.onclick = next;
      stage.appendChild(ok);
    }

    root.append(top, stage, renderDots());
  }

  return {
    start: (opts) => {
      root = document.getElementById("onboardingOverlay");
      if (!root) return;
      send = opts.send; getCtx = opts.getCtx; onDone = opts.onDone;
      step = Math.max(1, Math.min(TOTAL, Number(opts.startStep || 1)));
      lang = getCtx().settings?.language === "en" ? "en" : "hinglish";
      root.classList.remove("hidden");
      render();
    },
    onScan: () => { if (root && !root.classList.contains("hidden") && step === 3) render(); },
    onBrainStatus: (msg) => {
      const chip = document.getElementById(`ob-chip-${msg.provider}`);
      const meta = document.getElementById(`ob-meta-${msg.provider}`);
      if (chip) {
        const info = formatStatusChip(msg);
        chip.className = info.cls;
        chip.textContent = info.text;
      }
      if (meta && msg.checked_at) meta.textContent = `Last checked ${msg.checked_at}`;
    },
  };
})();
