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
import type { StoredSession } from '@miai/ui';
import type { FinishedReview, LiveView, ReviewStatus } from './generated/contract';
import { answer, database } from './storage.js';

const transact = database('miai-riichi', 1, ['reviews', 'tables'], db => {
  db.createObjectStore('reviews');
  db.createObjectStore('tables');
});

/** Every completed review has a permanent ID, including each of its comparisons. Keep the whole result together.
 * A denied or full store must not prevent the player reading an answer. */
export async function readReview(protocol: string, id: string, fetchStatus: () => Promise<ReviewStatus>): Promise<ReviewStatus> {
  const key = [protocol, id];
  const saved = await transact('readonly', tx => answer<FinishedReview | undefined>(tx.objectStore('reviews').get(key)))
    .catch(() => undefined);
  if (saved) return saved;
  const status = await fetchStatus();
  if (status.status === 'done') {
    await transact('readwrite', tx => answer(tx.objectStore('reviews').put(status, key))).catch(() => undefined);
  }
  return status;
}

interface Table {
  protocol: string;
  owner: ArrayBuffer;
  revision: number;
  view: LiveView;
}

/** A room code can be reused. Bind its last view to the seat without copying the token into the archive. */
export function tableMemory(protocol: string, code: string, session: StoredSession) {
  const owner = crypto.subtle.digest('SHA-256', new TextEncoder().encode(session.token));
  const belongs = (saved: Table, identity: ArrayBuffer) => saved.protocol === protocol
    && String(saved.view.seat) === session.seat && indexedDB.cmp(saved.owner, identity) === 0;
  return {
    async read(): Promise<LiveView | null> {
      try {
        const identity = await owner;
        const saved = await transact('readonly', tx => answer<Table | undefined>(tx.objectStore('tables').get(code)));
        return saved && belongs(saved, identity) ? saved.view : null;
      } catch {
        return null;
      }
    },
    async keep(revision: number, view: LiveView): Promise<void> {
      const identity = await owner;
      await transact('readwrite', async tx => {
        const tables = tx.objectStore('tables');
        const previous = await answer<Table | undefined>(tables.get(code));
        if (previous && belongs(previous, identity) && previous.revision > revision) return;
        tables.put({ protocol, owner: identity, revision, view }, code);
      });
    },
  };
}

export async function forgetTable(code: string): Promise<void> {
  await transact('readwrite', tx => answer(tx.objectStore('tables').delete(code)));
}
