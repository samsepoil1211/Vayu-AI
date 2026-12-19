import pkgJson from '../../vayu/package.json?raw';
import workflowYml from '../../vayu/.github/workflows/build.yml?raw';
import gitignore from '../../vayu/.gitignore?raw';
import cfgApp from '../../vayu/config/app.json?raw';
import cfgTools from '../../vayu/config/tools.json?raw';
import electronMain from '../../vayu/electron/main.js?raw';
import electronPreload from '../../vayu/electron/preload.js?raw';
import rendererHtml from '../../vayu/renderer/index.html?raw';
import rendererCss from '../../vayu/renderer/styles.css?raw';
import rendererGalaxy from '../../vayu/renderer/galaxy.js?raw';
import rendererOffice from '../../vayu/renderer/office.js?raw';
import rendererMemoryNet from '../../vayu/renderer/memory_net.js?raw';
import rendererVoiceOrb from '../../vayu/renderer/voice_orb.js?raw';
import rendererAudio from '../../vayu/renderer/audio.js?raw';
import rendererOnboarding from '../../vayu/renderer/onboarding.js?raw';
import rendererApp from '../../vayu/renderer/app.js?raw';
import pyReqs from '../../vayu/backend/requirements.txt?raw';
import pySecurity from '../../vayu/backend/security.py?raw';
import pyScan from '../../vayu/backend/system_scan.py?raw';
import pyTools from '../../vayu/backend/tools.py?raw';
import pyBrain from '../../vayu/backend/brain.py?raw';
import pyLive from '../../vayu/backend/live_gemini.py?raw';
import pyElevated from '../../vayu/backend/elevated_helper.py?raw';
import pyVoiceAuth from '../../vayu/backend/voice_auth.py?raw';
import pyMemory from '../../vayu/backend/memory.py?raw';
import pyLearning from '../../vayu/backend/learning.py?raw';
import pyHabits from '../../vayu/backend/habits.py?raw';
import pyAgentEngine from '../../vayu/backend/agent_engine.py?raw';
import pyWatchdog from '../../vayu/backend/watchdog.py?raw';
import pyMain from '../../vayu/backend/main.py?raw';
import personaDefault from '../../vayu/personas/default.json?raw';
import personaJarvis from '../../vayu/personas/jarvis.json?raw';
import personaFriday from '../../vayu/personas/friday.json?raw';
import personaVenom from '../../vayu/personas/venom.json?raw';
import personaUltron from '../../vayu/personas/ultron.json?raw';
import readmeMd from '../../vayu/README.md?raw';
import { parsePersonaJson, type PersonaConfig } from './personas';

export interface ProjectFile {
  path: string;
  group: 'CI & Config' | 'Electron' | 'Renderer UI' | 'Python Backend' | 'Personas' | 'Docs';
  content: string;
}

export const PROJECT_FILES: ProjectFile[] = [
  { path: '.github/workflows/build.yml', group: 'CI & Config', content: workflowYml },
  { path: 'package.json', group: 'CI & Config', content: pkgJson },
  { path: '.gitignore', group: 'CI & Config', content: gitignore },
  { path: 'config/app.json', group: 'CI & Config', content: cfgApp },
  { path: 'config/tools.json', group: 'CI & Config', content: cfgTools },
  { path: 'electron/main.js', group: 'Electron', content: electronMain },
  { path: 'electron/preload.js', group: 'Electron', content: electronPreload },
  { path: 'renderer/index.html', group: 'Renderer UI', content: rendererHtml },
  { path: 'renderer/styles.css', group: 'Renderer UI', content: rendererCss },
  { path: 'renderer/galaxy.js', group: 'Renderer UI', content: rendererGalaxy },
  { path: 'renderer/office.js', group: 'Renderer UI', content: rendererOffice },
  { path: 'renderer/memory_net.js', group: 'Renderer UI', content: rendererMemoryNet },
  { path: 'renderer/voice_orb.js', group: 'Renderer UI', content: rendererVoiceOrb },
  { path: 'renderer/audio.js', group: 'Renderer UI', content: rendererAudio },
  { path: 'renderer/onboarding.js', group: 'Renderer UI', content: rendererOnboarding },
  { path: 'renderer/app.js', group: 'Renderer UI', content: rendererApp },
  { path: 'backend/requirements.txt', group: 'Python Backend', content: pyReqs },
  { path: 'backend/security.py', group: 'Python Backend', content: pySecurity },
  { path: 'backend/system_scan.py', group: 'Python Backend', content: pyScan },
  { path: 'backend/tools.py', group: 'Python Backend', content: pyTools },
  { path: 'backend/brain.py', group: 'Python Backend', content: pyBrain },
  { path: 'backend/live_gemini.py', group: 'Python Backend', content: pyLive },
  { path: 'backend/elevated_helper.py', group: 'Python Backend', content: pyElevated },
  { path: 'backend/voice_auth.py', group: 'Python Backend', content: pyVoiceAuth },
  { path: 'backend/memory.py', group: 'Python Backend', content: pyMemory },
  { path: 'backend/learning.py', group: 'Python Backend', content: pyLearning },
  { path: 'backend/habits.py', group: 'Python Backend', content: pyHabits },
  { path: 'backend/agent_engine.py', group: 'Python Backend', content: pyAgentEngine },
  { path: 'backend/watchdog.py', group: 'Python Backend', content: pyWatchdog },
  { path: 'backend/main.py', group: 'Python Backend', content: pyMain },
  { path: 'personas/default.json', group: 'Personas', content: personaDefault },
  { path: 'personas/jarvis.json', group: 'Personas', content: personaJarvis },
  { path: 'personas/friday.json', group: 'Personas', content: personaFriday },
  { path: 'personas/venom.json', group: 'Personas', content: personaVenom },
  { path: 'personas/ultron.json', group: 'Personas', content: personaUltron },
  { path: 'README.md', group: 'Docs', content: readmeMd },
];

export const APP_CONFIG = JSON.parse(cfgApp) as {
  wake_word: string;
  default_brain: 'auto' | 'gemini' | 'claude';
  canvas: {
    target_fps: number;
    min_fps_before_step_down: number;
    budgets: { low: number; balanced: number; high: number };
  };
};

export const PERSONAS: PersonaConfig[] = [
  parsePersonaJson(personaJarvis, 'jarvis'),
  parsePersonaJson(personaFriday, 'friday'),
  parsePersonaJson(personaUltron, 'ultron'),
  parsePersonaJson(personaVenom, 'venom'),
  parsePersonaJson(personaDefault, 'default'),
];
