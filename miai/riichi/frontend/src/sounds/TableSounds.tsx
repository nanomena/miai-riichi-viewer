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
import type { LiveView } from '../board/live';
import { readOutcome } from '../board/outcome';
import type { TableState } from '../board/replay';
import { onSoundsChanged, readSounds, tablePacks } from './clips';
import type { SoundHost } from './host';
import { BUILT_IN, WOOD } from './packs';
import type { Library } from './packs';
import { SoundPlayer } from './player';
import { hear, PROMPT_AFTER, stepCues, stepHeard } from './trigger';
import type { Cue, Heard } from './trigger';
import { useLevel } from './useLevel';

export interface TableSoundsProps {
  host: SoundHost;
  code: string;
  view: LiveView;
  /** Which opening of the socket this is. */
  connection: number;
  steps: readonly TableState[];
  /** The step on the table, -1 before the first. */
  at: number;
  /** Whether the viewer went on from that step, with the next one not here yet. */
  left: boolean;
  /** The viewer's decision when it offers more than a discard and is theirs to make, by its key; else null. */
  prompt: string | null;
}

/** A browser that keeps no sounds (some apps' web views) has the built-in ones alone. */
async function tableLibrary(code: string, bots: number[]): Promise<{ sounds: Library; seats: Record<number, string> }> {
  try {
    const sounds = await readSounds();
    return { sounds, seats: await tablePacks(code, bots, sounds) };
  } catch (error) {
    console.error('Reading the kept sounds failed', error);
    return { sounds: { packs: [BUILT_IN], selected: WOOD, computers: [WOOD] }, seats: {} };
  }
}

/** The yaku a win's step lists, as its settlement shows them. */
function yakuShown(view: LiveView, st: TableState) {
  const outcome = st.win === null ? null : readOutcome(view.results[st.hand], st.players);
  return outcome?.kind === 'win' ? outcome.wins.find(win => win.winner === st.actor)?.yaku ?? [] : [];
}

/** The live table's sounds: each step as the table shows it, only for those that came while this page listened.
 *  Nothing is downloaded while the volume is 0. */
export default function TableSounds(props: TableSoundsProps): null {
  const [player] = React.useState(() => new SoundPlayer(props.host.takes));
  const ready = React.useRef<Promise<void> | null>(null);
  const { code, view } = props;
  const [bots] = React.useState(view.miai_seats);
  const level = useLevel(props.host.level);
  const volume = React.useRef(level);
  volume.current = level;
  const audible = level > 0;
  React.useEffect(() => {
    if (!audible) return undefined;
    let active = true;
    async function load() {
      const { sounds, seats } = await tableLibrary(code, bots);
      if (active) await player.load(sounds, seats);
    }
    const update = () => {
      ready.current = load();
      void ready.current.catch(error => console.error('Loading table sounds failed', error));
    };
    update();
    const stop = onSoundsChanged(update);
    return () => {
      active = false;
      stop();
      ready.current = null;
      player.close();
    };
  }, [player, code, bots, audible]);
  const heard = React.useRef<Heard | null>(null);
  React.useEffect(() => {
    heard.current = hear(heard.current, props.connection, props.view);
  }, [props.connection, props.view]);
  /** Plays them once the sounds are loaded; what it returns drops the ones not begun yet. */
  function sound(cues: readonly Cue[]): () => void {
    let current = true;
    let drop = (): void => undefined;
    void ready.current?.then(() => {
      if (current) drop = player.play(cues, volume.current);
    }, () => { /* The load already reported the failure. */ });
    return () => {
      current = false;
      drop();
    };
  }
  const before = React.useRef<number | null>(null);
  React.useEffect(() => {
    const due = stepHeard(props.steps, before.current, props.at, heard.current?.baseline ?? null);
    before.current = props.at;
    return due ? sound(stepCues(props.steps, props.at, yakuShown(view, props.steps[props.at]))) : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Sounds when the step on the table changes, reading that render's steps; leaving it drops what it has still to sound.
  }, [props.at, props.left]);
  // A decision is offered once: one that comes back after a refusal or a reconnect has been heard.
  const offered = React.useRef(props.prompt);
  React.useEffect(() => {
    if (props.prompt === null || props.prompt === offered.current) return undefined;
    offered.current = props.prompt;
    return sound([{ action: 'prompt', seat: null, after: PROMPT_AFTER }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Sounds when a new decision is offered; `sound` reads only refs and the page's one player.
  }, [props.prompt]);
  return null;
}
