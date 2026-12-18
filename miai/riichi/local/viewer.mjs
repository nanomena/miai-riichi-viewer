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
// The child sends the reserved port (two bytes), then R after warm-up and listen.
// EOF in the opposite direction requests normal Uvicorn drain.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const checkout = fileURLToPath(new URL('../../../', import.meta.url));

export function startViewer(python, data, models, port) {
  const child = spawn(python, ['-m', 'miai.riichi.local.desktop', '--data', data, '--port', port, '--models', models], {
    cwd: checkout, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
  });
  const control = child.stdout;
  let stopping = false;
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (stopping && code === 0) resolve();
      else reject(new Error(`Viewer server (--port ${port}) exited (${signal ?? code}). See its startup log.`));
    });
  });
  function read(size) {
    return new Promise((resolve, reject) => {
      const announce = () => {
        const bytes = control.read(size);
        if (bytes === null) return;
        control.off('readable', announce);
        resolve(bytes);
      };
      control.on('readable', announce);
      control.once('error', reject);
      finished.then(() => resolve(null), reject);
      announce();
    });
  }
  const bound = read(2).then(bytes => bytes && `http://127.0.0.1:${bytes.readUInt16BE()}/`);
  return {
    bound,
    async ready() {
      const address = await bound;
      const signal = await read(1);
      if (!signal) return null;
      if (signal.toString() !== 'R') throw new Error('Invalid viewer readiness signal');
      return address;
    },
    finished,
    get stopping() { return stopping; },
    stop() {
      if (!stopping) {
        stopping = true;
        child.stdin.end();
      }
      return finished;
    },
  };
}
