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
// Tenhou's Web/app SE file index: https://tenhou.net/3/se_setting_sample.html
// Download only the clips named by the sound manifest, in the main process (which has no browser cookies) or in a page.
// Its client plays KACHI1 as tiles are dealt, KACHI2 at a draw, NAKI when the player may call or win, AGARI as a win's
// settlement opens and YAKU at each line of it. START and YAKUMAN fall back to DORA. CLOCK and TICK count a thinking
// time down, which these tables do not have.
const effects = { start: [40, 1], deal: [4], draw: [5], discard: [6], prompt: [8], kita: [9], win: [10], yaku: [11], yakuman: [41, 1] };
// The male voice; the female one follows it.
const calls = { pon: 25, kan: 27, chi: 29, riichi: 31, ron: 33, tsumo: 35 };

async function download(url) {
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Expected a web link');
  const response = await fetch(url);
  if (!response.ok) throw new Error('Sound download failed');
  return response;
}

export async function tenhouSounds(source) {
  const response = source.kind === 'link' ? await download(new URL(source.value)) : null;
  const { ver, se } = response ? await response.json() : JSON.parse(source.value);
  if (ver !== 1) throw new Error('Expected a Tenhou SE file');
  const base = response?.url;
  // Sites that hold a pack per character name every file alike and tell them apart by folder.
  const label = response ? new URL(base).pathname.split('/').filter(Boolean).slice(-2).join('/') : source.name;
  const clips = new Map();
  function clip(index) {
    const link = se[index].url;
    if (!link) throw new Error('Missing clip URL');
    const url = new URL(link, base);
    if (!clips.has(url.href)) {
      const id = clips.size;
      clips.set(url.href, { id, name: url.pathname.split('/').pop(), url });
    }
    return clips.get(url.href).id;
  }
  // A single voice can cover some calls while only the other voice covers the rest.
  const variants = [0, 1].map(side => {
    const actions = {};
    const sources = { ...effects, ...Object.fromEntries(Object.entries(calls).map(([action, male]) => [action, [male + side, male + 1 - side]])) };
    for (const [action, indices] of Object.entries(sources)) {
      const index = indices.find(i => i in se);
      if (index !== undefined) actions[action] = clip(index);
    }
    if ('kan' in actions) actions.added = actions.kan;
    return actions;
  });
  if (!clips.size) throw new Error('No matching table sounds');
  const audio = await Promise.all([...clips.values()].map(async ({ name, url }) => ({
    name, bytes: await (await download(url)).arrayBuffer(),
  })));
  // Most packs give both voices the same clips: that is one voice.
  const [male, female] = variants;
  const both = Object.keys(calls).some(action => male[action] !== female[action]);
  return { name: label || new URL(base).hostname, audio, variants: both ? variants : [male] };
}
