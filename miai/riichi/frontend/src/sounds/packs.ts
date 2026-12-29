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
import type { SoundAction } from './trigger.js';

export const WOOD = '';
export type Voice = 'male' | 'female' | 'single';
export interface SoundFile { name: string; data: Blob }
export type Files = Partial<Record<SoundAction, SoundFile>>;
export interface Pack {
  id: string;
  name: string;
  voice: Voice;
  files: Files;
}
export const BUILT_IN: Pack = { id: WOOD, name: '', voice: 'single', files: {} };

export interface Library {
  packs: Pack[];
  selected: string;
  computers: string[];
}

/** Draw in rounds without replacement. Each full round assigns every chosen pack once.
 *  Randomizing the seats also gives each bot the same chance of a repeated pack. */
export function seatPacks(library: Library, bots: number[], draw: () => number): Record<number, string> {
  const pool = library.computers.length ? library.computers : [library.selected];
  if (pool.length === 1) return Object.fromEntries(bots.map(seat => [seat, pool[0]]));
  const seats: Record<number, string> = {};
  const waiting = [...bots];
  const available: string[] = [];
  while (waiting.length) {
    if (!available.length) available.push(...pool);
    const [seat] = waiting.splice(Math.floor(draw() * waiting.length), 1);
    const [pack] = available.splice(Math.floor(draw() * available.length), 1);
    seats[seat] = pack;
  }
  return seats;
}
