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
import {
  CanvasFrame,
  CloseButton,
  ErrorBubble,
  GamePaneHeader,
  PanelBoundary,
  createSessionStore,
  getProtocolIdentity,
  lazyComponent,
  useErrorText,
  useHoldToPeek,
  usePendingAction,
  usePlayerErrorText,
  useRoomConnection,
  useStrings,
  useTableShown,
} from '@miai/ui';
import { Board, TableButtons } from '../board/Board';
import type { LivePlay, TableButton } from '../board/Board';
import { findTable, leaveRoom, reviewRoom, roomLog } from '../api';
import { forgetTable, tableMemory } from '../offline';
import { desktop } from '../desktop';
import { leaveHeldTables } from '../board/heldTables';
import { NewTabMark } from '../newTab';
import { strings } from '../i18n';
import { DEFAULT_SWITCHES, announcement, atDecision, automaticPick, lastShown, movesShown, nextHandLost, offersMore, openingStep, passes, shownEvents, tableNames } from '../board/live';
import type { DecisionAt, LiveMove, LiveView, SentMove, TableSwitches } from '../board/live';
import type { MoveRefusal, PageMessage, ServerMessage } from '../generated/contract';
import { playMemory } from '../board/playMemory';
import { replay } from '../board/replay';
import type { MjaiEvent } from '../review/review';
import { LIVE_PORTRAIT } from '../review/roomLayout';
import { DrawPanel, FinalPanel, NagashiPanel, WinPanel } from '../board/Settlement';
import { useTilesReady } from '../board/Tile';
import type { SoundHost } from '../sounds/host';
import { useLevel } from '../sounds/useLevel';

// The moves' sounds, and the window that sets them.
const TableSounds = lazyComponent(() => import('../sounds/TableSounds'));
const SoundSettings = lazyComponent(() => import('./SoundSettings'));

/** Each browser's seat at its tables, by room code, as the other games keep theirs: a table the server has closed
 * (left idle) answers room_not_found, and its seat is cleared then. */
export const liveSessions = createSessionStore('riichi:');

function forget(code: string): void {
  playMemory.forget(code);
  if (!desktop) void forgetTable(code).catch(() => undefined);
}

/** Before this browser opens a table, it gives up the ones it holds: a new table ends its unfinished ones. */
export function leaveTables(): Promise<void> {
  return leaveHeldTables(liveSessions, leaveRoom, forget);
}


interface LiveRoomProps {
  code: string;
  sounds: SoundHost;
  navigate: (path: string) => void;
}

/** The live table: the viewer against Miai, on the review room's table in one wood pane. A phone's stands over one line
 *  of switches. */
export default function LiveRoom(props: LiveRoomProps): JSX.Element {
  const t = useStrings(strings);
  const playerErrorText = usePlayerErrorText();
  const errorText = useErrorText();
  const tilesReady = useTilesReady();
  const [stored] = React.useState(() => liveSessions.load(props.code));
  const [memory] = React.useState(() => !desktop && stored && crypto.subtle
    ? tableMemory(getProtocolIdentity(), props.code, stored) : null);
  const [saved, setSaved] = React.useState<LiveView | null>(null);
  const [current, setCurrent] = React.useState<LiveView | null>(null);
  React.useEffect(() => {
    if (!memory) return;
    let active = true;
    void memory.read().then(view => { if (active) setSaved(view); });
    return () => { active = false; };
  }, [memory]);
  // The table's last refusal of one of the viewer's moves: the table frees that decision, and says why where it can.
  const [refusal, setRefusal] = React.useState<MoveRefusal | null>(null);
  // Without a seat in this browser, whether the table is there at all: 'asking' while the server is asked, then
  // 'elsewhere' (it is, so another browser holds its seat) or the error it answered (room_not_found for one gone).
  const [noSeat, setNoSeat] = React.useState<'asking' | 'elsewhere' | { error: unknown }>('asking');
  React.useEffect(() => {
    if (stored !== null) return undefined;
    let current = true;
    findTable(props.code).then(() => current && setNoSeat('elsewhere'), (error: unknown) => current && setNoSeat({ error }));
    return () => { current = false; };
  }, [props.code, stored]);
  const connection = useRoomConnection<ServerMessage, PageMessage>({
    code: props.code,
    token: stored?.token ?? null,
    onMessage: msg => {
      if (msg.type === 'state') {
        setCurrent(msg.view);
        if (memory) void memory.keep(msg.revision, msg.view).catch(() => undefined);
      } else if (msg.type === 'error' && 'decision_key' in msg) setRefusal(msg);
    },
    onEnded: () => {
      liveSessions.clear(props.code);
      forget(props.code);
    },
  });

  // Never pair a cached view with a fresh submission ID. The first server reply supersedes it.
  const view = connection.opens === 0 ? saved : current;
  const home = () => props.navigate('/');
  const actions: LiveActions = {
    send: (move, decisionKey, submission) => connection.send({ type: 'action', action: move, decision_key: decisionKey, submission }),
    review: async () => {
      if (stored === null) throw new Error('No seat at this table.');
      props.navigate(`/r/${(await reviewRoom(props.code, stored.token)).id}`);
    },
    keptLog: async () => {
      if (stored === null) throw new Error('No seat at this table.');
      return (await roomLog(props.code, stored.token)).id;
    },
    playAgain: () => props.navigate('/play'),
    finalSeen: () => playMemory.finalShown(props.code),
    sawFinal: () => playMemory.keepFinalShown(props.code),
    errorText,
  };
  let message: { text: string; home: boolean } | null = null;
  if (stored === null) {
    // Asked of the server above: a table open in another browser, or one gone (room_not_found) or not reached.
    if (noSeat === 'elsewhere') message = { text: t.notYourTable, home: true };
    else if (noSeat !== 'asking') message = { text: errorText(noSeat.error), home: true };
  } else if (connection.link.status === 'gone') message = { text: playerErrorText(connection.link.code), home: true };
  else if (view === null || !tilesReady) message = { text: t.joining, home: false };
  return (
    <CanvasFrame portrait={LIVE_PORTRAIT}>
      {layout => <LiveTable portrait={layout.portrait} code={props.code} sounds={props.sounds} view={message === null ? view : null} message={message} connected={connection.connected} connection={connection.opens} operation={connection.move} onHome={home} actions={actions}
        refusal={refusal} />}
    </CanvasFrame>
  );
}

const NO_OPTIONS: MjaiEvent[] = [];

/** What the table's buttons do: the socket's moves, and a finished game's review and log. */
export interface LiveActions {
  /** The move, answering the decision `decisionKey` names (the view's `turn`); false when it could not go out (the socket
   * is not open). */
  send: (move: LiveMove, decisionKey: string, submission: string) => boolean;
  review: () => Promise<void>;
  /** The id the finished game is kept under, its log at /log/<id>. */
  keptLog: () => Promise<string>;
  playAgain: () => void;
  /** Whether this browser has shown the game's final standings, and that it shows them now. */
  finalSeen: () => boolean;
  sawFinal: () => void;
  errorText: (error: unknown) => string;
}

interface LiveTableProps {
  /** On a phone held upright. */
  portrait: boolean;
  code: string | null;
  sounds: SoundHost;
  view: LiveView | null;
  /** Shown instead of the table: why there is none yet, and whether to offer the way home. */
  message: { text: string; home: boolean } | null;
  connected: boolean;
  onHome: () => void;
  /** Which opening of the socket this is. */
  connection: number;
  operation: { submission: string; retry: boolean };
  actions: LiveActions;
  /** The table's last refusal of one of the viewer's moves, or null. */
  refusal: MoveRefusal | null;
  /** The debug page's fixed frames: the step to hold, the call block's level to open on, and the sounds' window. */
  hold?: number;
  soundsOpen?: boolean;
  level?: LivePlay['level'];
  /** The debug page's frame of a table held down: its hand's or game's frame put away. */
  peeking?: boolean;
}

/** The wood pane and the table on it, drawn from the viewer's view of the game. */
export function LiveTable(props: LiveTableProps): JSX.Element {
  const t = useStrings(strings);
  const playerErrorText = usePlayerErrorText();
  const { view, actions } = props;
  // The decision a move went out for, by its key (the view's turn): its options stay off until the server answers with
  // the next one, refuses the move, or the connection it went out on is gone, when the same decision coming back means
  // the move was lost.
  const preview = props.code !== null && props.connection === 0;
  const decisionKey = view === null || preview ? null : String(view.turn);
  const sent = usePendingAction<SentMove, LiveMove>(decisionKey, props.connection, props.operation, actions.send);
  const refusal = props.refusal;
  React.useEffect(() => {
    if (refusal !== null) sent.refuse(refusal.decision_key, refusal.submission);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Drops the move a new refusal names (sent.refuse is stable); sent is a new object every render, and re-running would drop a move made after it.
  }, [refusal]);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // A discard shows the moment it is made; the server's answer draws the same events in its place.
  const events = React.useMemo(() => (view ? shownEvents(view, sent.value) : []), [view, sent.value]);
  const steps = React.useMemo(() => (view ? replay(events).steps : []), [view, events]);
  const last = lastShown(steps, view?.announcing ?? false);
  // Every Miai seat carries its style's one name: each is told apart by where it sits from the viewer.
  const names = React.useMemo(() => (view && steps.length ? tableNames(steps[0], view.names, view.seat, view.miai_seats, t) : []), [view, steps, t]);
  // The step on the table: it follows the game one step at a time, each held for its pause, and stops at a hand's
  // end and the game's end until the viewer goes on. A page opened mid-game starts at the latest step, or at the first
  // frame of the hand's end the table stands at.
  const [shown, setShown] = React.useState<number | null>(props.hold ?? null);
  React.useEffect(() => {
    if (last < 0 || props.hold !== undefined) return undefined;
    if (shown === null) {
      setShown(openingStep(steps, last, actions.finalSeen()));
      return undefined;
    }
    if (shown < last && passes(steps[shown].kind)) setShown(shown + 1);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- actions.finalSeen is asked only for the opening step, of that render's actions; LiveRoom rebuilds actions every render.
  }, [shown, last, steps, props.hold]);
  // Choosing a riichi's discard is local to this decision and connection; nothing is sent until a tile is picked.
  const [riichiAt, setRiichiAt] = React.useState<DecisionAt | null>(() => props.level === 'riichi' && view !== null
    ? { turn: view.turn, connection: props.connection } : null);
  // The decision on the table, when the viewer is to answer one: caught up with the game, and not answered yet.
  const at = shown === null ? -1 : Math.min(shown, last);
  const settling = at >= 0 && ['end', 'nagashi'].includes(steps[at].kind);
  const options = !preview && view !== null && shown !== null && shown >= last && !sent.pending && !settling ? view.options : NO_OPTIONS;
  const arming = view !== null && options.length > 0 && atDecision(riichiAt, view.turn, props.connection);
  const board = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!arming) return undefined;
    const back = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && (document.activeElement === document.body || board.current?.contains(document.activeElement))) {
        event.preventDefault();
        setRiichiAt(null);
      }
    };
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [arming]);
  const final = !preview && at >= 0 && steps[at].kind === 'final';
  React.useEffect(() => {
    if (final && props.hold === undefined) actions.sawFinal();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Notes the final standings once they show; actions is rebuilt every render, and re-running would write this browser's memory each time.
  }, [final, props.hold]);
  // Where the game is kept, asked once its final standings show, so that its button opens the new tab from the click
  // itself (a tab opened after waiting on an answer is a pop-up browsers block). A refusal shows when it is clicked,
  // and that click asks again.
  const [kept, setKept] = React.useState<{ id: string } | { error: unknown } | null>(null);
  const [asks, setAsks] = React.useState(0);
  React.useEffect(() => {
    if (!final) return undefined;
    let current = true;
    actions.keptLog().then(id => current && setKept({ id }), (error: unknown) => current && setKept({ error }));
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Asks once the final standings show, and again after a refusal; actions is rebuilt every render.
  }, [final, asks]);
  // What a screen reader hears as the table plays, in the page's language: each step as it shows, and the viewer's turn
  // when a decision comes to them. A page opening says only that. Each saying is a node of its own, so the same words
  // twice are read twice.
  const [said, setSaid] = React.useState({ text: '', n: 0 });
  const heard = React.useRef<{ at: number; offered: boolean } | null>(null);
  const offered = options.length > 0;
  React.useEffect(() => {
    if (view === null || at < 0 || props.hold !== undefined) return;
    const before = heard.current;
    heard.current = { at, offered };
    const moved = before !== null && before.at !== at;
    const parts = [moved ? announcement(t, steps, at, names) : '', offered && (moved || !before?.offered) ? t.yourTurn : ''];
    const text = parts.filter(part => part !== '').join(' ');
    if (text !== '') setSaid(old => ({ text, n: old.n + 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Speaks when the step or the offer changes, reading that render's steps, names and view; hold and t are fixed for a table's life.
  }, [at, offered]);
  // A Next hand that never reached a table still waiting for it brings the hand's end and its button back, as a lost
  // pick brings its options back: else the page waits for the next hand and the table waits for the page.
  React.useEffect(() => {
    if (view === null || shown === null || props.hold !== undefined) return;
    if (nextHandLost(view.waiting, shown > last, sent.pending)) setShown(last);
  }, [view, shown, last, sent.pending, props.hold]);
  // Each hand starts with all automatic moves off.
  const [switches, setSwitches] = React.useState<TableSwitches>(DEFAULT_SWITCHES);
  const turnSwitch = (key: keyof TableSwitches, on: boolean): void => {
    setSwitches(old => ({ ...old, [key]: on }));
  };
  React.useEffect(() => {
    if (settling && props.hold === undefined) setSwitches(DEFAULT_SWITCHES);
  }, [settling, props.hold]);
  // Kept apart from the move on its way: a refused pick frees the decision for the viewer, never for the switch again.
  const picked = React.useRef<DecisionAt | null>(null);
  React.useEffect(() => {
    if (view === null || props.hold !== undefined) return;
    const pick = automaticPick(switches, options, view.waiting, view.turn, props.connection, picked.current);
    if (pick === null) return;
    picked.current = { turn: view.turn, connection: props.connection };
    send({ pick });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Picks when the offer, the switches or the connection change, with that render's view and send; hold is fixed for a table's life.
  }, [options, switches, props.connection]);
  // A decision the switches take is not offered to the viewer.
  const prompt = view !== null && offersMore(options) && automaticPick(switches, options, view.waiting, view.turn, props.connection, null) === null
    ? decisionKey : null;
  // Holding the mouse down on the table puts a hand's or the game's frame away, to look at the table under it.
  const peek = useHoldToPeek(true);
  const peeking = (props.peeking ?? false) || peek.peeking;
  const [soundsOpen, setSoundsOpen] = React.useState(props.soundsOpen ?? false);
  const muted = useLevel(props.sounds.level) === 0;

  function send(move: LiveMove): void {
    if (view === null || decisionKey === null) return;
    sent.submit({ shows: movesShown(move, view.options, view.riichi_discards) }, move, decisionKey);
  }
  async function run(action: () => Promise<void>, after: () => void): Promise<void> {
    setFailure(null);
    try {
      await action();
      after();
    } catch (e) {
      setFailure(actions.errorText(e));
    }
  }

  const drawn = !(props.message !== null || view === null || shown === null || last < 0);
  useTableShown(drawn || (props.message !== null && props.message.home));
  let body: React.ReactNode;
  if (!drawn) {
    const message = props.message ?? { text: t.joining, home: false };
    body = <Message text={message.text} action={message.home ? { label: t.backHome, onClick: props.onHome } : undefined} />;
  } else {
    // A riichi is announced with its discard, as Mahjong Soul shows it: its own step says nothing.
    const announced = at > 0 && steps[at].kind === 'discard' && steps[at - 1].kind === 'riichi';
    const st = steps[at].kind === 'riichi' ? { ...steps[at], word: null } : announced ? { ...steps[at], word: 'riichi' as const } : steps[at];
    const record = { names, seat: view.seat, events, results: view.results, place_points: view.place_points, points_per_pt: view.points_per_pt };
    // A hand's end shows its frames one by one; past the last one the viewer goes on to the next hand.
    // A double ron's first win and a nagashi's draw are ends too, with more of the hand's end still to show.
    const ending = settling;
    // A refusal of the viewer's Next hand shows beside the button it brought back, while that decision stands.
    const refused = refusal !== null && refusal.decision_key === decisionKey ? playerErrorText(refusal.code) : null;
    const framed = shown <= last && !peeking;
    const goOn = (): void => {
      if (shown < last) setShown(shown + 1);
      else if (view.waiting) {
        send({ next: true });
        setShown(last + 1);
      }
    };
    const toggle = (key: keyof TableSwitches, label: string): JSX.Element => (
      <label className="od-switch">
        <input type="checkbox" disabled={preview} checked={switches[key]} onChange={e => turnSwitch(key, e.target.checked)} />
        <span className="hand-sort-switch" aria-hidden="true" />
        <span>{label}</span>
      </label>
    );
    body = (<>
      {/* The switches in the table's lower corners, the same at every step. */}
      <div className="table-switches left">{toggle('autoWin', t.autoWin)}</div>
      <div className="live-board">
        {/* A board that fails to draw leaves the note in its place. Its tiles and calls go with it, so no move is chosen by
            hand until it draws again at the next step or offer; the switches' own picks, the frames and the buttons run on. */}
        <PanelBoundary name="board" shows={`${at}:${decisionKey}`}>
          <Board portrait={props.portrait} state={st} viewer={view.seat} names={names} decision={null} models={[]} open={false}
            live={{
              options, onPick: pick => send({ pick }), riichiDiscards: options.length > 0 ? view.riichi_discards : NO_OPTIONS,
              arming, onArm: on => setRiichiAt(on ? { turn: view.turn, connection: props.connection } : null),
              onRiichi: discard => send({ riichi: options.findIndex(e => e.type === 'reach'), discard }),
              level: props.level,
            }} />
        </PanelBoundary>
        {framed && st.kind === 'end' && st.word !== 'draw' && <PanelBoundary name="win panel" shows={at}><WinPanel review={record} state={st} viewer={view.seat} /></PanelBoundary>}
        {framed && st.kind === 'end' && st.word === 'draw' && <PanelBoundary name="draw panel" shows={at}><DrawPanel review={record} state={st} viewer={view.seat} /></PanelBoundary>}
        {framed && st.kind === 'nagashi' && <PanelBoundary name="nagashi panel" shows={at}><NagashiPanel review={record} state={st} viewer={view.seat} /></PanelBoundary>}
        {framed && st.kind === 'final' && <PanelBoundary name="final panel" shows={at}><FinalPanel review={record} state={st} viewer={view.seat} /></PanelBoundary>}
        {ending && shown <= last && (shown < last || (!preview && view.waiting)) && (
          <SlotButtons portrait={props.portrait} note={refused} buttons={[{ key: 'next', label: t.nextHand, primary: true, onClick: goOn }]} />
        )}
        {final && (
          <SlotButtons portrait={props.portrait} note={failure} buttons={[
            // The game's rounds, kept for good at their own address, open in a new tab.
            { key: 'log', label: <><span>{t.openLog}</span><NewTabMark /></>, primary: false, disabled: kept === null, onClick: () => {
              setFailure(null);
              if (kept !== null && 'id' in kept) window.open(`/log/${kept.id}`, '_blank', 'noopener');
              else if (kept !== null) {
                setFailure(actions.errorText(kept.error));
                setKept(null);
                setAsks(count => count + 1);
              }
            } },
            { key: 'review', label: busy ? t.sending : t.reviewGame, primary: false, disabled: busy, onClick: () => {
              setBusy(true);
              void run(actions.review, () => undefined).finally(() => setBusy(false));
            } },
            { key: 'again', label: t.playAgain, primary: true, onClick: actions.playAgain },
          ]} />
        )}
      </div>
      <div className="table-switches right">
        {st.players === 3 && toggle('autoKita', t.autoKita)}
        {toggle('autoDiscard', t.autoDiscard)}
        {toggle('noCalls', t.noCalls)}
      </div>
    </>);
  }
  return (
    <div className="rr-room live">
      <div className="game-table">
        <GamePaneHeader brand={t.brand} connected={props.connected} onHome={props.onHome}
          links={view ? [{ value: view.single ? t.singleHand : view.east ? t.eastOnly : t.hanchan }] : []}
          // The desktop app sets its sounds in Settings.
          right={desktop ? undefined : (
            <button type="button" className="sound-button" aria-pressed={soundsOpen} aria-label={t.sounds} title={t.sounds}
              onClick={() => setSoundsOpen(open => !open)}><SoundIcon muted={muted} /></button>
          )} />
        <div className="table-area" ref={board} onPointerDown={peek.onPointerDown}
          onDoubleClick={event => {
            if (arming && !(event.target as Element).closest('button, a, input, label')) setRiichiAt(null);
          }}
          onContextMenu={event => {
            if (arming) { event.preventDefault(); setRiichiAt(null); }
          }}>
          {body}
          {soundsOpen && (
            <div className="popout sounds" role="dialog" aria-label={t.sounds} onPointerDown={e => e.stopPropagation()}>
              <div className="scoreboard-header">
                <h3>{t.sounds}</h3>
                <CloseButton label={t.closeSounds} onClick={() => setSoundsOpen(false)} />
              </div>
              <React.Suspense fallback={null}><SoundSettings host={props.sounds} /></React.Suspense>
            </div>
          )}
        </div>
      </div>
      <div className="live-said" aria-live="polite"><span key={said.n}>{said.text}</span></div>
      {!preview && props.code !== null && view !== null && (
        <React.Suspense fallback={null}><TableSounds key={props.code} host={props.sounds} code={props.code} view={view} connection={props.connection} steps={steps} at={at} left={shown !== null && shown > last} prompt={prompt} /></React.Suspense>
      )}
    </div>
  );
}

/** A speaker with its sound waves, or crossed out while the volume is 0; both take the same room. */
function SoundIcon(props: { muted: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 5.8v4.4h2.8L8 13.6V2.4L3.8 5.8Z" fill="currentColor" />
      <path d={props.muted ? 'M10.6 5.8 15 10.2 M15 5.8 10.6 10.2' : 'M10.4 5.8a3.1 3.1 0 0 1 0 4.4 M12.5 3.6a6.2 6.2 0 0 1 0 8.8'} />
    </svg>
  );
}

function Message(props: { text: string; action?: { label: string; onClick: () => void } }): JSX.Element {
  return (
    <div className="room-message">
      <p role="status">{props.text}</p>
      {props.action && <button type="button" className="action-btn" onClick={props.action.onClick}>{props.action.label}</button>}
    </div>
  );
}

/** A hand's or the game's buttons, filled from the call block's lower right as the calls are: the main one (Next
 * hand, New game) in Skip's slot, where the player's main button stands, as the other games put theirs in the play
 * button's slot. They stay put while the frame is held away. */
function SlotButtons(props: { portrait: boolean; buttons: TableButton[]; note: string | null }): JSX.Element {
  // Named by what each does: a label that changes (Sending) keeps its button and its focus.
  return <TableButtons portrait={props.portrait} of={null} buttons={props.buttons}
    note={props.note && <ErrorBubble text={props.note} above className="live-note" />} />;
}
