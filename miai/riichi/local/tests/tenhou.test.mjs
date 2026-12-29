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
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { tenhouSounds } from '../tenhou.mjs';

async function server(t) {
  const requests = [];
  const http = createServer((req, res) => {
    requests.push(req.url);
    switch (req.url) {
      case '/redirect':
        return res.writeHead(302, { location: '/tiles/sound.json' }).end();
      case '/tiles/sound.json':
        return res.end(JSON.stringify({ ver: 1, se: {
          6: { url: 'tile.wav' }, 9: { url: 'tile.wav' }, 25: { url: 'pon.wav' },
          26: { url: 'pon-f.wav' }, 28: { url: 'kan.wav' }, 1: { url: 'dora.wav' }, 41: { url: 'yakuman.wav' },
          4: { url: 'deal.wav' }, 5: { url: 'draw.wav' }, 8: { url: 'naki.wav' }, 10: { url: 'agari.wav' }, 11: { url: 'yaku.wav' },
          3: { url: 'missing-clock.wav' }, 7: { url: 'missing-tick.wav' },
        } }));
      case '/missing':
        return res.writeHead(404).end();
      default:
        res.end(req.url);
    }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  return { base: 'http://127.0.0.1:' + http.address().port, requests };
}

test('SE redirect, shared clips, voice pairs, single-sided calls and every effect at its own moment', async t => {
  const { base, requests } = await server(t);
  const { name, audio, variants } = await tenhouSounds({ kind: 'link', value: base + '/redirect' });
  assert.equal(name, 'tiles/sound.json');
  assert.equal(variants.length, 2);
  assert.equal(audio.length, 11);
  assert.equal(requests.length, 13);
  assert.ok(requests.every(url => !url.includes('missing')), 'a countdown these tables never sound is not downloaded');
  for (const [i, variant] of variants.entries()) {
    assert.deepEqual(Object.fromEntries(Object.entries(variant).map(([k, id]) => [k, audio[id].name])), {
      start: 'dora.wav', deal: 'deal.wav', draw: 'draw.wav', discard: 'tile.wav', prompt: 'naki.wav', kita: 'tile.wav',
      win: 'agari.wav', yaku: 'yaku.wav', yakuman: 'yakuman.wav',
      pon: i === 0 ? 'pon.wav' : 'pon-f.wav', kan: 'kan.wav', added: 'kan.wav',
    });
  }
  assert.equal(new TextDecoder().decode(audio[variants[0].discard].bytes), '/tiles/tile.wav');
});

const local = se => tenhouSounds({ kind: 'file', value: JSON.stringify({ ver: 1, se }), name: 'local.json' });

test('one voice from a local SE file stays one pack', async t => {
  const { base } = await server(t);
  const { variants, name } = await local({ 32: { url: base + '/reach.wav' }, 36: { url: base + '/tsumo.wav' } });
  assert.equal(name, 'local.json');
  assert.deepEqual(variants, [{ riichi: 0, tsumo: 1 }]);
});

test('a pack whose two voices are the same clips is one pack', async t => {
  const { base } = await server(t);
  const se = Object.fromEntries([25, 27, 29, 31, 33, 35].flatMap(male =>
    [[male, { url: `${base}/${male}.mp3` }], [male + 1, { url: `${base}/${male}.mp3` }]]));
  const { variants } = await local(se);
  assert.deepEqual(variants, [{ pon: 0, kan: 1, added: 1, chi: 2, riichi: 3, ron: 4, tsumo: 5 }]);
});

test('incomplete downloads and invalid SE files never return a partial result', async t => {
  const { base } = await server(t);
  await assert.rejects(local({ 25: { url: base + '/pon' }, 26: { url: base + '/missing' } }));
  await assert.rejects(local({ 25: { url: 'file:///unknown' } }));
  await assert.rejects(local({ 25: {} }));
  await assert.rejects(local({}));
});
