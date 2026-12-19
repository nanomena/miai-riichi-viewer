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
import { useEditorKeys } from '../editor/useEditorKeys';
import { useEditorState } from '../editor/useEditorState';
import { useEditorAnalysis } from '../editor/useEditorAnalysis';
import { EditorPalette } from '../editor/EditorPalette';
import type { Choice } from '../editor/EditorPalette';
import React from 'react';
import { CanvasFrame, ErrorBubble, GamePaneHeader, useErrorText, usePlayerErrorText, useStrings } from '@miai/ui';
import type { PlayerErrorCode } from '@miai/ui';
import { ATTACK_ROWS, DEFENCE_ROWS, EDITOR_PORTRAIT } from '../review/roomLayout';
import { AttackPanel, DecisionBoard, DecisionZoom, DefencePanel, MiaiCard, OddsSwitch, useDecisionView } from '../review/DecisionView';
import { getReview } from '../api';
import { useEditorCheck } from '../editor/editorCheck';
import { Board } from '../board/Board';
import type { BoardEdit } from '../board/Board';
import { PositionContext } from '../Viewer';
import { decodeLink, encodeLink } from '../editor/editLink';
import { useSettle } from '../settle';
import {
  openingTurn, seatWindOf, recordTarget, replacedSlot, inHand, viewOf, EMPTY, NEXT_AT, afterOwnCall, blankPosition, declaresNext, canDelete, clearHand, clearPlay, conflictOf,
  deleteAt, forcedCut, frameAfter, handSize, isEmptyAt, jumpTo as jumpToStep, left, meldStep, nextFocus, pickConflict, frameStops,
  sameTarget, seatLines, seen, setCut as setCutAt, settleDraw, stepSeatWind, setTile, stateOf, streamOf,
  rulesOf, tilesAt, turnStepOf, waitsOnClaim,
} from '../editor/editor';
import { EditorControls, RoundTable } from '../editor/EditorPanels';
import type { ConflictReason, Discard, Position, Step as PlayStep, Target } from '../editor/editor';
import { strings } from '../i18n';
import type { RiichiStrings } from '../i18n';
import { reviewPosition } from '../editor/record';
import { policyOnly } from '../review/review';
import { placeOf, seatsOf } from '../board/seats';
import { copiesOf } from '../board/rules';
import type { Review } from '../review/review';
import { analysisAt } from '../review/reviewStep';
import { oddsAt, useModelPreview, useModelReviews } from '../review/models';

type Reason = ConflictReason | 'turn' | 'ended' | 'draw' | 'hand' | 'idle' | 'history';
const REASONS: Record<Reason, keyof RiichiStrings> = {
  postCallCut: 'editPostCallCut', copies: 'conflictCopies', empty: 'conflictEmpty', count: 'conflictCount', riichi: 'conflictRiichi', riichiPending: 'conflictRiichiPending', noten: 'conflictNoten', call: 'conflictCall',
  wall: 'conflictWall', kans: 'conflictKans', other: 'conflictOther', turn: 'conflictTurn', ended: 'conflictEnded',
  draw: 'conflictDraw', hand: 'conflictHand', idle: 'conflictIdle',
  history: 'conflictHistory',
};

const REVIEW_ERRORS: Record<string, PlayerErrorCode> = {
  outside_our_rules: 'log_outside_our_rules', kuikae: 'log_kuikae', missing_information: 'log_missing_information',
  hand_not_rebuilt: 'log_hand_not_rebuilt', ambiguous_record: 'log_ambiguous_record',
};
const UNFINISHED = new Set<Reason>(['empty', 'turn', 'riichiPending']);
/** The position the address names: one copied from the address bar (`#d=`), a review's frame (`?review=<id>&at=<n>`),
 *  or else a blank East 1. */
async function opening(t: RiichiStrings): Promise<Position> {
  if (window.location.hash !== '') {
    let linked: Position | null;
    try {
      linked = await decodeLink(window.location.hash);
    } catch {
      throw new Error(t.editLinkUnreadable);
    }
    if (linked !== null) return linked;
  }
  const params = new URLSearchParams(window.location.search);
  const id = params.get('review');
  if (id !== null) {
    const status = await getReview(id);
    if (status.status !== 'done') throw new Error('The review is not ready.');
    const position = reviewPosition(status.review, id, Number(params.get('at') ?? '1'));
    if (position === null) throw new Error(t.editLinkUnreadable);
    return position;
  }
  const names = params.get('players') === '3' ? [t.player, 'B', 'C'] : [t.player, 'B', 'C', 'D'];
  return blankPosition(0, false, names);
}

export default function EditorPage(props: { navigate: (path: string) => void }): JSX.Element {
  const address = React.useRef(window.location.href);
  const [visit, setVisit] = React.useState(0);
  const settle = useSettle();
  const latest = React.useRef(0); // the newest position asked for, so a slower encoding never overwrites it
  React.useEffect(() => {
    const cancelWrite = () => {
      latest.current++;
      settle.cancel();
    };
    const openAddress = () => {
      if (window.location.href === address.current) return;
      address.current = window.location.href;
      cancelWrite();
      setVisit(n => n + 1);
    };
    window.addEventListener('popstate', openAddress);
    window.addEventListener('hashchange', openAddress);
    return () => {
      window.removeEventListener('popstate', openAddress);
      window.removeEventListener('hashchange', openAddress);
      cancelWrite();
    };
  }, [settle]);
  const keepAddress = React.useCallback((p: Position) => {
    const mine = ++latest.current;
    const opened = window.location.href;
    settle.after(() => {
      encodeLink(p).then(hash => {
        if (mine === latest.current && window.location.href === opened) {
          window.history.replaceState(null, '', `/e${hash}`);
          address.current = window.location.href;
        }
      }).catch(() => undefined);
    });
  }, [settle]);
  return <OpenedPosition key={visit} navigate={props.navigate} onPosition={keepAddress} />;
}

function OpenedPosition(props: { navigate: (path: string) => void; onPosition: (p: Position) => void }): JSX.Element {
  const t = useStrings(strings);
  const errorText = useErrorText();
  const [position, setPosition] = React.useState<Position | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  React.useEffect(() => {
    let active = true;
    opening(t).then(
      p => { if (active) setPosition(p); },
      e => { if (active) setFailed(e instanceof Error && e.message === t.editLinkUnreadable ? e.message : errorText(e)); },
    );
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Opens the address once per visit (keyed by visit); t and errorText change only with the language, which the editor cannot switch.
  }, []);
  if (position === null) {
    return (
      <CanvasFrame portrait={EDITOR_PORTRAIT}>
        <div className="rr-room review editor">
          <aside className="side-panel" />
          <div className="game-table">
            <GamePaneHeader brand={t.brand} connected onHome={() => props.navigate('/')} links={[]} />
            <div className="table-area"><div className="room-message"><p role="status">{failed ?? t.loading}</p></div></div>
          </div>
          <aside className="side-panel" />
        </div>
      </CanvasFrame>
    );
  }
  return <CanvasFrame portrait={EDITOR_PORTRAIT}><Editor initial={position} navigate={props.navigate} analysed={null} declaring={false} onPosition={props.onPosition} /></CanvasFrame>;
}

/** The editor on a position. `analysed` is an analysis already made for it, shown at once (the debug page's), and
 *  `declaring` its riichi already looked into; `onPosition` hears every position the editor stands on. */
export function Editor(props: { initial: Position; navigate: (path: string) => void; analysed: Review | null; declaring: boolean;
  onPosition: (p: Position) => void }): JSX.Element {
  const t = useStrings(strings);
  const errorText = useErrorText();
  const playerErrorText = usePlayerErrorText();
  const state = useEditorState(props.initial);
  const { p, focus, selected, setSelected, displayed, setHandOrder, notice, setNotice } = state;
  const publish = React.useContext(PositionContext);
  React.useLayoutEffect(() => {
    if (!publish) return;
    publish(p);
    return () => publish(null);
  }, [publish, p]);
  const view = viewOf(p);
  const result = useEditorAnalysis(p, props.analysed);
  const { key, busy, waiting, submission, analysis, showing, human } = result;
  const submit = () => { setSelected(null); return result.submit(); };
  const remembered = React.useRef(new Map<number, ReturnType<typeof openingTurn>>());
  // The analysis on the table, as the review page shows a decision (`DecisionView`): its pointer, zoom, riichi looked
  // into, panels and marks.
  const ui = useDecisionView({ hover: null, declaring: props.declaring });
  // The ways of one declaration being chosen on the seat lines.
  const [choosing, setChoosing] = React.useState<Choice | null>(null);
  // The next discard's cut, at a "?".
  const [cutNext, setCutNext] = React.useState(false);
  const leave = () => { result.leave(); ui.leave(); setChoosing(null); };
  // Every edit ends with the draw slot settled: a tile set aside there is drawn once play reaches the viewer's turn.
  const edit: typeof state.edit = (next, target, options) => {
    const changed = state.edit(settleDraw(next), target, options);
    if (changed) { leave(); setCutNext(false); }
    return changed;
  };
  const undo = () => { if (state.canUndo) { state.undo(); leave(); } };
  const undoAction = state.canUndo ? undo : null;
  const redo = () => { if (state.canRedo) { state.redo(); leave(); } };
  const viewer = p.seat;
  const st = React.useMemo(() => {
    const state = stateOf(p, true);
    state.hands[p.seat] = displayed;
    return state;
  }, [p, displayed]);
  const local = React.useMemo(() => conflictOf(p), [p]);
  const counts = React.useMemo(() => seen(p), [p]);
  const rules = rulesOf(p);
  const relName = (seat: number) => [t.selfSeat, t.nextSeat, t.oppositeSeat, t.previousSeat][placeOf(seat, viewer)];
  // The position's comparisons beside the analysis: the switch shows one model at a time, the others' odds as bars
  // beside its own; a new position's analysis starts again from its main model.
  const current = analysis !== null && analysis.key === key ? analysis : null;
  const selectedModels = useModelReviews(current?.id ?? null, current?.main ?? { state: 'pending', progress: null },
    { headers: human.headers, edit: result.request });
  const { shown: models, preview } = useModelPreview(selectedModels);
  const shownReview = models?.current.review ?? null;
  const analysing = showing && selected === null && shownReview !== null;
  const analysed = React.useMemo(() => analysing ? analysisAt(shownReview) : null, [analysing, shownReview]);

  // The play an edit cut after its step, as the notice names it: the discards, and the calls and kans with them.
  const cutNotice = (removed: readonly PlayStep[]) => {
    const discards = removed.filter(s => s.kind === 'discard').length;
    const others = removed.filter(s => s.kind !== 'discard' || s.call !== null).length;
    return discards + others === 0 ? null : t.editCut(discards, others);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- Tells each new position; onPosition is the address writer, made once (useCallback with no deps), or the debug page's no-op.
  React.useEffect(() => { props.onPosition(p); }, [p]);

  // R2: the palette writes into the frame; the frame then moves as `frameAfter` says, else home.
  // Typed and pasted tiles are the same picks, with one undo step for the whole entry.
  const pickAll = (tiles: string[], drawnCut: boolean) => {
    let q = p;
    let order = displayed;
    let target: Target = focus;
    let then: Target | null = selected;
    let notice: string | null = null;
    for (const [index, pai] of tiles.entries()) {
      const armed = index === 0 && cutNext;
      const how = index === 0 && drawnCut ? true : target.kind === 'next' ? armed : undefined;
      const place = recordTarget(q, target, order);
      const reason = pickConflict(q, place, pai, how);
      if (reason !== null) {
        notice = reason === 'copies' ? t.editNoneLeft(t.tileName(pai)) : reason === 'meld' ? t.editMeldTile : t.editPostCallCut;
        break;
      }
      const wasEmpty = isEmptyAt(q, place);
      q = settleDraw(setTile(q, place, pai, how));
      if (target.kind === 'hand') order = replacedSlot(order, target.index, pai, viewOf(q).hand.length);
      then = frameAfter(q, target, wasEmpty, order);
      target = then ?? nextFocus(q);
      if (!inHand(target)) order = viewOf(q).hand;
    }
    if (q !== p) edit(q, then, { notice });
    else {
      setSelected(then);
      setNotice(notice);
    }
    if (inHand(then)) setHandOrder(order);
  };
  // The notice of an edit at step `k`: the play after it goes.
  const cutBy = (k: number) => cutNotice(view.play.slice(k + 1));

  // R3: the seat lines act on one discard (`seatLines`): a call made, changed, or (the same one again) taken back.
  const seats = React.useMemo(() => seatLines(p, focus), [p, focus]);
  const { subjectK } = seats;
  const atNext = focus.kind === 'next';

  // Delete (the key, Backspace too, and the palette's 删除): what the frame holds goes; at the "?", the play's last step,
  // the frame staying at the "?". A right click on a tile of the hand or the draw deletes that tile the same way.
  const place = recordTarget(p, focus, displayed);
  const deletable = canDelete(p, place);
  const remove = (target: Target) => {
    const at = recordTarget(p, target, displayed);
    if (!canDelete(p, at)) return;
    const next = deleteAt(p, at);
    const then = target.kind === 'step' ? null : target.kind === 'hand'
      ? { kind: 'hand' as const, index: Math.min(target.index, viewOf(next).hand.length - 1) } : target;
    edit(next, then, { notice: target.kind === 'step' ? cutBy(target.k) : null });
    if (target.kind === 'hand') setHandOrder(replacedSlot(displayed, target.index, EMPTY, viewOf(next).hand.length));
  };
  const del = () => remove(focus);


  // The review's own check, asked for each position the page finds nothing wrong with: Analyse is offered only once it
  // has passed, so Analyse offered always reviews.
  const clear = local === null;
  const checked = useEditorCheck(key, clear, { seat: p.seat, east: p.east, events: streamOf(p) });
  const conflict = submission?.status === 'refused' ? submission.conflict : checked.status === 'checked' ? checked.conflict : null;
  const checkedReason = conflict === null ? null : (conflict.reason in REASONS ? conflict.reason : 'other') as Reason;
  const reviewError = conflict === null ? undefined : REVIEW_ERRORS[conflict.reason];
  const requestError = result.selection.failed ? t.botReadError : submission?.status === 'failed' ? submission.error : checked.status === 'failed' ? errorText(checked.error) : null;

  // What is missing or wrong, one line: red only for what the position cannot be.
  const reason: Reason | null = local?.reason ?? checkedReason;
  let status: { text: string; bad: boolean } | null = null;
  if (reviewError !== undefined) {
    status = { text: playerErrorText(reviewError), bad: true };
  } else if (reason === 'copies') {
    const overTile = [...counts.keys()].find(pai => left(rules, counts, pai) < 0) ?? '';
    status = { text: t.conflictCopies(t.tileName(overTile), copiesOf(rules, overTile)), bad: true };
  } else if (reason === 'count') {
    status = { text: t.conflictHandLong(view.hand.length - handSize(p)), bad: true };
  } else if (reason !== null && reason !== 'empty' && reason !== 'turn' && reason !== 'riichiPending') {
    status = { text: t[REASONS[reason]] as string, bad: true };
  } else if (notice !== null) {
    status = { text: notice, bad: false };
  } else if (reason === 'empty' && local?.target) {
    const at = local.target;
    status = {
      text: at.kind === 'hand' ? t.missingHand(view.hand.filter(tile => tile === EMPTY).length)
        : at.kind === 'drawn' ? t.missingDraw
        : at.kind === 'dora' ? t.missingIndicators(view.doras.filter(tile => tile === EMPTY).length)
        : at.kind === 'step' && view.play[at.k].kind === 'discard' ? t.missingRiver(relName(view.play[at.k].seat))
        : t.missingKan(relName(at.kind === 'step' ? view.play[at.k].seat : viewer)),
      bad: false,
    };
  } else if (reason === 'riichiPending') {
    status = { text: t.conflictRiichiPending, bad: false };
  } else if (reason === 'turn') {
    status = { text: t.conflictTurn, bad: false };
  } else if (waiting !== null) {
    status = { text: waiting, bad: false };
  } else if (reason === null) {
    // The move the position waits for, read from the play: what the analysis answers.
    const last = view.play[view.play.length - 1];
    status = { text: afterOwnCall(p) ? t.editTurnCall : waitsOnClaim(p) && last !== undefined ? t.editTurnClaim(relName(last.seat))
      : declaresNext(p) ? t.editTurnRiichi : t.editTurnDraw, bad: false };
  }
  const analysable = !result.selection.failed && result.selection.chosen.length > 0 && reason === null && checked.status === 'checked' && !busy;


  // The table: the frame navy; at the river "?" the discard the seat lines act on olive. Red marks what cannot be.
  const wrong = local !== null && !UNFINISHED.has(local.reason) && local.reason !== 'copies' ? local.target : null;
  const over = new Set([...counts.keys()].filter(pai => left(rules, counts, pai) < 0));
  const tooMany = (target: Target) => over.size > 0 && tilesAt(p, recordTarget(p, target, displayed)).some(pai => over.has(pai));
  // Olive marks the discard a call would take; once it is called, there is none to mark.
  const subjectTarget: Target | null = atNext && subjectK !== null ? { kind: 'step', k: subjectK } : null;
  const marks = (target: Target) => [
    !analysing && sameTarget(focus, target) ? 'editing' : '',
    !analysing && sameTarget(subjectTarget, target) ? 'next' : '',
    sameTarget(wrong, target) || tooMany(target) ? 'conflict' : ''].join(' ');
  // A river tile stands for its step of the play (a called one's ghost for its meld); the "?" for the play going on.
  const riverTarget = (at: number): Target => (at === NEXT_AT ? { kind: 'next' } : { kind: 'step', k: at });
  const meldTarget = (seat: number, index: number): Target => ({ kind: 'step', k: meldStep(p, seat, index) ?? -1 });
  const handTarget = (name: string, drawn: boolean, nth: number): Target => {
    if (drawn) return { kind: 'drawn' };
    let copies = -1;
    return { kind: 'hand', index: displayed.findIndex(tile => tile === name && (copies += 1) === nth) };
  };
  const frame = (target: Target | null) => { setSelected(target); setChoosing(null); setCutNext(false); setNotice(null); };
  // A river tile double-clicked: back to the moment it was discarded, the frame on it.
  const jumpTo = (at: number) => {
    if (at === NEXT_AT || view.play[at]?.kind !== 'discard') return;
    const step = view.play[at] as Discard;
    edit(jumpToStep(p, at), { kind: 'step', k: at }, { notice: cutNotice([...view.play.slice(at + 1), ...(step.call !== null ? [step] : [])]) });
  };
  // The ghost in the river still stands for the original discard and its cut.
  const cutAt = (at: number) => {
    if (at === NEXT_AT) {
      setSelected({ kind: 'next' });
      if (forcedCut(p, view.play.length) === null) setCutNext(on => !on);
      return;
    }
    const step = view.play[at];
    if (step?.kind === 'discard') edit(setCutAt(p, at, !step.tsumogiri), { kind: 'step', k: at });
  };
  const stops = frameStops(p, focus, displayed);
  const step = (by: number) => {
    const next = by > 0 ? stops.on : stops.back;
    if (next) frame(next);
  };
  // A go-round back or on (`turnStepOf`), where there is one.
  const going = (by: 1 | -1) => { const to = turnStepOf(p, focus, by); return to === null ? null : () => frame(to); };
  useEditorKeys(!analysing, { choosing: choosing !== null, escape: () => { if (choosing) setChoosing(null); else frame(null); },
    undo, redo, step, del, pickAll, enter: busy ? null : checked.status === 'failed' ? checked.retry : analysable ? submit : null });
  const steps = React.useRef(step);
  steps.current = step;
  const tableArea = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const area = tableArea.current;
    if (area === null) return undefined;
    // A wheel notch is about 100 px; a touchpad's small deltas add up to a step at the same distance.
    let travel = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      travel = Math.sign(travel) === Math.sign(e.deltaY) ? travel + e.deltaY : e.deltaY;
      if (Math.abs(travel) < 50) return;
      travel = 0;
      steps.current(e.deltaY > 0 ? 1 : -1);
    };
    // The table keeps its right click: on a discard it is that discard's cut (Board), elsewhere nothing.
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    area.addEventListener('wheel', onWheel, { passive: false });
    area.addEventListener('contextmenu', onContextMenu);
    return () => { area.removeEventListener('wheel', onWheel); area.removeEventListener('contextmenu', onContextMenu); };
  }, []);
  const boardEdit: BoardEdit = {
    river: at => marks(riverTarget(at)),
    onRiver: at => frame(riverTarget(at)),
    onRiverJump: at => jumpTo(at),
    onRiverCut: at => cutAt(at),
    hand: (name, drawn, nth) => marks(handTarget(name, drawn, nth)),
    onHand: (name, drawn, nth) => frame(handTarget(name, drawn, nth)),
    onHandDelete: (name, drawn, nth) => remove(handTarget(name, drawn, nth)),
    dora: i => marks({ kind: 'dora', index: i }),
    onDora: i => frame({ kind: 'dora', index: i }),
    meld: (seat, index) => marks(meldTarget(seat, index)),
    onMeld: (seat, index) => frame(meldTarget(seat, index)),
    riverHint: t.editRiverHint,
  };


  const [viewBefore, viewAfter] = t.viewOf.split('{name}').map(part => part.trim());
  // A blank position's seats are named as the editor names them; a review's keep their players' names. While the
  // analysis shows, the table has no slot to fill.
  const policy = analysed !== null && policyOnly(analysed.review);
  const shownNames = p.source === null ? seatsOf(rules.players).map(relName) : view.names;
  return (
    <div className={`rr-room review editor${policy ? ' policy-only' : ''}`}>
      {analysed !== null ? (
        !policy && <DefencePanel count={DEFENCE_ROWS} at={analysed} ui={ui} />
      ) : <EditorPalette p={p} focus={focus} place={place} counts={counts} seats={seats} choosing={choosing} setChoosing={setChoosing}
          cutNext={cutNext} cutAt={cutAt} pickAll={pickAll} deletable={deletable} del={del} undo={undoAction}
          edit={edit} cutBy={cutBy} relName={relName} />}

      <div className="game-table">
        <GamePaneHeader brand={t.brand} connected onHome={() => props.navigate('/')}
          links={[
            { label: viewBefore || undefined, value: shownNames[viewer], after: viewAfter || undefined },
            ...(analysed !== null && analysed.review.edited?.belief ? [{ label: t.editHistory, value: t.editOwnDraws }] : []),
            ...(p.source ? [{ label: t.edited, value: <a href={`/r/${p.source}`} className="header-original"
              onClick={e => { e.preventDefault(); props.navigate(`/r/${p.source}`); }}>{t.original}</a> }] : []),
          ]}
          right={(
            // The review's switch for the analysis on the table, in its place always, off while editing.
            <OddsSwitch ui={ui} disabled={analysed === null} />
          )} />
        <div className="table-area" ref={tableArea} onClick={ev => {
          if (!analysing && !(ev.target as Element).closest('button')) frame(null);
        }}>
          {analysed !== null ? <DecisionBoard at={analysed} ui={ui} names={shownNames} models={oddsAt(models, analysed.decision?.at ?? null)} open={false} />
            : <Board sorted={false} state={st} viewer={viewer} names={shownNames} decision={null} models={[]} open={false} hover={ui.hover} onHover={ui.setHover} edit={boardEdit} />}
        </div>
      </div>

      <div className="side-col">
        {analysed !== null ? (
          !policy && <AttackPanel count={ATTACK_ROWS} at={analysed} ui={ui} />
        ) : (
          <div className="side-panel edit-panel" onFocusCapture={() => { if (inHand(selected)) setSelected(null); }}>
            <div className="edit-title">{t.editRound}</div>
            <RoundTable p={p} name={relName} onChange={(q, merge) => edit(q, null, { merge })} onSeat={by => {
              // Openings are kept by the dealer's seat relative to the viewer.
              const n = rules.players;
              const dealer = (n - seatWindOf(p)) % n;
              remembered.current.set(dealer, openingTurn(p));
              const q = stepSeatWind(p, by, remembered.current.get((dealer + (by === 1 ? n - 1 : 1)) % n) ?? null);
              const turn = openingTurn(q).events;
              const discard = turn.find(e => e.type === 'dahai');
              edit(q, by === 1 && discard?.pai === EMPTY ? { kind: 'step', k: 0 }
                : !discard && turn[0]?.actor === q.seat ? { kind: 'drawn' } : null);
            }} />
          </div>
        )}
        <div className="side-panel controls">
          {analysed !== null && models !== null ? <MiaiCard name={models.current.name} at={analysed} ui={ui} /> : (
            <div className="dcard edit-status" role="status">
              {status !== null && <p className={status.bad ? 'edit-conflict' : 'edit-hint'}>{status.text}</p>}
            </div>
          )}
          <div className="side-foot">
            {human.slot}
            {requestError !== null && <ErrorBubble text={requestError} above className="branch-error" />}
            <EditorControls p={p} models={analysed !== null ? selectedModels : null} onPreview={preview} analysable={analysable} filling={submission?.status === 'waiting' ? submission.fill : null} onGame={q => edit(q, null)}
              turn={{ back: going(-1), on: going(1) }}
              stops={stops} frame={frame} selection={result.selection} decisionAt={analysed?.attack?.at ?? null}
              undo={undoAction} redo={state.canRedo ? redo : null}
              onClearHand={view.hand.every(tile => tile === EMPTY) && view.drawn === EMPTY && p.drawSlot === null ? null
                : () => { setHandOrder(null); edit(clearHand(p), { kind: 'hand', index: 0 }); }}
              onClearPlay={view.play.length === 0 && !view.riichiNext ? null
                : () => edit(clearPlay(p), { kind: 'next' }, { notice: t.editPlayCleared })}
              onCheckAgain={checked.status === 'failed' && !busy ? checked.retry : null}
              onAnalyse={() => void submit()} onEdit={() => { result.leave(); ui.leave(); }} />
          </div>
        </div>
      </div>
      <DecisionZoom ui={ui} />
    </div>
  );
}
