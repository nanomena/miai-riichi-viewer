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
import type { SoundAction } from './sounds/trigger';
import type { BotMode } from './generated/contract';
import type { TenhouLog } from './review/review';
import type { LibraryEntry, LibraryImport } from './library';

/** The desktop app's bridge (local/preload.cjs), present only in its windows: what the settings page reads and the
 *  actions it asks the app for. Sizes are bytes. */
export interface DesktopSettings {
  /** Per size: the models the desktop offers, the integrated modes first, then the ones added. */
  comparisons: Record<3 | 4, Comparison[]>;
  /** Names the lists above; a local review or table request quotes it with the entry's index. */
  comparisonRevision: string;
  version: string;
  modelVersion: string;
  usage: Record<'models' | 'library' | 'profile' | 'logs' | 'cache', number | 'unavailable'>;
}

/** What a model can do: analyse a game (`review`), sit at a table (`play`). */
export type ModelRole = 'play' | 'review';
/** A MIAI Remote service: its address. */
export type BotAddress = { protocol: 'miai'; host: string; port: number };
export type BotSlot = { protocol: 'integrated' } | { protocol: 'mikiri'; model: string } | (BotAddress & { model: string });
/** One model of a size's list: the integrated engine in one mode, or a remote model (written in one fixed mode, its pt
 *  its own), with what it can do. Each analysis and each table picks from the list. */
export type Comparison = { label: string; mode: BotMode; slot: BotSlot; roles: ModelRole[] };

/** What an update is for: the app itself, or the models alone. */
export type UpdateKind = 'app' | 'models';
/** The app's updates: whether it checks and downloads on its own (off unless turned on; models never do), where the
 *  current check or download stands, and the offered version (never the installed one; empty while checking). `ready`
 *  is downloaded and applies when the app exits; `unavailable` is a build that cannot update (development). With both
 *  offered, the app comes first. */
export type UpdateState = {
  automatic: boolean;
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'failed' | 'unavailable';
  kind: UpdateKind;
  version: string;
  percent: number;
};

export interface DesktopBridge {
  languages: readonly string[];
  caption: { native: true; show: (visible: boolean) => void } | {
    native: false;
    minimize: () => void;
    toggleMaximize: () => void;
    onMaximized: (listener: (maximized: boolean) => void) => () => void;
  };
  updates: () => Promise<UpdateState>;
  autoUpdate: (enabled: boolean) => Promise<UpdateState>;
  checkUpdates: () => Promise<UpdateState>;
  downloadUpdate: (kind: UpdateKind) => Promise<UpdateState>;
  /** Every change of the state above as it happens; returns the unsubscribe. */
  onUpdates: (listener: (state: UpdateState) => void) => () => void;
  tenhouSounds: (source: { kind: 'link'; value: string } | { kind: 'file'; value: string; name: string }) => Promise<{
    name: string; audio: { name: string; bytes: ArrayBuffer }[]; variants: Partial<Record<SoundAction, number>>[];
  }>;
  /** The library's games, newest first. */
  library: () => Promise<LibraryEntry[]>;
  importGames: () => Promise<LibraryImport | null>;
  gameLog: (id: string) => Promise<TenhouLog>;
  /** Replaces the size's whole model list. */
  saveComparisons: (players: 3 | 4, items: Comparison[]) => Promise<void>;
  /** The models a service offers for the size, with what each can do, and how many it offers under a name it repeats;
   *  null when it cannot be reached. */
  probe: (players: 3 | 4, address: BotAddress) => Promise<{ models: { model: string; roles: ModelRole[] }[]; duplicates: number } | null>;
  cancelProbe: (players: 3 | 4) => void;
  /** Read the model lists without measuring the profile, saved games and browser cache. */
  models: () => Promise<Pick<DesktopSettings, 'comparisons' | 'comparisonRevision'>>;
  settings: () => Promise<DesktopSettings>;
  /** Opens the data folder in the system's file manager; resolves to its error message, empty when it opened. */
  openData: () => Promise<string>;
  /** Clears the browser's HTTP cache; resolves to the cache's size after. */
  clearCache: () => Promise<number>;
}

export const desktop = (window as Window & { miaiDesktop?: DesktopBridge }).miaiDesktop;

/** A size as the settings page writes it: bytes to gigabytes, one decimal from megabytes up. */
export function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  let value = bytes;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit < 2 ? `${Math.round(value)} ${units[unit]}` : `${value.toFixed(1)} ${units[unit]}`;
}
