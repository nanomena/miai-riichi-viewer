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
export * from './design';
export { HomeFooter, type HomeFooterProps } from './HomeFooter';
export { useErrorText, usePlayerErrorText } from './errorText';
export { isUnread, unread } from './unread';
export type { Unread } from './unread';
export { PageRoot } from './PageRoot';
export { mountPage } from './mountPage';
export { reportProblem } from './problems';
export type { PageProblem, PageProblemKind } from './problems';
export { PanelBoundary, Unavailable } from './unavailable';
export { Router, matchRoute, navigate, pageAt } from './router';
export type { Route, RouteTable } from './router';
export { cardGameRoutes } from './cardGameRoutes';
export type { CardGamePages } from './cardGameRoutes';
export { useHandReplay } from './handReplay';
export type { HandReplay, RecordedHand, ReplayControl, ReplayTableKey } from './handReplay';
export {
  PlayingCard,
  HandCell,
  SUIT_GLYPH,
  RED_SUITS,
  suitGlyph,
  isRedSuit,
} from './cards';
export type { Suit, PlayingCardProps, HandCellProps } from './cards';
export { HandCard, HeldHand, faceOrder } from './heldHand';
export type { CardOrder } from './heldHand';
export { HandSortToggle, useHandDrag, useHeldHand } from './heldHandUi';
export type {
  HandDrag,
  HandDragOptions,
  HandSortToggleProps,
  HeldHandOptions,
  HeldHandView,
} from './heldHandUi';
export { useRoomConnection, useTableShown } from './roomConnection';
export type { RoomConnection, RoomConnectionOptions, RoomLink, RoomMessage } from './roomConnection';
export { usePendingAction } from './pendingAction';
export type { PendingActionState } from './pendingAction';
export { BOT_NAME } from './bot';
export {
  createApi,
  getProtocolIdentity,
  readAsset,
  readPublicJson,
  createSessionStore,
  fetchHealth,
  FATAL_SOCKET_ERROR_CODES,
  PLAYER_ERROR_CODES,
  ServerError,
} from './api';
export type {
  RequestHeaders,
  RouteOptions,
  RouteShape,
  FatalSocketErrorCode,
  HealthPayload,
  MoveRefusal,
  PlayerErrorCode,
  SharedServerMessage,
  SocketRefusal,
  StoredSession,
  SessionStore,
} from './api';
export { StatsDashboard } from './dashboard/statsDashboard';
export type { StatsDashboardProps } from './dashboard/statsDashboard';
export {
  DashboardHeader,
  DashboardSection,
  KpiGrid,
  Kpi,
  ChartGrid,
  ChartCard,
  PanelGrid,
  Panel,
  Segmented,
} from './dashboard/layout';
export {
  LineSeriesChart,
  EdgeDistributionChart,
  CountBarChart,
  TimeBarChart,
  PairedShareChart,
} from './dashboard/charts';
export { Readout, Ledger, ShareBar, VersusTile, VersusGrid, MeterRows } from './dashboard/readouts';
export type { MeterTone } from './dashboard/readouts';
export { MirrorRows, LeadBar } from './dashboard/mirror';
export { Donut, Donuts, SeriesLegend, SpanTotal } from './dashboard/rings';
export { TooltipBox } from './dashboard/chartParts';
export { MIAI_COLOR, PLAYER_COLOR } from './dashboard/colors';
export { fmtInt, fmtPct, fmtSigned, fmtNumber } from './dashboard/figures';
export type { MirrorRow, TimeBucket } from './dashboard/figures';
export type {
  StatsPayload,
  ModeBlock,
  MeanCi,
  StatsQuery,
  SeriesPoint,
  SystemSnapshot,
  LatencySnapshot,
} from './dashboard/payload';
export { signedBands, trimEmptyTails } from './statsBands';
export type { Band } from './statsBands';
export { chromeStrings } from './strings';
export type { ChromeStrings } from './strings';
export { frontmatterDate, latestChangelogDate, parseFrontmatter } from './frontmatter';
export { MarkdownBody, MarkdownPage, markdownDocuments } from './markdown';
export type { DocumentText, MarkdownBlocks, MarkdownBodyProps, MarkdownDocuments, MarkdownPageProps } from './markdown';
