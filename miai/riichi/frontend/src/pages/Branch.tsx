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
import { CanvasFrame, useErrorText, useStrings } from '@miai/ui';
import { simulateReview, takeOverReview, unreachable } from '../api';
import type { Belief } from '../review/review';
import { useRequestCheck } from '../requestCheck';
import { leaveTables, liveSessions } from './LiveRoom';
import { strings } from '../i18n';
import { REVIEW_PORTRAIT } from '../review/roomLayout';
import { RoomShell } from '../review/RoomView';

/** What a review's frame is played on as: Miai at every seat, or the player at the review's seat. */
export type BranchKind = 'simulate' | 'take-over';

interface BranchProps {
  review: string;
  kind: BranchKind;
  /** The point played on from: that many of the game's events have happened. */
  at: number;
  belief: Belief;
  navigate: (path: string) => void;
}

/** The page a review's Simulate or Take over opens in its new tab, at an address of its own from the first moment: it
 *  runs the host's check (its box opens under the message), asks the server for the branch, and replaces itself with
 *  the simulation's review or the table, so Back never comes here. A refusal stays on this page. */
export default function Branch(props: BranchProps): JSX.Element {
  const t = useStrings(strings);
  const errorText = useErrorText();
  const check = useRequestCheck();
  const [error, setError] = React.useState<unknown>(null);
  const { review, kind, at, belief } = props;

  React.useEffect(() => {
    if (!check.ready) return;
    const request = new AbortController();
    void (async () => {
      try {
        if (kind === 'simulate') {
          window.location.replace(`/r/${(await simulateReview(review, at, belief, check.headers, request.signal)).id}`);
        } else {
          await leaveTables();
          const room = await takeOverReview(review, at, belief, check.headers, request.signal);
          // The seat's key is kept where the table's page reads it, this origin's storage, before going there.
          liveSessions.persist(room.room_id, { seat: String(room.your_seat), token: room.your_token });
          window.location.replace(`/p/${room.room_id}`);
        }
      } catch (e) {
        if (!request.signal.aborted) setError(e);
      }
    })();
    return () => request.abort();
  }, [check.ready, check.headers, review, kind, at, belief]);

  const home = () => props.navigate('/');
  const waiting = kind === 'simulate' ? t.sending : t.starting;
  return (
    <CanvasFrame portrait={REVIEW_PORTRAIT}>
      <RoomShell onHome={home} connected={error === null || !unreachable(error)} message={error === null ? waiting : errorText(error)}
        detail={error === null
          ? <div className="branch-check">{check.slot}</div>
          : <button type="button" className="action-btn" onClick={home}>{t.backHome}</button>} />
    </CanvasFrame>
  );
}
