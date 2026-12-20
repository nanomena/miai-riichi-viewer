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
import { lazyComponent, navigate, Router, useDocumentTitle, useStrings, type RouteTable } from '@miai/ui';
import Branch from './pages/Branch';
import type { BranchKind } from './pages/Branch';
import type { Belief } from './review/review';
import LiveRoom from './pages/LiveRoom';
import Room from './pages/Room';
import { TileShelf } from './board/Tile';
import { strings } from './i18n';
import { desktop } from './desktop';
import { RequestCheckProvider, type UseRequestCheck } from './requestCheck';
import { Viewer } from './Viewer';

// The editor, a room of its own.
const Editor = lazyComponent(() => import('./pages/Editor'));
// The desktop app's settings, a page only its windows have.
const Settings = lazyComponent(() => import('./pages/Settings'));
// The desktop app's game library, also only in its windows.
const Library = lazyComponent(() => import('./pages/Library'));

/** What each host supplies: its home page, and the check its pages' costly requests pass. */
export interface Host {
  /** The home page, on its review tab at `/` and its play tab at `/play`. */
  Home: (props: { navigate: (path: string) => void; tab: 'play' | 'review' }) => JSX.Element;
  useRequestCheck: UseRequestCheck;
}

const viewerRoutes = (Home: Host['Home']): RouteTable => ({
  routes: [
    { pattern: '/e', path: /^\/e\/?$/, lazy: true, page: () => <Editor navigate={navigate} /> },
    ...(desktop ? [
      { pattern: '/settings', path: /^\/settings\/?$/, lazy: true, page: () => <Settings navigate={navigate} /> },
      { pattern: '/library', path: /^\/library\/?$/, lazy: true, page: () => <Library navigate={navigate} /> },
    ] : []),
    // A room per review: a simulation's opens fresh, not on the review it came from.
    { pattern: '/r/:review', path: /^\/r\/([0-9a-f]{20})\/?$/, lazy: false, page: ([id]) => <Room key={id} id={id} navigate={navigate} /> },
    // A review's frame played on, at its own address from the first moment: `at` of the game's events have happened,
    // and the draws after it follow the belief named last.
    {
      pattern: '/r/:review/:kind/:at/:belief',
      path: /^\/r\/([0-9a-f]{20})\/(simulate|take-over)\/(\d+)\/(recorded-draws|recorded-wall)\/?$/,
      lazy: false,
      page: ([review, kind, at, belief], path) => (
        <Branch key={path} review={review} kind={kind as BranchKind} at={Number(at)} belief={belief as Belief} navigate={navigate} />
      ),
    },
    // A table per code, as a room per review.
    {
      pattern: '/p/:code',
      path: /^\/p\/([A-Z0-9]{6})\/?$/,
      lazy: false,
      page: ([code]) => <LiveRoom key={code} code={code} navigate={navigate} />,
    },
    { pattern: '/play', path: /^\/play\/?$/, lazy: false, page: () => <Home navigate={navigate} tab="play" /> },
  ],
  fallback: () => <Home navigate={navigate} tab="review" />,
});

/** Each host supplies its own pages before the shared player routes. */
export function createViewerApp(pages: RouteTable['routes'], host: Host) {
  const shared = viewerRoutes(host.Home);
  const table = { routes: [...pages, ...shared.routes], fallback: shared.fallback };
  return function App(): JSX.Element {
    useDocumentTitle(useStrings(strings).documentTitle);
    const page = <><Router table={table} /><TileShelf /></>;
    return (
      <RequestCheckProvider value={host.useRequestCheck}>
        {desktop ? <Viewer>{page}</Viewer> : page}
      </RequestCheckProvider>
    );
  };
}
