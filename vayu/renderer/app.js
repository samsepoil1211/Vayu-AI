(async function () {
  const el = (id) => document.getElementById(id);
  const state = {
    ws: null,
    personas: [],
    activePersona: null,
    settings: {},
    brainStates: {
      gemini: { state: "idle" },
      claude: { state: "idle" },
      claude_code: { state: "idle" },
    },
    mode: "space",
    micMode: "muted",
    lastScan: null,
    agents: [],
    memories: [],
    habits: [],
    recentActions: [],
    diagLogs: [],
    pendingConfirmId: null,
    noticeTimer: null,
  };

  function send(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  function showNotice(msg, ms = 4800) {
    const b = el("noticeBanner");
    if (!b) return;
    b.textContent = msg; b.classList.remove("hidden");
    clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(() => b.classList.add("hidden"), ms);
  }

  function updateBrainBadges() {
    const g = state.brainStates.gemini?.state === "connected";
    const c = state.brainStates.claude?.state === "connected" || state.brainStates.claude_code?.state === "connected";
    const conn = state.brainStates.gemini?.state === "connecting" || state.brainStates.claude?.state === "connecting" || state.brainStates.claude_code?.state === "connecting";
    let text = "Brain: Offline";
    let cls = "brain-badge";
    if (g && c) { text = "Brain: Both ✓"; cls = "brain-badge ok"; }
    else if (g) { text = "Brain: Gemini ✓"; cls = "brain-badge ok"; }
    else if (c) { text = "Brain: Claude ✓"; cls = "brain-badge ok"; }
    else if (conn) { text = "Brain: Connecting…"; cls = "brain-badge warn"; }
    else if (state.brainStates.gemini?.state === "failed" || state.brainStates.claude?.state === "failed") {
      text = "Brain: Failed"; cls = "brain-badge fail";
    }
    ["topBrainBadge", "officeBrainBadge"].forEach((id) => {
      const node = el(id);
      if (node) { node.textContent = text; node.className = cls; }
    });
  }

  function applyBrainStatus(msg) {
    if (!msg || !msg.provider) return;
    state.brainStates[msg.provider] = { ...(state.brainStates[msg.provider] || {}), ...msg };
    updateBrainBadges();
    window.vayuOnboarding?.onBrainStatus?.(msg);

    const map = {
      gemini: { chip: "stGemChip", meta: "stGemMeta", sel: "selGemModel" },
      claude: { chip: "stClaChip", meta: "stClaMeta", sel: "selClaModel" },
      claude_code: { chip: "stCliChip", meta: null, sel: null },
    };
    const refs = map[msg.provider];
    if (refs) {
      const chip = el(refs.chip);
      if (chip) {
        if (msg.state === "connecting") { chip.className = "status-chip connecting"; chip.textContent = "Connecting…"; }
        else if (msg.state === "connected") { chip.className = "status-chip connected"; chip.textContent = `Connected · ${msg.model || "ok"} · ${msg.latency_ms || 0} ms`; }
        else if (msg.state === "failed") { chip.className = "status-chip failed"; chip.textContent = `Failed · ${msg.reason || "Error"}`; }
        else { chip.className = "status-chip"; chip.textContent = "Not connected"; }
      }
      if (refs.meta && msg.checked_at) {
        el(refs.meta).textContent = `Last checked ${msg.checked_at}${msg.live_model ? ` · live: ${msg.live_model}` : ""}`;
      }
      if (refs.sel && Array.isArray(msg.models) && msg.models.length) {
        const sel = el(refs.sel);
        sel.innerHTML = "";
        msg.models.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m; opt.textContent = m;
          if (m === msg.model) opt.selected = true;
          sel.appendChild(opt);
        });
      }
    }
  }

  function appendDiag(line) {
    if (!line) return;
    state.diagLogs.push(line);
    if (state.diagLogs.length > 120) state.diagLogs = state.diagLogs.slice(-120);
    const box = el("diagLog");
    if (box) { box.textContent = state.diagLogs.join("\n"); box.scrollTop = box.scrollHeight; }
  }

  function setMode(mode) {
    state.mode = mode === "office" ? "office" : "space";
    el("spaceHud")?.classList.toggle("hidden", state.mode !== "space");
    el("officeShell")?.classList.toggle("hidden", state.mode !== "office");
    if (state.mode === "office") {
      window.vayuOffice?.init("officeCanvas");
      window.vayuMemoryNet?.init("memoryCanvas");
      window.vayuOffice?.update(state.activePersona?.name || "VAYU", state.activePersona?.theme?.accent || "#2f7bff", state.agents);
    } else {
      window.vayuGalaxy.setLayout("space");
    }
  }

  function setOfficeTab(tab) {
    el("paneOffice")?.classList.toggle("hidden", tab !== "office");
    el("paneList")?.classList.toggle("hidden", tab !== "list");
    el("paneMemory")?.classList.toggle("hidden", tab !== "memory");
    document.querySelectorAll("[data-office-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.officeTab === tab);
    });
    if (tab === "memory") {
      send({ type: "mem_graph_get" });
      window.vayuMemoryNet?.init("memoryCanvas");
      window.vayuMemoryNet?.update(state.activePersona?.name || "VAYU", state.activePersona?.theme?.accent || "#2f7bff", state.memories);
    }
  }

  function pushTranscript(role, text) {
    const box = el("officeTranscript");
    if (!box) return;
    const d = document.createElement("div");
    d.className = "transcript-line";
    d.textContent = `${role}: ${text}`;
    box.prepend(d);
  }

  function applyPersona(p) {
    if (!p) return;
    state.activePersona = p;
    const acc = p.theme?.accent || "#2f7bff";
    const sec = p.theme?.secondary || "#4db2ff";
    document.documentElement.style.setProperty("--accent", acc);
    window.vayuGalaxy.setTheme(acc, sec);
    window.vayuGalaxy.setPersonaId(p.id);
    if (el("officePersonaChip")) el("officePersonaChip").textContent = p.name;
    renderPersonaPills();
    window.vayuOffice?.update(p.name, acc, state.agents);
  }

  function renderPersonaPills() {
    const box = el("personaPills");
    if (!box) return;
    box.innerHTML = "";
    state.personas.forEach((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ghost-btn";
      const active = state.activePersona?.id === p.id;
      const col = p.theme?.accent || "#2f7bff";
      btn.style.borderColor = active ? col : "#17325a";
      btn.style.color = active ? col : "#b6cce8";
      btn.textContent = p.name;
      btn.onclick = () => send({ type: "switch_persona", name: p.id, greet: true });
      box.appendChild(btn);
    });
  }

  function renderVoicePicker() {
    const list = el("voicePickerList");
    const bar = el("voiceChipBar");
    const voices = state.settings.available_voices || ["Aoede", "Kore", "Leda", "Zephyr", "Puck", "Charon", "Fenrir", "Orus"];
    const overrides = state.settings.persona_voices || {};
    if (list) {
      list.innerHTML = "";
      state.personas.forEach((p) => {
        const row = document.createElement("div");
        row.className = "row-between";
        row.style.gap = "6px";
        const lbl = document.createElement("span");
        lbl.style.cssText = `font-size:11.5px;font-weight:600;color:${p.theme?.accent || "#e6f0ff"};min-width:52px;`;
        lbl.textContent = p.name;
        const sel = document.createElement("select");
        sel.className = "field-input";
        sel.style.cssText = "padding:3px 6px;font-size:11px;max-width:110px;";
        const curVoice = overrides[p.id] || p.voice || "Aoede";
        voices.forEach((v) => {
          const opt = document.createElement("option");
          opt.value = v; opt.textContent = v;
          if (v === curVoice) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.onchange = () => send({ type: "set_persona_voice", persona_id: p.id, voice: sel.value });
        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "ghost-btn";
        prevBtn.style.cssText = "padding:3px 8px;font-size:10.5px;";
        prevBtn.textContent = "Preview";
        prevBtn.onclick = () => send({ type: "preview_voice", persona_id: p.id, voice: sel.value, text: p.sample_line || p.greeting });
        row.append(lbl, sel, prevBtn);
        list.appendChild(row);
      });
    }
    if (bar) {
      bar.innerHTML = "";
      voices.forEach((v) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ghost-btn";
        chip.style.cssText = "padding:2px 7px;font-size:10.5px;";
        chip.textContent = `▶ ${v}`;
        chip.onclick = () => {
          const cur = state.activePersona || state.personas[0] || { id: "default", sample_line: "Namaste." };
          send({ type: "preview_voice", persona_id: cur.id, voice: v, text: cur.sample_line || cur.greeting });
        };
        bar.appendChild(chip);
      });
    }
  }

  function renderRecentActions() {
    const box = el("recentActionsList");
    const cnt = el("recentActionCount");
    if (cnt) cnt.textContent = String(state.recentActions.length);
    if (!box) return;
    if (!state.recentActions.length) {
      box.textContent = 'No actions yet. Try voice: "Notepad kholo".';
      return;
    }
    box.textContent = state.recentActions
      .map((a) => `[${a.time}] ${a.persona} · ${a.action} (${a.status}) — ${a.detail}`)
      .join("\n");
  }

  function updateHotspots() {
    window.vayuGalaxy.setHotspots([
      { id: "agents", label: "Agents", value: String(state.agents.length), angle: -2.35, radiusFactor: 0.78 },
      { id: "tasks", label: "Tasks", value: String(state.agents.length), angle: -0.78, radiusFactor: 0.76 },
      { id: "memory", label: "Memory", value: String(state.memories.length), angle: 2.38, radiusFactor: 0.8 },
      { id: "system", label: "System", value: state.lastScan?.ram_total_gb ? `${state.lastScan.ram_total_gb} GB` : "READY", angle: 1.48, radiusFactor: 0.7 },
    ], true);
  }

  function renderAgents() {
    const list = el("paneList");
    if (list) {
      list.innerHTML = state.agents.length ? "" : '<div class="transcript-line" style="color:#7fa3d4;">No active agents running.</div>';
      state.agents.forEach((a) => {
        const d = document.createElement("div");
        d.className = "transcript-line";
        d.textContent = `[${a.status}] ${a.name}: ${a.action}`;
        list.appendChild(d);
      });
    }
    if (el("bottomTasks")) el("bottomTasks").textContent = `${state.agents.length} active task(s).`;
    window.vayuOffice?.update(state.activePersona?.name || "VAYU", state.activePersona?.theme?.accent || "#2f7bff", state.agents);
    updateHotspots();
  }

  async function syncSecrets() {
    const bundle = await window.vayu.getSecretsBundle();
    send({
      type: "sync_secrets",
      gemini_key: bundle.gemini_key,
      claude_key: bundle.claude_key,
      voice_embedding: bundle.voice_embedding,
      voice_embedding_2: bundle.voice_embedding_2,
      pin_hash: bundle.pin_hash,
      habits_key: bundle.habits_key,
    });
  }

  async function toggleMic() {
    if (state.micMode !== "muted") {
      window.vayuAudio?.stopMic();
      state.micMode = "muted";
      el("btnMute").textContent = "Mic";
      el("btnOfficeMic").textContent = "Mic";
      send({ type: "voice_stop" });
      return;
    }
    try {
      await window.vayuAudio.startMic(
        (b64) => send({ type: "audio_in", data: b64 }),
        (rms) => window.vayuGalaxy.setEnergy(rms * 5),
      );
      state.micMode = "active";
      el("btnMute").textContent = "Mic ON";
      el("btnOfficeMic").textContent = "Mic ON";
      send({ type: "voice_start" });
    } catch (e) {
      showNotice(`Mic unavailable: ${e.message}`);
    }
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case "hello":
        state.personas = msg.personas || [];
        state.settings = msg.settings || {};
        if (msg.settings?.brain_states) {
          Object.values(msg.settings.brain_states).forEach((bs) => applyBrainStatus(bs));
        }
        if (msg.scan) state.lastScan = msg.scan;
        applyPersona(msg.active_persona);
        renderVoicePicker();
        renderRecentActions();
        updateHotspots();
        syncSecrets().then(() => {
          if (!state.settings.onboarding_done) {
            window.vayuOnboarding.start({
              send,
              startStep: state.settings.onboarding_step || 1,
              getCtx: () => ({ personas: state.personas, activePersona: state.activePersona, settings: state.settings, brainStates: state.brainStates, scan: state.lastScan }),
              onDone: () => setMode("space"),
            });
          } else {
            window.vayuGalaxy.setLayout("space");
          }
        });
        break;
      case "brain_status":
        applyBrainStatus(msg);
        break;
      case "test_result":
        if (msg.ok) {
          showNotice(`${msg.provider} connected (${msg.model} · ${msg.latency_ms} ms)`);
        } else {
          showNotice(`${msg.provider} failed: ${msg.reason || "Error"}`);
        }
        break;
      case "diagnostics_event":
        appendDiag(msg.line);
        break;
      case "diagnostics_data":
        state.diagLogs = msg.logs || [];
        if (el("diagLog")) el("diagLog").textContent = state.diagLogs.length ? state.diagLogs.join("\n") : "vayu.log is empty.";
        if (msg.brain_states) Object.values(msg.brain_states).forEach((bs) => applyBrainStatus(bs));
        break;
      case "model_progress":
        if (el("stModelPct")) el("stModelPct").textContent = `${msg.percent || 0}%`;
        if (el("stModelBar")) el("stModelBar").style.width = `${msg.percent || 0}%`;
        if (el("stModelMsg")) el("stModelMsg").textContent = msg.error ? `Failed: ${msg.error}` : (msg.message || "");
        break;
      case "voice_error":
        showNotice(msg.message || "Voice model load nahi hua — PIN fallback.", 6000);
        el("pinModal")?.classList.remove("hidden");
        break;
      case "voice_rejected":
        showNotice(msg.message, 4500);
        break;
      case "voice_test_result":
        if (el("stVoiceTestOut")) el("stVoiceTestOut").textContent = msg.message || "";
        window.vayuAudio?.speakLocal?.(msg.message || "");
        break;
      case "voice_preview_started":
        showNotice(`Previewing ${msg.persona_id} in ${msg.voice} (Gemini Live)`);
        break;
      case "voice_preview_fallback":
        showNotice(msg.reason || "Using local preview");
        window.vayuAudio?.speakLocal?.(msg.text || "");
        break;
      case "recent_action":
        if (msg.entry) {
          state.recentActions = [msg.entry, ...state.recentActions].slice(0, 30);
          renderRecentActions();
          pushTranscript("Action", `${msg.entry.action} (${msg.entry.status}): ${msg.entry.detail}`);
        }
        break;
      case "persona_changed":
        applyPersona(msg.persona);
        window.vayuGalaxy.burst();
        if (msg.greeting) el("subAgent").textContent = msg.greeting;
        break;
      case "subtitle":
        if (msg.role === "user") {
          const low = String(msg.text || "").toLowerCase();
          if (low.includes("office dikhao")) setMode("office");
          if (low.includes("space me aao")) setMode("space");
          pushTranscript("Owner", msg.text);
        } else {
          el("subAgent").textContent = msg.text;
          pushTranscript(state.activePersona?.name || "VAYU", msg.text);
        }
        break;
      case "audio_out":
        window.vayuAudio.playPcm24(msg.data, (lvl) => window.vayuGalaxy.setEnergy(lvl * 2.2));
        window.vayuGalaxy.setSpeaking(true);
        break;
      case "status":
        if (el("voiceStateLine")) {
          el("voiceStateLine").textContent = msg.state === "reconnecting" || msg.state === "failed" ? (msg.label || "") : "";
        }
        if (msg.state === "working") {
          state.agents = [{ name: state.activePersona?.name || "VAYU", color: state.activePersona?.theme?.accent, action: msg.label, status: "working" }];
        } else if (msg.state === "idle" || msg.state === "listening") {
          state.agents = [];
          window.vayuGalaxy.setSpeaking(false);
        }
        renderAgents();
        break;
      case "interrupted":
        window.vayuAudio.stopPlayback();
        window.vayuGalaxy.setSpeaking(false);
        break;
      case "scan_result":
        state.lastScan = msg.scan;
        if (msg.scan?.canvas_budget) window.vayuGalaxy.setBudget(msg.scan.canvas_budget);
        if (el("bottomSys")) el("bottomSys").textContent = `CPU ${msg.scan?.physical_cores || "—"}c · RAM ${msg.scan?.ram_used_gb || "—"}/${msg.scan?.ram_total_gb || "—"} GB`;
        if (el("officeSysChip")) el("officeSysChip").textContent = `CPU ${msg.scan?.physical_cores || "—"}c · RAM ${msg.scan?.ram_total_gb || "—"}GB`;
        window.vayuOnboarding.onScan?.(msg.scan);
        updateHotspots();
        break;
      case "memory_graph":
        state.memories = msg.items || [];
        if (el("memFactCount")) el("memFactCount").textContent = String(state.memories.length);
        window.vayuMemoryNet?.update(state.activePersona?.name || "VAYU", state.activePersona?.theme?.accent || "#2f7bff", state.memories);
        updateHotspots();
        break;
      case "habits_list":
        state.habits = msg.items || [];
        if (el("habitCount")) el("habitCount").textContent = String(state.habits.length);
        break;
      case "full_access_status":
        if (el("fullAccessChip")) el("fullAccessChip").textContent = `Full access: ${msg.label || (msg.on ? "ON (idle)" : "OFF")}`;
        break;
      case "settings_updated":
        state.settings = msg.settings || state.settings;
        el("chkHabitLearning").checked = Boolean(state.settings.habit_learning_enabled);
        el("chkConfirmIrrev").checked = state.settings.confirm_irreversible !== false;
        if (el("rngStrict") && state.settings.voice_strictness) {
          el("rngStrict").value = String(state.settings.voice_strictness);
          el("stVoiceStrictVal").textContent = Number(state.settings.voice_strictness).toFixed(2);
        }
        renderVoicePicker();
        if (msg.message) el("settingsMsg").textContent = msg.message;
        break;
      case "confirm_request":
        state.pendingConfirmId = msg.id;
        el("confirmTitle").textContent = `${msg.tool} — ${msg.reason}`;
        el("confirmArgs").textContent = JSON.stringify(msg.args, null, 2);
        el("confirmModal").classList.remove("hidden");
        break;
      case "pin_result":
        el("pinMsg").textContent = msg.message;
        if (msg.ok && msg.pin_hash) window.vayu.setSecret("pin_hash", msg.pin_hash).then(syncSecrets);
        break;
      case "pin_unlocked":
        el("pinMsg").textContent = msg.ok ? `Unlocked for ${msg.minutes} min.` : msg.message;
        if (msg.ok) el("pinModal").classList.add("hidden");
        break;
      case "offline":
        if (el("voiceStateLine")) el("voiceStateLine").textContent = msg.reason || msg.message || "Offline";
        showNotice(msg.message, 6500);
        break;
      case "notice":
      case "error":
        showNotice(msg.message);
        break;
    }
  }

  window.vayuGalaxy.init("galaxyCanvas", (hsId) => {
    setMode("office");
    setOfficeTab(hsId === "memory" ? "memory" : hsId === "agents" ? "office" : "list");
  });

  setInterval(() => {
    if (el("officeClock")) el("officeClock").textContent = new Date().toLocaleTimeString([], { hour12: false });
  }, 1000);

  document.querySelectorAll("[data-toggle-eye]").forEach((btn) => {
    btn.onclick = () => {
      const target = el(btn.dataset.toggleEye);
      if (target) target.type = target.type === "password" ? "text" : "password";
    };
  });

  el("btnLangHi").onclick = () => { el("btnLangHi").classList.add("active"); el("btnLangEn").classList.remove("active"); send({ type: "save_settings", language: "hinglish" }); };
  el("btnLangEn").onclick = () => { el("btnLangEn").classList.add("active"); el("btnLangHi").classList.remove("active"); send({ type: "save_settings", language: "en" }); };
  el("btnEnterOffice").onclick = () => setMode("office");
  el("btnEnterSpace").onclick = () => setMode("space");
  el("btnMute").onclick = toggleMic;
  el("btnOfficeMic").onclick = toggleMic;
  const doStop = () => { window.vayuAudio?.stopPlayback(); window.vayuGalaxy.burst(); send({ type: "stop" }); };
  el("btnStopSpace").onclick = doStop;
  el("btnStopOffice").onclick = doStop;
  const openSettings = () => { el("settingsDrawer").classList.remove("hidden"); send({ type: "get_diagnostics" }); };
  el("btnOpenSettings").onclick = openSettings;
  el("btnOfficeSettings").onclick = openSettings;
  el("navSettings").onclick = openSettings;
  el("btnCloseSettings").onclick = () => el("settingsDrawer").classList.add("hidden");
  el("btnRefreshDiag").onclick = () => send({ type: "get_diagnostics" });

  el("btnConnectGem").onclick = async () => {
    const val = el("inpGemKey").value.trim();
    if (val) await window.vayu.setSecret("gemini_key", val);
    send({ type: "connect_brain", provider: "gemini", api_key: val });
  };
  el("btnConnectCla").onclick = async () => {
    const val = el("inpClaKey").value.trim();
    if (val) await window.vayu.setSecret("claude_key", val);
    send({ type: "connect_brain", provider: "claude", api_key: val });
  };
  el("btnConnectCli").onclick = () => send({ type: "connect_brain", provider: "claude_code", api_key: "" });
  el("selGemModel").onchange = (e) => send({ type: "save_models", gemini_text: e.target.value });
  el("selClaModel").onchange = (e) => send({ type: "save_models", claude_text: e.target.value });

  el("rngStrict").oninput = (e) => { el("stVoiceStrictVal").textContent = Number(e.target.value).toFixed(2); };
  el("btnTestMyVoice").onclick = async () => {
    el("stVoiceTestOut").textContent = "Listening (2s)…";
    try {
      const sample = await window.vayuAudio.recordSample(2000);
      send({ type: "test_voice", audio: sample });
    } catch (e) {
      el("stVoiceTestOut").textContent = `Mic error: ${e.message}`;
    }
  };

  el("btnSaveSettings").onclick = () => send({
    type: "save_settings",
    habit_learning_enabled: el("chkHabitLearning").checked,
    confirm_irreversible: el("chkConfirmIrrev").checked,
    voice_strictness: Number(el("rngStrict").value || 0.70),
  });
  el("btnGrantFull").onclick = async () => { const r = await window.vayu.grantFullAccess(); if (r.ok) send({ type: "bind_full_access", pipeName: r.pipeName, pipeToken: r.pipeToken }); else showNotice(r.error); };
  el("btnRevokeFull").onclick = () => send({ type: "revoke_full_access" });
  el("btnOpenPin").onclick = () => el("pinModal").classList.remove("hidden");
  el("btnClosePin").onclick = () => el("pinModal").classList.add("hidden");
  el("btnSetPin").onclick = () => { send({ type: "set_pin", pin: el("inpPin").value.trim() }); el("inpPin").value = ""; };
  el("btnUnlockPin").onclick = () => { send({ type: "unlock_pin", pin: el("inpPin").value.trim() }); el("inpPin").value = ""; };
  el("btnConfirmYes").onclick = () => { el("confirmModal").classList.add("hidden"); send({ type: "confirm_response", id: state.pendingConfirmId, approved: true }); };
  el("btnConfirmNo").onclick = () => { el("confirmModal").classList.add("hidden"); send({ type: "confirm_response", id: state.pendingConfirmId, approved: false }); };
  el("winMin").onclick = () => window.vayu.minimize();
  el("winMax").onclick = () => window.vayu.toggleMaximize();
  el("winClose").onclick = () => window.vayu.close();
  el("memSearch").oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    const filtered = q ? state.memories.filter((m) => String(m.content || "").toLowerCase().includes(q)) : state.memories;
    window.vayuMemoryNet?.update(state.activePersona?.name || "VAYU", state.activePersona?.theme?.accent || "#2f7bff", filtered);
  };
  document.querySelectorAll("[data-office-tab]").forEach((b) => {
    b.onclick = () => setOfficeTab(b.dataset.officeTab);
  });

  const cfg = await window.vayu.getConfig();
  function connect() {
    const ws = new WebSocket(`${cfg.wsUrl}/?token=${encodeURIComponent(cfg.token)}`);
    state.ws = ws;
    ws.onmessage = (evt) => { try { handleMessage(JSON.parse(evt.data)); } catch {} };
    ws.onclose = () => setTimeout(connect, 1500);
  }
  connect();
})();
