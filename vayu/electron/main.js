const { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, session, shell } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const fs = require("fs");

const WS_PORT = 8765;
const WS_TOKEN = crypto.randomBytes(24).toString("hex");

let mainWindow = null;
let glowWindow = null;
let backendProc = null;
let isQuitting = false;
let restartTimes = [];

function getDataDir() {
  return path.join(app.getPath("appData"), "Vayu");
}

function getLogPath() {
  const dir = path.join(getDataDir(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "crash.log");
}

function logCrash(label, err) {
  try {
    const line = `[${new Date().toISOString()}] ${label}: ${err?.stack || err}\n`;
    fs.appendFileSync(getLogPath(), line, "utf8");
  } catch {
    // Ignore log write failure.
  }
}

process.on("uncaughtException", (err) => logCrash("uncaughtException", err));
process.on("unhandledRejection", (err) => logCrash("unhandledRejection", err));

function isSupportedWindows() {
  if (process.platform !== "win32") return true;
  const major = parseInt(os.release().split(".")[0], 10);
  return Number.isFinite(major) && major >= 10;
}

function getResourceDir(name) {
  return app.isPackaged
    ? path.join(process.resourcesPath, name)
    : path.join(__dirname, "..", name);
}

// --- Encrypted Secrets via Electron safeStorage (Windows DPAPI) ---
function getSecretsPath() {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "safe-secrets.json");
}

function readRawSecretMap() {
  const fp = getSecretsPath();
  if (!fs.existsSync(fp)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeRawSecretMap(map) {
  fs.writeFileSync(getSecretsPath(), JSON.stringify(map, null, 2), "utf8");
}

const ALLOWED_SECRETS = new Set(["gemini_key", "claude_key", "voice_embedding", "voice_embedding_2", "pin_hash", "habits_key"]);

function setEncryptedSecret(name, plaintext) {
  if (!ALLOWED_SECRETS.has(name)) {
    throw new Error("Unsupported secret identifier.");
  }
  const map = readRawSecretMap();
  if (!plaintext) {
    delete map[name];
    writeRawSecretMap(map);
    return true;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("OS encryption (safeStorage / DPAPI) is unavailable on this machine.");
  }
  const buf = safeStorage.encryptString(String(plaintext).trim());
  map[name] = buf.toString("base64");
  writeRawSecretMap(map);
  return true;
}

function getDecryptedSecret(name) {
  const map = readRawSecretMap();
  const b64 = map[name];
  if (!b64 || !safeStorage.isEncryptionAvailable()) return "";
  try {
    return safeStorage.decryptString(Buffer.from(b64, "base64"));
  } catch {
    return "";
  }
}

function getSecretStatus() {
  const map = readRawSecretMap();
  return {
    encryption_available: safeStorage.isEncryptionAvailable(),
    gemini_key: Boolean(map.gemini_key),
    claude_key: Boolean(map.claude_key),
    voice_embedding: Boolean(map.voice_embedding),
    voice_embedding_2: Boolean(map.voice_embedding_2),
    pin_hash: Boolean(map.pin_hash),
    habits_key: Boolean(map.habits_key),
  };
}

function startBackend() {
  if (isQuitting) return;
  const dataDir = getDataDir();
  fs.mkdirSync(dataDir, { recursive: true });

  const env = {
    ...process.env,
    VAYU_PORT: String(WS_PORT),
    VAYU_TOKEN: WS_TOKEN,
    VAYU_DATA_DIR: dataDir,
    VAYU_PERSONAS_DIR: getResourceDir("personas"),
    VAYU_CONFIG_DIR: getResourceDir("config"),
  };

  if (app.isPackaged) {
    const exePath = path.join(process.resourcesPath, "backend", "vayu-backend.exe");
    backendProc = spawn(exePath, [], { env, windowsHide: true, stdio: "pipe" });
  } else {
    const pyCmd = process.platform === "win32" ? "python" : "python3";
    const scriptPath = path.join(__dirname, "..", "backend", "main.py");
    backendProc = spawn(pyCmd, [scriptPath], { env, windowsHide: true, stdio: "pipe" });
  }

  backendProc.stdout.on("data", (d) => process.stdout.write(`[backend] ${d}`));
  backendProc.stderr.on("data", (d) => {
    const txt = String(d);
    if (!txt.includes("key=")) process.stderr.write(`[backend] ${txt}`);
  });
  backendProc.on("error", (err) => logCrash("backendSpawnError", err));
  backendProc.on("exit", (code) => {
    backendProc = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("backend-exit", code);
    }
    if (!isQuitting && code !== 0 && code !== 2) {
      const now = Date.now();
      restartTimes = restartTimes.filter((t) => now - t < 60_000);
      if (restartTimes.length < 3) {
        restartTimes.push(now);
        setTimeout(startBackend, 1500);
      } else {
        logCrash("backendRestartLimit", `Exited repeatedly with code ${code}`);
      }
    }
  });
}

function stopBackend() {
  if (!backendProc) return;
  try {
    backendProc.kill("SIGTERM");
  } catch {
    // Already exited.
  }
  backendProc = null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    frame: false,
    backgroundColor: "#000000",
    title: "Vayu",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.handle("vayu:config", () => ({
  wsUrl: `ws://127.0.0.1:${WS_PORT}`,
  token: WS_TOKEN,
  platform: process.platform,
  osRelease: os.release(),
  appVersion: app.getVersion(),
}));

ipcMain.handle("vayu:secrets-status", () => getSecretStatus());
ipcMain.handle("vayu:secret-set", (_evt, name, value) => {
  setEncryptedSecret(name, value);
  return getSecretStatus();
});
ipcMain.handle("vayu:secret-remove", (_evt, name) => {
  setEncryptedSecret(name, "");
  return getSecretStatus();
});
ipcMain.handle("vayu:secrets-bundle", () => ({
  gemini_key: getDecryptedSecret("gemini_key"),
  claude_key: getDecryptedSecret("claude_key"),
  voice_embedding: getDecryptedSecret("voice_embedding"),
  voice_embedding_2: getDecryptedSecret("voice_embedding_2"),
  pin_hash: getDecryptedSecret("pin_hash"),
  habits_key: getDecryptedSecret("habits_key"),
}));

ipcMain.handle("vayu:set-startup", (_evt, enable) => {
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enable), path: process.execPath });
    return { ok: true, enabled: Boolean(app.getLoginItemSettings().openAtLogin) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.handle("vayu:get-startup", () => {
  try {
    return { ok: true, enabled: Boolean(app.getLoginItemSettings().openAtLogin) };
  } catch {
    return { ok: false, enabled: false };
  }
});

ipcMain.handle("vayu:open-installed-apps", async () => {
  if (process.platform !== "win32") {
    return { ok: false, error: "Windows Settings > Installed apps is Windows 10+ only." };
  }
  await shell.openExternal("ms-settings:appsfeatures");
  return { ok: true };
});

ipcMain.handle("vayu:set-remember-access", (_evt, remember) => {
  if (process.platform !== "win32") {
    return { ok: false, error: "Scheduled logon task is Windows 10+ only." };
  }
  try {
    if (remember) {
      const target = app.isPackaged ? process.execPath : path.join(__dirname, "..", "backend", "elevated_helper.py");
      const cmd = `schtasks /Create /F /RL HIGHEST /SC ONLOGON /TN "VayuFullAccess" /TR "\\"${target}\\""`;
      spawn("cmd.exe", ["/C", cmd], { windowsHide: true, stdio: "ignore" });
    } else {
      spawn("schtasks.exe", ["/Delete", "/F", "/TN", "VayuFullAccess"], { windowsHide: true, stdio: "ignore" });
    }
    return { ok: true, remember: Boolean(remember) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.on("vayu:set-glow-frame", (_evt, active, color) => {
  const accent = typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#60a5fa";
  if (!active) {
    if (glowWindow && !glowWindow.isDestroyed()) glowWindow.close();
    glowWindow = null;
    return;
  }
  if (glowWindow && !glowWindow.isDestroyed()) return;
  const display = screen.getPrimaryDisplay().bounds;
  glowWindow = new BrowserWindow({
    x: display.x,
    y: display.y,
    width: display.width,
    height: display.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  glowWindow.setIgnoreMouseEvents(true);
  const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden"><div style="position:fixed;inset:0;border:4px solid ${accent};box-shadow:inset 0 0 36px ${accent},0 0 24px ${accent};pointer-events:none;box-sizing:border-box;"></div></body></html>`;
  glowWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
});

ipcMain.handle("vayu:grant-full-access", () => {
  if (process.platform !== "win32") {
    return { ok: false, error: "Full system access UAC elevation is Windows 10+ only." };
  }
  const pipeName = `vayu-elevated-${crypto.randomBytes(10).toString("hex")}`;
  const pipeToken = crypto.randomBytes(24).toString("hex");
  const allowPid = backendProc?.pid || 0;

  try {
    if (app.isPackaged) {
      const helperExe = path.join(process.resourcesPath, "backend", "vayu-helper.exe");
      const argStr = `--pipe ${pipeName} --token ${pipeToken} --allow-pid ${allowPid}`;
      spawn(
        "powershell.exe",
        ["-NoProfile", "-Command", `Start-Process -FilePath '${helperExe.replace(/'/g, "''")}' -ArgumentList '${argStr}' -Verb RunAs -WindowStyle Hidden`],
        { windowsHide: true, detached: true, stdio: "ignore" }
      ).unref();
    } else {
      const script = path.join(__dirname, "..", "backend", "elevated_helper.py");
      const argStr = `"${script}" --pipe ${pipeName} --token ${pipeToken} --allow-pid ${allowPid}`;
      spawn(
        "powershell.exe",
        ["-NoProfile", "-Command", `Start-Process -FilePath 'python' -ArgumentList '${argStr.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden`],
        { windowsHide: true, detached: true, stdio: "ignore" }
      ).unref();
    }
    return { ok: true, pipeName, pipeToken };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

ipcMain.on("vayu:win-min", () => {
  if (mainWindow) mainWindow.minimize();
});
ipcMain.on("vayu:win-max", () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on("vayu:win-close", () => {
  if (mainWindow) mainWindow.close();
});

app.whenReady().then(() => {
  if (!isSupportedWindows()) {
    dialog.showMessageBoxSync({
      type: "info",
      title: "Vayu — Unsupported Windows Version",
      message: "Vayu requires Windows 10 or Windows 11.",
      detail: `Detected Windows kernel ${os.release()}. Please upgrade to Windows 10+ to use Vayu safely.`,
      buttons: ["Close"],
    });
    app.quit();
    return;
  }

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === "media");
  });

  startBackend();
  createWindow();
});

app.on("before-quit", () => {
  isQuitting = true;
  stopBackend();
});
app.on("window-all-closed", () => {
  isQuitting = true;
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});
