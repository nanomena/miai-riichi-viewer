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
import type { Yaku } from '../board/outcome.js';
import type { TableState } from '../board/replay.js';

/** Everything a live table sounds, by the moments Tenhou sounds: its own list, less the countdowns of a table with a
 *  clock, which this one has not. */
export const SOUND_ACTIONS = ['start', 'deal', 'draw', 'discard', 'prompt', 'riichi', 'chi', 'pon', 'kan', 'added', 'kita',
  'ron', 'tsumo', 'win', 'yaku', 'yakuman'] as const;
export type SoundAction = typeof SOUND_ACTIONS[number];

/** One sound, whose it is (a seat's, or null for the table's own), and how many ms after its step shows. */
export interface Cue {
  action: SoundAction;
  seat: number | null;
  after: number;
}

/** A hand is dealt in four goes, as Tenhou sounds it; a game's first hand after its opening. */
const DEAL_GOES = 4;
const DEAL_EVERY = 75;
const DEAL_AFTER_START = 420;
/** A settlement's yaku sound one by one, the first once the win has been heard. */
const YAKU_AFTER = 750;
const YAKU_EVERY = 250;
/** The viewer's calls are offered with the step they answer: heard just after it. */
export const PROMPT_AFTER = 120;

function opensHand(steps: readonly TableState[], at: number): boolean {
  return steps[at].kind === 'draw' && (at === 0 || steps[at - 1].hand !== steps[at].hand);
}

/** The sounds of the step a table shows. A riichi sounds with its discard, since the table announces it with that
 *  discard; a double ron is declared once and settled win by win. A drawn hand's end and the standings are silent.
 *  `yaku` is what a win's settlement lists. */
export function stepCues(steps: readonly TableState[], at: number, yaku: readonly Yaku[]): Cue[] {
  const st = steps[at];
  const own = (action: SoundAction): Cue[] => [{ action, seat: st.actor, after: 0 }];
  switch (st.kind) {
    case 'draw': {
      if (!opensHand(steps, at)) return own('draw');
      const starts = at === 0;
      const goes = Array.from({ length: DEAL_GOES }, (_, i): Cue => (
        { action: 'deal', seat: null, after: (starts ? DEAL_AFTER_START : 0) + i * DEAL_EVERY }));
      return starts ? [{ action: 'start', seat: null, after: 0 }, ...goes] : goes;
    }
    case 'discard': return own(at > 0 && steps[at - 1].kind === 'riichi' ? 'riichi' : 'discard');
    case 'call':
      // An added kan extends an existing pon. The other kans add a new group.
      if (st.word === 'kan') {
        const seat = st.actor!;
        return own(steps[at - 1].melds[seat].length === st.melds[seat].length ? 'added' : 'kan');
      }
      return st.word === 'chi' || st.word === 'pon' ? own(st.word) : [];
    case 'kita': return own('kita');
    case 'declare': return st.word === 'ron' || st.word === 'tsumo' ? own(st.word) : [];
    case 'end':
      if (st.win === null) return [];
      return [{ action: 'win', seat: null, after: 0 }, ...yaku.map((line, i): Cue => (
        { action: i === 0 && line.han === null ? 'yakuman' : 'yaku', seat: null, after: YAKU_AFTER + i * YAKU_EVERY }))];
    default: return [];
  }
}

/** What the page has heard on its table's socket. `baseline` is how many events the game had when this connection's
 *  first state came, or null until that state comes. Events before it happened while the page was away (opening,
 *  reloading or reconnecting), so they stay silent. `since` is the view the connection was first seen with: a new
 *  connection takes its baseline from the next view, not the one left over from the old connection. */
export interface Heard {
  connection: number;
  baseline: number | null;
  since: object | null;
}

export function hear(heard: Heard | null, connection: number, view: { events: readonly unknown[] } | null): Heard {
  if (heard === null) return { connection, baseline: view === null ? null : view.events.length, since: view };
  if (connection !== heard.connection) return { connection, baseline: null, since: view };
  if (heard.baseline === null && view !== null && view !== heard.since) return { connection, baseline: view.events.length, since: view };
  return heard;
}

/** Whether the table's step from `before` to `at` is to be heard: its event came on this connection. The first step a
 *  page shows is silent, unless the game has only just been dealt, and so is a step back (a refused discard taken off
 *  the table). */
export function stepHeard(steps: readonly TableState[], before: number | null, at: number, baseline: number | null): boolean {
  if (baseline === null || at < 0) return false;
  if (before === null || before < 0) return at === 0 && steps.length === 1 && opensHand(steps, 0);
  return at > before && steps[at].at >= baseline;
}
