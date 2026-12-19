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
import { ServerError } from '@miai/ui';
import { getHumanCheck } from './api';
import type { HumanCheck as Services } from './generated/contract';
import { browserNote } from './clientNote';
import { solveProof, type ProofParameters, type Solving } from './proofOfWork';

// The human check, when the server asks for it (GET /api/human-check names the site key and the proof of work's
// parameters). Each protected request (a link read, a review, an editor analysis, a simulation) spends either one fresh
// Cloudflare Turnstile token or one proof of work (./proofOfWork.ts); the server takes either. Turnstile comes first: the
// page passes its check ahead of the request, as soon as the widget is made and again each time a token is spent or
// expires, so a request usually goes out at once. Most visitors pass unseen; when Cloudflare wants a click, its box opens
// only once a request waits for the token, centred under the button, over the page, and closes once passed. A request
// that has waited PROOF_AFTER_MS without a token starts the proof of work too, and so does one whose check cannot pass
// unattended: Turnstile's script did not load, its check failed or timed out, or Cloudflare wants a click. Whichever
// passes first goes with the request and the other is dropped (an open box closes; a token that passes later is kept
// for the next request). Setting up (the site key and parameters, then Turnstile's script) can fail like any request: a
// failed setup is not kept, and the next request sets the widget up again.
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

// How long a request waits for Turnstile's token before it starts the proof of work as well.
const PROOF_AFTER_MS = 1000;

interface Turnstile {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widget: string): void;
  execute(widget: string): void;
  remove(widget: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

// The script, shared by every widget of the page. A load that fails is not kept: the next setup asks for it again.
let loading: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      loading = null;
      script.remove();
      reject(failed());
    };
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : fail());
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loading;
}

function failed(): ServerError {
  return new ServerError('human_check_failed', 'The human check did not pass.', 403, true);
}

/** The request a check runs for. */
interface Waiting {
  resolve: (token: string) => void;
  failed: () => void; // the check failed or timed out
  stuck: () => void; // the check waits for a click
}

interface Widget {
  turnstile: Turnstile;
  id: string;
  live: boolean; // the page still shows it
  token: string | null; // a passed check no request has spent yet
  running: boolean; // a check is under way
  interactive: boolean; // the check under way waits for a click
  waiting: Waiting | null;
  closing: number | null; // the timer that closes the box and starts the next check after a click
}

/** Starts the next check (execution: 'execute'). Every caller starts one only where no check is under way, no token
 *  is kept and no box is closing. */
function startCheck(w: Widget): void {
  w.running = true;
  w.interactive = false;
  w.turnstile.execute(w.id);
}

// How long a passed check stays open, so the visitor sees Cloudflare's tick before the box closes.
const SHOWN_PASSED_MS = 700;

/** What a protected request is checked with: the proof of work's parameters, the server's clock as the page knows it,
 *  and Turnstile's widget, which fails when Turnstile's script does not load. */
interface Check {
  proof: ProofParameters;
  clock: () => number;
  widget: Promise<Widget>;
}

/** One configuration request supplies both the site's capabilities and its check. */
interface Setup {
  services: Promise<Services>;
  check: Promise<Check | null>;
}

export interface HumanCheck {
  services: Services | null;
  configuration: () => Promise<Services>;
  /** The header a protected request carries: a fresh token (the one passed ahead when there is one) or a proof of
   *  work, or nothing when the server asks for no check. */
  headers: () => Promise<Record<string, string>>;
  /** Where Turnstile draws itself: under the link button, open only while Cloudflare wants a click. */
  slot: JSX.Element;
  /** Whether the slot is on the page: from then on `headers` waits for its check. A request sent before it would go
   *  out unchecked, so a page that asks as soon as it opens waits for this. */
  ready: boolean;
}

export function useHumanCheck(): HumanCheck {
  // The box Turnstile draws in. A page may show its slot only later (the review room, once its review has loaded):
  // the widget is made when the box is there, not when the page first renders.
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
  const [services, setServices] = React.useState<Services | null>(null);
  const [asking, setAsking] = React.useState(false);
  // Null until the box is on the page.
  const setup = React.useRef<(() => Setup) | null>(null);
  // Drops the request still waiting for its check: it is refused, and its proof of work stops.
  const pending = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    if (container === null) return undefined;
    let live = true;
    let made: Widget | null = null;
    const makeWidget = async (siteKey: string): Promise<Widget> => {
      const turnstile = await loadTurnstile();
      if (!live) throw failed();
      const w: Widget = { turnstile, id: '', live: true, token: null, running: false, interactive: false, waiting: null, closing: null };
      // A check that ends: its token goes to the request waiting for it, else it is kept for the next one. A box that
      // was open shows its tick before it closes; then the widget is reset and the next check starts.
      const ended = (token: string | null) => {
        const waiting = w.waiting;
        const shown = w.interactive && waiting !== null;
        w.waiting = null;
        w.running = false;
        w.interactive = false;
        if (waiting === null && token !== null) { w.token = token; return; }
        if (waiting !== null) {
          if (token !== null) waiting.resolve(token);
          else waiting.failed();
        }
        w.closing = window.setTimeout(() => {
          w.closing = null;
          if (!w.live) return;
          setAsking(false);
          turnstile.reset(w.id);
          // A spent token's widget passes the next check ahead; after a failure, the next request starts one.
          if (token !== null) startCheck(w);
        }, shown && token !== null ? SHOWN_PASSED_MS : 0);
      };
      w.id = turnstile.render(container, {
        sitekey: siteKey,
        execution: 'execute',
        appearance: 'interaction-only',
        'refresh-expired': 'manual', // an unspent token that expires is replaced here, by the next check
        theme: 'light', // the page has no dark scheme
        cData: browserNote(), // returned to the server with the verdict (miai/riichi/server/signals.py)
        // A check that wants a click opens its box only for a request that waits on it.
        'before-interactive-callback': () => {
          w.interactive = true;
          if (w.live && w.waiting !== null) { setAsking(true); w.waiting.stuck(); }
        },
        callback: (token: string) => ended(token),
        'error-callback': () => ended(null),
        'timeout-callback': () => ended(null),
        // Only a kept token expires (a spent one's widget is reset at once): the next check replaces it.
        'expired-callback': () => { w.token = null; turnstile.reset(w.id); startCheck(w); },
      });
      // The first check runs as soon as the widget is made, ahead of any request.
      startCheck(w);
      made = w;
      return w;
    };
    const make = async (request: Promise<Services>): Promise<Check | null> => {
      const configured = await request;
      if (!live) return null;
      setServices(configured);
      const { site_key, proof_of_work } = configured;
      if (site_key === null || proof_of_work === null) return null; // the server names both or neither
      const fetched = Date.now();
      return { proof: proof_of_work, clock: () => proof_of_work.now + (Date.now() - fetched), widget: makeWidget(site_key) };
    };
    let current: Setup | null = null;
    const prepare = (): Setup => {
      if (current !== null) return current;
      const request = getHumanCheck();
      const check = make(request);
      current = { services: request, check };
      // The next user action can restart a failed configuration or widget load.
      check.then(checked => checked?.widget).catch(() => { current = null; });
      return current;
    };
    setup.current = prepare;
    prepare();
    return () => {
      setup.current = null;
      live = false;
      pending.current?.();
      if (made === null) return;
      made.live = false;
      if (made.closing !== null) window.clearTimeout(made.closing);
      made.turnstile.remove(made.id);
    };
  }, [container]);

  const headers = React.useCallback(async (): Promise<Record<string, string>> => {
    const current = setup.current;
    if (current === null) return {};
    // A failed setup rejects with what failed: no connection, an outdated page or a server error.
    const check = await current().check;
    if (check === null) return {};
    pending.current?.(); // one request at a time: a newer one replaces one still waiting
    return new Promise((resolve, reject) => {
      let widget: Widget | null = null;
      let solving: Solving | null = null;
      let turnstileOut = false; // Turnstile cannot answer this request
      let proofOut = false; // the proof of work stopped
      const settle = (passed: Record<string, string> | null) => {
        if (pending.current !== drop) return; // settled already, or replaced
        pending.current = null;
        window.clearTimeout(timer);
        solving?.cancel();
        if (widget !== null && widget.waiting === waiting) {
          // The proof of work passed first: the check under way is no longer this request's, and its box closes.
          widget.waiting = null;
          setAsking(false);
        }
        if (passed === null) reject(failed());
        else resolve(passed);
      };
      const drop = () => settle(null);
      const prove = () => {
        if (solving !== null || pending.current !== drop) return;
        solving = solveProof(check.proof, check.clock, browserNote() ?? '');
        solving.proof.then(
          proof => settle({ 'X-Proof-Of-Work': proof }),
          () => { proofOut = true; if (turnstileOut) settle(null); },
        );
      };
      const waiting: Waiting = {
        resolve: token => settle({ 'X-Human-Check': token }),
        failed: () => { turnstileOut = true; if (proofOut) settle(null); else prove(); },
        stuck: prove,
      };
      const timer = window.setTimeout(prove, PROOF_AFTER_MS);
      pending.current = drop;
      check.widget.then(w => {
        if (pending.current !== drop) return;
        widget = w;
        if (w.closing !== null) {
          // The last check's box is still showing its tick: close it now and go on at once.
          window.clearTimeout(w.closing);
          w.closing = null;
          setAsking(false);
          w.turnstile.reset(w.id);
        }
        if (w.token !== null) {
          // The check passed ahead: spend its token, and pass the next one ahead.
          const token = w.token;
          w.token = null;
          w.turnstile.reset(w.id);
          startCheck(w);
          settle({ 'X-Human-Check': token });
          return;
        }
        w.waiting = waiting;
        if (!w.running) {
          startCheck(w); // the last check failed or timed out: this request starts the next
        } else if (w.interactive) {
          // The check under way already wants its click: its box opens now, and the proof of work starts.
          setAsking(true);
          prove();
        }
      }, waiting.failed);
    });
  }, []);

  return {
    headers,
    services,
    configuration: () => setup.current!().services,
    ready: container !== null,
    slot: (
      <div className="human-check" data-open={asking} aria-hidden={!asking}>
        <div ref={setContainer} />
      </div>
    ),
  };
}
