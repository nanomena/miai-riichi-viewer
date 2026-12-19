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
// The human check's proof of work, for when Cloudflare's check does not come: a time lock (Rivest, Shamir and Wagner).
// The page makes its own puzzle from the server's clock and a random nonce, x = SHA-512 of them stretched to the
// modulus, and squares it `steps` times in a row: y = x^(2^steps) mod N. Each squaring needs the one before, so more
// cores do not help. The server, which knows N's factors, checks y with one exponentiation and takes each nonce once.

import type { HumanCheck } from './generated/contract.js';

export type ProofParameters = NonNullable<HumanCheck['proof_of_work']>;

const DOMAIN = 'miai-pow-v1';

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** x for one puzzle: four SHA-512 blocks of the seed, read as one big-endian number, modulo N. */
export async function proofInput(modulus: string, ts: number, nonce: string, note: string): Promise<bigint> {
  const seed = `${DOMAIN}|${modulus}|${ts}|${nonce}|${note}`;
  const blocks = await Promise.all([0, 1, 2, 3].map(i => crypto.subtle.digest('SHA-512', new TextEncoder().encode(`${seed}|${i}`))));
  return BigInt('0x' + blocks.map(hex).join('')) % BigInt('0x' + modulus);
}

/** x^(2^steps) mod n for an odd n, one squaring after another, in Montgomery form so no step divides. */
export function squareRepeatedly(x: bigint, n: bigint, steps: number): bigint {
  const bits = BigInt(n.toString(2).length);
  const mask = (1n << bits) - 1n;
  // n' = -n^-1 mod 2^bits, by Newton's iteration (each round doubles the correct low bits).
  let inverse = 1n;
  for (let known = 1n; known < bits; known *= 2n) inverse = (inverse * (2n - n * inverse)) & mask;
  const nPrime = ((1n << bits) - inverse) & mask;
  const reduce = (t: bigint): bigint => {
    const u = (t + (((t & mask) * nPrime) & mask) * n) >> bits;
    return u >= n ? u - n : u;
  };
  let y = (x << bits) % n;
  for (let i = 0; i < steps; i++) y = reduce(y * y);
  return reduce(y);
}

/** The X-Proof-Of-Work header's value. */
export function proofHeader(steps: number, ts: number, nonce: string, note: string, y: bigint): string {
  return `v1.${steps}.${ts}.${nonce}.${note}.${y.toString(16)}`;
}

/** A fresh nonce: 16 bytes from `fill` (the browser's random source, in production) in lowercase hex. */
export function proofNonce(fill: (bytes: Uint8Array) => Uint8Array): string {
  return hex(fill(new Uint8Array(16)));
}

export interface Solving {
  proof: Promise<string>;
  cancel: () => void;
}

/** Solves one puzzle in a worker. `clock` is the server's clock as the page knows it (`now` corrected by the time the
 *  parameters arrived); `note` is the page note Turnstile would carry as cData. */
export function solveProof(parameters: ProofParameters, clock: () => number, note: string): Solving {
  const worker = new Worker(new URL('./proofWorker.ts', import.meta.url), { type: 'module' });
  let stop: (error: Error) => void = () => {};
  // The worker's y, or why there is none: it stopped, or the puzzle was cancelled (also before x is ready).
  const answer = new Promise<string>((resolve, reject) => {
    stop = reject;
    worker.onmessage = ({ data }: MessageEvent<string>) => resolve(data);
    worker.onerror = () => reject(new Error('The proof of work stopped.'));
  });
  answer.catch(() => {});
  const ts = Math.round(clock());
  const nonce = proofNonce(bytes => crypto.getRandomValues(bytes));
  const proof = proofInput(parameters.modulus, ts, nonce, note)
    .then(x => {
      worker.postMessage({ x: x.toString(16), modulus: parameters.modulus, steps: parameters.steps });
      return answer;
    })
    .then(y => proofHeader(parameters.steps, ts, nonce, note, BigInt('0x' + y)));
  proof.finally(() => worker.terminate()).catch(() => {});
  return {
    proof,
    cancel: () => {
      worker.terminate();
      stop(new Error('The proof of work was cancelled.'));
    },
  };
}
