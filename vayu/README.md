# Vayu — Windows 10+ Bilingual Voice AI Desktop Agent

**Vayu** is a Windows 10+ bilingual (English + Hindi/Hinglish) voice AI desktop agent delivered as an NSIS installer `.exe` built automatically via **GitHub Actions**.

- **Stack**: Electron UI (`requestedExecutionLevel: asInvoker`) + Python 3.11 backend (`psutil`, `pyautogui`, `pycaw`, `pywinauto`, `websockets` + stdlib SQLite FTS5) bundled with PyInstaller.
- **Models**: Heavy voice/VAD/speaker models are **not** bundled in the installer; Vayu downloads them on first run into `%APPDATA%\Vayu\models\` with live progress.
- **Security**: API keys, owner voice embeddings (up to 2 profiles), and backup PIN hash are encrypted locally with **Electron `safeStorage` (Windows DPAPI)**. Elevated actions run in a separate helper over an authenticated local named pipe that stays idle and accepts only direct user commands.

## Push to GitHub & Download the `.exe`

1. Create an empty repository on GitHub (for example `vayu-desktop-agent`).
2. Inside the `vayu/` folder, run:

```bash
git init
git add .
git commit -m "Vayu desktop agent"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
git push -u origin main
```

3. Open the repository on GitHub and go to the **Actions** tab.
4. Wait for **Build Vayu Windows Installer** (`windows-latest`) to finish (~4–7 minutes).
5. Open the completed run → **Artifacts** → download **`Vayu-Windows-Installer`**.
6. Extract the zip and run **`Vayu-Setup-1.0.0.exe`** on Windows 10 or Windows 11.

## First-Run 12-Step Onboarding

1. **OS Check** (politely blocks Windows older than 10)
2. **Galaxy Intro & Live PC Scan** (CPU, cores, RAM, GPU, disks, registry apps + Windows Settings > Installed apps, Downloads & Desktop with glowing frame)
3. **Active Tools Counter** (only tools passing health checks on this PC)
4. **App Wheel** (detected apps — tap or say an app name to launch)
5. **Calibration** (`Haath`, `Aankhen`, `Awaaz`, `Kaan`, `Roshni` with real dim/restore brightness HUD)
6. **Voice Enrollment** (mic dB meter, room-noise check, 3× wake-word enrollment)
7. **Name Capture** ("Main tumhe kya bulaun?")
8. **Persona Picker** (5 glowing orbs that recolour the galaxy live)
9. **Connect Your Brain** (Gemini API, Claude API, local `claude` CLI when on PATH)
10. **Connect Your Accounts** (skippable Gmail, Calendar, YouTube, Contacts cards)
11. **Full System Access** (optional UAC-elevated helper with "Remember" option & `"access band karo"` revoke)
12. **Start with Windows** toggle

## Personas (`personas/*.json`)

| Persona | File | Color | Voice | Style |
| --- | --- | --- | --- | --- |
| **Vayu** (Default) | `personas/default.json` | Blue | `Zephyr` | Friendly neutral everyday assistant |
| **Friday** | `personas/friday.json` | Teal | `Kore` | Warm, emotional, caring companion |
| **Venom** | `personas/venom.json` | Purple | `Fenrir` | Blunt, rough, dark humour, loyal |
| **Jarvis** | `personas/jarvis.json` | Gold | `Charon` | Formal, calm, polite, dry wit (`sir`/`boss`) |
| **Ultron** | `personas/ultron.json` | Red | `Orus` | Casual, witty, slightly sarcastic friend |

Edit any `personas/*.json` or `config/*.json` file without rebuilding. Each persona keeps a separate bounded learned layer (`%APPDATA%\Vayu\memory\<id>.layer.json`).

## Voice Commands

- Switch/wake: `"Hey Jarvis, क्या तुम online हो?"`, `"Friday ko bulao"`, `"Venom ban jao"`, `"Ultron mode"`, `"Hey Vayu"`
- Control: `"Rok do"`, `"access band karo"`, `"abhi nahi"` (pause proactive check-ins today)
- Memory: `"yeh yaad rakhna ..."`, `"yeh bhool jao ..."`, `"meri memory dikhao"`, `"personality reset karo"`
- Status: `"Aaj kya kiya"`, `"kya chal raha hai?"`, `"kya kar rahe ho?"`, `"tum theek ho?"`

## Local Development (Windows)

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -r backend/requirements.txt
npm install
npm start
```

> Note: `pyautogui.FAILSAFE` remains enabled — moving the mouse to the top-left corner stops automated input immediately.
