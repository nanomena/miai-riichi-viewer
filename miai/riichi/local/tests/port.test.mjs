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
// Stage the Linux Electron binary with the real portable entry point and a tiny Python app.
import { buildSync } from 'esbuild';
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkout } from '../viewer.mjs';

const fixture = fileURLToPath(new URL('./viewer_fixture.py', import.meta.url));
const origin = 'http://127.0.0.1:17867';

function portable(root) {
  const dist = dirname(process.env.ELECTRON);
  const executablePath = join(root, 'Viewer');
  linkSync(process.env.ELECTRON, executablePath);
  for (const file of readdirSync(dist)) {
    if (file !== 'resources' && file !== 'electron') symlinkSync(join(dist, file), join(root, file));
  }
  mkdirSync(join(root, 'resources/python/bin'), { recursive: true });
  symlinkSync(fixture, join(root, 'resources/python/bin/python3'));
  symlinkSync(checkout, join(root, 'resources/app'));
  return { executablePath, env: { ...process.env, XDG_CONFIG_HOME: root }, chromiumSandbox: true };
}

test('portable windows retain the installed origin while only the child receives traffic', { timeout: 30000 }, async t => {
  const root = mkdtempSync(join(checkout, 'node_modules/viewer-'));
  t.after(() => rmSync(root, { recursive: true }));
  const options = portable(root);
  const data = join(root, 'Miai Riichi Preview/Miai');
  const drained = join(data, 'drained');
  const stores = buildSync({
    stdin: {
      resolveDir: checkout,
      contents: `
        import { createSessionStore } from './miai/ui/src/api.ts';
        import * as sounds from './miai/riichi/frontend/src/sounds/clips.ts';
        window.seats = createSessionStore('riichi:');
        window.sounds = sounds;
      `,
    },
    bundle: true, format: 'iife', write: false,
  }).outputFiles[0].text;
  // Seed the same profile through a direct listener as in 0.90 and 0.91.
  const old = await _electron.launch({
    executablePath: process.env.ELECTRON, cwd: checkout, chromiumSandbox: true,
    args: ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=17867'],
  });
  try {
    const page = await old.firstWindow();
    await page.waitForURL(origin + '/');
    await page.addScriptTag({ content: stores });
    await page.evaluate(async () => {
      window.seats.persist('test', { seat: '0', token: 'fixture' });
      window.sounds.storeLevel(42);
      const pon = { name: 'pon.wav', data: new Blob(['clip']) };
      await window.sounds.importPacks([{ id: 'custom', name: 'test', voice: 'single', files: { pon } }], 'custom');
    });
  } finally {
    await old.close();
  }

  const connections = [];
  async function occupy(port) {
    const other = createServer(socket => { connections.push(port); socket.destroy(); });
    other.listen(port, '127.0.0.1');
    await once(other, 'listening');
    t.after(() => other.close());
  }
  await occupy(17867);
  async function run(level) {
    rmSync(drained);
    const viewer = await _electron.launch(options);
    try {
      assert.equal(await viewer.evaluate(({ app }) => app.isPackaged), true);
      const page = await viewer.firstWindow();
      await page.waitForURL(origin + '/');
      assert.equal(await page.title(), 'Private viewer fixture');
      await page.addScriptTag({ content: stores });
      const [port, host, body] = await page.evaluate(async () => {
        const response = await fetch('/probe', { method: 'POST', body: JSON.stringify(window.seats.load('test')) });
        return response.json();
      });
      assert.ok(port > 0 && port !== 17867);
      assert.equal(host, '127.0.0.1:17867');
      assert.deepEqual(body, { seat: '0', token: 'fixture' });
      // The bound port is a transport destination, outside the windows' permitted origin.
      assert.equal(await page.evaluate(port =>
        window.open(`http://127.0.0.1:${port}/`) === null, port), true);
      const opened = viewer.waitForEvent('window');
      await page.evaluate(() => { window.open('/?edit', '_blank', 'noopener'); });
      const child = await opened;
      await child.waitForURL(origin + '/?edit');
      await child.addScriptTag({ content: stores });
      const stored = await child.evaluate(async () => {
        const { packs, selected } = await window.sounds.readSounds();
        const pack = packs.find(item => item.id === selected);
        const volume = window.sounds.storedLevel();
        window.sounds.storeLevel(volume + 1);
        return [volume, await pack.files.pon.data.text()];
      });
      assert.deepEqual(stored, [level, 'clip']);
      const reply = await child.evaluate(() => new Promise((resolve, reject) => {
        const ws = new WebSocket('/ws/rooms/test');
        ws.onopen = () => ws.send(JSON.stringify({ type: 'hello' }));
        ws.onmessage = event => resolve(JSON.parse(event.data));
        ws.onerror = () => reject(new Error('WebSocket failed'));
      }));
      assert.deepEqual(reply, [port, origin, { type: 'hello' }]);
      await child.close();
      await viewer.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      await promisify(execFile)(options.executablePath, [], { env: options.env });
      assert.deepEqual(await viewer.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(win => win.isVisible())), [true]);
      assert.ok(!existsSync(drained));
      return port;
    } finally {
      await viewer.close();
      assert.ok(existsSync(drained));
    }
  }
  const first = await run(42);
  await occupy(first);
  assert.notEqual(await run(43), first);
  assert.deepEqual(connections, []);
});
