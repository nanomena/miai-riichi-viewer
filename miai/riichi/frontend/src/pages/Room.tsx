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
import { CanvasFrame, useErrorText, usePlayerErrorText, useStrings } from '@miai/ui';
import type { CanvasLayout, PlayerErrorCode } from '@miai/ui';
import { getReview, unreachable } from '../api';
import { searchWithStep, stepInSearch } from '../review/place';
import { strings } from '../i18n';
import type { ReviewStatus } from '../review/review';
import { REVIEW_PORTRAIT } from '../review/roomLayout';
import { ReviewProgress } from '../review/ReviewProgress';
import { RoomShell, RoomView } from '../review/RoomView';
import type { BranchActions } from '../review/RoomView';
import { useTilesReady } from '../board/Tile';
import { useRequestCheck } from '../requestCheck';
import { useModelReviews } from '../review/models';
import { useSettle } from '../settle';
import type { MainReview } from '../review/models';

const POLL_MS = 1500;
const RETRY_MS = 3000;

interface RoomProps {
  id: string;
  navigate: (path: string) => void;
}

/** The review room: follows the review until it is there, then the table. */
export default function Room(props: RoomProps): JSX.Element {
  const t = useStrings(strings);
  const errorText = useErrorText();
  const playerErrorText = usePlayerErrorText();
  const [status, setStatus] = React.useState<ReviewStatus | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  // The comparisons beside it, each followed on its own: the switch shows one model at a time, a ready
  // comparison even while the main review waits or has failed, and Simulate, Take over and Edit start from the one shown.
  const main: MainReview = status?.status === 'done' ? { state: 'ready', review: status.review, external: status.reviewer === 'external' }
    : status?.status === 'failed' || error !== null ? { state: 'failed' } : { state: 'pending', progress: status };
  const check = useRequestCheck();
  const models = useModelReviews(props.id, main, { headers: check.headers, edit: null });
  const shownId = models?.current.id ?? props.id;
  const shown = models?.current.review ?? null;
  const [offline, setOffline] = React.useState(false);
  // The table is drawn only with every tile face decoded, so no tile shows blank for a moment.
  const tilesReady = useTilesReady();
  const settle = useSettle();
  // Simulate and Take over open a page of their own (Branch), which runs the host's check and asks the server.
  const branching: BranchActions = {
    simulate: (at, belief) => `/r/${shownId}/simulate/${at}/${belief}`,
    takeOver: (at, belief) => `/r/${shownId}/take-over/${at}/${belief}`,
    original: shown?.branch ? () => props.navigate(`/r/${shown.branch!.review}`)
      : shown?.edited?.review ? () => props.navigate(`/r/${shown.edited!.review}`) : undefined,
    edit: at => `/e?review=${shownId}&at=${at}`,
  };

  React.useEffect(() => {
    let stopped = false;
    let timer = 0;
    async function poll(): Promise<void> {
      try {
        const next = await getReview(props.id);
        if (stopped) return;
        setOffline(false);
        setStatus(next);
        if (next.status === 'queued' || next.status === 'running') timer = window.setTimeout(poll, POLL_MS);
      } catch (e) {
        if (stopped) return;
        // While the site restarts the review keeps its place: the last answer stays, the header's dot goes
        // out, and the room keeps asking until the site answers again.
        if (unreachable(e)) {
          setOffline(true);
          timer = window.setTimeout(poll, RETRY_MS);
        } else {
          setError(e);
        }
      }
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [props.id]);

  const home = () => props.navigate('/');
  // The step the room stops on stays in the address, on the entry the room already has: a refresh, Back or a copied
  // link comes back to it.
  const keepStep = (step: number) => settle.after(() => window.history.replaceState(window.history.state, '',
    `${window.location.pathname}${searchWithStep(window.location.search, step)}${window.location.hash}`));
  const connected = !offline;
  function body(layout: CanvasLayout): JSX.Element {
    if (models !== null && tilesReady) {
      return <RoomView layout={layout} initialHover={null} models={models} initialStep={stepInSearch(window.location.search)} onStep={keepStep} onHome={home} branching={branching} />;
    } else if (models !== null) {
      return <RoomShell onHome={home} connected={connected} message={t.loading} />;
    } else if (error !== null) {
      return <RoomShell onHome={home} connected={connected} message={errorText(error)} detail={<BackHome label={t.backHome} onHome={home} />} />;
    } else if (status?.status === 'failed') {
      return <RoomShell onHome={home} connected={connected} message={playerErrorText(status.error as PlayerErrorCode)} detail={<BackHome label={t.backHome} onHome={home} />} />;
    } else if (status?.status === 'queued' || status?.status === 'running') {
      // One bar per phase: the wait's runs down, then the review's own fills from nothing in the same place.
      const message = status.status === 'queued' ? t.queued(status.ahead) : t.running;
      return <RoomShell onHome={home} connected={connected} message={message}
        detail={<ReviewProgress key={`${status.id}:${status.status}`} elapsed={status.elapsed} estimate={status.estimate}
          waiting={status.status === 'queued'} label={message} />} />;
    } else {
      return <RoomShell onHome={home} connected={connected} message={t.loading} />;
    }
  }
  return <><CanvasFrame portrait={REVIEW_PORTRAIT}>{body}</CanvasFrame><div className="review-check">{check.slot}</div></>;
}

function BackHome(props: { label: string; onHome: () => void }): JSX.Element {
  return <button type="button" className="action-btn" onClick={props.onHome}>{props.label}</button>;
}
