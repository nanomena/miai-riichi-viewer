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
// Run on a Linux display with the workspace Electron binary and Python environment.
import { _electron } from 'playwright-core';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkout } from '../viewer.mjs';

const fixture = fileURLToPath(new URL('./viewer_fixture.py', import.meta.url));

test('a second launch cannot show an unpainted window and quit drains the service', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-warmup-'));
  t.after(() => rmSync(data, { recursive: true }));
  const args = ['miai/riichi/local/tests/quit_during_start.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'];
  await promisify(execFile)(process.env.ELECTRON, args, { cwd: checkout });
  assert.ok(existsSync(join(data, 'quit-during-warmup')));
  assert.ok(!existsSync(join(data, 'loaded')));
  assert.ok(existsSync(join(data, 'drained')));
});

test('the visible home accepts input before warm-up and keeps it when models arrive', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-early-'));
  t.after(() => rmSync(data, { recursive: true }));
  const hold = join(data, 'hold');
  writeFileSync(hold, '');
  const viewer = await _electron.launch({
    executablePath: process.env.ELECTRON, cwd: checkout, chromiumSandbox: true,
    args: ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'],
  });
  try {
    const page = await viewer.firstWindow();
    const panel = page.locator('section:not([hidden])');
    const input = panel.locator('textarea');
    await input.fill('https://tenhou.net/0/?log=example');
    await page.click('[data-tool=import]');
    await page.waitForSelector('dialog[open]');
    await page.keyboard.press('Escape');
    assert.equal(await viewer.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
    await panel.locator('.model-choices [role=status]').waitFor();
    const before = await panel.locator('.model-choices').boundingBox();
    await page.locator('.home-tabs button').last().click();
    assert.ok(await panel.locator('.primary-button').isDisabled());
    await page.locator('.home-tabs button').first().click();
    assert.ok(!existsSync(join(data, 'warmed')));
    assert.ok(!existsSync(join(data, 'loaded')));
    const response = page.waitForResponse(res => res.url().endsWith('/api/human-check'));
    rmSync(hold);
    assert.equal((await response).status(), 200);
    await panel.locator('.model-pair').waitFor();
    assert.deepEqual(await panel.locator('.model-choices').boundingBox(), before);
    assert.equal(await input.inputValue(), 'https://tenhou.net/0/?log=example');
    assert.ok(existsSync(join(data, 'warmed')));
  } finally {
    await viewer.close();
  }
  assert.ok(existsSync(join(data, 'drained')));
});

test('Electron reuses one viewer, isolates windows and drains on quit', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-electron-'));
  t.after(() => rmSync(data, { recursive: true }));
  const args = ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'];
  const viewer = await _electron.launch({
    executablePath: process.env.ELECTRON,
    args,
    cwd: checkout,
    chromiumSandbox: true,
  });
  try {
    const page = await viewer.firstWindow();
    const paths = await viewer.evaluate(({ app }) =>
      ['userData', 'sessionData', 'logs'].map(name => app.getPath(name)));
    assert.deepEqual(paths, [join(data, 'profile'), join(data, 'profile'), join(data, 'logs', 'desktop')]);
    await page.waitForSelector('[data-tool=import]');
    assert.equal(new URL(page.url()).hostname, '127.0.0.1');
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    assert.equal(await viewer.evaluate(({ Menu }) => Menu.getApplicationMenu() === null), process.platform !== 'darwin');
    async function checkWindow(target) {
      await target.waitForFunction(() => document.documentElement.classList.contains('viewer-window'));
      const size = await target.evaluate(() => ({
        width: innerWidth, height: innerHeight, native: window.miaiDesktop.caption.native,
      }));
      assert.equal(size.width * 9, size.height * 16);
      assert.equal(size.native, process.platform === 'darwin');
      if (!size.native) {
        const maximized = await target.evaluate(() => new Promise(resolve => {
          const stop = window.miaiDesktop.caption.onMaximized(value => { stop(); resolve(value); });
        }));
        assert.equal(maximized, false);
      }
    }
    await checkWindow(page);
    // The drag fixture supplies its own geometry, independent of the home stylesheet.
    await page.evaluate(() => {
      document.querySelectorAll('link[rel=stylesheet], style').forEach(node => node.remove());
      document.body.style.margin = '0';
      document.body.innerHTML = `
        <main class="page page-home page-settings" style="height:200vh">
          <header><h1 style="margin:0;height:96px">Settings</h1></header>
          <section class="card-panel" style="height:64px"><textarea style="margin-left:80px"></textarea></section>
        </main>`;
    });
    const position = () => viewer.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getPosition());
    const x = 20, y = 20;
    await viewer.evaluate(({ BrowserWindow }, [x, y]) =>
      BrowserWindow.getAllWindows()[0].setPosition(x, y), [x, y]);
    const size = () => page.evaluate(() => [innerWidth, innerHeight]);
    const before = await size();
    async function drag(left, top, dx, dy) {
      await page.mouse.move(left, top);
      await page.mouse.down();
      await page.mouse.move(left + dx, top + dy);
      await page.mouse.up();
    }
    async function moved(left, top) {
      await page.waitForFunction(([x, y]) => screenX === x && screenY === y, [left, top]);
      assert.deepEqual(await size(), before, 'moving the window preserves its content size');
    }
    // The renderer receives the initial native window move asynchronously.
    await moved(x, y);
    await drag(300, 60, 20, 30); // blank space beside the title
    await moved(x + 20, y + 30);
    await drag(40, 120, 20, 30); // padding inside the card
    await drag(100, 110, 50, 0); // text field
    assert.deepEqual(await position(), [x + 20, y + 30], 'the whole card stays put');
    await drag(40, 220, -20, -30);
    await moved(x, y);
    await page.mouse.move(40, 120);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => scrollY > 0);
    await page.evaluate(() => {
      document.body.innerHTML = `
        <div class="canvas-wrap">
          <div class="canvas" style="padding:20px;margin-top:32px">
            <div class="rr-room" style="display:grid;grid-template-columns:100px 200px 100px;gap:20px;height:200px">
              <aside class="side-panel">Selectable text</aside>
              <div class="game-table"></div>
              <div class="side-col"></div>
            </div>
          </div>
        </div>`;
      window.scrollTo(0, 0);
    });
    await drag(10, 80, 20, 30); // canvas margin
    await moved(x + 20, y + 30);
    await drag(130, 80, -20, -30); // left gap
    await moved(x, y);
    await drag(350, 80, 20, 30); // right gap
    await moved(x + 20, y + 30);
    await drag(21, 60, 95, 0);
    assert.match(await page.evaluate(() => getSelection().toString()), /Selectable/);
    await drag(150, 70, 20, 30);
    await drag(370, 70, 20, 30);
    assert.deepEqual(await position(), [x + 20, y + 30], 'the three panels are not drag handles');
    await page.evaluate(() => {
      localStorage.setItem('viewer-test', 'stored');
      document.cookie = 'miai_lang=ja';
    });
    await viewer.evaluate(({ session }) => session.defaultSession.clearCache());
    await page.reload();
    assert.deepEqual(await page.evaluate(() => [localStorage.getItem('viewer-test'), document.cookie]),
      ['stored', 'miai_lang=ja']);
    await page.waitForSelector('[data-tool=import]');
    const title = await page.evaluate(() => document.title);
    const localPage = page.url();
    const original = await viewer.evaluate(({ BrowserWindow }) => {
      const [main] = BrowserWindow.getAllWindows();
      main.hide();
      return main.id;
    });
    await promisify(execFile)(process.env.ELECTRON, args, { cwd: checkout });
    const windows = await viewer.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map(w => ({ id: w.id, visible: w.isVisible() })));
    assert.deepEqual(windows, [{ id: original, visible: true }]);
    assert.equal(page.url(), localPage);
    assert.ok(!existsSync(join(data, 'drained')));
    const prevented = await viewer.evaluate(({ BrowserWindow }) => new Promise(resolve => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      webContents.once('will-navigate', event => resolve(event.defaultPrevented));
      void webContents.executeJavaScript("location.hostname = 'localhost'");
    }));
    assert.equal(prevented, true);
    assert.equal(await page.evaluate(() => document.title), title);
    assert.equal(page.url(), localPage);
    // About links leave the sandbox through the OS. Other external URLs stay blocked.
    await viewer.evaluate(({ shell }) => {
      const urls = [];
      shell.openExternal = async url => { urls.push(url); };
      globalThis.openedLinks = urls;
    });
    const author = 'https://github.com/nanomena';
    const project = 'https://riichi.miai.moe/';
    await page.evaluate(urls => {
      for (const href of urls) {
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.click();
      }
    }, [author, project + 'issues', author + '?tab=repositories', project]);
    assert.deepEqual(await viewer.evaluate(() => globalThis.openedLinks), [author, project]);
    assert.equal(viewer.windows().length, 1);
    const opened = viewer.waitForEvent('window');
    await page.evaluate(() => { window.open('/?edit', '_blank', 'noopener'); });
    const child = await opened;
    await child.waitForURL(page.url() + '?edit');
    assert.equal(await child.evaluate(() => typeof window.require), 'undefined');
    await checkWindow(child);
    await child.close();
    assert.equal(page.isClosed(), false);
    assert.ok(!existsSync(join(data, 'drained')));
  } finally {
    await viewer.close();
  }
  assert.ok(existsSync(join(data, 'drained')));
});
