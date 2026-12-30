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
import { CloseButton, GamePaneHeader, PanelBoundary, StepIcon, useStrings } from '@miai/ui';
import type { CanvasLayout } from '@miai/ui';
import type { ReviewHover } from '../board/handInteraction';
import { ReviewReport } from './Report';
import { AttackPanel, DecisionBoard, DecisionZoom, DefencePanel, MiaiCard, useDecisionView } from './DecisionView';
import { decisionAt, readReview } from './reviewStep';
import { strings } from '../i18n';
import type { RiichiStrings } from '../i18n';
import { Tipped } from '../board/Tipped';
import { TurnsWindow } from './TurnsWindow';
import { gameChange } from '../board/replay';
import type { HandSummary } from '../board/replay';
import { closeness, modeName, policyOnly } from './review';
import type { Belief } from './review';
import { DrawPanel, FinalPanel, NagashiPanel, WinPanel } from '../board/Settlement';
import { placeNames, tableNames } from '../board/live';
import { useNamesShown } from '../seatNames';
import { NewTabMark } from '../newTab';
import { HoldButton } from './HoldButton';
import { ModelSwitch, useReviewModels } from './ModelSwitch';
import { oddsAt, useModelPreview } from './models';
import type { ModelReviews } from './models';

const WIND_INDEX: Record<string, number> = { E: 0, S: 1, W: 2, N: 3 };

export interface RoomViewProps {
  layout: CanvasLayout;
  initialHover: ReviewHover | null;
  /** The models the review was made by: the current one's review fills the room, the others' odds stand as bars beside its own. */
  models: ModelReviews;
  /** The step to open on, the nearest one past either end; the deal of East 1 when omitted. */
  initialStep?: number;
  initialOpen?: boolean;
  initialHands?: boolean;
  /** Debug frames can start with the panels and decision covered, without changing stored preferences. */
  initialAnalysis?: boolean;
  /** Debug frames can start with the hand's marks off, the same way. */
  initialOdds?: boolean;
  /** The debug page's: the step's riichi already looked into. */
  initialDeclaring?: boolean;
  /** Told each step the room moves to; the one it opens on is the address's own. */
  onStep?: (step: number) => void;
  onHome: () => void;
  /** Playing on from the frame on the table; without it (the debug page) the buttons stay off. */
  branching?: BranchActions;
}

/** Playing a review's hand on from a frame: each takes the point where that many of the game's events have happened. */
function BranchButton(props: { label: string; hint: string; disabled: boolean; onFire: (belief: Belief) => void }): JSX.Element {
  return (
    <Tipped hint={props.hint}>
      <HoldButton className="action-btn" disabled={props.disabled} onHold={() => props.onFire('recorded-draws')}
        onSecondary={() => props.onFire('recorded-wall')}>
        <span>{props.label}</span><NewTabMark />
      </HoldButton>
    </Tipped>
  );
}

export interface BranchActions {
  /** Miai plays the hand out at every seat, its draws after the point under `belief`; the review of that goes on the
   *  desk. The address of the page that asks for it, opened in a new tab; null opens nothing (the debug page). */
  simulate: (at: number, belief: Belief) => string | null;
  /** The player takes the review's seat over at a single-hand table. Its page's address, the same way. */
  takeOver: (at: number, belief: Belief) => string | null;
  /** Return to the review that a simulation or an edit started from. */
  original: (id: string) => void;
  /** The editor on the frame, the seat's own view of the game to be edited: its address, opened in a new tab. */
  edit?: (at: number) => string;
}

/** The frames no hand can be played on from: a win declared, a hand's end, the game's end. */
const ENDED: ReadonlySet<string> = new Set(['declare', 'end', 'nagashi', 'final', 'summary']);

/** What the table area shows instead of a review: waiting, or why there is none. */
export function RoomShell(props: {
  message: React.ReactNode;
  onHome: () => void;
  detail?: React.ReactNode;
  /** Whether the server answered the last request (the header's dot). */
  connected: boolean;
}): JSX.Element {
  const t = useStrings(strings);
  return (
    <div className="rr-room review">
      <aside className="side-panel" aria-label={t.defence} />
      <div className="game-table">
        <GamePaneHeader brand={t.brand} connected={props.connected} onHome={props.onHome} links={[]} />
        <div className="table-area">
          <div className="room-message">
            <p role="status">{props.message}</p>
            {props.detail}
          </div>
        </div>
      </div>
      <aside className="side-panel" aria-label={t.attack} />
    </div>
  );
}

/** A hand's result in the hands table: each win on a line of its own, so a double ron reads as two. */
const SLOT = '\u0000';

/** A result line whose players' names each sit in a box of their own, so a long name is cut short, never the
 * words around it; the whole line is its title. */
function namedLine(line: (...names: string[]) => string, names: string[], key: number): JSX.Element {
  const parts = line(...names.map((_, i) => `${SLOT}${i}${SLOT}`)).split(SLOT);
  return (
    <div className="result-line" key={key} title={line(...names)}>
      {parts.map((part, i) => (i % 2 ? <span className="nm" key={i}>{names[Number(part)]}</span> : part))}
    </div>
  );
}

/** A hand's result in the scoreboard: one line per win, so a double or triple ron takes two or three. */
function handResult(t: RiichiStrings, hand: HandSummary, names: string[]): JSX.Element[] {
  const result = hand.result;
  if (result === null) return [];
  if (result.kind === 'draw') return [<div className="result-line" key={0}>{t.drawReason(result.reason)}</div>];
  return result.wins.map((w, i) => (w.actor === w.target
    ? namedLine(t.wonByTsumo, [names[w.actor]], i)
    : namedLine(t.wonByRon, [names[w.actor], names[w.target]], i)));
}

/** The hands table's column widths, shared by its head and its scrolling rows. */
function HandColumns(): JSX.Element {
  return (
    <colgroup>
      <col style={{ width: '19%' }} /><col style={{ width: '34%' }} /><col style={{ width: '13%' }} />
      <col style={{ width: '17%' }} /><col style={{ width: '17%' }} />
    </colgroup>
  );
}

/** A step button's label with its "◀" or "▶" drawn (StepIcon) rather than typed. */
function stepLabel(label: string): React.ReactNode {
  return label.split(/([◀▶])/).map((part, i) => (
    part === '◀' ? <StepIcon key={i} kind="prev" /> : part === '▶' ? <StepIcon key={i} kind="next" /> : part
  ));
}

function signed(n: number | null): string {
  if (n === null) return '–';
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0';
}

function tone(n: number | null): string {
  if (n === null) return '';
  return n > 0 ? 'pos' : n < 0 ? 'neg' : '';
}

/** The review header keeps these controls available even on steps with no decision. */
function ReviewSwitch({ label, ...input }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>): JSX.Element {
  return (
    <label className="od-switch">
      <input type="checkbox" {...input} />
      <span className="hand-sort-switch" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

export function RoomView(props: RoomViewProps): JSX.Element {
  const t = useStrings(strings);
  // Identity comes from the review, including inherited seats in an edited game.
  const { shown: displayed, preview } = useModelPreview(props.models);
  const versions = useReviewModels(props.models.choices);
  const { seating, current: shown } = displayed!;
  const external = shown.external;
  const read = React.useMemo(() => readReview(shown.review), [shown.review]);
  const { view, byStep } = read;
  const { steps, hands, stepAt } = view;
  const [namesShown, changeNames] = useNamesShown();
  // Simulations name the bot in every seat. Edits can retain player names, so match the editor's seat labels.
  const original = seating.branch?.review ?? seating.edited?.review;
  const showNames = original == null ? namesShown : seating.branch !== undefined;
  const review = React.useMemo(() => ({ ...shown.review,
    names: showNames ? tableNames(steps[0], seating.names, seating.seat, seating.miai_seats, t)
      : placeNames(steps[0], seating.names.length, seating.seat, t) }), [shown.review, steps, seating, showNames, t]);
  const viewer = review.seat;
  // Walk in replay order so a dealer's opening decision can only be a stop once.
  const { handStarts, turnStops, differStops } = React.useMemo(() => {
    const handStarts: number[] = [], turnStops: number[] = [], differStops: number[] = [];
    steps.forEach((s, i) => {
      const opening = hands[s.hand].start === i;
      const gameEnd = s.kind === 'final' || s.kind === 'summary';
      const settlement = s.kind === 'end' || s.kind === 'nagashi' || gameEnd;
      const decision = byStep.get(i);
      if (opening || gameEnd) handStarts.push(i);
      if (decision || settlement) turnStops.push(i);
      if (opening || decision?.matched === false || settlement) differStops.push(i);
    });
    return { handStarts, turnStops, differStops };
  }, [steps, hands, byStep]);
  // A review opens on the deal of East 1, the game from its start; a step asked for past either end is the nearest one.
  // A simulation opens where Miai took the hand over, an edited position on the frame it was edited at.
  const [idx, setIdx] = React.useState(() => (props.initialStep !== undefined
    ? Math.min(Math.max(props.initialStep, 0), steps.length - 1)
    : (review.branch ? stepAt[review.branch.at - 1] : undefined)
      ?? (review.edited ? stepAt[review.edited.focus] : undefined) ?? hands[0]?.start ?? 0));
  const [open, setOpen] = React.useState(props.initialOpen ?? false);
  const [showHands, setShowHands] = React.useState(props.initialHands ?? false);
  const [showTurns, setShowTurns] = React.useState(false);
  const handRows = React.useRef<HTMLDivElement>(null);
  // The decision on the table: any move to a step, this one again included, leaves its pointer, zoom and riichi.
  const ui = useDecisionView({ hover: props.initialHover, analysis: props.initialAnalysis, odds: props.initialOdds, declaring: props.initialDeclaring });

  const { peeking, setPeeking } = ui;
  const st = steps[idx];
  const branchable = !external && props.branching !== undefined && !ENDED.has(st.kind);
  // A branch opens in a new tab at its own address at once, the review staying where it is: that page runs the host's
  // check, asks the server, and goes on to the branch or says why it could not.
  const branch = (action: (at: number, belief: Belief) => string | null, belief: Belief) => {
    const path = action(st.at + 1, belief);
    if (path !== null) window.open(path, '_blank', 'noopener');
  };

  // Opening the hands table brings the hand on the table into view among the rows.
  React.useEffect(() => {
    if (showHands) handRows.current?.querySelector('tr.on')?.scrollIntoView({ block: 'nearest' });
  }, [showHands]);
  // One value a step: the panels' rows, and the zoom they name, hold while it does.
  const at = React.useMemo(() => decisionAt(read, idx), [read, idx]);
  const decisionCovered = !ui.shown.decision && at.attack !== null;
  const go = (i: number | undefined) => { if (i !== undefined) { setIdx(i); ui.leave(); props.onStep?.(i); } };
  // Every way to step runs round: past the review summary it starts again from the top, and before the
  // first stop it wraps to the summary. A list with no other place to go leaves its button off.
  const wrap = (target: number | undefined) => (target === idx ? undefined : target);
  const before = (list: number[]) => wrap([...list].reverse().find(i => i < idx) ?? list[list.length - 1]);
  const after = (list: number[]) => wrap(list.find(i => i > idx) ?? list[0]);

  // Per hand: the judged decisions, how near they are to Miai's moves, the bad moves.
  const perHand = hands.map(() => ({ judged: 0, agreement: 0, bad: 0 }));
  for (const [step, d] of byStep) {
    if (d.matched === null) continue;
    const row = perHand[steps[step].hand];
    row.judged += 1;
    row.agreement += closeness(d);
    row.bad += d.bad ? 1 : 0;
  }

  const toggleHands = () => { setShowHands(v => !v); setShowTurns(false); };
  const toggleTurns = () => { setShowTurns(v => !v); setShowHands(false); };

  const prevStep = wrap((idx - 1 + steps.length) % steps.length);
  const nextStep = wrap((idx + 1) % steps.length);

  // The table steps by hand too: a left click on its empty part or the wheel down goes one step on, the wheel up one
  // step back, though with the scoreboard or the turns open a click on the table only closes them;
  // the arrow keys step (left, right) and go by turn (up, down), and with Shift up and down go by difference.
  // The right button shows the open hands for as long as it is down.
  const keys = React.useRef({ prevStep, nextStep, prevTurn: before(turnStops), nextTurn: after(turnStops), prevDiffer: before(differStops), nextDiffer: after(differStops), windowOpen: false });
  keys.current = { prevStep, nextStep, prevTurn: before(turnStops), nextTurn: after(turnStops), prevDiffer: before(differStops), nextDiffer: after(differStops), windowOpen: showHands || showTurns };
  const table = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const area = table.current;
    if (area === null) return undefined;
    // What the table's clicks and wheel leave alone: controls, and the hands table, which scrolls and opens a hand.
    const ownTarget = (target: EventTarget | null) =>
      target instanceof Element && target.closest('button, a, input, select, textarea, .scoreboard') !== null;
    // A river tile takes only the click (its double click goes to its discard); its right press is the table's.
    const ownPress = (target: EventTarget | null) =>
      ownTarget(target) && !(target instanceof Element && target.closest('.river-tile') !== null);
    // The wheel steps over everything on the table, buttons too (the round's name, the tiles left), but what scrolls itself.
    const ownWheel = (target: EventTarget | null) =>
      target instanceof Element && target.closest('input, select, textarea, .scoreboard') !== null;
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || ownTarget(e.target)) return;
      if (keys.current.windowOpen) {
        setShowHands(false);
        setShowTurns(false);
      } else {
        go(keys.current.nextStep);
      }
    };
    const onContextMenu = (e: MouseEvent) => { if (!ownPress(e.target)) e.preventDefault(); };
    const onMouseDown = (e: MouseEvent) => { if (e.button === 2 && !ownPress(e.target)) setPeeking('hands'); };
    // A wheel notch is about 100 px; a touchpad's small deltas add up to a step at the same distance.
    let travel = 0;
    const onWheel = (e: WheelEvent) => {
      if (ownWheel(e.target) || e.deltaY === 0) return;
      e.preventDefault();
      travel = Math.sign(travel) === Math.sign(e.deltaY) ? travel + e.deltaY : e.deltaY;
      if (Math.abs(travel) < 50) return;
      travel = 0;
      go(e.deltaY > 0 ? keys.current.nextStep : keys.current.prevStep);
    };
    const onKey = (e: KeyboardEvent) => {
      const byDiffer = e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown');
      if (e.altKey || e.ctrlKey || e.metaKey || (e.shiftKey && !byDiffer)) return;
      if (e.key === 'Escape') {
        setShowHands(false);
        setShowTurns(false);
        return;
      }
      if (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable]') !== null) return;
      const moves: Record<string, number | undefined> = byDiffer ? { ArrowUp: keys.current.prevDiffer, ArrowDown: keys.current.nextDiffer }
        : { ArrowLeft: keys.current.prevStep, ArrowRight: keys.current.nextStep,
          ArrowUp: keys.current.prevTurn, ArrowDown: keys.current.nextTurn };
      if (!(e.key in moves)) return;
      e.preventDefault();
      go(moves[e.key]);
    };
    area.addEventListener('click', onClick);
    area.addEventListener('contextmenu', onContextMenu);
    area.addEventListener('mousedown', onMouseDown);
    area.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    return () => {
      area.removeEventListener('click', onClick);
      area.removeEventListener('contextmenu', onContextMenu);
      area.removeEventListener('mousedown', onMouseDown);
      area.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Listens once on the one table element: go only calls setters, and what changes is read through keys.current.
  }, []);

  const pair = (prevLabel: string, prev: number | undefined, nextLabel: string, next: number | undefined) => (
    <>
      <button type="button" className="action-btn" disabled={prev === undefined} onClick={() => go(prev)}>{stepLabel(prevLabel)}</button>
      <button type="button" className="action-btn" disabled={next === undefined} onClick={() => go(next)}>{stepLabel(nextLabel)}</button>
    </>
  );

  const { portrait } = props.layout;
  // A press belongs to the panel where it started. The table and branch controls keep their own gestures.
  const hiddenPanel = (target: EventTarget) => {
    if (!(target instanceof Element)) return null;
    if (!ui.shown.defence && target.closest('.defence')) return 'defence';
    if (!ui.shown.attack && target.closest('.attack')) return 'attack';
    if (decisionCovered && target.closest('.dcard')) return 'decision';
    return null;
  };
  const policy = policyOnly(review);
  const total = review.summary;
  const gamePoints = gameChange(review.events, hands, viewer);
  return (
    <div className={`rr-room review playing${policy ? ' policy-only' : ''}`}
      onMouseDown={e => {
        const panel = hiddenPanel(e.target);
        if (e.button === 2 && panel) setPeeking(panel);
      }}
      onContextMenu={e => { if (hiddenPanel(e.target)) e.preventDefault(); }}>
      {!policy && <DefencePanel portrait={portrait} at={at} ui={ui} />}

      <div className="game-table">
        <GamePaneHeader
          brand={t.brand}
          connected={versions.connected}
          onHome={props.onHome}
          links={[
            // The game's length first, where a game's own header has it, then the style it was read in.
            { value: review.east ? t.eastOnly : t.hanchan },
            ...(review.mode === 'custom' ? [] : [{ value: modeName(t, review.mode) }]),
            ...(original != null && props.branching ? [{
              label: seating.branch ? t.simulated : t.edited,
              value: <a href={`/r/${original}`} className="header-original"
                onClick={e => { e.preventDefault(); props.branching?.original(original); }}>{t.original}</a>,
            }] : []),
          ]}
          right={(
            <>
              {original == null && <Tipped hint={t.namesHint}>
                <ReviewSwitch label={t.navNames} checked={namesShown} onChange={e => changeNames(e.target.checked)} />
              </Tipped>}
              <Tipped hint={t.oddsHint}>
                <ReviewSwitch label={t.navOdds} checked={ui.odds} onChange={e => ui.changeOdds(e.target.checked)} />
              </Tipped>
              <Tipped hint={t.decisionHint(shown.name)}>
                <ReviewSwitch label={t.navDecision} checked={ui.shown.decision} onChange={e => ui.changeShown('decision', e.target.checked)} />
              </Tipped>
            </>
          )}
        />
        <div className="table-area" ref={table}>
          {/* A board that fails to draw a step leaves the note in its place; the panels, the steps and the report run on. */}
          <PanelBoundary name="board" shows={idx}>
            <DecisionBoard portrait={portrait} at={at} ui={ui} names={review.names} models={oddsAt(displayed, at.decision?.at ?? null)} open={open || peeking === 'hands'} onRound={toggleHands} onTurns={toggleTurns}
              onRiverJump={event => go(stepAt[event])} />
          </PanelBoundary>
          {st.kind === 'end' && st.word !== 'draw' && <PanelBoundary name="win panel" shows={idx}><WinPanel review={review} state={st} viewer={viewer} /></PanelBoundary>}
          {st.kind === 'end' && st.word === 'draw' && <PanelBoundary name="draw panel" shows={idx}><DrawPanel review={review} state={st} viewer={viewer} /></PanelBoundary>}
          {st.kind === 'nagashi' && <PanelBoundary name="nagashi panel" shows={idx}><NagashiPanel review={review} state={st} viewer={viewer} /></PanelBoundary>}
          {st.kind === 'final' && <PanelBoundary name="final panel" shows={idx}><FinalPanel review={review} state={st} viewer={viewer} /></PanelBoundary>}
          {st.kind === 'summary' && !showHands && <ReviewReport review={review} hands={hands} />}
          {showTurns && !showHands && (
            <TurnsWindow external={external} review={review} view={view} byStep={byStep} hand={st.hand} step={idx} onGo={at => { go(at); setShowTurns(false); }}
              title={t.roundShort(WIND_INDEX[hands[st.hand].bakaze] ?? 0, hands[st.hand].kyoku)} onClose={() => setShowTurns(false)} />
          )}
          {showHands && (
            // The other games' scoreboard: the game's totals in the header, a row per hand below.
            <div className="popout scoreboard" role="dialog" aria-label={t.scoreboard}>
              <div className="scoreboard-header">
                <h3>{t.scoreboard} · {review.names[viewer]}</h3>
                <div className="scoreboard-header-right">
                  <div className="scoreboard-totals">
                    <span className="totals-label">{t.colPoints}</span>
                    <span className={`totals-value ${tone(gamePoints)}`}>{signed(gamePoints)}</span>
                    <span className="totals-label">{t.colAgreement}</span>
                    <span className="totals-value">{t.rate(total.agreement, total.decisions)}</span>
                    <span className="totals-label">{t.colBadRate}</span>
                    <span className={`totals-value ${total.bad ? 'neg' : ''}`}>{t.rate(total.bad, total.decisions)}</span>
                  </div>
                  <CloseButton label={t.closeScoreboard} onClick={() => setShowHands(false)} />
                </div>
              </div>
              {/* The other games' scoreboard shape: a fixed frame, the column heads still, the hands scrolling
                  under them; one colgroup keeps the two tables' columns together. */}
              <div className="scoreboard-tables">
                <div className="scoreboard-head-wrap">
                  <table className="scoreboard-table sum">
                    <HandColumns />
                    <thead>
                      <tr>
                        <th>{t.colHand}</th><th>{t.colResult}</th><th className="num">{t.colPoints}</th>
                        <th className="num">{t.colAgreement}</th><th className="num">{t.colBadRate}</th>
                      </tr>
                    </thead>
                  </table>
                </div>
                <div className="scoreboard-body-wrap" ref={handRows}>
                  <table className="scoreboard-table sum">
                    <HandColumns />
                    <tbody>
                      {hands.map((hand, i) => {
                        const row = perHand[i];
                        const points = hand.deltas?.[viewer] ?? null;
                        return (
                          <tr key={i} className={`open ${st.hand === i ? 'on' : ''}`} onClick={() => { go(hand.start); setShowHands(false); }}>
                            {/* The round's name is the row's button, for the keyboard; a click anywhere on the row opens it too. */}
                            <td><button type="button" className="row-open">{t.roundShort(WIND_INDEX[hand.bakaze] ?? 0, hand.kyoku)}{hand.honba ? t.honba(hand.honba) : ''}</button></td>
                            <td>{handResult(t, hand, review.names)}</td>
                            <td className={`num ${tone(points)}`}>{signed(points)}</td>
                            <td className="num">{row.judged ? t.rate(row.agreement, row.judged) : '–'}</td>
                            <td className={`num ${row.bad ? 'neg' : ''}`}>{row.judged ? t.rate(row.bad, row.judged) : '–'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="side-col">
        {!policy && <PanelBoundary name="attack panel" shows={idx}><AttackPanel portrait={portrait} at={at} ui={ui} /></PanelBoundary>}
        <div className="side-panel controls">
          <PanelBoundary name="Miai card" shows={idx}>
            {decisionCovered && peeking !== 'decision'
              ? <div className="dcard covered"><span>{t.peekDecision}</span></div>
              : <MiaiCard name={shown.name} at={at} ui={ui} />}
          </PanelBoundary>
          <div className="side-foot">
            {/* One four-column grid: the views, the open hands and the shortcuts, then each way to step back and on, two to a pair. */}
            <div className="nav">
              {/* From the frame on the table: Miai plays the hand out, or the viewer takes the seat over (both held to open, as each
                  sets the server to work), or edits it. */}
              <BranchButton label={t.navSimulate} hint={t.simulateHint} disabled={!branchable}
                onFire={belief => props.branching && branch(props.branching.simulate, belief)} />
              <BranchButton label={t.navTakeOver} hint={t.takeOverHint(st.players - 1)} disabled={!branchable}
                onFire={belief => props.branching && branch(props.branching.takeOver, belief)} />
              <ModelSwitch versions={versions} at={ui.shown.decision ? at.attack?.at ?? null : null} editorOffers={null} models={props.models} onPreview={preview} />
              {/* Editing runs nothing on the server, so it opens on a click. */}
              <Tipped hint={t.editFromHint}>
                <button type="button" className="action-btn"
                  disabled={props.branching?.edit === undefined || st.kind === 'final' || st.kind === 'summary'}
                  onClick={() => { const path = props.branching?.edit?.(st.at + 1); if (path !== undefined) window.open(path, '_blank', 'noopener'); }}>
                  <span>{t.navEdit}</span><NewTabMark />
                </button>
              </Tipped>
              <button type="button" className="action-btn" aria-pressed={showHands}
                onClick={toggleHands}>{t.navScoreboard}</button>
              <button type="button" className="action-btn" aria-pressed={showTurns}
                onClick={toggleTurns}>{t.turns}</button>
              <button type="button" className="action-btn" aria-pressed={open} onClick={() => setOpen(v => !v)}>{t.navOpenHands}</button>
              <span className="nav-help" tabIndex={0} role="img" aria-label={t.shortcutsLabel}>
                ?
                <span className="nav-help-tip" role="tooltip">
                  {t.shortcuts.split('\n').map(line => line.split('|')).map(([keys, what]) => (
                    <span className="nav-help-row" key={keys}><b>{keys}</b><span>{what}</span></span>))}
                </span>
              </span>
              {pair(t.navPrevHand, before(handStarts), t.navNextHand, after(handStarts))}
              {pair(t.navPrevTurn, before(turnStops), t.navNextTurn, after(turnStops))}
              {pair(t.navPrevDiffer, before(differStops), t.navNextDiffer, after(differStops))}
              {pair(t.navPrevStep, prevStep, t.navNextStep, nextStep)}
            </div>
          </div>
        </div>
      </div>
      <DecisionZoom ui={ui} portrait={portrait} />
    </div>
  );
}
