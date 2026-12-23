const { contextBridge, ipcRenderer } = require('electron');

const VALID_SUPERVISOR_CHANNELS = new Set(['supervisor:event']);

contextBridge.exposeInMainWorld('funDesktop', {
  getBootInfo: () => ipcRenderer.invoke('app:get-boot-info'),
  respondToCloseRequest: (confirm) => ipcRenderer.invoke('app:confirm-close-response', { confirm: Boolean(confirm) }),

  supervisor: {
    getState: () => ipcRenderer.invoke('supervisor:get-state'),
    getQr: () => ipcRenderer.invoke('supervisor:get-qr'),
    getAudit: (opts = {}) => ipcRenderer.invoke('supervisor:get-audit', opts),
    start: () => ipcRenderer.invoke('supervisor:start'),
    stop: (opts = {}) => ipcRenderer.invoke('supervisor:stop', opts),
    reconnect: () => ipcRenderer.invoke('supervisor:reconnect'),
    listGroups: () => ipcRenderer.invoke('supervisor:list-groups'),
    triggerDemoScenario: (scenario) => ipcRenderer.invoke('supervisor:trigger-demo', { scenario }),
  },

  config: {
    get: () => ipcRenderer.invoke('config:get'),
    patch: (payload) => ipcRenderer.invoke('config:patch', payload),
    applyPreset: (payload) => ipcRenderer.invoke('config:apply-preset', payload),
  },

  secrets: {
    save: (payload) => ipcRenderer.invoke('secrets:save', payload),
  },

  presets: {
    list: () => ipcRenderer.invoke('presets:list'),
  },

  diagnostics: {
    runLocal: () => ipcRenderer.invoke('diagnostics:run-local'),
    runLlm: () => ipcRenderer.invoke('diagnostics:run-llm'),
  },

  dashboard: {
    open: () => ipcRenderer.invoke('dashboard:open'),
  },

  clipboard: {
    copySanitized: (payload) => ipcRenderer.invoke('clipboard:copy-sanitized', payload),
  },

  onSupervisorEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('supervisor:event', listener);
    return () => {
      if (VALID_SUPERVISOR_CHANNELS.has('supervisor:event')) {
        ipcRenderer.removeListener('supervisor:event', listener);
      }
    };
  },

  onCloseRequest: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('app:confirm-close-request', listener);
    return () => {
      ipcRenderer.removeListener('app:confirm-close-request', listener);
    };
  },
});
