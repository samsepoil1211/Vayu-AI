(async function () {
  const el = (id) => document.getElementById(id);
  const state = {
    ws: null,
    personas: [],
    activePersona: null,
    settings: {},
    pendingConfirmId: null,
    noticeTimer: null,
    micMode: "muted",
    wakeBuffer: [],
    verifying: false,
    ownerVerifiedUntil: 0,
    brainWarm: false,
    pendingWakeSwitch: null,
    recognition: null,
    lastScan: null,
    sessions: [],
    recentFiles: [],
    timeline: [],
    agents: [],
    habits: [],
    activeHabitSuggestion: null,
    wordTimer: null,
  };

  function renderSyncedSubtitle(text, animate) {
    const node = el("subAgent");
    if (!node) return;
    clearInterval(state.wordTimer);
    state.wordTimer = null;
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (!animate || words.length <= 1) {
      node.textContent = text || "";
      return;
    }
    node.innerHTML = "";
    const spans = words.map((w, i) => {
      const sp = document.createElement("span");
      sp.className = i === 0 ? "sub-word active" : "sub-word";
      sp.textContent = i < words.length - 1 ? `${w} ` : w;
      node.appendChild(sp);
      return sp;
    });
    const started = Date.now();
    const duration = Math.max(900, words.length * 330);
    state.wordTimer = setInterval(() => {
      const elapsed = Date.now() - started;
      const idx = Math.min(words.length - 1, Math.floor((elapsed / duration) * words.length));
      spans.forEach((sp, i) => {
        sp.className = i < idx ? "sub-word done" : i === idx ? "sub-word active" : "sub-word";
      });
      if (elapsed >= duration) {
        clearInterval(state.wordTimer);
        state.wordTimer = null;
        spans.forEach((sp) => { sp.className = "sub-word done"; });
      }
    }, 60);
  }

  function syncOrbCompact(mode) {
    if (!window.vayuVoiceOrb) return;
    const busy = state.agents.some((a) => a.status === "working" || a.status === "planning");
    window.vayuVoiceOrb.setCompact(busy && mode !== "speaking");
  }

  function send(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  function showNotice(message, durationMs = 5000) {
    const banner = el("noticeBanner");
    if (!banner) return;
    banner.textContent = message;
    banner.classList.remove("hidden");
    clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(() => banner.classList.add("hidden"), durationMs);
  }

  async function syncSecretsToBackend() {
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

  function updateMicChip() {
    const chip = el("micChip");
    const lbl = el("micLabel");
    if (!chip || !lbl) return;
    if (state.micMode === "muted") {
      chip.textContent = "Muted";
      lbl.textContent = "Enable Mic";
    } else if (state.micMode === "standby") {
      chip.textContent = `Standby (${state.settings.wake_word || "vayu"})`;
      lbl.textContent = "Mute Mic";
    } else {
      chip.textContent = "Active";
      lbl.textContent = "Mute Mic";
    }
  }

  function updateFullAccessChip(on, label) {
    const text = label || (on ? "ON (idle)" : "OFF");
    el("fullAccessChip").textContent = `Full access: ${text}`;
    el("fullAccessChip").classList.toggle("on", Boolean(on));
    el("btnQuickRevoke").classList.toggle("hidden", !on);
    el("stAccessLabel").textContent = text;
  }

  function updateWarmChip(warm) {
    state.brainWarm = Boolean(warm);
    el("warmChip").textContent = state.brainWarm ? "Brain: Warm" : "Brain: Standby";
    el("warmChip").classList.toggle("on", state.brainWarm);
  }

  function applyPersonaTheme(persona) {
    if (!persona) return;
    state.activePersona = persona;
    const t = persona.theme || {};
    const root = document.documentElement;
    root.style.setProperty("--accent", t.accent || "#60a5fa");
    root.style.setProperty("--accent-soft", t.accent_soft || "rgba(96,165,250,0.16)");
    root.style.setProperty("--glow", t.glow || "rgba(96,165,250,0.38)");
    el("personaLabel").textContent = persona.name;
    el("personaSub").textContent = `${persona.archetype || persona.id} · voice: ${persona.voice}`;
    el("selPersona").value = persona.id;
    window.vayuGalaxy.setTheme(t.accent || "#60a5fa", t.secondary || "#2563eb");
    window.vayuVoiceOrb?.setTheme(t.accent || "#60a5fa", t.secondary || "#2563eb", persona.motion_style || "balanced");
    renderPersonaSidebar();
  }

  function renderPersonaSidebar() {
    const box = el("personaList");
    if (!box) return;
    box.innerHTML = "";
    state.personas.forEach((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ghost-btn side-btn";
      const active = state.activePersona && state.activePersona.id === p.id;
      btn.style.borderColor = active ? p.theme?.accent || "#60a5fa" : "";
      btn.style.color = active ? p.theme?.accent || "#60a5fa" : "";
      btn.textContent = p.name;
      btn.onclick = () => send({ type: "switch_persona", name: p.id, greet: true });
      box.appendChild(btn);
    });
  }

  function populatePersonaSelects(personas, activeId, defaultId) {
    state.personas = personas || [];
    const sel = el("selPersona");
    const selDef = el("selDefaultPersona");
    sel.innerHTML = "";
    selDef.innerHTML = "";
    state.personas.forEach((p) => {
      const opt1 = document.createElement("option");
      opt1.value = p.id;
      opt1.textContent = `${p.name} (${p.voice})`;
      sel.appendChild(opt1);
      const opt2 = document.createElement("option");
      opt2.value = p.id;
      opt2.textContent = `${p.name} (${p.voice})`;
      selDef.appendChild(opt2);
    });
    if (activeId) sel.value = activeId;
    if (defaultId) selDef.value = defaultId;
    renderPersonaSidebar();
  }

  function pushSessionLine(role, text) {
    if (!text) return;
    const today = new Date().toISOString().slice(0, 10);
    let sess = state.sessions[0];
    if (!sess || sess.date !== today) {
      sess = { date: today, title: `${state.activePersona?.name || "Vayu"} · ${today}`, lines: [] };
      state.sessions.unshift(sess);
    }
    sess.lines.push(`${role}: ${text}`);
    renderSessions();
  }

  function renderSessions() {
    const box = el("sessionList");
    if (!box) return;
    box.innerHTML = "";
    if (!state.sessions.length) {
      box.innerHTML = '<div class="brain-desc">Voice conversations appear here by date.</div>';
      return;
    }
    state.sessions.forEach((s) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-item";
      btn.textContent = `${s.date} · ${s.title}`;
      btn.onclick = () => {
        el("trTitle").textContent = s.title;
        el("trBody").textContent = s.lines.join("\n");
        el("transcriptModal").classList.remove("hidden");
      };
      box.appendChild(btn);
    });
  }

  function renderAgents() {
    const box = el("agentCards");
    if (!box) return;
    el("stripTasks").textContent = `${state.agents.length} active`;
    if (!state.agents.length) {
      box.innerHTML =
        '<div class="agent-card"><div class="brain-card-head"><strong>Idle · Voice Listener Ready</strong><span class="status-chip">waiting</span></div><p class="brain-desc">Speak any command in Hinglish or English.</p></div>';
      return;
    }
    box.innerHTML = "";
    state.agents.forEach((a) => {
      const card = document.createElement("div");
      card.className = `agent-card ${a.status === "waiting for me" ? "waiting" : ""}`;
      card.style.borderColor = a.color || "";
      card.innerHTML = `<div class="brain-card-head"><strong></strong><span class="status-chip"></span></div><p class="brain-desc"></p>`;
      card.querySelector("strong").textContent = a.name;
      card.querySelector(".status-chip").textContent = a.status;
      card.querySelector(".brain-desc").textContent = `${a.action} · ${a.progress || ""}`;
      box.appendChild(card);
    });
  }

  function pushTimeline(label) {
    state.timeline.unshift(`${new Date().toLocaleTimeString()} · ${label}`);
    state.timeline = state.timeline.slice(0, 12);
    const box = el("actionTimeline");
    if (!box) return;
    box.innerHTML = "";
    state.timeline.forEach((line) => {
      const d = document.createElement("div");
      d.className = "brain-desc";
      d.textContent = line;
      box.appendChild(d);
    });
  }

  function renderScan(scan) {
    state.lastScan = scan;
    const box = el("scanBody");
    if (!scan) {
      box.textContent = "Scanning hardware…";
      return;
    }
    if (scan.canvas_budget) window.vayuGalaxy.setBudget(scan.canvas_budget);
    el("stripSys").textContent = `CPU ${scan.physical_cores}c · RAM ${scan.ram_used_gb}/${scan.ram_total_gb}GB`;
    const disks = (scan.disks || []).map((d) => `${d.mount} ${d.used_gb}/${d.total_gb} GB (${d.percent}%)`).join("\n");
    const gpus = (scan.gpus || []).join(", ") || "No discrete GPU reported";
    const stats = state.settings.tool_stats;
    box.innerHTML = "";
    const addSec = (title, text) => {
      const s = document.createElement("div");
      s.className = "scan-section";
      const h = document.createElement("h4");
      h.textContent = title;
      const p = document.createElement("div");
      p.style.whiteSpace = "pre-wrap";
      p.textContent = text;
      s.append(h, p);
      box.appendChild(s);
    };
    addSec("OS & CPU", `${scan.os}\n${scan.cpu}\nCores: ${scan.physical_cores} physical / ${scan.logical_cores} logical`);
    addSec("Memory", `${scan.ram_used_gb} / ${scan.ram_total_gb} GB (${scan.ram_percent}%)`);
    addSec("GPU & Canvas Budget", `${gpus}\nTier: ${scan.canvas_budget?.tier || "balanced"}`);
    addSec("Disks", disks || "None detected");
    addSec("Installed Apps (Registry)", `${(scan.installed_apps || []).length} found`);
    if (stats) addSec(`Active Tools (${stats.active_count}/${stats.configured_count})`, "Health checks live.");
  }

  function updateSettingsUI(data) {
    state.settings = data;
    el("selBrain").value = data.brain || "auto";
    el("statusGeminiKey").textContent = data.has_gemini_key ? "Encrypted (DPAPI)" : "Not set";
    el("statusClaudeKey").textContent = data.has_claude_key ? "Encrypted (DPAPI)" : "Not set";
    el("vadStatus").textContent = `VAD: ${data.vad_ready ? "ready" : "pending"} · Speaker: ${data.speaker_model_ready ? "ready" : "pending"}`;
    el("cfgInfo").textContent = `Wake word: ${data.wake_word || "vayu"}`;
    el("btnLangToggle").textContent = data.language === "en" ? "EN" : "HI/EN";
    el("chkConfirmIrrev").checked = data.confirm_irreversible !== false;
    el("chkFollowups").checked = data.followups_enabled !== false;
    el("chkDnd").checked = Boolean(data.dnd_enabled);
    el("chkHabitLearning").checked = Boolean(data.habit_learning_enabled);
    el("chkHabitAutoOpen").checked = Boolean(data.habit_auto_open);
    el("inpHabitMaxSug").value = String(data.habit_max_suggestions_per_day ?? 2);
    el("stHabitState").textContent = data.habit_learning_enabled ? `ON (${data.habit_count || 0})` : "OFF";
    el("stHabitDisclosure").textContent = `${data.habit_disclosure_recorded || ""} ${data.habit_disclosure_never || ""}`.trim();
    el("stHabitExclusions").textContent = (data.habit_exclusions || []).length
      ? data.habit_exclusions.join(", ")
      : `${data.habit_default_exclusions_count || 0} default privacy exclusions`;
    el("stFollowupInfo").textContent = data.followups_muted_today ? "Paused today" : `${data.checkins_today || 0}/${data.max_checkins_per_day ?? 3} today`;
    const strict = Number(data.voice_strictness || 0.76);
    el("rngStrictness").value = String(strict);
    el("strictVal").textContent = strict.toFixed(2);
    el("stVoiceStatus").textContent = data.pin_unlocked ? "Unlocked (PIN)" : data.has_voice_profile ? `Enrolled${data.has_voice_profile_2 ? " (2 profiles)" : ""}` : "Not enrolled";
    if (data.default_persona) el("selDefaultPersona").value = data.default_persona;
    const hasCli = Boolean(data.claude_cli_found);
    el("stClaudeCodeBox").classList.toggle("hidden", !hasCli);
    el("optClaudeCode").classList.toggle("hidden", !hasCli);
    if (data.tool_stats) el("toolCountLabel").textContent = `${data.tool_stats.active_count} tools`;
    updateWarmChip(data.brain_warm);
    updateFullAccessChip(data.full_access_on, data.full_access_state);
    updateMicChip();
  }

  function openDrawer(id) {
    ["calibDrawer", "scanDrawer", "settingsDrawer", "memoryDrawer", "logDrawer"].forEach((d) => {
      const node = el(d);
      if (node) node.classList.toggle("hidden", d !== id || !node.classList.contains("hidden"));
    });
  }

  function matchWakePersona(transcript) {
    const low = String(transcript || "").toLowerCase().trim();
    for (const p of state.personas) {
      const tokens = [p.id.toLowerCase(), (p.name || "").toLowerCase(), ...(p.aliases || []).map((a) => a.toLowerCase())];
      for (const t of tokens) {
        if (t.length >= 3 && (low.includes(`hey ${t}`) || low.includes(`hi ${t}`) || low.includes(`hello ${t}`))) {
          return { persona: p, text: transcript.trim() };
        }
      }
    }
    return null;
  }

  async function requestFullAccess() {
    const res = await window.vayu.grantFullAccess();
    if (!res.ok) {
      showNotice(`Full access unavailable: ${res.error}`);
      return;
    }
    send({ type: "bind_full_access", pipeName: res.pipeName, pipeToken: res.pipeToken });
    showNotice("Full access: ON (idle). Voice-only owner commands allowed.");
  }

  function startLocalPhraseListener() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || state.recognition) return;
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-IN";
      rec.onresult = (evt) => {
        if (state.micMode === "muted") return;
        const last = evt.results[evt.results.length - 1];
        const transcript = last && last[0] ? last[0].transcript : "";
        const hit = matchWakePersona(transcript);
        if (!hit) return;
        if (state.settings.has_voice_profile && !state.settings.pin_unlocked && Date.now() > state.ownerVerifiedUntil) {
          state.pendingWakeSwitch = { name: hit.persona.id, text: hit.text };
          return;
        }
        state.micMode = "active";
        state.ownerVerifiedUntil = Date.now() + 20_000;
        updateMicChip();
        send({ type: "wake_persona", name: hit.persona.id, text: last.isFinal ? hit.text : "" });
      };
      rec.onend = () => {
        state.recognition = null;
        if (state.micMode !== "muted") setTimeout(startLocalPhraseListener, 600);
      };
      rec.start();
      state.recognition = rec;
    } catch {
      // Fallback to local energy gate.
    }
  }

  async function startAlwaysOnMic() {
    try {
      await window.vayuAudio.startMic(
        (b64, rms) => {
          const now = Date.now();
          if (state.micMode === "active" && (now < state.ownerVerifiedUntil || !state.settings.has_voice_profile || state.settings.pin_unlocked)) {
            send({ type: "audio_in", data: b64 });
            return;
          }
          if (rms >= 0.035) {
            state.wakeBuffer.push(b64);
            if (state.wakeBuffer.length >= 6 && !state.verifying) {
              if (!state.settings.has_voice_profile || state.settings.pin_unlocked) {
                state.wakeBuffer = [];
                state.micMode = "active";
                state.ownerVerifiedUntil = now + 20_000;
                updateMicChip();
                send({ type: "voice_start" });
              } else {
                state.verifying = true;
                const chunk = state.wakeBuffer[state.wakeBuffer.length - 1];
                state.wakeBuffer = [];
                send({ type: "verify_voice", audio: chunk });
              }
            }
          }
        },
        (rms) => {
          window.vayuGalaxy.setEnergy(rms * 5);
          window.vayuVoiceOrb?.setEnergy(Math.min(1, rms * 5));
        }
      );
      state.micMode = "standby";
      window.vayuVoiceOrb?.setMode("listening");
      startLocalPhraseListener();
      updateMicChip();
    } catch (err) {
      state.micMode = "muted";
      updateMicChip();
      showNotice(`Microphone unavailable: ${err.message}`);
    }
  }

  function muteMicFully() {
    if (state.recognition) {
      try { state.recognition.stop(); } catch {}
      state.recognition = null;
    }
    window.vayuAudio.stopMic();
    state.micMode = "muted";
    state.ownerVerifiedUntil = 0;
    state.wakeBuffer = [];
    state.pendingWakeSwitch = null;
    updateMicChip();
    window.vayuVoiceOrb?.setMode("idle");
    send({ type: "voice_stop" });
  }

  function renderMemGraph(items, layer) {
    const sl = el("memGraphSliders");
    if (sl && layer?.sliders) {
      sl.textContent = Object.entries(layer.sliders).map(([k, v]) => `${k}: ${Number(v).toFixed(2)}`).join(" · ");
    }
    const box = el("memGraphList");
    if (!box) return;
    box.innerHTML = "";
    items.forEach((it) => {
      const row = document.createElement("div");
      row.className = "row-inline";
      const sp = document.createElement("span");
      sp.textContent = `[${it.category}] ${it.content}${it.pinned ? " ★" : ""}`;
      const del = document.createElement("button");
      del.className = "small-btn";
      del.textContent = "×";
      del.onclick = () => send({ type: "mem_graph_delete", id: it.id });
      row.append(sp, del);
      box.appendChild(row);
    });
  }

  function showMemoryTab(tab) {
    el("memoryPane")?.classList.toggle("hidden", tab !== "memory");
    el("habitsPane")?.classList.toggle("hidden", tab !== "habits");
  }

  function renderHabits(items) {
    state.habits = items || [];
    const status = el("habitsStatusLine");
    if (status) {
      status.textContent = state.settings.habit_learning_enabled
        ? `Learning ON · ${state.habits.length} patterns (local encrypted SQLite)`
        : `Learning OFF · ${state.habits.length} saved patterns`;
    }
    const box = el("habitsList");
    if (!box) return;
    box.innerHTML = "";
    if (!state.habits.length) {
      box.innerHTML = '<div class="brain-desc">Abhi koi habit pattern learn nahi hua.</div>';
      return;
    }
    state.habits.forEach((h) => {
      const card = document.createElement("div");
      card.className = "field-box";
      const head = document.createElement("div");
      head.className = "brain-card-head";
      const title = document.createElement("strong");
      title.textContent = `${h.pinned ? "★ " : ""}${h.label}`;
      const meta = document.createElement("small");
      meta.textContent = `${h.count}x · ${Math.round((h.confidence || 0) * 100)}%`;
      head.append(title, meta);
      const sub = document.createElement("div");
      sub.className = "brain-desc";
      sub.textContent = `${h.bucket} · ${h.weekday_scope}${h.muted ? " · muted" : ""}`;
      const acts = document.createElement("div");
      acts.className = "card-actions";
      const pinBtn = document.createElement("button");
      pinBtn.className = "small-btn";
      pinBtn.textContent = h.pinned ? "Unpin" : "Pin";
      pinBtn.onclick = () => send({ type: "habits_update", id: h.id, pinned: !h.pinned });
      const muteBtn = document.createElement("button");
      muteBtn.className = "small-btn";
      muteBtn.textContent = h.muted ? "Unmute" : "Mute";
      muteBtn.onclick = () => send({ type: "habits_update", id: h.id, muted: !h.muted });
      const delBtn = document.createElement("button");
      delBtn.className = "small-btn danger-outline";
      delBtn.textContent = "Delete";
      delBtn.onclick = () => send({ type: "habits_delete", id: h.id });
      acts.append(pinBtn, muteBtn, delBtn);
      card.append(head, sub, acts);
      box.appendChild(card);
    });
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case "hello":
        populatePersonaSelects(msg.personas, msg.active_persona?.id, msg.settings?.default_persona);
        applyPersonaTheme(msg.active_persona);
        updateSettingsUI(msg.settings || {});
        if (msg.scan) renderScan(msg.scan);
        if (msg.notice) el("subAgent").textContent = msg.notice;
        syncSecretsToBackend().then(() => {
          if (!state.settings.onboarding_done && window.vayuOnboarding) {
            window.vayuOnboarding.start({
              send,
              startStep: state.settings.onboarding_step || 1,
              getCtx: () => ({ personas: state.personas, activePersona: state.activePersona, settings: state.settings, scan: state.lastScan }),
              onDone: () => startAlwaysOnMic(),
            });
          }
        });
        break;
      case "warm_state":
        updateWarmChip(msg.warm);
        break;
      case "full_access_status":
        updateFullAccessChip(msg.on, msg.label);
        break;
      case "voice_verified":
        state.verifying = false;
        if (msg.ok) {
          state.micMode = "active";
          state.ownerVerifiedUntil = Date.now() + 20_000;
          updateMicChip();
          if (state.pendingWakeSwitch) {
            const p = state.pendingWakeSwitch;
            state.pendingWakeSwitch = null;
            send({ type: "wake_persona", name: p.name, text: p.text });
          } else {
            send({ type: "voice_start" });
          }
        } else {
          state.pendingWakeSwitch = null;
        }
        break;
      case "voice_rejected":
        el("subAgent").textContent = msg.message;
        window.vayuAudio.speakLocal(msg.message);
        showNotice(msg.message, 4500);
        break;
      case "enroll_result":
        el("enrollMsg").textContent = msg.message;
        if (msg.ok && msg.embedding_json) {
          const slotKey = msg.slot === 2 ? "voice_embedding_2" : "voice_embedding";
          window.vayu.setSecret(slotKey, msg.embedding_json).then(() => syncSecretsToBackend());
        }
        break;
      case "pin_result":
        el("pinMsg").textContent = msg.message;
        if (msg.ok && msg.pin_hash) window.vayu.setSecret("pin_hash", msg.pin_hash).then(() => syncSecretsToBackend());
        break;
      case "pin_unlocked":
        el("pinMsg").textContent = msg.ok ? `Unlocked for ${msg.minutes} min.` : msg.message;
        if (msg.ok) {
          el("pinModal").classList.add("hidden");
          if (msg.settings) updateSettingsUI(msg.settings);
        }
        break;
      case "status": {
        el("voiceState").textContent = msg.label || "";
        const orbMode = msg.state === "speaking" || msg.state === "thinking" || msg.state === "listening" ? msg.state : "idle";
        window.vayuGalaxy.setSpeaking(orbMode === "speaking");
        window.vayuVoiceOrb?.setMode(orbMode);
        if (msg.state === "working") {
          state.agents = [{ name: state.activePersona?.name || "Vayu", color: state.activePersona?.theme?.accent, action: msg.label, status: "working", progress: "active" }];
          renderAgents();
          pushTimeline(msg.label);
        } else if (msg.state === "idle" || msg.state === "listening") {
          state.agents = [];
          renderAgents();
        }
        syncOrbCompact(orbMode);
        break;
      }
      case "subtitle":
        if (msg.role === "user") {
          el("subUser").textContent = msg.text;
          pushSessionLine("Owner", msg.text);
        } else {
          renderSyncedSubtitle(msg.text, true);
          pushSessionLine(state.activePersona?.name || "Vayu", msg.text);
          const badge = el("providerBadge");
          if (msg.provider_label || msg.provider) {
            badge.textContent = `via ${msg.provider_label || msg.provider}`;
            badge.classList.remove("hidden");
          }
        }
        break;
      case "audio_out":
        window.vayuAudio.playPcm24(msg.data, (lvl) => {
          window.vayuGalaxy.setEnergy(lvl * 2.2);
          window.vayuVoiceOrb?.setEnergy(Math.min(1, lvl * 1.4));
        });
        window.vayuGalaxy.setSpeaking(true);
        window.vayuVoiceOrb?.setMode("speaking");
        syncOrbCompact("speaking");
        break;
      case "interrupted":
        window.vayuAudio.stopPlayback();
        window.vayuGalaxy.setSpeaking(false);
        window.vayuVoiceOrb?.setMode(state.micMode === "muted" ? "idle" : "listening");
        renderSyncedSubtitle(el("subAgent").textContent, false);
        el("voiceState").textContent = "Stopped";
        break;
      case "persona_changed":
        applyPersonaTheme(msg.persona);
        if (msg.greeting) renderSyncedSubtitle(msg.greeting, true);
        break;
      case "scan_progress":
        el("progressBanner").classList.remove("hidden");
        el("progressText").textContent = msg.label;
        el("progressBar").style.width = `${msg.percent || 0}%`;
        if (msg.percent >= 100) setTimeout(() => el("progressBanner").classList.add("hidden"), 1200);
        break;
      case "scan_result":
        if (msg.settings) updateSettingsUI(msg.settings);
        renderScan(msg.scan);
        window.vayuOnboarding?.onScan?.(msg.scan);
        break;
      case "settings_updated":
        updateSettingsUI(msg.settings);
        if (msg.message) el("settingsMsg").textContent = msg.message;
        break;
      case "memory_graph":
        renderMemGraph(msg.items || [], msg.layer);
        showMemoryTab("memory");
        openDrawer("memoryDrawer");
        break;
      case "habits_list":
        renderHabits(msg.items || []);
        showMemoryTab("habits");
        el("memoryDrawer")?.classList.remove("hidden");
        break;
      case "habits_export_data": {
        const blob = new Blob([JSON.stringify(msg.data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "vayu-habits.json";
        a.click();
        URL.revokeObjectURL(url);
        break;
      }
      case "habit_suggestion":
        state.activeHabitSuggestion = msg.habit;
        el("habitSuggestionText").textContent = msg.text;
        el("habitSuggestionBanner").classList.remove("hidden");
        window.vayuAudio.speakLocal(msg.text);
        break;
      case "action_log":
        el("todayLogBody").textContent = `${msg.data.summary_hinglish}\n\n` + (msg.data.recent || []).map((x) => `• ${x.ts} [${x.tool}] ${x.summary}`).join("\n");
        openDrawer("logDrawer");
        break;
      case "hud_bar":
        showNotice(`${msg.kind}: ${msg.label || `${msg.value}%`}`, 1800);
        break;
      case "confirm_request":
        state.pendingConfirmId = msg.id;
        el("confirmTitle").textContent = `${msg.tool} — ${msg.reason}`;
        el("confirmArgs").textContent = JSON.stringify(msg.args, null, 2);
        el("confirmModal").classList.remove("hidden");
        window.vayuAudio.speakLocal(`${msg.tool} chalane se pehle confirmation chahiye.`);
        break;
      case "calib_result":
        el(`res-${msg.test}`).textContent = msg.summary;
        pushTimeline(`Calib ${msg.test}: ${msg.summary}`);
        break;
      case "notice":
        showNotice(msg.message);
        break;
      case "error":
      case "offline":
        showNotice(msg.message, 6500);
        break;
    }
  }

  // Bind UI controls (no text chat composer exists — commands are voice only).
  el("btnLangToggle").onclick = () => send({ type: "save_settings", language: state.settings.language === "en" ? "hinglish" : "en" });
  el("btnMute").onclick = () => (state.micMode === "muted" ? startAlwaysOnMic() : muteMicFully());
  el("btnStop").onclick = () => {
    window.vayuAudio.stopPlayback();
    window.vayuGalaxy.setSpeaking(false);
    window.vayuGalaxy.burst();
    window.vayuVoiceOrb?.setMode("idle");
    clearInterval(state.wordTimer);
    send({ type: "stop" });
  };

  el("btnMemory").onclick = () => send({ type: "mem_graph_get" });
  el("btnHabits").onclick = () => send({ type: "habits_get" });
  el("btnOpenHabitsFromSt").onclick = () => send({ type: "habits_get" });
  el("btnTabMemory").onclick = () => showMemoryTab("memory");
  el("btnTabHabits").onclick = () => { showMemoryTab("habits"); send({ type: "habits_get" }); };
  el("btnExportHabits").onclick = () => send({ type: "habits_export" });
  el("btnWipeHabits").onclick = () => send({ type: "habits_wipe" });
  el("btnHabitSugYes").onclick = () => {
    const h = state.activeHabitSuggestion;
    el("habitSuggestionBanner").classList.add("hidden");
    if (h) send({ type: "habit_suggestion_response", id: h.id, app_hint: h.app_hint, accepted: true });
    state.activeHabitSuggestion = null;
  };
  el("btnHabitSugNo").onclick = () => {
    const h = state.activeHabitSuggestion;
    el("habitSuggestionBanner").classList.add("hidden");
    if (h) send({ type: "habit_suggestion_response", id: h.id, app_hint: h.app_hint, accepted: false });
    state.activeHabitSuggestion = null;
  };
  el("btnAddExcl").onclick = () => {
    showNotice("Say or add app exclusion in config/app.json — default password/banking/incognito apps are already excluded.");
  };
  el("btnTodayLog").onclick = () => send({ type: "get_today_log" });
  el("btnScan").onclick = () => openDrawer("scanDrawer");
  el("btnCalib").onclick = () => openDrawer("calibDrawer");
  el("btnSettings").onclick = () => openDrawer("settingsDrawer");
  el("btnOpenPinPad").onclick = () => el("pinModal").classList.remove("hidden");
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => el(b.dataset.close).classList.add("hidden")));

  el("btnRescan").onclick = () => send({ type: "scan" });
  el("btnStGrantAccess").onclick = requestFullAccess;
  el("btnStRevokeAccess").onclick = () => send({ type: "revoke_full_access" });
  el("btnQuickRevoke").onclick = () => send({ type: "revoke_full_access" });
  el("btnAbhiNahi").onclick = () => send({ type: "mute_followups_today" });
  el("btnResetPersonaLayer").onclick = () => send({ type: "persona_reset_layer" });
  el("btnWipeMem").onclick = () => send({ type: "mem_graph_wipe" });
  el("btnExportMem").onclick = () => send({ type: "mem_graph_export" });

  el("selPersona").onchange = (e) => send({ type: "switch_persona", name: e.target.value });
  el("btnSaveSettings").onclick = () => {
    send({
      type: "save_settings",
      brain: el("selBrain").value,
      default_persona: el("selDefaultPersona").value,
      confirm_irreversible: el("chkConfirmIrrev").checked,
      voice_strictness: Number(el("rngStrictness").value),
      followups_enabled: el("chkFollowups").checked,
      dnd_enabled: el("chkDnd").checked,
      habit_learning_enabled: el("chkHabitLearning").checked,
      habit_auto_open: el("chkHabitAutoOpen").checked,
      habit_max_suggestions_per_day: Number(el("inpHabitMaxSug").value || 2),
    });
  };
  el("btnReloadConfig").onclick = () => send({ type: "reload_config" });
  el("btnDownloadModel").onclick = () => send({ type: "download_model" });
  el("btnSetPin").onclick = () => {
    send({ type: "set_pin", pin: el("inpPin").value.trim() });
    el("inpPin").value = "";
  };
  el("btnUnlockPin").onclick = () => {
    send({ type: "unlock_pin", pin: el("inpPin").value.trim() });
    el("inpPin").value = "";
  };
  el("btnEnrollVoice").onclick = async () => {
    const out = el("enrollMsg");
    const samples = [];
    for (let i = 1; i <= 3; i++) {
      out.textContent = `Speak wake word ${i}/3…`;
      samples.push(await window.vayuAudio.recordSample(2200));
    }
    send({ type: "enroll_voice", slot: 1, samples });
  };
  document.querySelectorAll("[data-save-key]").forEach((btn) => {
    btn.onclick = async () => {
      const inp = el(btn.dataset.src);
      if (!inp.value.trim()) return;
      await window.vayu.setSecret(btn.dataset.saveKey, inp.value.trim());
      inp.value = "";
      await syncSecretsToBackend();
    };
  });
  document.querySelectorAll("[data-remove-key]").forEach((btn) => {
    btn.onclick = async () => {
      await window.vayu.removeSecret(btn.dataset.removeKey);
      await syncSecretsToBackend();
    };
  });
  document.querySelectorAll("[data-test]").forEach((btn) => {
    btn.onclick = () => send({ type: "test_connection", provider: btn.dataset.test, api_key: btn.dataset.src ? el(btn.dataset.src).value.trim() : "" });
  });
  document.querySelectorAll("[data-run]").forEach((b) => {
    b.onclick = async () => {
      const test = b.dataset.run;
      el(`res-${test}`).textContent = "Running…";
      if (test === "kaan") {
        const res = await window.vayuAudio.probeMicLevel(1600);
        el("res-kaan").textContent = `OK · ${res.db} dB`;
        return;
      }
      if (test === "awaaz") window.vayuAudio.playTestChime();
      send({ type: "calibrate", test });
    };
  });
  el("btnRunAll").onclick = () => ["haath", "aankhen", "awaaz", "kaan", "roshni"].forEach((t, i) => setTimeout(() => document.querySelector(`[data-run="${t}"]`).click(), i * 350));
  el("btnConfirmYes").onclick = () => { el("confirmModal").classList.add("hidden"); send({ type: "confirm_response", id: state.pendingConfirmId, approved: true }); };
  el("btnConfirmNo").onclick = () => { el("confirmModal").classList.add("hidden"); send({ type: "confirm_response", id: state.pendingConfirmId, approved: false }); };
  el("winMin").onclick = () => window.vayu.minimize();
  el("winMax").onclick = () => window.vayu.toggleMaximize();
  el("winClose").onclick = () => window.vayu.close();

  window.vayuVoiceOrb?.init("voiceOrb", "voiceOrbWrap", (mode) =>
    mode === "speaking" ? window.vayuAudio.getOutputAnalyser() : mode === "listening" ? window.vayuAudio.getInputAnalyser() : null
  );

  const cfg = await window.vayu.getConfig();
  function connect() {
    const ws = new WebSocket(`${cfg.wsUrl}/?token=${encodeURIComponent(cfg.token)}`);
    state.ws = ws;
    ws.onmessage = (evt) => {
      try { handleMessage(JSON.parse(evt.data)); } catch {}
    };
    ws.onclose = () => {
      el("voiceState").textContent = "Reconnecting…";
      setTimeout(connect, 1500);
    };
  }
  connect();
})();
