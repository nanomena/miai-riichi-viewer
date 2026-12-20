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
import { useErrorText, usePlayerErrorText, useStrings } from '@miai/ui';
import type { PlayerErrorCode } from '@miai/ui';
import { askEdits, reviewOffers, type Offer } from '../comparisons';
import { getReview } from '../api';
import { useRequestCheck } from '../requestCheck';
import { strings } from '../i18n';
import type { EditConflict, Review } from '../review/review';
import type { MainReview } from '../review/models';
import type { Fill } from './EditorPanels';
import { playersOf, streamOf, viewOf } from './record';
import type { Position } from './record';

/** How soon a running analysis that was not answered yet is asked again. */
const ASK_AGAIN_MS = 150;

/** What an analysis is kept for: the position's record, Miai's mode and the game's length. */
const analysisKey = (p: Position) => JSON.stringify([streamOf(p), p.mode, p.east]);

/** First progress estimate, until the server has measured the work. */
const FIRST_FILL_MS = 500;
/** A named time this much off the bar's own moves the bar. */
const REFILL_MS = 200;
/** The bar at `now`, turned toward a new end: it goes on from where it is. */
function refill(fill: Fill, end: number, now: number): Fill {
  const from = fill.from + (1 - fill.from) * Math.min(1, Math.max(0, (now - fill.at) / Math.max(1, fill.end - fill.at)));
  return { from, at: now, end, key: fill.key + 1 };
}

type Submission =
  | { status: 'waiting'; text: string; fill: Fill }
  | { status: 'refused'; conflict: EditConflict }
  | { status: 'failed'; error: string };

export interface EditorSelection {
  offers: Offer[];
  chosen: Offer[];
  failed: boolean;
  toggle: (offer: Offer) => void;
}

/** Never send an edited hand to a remote program just because it is listed in settings. */
function useEditorSelection(players: 3 | 4): EditorSelection {
  const [offers, setOffers] = React.useState<Offer[]>([]);
  const [failed, setFailed] = React.useState(false);
  const [chosen, setChosen] = React.useState<Offer[]>([]);
  React.useEffect(() => {
    let live = true;
    setFailed(false);
    setOffers([]);
    let previous: Offer[] = [];
    const read = () => void reviewOffers(players).then(list => {
      if (!live) return;
      setFailed(false);
      if (JSON.stringify(list) === JSON.stringify(previous)) return;
      previous = list;
      setOffers(list);
      setChosen(list.filter(offer => !offer.external));
    }, () => { if (live) setFailed(true); });
    read();
    window.addEventListener('focus', read);
    return () => { live = false; window.removeEventListener('focus', read); };
  }, [players]);
  return {
    offers, failed, chosen,
    toggle: offer => setChosen(current => offers.filter(item => item === offer ? !current.includes(item) : current.includes(item))),
  };
}

/** Submit the position for analysis, poll its review and show the answer for the matching record and settings. */
export function useEditorAnalysis(p: Position, initial: Review | null) {
  const t = useStrings(strings);
  const errorText = useErrorText();
  const playerErrorText = usePlayerErrorText();
  const check = useRequestCheck();
  const selection = useEditorSelection(playersOf(p.events));
  const [submission, setSubmission] = React.useState<Submission | null>(null);
  const generation = React.useRef(0);
  const clearSubmission = () => { generation.current++; setSubmission(null); };
  React.useEffect(() => () => { generation.current++; }, []);
  const busy = submission?.status === 'waiting';
  const waiting = busy ? submission.text : null;
  // Miai's analysis, kept for the position it was made for: going back to editing and returning costs nothing until a
  // tile changes.
  // Its id names the review; the debug page's analysis has none.
  const [analysis, setAnalysis] = React.useState<{ key: string; selection: string; id: string | null; main: MainReview } | null>(
    () => (initial === null ? null : { key: analysisKey(p), selection: '', id: null, main: { state: 'ready', review: initial, external: false } }));
  const [showing, setShowing] = React.useState(initial !== null);
  const key = React.useMemo(() => analysisKey(p), [p]);
  function request() {
    const events = streamOf(p);
    return { names: viewOf(p).names, seat: p.seat, east: p.east, mode: p.mode, events, source: p.source, focus: events.length - 1, results: [] };
  }
  async function submit(): Promise<void> {
    const selected = JSON.stringify(selection.chosen);
    if (analysis?.main.state === 'ready' && analysis.key === key && analysis.selection === selected) { setShowing(true); return; }
    const mine = ++generation.current;
    setAnalysis(null);
    // The bar runs from the click: the check, the request and inference all pass inside it.
    const clicked = performance.now();
    setSubmission({ status: 'waiting', text: t.editRunning, fill: { from: 0, at: clicked, end: clicked + FIRST_FILL_MS, key: 0 } });
    try {
      let trip = performance.now();
      const answer = await askEdits(selection.chosen, request(), check.headers);
      // The analysis is a review of the position, read here when it is done; the same position asked again is the
      // review already made, named but not sent.
      trip = performance.now() - trip;
      const ask = async (id: string) => {
        const sent = performance.now();
        const read = await getReview(id);
        trip = performance.now() - sent;
        return read;
      };
      if (mine !== generation.current) return;
      if (answer.status !== 'failed') {
        setAnalysis({ key, selection: selected, id: answer.id, main: { state: 'pending', progress: null } });
        setShowing(true);
      }
      let status = answer.status === 'done' ? await ask(answer.id) : answer;
      while (status.status === 'queued' || status.status === 'running') {
        if (mine !== generation.current) return;
        const pending = status;
        setAnalysis({ key, selection: selected, id: status.id, main: { state: 'pending', progress: pending } });
        // Only analyses ahead of it are worth naming: one about to start is already being analysed for the person.
        const text = pending.status === 'queued' && pending.ahead > 0 ? t.queued(pending.ahead) : t.editRunning;
        setSubmission(current => {
          if (current?.status !== 'waiting') return current;
          const now = performance.now();
          // A running analysis names when it is answered: the bar turns toward that time.
          const due = pending.status === 'running' ? now + Math.max(0, (pending.estimate - pending.elapsed) * 1000) : null;
          const fill = due !== null && Math.abs(due - current.fill.end) > REFILL_MS ? refill(current.fill, due, now) : current.fill;
          return { status: 'waiting', text, fill };
        });
        // Aim for the estimated finish, but keep checking even when the estimate runs long.
        const wait = status.status === 'running'
          ? Math.min(FIRST_FILL_MS, Math.max(ASK_AGAIN_MS, (status.estimate - status.elapsed) * 1000 - trip / 2))
          : ASK_AGAIN_MS;
        await new Promise(resolve => window.setTimeout(resolve, wait));
        if (mine !== generation.current) return;
        status = await ask(status.id);
      }
      if (mine !== generation.current) return;
      if (status.status === 'done') {
        setAnalysis({ key, selection: selected, id: status.id, main: { state: 'ready', review: status.review, external: status.reviewer === 'external' } });
        setShowing(true);
        setSubmission(null);
      } else if (status.conflict !== undefined) {
        setSubmission({ status: 'refused', conflict: status.conflict });
      } else {
        setAnalysis(current => current && { ...current, main: { state: 'failed' } });
        setSubmission({ status: 'failed', error: playerErrorText(status.error as PlayerErrorCode) });
      }
    } catch (e) {
      if (mine !== generation.current) return;
      setAnalysis(current => current && { ...current, main: { state: 'failed' } });
      setSubmission({ status: 'failed', error: errorText(e) });
    }
  }
  function leave() {
    clearSubmission();
    setShowing(false);
  }
  return { key, selection, busy, waiting, submission, analysis, showing, leave, submit, check, request };
}
