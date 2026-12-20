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
/** Shared HTTP / WebSocket / session plumbing for the Miai game apps.
 * A game calls its routes through `createApi<Paths>()`, typed by the `Paths` generated from its contract; this module
 * owns the transport conventions (the protocol header and reload, handover retries, the one error envelope, the
 * /ws/rooms socket and its hello, and localStorage session persistence). It reads the game server's own answers,
 * which name their protocol; another service's answer, such as the health watcher's, is read without it. */

import {
  FATAL_SOCKET_ERROR_CODES,
  PLAYER_ERROR_CODES,
  type ErrorEnvelope,
  type Hello,
  type MoveRefusal,
  type PageProblem,
  type Ping,
  type Pong,
  type SocketRefusal,
} from './generated/sharedContract.js';
import type { HealthPayload } from './generated/healthContract.js';
import { holdReload, releaseHeldReload } from './heldReload.js';

export type PlayerErrorCode = (typeof PLAYER_ERROR_CODES)[number];
export type FatalSocketErrorCode = (typeof FATAL_SOCKET_ERROR_CODES)[number];
export { FATAL_SOCKET_ERROR_CODES, PLAYER_ERROR_CODES };
export type { HealthPayload, MoveRefusal, Pong, SocketRefusal };

/** What every game's server may send on any socket, besides the game's own messages. */
export type SharedServerMessage = Pong | SocketRefusal;

const API_BASE = '';

/** The page's own contract: the digest its entry names (`<meta name="miai-protocol">`, written by the build from the
 * game's committed contract), the identity its server answers with. */
export function getProtocolIdentity(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="miai-protocol"]')?.content;
  if (meta === undefined || meta === '') throw new Error('The page entry names no protocol (meta miai-protocol).');
  return meta;
}

/** Read the entry's identity and the asset URLs declared by that very entry. */
async function readEntry(target: string, signal: AbortSignal): Promise<string[] | null> {
  let text: string;
  try {
    const entry = await fetch('/index.html', { cache: 'no-store', signal });
    if (!entry.ok) return null;
    text = await entry.text();
  } catch {
    // Entry publication can be unavailable during the same bounded wait.
    signal.throwIfAborted();
    return null;
  }
  signal.throwIfAborted();
  const html = new DOMParser().parseFromString(text, 'text/html');
  const protocol = html.querySelector<HTMLMetaElement>('meta[name="miai-protocol"]')?.content;
  if (protocol !== target || protocol === getProtocolIdentity()) return null;
  return [
    ...Array.from(html.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'), node => node.getAttribute('src')!),
    ...Array.from(html.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"][href], link[rel="stylesheet"][href]'),
      node => node.getAttribute('href')!),
  ];
}

async function cacheBundles(bundles: string[], signal: AbortSignal): Promise<boolean> {
  try {
    await Promise.all(bundles.map(async url => {
      const answer = await fetch(url, { signal });
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      await answer.arrayBuffer();
    }));
  } catch {
    signal.throwIfAborted();
    return false;
  }
  signal.throwIfAborted();
  return true;
}

/** Reload into the cached entry for contract `target`, once for each change of contract: the guard survives successful
 * requests and reloads. `hold` keeps the table on screen until the reloaded page's room answers (heldReload.ts).
 * False when the guard says this change was already tried, or without session storage to keep the guard in. */
function reloadInto(target: string, hold: boolean): boolean {
  const key = `miai-reloaded-for-protocol:${getProtocolIdentity()}:${target}`;
  try {
    if (sessionStorage.getItem(key) !== null) return false;
    sessionStorage.setItem(key, '1');
  } catch {
    return false;
  }
  if (hold) holdReload();
  window.location.reload();
  return true;
}

/** Reload only when nginx has published the entry for the answering server, once its bundles are in the cache.
 * True when the page is reloading. */
async function reloadMatchingEntry(target: string | null, deadline: number, signal: AbortSignal | undefined,
                                   hold: boolean): Promise<boolean> {
  if (target === null || Date.now() >= deadline) return false;
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), deadline - Date.now());
  try {
    let cached: boolean;
    try {
      const bundles = await readEntry(target, controller.signal);
      cached = bundles !== null && await cacheBundles(bundles, controller.signal);
    } catch {
      signal?.throwIfAborted();
      return false;
    }
    return cached && Date.now() < deadline && reloadInto(target, hold);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

const PROTOCOL_WAIT_MS = 30_000;
const PROTOCOL_RETRY_MS = 1000;

function pageOutdated(): ServerError {
  return new ServerError('page_outdated', 'Reload this page to continue.', 409, true);
}

function isPlayerErrorCode(value: string): value is PlayerErrorCode {
  return (PLAYER_ERROR_CODES as readonly string[]).includes(value);
}

/** A request that failed with an HTTP status: the refusal's code when the
 * server sent one, its message and params, and whether the body was the server's own
 * answer rather than a bare status page (a proxy's 502). */
export class ServerError extends Error {
  readonly code: PlayerErrorCode | null;
  readonly status: number;
  readonly answered: boolean;
  readonly params: ErrorEnvelope['detail']['params'];

  constructor(code: PlayerErrorCode | null, message: string, status: number, answered: boolean,
              params: ErrorEnvelope['detail']['params'] = {}) {
    super(message);
    this.name = 'ServerError';
    this.code = code;
    this.status = status;
    this.answered = answered;
    this.params = params;
  }
}

/** A failed request as a ServerError. A page server answers every refusal with the one envelope,
 * `{detail: {code, message, params}}`; a server being replaced answers its handover retry with a plain `detail`. A
 * body without either (a proxy's error page, say) keeps its raw text. */
export async function requestError(res: Response): Promise<ServerError> {
  const text = await res.text();
  if (res.headers.get('content-type')?.includes('application/json')) {
    const detail = (JSON.parse(text) as { detail?: unknown }).detail;
    if (typeof detail === 'string') return new ServerError(null, detail, res.status, true);
    if (typeof detail === 'object' && detail !== null) {
      const { code, message, params } = detail as { code?: unknown; message?: unknown; params?: unknown };
      if (typeof code !== 'string' || typeof message !== 'string' || typeof params !== 'object' || params === null) {
        throw new Error(`Malformed error detail: ${text}`);
      }
      if (!isPlayerErrorCode(code)) throw new Error(`Unknown error code ${code}: ${message}`);
      return new ServerError(code, message, res.status, true, params as ErrorEnvelope['detail']['params']);
    }
  }
  return new ServerError(null, text || `${res.status} ${res.statusText}`, res.status, false);
}

/** Prepared for every HTTP attempt, including a fresh single-use check after a handover reply. */
export type RequestHeaders = () => Promise<Record<string, string>>;

interface RequestOptions {
  signal?: AbortSignal;
  random?: () => number;
}

/** A handover wait has the same lifetime as the request, including while no fetch is in flight. */
function requestDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function requestJson<T>(request: (protocol: string) => Promise<Response>, { signal, random = Math.random }: RequestOptions): Promise<T> {
  const protocol = getProtocolIdentity();
  let deadline: number | null = null;
  let receipt: string | null = null;
  while (true) {
    signal?.throwIfAborted();
    let res: Response;
    if (receipt === null) {
      res = await request(protocol);
    } else {
      // Only the receipt read is repeatable when a proxy loses the response.
      try {
        res = await fetch(`${API_BASE}/api/commands`, {
          headers: { 'x-miai-protocol': protocol, 'x-miai-receipt': receipt },
          cache: 'no-store', signal,
        });
      } catch (error) {
        signal?.throwIfAborted();
        deadline ??= Date.now() + PROTOCOL_WAIT_MS;
        if (!(error instanceof TypeError) || Date.now() + PROTOCOL_RETRY_MS >= deadline) throw error;
        await requestDelay(PROTOCOL_RETRY_MS, signal);
        continue;
      }
    }
    signal?.throwIfAborted();
    let retryMs: number;
    let refusal: ServerError | null = null;
    if (res.status === 503 && res.headers.get('x-miai-retry') === 'handover') {
      const retryAfter = res.headers.get('retry-after');
      if (retryAfter === null || !/^\d+$/.test(retryAfter) || !Number.isFinite(Number(retryAfter))) {
        throw await requestError(res);
      }
      retryMs = Number(retryAfter) * 1000;
      deadline ??= Date.now() + PROTOCOL_WAIT_MS;
    } else if (receipt !== null && [502, 503, 504].includes(res.status) && !res.headers.has('x-miai-protocol')) {
      deadline ??= Date.now() + PROTOCOL_WAIT_MS;
      retryMs = PROTOCOL_RETRY_MS;
    } else if (res.status === 409 && res.headers.has('x-miai-protocol') && res.headers.get('x-miai-protocol') !== protocol) {
      // Refused before it was handled: safe to send again once the contracts match.
      deadline ??= Date.now() + PROTOCOL_WAIT_MS;
      await reloadMatchingEntry(res.headers.get('x-miai-protocol'), deadline, signal, false);
      refusal = pageOutdated();
      retryMs = PROTOCOL_RETRY_MS;
    } else if (res.ok && res.headers.get('x-miai-protocol') !== protocol) {
      // Handled by a server that does not refuse other contracts: never sent twice, never decoded.
      await res.body?.cancel();
      await reloadMatchingEntry(res.headers.get('x-miai-protocol'), Date.now() + PROTOCOL_WAIT_MS, signal, false);
      throw pageOutdated();
    } else {
      if (!res.ok) throw await requestError(res);
      if (res.status === 202) {
        // Once admitted, only read the receipt. Never repeat a POST.
        const accepted = await res.json() as { receipt: string };
        receipt = accepted.receipt;
        deadline = null;
        await requestDelay(100, signal);
        continue;
      }
      const answer = await res.json() as T;
      signal?.throwIfAborted();
      return answer;
    }
    const remaining = deadline - Date.now();
    const delay = retryMs + random() * 500;
    if (delay >= remaining) {
      if (remaining > 0) await requestDelay(remaining, signal);
      throw refusal ?? await requestError(res);
    }
    await res.body?.cancel();
    await requestDelay(delay, signal);
  }
}

/** One request to the game's server, its body (when it has one) sent as JSON; headers are prepared for each attempt. */
function send<T>(method: string, path: string, body: unknown, headers: RequestHeaders | null,
                 options: RequestOptions): Promise<T> {
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  return requestJson<T>(async protocol => {
    const prepared = headers === null ? {} : await headers();
    options.signal?.throwIfAborted();
    return fetch(`${API_BASE}${path}`, {
      method,
      headers: { ...(encoded === undefined ? {} : { 'content-type': 'application/json' }), 'x-miai-protocol': protocol, ...prepared },
      body: encoded,
      signal: options.signal,
    });
  }, options);
}

/** `POST /api/page-problems` (miai/ui/src/problems.ts): sent and forgotten. It names the page's protocol like every
 * request, outlives the page (`keepalive`), and whatever answers, an outdated protocol's 409 included, is dropped: a
 * report never reloads, retries or throws. */
export function sendPageProblem(problem: PageProblem): void {
  const protocol = document.querySelector<HTMLMetaElement>('meta[name="miai-protocol"]')?.content ?? '';
  void fetch(`${API_BASE}/api/page-problems`, {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json', 'x-miai-protocol': protocol },
    body: JSON.stringify(problem),
  }).then(res => res.body?.cancel(), () => undefined).catch(() => undefined);
}

/** The transport `createApi` calls by a route's method; its tests call it by a bare path. */
export function postJson<T>(path: string, body: unknown, headers: RequestHeaders = async () => ({}),
                            options: RequestOptions = {}): Promise<T> {
  return send<T>('POST', path, body, headers, options);
}

export function getJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return send<T>('GET', path, undefined, null, options);
}

/** Read a bundled asset from the page origin, outside the JSON API. */
export async function readAsset(path: string): Promise<ArrayBuffer> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.arrayBuffer();
}

/** A public file on the hosted site is independent of the local page protocol and session. */
export async function readPublicJson<T>(url: URL, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** One route of a game's generated `Paths`: what its path, query and body take and what it answers. A part the route
 * does not have is `never`. */
export interface RouteShape {
  params: unknown;
  query: unknown;
  body: unknown;
  response: unknown;
}

type RoutePart<K extends string, T> = [T] extends [never] ? { [P in K]?: never } : { [P in K]: T };

/** What a call names: exactly the parts its route has, and the transport's own options. */
export type RouteOptions<R extends RouteShape> = RoutePart<'params', R['params']>
  & RoutePart<'query', R['query']>
  & RoutePart<'body', R['body']>
  & { headers?: RequestHeaders; signal?: AbortSignal; random?: () => number };

/** The path of a route, its `{name}` parts filled in, and its query. */
function routePath(template: string, params: Record<string, unknown> | undefined,
                   query: Record<string, unknown> | undefined): string {
  const path = template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = params?.[name];
    if (value === undefined) throw new Error(`The route ${template} needs ${name}.`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

/** A game's typed transport: `api('POST /api/rooms', { body })` calls a route of the game's contract, and its answer
 * has the route's declared type. A route outside the contract, or a body of the wrong shape, does not compile. */
export function createApi<P extends { [K in keyof P]: RouteShape }>() {
  return function api<K extends keyof P & string>(route: K, options: RouteOptions<P[K]>): Promise<P[K]['response']> {
    const space = route.indexOf(' ');
    const { params, query, body, headers, signal, random } = options as {
      params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown;
      headers?: RequestHeaders; signal?: AbortSignal; random?: () => number;
    };
    return send(route.slice(0, space), routePath(route.slice(space + 1), params, query), body, headers ?? null,
      { signal, random });
  };
}

/** GET /api/health is answered by the health watcher (miai/watch/health.py), a service released apart from the game
 * servers: its answer carries no game protocol and no handover, so it is read without them, typed by the watcher's own
 * declarations (miai/watch/wire.py). */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthPayload> {
  const res = await fetch(`${API_BASE}/api/health`, { signal });
  if (!res.ok) throw await requestError(res);
  return await res.json() as HealthPayload;
}

export function openSocket(code: string): WebSocket {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(`${proto}//${window.location.host}/ws/rooms/${code}`);
}

export type SocketStatus = 'connecting' | 'open' | 'gone';

export interface ReconnectingSocketOptions<S extends { type: string }> {
  /** Room code, used to build the /ws/rooms/<code> URL. */
  code: string;
  /** The seat's token, sent on every (re)connect: the hello handshake. */
  token: string;
  /** Every server message, in order, but the heartbeat's answers and an outdated page's refusal (a room or a seat that
   * is gone is passed on before the socket stops). The server validates each against the game's declared messages
   * (`ServerMessage`) before it sends it. */
  onMessage: (msg: S) => void;
  /** Connection status for the header dot / recovery panel. `open` means the server
   * has accepted the handshake, not merely that the socket upgraded. `gone`
   * carries the refusal code after its wait expires.
   * The other statuses carry null. */
  onStatus: (status: SocketStatus, goneCode: FatalSocketErrorCode | null) => void;
  /** Heartbeat period. The server answers `ping` with `pong`; without it an
   * idle socket that dies without a close frame looks alive forever. */
  heartbeatMs?: number;
}

export interface ReconnectingSocket<P> {
  /** Returns false when the socket is not open (the caller keeps its own state). */
  send(payload: P): boolean;
  /** Stop retrying and close. Safe to call more than once. */
  close(): void;
}

const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
const DEFAULT_HEARTBEAT_MS = 20000;

/**
 * A room socket that survives transient drops.
 *
 * A plain `openSocket` dies for good on the first close — a laptop sleeping, a
 * backgrounded mobile tab, a wifi blip or a server restart all leave the table
 * frozen with no way back. This wrapper reopens with backoff and replays the
 * hello handshake; the server answers a fresh hello with the seat's full state,
 * so the table simply resumes.
 *
 * On a service restart (1012) try the next socket immediately. Keep the current table visible
 * and hold any move until that socket receives its authenticated snapshot. A changed contract
 * triggers a reload into the matching published entry with the table held on screen.
 *
 * It stops when the room or seat is gone, reporting `onStatus('gone', …)`.
 * A protocol refusal stays connecting while nginx publication catches up.
 * It retries for thirty seconds, sharing the HTTP entry check and reload guard.
 */
export function openReconnectingSocket<S extends { type: string }, P>(opts: ReconnectingSocketOptions<S | SharedServerMessage>): ReconnectingSocket<P> {
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  let socket: WebSocket | null = null;
  let attempt = 0;
  let revision = -1;
  let stopped = false;
  let protocolDeadline: number | null = null;
  let protocolController: AbortController | null = null;
  // A ping is outstanding: the last heartbeat went out and nothing has come back
  // since. Any inbound message clears it — the point is liveness, not the pong
  // specifically.
  let awaitingHeartbeat = false;
  // The server has answered the hello. Accepting the upgrade is not enough: a worker
  // can accept and then hang, and until it speaks there is nothing to send actions
  // into. Reset per connection.
  let handshakeComplete = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let protocolTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimers(): void {
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    if (protocolTimer !== null) clearTimeout(protocolTimer);
    protocolTimer = null;
    reconnectTimer = null;
    heartbeatTimer = null;
  }

  function shutdown(): void {
    stopped = true;
    protocolController?.abort();
    clearTimers();
    if (socket !== null) {
      const dying = socket;
      socket = null;
      dying.close();
    }
  }

  function stopAsGone(code: FatalSocketErrorCode): void {
    releaseHeldReload();
    shutdown();
    opts.onStatus('gone', code);
  }

  function scheduleReconnect(): void {
    if (stopped) return;
    releaseHeldReload();
    // Report the drop now, not when the retry fires: the backoff can be seconds, and
    // a caller left believing it is connected shows a live header and live controls
    // while `send` is already returning false.
    opts.onStatus('connecting', null);
    const delay = protocolDeadline === null
      ? RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]
      : Math.min(PROTOCOL_RETRY_MS, protocolDeadline - Date.now());
    attempt += 1;
    reconnectTimer = setTimeout(connect, delay);
  }

  /** A restart keeps the table visible during the immediate reconnect attempt. */
  function connect(handover = false): void {
    if (stopped) return;
    if (protocolDeadline !== null && Date.now() >= protocolDeadline) {
      stopAsGone('page_outdated');
      return;
    }
    if (!handover) opts.onStatus('connecting', null);
    const ws = openSocket(opts.code);
    let protocolCheck: Promise<boolean> | null = null;
    socket = ws;
    ws.onopen = () => {
      if (stopped) { ws.close(); return; }
      const hello: Hello = { type: 'hello', player_token: opts.token, protocol: getProtocolIdentity() };
      ws.send(JSON.stringify(hello));
      // Deliberately still `connecting`: the status flips on the server's first
      // reply, below. Reporting `open` here would light up both room UIs — and let
      // `send` succeed — against a socket that may never answer.
      if (socket === ws) startHeartbeat();
    };
    function startHeartbeat(): void {
      awaitingHeartbeat = false;
      heartbeatTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (awaitingHeartbeat) {
          // The last ping was never answered, so this socket is open in name only —
          // half-open connections keep reporting OPEN and never fire `close`, which
          // is the frozen-table failure this whole helper exists to prevent. Close it
          // ourselves so `onclose` schedules the reconnect.
          ws.close();
          return;
        }
        awaitingHeartbeat = true;
        const ping: Ping = { type: 'ping' };
        ws.send(JSON.stringify(ping));
      }, heartbeatMs);
    }
    ws.onmessage = event => {
      if (stopped || ws !== socket) return;
      // Anything arriving proves the far end is alive.
      awaitingHeartbeat = false;
      // The server sends only what the game declares, validated (miai/server/room_gateway.py).
      const msg = JSON.parse(String(event.data)) as S | SharedServerMessage;
      if (msg.type === 'room' || msg.type === 'state') {
        const snapshot = msg as S & { revision: number };
        if (snapshot.revision < revision) return;
        revision = snapshot.revision;
      }
      if (msg.type === 'pong') return;
      const refusal = msg.type === 'error' ? msg as SocketRefusal : null;
      if (refusal !== null && (FATAL_SOCKET_ERROR_CODES as readonly string[]).includes(refusal.code)) {
        if (refusal.code === 'page_outdated') {
          if (protocolDeadline === null) {
            protocolDeadline = Date.now() + PROTOCOL_WAIT_MS;
            protocolTimer = setTimeout(() => stopAsGone('page_outdated'), PROTOCOL_WAIT_MS);
          }
          protocolController = new AbortController();
          // A socket that had answered stops being open now. On a new socket nothing more is reported yet: a page
          // that reloads into the new entry shows no drop on the way, and if it does not reload, the reconnect the
          // entry check schedules reports one.
          if (handshakeComplete) opts.onStatus('connecting', null);
          handshakeComplete = false;
          // Observe both outcomes now. Leaving the room can cancel the check before onclose runs.
          // Only the close path schedules a reconnect, and only if the page is staying here.
          protocolCheck = reloadMatchingEntry(refusal.protocol, protocolDeadline, protocolController.signal, true)
            .catch(() => false);
          ws.close();
        } else {
          opts.onMessage(msg);
          stopAsGone(refusal.code as FatalSocketErrorCode);
        }
        return;
      }
      // Only an accepted hello opens the connection and resets backoff. A
      // server that merely upgrades or rejects it must not look connected.
      attempt = 0;
      protocolDeadline = null;
      if (protocolTimer !== null) clearTimeout(protocolTimer);
      protocolTimer = null;
      if (!handshakeComplete) {
        handshakeComplete = true;
        opts.onStatus('open', null);
      }
      opts.onMessage(msg);
    };
    ws.onclose = event => {
      if (stopped || socket !== ws) return;
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      const answered = handshakeComplete;
      handshakeComplete = false;
      socket = null;
      // A page that is reloading shows nothing more on its way out.
      if (protocolCheck !== null) void protocolCheck.then(reloading => { if (!reloading) scheduleReconnect(); });
      else if (answered && event.code === 1012) connect(true);
      else scheduleReconnect();
    };
    // `onerror` always precedes an `onclose`, so reconnection is driven from
    // `onclose` alone — handling both would double-schedule.
    ws.onerror = () => undefined;
  }

  connect();

  return {
    send(payload: P): boolean {
      // Not merely OPEN: until the server has answered the hello there is nothing
      // listening, and a caller told the send succeeded would clear the player's
      // selection over an action that goes nowhere.
      if (socket === null || socket.readyState !== WebSocket.OPEN || !handshakeComplete) {
        return false;
      }
      socket.send(JSON.stringify(payload));
      return true;
    },
    close(): void {
      // Caller-initiated teardown (React effect cleanup): no status callback,
      // the caller already knows it is leaving.
      shutdown();
    },
  };
}

export interface StoredSession {
  seat: string;
  token: string;
}

export interface SessionStore {
  persist(code: string, session: StoredSession): void;
  load(code: string): StoredSession | null;
  clear(code: string): void;
  /** Every room this browser holds a seat's token for. */
  codes(): string[];
}

/** Per-app seat-token store, namespaced so two games on one origin
 * (e.g. during local dev) never read each other's sessions. */
export function createSessionStore(prefix: string): SessionStore {
  return {
    persist(code: string, session: StoredSession): void {
      localStorage.setItem(prefix + code, JSON.stringify(session));
    },
    load(code: string): StoredSession | null {
      const raw = localStorage.getItem(prefix + code);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as StoredSession;
        if (typeof parsed.seat === 'string' && typeof parsed.token === 'string') {
          return parsed;
        }
        return null;
      } catch {
        return null;
      }
    },
    clear(code: string): void {
      localStorage.removeItem(prefix + code);
    },
    codes(): string[] {
      const codes: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key === null || !key.startsWith(prefix)) continue;
        const code = key.slice(prefix.length);
        if (this.load(code) !== null) codes.push(code);
      }
      return codes;
    },
  };
}
