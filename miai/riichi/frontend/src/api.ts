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
import { ServerError, createApi } from '@miai/ui';
import type { RequestHeaders } from '@miai/ui';
import type { BotMode, DispatchRequest, EditRequest, Paths, RoomMode, TableRequest } from './generated/contract';
import type { Belief, MjaiEvent, Players, ReviewMode, TenhouLog } from './review/review';

/** Every route this game's pages call, typed by the contract its servers keep (miai/riichi/contract.json). */
const api = createApi<Paths>();

export function readLink(link: string, headers: RequestHeaders) {
  return api('POST /api/logs', { body: { link }, headers });
}

export function askReview(log: TenhouLog, seat: number, mode: ReviewMode, headers: RequestHeaders, signal: AbortSignal) {
  return api('POST /api/reviews', { body: { log, seat, mode }, headers, signal });
}

/** Miai plays a review's hand on from the point where `at` of its events have happened; the status of the review it becomes. */
export function simulateReview(id: string, at: number, belief: Belief, headers: RequestHeaders, signal: AbortSignal) {
  return api('POST /api/reviews/{id}/simulate', { params: { id }, body: { at, belief }, headers, signal });
}

/** A single-hand table from that point, the player at the review's seat. */
export function takeOverReview(id: string, at: number, belief: Belief, headers: RequestHeaders, signal: AbortSignal) {
  return api('POST /api/reviews/{id}/take-over', { params: { id }, body: { at, belief }, headers, signal });
}

/** An edited stream as the page sends it: its events the page's own MJAI events. */
export type EditSubmission = Omit<EditRequest, 'events' | 'mode'> & { events: MjaiEvent[]; mode: BotMode };

/** An edit's events as the server reads them: open objects (`EditRequest.events`), each one of the page's MJAI events. */
export function openEvents(events: readonly MjaiEvent[]): EditRequest['events'] {
  return events.map(event => ({ ...event }));
}

/** An edited stream sent for analysis: the status of its review, failed with `conflict` where the server's tracker
 *  cannot follow it. */
export function editReview(body: EditSubmission & { mode: ReviewMode }, headers: RequestHeaders) {
  return api('POST /api/edits/review', { body: { ...body, events: openEvents(body.events) }, headers });
}

/** Prepare's model-free check of an edited stream before analysis, the analysis job's own admission: where it cannot
 *  be followed, would be refused or leaves the seat nothing to decide, or null. The editor offers Analyse only on a
 *  stream this passes. */
export function checkEdit(body: Pick<EditSubmission, 'seat' | 'east' | 'events'>) {
  return api('POST /api/edits/check', { body: { ...body, events: openEvents(body.events) } });
}

/** Whether a request failed because the site was out of reach: no answer at all, or the proxy's gateway page
 *  while the server restarts. */
export function unreachable(error: unknown): boolean {
  return error instanceof TypeError
    || (error instanceof ServerError && !error.answered && [502, 503, 504].includes(error.status));
}

export function getReview(id: string) {
  return api('GET /api/reviews/{id}', { params: { id } });
}

/** A table's length: a single hand (East 1 of a hanchan, the game over at its end), East only, or a hanchan. */
import type { GameLength } from './board/playMemory';
export type { GameLength };

/** A table's room mode, which names its seats: the player and two Miai, or the player and three. */
const ROOM_MODES: Readonly<Record<Players, RoomMode>> = { 3: '1h-2b', 4: '1h-3b' };

/** What a table is asked with: its seats, length, Miai's style and the player's shown name. */
export function tableRequest<T extends BotMode>(players: Players, length: GameLength, style: T, displayName: string) {
  return { mode: ROOM_MODES[players], east: length === 'east', single: length === 'single', style, display_name: displayName };
}

export function createRoom(request: TableRequest, headers: RequestHeaders) {
  return api('POST /api/rooms', { body: request, headers });
}

/** A seat given up: `closed` when the table was in play and the server ended it now, `over` when its game had ended
 *  (the table stays, for its end, log and review), `gone` when the server no longer has the table or the seat. */
export async function leaveRoom(code: string, token: string): Promise<'closed' | 'over' | 'gone'> {
  try {
    return (await api('POST /api/rooms/{code}/leave', { params: { code }, body: { player_token: token } })).state;
  } catch (error) {
    if (error instanceof ServerError && (error.code === 'room_not_found' || error.code === 'invalid_token')) return 'gone';
    throw error;
  }
}

/** A finished table's game sent to be reviewed from its player's seat. */
export function reviewRoom(code: string, token: string) {
  return api('POST /api/rooms/{code}/review', { params: { code }, body: { player_token: token } });
}

/** Where a finished table's game is kept for good (its log at /log/<id>); only its own player may ask. */
export function roomLog(code: string, token: string) {
  return api('POST /api/rooms/{code}/log', { params: { code }, body: { player_token: token } });
}

/** Whether a table is open, for a page that holds no seat at it: refused with room_not_found once it is gone. */
export function findTable(code: string) {
  return api('GET /api/rooms/{code}', { params: { code } });
}

/** How soon Miai's seats answer in the room: `fast` at the site's tables' pace, `slow` as people take their time,
 *  `normal` halfway between. */
export type DispatchSpeed = DispatchRequest['speed'];

/** Miai sent into a Tenhou private room (L1000–L7999): where it stands. `waiting` counts down to `leaves_at` (epoch
 *  ms), after which an unfilled room is left; `finished` names each game Miai sat in, in the order their tables
 *  formed (one, unless others waiting in the room split the seats): its Tenhou log and the seat that was not Miai's,
 *  null when more than one was not. */
export function dispatchToTenhou(body: DispatchRequest, headers: RequestHeaders) {
  return api('POST /api/tenhou/dispatches', { body, headers });
}

export function getDispatch(id: string) {
  return api('GET /api/tenhou/dispatches/{id}', { params: { id } });
}

/** An evaluation's figures (`/vs/<name>`, `/understand`). */
export function getEvaluation(name: string) {
  return api('GET /api/evaluations/{name}', { params: { name } });
}

/** The services the site offers, and what its check needs. */
export function getHumanCheck() {
  return api('GET /api/human-check', {});
}

/** The operator's `/stats` figures. */
export function getStats() {
  return api('GET /api/stats', {});
}
