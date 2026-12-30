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
/** The editor's right column: the round's fields and scores above and the controls below. All draw the position and
 *  hand every change back to the editor, which keeps the history and the frame. */

import React from 'react';
import { flushSync } from 'react-dom';
import { useStrings } from '@miai/ui';
import { balancedScore, playersOf, windBlock, viewOf, ROUND_WINDS, roundOf, seatWindOf, setGame, setRound } from './editor';
import type { Position, frameStops, Target } from './editor';
import { strings } from '../i18n';
import type { EditorSelection } from './useEditorAnalysis';
import { ModelPicker, ModelSwitch, useReviewModels } from '../review/ModelSwitch';
import type { ModelReviews } from '../review/models';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

interface StepLimit { off: boolean; title: string | null }
const enabled: StepLimit = { off: false, title: null };

/** A step's triangle, with the amount it moves a score under it. */
function StepButton(props: StepLimit & { label: string; up: boolean; unit: string | null; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className={`action-btn edit-step ${props.up ? 'up' : 'down'}`} disabled={props.off} title={props.title ?? undefined} aria-label={props.label} onClick={props.onClick}>
      <svg viewBox="0 0 14 12" aria-hidden="true"><polygon points={props.up ? '7,1 13,11 1,11' : '1,1 13,1 7,11'} /></svg>
      {props.unit !== null && <span aria-hidden="true">{props.unit}</span>}
    </button>
  );
}

function NumberField(props: { label: string; value: number; onChange: (n: number) => void }): JSX.Element {
  return (
    <input className="edit-value" type="number" value={props.value} aria-label={props.label}
      onChange={ev => props.onChange(Number(ev.target.value) | 0)} />
  );
}

/** A score as the table writes it: the hundreds typed, its two noughts fixed after them, so 25000 is 250 and 00. */
function ScoreField(props: { balance: () => void; label: string; value: number; onChange: (n: number) => void }): JSX.Element {
  const hundreds = String(Math.round(props.value / 100));
  return (
    <label className="edit-value edit-score">
      <span className="edit-digits">
        <span aria-hidden="true">{hundreds}</span>
        <input type="text" inputMode="numeric" value={hundreds} aria-label={props.label}
          onClick={ev => { flushSync(props.balance); ev.currentTarget.select(); }}
          onChange={ev => props.onChange((Number(ev.target.value.replace(/[^0-9-]/g, '')) | 0) * 100)} />
      </span>
      <small aria-hidden="true">00</small>
    </label>
  );
}

/** A line of the table: its name on the palette's first track, one group of buttons over the other three. */
function Line(props: { name: React.ReactNode; section?: boolean; children: React.ReactNode }): JSX.Element {
  return (
    <div className={`edit-line${props.section ? ' edit-section' : ''}`}>
      <span className="edit-head">{props.name}</span>
      <div className="edit-group">{props.children}</div>
    </div>
  );
}

type Direction = -1 | 1;

/** Each round field occupies the same three places. Counters accept typing in the middle; a named value steps up on a
 *  click and down on a right click. */
function RoundStepper({ label, value, step, down, up }: {
  label: string; value: string | JSX.Element; step: (by: Direction) => void; down: StepLimit; up: StepLimit;
}): JSX.Element {
  return (
    <Line name={label}>
      <StepButton label={`${label} −1`} up={false} unit={null} {...down} onClick={() => step(-1)} />
      {typeof value === 'string'
        ? <button type="button" className="action-btn edit-value" aria-label={`${label} ${value}`}
          disabled={up.off && down.off} title={up.title ?? undefined} onClick={() => { if (!up.off) step(1); }}
          onContextMenu={ev => { ev.preventDefault(); if (!down.off) step(-1); }}>{value}</button>
        : value}
      <StepButton label={`${label} +1`} up unit={null} {...up} onClick={() => step(1)} />
    </Line>
  );
}

interface RoundProps { p: Position; onChange: (q: Position, merge?: string) => void }

/** The round's fields and the write that changes some of them. */
function roundEdit({ p, onChange }: RoundProps) {
  const fields = roundOf(p);
  const set = (change: Partial<typeof fields>, merge?: string) => onChange(setRound(p, { ...fields, ...change }), merge);
  return { fields, set };
}

/** The seat's wind, the hand and its counters. Each control edits its own field. */
export function RoundFields(props: RoundProps & { onSeat: (by: Direction) => void }): JSX.Element {
  const t = useStrings(strings);
  const { p } = props;
  const { fields, set } = roundEdit(props);
  const players = playersOf(p.events);
  const counter = (label: string, field: 'honba' | 'kyotaku', min: number) => {
    const n = fields[field];
    const input = (v: number) => set({ [field]: clamp(v, min, 20) }, field);
    return <RoundStepper label={label} value={<NumberField label={label} value={n} onChange={input} />}
      down={{ off: n <= min, title: null }} up={{ off: n >= 20, title: null }} step={by => input(n + by)} />;
  };
  const wind = ROUND_WINDS.indexOf(fields.bakaze);
  const stepHand = (by: Direction) => {
    const next = (wind * players + fields.kyoku - 1 + by + 3 * players) % (3 * players);
    set({ bakaze: ROUND_WINDS[Math.floor(next / players)], kyoku: next % players + 1 });
  };
  const windLimit = (by: Direction): StepLimit => {
    const block = windBlock(p, by);
    return block === null ? enabled : { off: true, title: { called: t.editDealerCalled, kan: t.editDealerKan }[block] };
  };
  return (
    <>
      <RoundStepper label={t.editYourSeat} value={t.winds[seatWindOf(p)]} step={props.onSeat} down={windLimit(-1)} up={windLimit(1)} />
      <RoundStepper label={t.editHand} value={t.round(wind, fields.kyoku)} step={stepHand} down={enabled} up={enabled} />
      {counter(t.editHonba, 'honba', 0)}
      {counter(t.editSticks, 'kyotaku', fields.kyotaku - viewOf(p).kyotaku)}
    </>
  );
}

/** The seats' scores, the viewer's first. Clicking a score balances that seat against the displayed pot. */
export function RoundScores(props: RoundProps & { name: (seat: number) => string }): JSX.Element {
  const t = useStrings(strings);
  const { p, name } = props;
  const { fields, set } = roundEdit(props);
  const players = playersOf(p.events);
  const setScore = (seat: number, score: number, merge?: string) => {
    if (score === fields.scores[seat]) return;
    const scores = [...fields.scores];
    scores[seat] = score;
    set({ scores }, merge);
  };
  return (
    <>
      {Array.from({ length: players }, (_, relative) => {
        const seat = (p.seat + relative) % players;
        const score = fields.scores[seat];
        const step = (by: number) => {
          const amount = `${by > 0 ? '+' : '−'}${Math.abs(by)}`;
          return <StepButton label={`${name(seat)} ${amount}`} up={by > 0} unit={Math.abs(by) === 1000 ? t.editThousand : t.editHundred}
            off={score + by < -99900 || score + by > 199900} title={amount} onClick={() => setScore(seat, score + by)} />;
        };
        return (
          <Line key={relative} section={relative === 0} name={name(seat)}>
            <div className="edit-pair">{step(-1000)}{step(-100)}</div>
            <ScoreField label={`${t.editScores} ${name(seat)}`} value={score} balance={() => setScore(seat, balancedScore(p, fields, seat))}
              onChange={v => setScore(seat, clamp(v, -99900, 199900), `score${seat}`)} />
            <div className="edit-pair">{step(100)}{step(1000)}</div>
          </Line>
        );
      })}
    </>
  );
}

/** Analyse's bar, from the click to the answer: it has come `from` (0 to 1) at `at` (performance.now()) and is full
 *  at `end`; `key` restarts it when the answer's time moves. */
export interface Fill { from: number; at: number; end: number; key: number }

/** The bar as one even sweep that is `from` of the way at its start: a sweep of the whole length, begun that much
 *  before. */
function fillStyle(fill: Fill | null): React.CSSProperties | undefined {
  if (fill === null) return undefined;
  const whole = Math.max(1, fill.end - fill.at) / Math.max(0.01, 1 - fill.from);
  return { '--fill-ms': `${whole}ms`, animationDelay: `${-fill.from * whole}ms` } as React.CSSProperties;
}

function ShortcutsHelp() {
  const t = useStrings(strings);
  return (
    <span className="nav-help edit-help" tabIndex={0} role="img" aria-label={t.shortcutsLabel}>
      ?
      <span className="nav-help-tip" role="tooltip">
        {t.editShortcuts.split('\n').map(line => line.split('|')).map(([keys, what]) => (
          <span className="nav-help-row" key={keys}><b>{keys}</b><span>{what}</span></span>))}
      </span>
    </span>
  );
}

/** What the frame moves by: back and on through the edits, the shortcuts, then the frame's own steps. */
export interface FrameMoves {
  turn: { back: (() => void) | null; on: (() => void) | null };
  stops: ReturnType<typeof frameStops>;
  frame: (target: Target) => void;
  undo: (() => void) | null;
  redo: (() => void) | null;
}

/** The game's line, its last key the analysis, where the review room has its Edit. Under it, on the desktop alone,
 *  `moves`: a portrait editor's frame goes where a tile of the table is touched. While an analysis shows, the three
 *  lines are the model list's, as in the review room. */
export function EditorControls(props: {
  p: Position;
  selection: EditorSelection;
  decisionAt: number | null;
  models: ModelReviews | null;
  onPreview: (number: number | null) => void;
  analysable: boolean;
  /** While the analysis runs, from the click to its answer: Analyse turns, from the left, into the plain button Edit
   *  is. */
  filling: Fill | null;
  onGame: (q: Position) => void;
  moves: FrameMoves | null;
  onAnalyse: () => void;
  onCheckAgain: (() => void) | null;
  onEdit: () => void;
}): JSX.Element {
  const t = useStrings(strings);
  const { p } = props;
  const nav = (label: string, run: (() => void) | null | undefined, key?: string) => (
    <button type="button" className="action-btn" aria-keyshortcuts={key} disabled={!run} onClick={() => run?.()}>{label}</button>
  );
  const { moves, models } = props;
  const versions = useReviewModels(models?.choices ?? []);
  const move = (target: Target | undefined) => target && moves ? () => moves.frame(target) : null;
  return (
    <div className="nav edit-controls">
      <button type="button" className="action-btn" aria-pressed={p.east} aria-label={`${t.gameLength} ${t.eastOnly}`}
        onClick={() => props.onGame(setGame(p, { east: true }))}>{t.eastOnly}</button>
      <button type="button" className="action-btn" aria-pressed={!p.east} aria-label={`${t.gameLength} ${t.hanchan}`}
        onClick={() => props.onGame(setGame(p, { east: false }))}>{t.hanchan}</button>
      {models === null ? <ModelPicker selection={props.selection} busy={props.filling !== null} />
        : <ModelSwitch versions={versions} models={models} onPreview={props.onPreview} at={props.decisionAt} editorOffers={props.selection.offers} />}
      {/* One place for the analysis and the way back to editing: 分析 shows it, 编辑 leaves it. */}
      {props.models !== null
        ? <button type="button" className="action-btn" onClick={props.onEdit}>{t.navEdit}</button>
        : <button type="button" aria-keyshortcuts="Enter" disabled={!props.analysable && props.onCheckAgain === null && props.filling === null}
          aria-disabled={props.filling !== null || undefined} onClick={props.filling === null ? props.onCheckAgain ?? props.onAnalyse : undefined}
          className={`action-btn${props.analysable || props.onCheckAgain !== null || props.filling !== null ? ' action-btn-primary' : ''}${props.filling !== null ? ' analyse-fill' : ''}`}
          key={props.filling === null ? 'analyse' : `analyse-${props.filling.key}`} style={fillStyle(props.filling)}>
          <span>{props.onCheckAgain !== null ? t.editRetryCheck : t.editEvaluate}</span>
        </button>}
      {models === null && moves !== null && <>
        {nav(t.editUndo, moves.undo, 'Control+Z')}
        {nav(t.editRedo, moves.redo, 'Control+Shift+Z')}
        <span aria-hidden="true" />
        <ShortcutsHelp />
        {nav(t.editFirst, move(moves.stops.first))}
        {nav(t.editLast, move(moves.stops.last))}
        {nav(t.editPrevTurn, moves.turn.back)}
        {nav(t.editNextTurn, moves.turn.on)}
        {nav(t.editPrevGap, move(moves.stops.before))}
        {nav(t.editNextGap, move(moves.stops.after))}
        {nav(t.editPrevPlace, move(moves.stops.back), 'ArrowLeft')}
        {nav(t.editNextPlace, move(moves.stops.on), 'ArrowRight')}
      </>}
    </div>
  );
}
