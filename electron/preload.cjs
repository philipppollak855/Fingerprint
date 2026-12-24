const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('abdruckDesktopUpdater', {
  getBuildInfo: () => ipcRenderer.invoke('abdruck-updater:get-build-info'),
  checkForUpdates: () => ipcRenderer.invoke('abdruck-updater:check'),
  downloadAndInstall: (remote) =>
    ipcRenderer.invoke('abdruck-updater:download-and-install', remote || null),
  onStatusChange: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = (_event, payload) => {
      try {
        listener(payload);
      } catch {
        // ignore listener errors
      }
    };
    ipcRenderer.on('abdruck-updater:status', handler);
    return () => {
      ipcRenderer.removeListener('abdruck-updater:status', handler);
    };
  },
});

contextBridge.exposeInMainWorld('abdruckDesktop', {
  selectArchiveDirectory: (defaultPath) =>
    ipcRenderer.invoke('abdruck-desktop:select-directory', defaultPath || ''),
  openExternalAuth: (sessionId) =>
    ipcRenderer.invoke('abdruck-desktop:open-external-auth', sessionId || ''),
  focusWindow: () => ipcRenderer.invoke('abdruck-desktop:focus-window'),
});
