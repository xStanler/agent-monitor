'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_e, v) => cb(v));

contextBridge.exposeInMainWorld('dock', {
  onState: on('state'),
  onMode: on('dock:mode'),
  onIsland: on('dock:island'),
  onSettings: on('settings'),
  onFocusSession: on('focus-session'),
  getState: () => ipcRenderer.invoke('state:get'),
  getDetail: (sessionId, agentId) => ipcRenderer.invoke('detail:get', sessionId, agentId),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  reportHeight: (h) => ipcRenderer.send('dock:height', h),
  openDashboard: (sessionId) => ipcRenderer.send('open-dashboard', sessionId),
  focusTerminal: (sessionId) => ipcRenderer.invoke('terminal:focus', sessionId),
  decide: (id, decision, message) => ipcRenderer.invoke('approval:decide', id, decision, message),
  reply: (sessionId, text) => ipcRenderer.invoke('reply:send', sessionId, text),
  dismissAsk: (sessionId) => ipcRenderer.send('ask:dismiss', sessionId),
  startTyping: () => ipcRenderer.send('typing', true),
  doneTyping: () => ipcRenderer.send('typing', false),
  sessionFolders: () => ipcRenderer.invoke('session:folders'),
  connectStatus: () => ipcRenderer.invoke('connect:status'),
  connectAgents: () => ipcRenderer.invoke('connect:agents'),
  connectAgent: (id, on) => ipcRenderer.invoke('connect:agent', id, on),
  connect: (on) => ipcRenderer.invoke('connect:set', on),
  listTerminals: () => ipcRenderer.invoke('session:terminals'),
  platform: process.platform,
  browseFolder: (from) => ipcRenderer.invoke('session:browse', from),
  startSession: (cwd, prompt, agent) => ipcRenderer.invoke('session:start', cwd, prompt, agent),
  agents: () => ipcRenderer.invoke('session:agents'),
  onSessionForm: on('session:form'),
  onHistory: on('history'),
  getHistory: () => ipcRenderer.invoke('history:get'),
});
