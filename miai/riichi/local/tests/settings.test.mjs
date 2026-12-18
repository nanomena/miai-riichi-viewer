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
// Run on a Linux display with the workspace Electron binary.
import { createHash } from 'node:crypto';
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkout } from '../viewer.mjs';

test('the settings bridge gives the page settings, saved games and each part\'s size', { timeout: 30000 }, async t => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-settings-'));
  t.after(() => rmSync(data, { recursive: true }));
  const catalog = last => ['first', 'balanced', last].map((mode, index) => ({
    label: 'Miai ' + 'ABC'[index], mode, roles: ['play', 'review'], slot: { protocol: 'integrated' },
  }));
  writeFileSync(join(data, 'comparisons.json'), JSON.stringify({ 3: catalog('avoid_third'), 4: catalog('avoid_fourth') }));
  const models = join(data, 'bundle', 'models');
  mkdirSync(models, { recursive: true });
  writeFileSync(join(models, 'release.txt'), '2612');
  const app = await _electron.launch({
    executablePath: process.env.ELECTRON,
    args: ['miai/riichi/local/tests/settings_main.mjs', `--data=${data}`],
    cwd: checkout,
    chromiumSandbox: true,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.title === 'settings');
    assert.deepEqual(await page.evaluate(() => Object.keys(window.miaiDesktop).sort()), [
      'autoUpdate', 'cancelProbe', 'caption', 'checkUpdates', 'clearCache', 'downloadUpdate', 'gameLog', 'importGames',
      'languages', 'library', 'models', 'onUpdates', 'openData', 'probe', 'saveComparisons', 'settings', 'tenhouSounds', 'updates',
    ]);
    assert.deepEqual(await page.evaluate(() => window.miaiDesktop.languages),
      await app.evaluate(({ app }) => app.getPreferredSystemLanguages()));
    const disabled = await page.evaluate(async () => {
      const api = window.miaiDesktop;
      const stop = api.onUpdates(() => {});
      stop();
      return [await api.updates(), await api.autoUpdate(true), await api.checkUpdates(), await api.downloadUpdate('app')];
    });
    for (const state of disabled) {
      assert.equal(state.status, 'unavailable');
      assert.equal(state.automatic, false);
    }
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    const empty = await page.evaluate(() => window.miaiDesktop.settings());
    assert.deepEqual(Object.keys(empty).sort(), ['comparisonRevision', 'comparisons', 'modelVersion', 'usage', 'version']);
    const remote = { protocol: 'miai', host: '127.0.0.2', port: 12345, model: 'test' };
    const config = join(data, 'comparisons.json');
    assert.equal(empty.comparisonRevision, createHash('sha256').update(readFileSync(config)).digest('hex'));
    assert.deepEqual(JSON.parse(readFileSync(config)), empty.comparisons);
    assert.deepEqual(empty.comparisons[3].map(item => item.mode), ['first', 'balanced', 'avoid_third']);
    assert.deepEqual(empty.comparisons[4].map(item => item.mode), ['first', 'balanced', 'avoid_fourth']);
    const items = empty.comparisons[3];
    for (const item of items) {
      assert.deepEqual(item.roles, ['play', 'review']);
      assert.ok(!('enabled' in item));
    }
    items.push({ label: '比較', roles: ['review'], slot: remote, mode: 'balanced' });
    await page.evaluate(value => window.miaiDesktop.saveComparisons(3, value), items);
    const saved = await page.evaluate(() => window.miaiDesktop.settings());
    assert.deepEqual(saved.comparisons, { 3: items, 4: empty.comparisons[4] });
    assert.deepEqual(await page.evaluate(() => window.miaiDesktop.models()), {
      comparisons: saved.comparisons, comparisonRevision: saved.comparisonRevision,
    });
    assert.notEqual(saved.comparisonRevision, empty.comparisonRevision);
    assert.equal(saved.comparisonRevision, createHash('sha256').update(readFileSync(join(data, 'comparisons.json'))).digest('hex'));
    assert.deepEqual([empty.usage.models, empty.usage.library, empty.usage.logs], [4, 0, 0]);
    assert.equal(empty.modelVersion, '2612');
    writeFileSync(join(models, 'sha256.json'), '{"4": "00"}');
    writeFileSync(join(models, 'four'), Buffer.alloc(1000));
    mkdirSync(join(data, 'library', 'reviews'), { recursive: true });
    writeFileSync(join(data, 'library', 'reviews', 'one'), Buffer.alloc(300));
    mkdirSync(join(data, 'logs', 'faults'), { recursive: true });
    writeFileSync(join(data, 'logs', 'faults', 'one'), Buffer.alloc(20));
    const settings = await page.evaluate(() => window.miaiDesktop.settings());
    assert.deepEqual([settings.usage.models, settings.usage.library, settings.usage.logs], [1015, 300, 20]);
    assert.ok(settings.usage.profile > 0);
    // The HTTP cache sits inside profile/ and counts on its own line only.
    mkdirSync(join(data, 'profile', 'Cache', 'Cache_Data'), { recursive: true });
    writeFileSync(join(data, 'profile', 'Cache', 'Cache_Data', 'big'), Buffer.alloc(5000000));
    const after = await page.evaluate(() => window.miaiDesktop.settings());
    assert.ok(after.usage.profile < settings.usage.profile + 5000000);
    const games = join(data, 'library', 'games');
    mkdirSync(join(games, 'records'), { recursive: true });
    writeFileSync(join(games, '.one.partial'), 'unfinished');
    assert.deepEqual(await page.evaluate(() => window.miaiDesktop.library()), []);
    // A game the review reads is listed with its names and final scores; one it cannot read is left out of
    // the list, though its log is still there to open.
    const kept = 'a'.repeat(20);
    const unreadable = 'b'.repeat(20);
    const sanma = JSON.parse(readFileSync(join(checkout, 'miai/riichi/worker/warmup_sanma.json'), 'utf8'));
    const broken = { name: ['A', 'B', 'C'], log: [] };
    writeFileSync(join(games, kept + '.json'), JSON.stringify(sanma));
    writeFileSync(join(games, unreadable + '.json'), JSON.stringify(broken));
    const listed = await page.evaluate(() => window.miaiDesktop.library());
    assert.deepEqual(listed.map(({ id, names, scores }) => ({ id, names, scores })),
      [{ id: kept, names: ['A', 'B', 'C'], scores: [27100, 41000, 36900] }]);
    assert.ok(listed[0].savedAt > 0);
    assert.deepEqual(await page.evaluate(id => window.miaiDesktop.gameLog(id), unreadable), broken);
    await assert.rejects(page.evaluate(() => window.miaiDesktop.gameLog('../../bots')), /Unknown game/);
    const source = join(data, '牌譜 1.json');
    const bad = join(data, 'bad.json');
    writeFileSync(source, JSON.stringify(sanma));
    writeFileSync(bad, JSON.stringify(broken));
    const choose = filePaths => app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async (parent, options) => {
        if (!parent || !options.properties.includes('multiSelections') || options.filters[0].extensions[0] !== 'json') {
          throw new Error('Expected a multi-select JSON dialog on the requesting window');
        }
        return { canceled: filePaths.length === 0, filePaths };
      };
    }, filePaths);
    await choose([]);
    assert.equal(await page.evaluate(() => window.miaiDesktop.importGames()), null);
    await choose([bad, source]);
    assert.deepEqual(await page.evaluate(() => window.miaiDesktop.importGames()),
      { added: 1, duplicates: 0, failed: ['bad.json'] });
    const imported = (await page.evaluate(() => window.miaiDesktop.library())).find(game => game.id !== kept);
    assert.deepEqual(await page.evaluate(id => window.miaiDesktop.gameLog(id), imported.id), sanma);
    await choose([source]);
    assert.deepEqual(await page.evaluate(() => window.miaiDesktop.importGames()),
      { added: 0, duplicates: 1, failed: [] });
    assert.equal(settings.version, await app.evaluate(({ app }) => app.getVersion()));
    assert.equal(await page.evaluate(() => window.miaiDesktop.clearCache()), 0);

    // A cache read error must not be reported as a broken comparisons.json.
    await app.evaluate(({ session }) => {
      session.defaultSession.getCacheSize = async () => { throw new Error('cache unavailable'); };
    });
    const partial = await page.evaluate(() => window.miaiDesktop.settings());
    assert.equal(partial.usage.cache, 'unavailable');
    assert.equal(partial.usage.models, 1015);
    assert.equal(partial.version, settings.version);
    assert.deepEqual(partial.comparisons, settings.comparisons);
  } finally {
    await app.close();
  }
});
