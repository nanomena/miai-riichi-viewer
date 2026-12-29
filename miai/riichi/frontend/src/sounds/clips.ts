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
import { readLevel } from './levels.js';
import { BUILT_IN, seatPacks, WOOD } from './packs.js';
import type { Library, Pack } from './packs.js';

const LEVEL_KEY = 'miai.sounds.volume';
const DATABASE = 'miai-sounds';
const CHANNEL = 'miai-sounds';
const STORES = ['packs', 'settings', 'tables'];

// An app's web view may give the page no storage (`localStorage` is null) or refuse writes: there is then no
// level, and one set lasts as long as the page.
let unkept: number | null = null;
const levelListeners = new Set<() => void>();

/** The player's own volume, or null until they set one. */
export function storedLevel(): number | null {
  if (unkept !== null) return unkept;
  try {
    return readLevel(localStorage.getItem(LEVEL_KEY));
  } catch {
    return null;
  }
}

export function storeLevel(level: number): void {
  try {
    localStorage.setItem(LEVEL_KEY, String(level));
    unkept = null;
  } catch {
    unkept = level;
  }
  for (const listener of levelListeners) listener();
}

/** Hears a volume set in this page or in another of this browser's. */
export function onLevelChanged(listener: () => void): () => void {
  levelListeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    levelListeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function answer<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const opening = indexedDB.open(DATABASE, 2);
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore('packs', { keyPath: 'id' });
    db.createObjectStore('settings');
    db.createObjectStore('tables');
  };
  const database = await answer(opening);
  try {
    const tx = database.transaction(STORES, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    const [result] = await Promise.all([run(tx), done]);
    return result;
  } finally {
    database.close();
  }
}

export function readSounds(): Promise<Library> {
  return transact('readonly', async tx => {
    const [packs, selected, computers] = await Promise.all([
      answer<Pack[]>(tx.objectStore('packs').getAll()),
      answer(tx.objectStore('settings').get('selected')),
      computerPacks(tx.objectStore('settings')),
    ]);
    packs.unshift(BUILT_IN);
    return { packs, selected: selected ?? WOOD, computers };
  });
}

async function change(run: (tx: IDBTransaction) => void | Promise<void>): Promise<void> {
  await transact('readwrite', async tx => run(tx));
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage('changed');
  channel.close();
}

/** Commit the whole decoded manifest together. Who plays it is chosen in the list. */
export function importPacks(packs: Pack[]): Promise<void> {
  return change(tx => {
    for (const pack of packs) tx.objectStore('packs').add(pack);
  });
}

export function renamePack(id: string, name: string): Promise<void> {
  return change(async tx => {
    const packs = tx.objectStore('packs');
    const pack = await answer<Pack | undefined>(packs.get(id));
    if (pack) packs.put({ ...pack, name });
  });
}

export function selectPack(id: string): Promise<void> {
  return change(tx => { tx.objectStore('settings').put(id, 'selected'); });
}

async function computerPacks(settings: IDBObjectStore): Promise<string[]> {
  return (await answer<string[] | undefined>(settings.get('computers'))) ?? [WOOD];
}

async function updateComputerPack(settings: IDBObjectStore, id: string, included: boolean): Promise<void> {
  const ids = new Set(await computerPacks(settings));
  if (included) ids.add(id);
  else ids.delete(id);
  settings.put([...ids], 'computers');
}

export function setComputerPack(id: string, included: boolean): Promise<void> {
  return change(tx => updateComputerPack(tx.objectStore('settings'), id, included));
}

export function removePack(id: string): Promise<void> {
  return change(async tx => {
    const settings = tx.objectStore('settings');
    const selected = await answer(settings.get('selected'));
    tx.objectStore('packs').delete(id);
    await updateComputerPack(settings, id, false);
    if (id === selected) settings.put(WOOD, 'selected');
  });
}

/** A table code owns one draw from each choice of computer packs, including when two windows open the same table
 *  together: a pack added at the table is drawn from at once. */
export function tablePacks(code: string, bots: number[], library: Library): Promise<Record<number, string>> {
  return transact('readwrite', async tx => {
    const store = tx.objectStore('tables');
    const key = [code, ...(library.computers.length ? library.computers : [library.selected])];
    const existing = await answer(store.get(key));
    if (existing) return existing;
    const seats = seatPacks(library, bots, Math.random);
    store.add(seats, key);
    return seats;
  });
}

export function onSoundsChanged(listener: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => listener();
  return () => channel.close();
}
