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
import { desktop } from '../desktop';
import type { LibraryEntry, LibraryImport } from '../library';
import { LibraryView, NO_FILTERS, type LibraryFilters } from './LibraryView';

/** Opens a game of the library on the review home: the home reads which one from its history entry, so the log never
 *  enters the address and Back and Forward return to it. */
export function openGame(navigate: (path: string) => void, { id }: LibraryEntry): void {
  navigate('/');
  window.history.replaceState({ libraryGame: { id } }, '');
}

/** What the list's history entry keeps, so Back finds the list as it was left. */
interface LibraryState { filters: LibraryFilters; page: number; scroll: number }

/** The desktop app's game library: its games newest first, narrowed by a player's name and the days kept between, a
 *  page at a time; a game opens on the review home, where its seat and mode are
 *  chosen. */
export default function Library(props: { navigate: (path: string) => void }): JSX.Element {
  // The router opens the page on an entry of its own ({}), which keeps neither until the list is used.
  const [kept, setKept] = React.useState<LibraryState>(() => {
    const state = window.history.state as Partial<LibraryState> | null;
    return { filters: state?.filters ?? NO_FILTERS, page: state?.page ?? 0, scroll: state?.scroll ?? 0 };
  });
  const [games, setGames] = React.useState<LibraryEntry[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [result, setResult] = React.useState<LibraryImport | 'failed' | null>(null);
  async function importGames() {
    setImporting(true);
    try {
      const batch = await desktop!.importGames();
      if (batch === null) return;
      try {
        setGames(await desktop!.library());
        setFailed(false);
      } catch {
        setFailed(true);
      }
      setResult(batch);
    } catch {
      setResult('failed');
    } finally {
      setImporting(false);
    }
  }
  React.useEffect(() => {
    let live = true;
    desktop!.library().then(read => { if (live) setGames(read); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const keep = (next: LibraryState) => {
    setKept(next);
    window.history.replaceState(next, '');
  };
  return (
    <LibraryView games={games} failed={failed} filters={kept.filters} page={kept.page} scroll={kept.scroll} navigate={props.navigate}
      importing={importing} result={result} onImport={importGames}
      onFilters={filters => keep({ filters, page: 0, scroll: 0 })}
      onPage={page => keep({ ...kept, page, scroll: 0 })}
      onOpen={(game, scroll) => { keep({ ...kept, scroll }); openGame(props.navigate, game); }} />
  );
}
