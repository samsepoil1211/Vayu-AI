const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("vayu", {
  getConfig: () => ipcRenderer.invoke("vayu:config"),
  getSecretsStatus: () => ipcRenderer.invoke("vayu:secrets-status"),
  setSecret: (name, value) => ipcRenderer.invoke("vayu:secret-set", name, value),
  removeSecret: (name) => ipcRenderer.invoke("vayu:secret-remove", name),
  getSecretsBundle: () => ipcRenderer.invoke("vayu:secrets-bundle"),
  grantFullAccess: () => ipcRenderer.invoke("vayu:grant-full-access"),
  setStartup: (enable) => ipcRenderer.invoke("vayu:set-startup", enable),
  getStartup: () => ipcRenderer.invoke("vayu:get-startup"),
  openInstalledApps: () => ipcRenderer.invoke("vayu:open-installed-apps"),
  setRememberAccess: (remember) => ipcRenderer.invoke("vayu:set-remember-access", remember),
  setGlowFrame: (active, color) => ipcRenderer.send("vayu:set-glow-frame", active, color),
  minimize: () => ipcRenderer.send("vayu:win-min"),
  toggleMaximize: () => ipcRenderer.send("vayu:win-max"),
  close: () => ipcRenderer.send("vayu:win-close"),
  onBackendExit: (cb) => {
    const handler = (_evt, code) => cb(code);
    ipcRenderer.on("backend-exit", handler);
    return () => ipcRenderer.removeListener("backend-exit", handler);
  },
});
