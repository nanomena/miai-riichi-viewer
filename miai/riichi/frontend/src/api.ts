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
import { readReview } from './offline';
import { ServerError, createApi, getProtocolIdentity } from '@miai/ui';
import type { RequestHeaders } from '@miai/ui';
import { desktop } from './desktop';
import type { BotMode, EditRequest, Paths, ReadLink, RoomMode, TableRequest } from './generated/contract';
import type { Belief, MjaiEvent, Players, ReviewMode, TenhouLog } from './review/review';

/** Every route this game's pages call, typed by the contract its servers keep (miai/riichi/contract.json). */
const api = createApi<Paths>();

export async function readLink(link: string, headers: RequestHeaders, signal: AbortSignal, accept: (answer: ReadLink) => void) {
  const read = await desktop?.openRead();
  let received = false;
  try {
    signal.throwIfAborted();
    const prepare = read ? async () => ({ ...await headers(), 'x-miai-local-read': read.id }) : headers;
    const answer = await api('POST /api/logs', { body: { link }, headers: prepare, signal });
    signal.throwIfAborted();
    accept(answer);
    received = true;
  } finally {
    read?.close(received);
  }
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

export function getReviewModel(id: string, signal: AbortSignal) {
  return api('GET /api/reviews/{id}/model', { params: { id }, signal });
}

export function getReview(id: string) {
  const fetchStatus = () => api('GET /api/reviews/{id}', { params: { id } });
  // The desktop has a local library already. Only a browser needs its own offline copy.
  return desktop ? fetchStatus() : readReview(getProtocolIdentity(), id, fetchStatus);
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

/** The services the site offers, and what its check needs. */
export function getHumanCheck() {
  return api('GET /api/human-check', {});
}
