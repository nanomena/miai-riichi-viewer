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
/** The live table's view of the game, as the server sends it to the viewer's seat, and how the page plays its
 * steps out: the server answers a move with every event it made, and the page shows them one after another. */

import type { RiichiStrings } from '../i18n/index.js';
import type { LiveMove, LiveView } from '../generated/contract.js';
import type { MjaiEvent } from '../review/review.js';
import type { Deal, StepKind, TableState } from './replay.js';
import { tablePlace } from './replay.js';

/* The view (`LiveView`, miai/riichi/wire.py) is the viewer's seat and every seat's name; the viewer's own events from
 * the game's start, other seats' tiles `?` until the table lays them down; each finished hand's result entry as the
 * tenhou.net/6 log writes it (outcome.ts); the viewer's legal moves now, each the MJAI event it would be, empty while the
 * table does not wait for them; the discards a riichi would allow now, so the page asks for one before it declares; the
 * decision's `turn`, which a move names as its decision key; whether the table waits for Next hand, is over or announces
 * a win (the page shows its declaration until the server lets its settlement show); and each place's points under the
 * table's style (`gameWorth`). A move (`LiveMove`) is a pick, a riichi with its declaration discard, or on to the next
 * hand. */
export type { LiveMove, LiveView } from '../generated/contract.js';

/** The steps a live table goes on from by itself: the server paces the table, so each shows as it comes. A hand's end
 * and the game's end stay until the viewer goes on. */
const PASSING: ReadonlySet<StepKind> = new Set(['draw', 'riichi', 'discard', 'call', 'kita', 'declare']);

/** The viewer's move on its way to the table, held by the shared `usePendingAction` for the decision it answers (the
 * view's `turn`) on the connection it went out on: a table that answers the same turn after a reconnect never got it,
 * or lost it with the server it reached, and a refusal of it frees the decision again. */
export interface SentMove {
  /** What the move lays on the table the moment it is made: a discard, or a riichi and its discard. The page draws
   * them at once and the server's answer, the same events, takes their place; a call or a win waits for the table,
   * which alone knows whether another seat's claim comes first. */
  shows?: MjaiEvent[];
}

/** Page-local state of one decision on one opening of the socket: a riichi's discard being chosen, a switch's pick. */
export interface DecisionAt {
  turn: number;
  connection: number;
}

/** Whether `at` is this decision on this connection. */
export function atDecision(at: DecisionAt | null, turn: number, connection: number): boolean {
  return at !== null && at.turn === turn && at.connection === connection;
}

/** The events the table draws: the server's, then the viewer's move still on its way to it (`sent`, the pending move
 * of this decision on this connection, or null). */
export function shownEvents(view: Pick<LiveView, 'events'>, sent: SentMove | null): MjaiEvent[] {
  return sent?.shows !== undefined ? [...view.events, ...sent.shows] : view.events;
}

/** What a move lays on the table at once: a discard, a riichi with its discard; nothing for a call, a win or Next. */
export function movesShown(move: LiveMove, options: readonly MjaiEvent[], riichiDiscards: readonly MjaiEvent[]): MjaiEvent[] | undefined {
  if ('pick' in move) return options[move.pick]?.type === 'dahai' ? [options[move.pick]] : undefined;
  if ('riichi' in move) {
    const reach = options[move.riichi];
    const discard = riichiDiscards[move.discard];
    return reach?.type === 'reach' && discard?.type === 'dahai' ? [reach, discard] : undefined;
  }
  return undefined;
}

/** Whether a hand's end the viewer went on from must come back: the table still waits for the next hand and the
 * viewer's Next hand is not on its way (`out`, pending for this turn on this connection). It never went out (the socket
 * was down), went out on a connection since lost, reached a server a restart replaced, whose journal keeps no Next
 * hand, or was refused. */
export function nextHandLost(waiting: boolean, wentOn: boolean, out: boolean): boolean {
  return waiting && wentOn && !out;
}

/** Automatic moves apply only to the current hand. */
export interface TableSwitches {
  /** Take a legal North extraction before an automatic discard. */
  autoKita: boolean;
  /** On the viewer's own turn after a draw, the drawn tile goes at once: riichi and kans are passed over, a tsumo is not. */
  autoDiscard: boolean;
  /** A win on offer, ron or tsumo, is taken at once. */
  autoWin: boolean;
  /** A discard that offers only calls is passed at once; a ron is still offered. */
  noCalls: boolean;
}

export const DEFAULT_SWITCHES: TableSwitches = { autoKita: false, autoDiscard: false, autoWin: false, noCalls: false };

const CALLS: ReadonlySet<string> = new Set(['chi', 'pon', 'daiminkan']);

/** The pick the switches make for the viewer on the decision on the table, or null to leave it to them. `options` is
 * the decision the table offers now (empty while there is none: the page not caught up with the game, a hand's or the
 * game's end on it, a move already out); `done` is the decision a pick of the switches already went out for, so none
 * goes twice. A pick goes as the viewer's own click would, for the same turn. */
export function automaticPick(switches: TableSwitches, options: readonly MjaiEvent[], waiting: boolean,
  turn: number, connection: number, done: DecisionAt | null): number | null {
  if (options.length === 0 || waiting || atDecision(done, turn, connection)) return null;
  const win = options.findIndex(e => e.type === 'hora');
  if (win >= 0) return switches.autoWin ? win : null;
  if (switches.autoKita) {
    const kita = options.findIndex(e => e.type === 'kita');
    if (kita >= 0) return kita;
  }
  if (switches.autoDiscard) {
    const drawn = options.findIndex(e => e.type === 'dahai' && e.tsumogiri === true);
    if (drawn >= 0) return drawn;
  }
  if (switches.noCalls && options.every(e => CALLS.has(e.type) || e.type === 'none')) {
    const pass = options.findIndex(e => e.type === 'none');
    if (pass >= 0) return pass;
  }
  return null;
}

export function passes(kind: StepKind): boolean {
  return PASSING.has(kind);
}

/** The last step a live table shows: the game's end, not the summary a review closes with; while a win is announced,
 * the hand's first declaration, its settlement not yet. */
export function lastShown(steps: readonly TableState[], announcing: boolean): number {
  let last = steps.length - 1;
  if (last >= 0 && steps[last].kind === 'summary') last -= 1;
  if (!announcing) return last;
  let declared = last;
  while (declared > 0 && ['declare', 'end'].includes(steps[declared - 1].kind) && steps[declared - 1].hand === steps[last].hand) declared -= 1;
  return steps[declared].kind === 'declare' ? declared : last;
}

/** The step a page opens the table on: the latest, except at a hand's end, where it is the hand's first frame, since the
 * page cannot know how far the viewer had gone through them and none may be skipped. A game's last hand and the game
 * end in one step, so a finished game opens on its last hand's end too, unless the viewer has seen its final standings
 * (`finalSeen`). */
export function openingStep(steps: readonly TableState[], last: number, finalSeen: boolean): number {
  if (last < 0 || !['end', 'nagashi', 'final'].includes(steps[last].kind)) return last;
  if (steps[last].kind === 'final' && finalSeen) return last;
  let first = last;
  while (first > 0 && ['end', 'nagashi'].includes(steps[first - 1].kind) && steps[first - 1].hand === steps[last].hand) first -= 1;
  return first;
}

type SeatWords = Pick<RiichiStrings, 'selfSeat' | 'nextSeat' | 'oppositeSeat' | 'previousSeat'>;

/** Each seat called by where it sits from the viewer (自家, 下家, 対面, 上家): a review's names with the players' names off. */
export function placeNames(table: Deal, players: number, viewer: number, t: SeatWords): string[] {
  const where = [t.selfSeat, t.nextSeat, t.oppositeSeat, t.previousSeat];
  return Array.from({ length: players }, (_, seat) => where[tablePlace(table, seat, viewer)]);
}

/** The names a live table shows: each Miai seat's with where it sits from the viewer, since the three carry one name; a Miai
 * in the viewer's own seat (Simulate) reads 自家. */
export function tableNames(table: Deal, names: readonly string[], viewer: number, miaiSeats: readonly number[], t: SeatWords & Pick<RiichiStrings, 'botSeat'>): string[] {
  const where = placeNames(table, names.length, viewer, t);
  return names.map((name, seat) => (miaiSeats.includes(seat) ? t.botSeat(name, where[seat]) : name));
}

/** What a step says to a screen reader: who discarded what (a riichi with its discard, as the table shows it), who
 * called, who won, and how a hand without a win or the game ended. A draw from the wall says nothing, nor does a win's
 * settlement, which its declaration has said. */
export function announcement(t: RiichiStrings, steps: readonly TableState[], at: number, names: readonly string[]): string {
  const st = steps[at];
  const who = st.actor === null ? '' : names[st.actor];
  switch (st.kind) {
    case 'discard': {
      if (st.lastDiscard === null) return '';
      const said = t.saidDiscard(who, t.tileName(st.rivers[st.lastDiscard.seat][st.lastDiscard.index].pai));
      return at > 0 && steps[at - 1].kind === 'riichi' ? `${t.saidCall(who, t.riichi)} ${said}` : said;
    }
    case 'call': return st.word === null ? '' : t.saidCall(who, t[st.word]);
    case 'kita': return t.saidCall(who, t.kita);
    case 'declare': return st.word === 'ron' || st.word === 'tsumo' ? st.declared.map(seat => t.saidCall(names[seat], t[st.word as 'ron' | 'tsumo'])).join(' ') : '';
    case 'end': return st.word === 'draw' ? t.draw : '';
    case 'nagashi': return t.nagashi;
    case 'final': return t.gameEnd;
    default: return '';
  }
}
