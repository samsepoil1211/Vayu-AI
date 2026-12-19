/* Vayu 12-Step First-Run Onboarding (Electron Renderer).
 * Persists current step in backend settings so onboarding resumes cleanly after restart.
 */
(function () {
  const TOTAL_STEPS = 13;
  const el = (id) => document.getElementById(id);

  const state = {
    step: 1,
    active: false,
    send: null,
    getCtx: null,
    wakeHits: 0,
    ownerName: "",
    toolTarget: 0,
    toolShown: 0,
    scanData: null,
    onDone: null,
  };

  function subtitle(hi, en) {
    const lang = state.getCtx?.()?.settings?.language || "hinglish";
    return lang === "en" ? en : hi;
  }

  function renderDots() {
    const dots = el("obDots");
    if (!dots) return;
    dots.innerHTML = "";
    for (let i = 1; i <= TOTAL_STEPS; i++) {
      const d = document.createElement("span");
      d.className = `ob-dot ${i === state.step ? "active" : i < state.step ? "done" : ""}`;
      dots.appendChild(d);
    }
  }

  function persistStep(s) {
    state.step = Math.max(1, Math.min(TOTAL_STEPS, s));
    state.send?.({ type: "save_settings", onboarding_step: state.step });
  }

  function setFrameGlow(on) {
    const color = state.getCtx?.()?.activePersona?.theme?.accent || "#60a5fa";
    window.vayu?.setGlowFrame?.(Boolean(on), color);
  }

  function renderStep() {
    const root = el("obStageBody");
    const sub = el("obSubLine");
    if (!root || !sub) return;
    renderDots();
    root.innerHTML = "";
    setFrameGlow(state.step === 2);

    const ctx = state.getCtx?.() || {};
    const personas = ctx.personas || [];
    const scan = ctx.scan || state.scanData;
    const settings = ctx.settings || {};

    const addBtns = (labels) => {
      const row = document.createElement("div");
      row.className = "onboard-foot";
      labels.forEach(({ text, cls, onClick }) => {
        const b = document.createElement("button");
        b.className = cls || "dock-btn mic-btn";
        b.type = "button";
        b.textContent = text;
        b.onclick = onClick;
        row.appendChild(b);
      });
      root.appendChild(row);
    };

    const next = () => {
      if (state.step >= TOTAL_STEPS) {
        finish();
        return;
      }
      persistStep(state.step + 1);
      renderStep();
    };

    if (state.step === 1) {
      sub.textContent = subtitle("Windows check chal raha hai…", "Checking Windows version…");
      const plat = navigator.userAgent;
      const h = document.createElement("h2");
      h.textContent = "Step 1 · OS Check";
      const p = document.createElement("p");
      p.className = "brain-desc";
      p.textContent = `Environment: ${plat.includes("Windows") ? "Windows 10+ verified by Electron shell." : "Non-Windows desktop runtime."} Older than Windows 10 is politely blocked on launch.`;
      root.append(h, p);
      addBtns([{ text: "Aage chalo", onClick: next }]);
    } else if (state.step === 2) {
      sub.textContent = subtitle("Main tumhare PC ko dekh raha hoon…", "Scanning your real hardware & folders…");
      const h = document.createElement("h2");
      h.textContent = "Step 2 · Live PC Scan";
      const pre = document.createElement("pre");
      pre.className = "ob-pre";
      if (scan) {
        pre.textContent =
          `CPU: ${scan.cpu}\nCores: ${scan.physical_cores} physical / ${scan.logical_cores} logical\n` +
          `RAM: ${scan.ram_used_gb} / ${scan.ram_total_gb} GB\nGPU: ${(scan.gpus || []).join(", ") || "N/A"}\n` +
          `Disks: ${(scan.disks || []).map((d) => `${d.mount} ${d.total_gb}GB`).join(", ")}\n` +
          `Apps (registry): ${(scan.installed_apps || []).length} · Desktop: ${(scan.desktop_items || []).length} · Downloads: ${(scan.downloads_items || []).length}`;
      } else {
        pre.textContent = "Scanning hardware, registry apps, Downloads & Desktop…";
        state.send?.({ type: "scan" });
      }
      const openApps = document.createElement("button");
      openApps.className = "small-btn";
      openApps.textContent = "Open Windows Settings > Installed apps";
      openApps.onclick = () => window.vayu?.openInstalledApps?.();
      root.append(h, pre, openApps);
      addBtns([{ text: "Next", onClick: next }]);
    } else if (state.step === 3) {
      sub.textContent = subtitle("Sirf wahi tools gin raha hoon jo is PC par pass hue.", "Counting only tools passing health checks on this PC.");
      const stats = settings.tool_stats || { active_count: 0, configured_count: 0 };
      state.toolTarget = stats.active_count || 0;
      const h = document.createElement("h2");
      h.textContent = "Step 3 · Active Tools Ready";
      const big = document.createElement("div");
      big.className = "ob-big-num";
      big.textContent = `${state.toolShown} / ${stats.configured_count || state.toolTarget}`;
      root.append(h, big);
      const timer = setInterval(() => {
        if (state.step !== 3 || state.toolShown >= state.toolTarget) {
          clearInterval(timer);
          return;
        }
        state.toolShown += 1;
        big.textContent = `${state.toolShown} / ${stats.configured_count || state.toolTarget}`;
      }, 28);
      addBtns([{ text: "Next", onClick: next }]);
    } else if (state.step === 4) {
      const apps = (scan?.installed_apps || []).slice(0, 12);
      sub.textContent = subtitle("Kisi app ka naam bolo ya tap karo, khol dunga.", "Say or tap an app name to launch it.");
      const h = document.createElement("h2");
      h.textContent = `Step 4 · App Wheel (${(scan?.installed_apps || []).length} apps detected)`;
      const wheel = document.createElement("div");
      wheel.className = "ob-wheel";
      apps.forEach((a) => {
        const chip = document.createElement("button");
        chip.className = "small-btn";
        chip.textContent = a.name;
        chip.onclick = () => state.send?.({ type: "text_command", text: `open ${a.name}` });
        wheel.appendChild(chip);
      });
      if (!apps.length) {
        const none = document.createElement("p");
        none.className = "brain-desc";
        none.textContent = "Waiting for registry app scan…";
        wheel.appendChild(none);
      }
      root.append(h, wheel);
      addBtns([{ text: "Next", onClick: next }]);
    } else if (state.step === 5) {
      sub.textContent = subtitle("Haath, Aankhen, Awaaz, Kaan aur Roshni check karo.", "Run real tests for apps, files, audio, mic, and brightness.");
      const h = document.createElement("h2");
      h.textContent = "Step 5 · Live Calibration";
      const grid = document.createElement("div");
      grid.className = "ob-mini-grid";
      [["haath", "Haath (apps)"], ["aankhen", "Aankhen (files)"], ["awaaz", "Awaaz (volume HUD)"], ["kaan", "Kaan (mic dB)"], ["roshni", "Roshni (brightness HUD)"]].forEach(([k, lbl]) => {
        const b = document.createElement("button");
        b.className = "small-btn";
        b.textContent = `Test ${lbl}`;
        b.onclick = () => {
          if (k === "kaan") window.vayuAudio.probeMicLevel(1500).then((r) => (sub.textContent = `Mic OK: ${r.db} dB`));
          else state.send?.({ type: "calibrate", test: k });
        };
        grid.appendChild(b);
      });
      root.append(h, grid);
      addBtns([{ text: "Next", onClick: next }]);
    } else if (state.step === 6) {
      sub.textContent = subtitle("Kamra shaant ho toh wake word 3 baar bolo.", "Check room noise and say the wake word 3 times.");
      const h = document.createElement("h2");
      h.textContent = "Step 6 · Voice Enrollment";
      const msg = document.createElement("div");
      msg.className = "test-out";
      msg.textContent = `Wake samples: ${state.wakeHits}/3`;
      const btn = document.createElement("button");
      btn.className = "dock-btn mic-btn";
      btn.textContent = "Check room noise & enroll 3 samples";
      btn.onclick = async () => {
        const probe = await window.vayuAudio.probeMicLevel(1000);
        sub.textContent = probe.db < -28 ? "Kamra shaant hai. Badhiya." : `Background noise: ${probe.db} dB — thoda paas se bolo.`;
        const samples = [];
        for (let i = 1; i <= 3; i++) {
          msg.textContent = `Recording wake word ${i}/3…`;
          samples.push(await window.vayuAudio.recordSample(2000));
          state.wakeHits = i;
          msg.textContent = `Wake samples: ${i}/3`;
        }
        state.send?.({ type: "enroll_voice", slot: 1, samples });
      };
      root.append(h, msg, btn);
      addBtns([{ text: "Skip", cls: "ghost-btn", onClick: next }, { text: "Next", onClick: next }]);
    } else if (state.step === 7) {
      sub.textContent = subtitle("Main tumhe kya bulaun? (Voice se batao)", "What should I call you? (Speak aloud)");
      const h = document.createElement("h2");
      h.textContent = "Step 7 · Name Capture (Voice Only)";
      const nameDisplay = document.createElement("div");
      nameDisplay.className = "ob-big-num";
      nameDisplay.style.color = "#fbbf24";
      nameDisplay.textContent = settings.owner_name || state.ownerName || "—";
      const speakBtn = document.createElement("button");
      speakBtn.className = "dock-btn mic-btn";
      speakBtn.textContent = "Capture Name by Voice";
      speakBtn.onclick = () => {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) {
          sub.textContent = "Speech recognition unavailable here — continue and set later by voice.";
          return;
        }
        const rec = new SR();
        rec.lang = "en-IN";
        rec.onresult = (evt) => {
          const heard = evt.results?.[0]?.[0]?.transcript?.trim() || "";
          if (heard) {
            state.ownerName = heard;
            nameDisplay.textContent = heard;
            state.send?.({ type: "save_settings", owner_name: heard });
          }
        };
        rec.start();
      };
      root.append(h, nameDisplay, speakBtn);
      addBtns([{ text: "Skip", cls: "ghost-btn", onClick: next }, { text: "Next", onClick: next }]);
    } else if (state.step === 8) {
      sub.textContent = subtitle("Apna favourite persona chuno — galaxy rang badlega.", "Pick your persona orb — the galaxy recolours live.");
      const h = document.createElement("h2");
      h.textContent = "Step 8 · Persona Picker (5 Orbs)";
      const orbs = document.createElement("div");
      orbs.className = "ob-orbs";
      personas.forEach((p) => {
        const btn = document.createElement("button");
        btn.className = "ob-orb";
        btn.style.borderColor = p.theme?.accent || "#60a5fa";
        btn.style.boxShadow = `0 0 18px ${p.theme?.glow || "rgba(96,165,250,0.4)"}`;
        btn.textContent = p.name;
        btn.onclick = () => {
          state.send?.({ type: "switch_persona", name: p.id, greet: true });
          state.send?.({ type: "save_settings", default_persona: p.id });
          sub.textContent = p.greeting;
        };
        orbs.appendChild(btn);
      });
      root.append(h, orbs);
      addBtns([{ text: "Next", onClick: next }]);
    } else if (state.step === 9) {
      sub.textContent = subtitle("Ek ya zyada brain connect karo — keys DPAPI se encrypted hongi.", "Connect one or more brains — keys encrypt via Windows DPAPI.");
      const h = document.createElement("h2");
      h.textContent = "Step 9 · Connect Your Brain";
      const g = document.createElement("input");
      g.type = "password";
      g.placeholder = "Gemini API key";
      const c = document.createElement("input");
      c.type = "password";
      c.placeholder = "Claude API key";
      const row = document.createElement("div");
      row.className = "card-actions";
      const saveG = document.createElement("button");
      saveG.className = "small-btn";
      saveG.textContent = "Save & Test Gemini";
      saveG.onclick = async () => {
        if (g.value.trim()) await window.vayu.setSecret("gemini_key", g.value.trim());
        state.send?.({ type: "test_connection", provider: "gemini", api_key: g.value.trim() });
      };
      const saveC = document.createElement("button");
      saveC.className = "small-btn";
      saveC.textContent = "Save & Test Claude";
      saveC.onclick = async () => {
        if (c.value.trim()) await window.vayu.setSecret("claude_key", c.value.trim());
        state.send?.({ type: "test_connection", provider: "claude", api_key: c.value.trim() });
      };
      row.append(saveG, saveC);
      root.append(h, g, c, row);
      addBtns([{ text: "Skip (offline)", cls: "ghost-btn", onClick: next }, { text: "Next", onClick: next }]);
    } else if (state.step === 10) {
      sub.textContent = subtitle("Jo chaho; baaki baad me bhi.", "Connect whichever accounts you want; skip the rest for later.");
      const h = document.createElement("h2");
      h.textContent = "Step 10 · Connect Your Accounts";
      const grid = document.createElement("div");
      grid.className = "ob-mini-grid";
      ["Gmail", "Calendar", "YouTube", "Contacts"].forEach((acc) => {
        const card = document.createElement("div");
        card.className = "brain-card";
        card.innerHTML = `<strong>${acc}</strong><span class="brain-desc">Optional OAuth (add later in Settings)</span>`;
        grid.appendChild(card);
      });
      root.append(h, grid);
      addBtns([{ text: "Aage chalo", onClick: next }]);
    } else if (state.step === 11) {
      sub.textContent = subtitle("Sirf tumhare bolne par hi kaam karunga.", "Give full system access? I will only act when you tell me.");
      const h = document.createElement("h2");
      h.textContent = "Step 11 · Full System Access";
      const rem = document.createElement("label");
      rem.className = "check-row";
      rem.innerHTML = `<input type="checkbox" id="obRemAccess" /><span>Remember after reboot (scheduled task at logon)</span>`;
      root.append(h, rem);
      addBtns([
        { text: "Not now", cls: "ghost-btn", onClick: next },
        {
          text: "Grant",
          onClick: async () => {
            const remember = Boolean(el("obRemAccess")?.checked);
            const res = await window.vayu?.grantFullAccess?.();
            if (res?.ok) state.send?.({ type: "bind_full_access", pipeName: res.pipeName, pipeToken: res.pipeToken });
            if (remember) window.vayu?.setRememberAccess?.(true);
            state.send?.({ type: "save_settings", remember_full_access: remember });
            next();
          },
        },
      ]);
    } else if (state.step === 12) {
      sub.textContent = subtitle("Default OFF hai — jab tak tum haan nahi kahoge, kuch record nahi hoga.", "Default OFF — nothing is recorded until you explicitly agree.");
      const h = document.createElement("h2");
      h.textContent = "Step 12 · Main tumhare PC use karne ke tareeke se seekhun?";
      const yesBox = document.createElement("pre");
      yesBox.className = "ob-pre";
      yesBox.textContent =
        "✓ Kya record hoga (sirf local encrypted SQLite, kabhi upload nahi):\n" +
        "• App launches & focus time (app name, time, duration, day of week)\n" +
        "• Task intent category & involved apps\n" +
        "• Repeated sequences (jaise morning: Chrome → Teams → Excel)\n" +
        "• Frequent folders, files, websites (SIRF domain)\n\n" +
        "✗ Kabhi record NAHI hoga:\n" +
        "• Keystrokes, screen content, private window titles (messages, emails, banking)\n" +
        "• Message text, passwords, clipboard, full URLs ya search queries\n" +
        "• Excluded apps (password managers, banking, incognito windows)";
      root.append(h, yesBox);
      addBtns([
        {
          text: "Nahi (OFF rakho)",
          cls: "ghost-btn",
          onClick: () => {
            state.send?.({ type: "save_settings", habit_learning_enabled: false });
            next();
          },
        },
        {
          text: "Haan, local seekho",
          onClick: () => {
            state.send?.({ type: "save_settings", habit_learning_enabled: true });
            next();
          },
        },
      ]);
    } else {
      sub.textContent = subtitle("Windows start hote hi main ready milunga.", "Launch Vayu automatically when Windows starts.");
      const h = document.createElement("h2");
      h.textContent = "Step 13 · Start With Windows";
      const chk = document.createElement("label");
      chk.className = "check-row";
      chk.innerHTML = `<input type="checkbox" id="obStartup" checked /><span>Start Vayu when I sign into Windows</span>`;
      root.append(h, chk);
      addBtns([
        {
          text: "Finish & Enter Vayu",
          onClick: async () => {
            await window.vayu?.setStartup?.(Boolean(el("obStartup")?.checked));
            finish();
          },
        },
      ]);
    }
  }

  function finish() {
    state.active = false;
    setFrameGlow(false);
    el("onboardModal")?.classList.add("hidden");
    state.send?.({ type: "save_settings", onboarding_done: true, onboarding_step: 13 });
    state.onDone?.();
  }

  window.vayuOnboarding = {
    start(opts) {
      state.send = opts.send;
      state.getCtx = opts.getCtx;
      state.onDone = opts.onDone;
      state.step = Math.max(1, Math.min(TOTAL_STEPS, Number(opts.startStep || 1)));
      state.active = true;
      el("onboardModal")?.classList.remove("hidden");
      renderStep();
    },
    onScan(scan) {
      state.scanData = scan;
      if (state.active && (state.step === 2 || state.step === 4)) renderStep();
    },
  };
})();
