// SPDX-License-Identifier: CPAL-1.0
//
// The contents of this file are subject to the Common Public Attribution License Version
// 1.0 (the “License”); you may not use this file except in compliance with the License.
// You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
// License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
// been added to cover use of software over a computer network and provide for limited
// attribution for the Original Developer. In addition, Exhibit A has been modified to be
// consistent with Exhibit B.
// Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
// WARRANTY OF ANY KIND, either express or implied. See the License for the specific
// language governing rights and limitations under the License.
// The Original Code is Miai Riichi Viewer.
// The Initial Developer of the Original Code is nanomena.
// All portions of the code written by nanomena are Copyright (c) 2026 nanomena. All Rights
// Reserved.
// Expose only the operations of this window. No Electron API enters the page.
const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  const prefix = '--viewer-languages=';
  const languages = JSON.parse(process.argv.find(arg => arg.startsWith(prefix)).slice(prefix.length));
  contextBridge.exposeInMainWorld('miaiDesktop', {
    languages,
    caption: process.platform === 'darwin' ? {
      native: true,
      show: visible => ipcRenderer.send('viewer:buttons', visible),
    } : {
      native: false,
      minimize: () => ipcRenderer.send('viewer:minimize'),
      toggleMaximize: () => ipcRenderer.send('viewer:toggle-maximize'),
      onMaximized(listener) {
        const changed = (_event, value) => listener(value);
        ipcRenderer.on('viewer:maximized', changed);
        ipcRenderer.send('viewer:caption-state');
        return () => ipcRenderer.removeListener('viewer:maximized', changed);
      },
    },
    library: () => ipcRenderer.invoke('library:list'),
    importGames: () => ipcRenderer.invoke('library:import'),
    gameLog: id => ipcRenderer.invoke('library:log', id),
    models: () => ipcRenderer.invoke('settings:models'),
    tenhouSounds: source => ipcRenderer.invoke('settings:tenhou-sounds', source),
    settings: () => ipcRenderer.invoke('settings:read'),
    updates: () => ipcRenderer.invoke('updates:state'),
    autoUpdate: enabled => ipcRenderer.invoke('updates:automatic', enabled),
    checkUpdates: () => ipcRenderer.invoke('updates:check'),
    downloadUpdate: kind => ipcRenderer.invoke('updates:download', kind),
    onUpdates(listener) {
      const changed = (_event, state) => listener(state);
      ipcRenderer.on('updates:changed', changed);
      return () => ipcRenderer.removeListener('updates:changed', changed);
    },
    saveComparisons: (players, items) => ipcRenderer.invoke('settings:save-comparisons', players, items),
    probe: (players, address) => ipcRenderer.invoke('settings:probe', players, address),
    cancelProbe: players => ipcRenderer.send('settings:cancel-probe', players),
    openData: () => ipcRenderer.invoke('settings:open-data'),
    clearCache: () => ipcRenderer.invoke('settings:clear-cache'),
  });
  // A native caption consumes the mouse wheel on Windows. Capture only a background drag,
  // leaving scrolling and hit testing (including the scaled board) to the document.
  window.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const background = event.target;
    // The canvas owns its outer padding and the room grid owns the gaps between panels.
    // Match those boxes directly so a drag starting inside a panel stays there.
    const surface = background.matches('#root, .page, .canvas-wrap, .canvas-footprint, .canvas, .rr-room');
    if (!surface && !background.closest('.page-home')) return;
    if (background.closest('.card-panel, .player-switch, a, button, input, select, textarea, label, dialog')) return;
    // Keep the client rectangle fixed for the drag. Reading rounded window borders back
    // at fractional display scales compounds the rounding error on every move.
    const { clientX, clientY } = event;
    const { innerWidth: width, innerHeight: height } = window;
    function move(next) {
      ipcRenderer.send('viewer:move', {
        x: Math.round(next.screenX - clientX), y: Math.round(next.screenY - clientY), width, height,
      });
    }
    event.preventDefault();
    background.setPointerCapture(event.pointerId);
    background.addEventListener('pointermove', move);
    background.addEventListener('lostpointercapture', () => background.removeEventListener('pointermove', move), { once: true });
  });
  // A hidden window can paint its background before React mounts. Wait for
  // content in the actual page root and a frame with that content.
  function report(ok) {
    mount.disconnect();
    window.removeEventListener('error', failed, true);
    ipcRenderer.send('viewer:content', ok);
  }
  function failed(event) {
    if (event.target instanceof HTMLScriptElement || event instanceof ErrorEvent) report(false);
  }
  const mount = new MutationObserver(() => {
    if (document.getElementById('root')?.firstElementChild) {
      mount.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => report(true)));
    }
  });
  window.addEventListener('error', failed, true);
  mount.observe(document, { childList: true, subtree: true });

  window.addEventListener('DOMContentLoaded', () => {
    const html = document.documentElement;
    html.classList.add('viewer-window');
    if (process.platform === 'darwin') html.classList.add('viewer-mac');
  });
}
