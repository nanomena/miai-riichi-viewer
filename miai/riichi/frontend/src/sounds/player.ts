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
import { readAsset } from '@miai/ui';
import { soundGain } from './levels.js';
import type { SoundHost } from './host.js';
import { SOUND_ACTIONS, type Cue, type SoundAction } from './trigger.js';
import { WOOD_SOUNDS, VOICES } from './voices.js';
import type { Library } from './packs.js';
import type { WoodSound } from './voices.js';

/** The seconds between two sounds of a sample. */
const SAMPLE_GAP = 0.15;
// A browser keeps a page silent until its first press or key, each of which may wake the audio.
const GESTURES = ['pointerdown', 'click', 'keydown'] as const;

/** Plays the table's sounds through one audio context: the player's own sound for a move where there is one, else
 *  the default. */
export class SoundPlayer {
  private context: AudioContext | null = null;
  private wood = new Map<WoodSound, AudioBuffer[]>();
  private takes = new Map<WoodSound, number>();
  private clips = new Map<string, Map<SoundAction, AudioBuffer>>();
  private selected = '';
  private seats: Record<number, string> = {};
  private loads = 0;

  constructor(private readonly files: SoundHost['takes']) {}

  private audio(): AudioContext {
    if (this.context === null) {
      this.context = new AudioContext();
      for (const gesture of GESTURES) window.addEventListener(gesture, this.wake, true);
    }
    this.wake();
    return this.context;
  }

  /** A browser that refuses is asked again at the next press or key. */
  private readonly wake = (): void => {
    if (this.context !== null && this.context.state !== 'running') this.context.resume().catch(() => undefined);
  };

  /** Decode the short built-in takes once per window, then only the packs used here. */
  async load(sounds: Library, seats: Record<number, string>): Promise<void> {
    const load = ++this.loads;
    const context = this.audio();
    const clips = new Map<string, Map<SoundAction, AudioBuffer>>();
    const decoded = new Map<Blob, Promise<AudioBuffer>>();
    const ids = new Set([sounds.selected, ...Object.values(seats)]);
    await Promise.all(sounds.packs.filter(pack => ids.has(pack.id)).map(async pack => {
      const buffers = new Map<SoundAction, AudioBuffer>();
      clips.set(pack.id, buffers);
      for (const action of SOUND_ACTIONS) {
        const file = pack.files[action];
        if (!file) continue;
        const data = decoded.get(file.data) ?? file.data.arrayBuffer().then(bytes => context.decodeAudioData(bytes));
        decoded.set(file.data, data);
        buffers.set(action, await data);
      }
    }));
    if (!this.wood.size) {
      const wood = new Map<WoodSound, AudioBuffer[]>();
      await Promise.all(WOOD_SOUNDS.map(async sound => {
        const takes = await Promise.all(this.files[sound].map(async file => context.decodeAudioData(await readAsset(file))));
        wood.set(sound, takes);
      }));
      if (load === this.loads) this.wood = wood;
    }
    if (load !== this.loads) return;
    this.clips = clips;
    this.selected = sounds.selected;
    this.seats = seats;
  }

  /** Plays a step's sounds, each at its time, and returns what takes back those not begun yet. A sound started on
   *  audio that has not run yet waits for it, and all that wait start together: one that cannot be heard as its move
   *  shows is left out. */
  play(cues: readonly Cue[], level: number): () => void {
    const context = this.audio();
    if (context.state !== 'running') return () => undefined;
    const from = context.currentTime;
    const sources = cues.map(cue => ({ at: from + cue.after / 1000, source: this.start(context, cue, level, from + cue.after / 1000) }));
    return () => {
      for (const { at, source } of sources) if (at > context.currentTime) source.stop();
    };
  }

  /** Plays the selected pack's sounds one after another, then calls `ended`; returns what stops them. */
  async sample(actions: readonly SoundAction[], level: number, ended: () => void): Promise<() => void> {
    const context = this.audio();
    await context.resume();
    let at = context.currentTime;
    const sources = actions.map(action => {
      const source = this.start(context, { action, seat: null, after: 0 }, level, at);
      at += source.buffer!.duration + SAMPLE_GAP;
      return source;
    });
    sources[sources.length - 1].addEventListener('ended', ended);
    return () => {
      sources[sources.length - 1].removeEventListener('ended', ended);
      for (const source of sources) source.stop();
    };
  }

  private start(context: AudioContext, { action, seat }: Cue, level: number, at: number): AudioBufferSourceNode {
    const out = context.createGain();
    out.gain.value = soundGain(level);
    out.connect(context.destination);
    const pack = seat === null ? this.selected : this.seats[seat] ?? this.selected;
    let clip = this.clips.get(pack)?.get(action);
    if (!clip) {
      const voice = VOICES[action];
      const takes = this.wood.get(voice)!;
      const index = this.takes.get(voice) ?? 0;
      clip = takes[index];
      this.takes.set(voice, (index + 1) % takes.length);
    }
    const source = context.createBufferSource();
    source.buffer = clip;
    source.connect(out);
    source.onended = () => out.disconnect();
    source.start(at);
    return source;
  }

  close(): void {
    this.loads++;
    for (const gesture of GESTURES) window.removeEventListener(gesture, this.wake, true);
    void this.context?.close();
    this.context = null;
  }
}
