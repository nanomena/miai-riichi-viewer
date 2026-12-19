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

// How long a page stands on a place before its address follows it. Browsers keep every address a page takes in their
// history, replaceState included, and Safari refuses more than 100 replaceState calls in 10 seconds (30 on older
// iPhones), so an address is written where the visitor stops (as Lichess does), not at every step on the way.
export const SETTLE_MS = 750;

export interface Settle {
  /** Runs `work` once no other call has followed for SETTLE_MS and the page is still at the address it was at when
   *  asked; the call it follows is dropped. */
  after: (work: () => void) => void;
  /** Drops the call still waiting. */
  cancel: () => void;
}

/** A page's wait for its place to settle before the address follows, dropped when the page goes. */
export function useSettle(): Settle {
  const timer = React.useRef(0);
  const settle = React.useMemo<Settle>(() => ({
    after: work => {
      window.clearTimeout(timer.current);
      const asked = window.location.href;
      timer.current = window.setTimeout(() => {
        if (window.location.href === asked) work();
      }, SETTLE_MS);
    },
    cancel: () => window.clearTimeout(timer.current),
  }), []);
  React.useEffect(() => settle.cancel, [settle]);
  return settle;
}
