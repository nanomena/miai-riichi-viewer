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
import { HomeHeader, StepIcon, useLanguage, useStrings } from '@miai/ui';
import { reviewerLabels } from '../reviewerLabels';
import type { LibraryEntry, LibraryImport } from '../library';
import { finalOrder } from '../board/seats';
import { SettingsTable } from '../settingsTable';
import './library.css';

/** What the list is narrowed to: a piece of a player's name, and the days the game was kept between (`from` to `to`,
 *  local `YYYY-MM-DD`, both days in, empty open). */
export interface LibraryFilters {
  query: string;
  from: string;
  to: string;
}

export const NO_FILTERS: LibraryFilters = { query: '', from: '', to: '' };

/** Games a page of the list holds. */
export const PAGE = 50;

/** The start of a local day named `YYYY-MM-DD`, `after` days on. */
function dayStart(day: string, after: number): number {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date + after).getTime();
}

/** A game as the list shows it: its seats in the order it ended them (by the log's seats when the log does not say),
 *  and those whose name holds the name searched for, none when no name is. */
export interface ShownGame { game: LibraryEntry; order: number[]; picked: Set<number> }

/** The games the filters keep, newest first as the app gave them. */
export function shownGames(games: readonly LibraryEntry[], filters: LibraryFilters): ShownGame[] {
  const needle = filters.query.trim().toLocaleLowerCase();
  const shown: ShownGame[] = [];
  const from = filters.from === '' ? -Infinity : dayStart(filters.from, 0);
  const until = filters.to === '' ? Infinity : dayStart(filters.to, 1);
  for (const game of games) {
    if (game.savedAt < from || game.savedAt >= until) continue;
    const order = game.scores === null ? game.names.map((_, seat) => seat) : finalOrder(game.scores, []);
    const picked = new Set(order.filter(seat => needle !== '' && game.names[seat].toLocaleLowerCase().includes(needle)));
    if (needle !== '' && picked.size === 0) continue;
    shown.push({ game, order, picked });
  }
  return shown;
}

function ImportResult({ result }: { result: LibraryImport | 'failed' }): JSX.Element {
  const t = useStrings(reviewerLabels);
  if (result === 'failed') return <span className="library-failure">{t.libraryImportFailed}</span>;
  const { added, duplicates, failed } = result;
  const counts = <>
    <span>{t.libraryAdded(added)}</span>{' '}
    <span>{t.libraryDuplicates(duplicates)}</span>{' '}
    <span className={failed.length ? 'library-failure' : undefined}>{t.libraryFailures(failed.length)}</span>
  </>;
  if (!failed.length) return counts;
  return (
    <details>
      <summary>{counts}</summary>
      <div>{t.libraryCheckFiles}</div>
      {failed.map((name, i) => <div key={i}><bdi>{name}</bdi></div>)}
    </details>
  );
}

/** The library as the page shows it, from what the app read (null until it has, or when it could not): the filters
 *  on one line, the pager above the list, and the list of the page's games in the shared list box, five rows in
 *  view, each game one row that opens it. `scroll` is where the list was left, for coming back to it. */
export function LibraryView(props: {
  games: LibraryEntry[] | null;
  failed: boolean;
  importing: boolean;
  result: LibraryImport | 'failed' | null;
  onImport: () => void;
  filters: LibraryFilters;
  page: number;
  scroll: number;
  onFilters: (filters: LibraryFilters) => void;
  onPage: (page: number) => void;
  onOpen: (game: LibraryEntry, scroll: number) => void;
  navigate: (path: string) => void;
}): JSX.Element {
  const t = useStrings(reviewerLabels);
  const { language } = useLanguage();
  const day = new Intl.DateTimeFormat(language, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const clock = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const { filters, result, importing } = props;
  const set = (change: Partial<LibraryFilters>) => props.onFilters({ ...filters, ...change });
  const shown = props.games === null ? null : shownGames(props.games, filters);
  const pages = shown === null ? 0 : Math.ceil(shown.length / PAGE);
  const picking = filters.query.trim() !== '';
  const note = props.failed ? t.libraryReadFailed : shown === null ? ''
    : shown.length === 0 ? (props.games!.length === 0 ? t.libraryEmpty : t.libraryNoMatch) : null;
  const body = React.useRef<HTMLDivElement>(null);
  // Back from a game finds the list where it was left; another page or filter starts at its top.
  React.useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = props.scroll;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Once per list shown: the scroll it was left at.
  }, [shown !== null]);
  return (
    <div className="page page-home page-library">
      <nav className="markdown-back">
        <a href="/" onClick={e => { e.preventDefault(); props.navigate('/'); }}>← {t.brand}</a>
      </nav>
      <div className="riichi-home-heading">
        <HomeHeader title={t.library} />
        <button type="button" className="secondary-button" onClick={props.onImport} disabled={importing || (shown === null && !props.failed)}>
          {importing ? t.libraryImporting : t.libraryImport}
        </button>
      </div>
      <section className="card-panel">
        <div className="library-filters">
          <label className="field">
            <span>{t.librarySearch}</span>
            <input type="search" spellCheck={false} value={filters.query} onChange={e => set({ query: e.target.value })} />
          </label>
          <div className="field" role="group" aria-label={t.libraryTime}>
            <span aria-hidden="true">{t.libraryTime}</span>
            <div className="library-range">
              <input type="date" aria-label={t.libraryFrom} value={filters.from} max={filters.to || undefined}
                onChange={e => set({ from: e.target.value })} />
              <span aria-hidden="true">–</span>
              <input type="date" aria-label={t.libraryTo} value={filters.to} min={filters.from || undefined}
                onChange={e => set({ to: e.target.value })} />
            </div>
          </div>
        </div>
        <nav className="library-pager" aria-label={t.libraryPages}>
          <div className="library-count">
            <span>{shown === null ? '' : t.libraryCount(shown.length)}</span>
            <div className="library-result" role="status">
              {!importing && result && <ImportResult result={result} />}
            </div>
          </div>
          <button type="button" className="secondary-button" aria-label={t.libraryPrevious} disabled={props.page === 0 || !pages}
            onClick={() => props.onPage(props.page - 1)}><StepIcon kind="prev" /></button>
          <span className="library-page">{pages ? t.libraryPage(props.page + 1, pages) : ''}</span>
          <button type="button" className="secondary-button" aria-label={t.libraryNext} disabled={props.page + 1 >= pages}
            onClick={() => props.onPage(props.page + 1)}><StepIcon kind="next" /></button>
        </nav>
        <SettingsTable key={JSON.stringify([filters, props.page])} ref={body} rows={5} error={null}
          widths={['148px', null, null, null, null]}
          head={(
            <tr>
              <th scope="col">{t.libraryTime}</th>
              {[1, 2, 3, 4].map(n => <th key={n} scope="col">{t.place(n)}</th>)}
            </tr>
          )}>
          {note !== null ? (
            <tr><td colSpan={5} className={props.failed ? 'library-failure' : 'settings-table-quiet'} role={props.failed ? 'alert' : 'status'}>{note}</td></tr>
          ) : shown!.slice(props.page * PAGE, (props.page + 1) * PAGE).map(({ game, order, picked }) => (
            <tr key={game.id} className="library-entry">
              <td>
                <button type="button" className="library-game" onClick={() => props.onOpen(game, body.current?.scrollTop ?? 0)}
                  aria-label={[day.format(game.savedAt), clock.format(game.savedAt), ...order.map(seat => game.names[seat])].join(' ')}>
                  <time dateTime={new Date(game.savedAt).toISOString()}>{day.format(game.savedAt)} {clock.format(game.savedAt)}</time>
                </button>
              </td>
              {order.map(seat => (
                <td key={seat} className="library-seat" data-other={picking && !picked.has(seat) ? '' : undefined} title={game.names[seat]}>
                  <span className="library-seat-line">
                    <span className="library-name">{game.names[seat]}</span>
                    <span className="library-score">{game.scores?.[seat] ?? ''}</span>
                  </span>
                </td>
              ))}
              {order.length === 3 && <td />}
            </tr>
          ))}
        </SettingsTable>
      </section>
    </div>
  );
}
