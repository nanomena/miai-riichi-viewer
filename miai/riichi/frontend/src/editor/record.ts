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
import type { TableState } from '../board/replay.js';
import { replay, replayRound, viewerHistory } from '../board/replay.js';
import { EMPTY, HIDDEN, kindOf } from '../board/tiles.js';
import { rulesFor } from '../board/rules.js';
import type { TableRules } from '../board/rules.js';
import type { BotMode } from '../generated/contract.js';
import { modesFor, type MjaiEvent, type Players } from '../review/review.js';
import { payments } from './order.js';
import { concealed, observe } from './sources.js';

/** A record's seats, as its deal names them. */
export const playersOf = (events: readonly MjaiEvent[]): Players => events[1].scores!.length as Players;
/** The rules of a position's table. */
export const rulesOf = (p: Position): TableRules => rulesFor(playersOf(p.events));
/** A tile still to be chosen. */
export { EMPTY };
export const SUITS = ['m', 'p', 's'] as const;
export const HONOURS = ['E', 'S', 'W', 'N', 'P', 'F', 'C'] as const;
export const ROUND_WINDS = ['E', 'S', 'W', 'N'];

export type CallKind = 'chi' | 'pon' | 'daiminkan';
/** A call on a discard: who made it, then its consumed tiles followed by the called tile. */
export interface Call { kind: CallKind; by: number; tiles: string[] }
/** One step of the play: a discard (a hand cut or the drawn tile, the declaration's discard or not, and the call that
 *  took it), a closed kan (its kind, empty while to be chosen), or a pon made an added kan. */
export type Step =
  | { kind: 'discard'; seat: number; pai: string; tsumogiri: boolean; riichi: boolean; call: Call | null }
  | { kind: 'ankan'; seat: number; pai: string }
  | { kind: 'kakan'; seat: number; pon: number }
  | { kind: 'kita'; seat: number };
export type Discard = Extract<Step, { kind: 'discard' }>;

export interface Position {
  seat: number;
  east: boolean;
  mode: BotMode;
  /** The review it was opened from, if any. */
  source: string | null;
  events: MjaiEvent[];
  /** The draw slot's tile while the play is away from the viewer's draw: the draw at the decision, set aside by a
   *  discard typed into the viewer's river or a cut of the play, and drawn again once play reaches the viewer's turn.
   *  Off the record, so never sent. */
  drawSlot: string | null;
}

type Context = Omit<Position, 'events' | 'drawSlot'>;

/** A record holds no tile set aside: what it says is all of it. Its riichi acceptances carry the scores after payment,
 *  worked out from the deal's as every edit keeps them (`payments`): a record written elsewhere may name only the seat
 *  that paid. */
export function readHistory(events: MjaiEvent[], { seat, east, mode, source }: Context): Position {
  const record = viewerHistory(events, seat);
  payments(record);
  return { seat, east, mode, source, events: record, drawSlot: null };
}

/** Start an East 1 record with an unknown deal and an indicator to choose. The dealer also has a first draw to choose. */
export function blankPosition(seat: number, east: boolean, names: string[]): Position {
  const players = names.length as Players;
  const score = rulesFor(players).points / players;
  const events: MjaiEvent[] = [
    { type: 'start_game', names },
    { type: 'start_kyoku', bakaze: 'E', kyoku: 1, honba: 0, kyotaku: 0, oya: 0,
      scores: Array(players).fill(score), dora_marker: EMPTY, tehais: names.map(() => Array(13).fill(HIDDEN)) },
  ];
  if (seat === 0) events.push({ type: 'tsumo', actor: seat, pai: HIDDEN });
  observe(events, seat, Array(13).fill(EMPTY), seat === 0 ? EMPTY : null);
  return { seat, east, mode: modesFor(players)[2], source: null, events, drawSlot: null };
}

function project({ events, seat }: Position) {
  const start = events[1];
  const play: Step[] = [];
  const declared = new Set<number>();
  const doras = [start.dora_marker!];
  for (const event of events.slice(2)) {
    if (event.type === 'reach') declared.add(event.actor!);
    if (event.type === 'dora') doras.push(event.dora_marker!);
    if (event.type === 'dahai') {
      play.push({ kind: 'discard', seat: event.actor!, pai: event.pai!, tsumogiri: event.tsumogiri!,
        riichi: declared.delete(event.actor!), call: null });
    }
    if (['chi', 'pon', 'daiminkan'].includes(event.type)) {
      const last = play[play.length - 1];
      if (last?.kind === 'discard') last.call = { kind: event.type as 'chi' | 'pon' | 'daiminkan', by: event.actor!, tiles: [...event.consumed!, event.pai!] };
    }
    if (event.type === 'ankan') play.push({ kind: 'ankan', seat: event.actor!, pai: kindOf(event.consumed![0]) });
    if (event.type === 'kita') play.push({ kind: 'kita', seat: event.actor! });
    if (event.type === 'kakan') {
      const pon = play.findIndex(step => step.kind === 'discard' && step.call !== null && step.call.by === event.actor && step.call.kind === 'pon' && kindOf(step.pai) === kindOf(event.pai!));
      play.push({ kind: 'kakan', seat: event.actor!, pon });
    }
  }
  const last = play[play.length - 1];
  const mover = last === undefined ? start.oya! : last.kind !== 'discard' ? last.seat : last.call?.by ?? (last.seat + 1) % playersOf(events);

  return { names: events[0].names!, bakaze: start.bakaze!, kyoku: start.kyoku!, honba: start.honba!,
    round: replayRound(events), kyotaku: start.kyotaku!, scores: start.scores!, doras, play, riichiNext: declared.has(mover), ...concealed(events, seat) };
}

const projections = new WeakMap<Position, ReturnType<typeof project>>();
/** Read the round, play and viewer's concealed tiles once for each position. */
export function viewOf(p: Position) {
  let view = projections.get(p);
  if (view === undefined) { view = project(p); projections.set(p, view); }
  return view;
}
/** The event of a river, kan or North step. Calls share their discard's editor step. */
export function playEvents(events: MjaiEvent[]): number[] {
  return events.flatMap((event, at) => ['dahai', 'ankan', 'kakan', 'kita'].includes(event.type) ? [at] : []);
}

// ----- what the server takes -----

/** The position as the model reads it: its complete ordered hand record. */
export function streamOf(p: Position): MjaiEvent[] {
  return p.events;
}

/** A review's frame as its seat sees it, retaining the actual ordered events. The seat's draw is pending while no
 *  later play of the seat has spent it (a declaration does not); a draw kept apart only for the discard animation
 *  was spent by that discard and is part of the held hand. */
export function positionOf(state: TableState, review: { names: string[]; seat: number; east: boolean; mode: Position['mode']; events: MjaiEvent[] },
  source: string | null): Position {
  let first = state.at;
  while (first > 0 && review.events[first].type !== 'start_kyoku') first -= 1;
  const events: MjaiEvent[] = structuredClone([review.events[0], ...review.events.slice(first, state.at + 1)]);
  const last = events[events.length - 1];
  last.tehai_seat = review.seat;
  const own = events.filter(event => event.actor === review.seat && HELD_CHANGES.includes(event.type));
  const latest = own[own.length - 1];
  last.tehai_drawn = latest?.type === 'tsumo' ? state.drawn[review.seat] : null;
  last.tehai = [...state.hands[review.seat], ...(state.drawn[review.seat] ? [state.drawn[review.seat]!] : [])];
  return readHistory(events, { seat: review.seat, east: review.east, mode: review.mode, source });
}
/** The plays that change what the seat holds: a draw adds a tile, the others spend one. */
const HELD_CHANGES = ['tsumo', 'dahai', 'chi', 'pon', 'daiminkan', 'ankan', 'kakan', 'kita'];

/** An address names an event. Before the first table step there is no position to open. */
export function reviewPosition(review: Parameters<typeof positionOf>[1], id: string, at: number): Position | null {
  const { steps, stepAt } = replay(review.events);
  const index = Math.min(at, review.events.length) - 1;
  const step = steps[stepAt[index]];
  return step === undefined || review.events[index].type === 'start_kyoku' ? null : positionOf(step, review, id);
}
