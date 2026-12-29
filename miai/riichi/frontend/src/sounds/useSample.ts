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
import React from 'react';
import type { SoundHost } from './host';
import type { Library } from './packs';
import { SoundPlayer } from './player';
import type { SoundAction } from './trigger';

/** What a sample plays: a discard, then every call. A pack without one of them plays the default, as the table does. */
const SAMPLE: readonly SoundAction[] = ['discard', 'chi', 'pon', 'kan', 'riichi', 'ron', 'tsumo'];
/** A sample is asked for, so it is heard while the table is muted. */
const MUTED_LEVEL = 30;

/** Plays one pack at a time, as the table would: the id of the pack sounding, and what starts one or, pressed again, stops it. */
export function useSample(host: SoundHost, level: number, failed: () => void): [string | null, (library: Library, id: string) => void] {
  const [playing, setPlaying] = React.useState<string | null>(null);
  const player = React.useRef<SoundPlayer | null>(null);
  const stop = React.useRef<() => void>(() => undefined);
  const turn = React.useRef(0);
  React.useEffect(() => () => {
    turn.current++;
    player.current?.close();
    player.current = null;
  }, []);

  async function start(library: Library, id: string, mine: number) {
    const sounds = player.current ??= new SoundPlayer(host.takes);
    await sounds.load({ ...library, selected: id }, {});
    if (mine !== turn.current) return;
    const halt = await sounds.sample(SAMPLE, level || MUTED_LEVEL, () => setPlaying(null));
    if (mine === turn.current) stop.current = halt;
    else halt();
  }

  function press(library: Library, id: string) {
    const mine = ++turn.current;
    stop.current();
    stop.current = () => undefined;
    setPlaying(id === playing ? null : id);
    if (id === playing) return;
    start(library, id, mine).catch(error => {
      console.error('Playing a sound pack failed', error);
      if (mine !== turn.current) return;
      setPlaying(null);
      failed();
    });
  }
  return [playing, press];
}
