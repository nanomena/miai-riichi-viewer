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
/** The desktop's own requests, each naming one model of the size's list by the list's revision and the model's index in
 *  it: a review of a game by every model chosen on the home page, each its own review with its own id, and a table
 *  against the opponent chosen there. What was asked beside a review is remembered with it; opening a review later
 *  reads what was remembered, and nothing is asked for again or sent to an external program by opening one. */

import React from 'react';
import { createApi, readPublicJson } from '@miai/ui';
import type { RequestHeaders } from '@miai/ui';
import type { BotMode, EditRequest, Paths, ReviewRequest } from './generated/contract';
import { modesFor, STYLE_LETTERS, type Players, type ReviewMode, type TenhouLog } from './review/review';
import { askReview, editReview, openEvents, type EditSubmission } from './api';
import { desktop } from './desktop';
import { modelRows, reviewName, rowsFor } from './modelList';

/** The desktop's own routes: an entry of the size's model list, named by the list's revision and its index there, and
 *  the request the site's route takes, its mode (a table's style) the entry's. Each answers as the site's route does. */
type LocalRoom = Omit<Paths['POST /api/rooms']['body'], 'style'> & { style: BotMode };
interface LocalPaths {
  'POST /api/local/reviews': {
    params: never; query: never;
    body: { revision: string; index: number; request: Omit<ReviewRequest, 'mode'> & { mode: BotMode } };
    response: Paths['POST /api/reviews']['response'];
  };
  'POST /api/local/edits/review': {
    params: never; query: never;
    body: { revision: string; index: number; request: Omit<EditRequest, 'mode'> & { mode: BotMode } };
    response: Paths['POST /api/edits/review']['response'];
  };
  'POST /api/local/rooms': {
    params: never; query: never;
    body: { revision: string; index: number; request: LocalRoom };
    response: Paths['POST /api/rooms']['response'];
    accepted: Paths['POST /api/rooms']['accepted'];
  };
}

const api = createApi<LocalPaths>();

/** One comparison asked for beside a main review: what it is called, whether an external program makes it, and how its
 *  asking went: still being asked, started as the review `id`, or refused by the desktop. Every entry has its place from
 *  the moment the main review is accepted, so answers coming in any order never move one. */
export type ComparisonReview = { label: string; external: boolean }
  & ({ state: 'asking' } | { state: 'started'; id: string } | { state: 'refused' });

/** What the desktop remembers beside a main review: the main model's name as it was when asked, the other models chosen
 *  with it in the list's order, and the main model's place among them (how many come before it). */
export interface ComparisonSet {
  main: string;
  mainAt: number;
  comparisons: ComparisonReview[];
}

const KEY_PREFIX = 'miai.comparisons.';
const listeners = new Set<() => void>();
const cache = new Map<string, ComparisonSet | null>();
/** The main reviews whose comparisons this page is still asking for. An entry still asking under any other main review
 *  was left by a page closed before its answer: it never will be answered. */
const running = new Set<string>();

/** Whether this page is still asking for the comparisons beside the main review `id`. */
export function stillAsking(id: string): boolean {
  return running.has(id);
}

/** What was remembered beside a main review, or null for a review the desktop asked for no comparisons beside (the
 *  site's, or one from before). The app's profile keeps it. */
export function storedComparisons(id: string): ComparisonSet | null {
  const held = cache.get(id);
  if (held !== undefined) return held;
  const raw = readStored(KEY_PREFIX + id);
  const read = raw === null ? null : JSON.parse(raw) as ComparisonSet;
  cache.set(id, read);
  return read;
}

// An app's web view may give the page no storage at all (`localStorage` is null) or refuse writes: then nothing was
// remembered before, and what is asked now lives as long as the page.
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Kept in this page's memory only.
  }
}

function remember(id: string, set: ComparisonSet): void {
  writeStored(KEY_PREFIX + id, JSON.stringify(set));
  cache.set(id, set);
  for (const listener of listeners) listener();
}

/** A page's view of what is remembered beside a main review, updated as each comparison is asked for. */
export function useComparisons(id: string | null): ComparisonSet | null {
  return React.useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => (id === null ? null : storedComparisons(id)));
}

/** One model chosen for a review: its index in the size's list, the mode its entry is asked in, the name reviews show it
 *  by, and whether an external program makes it. */
export interface ChosenModel {
  index: number;
  mode: BotMode;
  name: string;
  external: boolean;
}

/** A game reviewed on the desktop by every model chosen on the home page, each asked for once in the list's order and
 *  bound to the list the page showed (`revision`). The first one the desktop accepts is the review shown first, its id
 *  returned at once; the others are remembered beside it in their places, a refused one as refused, the rest asked one
 *  after another. When none is accepted, the last refusal is thrown. */
export async function askLocalReviews(revision: string, chosen: readonly ChosenModel[], request: Omit<ReviewRequest, 'mode'>,
                                      headers: RequestHeaders): Promise<string> {
  const ask = ({ index, mode }: ChosenModel) => api('POST /api/local/reviews', { body: { revision, index, request: { ...request, mode } }, headers });
  return (await askModels(chosen, ask, 0)).id;
}

/** Submit in order of preference, retaining display order. Each POST consumes its own human check.
 *  Polling one accepted review never holds up the next submission. */
async function askModels<T extends Pick<ChosenModel, 'name' | 'external'>>(chosen: readonly T[],
    ask: (model: T) => Promise<Paths['POST /api/reviews']['response']>, preferred: number) {
  const entries: ComparisonReview[] = chosen.map(({ name, external }) => ({ label: name, external, state: 'asking' }));
  const order = [preferred, ...chosen.map((_, index) => index).filter(index => index !== preferred)];
  let refusal: unknown;
  for (const [i, at] of order.entries()) {
    const model = chosen[at];
    let response;
    try {
      response = await ask(model);
    } catch (error) {
      refusal = error;
      entries[at] = { label: model.name, external: model.external, state: 'refused' };
      continue;
    }
    if (response.status === 'failed' && (response.conflict || i === order.length - 1)) return response;
    if (response.status === 'failed') {
      entries[at] = { label: model.name, external: model.external, state: 'refused' };
      continue;
    }
    const { id } = response;
    const set = (): ComparisonSet => ({ main: model.name, mainAt: at, comparisons: entries.filter((_, place) => place !== at) });
    running.add(id);
    remember(id, set());
    void (async () => {
      try {
        for (const next of order.slice(i + 1)) {
          const { name, external } = chosen[next];
          const answer = await ask(chosen[next]).catch(() => null);
          entries[next] = answer === null || answer.status === 'failed' ? { label: name, external, state: 'refused' }
            : { label: name, external, state: 'started', id: answer.id };
          remember(id, set());
        }
      } finally {
        running.delete(id);
        remember(id, set());
      }
    })();
    return response;
  }
  throw refusal;
}

export interface ComparisonSource {
  headers: RequestHeaders;
  edit: (() => EditSubmission) | null;
}

/** An offer is bound to the exact model list the user opened. Reading it sends no game anywhere. */
export type Offer = { name: string; external: boolean } & (
  | { mode: ReviewMode; local: null }
  | { mode: BotMode; local: { revision: string; index: number } }
);

export async function reviewOffers(players: Players): Promise<Offer[]> {
  if (!desktop) return modesFor(players).map(mode => ({ name: `Miai ${STYLE_LETTERS[mode]}`, external: false, mode, local: null }));
  const { comparisons, comparisonRevision } = await desktop.models();
  const rows = modelRows(comparisons[players], players);
  return rowsFor(rows, 'review').map(row => ({
    name: reviewName(rows, row), external: row.slot.protocol === 'miai', mode: comparisons[players][row.index].mode,
    local: { revision: comparisonRevision, index: row.index },
  }));
}

function askEdit(body: EditSubmission, headers: RequestHeaders, { mode, local }: Offer) {
  const request = { ...body, mode };
  return local === null ? editReview({ ...body, mode }, headers)
    : api('POST /api/local/edits/review', { body: { ...local, request: { ...request, events: openEvents(request.events) } }, headers });
}

export function askEdits(chosen: readonly Offer[], body: EditSubmission, headers: RequestHeaders) {
  const preferred = chosen.findIndex(model => !model.external && model.mode === body.mode);
  return askModels(chosen, offer => askEdit(body, headers, offer), Math.max(0, preferred));
}

async function submitComparison(id: string, { edit, headers }: ComparisonSource, offer: Offer) {
  if (edit !== null) return askEdit(edit(), headers, offer);
  const { mode, local } = offer;
  // A desktop review belongs to this installation. Never ask the public site for its record.
  const { signal } = new AbortController();
  const url = new URL('/api/review-logs/' + id, window.location.origin);
  const { log, seat } = await readPublicJson<{ log: TenhouLog; seat: number }>(url, signal);
  return local === null ? askReview(log, seat, mode, headers, signal)
    : api('POST /api/local/reviews', { body: { ...local, request: { log, seat, mode } }, headers });
}

/** Reserve a place before asking. Only submission uses the shared human check, the reviews run independently.
 *  Retrying a refusal reuses its place. A reload cannot revive an interrupted submission. */
export async function addComparison(id: string, main: string, source: ComparisonSource, offer: Offer, retry: number | null): Promise<void> {
  if (running.has(id)) return;
  const held = storedComparisons(id) ?? { main, mainAt: 0, comparisons: [] };
  const entries = held.comparisons.map((entry): ComparisonReview => entry.state === 'asking' ? { ...entry, state: 'refused' } : entry);
  const at = retry === null ? entries.length : retry - 1 - Number(retry - 1 > held.mainAt);
  const model = { label: offer.name, external: offer.external };
  const publish = (entry: ComparisonReview) => {
    entries[at] = entry;
    remember(id, { ...held, comparisons: [...entries] });
  };
  running.add(id);
  publish({ ...model, state: 'asking' });
  const answer = await submitComparison(id, source, offer).catch(() => null);
  running.delete(id);
  publish(answer === null || answer.status === 'failed' ? { ...model, state: 'refused' } : { ...model, state: 'started', id: answer.id });
}

/** A desktop table against the opponent at `index` of the size's list, its style the entry's mode. */
export function askLocalRoom(revision: string, index: number, request: LocalRoom, headers: RequestHeaders) {
  return api('POST /api/local/rooms', { body: { revision, index, request }, headers });
}
