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
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkout } from '../viewer.mjs';

const fixture = fileURLToPath(new URL('./viewer_fixture.py', import.meta.url));

async function expectDeliveries(data, expected) {
  const file = join(data, 'delivered');
  const seen = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  const until = Date.now() + 4000;
  while (seen().length < expected.length && Date.now() < until) await delay(10);
  assert.deepEqual(seen(), expected);
}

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

function deal(players) {
  const scores = Array(players).fill(players === 3 ? 35000 : 25000);
  const seats = scores.flatMap(() => [Array(13).fill(11), [], []]);
  return [[0, 0, 0], scores, [], [], ...seats, ['流局']];
}

test('a Mahjong Soul link fills the local form and only selects a seat the link names', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-logs-'));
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
    const reader = panel.locator('.log-actions button');
    const link = 'https://game.maj-soul.com/1/?paipu=fixture';
    const log = { name: ['East', 'South', 'West'], log: [deal(3)] };
    const answer = join(data, 'link-answer.json');
    writeFileSync(answer, JSON.stringify({ log, seat: 0 }));
    // Paste while the local server is still warming up. The form should finish this read once it is ready.
    await input.focus();
    await viewer.evaluate(({ clipboard }, text) => clipboard.writeText(text), link + '_a1');
    await page.keyboard.press('Control+v');
    assert.equal(await input.inputValue(), link + '_a1');
    rmSync(hold);
    await panel.locator('button[title="East"][aria-pressed=true]').waitFor();
    await expectDeliveries(data, ['chosen']);
    assert.equal(await panel.locator('.choices-tag').count(), 3);
    assert.ok(await reader.isDisabled());
    await panel.locator('.model-pair').click();
    assert.ok(await panel.locator('.primary-button').isEnabled());
    writeFileSync(answer, 'null');
    await input.fill(link);
    await reader.click();
    await panel.getByRole('alert').waitFor();
    writeFileSync(answer, JSON.stringify('unsupported'));
    await reader.click();
    await panel.getByText('This game doesn’t match the review rules. Choose another log.').waitFor();
    await expectDeliveries(data, ['chosen']);
    assert.equal(await input.inputValue(), link);
    writeFileSync(answer, JSON.stringify({ log, seat: null }));
    await reader.click();
    await panel.locator('button[title="East"]').waitFor();
    await expectDeliveries(data, ['chosen', 'unselected']);
    assert.equal(await panel.getByRole('alert').count(), 0);
    assert.equal(await panel.locator('.choices button[aria-pressed=true]').count(), 0);
    assert.ok(await panel.locator('.primary-button').isDisabled());
    await input.fill(JSON.stringify({ name: ['One', 'Two', 'Three', 'Four'], log: [deal(4)] }));
    await panel.locator('button[title="Four"]').waitFor();
    const damaged = deal(4);
    damaged[13] = [11];
    await input.fill(JSON.stringify({ ...log, log: [deal(3), damaged] }));
    await panel.locator('button[title="West"]').waitFor();
    assert.equal(await panel.locator('.choices-tag').count(), 3);
    // A Riichi City log id reads on its paste too. Its exporter names an empty fourth seat in a three-player game.
    const city = 'a123456789b123456789@2';
    writeFileSync(answer, JSON.stringify({ log: { name: ['A', 'B', 'C', ''], ratingc: 'PF3', log: [deal(3)] }, seat: 2 }));
    await input.fill('');
    await viewer.evaluate(({ clipboard }, text) => clipboard.writeText(text), city);
    await page.keyboard.press('Control+v');
    await panel.locator('button[title="C"][aria-pressed=true]').waitFor();
    assert.equal(await panel.locator('.choices-tag').count(), 3);
    assert.deepEqual(readFileSync(join(data, 'links'), 'utf8').trim().split('\n'), [link + '_a1', link, link, link, city]);
  } finally {
    await viewer.close();
  }
});

test('switching tabs and replacing a link cancel the read without losing the next seat', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-read-'));
  t.after(() => rmSync(data, { recursive: true }));
  const hold = join(data, 'hold-link');
  const cancelled = join(data, 'cancelled');
  const link = 'https://game.maj-soul.com/1/?paipu=fixture';
  const log = { name: ['East', 'South', 'West'], log: [deal(3)] };
  writeFileSync(join(data, 'link-answer.json'), JSON.stringify({ log, seat: 1 }));
  const viewer = await _electron.launch({
    executablePath: process.env.ELECTRON, cwd: checkout, chromiumSandbox: true,
    args: ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'],
  });
  async function observed(file) {
    const until = Date.now() + 4000;
    while (!existsSync(file) && Date.now() < until) await delay(10);
    assert.ok(existsSync(file), file);
  }
  try {
    const page = await viewer.firstWindow();
    const input = page.locator('textarea');
    const reader = page.locator('.log-actions button');
    await page.locator('section:not([hidden]) .model-pair').waitFor();
    writeFileSync(hold, '');
    await input.fill(link);
    await reader.click();
    await observed(join(data, 'links'));
    await page.locator('.home-tabs button').last().click();
    await observed(cancelled);
    await page.locator('.home-tabs button').first().click();
    assert.equal(await input.inputValue(), link);
    assert.ok(await reader.isEnabled());
    rmSync(cancelled);
    rmSync(join(data, 'links'));
    await reader.click();
    await observed(join(data, 'links'));
    await input.fill(link + '_a2');
    await observed(cancelled);
    assert.equal(await page.getByRole('alert').count(), 0);
    rmSync(hold);
    await reader.click();
    await page.locator('button[title="South"][aria-pressed=true]').waitFor();
    await expectDeliveries(data, ['chosen']);
    assert.equal(await input.inputValue(), link + '_a2');

    writeFileSync(hold, '');
    for (const action of ['reload', 'quit']) {
      rmSync(cancelled);
      rmSync(join(data, 'links'));
      await input.fill(link);
      await reader.click();
      await observed(join(data, 'links'));
      if (action === 'reload') await page.reload();
      else await viewer.evaluate(({ app }) => app.quit());
      await observed(cancelled);
    }
    await observed(join(data, 'drained'));
    await expectDeliveries(data, ['chosen']);
  } finally {
    rmSync(hold, { force: true });
    await viewer.close();
  }
});

async function openTestReview(t) {
  const data = mkdtempSync(join(tmpdir(), 'viewer-review-'));
  const viewer = await _electron.launch({
    executablePath: process.env.ELECTRON, cwd: checkout, chromiumSandbox: true,
    args: ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'],
  });
  t.after(async () => {
    await viewer.close();
    rmSync(data, { recursive: true });
  });
  const page = await viewer.firstWindow();
  await page.waitForSelector('.home-tabs');
  await page.goto(new URL('/r/0123456789abcdef0123', page.url()).href);
  await page.waitForSelector('.dcard .dside');
  return { page, viewer, data };
}

test('a gateway outage keeps the review visible until its model lookup recovers', { timeout: 30000 }, async t => {
  const { page, data } = await openTestReview(t);
  writeFileSync(join(data, 'legacy'), '0123456789abcdef0123');
  await page.addInitScript(() => {
    window.modelLookups = 0;
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      if (String(url).endsWith('/model') && ++window.modelLookups === 1) return new Response('Bad gateway', { status: 502 });
      return fetch(url, options);
    };
  });
  await page.reload();
  await page.waitForSelector('.dcard .dside');
  await page.waitForSelector('.header-dot-offline');
  assert.equal(await page.locator('.model-legacy').count(), 0);
  await page.waitForSelector('.model-legacy');
  await page.waitForSelector('.header-dot:not(.header-dot-offline)');
  assert.equal(await page.evaluate(() => window.modelLookups), 2);
});

test('a legacy analysis keeps its row and can be compared with the same bot today', { timeout: 30000 }, async t => {
  const { page, data } = await openTestReview(t);
  const submissions = join(data, 'resubmitted');
  writeFileSync(join(data, 'legacy'), '0123456789abcdef0123');
  await page.reload();
  const trigger = page.locator('.nav .model-switch');
  const menu = page.locator('.model-menu');
  const marker = trigger.locator('.model-legacy');
  const before = menu.locator('button[title="Miai A · Legacy"]');
  const after = menu.locator('button[title="Miai A"]:not(.model-new)');
  await marker.waitFor();
  assert.match(await trigger.getAttribute('aria-label'), /Legacy/);
  await trigger.click();
  assert.equal(await before.getAttribute('aria-checked'), 'true');
  assert.equal(await before.locator('.model-mode').textContent(), 'Legacy');
  assert.ok(!existsSync(submissions));
  await menu.locator('.model-renew').hover();
  await page.mouse.down();
  await delay(800);
  await page.mouse.up();
  await after.click();
  assert.equal(await marker.count(), 0);
  await trigger.click();
  assert.equal(await after.getAttribute('aria-checked'), 'true');
  await before.click();
  await marker.waitFor();
  await page.reload();
  await marker.waitFor();
  await trigger.click();
  await after.waitFor();
  assert.equal(await before.getAttribute('aria-checked'), 'true');
  assert.deepEqual(JSON.parse(readFileSync(submissions, 'utf8')), { log: { log: [] }, seat: 0, mode: 'first' });
});

test('takeover opponents and tenpai at a three-player draw follow the review size', { timeout: 30000 }, async t => {
  const { page, data } = await openTestReview(t);
  const hint = page.locator('.nav .tipped').nth(1).getByRole('tooltip', { includeHidden: true });
  assert.equal(await hint.textContent(), 'From here, play against 3 Miai seats');
  writeFileSync(join(data, 'sanma'), '');
  await page.reload();
  await page.waitForSelector('.dcard .dside');
  assert.equal(await hint.textContent(), 'From here, play against 2 Miai seats');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.settle.draw .settle-head b').innerText(), 'All tenpai');
});

test('a live table leaves its sounds to Settings', { timeout: 30000 }, async t => {
  const { page } = await openTestReview(t);
  await page.goto(new URL('/p/AB12CD', page.url()).href);
  await page.waitForSelector('.rr-room.live .game-pane-header');
  assert.equal(await page.locator('.header-right button').count(), 0);
});

test('the editor keeps the original in the open tab and shares only seat labels', { timeout: 30000 }, async t => {
  const { page } = await openTestReview(t);
  const source = '0123456789abcdef0123';
  const initialCheck = page.waitForRequest('**/api/edits/check');
  await page.goto(new URL(`/e?review=${source}&at=3`, page.url()).href);
  await page.waitForSelector('.header-original');
  const { hash, search } = new URL(page.url());
  assert.equal(search, '');
  assert.ok(hash.startsWith('#d='));
  const shared = JSON.parse(inflateRawSync(Buffer.from(hash.slice(3), 'base64url')));
  assert.equal(shared.source, null);
  assert.deepEqual(shared.events[0].names, ['A', 'B', 'C', 'D']);
  assert.equal(await page.locator('.header-original').getAttribute('href'), `/r/${source}`);
  await initialCheck;

  // Names and a source in an incoming link stay out of both the automatic check and the next share.
  const incoming = structuredClone(shared);
  incoming.events[0].names = ['Iris', 'Rose', 'Reed', 'Lily'];
  incoming.source = source;
  const encoded = deflateRawSync(JSON.stringify(incoming)).toString('base64url');
  const incomingCheck = page.waitForRequest('**/api/edits/check');
  await page.goto(new URL(`/e#d=${encoded}`, page.url()).href);
  assert.deepEqual((await incomingCheck).postDataJSON().events, shared.events);
  await page.waitForFunction(expected => location.hash === expected, hash);
  assert.equal(await page.locator('.header-original').count(), 0);
});

test('review switches explain themselves and a linked edit only shows seat positions', { timeout: 30000 }, async t => {
  const { page, data } = await openTestReview(t);
  const controls = page.locator('.header-right input');
  assert.equal(await controls.count(), 3);
  await page.locator('.header-home').focus();
  for (const control of await controls.all()) {
    await page.keyboard.press('Tab');
    assert.ok(await control.evaluate(input => input.matches(':focus-visible')));
    const tip = page.locator(`[id="${await control.getAttribute('aria-describedby')}"]`);
    assert.ok(await tip.isVisible());
    assert.ok((await tip.innerText()).trim());
  }
  await page.locator('.header-right label').first().hover();
  assert.equal(await page.locator('.header-right [role=tooltip]:visible').count(), 1);
  await controls.last().blur();
  for (const label of await page.locator('.header-right label').all()) {
    await label.hover();
    assert.ok(await label.locator('..').getByRole('tooltip').isVisible());
  }

  const plates = () => page.locator('.plate').allInnerTexts();
  const names = await plates();
  await page.locator('.header-right label').first().click();
  const seats = await plates();
  assert.notDeepEqual(seats, names);
  await page.locator('.header-right label').first().click();
  const source = join(data, 'edit-source');
  writeFileSync(source, '0123456789abcdef0123');
  await page.goto(new URL('/r/22222222222222222222', page.url()).href);
  await page.waitForSelector('.header-original');
  assert.equal(await controls.count(), 2);
  assert.deepEqual(await plates(), seats);
  rmSync(source);
  await page.locator('.header-original').click();
  await page.waitForURL('**/r/0123456789abcdef0123');
  await page.waitForSelector('.header-right .tipped:nth-child(3)');
  assert.deepEqual(await plates(), names);
});

test('holding right in a covered review panel reveals only that panel until release or blur', { timeout: 30000 }, async t => {
  const { page, viewer } = await openTestReview(t);
  const hint = page.locator('.dcard.covered');
  const switches = ['.defence .od-switch', '.attack .od-switch', '.header-right .tipped:last-child .od-switch'];
  const panels = ['.defence', '.attack', '.dcard', '.table-area'];
  const content = ['.defence .row', '.attack .row', '.dcard .dside', '.opp-line img'];
  const visible = () => Promise.all(content.map(selector => page.locator(selector).first().isVisible()));
  assert.deepEqual(await visible(), [true, true, true, false]);
  // The caption's window controls must not intercept the review switches just below them.
  await viewer.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 720));
  await page.waitForSelector('.portrait .playing');
  assert.equal(await hint.count(), 0);
  for (const selector of switches) await page.click(selector);
  await viewer.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 720));
  await page.reload();
  await hint.waitFor();
  assert.ok((await hint.innerText()).trim());
  for (const [i, panel] of panels.entries()) {
    await page.locator(panel).hover(panel === '.table-area' ? { position: { x: 40, y: 60 } } : {});
    await page.mouse.down({ button: 'right' });
    await page.waitForSelector(content[i]);
    assert.deepEqual(await visible(), panels.map((_, index) => index === i));
    for (const selector of switches) assert.equal(await page.isChecked(selector + ' input'), false);
    if (panel === '.dcard') {
      assert.equal(await hint.count(), 0);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.waitForSelector(content[i], { state: 'hidden' });
    }
    await page.mouse.move(1, 1);
    await page.mouse.up({ button: 'right' });
    await page.waitForSelector(content[i], { state: 'hidden' });
    assert.deepEqual(await visible(), [false, false, false, false]);
    assert.ok(await hint.isVisible());
  }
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

test('Settings recovers from a failed check and offers one download for the release', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-offer-'));
  t.after(() => rmSync(data, { recursive: true }));
  mkdirSync(join(data, 'models'));
  writeFileSync(join(data, 'models/release.txt'), '2612');
  const viewer = await _electron.launch({
    executablePath: process.env.ELECTRON, cwd: checkout, chromiumSandbox: true,
    args: ['miai/riichi/local/main.mjs', `--python=${fixture}`, `--data=${data}`, '--port=0'],
  });
  try {
    const page = await viewer.firstWindow();
    await page.waitForSelector('[data-tool=settings]');
    await viewer.evaluate(({ ipcMain }) => {
      const offer = { automatic: false, version: '0.94.build261220', percent: 0 };
      ipcMain.removeHandler('updates:check');
      let first = true;
      ipcMain.handle('updates:check', event => {
        if (first) {
          first = false;
          throw Error('Initial check interrupted');
        }
        const available = { ...offer, status: 'available' };
        event.sender.send('updates:changed', available);
        return available;
      });
      ipcMain.removeHandler('updates:download');
      ipcMain.handle('updates:download', event => {
        const result = { ...offer, status: 'ready' };
        event.sender.send('updates:changed', result);
        return result;
      });
    });
    await page.evaluate(() => { document.cookie = 'miai_lang=en;path=/'; });
    await page.reload();
    await page.click('[data-tool=settings]');
    const status = page.locator('#update-status');
    await status.filter({ hasText: 'Update failed. Try again.' }).waitFor();
    const action = page.locator('button[aria-describedby="update-status"]');
    assert.equal(await action.innerText(), 'Retry');
    await action.click();
    await status.filter({ hasText: '0.94.build261220' }).waitFor();
    assert.equal(await action.innerText(), 'Download');
    await page.reload();
    await status.filter({ hasText: '0.94.build261220' }).waitFor();
    assert.equal(await action.innerText(), 'Download');
    await action.press('Enter');
    await status.filter({ hasText: 'Installs on exit' }).waitFor();
    assert.ok(await action.isDisabled());
  } finally {
    await viewer.close();
  }
});
