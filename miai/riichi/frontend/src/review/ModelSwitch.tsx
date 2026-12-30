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
import { useStrings } from '@miai/ui';
import { getReviewModel, unreachable } from '../api';
import { desktop } from '../desktop';
import { strings } from '../i18n';
import type { EditorSelection } from '../editor/useEditorAnalysis';
import { Tile } from '../board/Tile';
import { actionOf } from './DecisionCard';
import type { BotMode } from '../generated/contract';
import { modeName } from './review';
import { decisionByAt, type ModelChoice, type ModelReviews } from './models';
import { addComparison, reviewOffers, type Offer } from '../comparisons';
import { ReviewProgress } from './ReviewProgress';
import { HoldButton } from './HoldButton';

/** The same rows select analysis inputs and show completed readings. */
function Reading({ name, mode, choice, at, legacy }: { legacy: boolean; name: string; mode: BotMode | null; choice: ModelChoice | null; at: number | null }) {
  const t = useStrings(strings);
  const pick = choice?.state === 'ready' && at !== null ? decisionByAt(choice.review).get(at)?.options[0] : undefined;
  const wide = mode === null || mode === 'custom';
  return <>
    <span className={wide && !legacy ? 'model-wide' : ''}>{name}</span>
    {legacy ? <span className="model-mode">{t.modelLegacy}</span>
      : !wide && <span className="model-mode">{modeName(t, mode)}</span>}
    {choice?.state === 'pending' && <span className="model-status" role="status">
      {choice.progress?.status === 'queued' ? t.modelQueued(choice.progress.ahead) : t.modelPending}
    </span>}
    {choice?.state === 'failed' && <span className="model-status">{t.modelFailed}</span>}
    {pick && <>
      <span className="model-pick">{pick.event.type === 'dahai' ? <Tile name={pick.event.pai!} size="cm" /> : actionOf(t, pick).verb}</span>
      <span className="model-percent">{(100 * pick.p).toFixed(1)}%</span>
    </>}
  </>;
}

/** Hover opens a temporary list. A click keeps it open, including on touch screens. */
function useModelMenu(persistent: boolean) {
  const [state, setState] = React.useState<'closed' | 'hover' | 'pinned'>('closed');
  const open = persistent || state !== 'closed';
  const box = React.useRef<HTMLDivElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const selectedRow = () => menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]');
  function close() {
    setState('closed');
    button.current?.focus({ preventScroll: true });
  }

  React.useLayoutEffect(() => {
    if (state === 'closed') return;
    // A diagonal path from the key to either end of the first row crosses neighbouring keys.
    const grid = box.current?.closest('.nav');
    const leaveGrid = () => setState('closed');
    if (state === 'hover') grid?.addEventListener('pointerleave', leaveGrid);
    else selectedRow()?.focus();
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setState('closed');
    };
    // A hover alone leaves keyboard focus where it was.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setState('closed');
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      grid?.removeEventListener('pointerleave', leaveGrid);
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [state]);

  const container = {
    ref: box,
    onBlur: (e: React.FocusEvent) => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setState('closed');
    },
    onKeyDown: open ? (e: React.KeyboardEvent) => menuKeys(e, menu.current!, close) : undefined,
  };
  const trigger = {
    ref: button,
    'aria-haspopup': persistent ? undefined : 'menu' as const,
    'aria-expanded': persistent ? undefined : open,
    onPointerEnter: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType !== 'mouse' || e.currentTarget.disabled) return;
      if (persistent) menu.current!.scrollTop = 0;
      else if (!open) setState('hover');
    },
    onClick: () => {
      if (persistent) selectedRow()?.focus();
      else setState(state === 'pinned' ? 'closed' : 'pinned');
    },
  };
  return { open, container, trigger, menu, selectedRow, close };
}

export function ModelPicker({ selection, busy }: { selection: EditorSelection; busy: boolean }) {
  const t = useStrings(strings);
  const { open, container, trigger, menu } = useModelMenu(false);
  return <div className="model-switch-box" {...container}>
    <button className="action-btn model-switch" type="button" disabled={busy || !selection.offers.length}
      aria-label={`${t.modelSwitch} ×${selection.chosen.length}`} {...trigger}>
      {t.modelShort} ×{selection.chosen.length}
    </button>
    {open && <div className="model-popover">
      <div className="model-menu" role="menu" aria-label={t.modelSwitch} ref={menu}>
        {selection.offers.map(offer => <button type="button" key={offer.local?.index ?? offer.mode}
          role="menuitemcheckbox" aria-checked={selection.chosen.includes(offer)} title={offer.name} onClick={() => selection.toggle(offer)}>
          <Reading legacy={false} name={offer.name} mode={offer.external ? null : offer.mode} choice={null} at={null} />
        </button>)}
      </div>
    </div>}
  </div>;
}

function menuKeys(event: React.KeyboardEvent, menu: HTMLDivElement, close: () => void) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? at + 1 : (at <= 0 ? items.length : at) - 1;
  items[next % items.length]?.focus();
}

// Keep the table available while looking up the completed readings. A failed lookup is never a legacy verdict.
export function useReviewModels(choices: ModelChoice[]) {
  const ids = choices.flatMap(choice => choice.state === 'ready' && choice.id && !choice.external ? [choice.id] : []).join(',');
  const [previous, setPrevious] = React.useState<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = React.useState('');
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!ids) return;
    let controller: AbortController | undefined;
    const timers = new Set<number>();
    function stop() {
      controller?.abort();
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
      setAnswered('');
    }
    function check() {
      controller = new AbortController();
      const { signal } = controller;
      const waiting = new Set(ids.split(','));
      const errors = new Set<string>();
      setFailed(false);
      async function lookup(id: string): Promise<void> {
        try {
          const { legacy } = await getReviewModel(id, signal);
          if (signal.aborted) return;
          setPrevious(old => {
            const next = new Set(old);
            if (legacy) next.add(id);
            else next.delete(id);
            return next;
          });
          errors.delete(id);
        } catch (error) {
          if (signal.aborted) return;
          errors.add(id);
          if (unreachable(error)) {
            setFailed(true);
            const timer = window.setTimeout(() => { timers.delete(timer); void lookup(id); }, 3000);
            timers.add(timer);
            return;
          }
        }
        setFailed(errors.size > 0);
        waiting.delete(id);
        if (!waiting.size) setAnswered(ids);
      }
      for (const id of waiting) void lookup(id);
    }
    if (desktop || navigator.onLine) check();
    if (!desktop) {
      window.addEventListener('offline', stop);
      window.addEventListener('online', check);
    }
    return () => {
      window.removeEventListener('offline', stop);
      window.removeEventListener('online', check);
      stop();
    };
  }, [ids]);
  return { connected: answered === ids, isLegacy: (choice: ModelChoice) => choice.state === 'ready' && !choice.external && choice.id !== null && previous.has(choice.id), failed };
}

/** Completed analyses switch on click. Only a deliberate hold sends the record to another model. */
export function ModelSwitch(props: { versions: ReturnType<typeof useReviewModels>; models: ModelReviews; at: number | null; editorOffers: Offer[] | null; onPreview: (number: number | null) => void }): JSX.Element {
  const t = useStrings(strings);
  const { choices, current, choose, source } = props.models;
  const { onPreview } = props;
  const pending = choices.filter(choice => choice.state === 'pending');
  const status = pending.map(item => {
    const label = item.progress?.status === 'queued' ? t.queued(item.progress.ahead) : t.modelPending;
    return `${item.name} · ${label}`;
  });
  const busy = pending.length > 0 || source?.busy === true;
  const editor = props.editorOffers !== null;
  const { open, container, trigger, menu, selectedRow, close } = useModelMenu(editor);
  const [catalog, setOffers] = React.useState<Offer[]>([]);
  const [failed, setFailed] = React.useState(false);
  const players = current.review.names.length === 3 ? 3 : 4;
  const offers = props.editorOffers ?? catalog;
  const id = editor ? null : source?.id;
  React.useEffect(() => {
    if (!id) return;
    let live = true;
    setFailed(false);
    void reviewOffers(players).then(rows => { if (live) setOffers(rows); }, () => { if (live) setFailed(true); });
    return () => { live = false; setOffers([]); };
  }, [players, id]);
  React.useLayoutEffect(() => {
    if (open) return () => onPreview(null);
  }, [open, onPreview]);
  const { isLegacy, failed: modelFailed } = props.versions;
  const legacy = isLegacy(current);
  const marker = legacy && (
    <svg className="model-legacy" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3v6h6 M3.5 9a9 9 0 1 1 .4 7 M12 7v5l3 2" />
    </svg>
  );
  const currentLabel = legacy ? `${current.name} · ${t.modelLegacy}` : current.name;
  if (choose === null) return <span className="model-switch model-switch-fixed" title={currentLabel}>{legacy ? t.modelLegacy : current.name}</span>;

  // Group only the menu. The model numbers and the tile bars keep their original order.
  const entries: { choice: ModelChoice | null; offer: Offer | undefined }[] = [];
  for (const offer of offers) {
    const choice = choices.find(item => item.external === offer.external && item.name === offer.name
      && !isLegacy(item)) ?? null;
    if (source || choice) entries.push({ choice, offer });
  }
  for (const choice of choices) {
    if (!entries.some(row => row.choice === choice)) entries.push({ choice, offer: undefined });
  }

  // Pair a saved reading with its replacement. Switching between them must not move either row.
  const previous = choices.find(isLegacy);
  const replacement = (offer: Offer) => previous && !offer.external && offer.name === previous.name;
  const priority = ({ choice, offer }: typeof entries[number]) => {
    if (choice === previous) return 3;
    if (offer && replacement(offer)) return 2;
    return choice?.state === 'ready' ? 1 : 0;
  };
  entries.sort((a, b) => priority(b) - priority(a));

  function rowCenter(button: HTMLButtonElement) {
    return button.offsetTop - menu.current!.scrollTop + button.offsetHeight / 2;
  }

  function leave() {
    onPreview(null);
    trigger.ref.current?.focus({ preventScroll: true });
  }

  // Pointer and keyboard share the focused row so Enter always acts on the preview.
  function hover(event: React.MouseEvent<HTMLButtonElement>) {
    event.currentTarget.focus({ preventScroll: true });
  }

  function scroll() {
    const focused = menu.current!.querySelector<HTMLButtonElement>('button:focus-visible');
    if (!focused) return leave();
    const top = rowCenter(focused);
    if (top < 0 || top > menu.current!.clientHeight) return leave();
  }

  return (
    <div className="model-switch-box" {...container}>
      <button type="button" className="action-btn model-switch" aria-label={[`${t.modelSwitch} ×${entries.length}`, currentLabel, ...status].join(' · ')}
        {...trigger}>
        {t.modelShort}{marker || ` ×${entries.length}`}
        {pending.length > 0 && <span className="model-jobs" aria-hidden="true">
          {pending.map(({ number, progress, name }) => progress === null
            ? <span key={number} className="model-submitting" />
            : <ReviewProgress key={`${number}:${progress.status}`} elapsed={progress.elapsed} estimate={progress.estimate}
                waiting={progress.status === 'queued'} label={name} />)}
        </span>}
      </button>
      {open && (
        <div className="model-popover">
          <div className="model-menu" role="menu" ref={menu} aria-label={t.modelSwitch} onScroll={scroll}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) onPreview(null); }}>
            {entries.map(({ choice, offer }) => {
              if (source && offer && (!choice || choice.state === 'failed')) {
                const model = offer.external || offer.mode === 'custom' ? offer.name : `${offer.name} · ${modeName(t, offer.mode)}`;
                const label = choice ? `${t.modelFailed} · ${t.modelHold}` : t.modelHold;
                return (
                  <HoldButton key={`ask-${offer.local?.index ?? offer.mode}`} role="menuitemradio" tabIndex={editor ? -1 : 0} aria-checked={false}
                    aria-label={`${model} · ${label}`} className={!choice && replacement(offer) ? 'model-new model-renew' : 'model-new'}
                    title={offer.name} onMouseEnter={hover} onMouseLeave={leave} onFocus={() => onPreview(null)}
                    disabled={busy} onSecondary={null}
                    onHold={() => {
                      leave();
                      selectedRow()?.focus({ preventScroll: true });
                      void addComparison(source.id, source.main, source, offer, choice?.number ?? null);
                    }}>
                    <Reading legacy={false} name={offer.name} mode={offer.external ? null : offer.mode} choice={choice} at={null} />
                    <span className="model-status model-add">{t.modelHold}</span>
                  </HoldButton>
                );
              }
              if (!choice) return null;
              const reveal = () => onPreview(choice.state === 'ready' ? choice.number : null);
              return (
                <button type="button" role="menuitemradio" tabIndex={editor ? -1 : 0} key={choice.number}
                  title={isLegacy(choice) ? `${choice.name} · ${t.modelLegacy}` : choice.name} aria-checked={choice.number === current.number}
                  onMouseEnter={hover} onMouseLeave={leave} onFocus={reveal} disabled={choice.state !== 'ready'}
                  onClick={() => { choose(choice.number); if (!editor) close(); }}>
                  <Reading legacy={isLegacy(choice)} name={choice.name} mode={choice.external ? null : choice.review?.mode ?? offer?.mode ?? null}
                    choice={choice} at={props.at} />
                </button>
              );
            })}
          </div>
          {(failed || modelFailed) && <span className="nav-help-tip model-hint" role="alert">{failed ? t.botReadError : t.modelVersionError}</span>}
        </div>
      )}
    </div>
  );
}
