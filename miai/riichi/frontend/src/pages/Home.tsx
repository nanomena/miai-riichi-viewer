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
  ActionWithError,
  ErrorBubble,
  HomeFooter,
  HomeHeader,
  LanguagePicker,
  ThemeCorner,
  frontmatterDate,
  parseFrontmatter,
  useErrorText,
  useStrings,
} from '@miai/ui';
import understandMd from '../understand.md?raw';
import { askReview, createRoom, readLink, tableRequest } from '../api';
import type { GameLength } from '../api';
import { useHealth } from '../health/useHealth';
import { noticeFor } from '../health/health';
import { leaveTables, liveSessions } from './LiveRoom';
import { useHumanCheck } from '../humanCheck';
import { desktop } from '../desktop';
import type { Comparison } from '../desktop';
import { askLocalReviews, askLocalRoom } from '../comparisons';
import { modelRows, reviewName, rowKey, rowsFor, standardRows } from '../modelList';
import type { ModelRow } from '../modelList';
import { ModelChoices } from './ModelChoices';
import type { LibraryEntry } from '../library';
import { strings } from '../i18n';
import { reviewerLabels } from '../reviewerLabels';
import { editorPath, readReviewLog } from '../recordLink';
import { playMemory } from '../board/playMemory';
import { canReadLink, logPlayers, modeAcross, modesFor, pastedKind, pastedLog, pastedReview, stillTyped } from '../review/review';
import type { Players, ReviewMode, TenhouLog } from '../review/review';
import { LATEST_CHANGELOG_DATE } from '../version';
import PlayerSwitch from './PlayerSwitch';
import TenhouDispatch from '../tenhou/TenhouDispatch';

/** The partner credited beside the author in the footer. */
const PARTNER = { name: '@RuBP', href: 'https://github.com/RuBP17' };

/** The day /understand last changed, from its own frontmatter: the date beside its link. */
const UNDERSTAND_UPDATED = frontmatterDate(parseFrontmatter(understandMd).meta.updated);

interface HomeProps {
  navigate: (path: string) => void;
  /** The tab the page opens on. */
  tab: 'play' | 'review';
}

const NAME_LENGTH = 16;

export default function Home(props: HomeProps): JSX.Element {
  const t = useStrings(strings);
  const { library } = useStrings(reviewerLabels);
  const errorText = useErrorText();
  const [text, setText] = React.useState('');
  const [linkLog, setLinkLog] = React.useState<TenhouLog | null>(null);
  const [seat, setSeat] = React.useState<number | null>(null);
  // Selections belong to a table size, even when both catalogs use the same names.
  const [selections, setSelections] = React.useState<Record<Players, readonly string[]>>({
    3: [modesFor(3)[2]], 4: [modesFor(4)[2]],
  });
  // The desktop's model lists, read again whenever the window comes back to the front: another window may change them.
  const [list, setList] = React.useState<{ revision: string; comparisons: Record<Players, Comparison[]> } | null>(null);
  const [listFailed, setListFailed] = React.useState(false);
  React.useEffect(() => {
    if (!desktop) return undefined;
    const bridge = desktop;
    let live = true;
    const read = () => bridge.models().then(
      models => { if (live) { setList({ revision: models.comparisonRevision, comparisons: models.comparisons }); setListFailed(false); } },
      () => { if (live) setListFailed(true); });
    void read();
    window.addEventListener('focus', read);
    return () => { live = false; window.removeEventListener('focus', read); };
  }, []);
  const [busy, setBusy] = React.useState<'link' | 'review' | null>(null);
  // The last request's error, shown beside the button that sent it.
  const [error, setError] = React.useState<{ at: 'link' | 'review'; text: string } | null>(null);
  const human = useHumanCheck();
  const [tab, setTab] = React.useState(props.tab);
  // Whether the log field was left: past that, text that reads as nothing is called wrong even if unfinished.
  const [left, setLeft] = React.useState(false);
  // Set by a paste, for the change it makes: a pasted link is read at once, a typed one by its button.
  const pasting = React.useRef(false);
  // Counts link reads and edits, so only the newest read's answer, for the text still there, is shown.
  const asked = React.useRef(0);
  const importing = React.useRef<AbortController | null>(null);
  const reviewing = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => {
    importing.current?.abort();
    reviewing.current?.abort();
  }, []);
  React.useEffect(() => {
    const follow = () => setTab(window.location.pathname === '/play' ? 'play' : 'review');
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);
  const seatLabel = React.useId();
  const pasteHint = React.useId();
  // The Play tab starts from the last table's settings.
  const [kept] = React.useState(() => playMemory.settings());
  const [name, setName] = React.useState(kept.name);
  const [players, setPlayers] = React.useState<Players>(kept.players);
  const [length, setLength] = React.useState<GameLength>(kept.length);
  const [startStyles] = React.useState<Record<Players, ReviewMode>>(() => ({
    3: modeAcross(kept.style, kept.players, 3), 4: modeAcross(kept.style, kept.players, 4),
  }));
  const [opponents, setOpponents] = React.useState<Record<Players, string>>(startStyles);
  const editor = editorPath(players);
  const [starting, setStarting] = React.useState(false);
  const [playError, setPlayError] = React.useState<string | null>(null);
  // Each tab keeps its own human check, under its own button; both stay mounted so neither widget is lost.
  const playHuman = useHumanCheck();
  const services = human.services ?? playHuman.services;
  const hosted = document.querySelector('meta[name="miai-viewer"]') === null;
  const { health } = useHealth(services?.health === true);
  const notice = noticeFor(health, tab);

  function onPlayers(count: Players): void {
    setPlayers(count);
    const saved = playMemory.settings();
    if (saved.players !== count) {
      playMemory.keepSettings({ ...saved, players: count, style: modeAcross(saved.style, saved.players, count) });
    }
  }

  async function onPlay(): Promise<void> {
    setStarting(true);
    setPlayError(null);
    const shown = name.trim() || t.player;
    try {
      await leaveTables();
      const room = desktop
        ? await askLocalRoom(list!.revision, opponentRow!.index, tableRequest(players, length, list!.comparisons[players][opponentRow!.index].mode, shown), playHuman.headers)
        : await createRoom(tableRequest(players, length, style, shown), playHuman.headers);
      liveSessions.persist(room.room_id, { seat: String(room.your_seat), token: room.your_token });
      // The desktop keeps the Miai mode it played against, a remote opponent leaving the size's style as it was.
      playMemory.keepSettings({ players, length, style, name });
      props.navigate(`/p/${room.room_id}`);
    } catch (e) {
      setPlayError(errorText(e));
      setStarting(false);
    }
  }

  const pasted = pastedLog(text);
  const log = pasted ?? linkLog;
  const kind = pastedKind(text);
  const linkReady = canReadLink(kind, services) || (hosted && kind === 'majsoul' && services === null);
  // The hosted form accepts a pasted Majsoul link while configuration loads. The read itself waits for it.
  const majsoulDisabled = services?.majsoul_links === false;
  const reviewHint = majsoulDisabled ? t.tenhouReviewHint : t.reviewHint;
  const reviewNotice = notice !== null ? t[notice]
    : kind === 'majsoul' && majsoulDisabled ? t.majsoulLogOnly : null;
  const unread = kind === 'neither' && text.trim() !== '' && (left || !stillTyped(text))
    ? (text.trim().startsWith('{') ? t.notALog : t.notALink)
    : !hosted && kind === 'majsoul' && majsoulDisabled ? t.majsoulLogOnly : null;
  const logSeats = log === null ? players : logPlayers(log);
  function catalog(count: Players): ModelRow[] {
    if (!desktop) return standardRows(count);
    return list === null ? [] : modelRows(list.comparisons[count], count);
  }
  const analysisRows = catalog(logSeats);
  const reviewers = rowsFor(analysisRows, 'review');
  const selection = selections[logSeats];
  const reviewerChosen = (row: ModelRow) => selection.includes(row.mode ?? rowKey(row));
  const selected = reviewers.filter(reviewerChosen);
  const chosen = list === null ? [] : selected.map(row => (
    { index: row.index, mode: list.comparisons[logSeats][row.index].mode, name: reviewName(analysisRows, row), external: row.slot.protocol === 'miai' }));
  const playRows = rowsFor(catalog(players), 'play');
  const opponentRow = playRows.find(row => (row.mode ?? rowKey(row)) === opponents[players]) ?? playRows.find(row => row.mode === startStyles[players]);
  const style = opponentRow?.mode ?? startStyles[players];
  const preparing = desktop !== undefined && list === null && !listFailed;
  const listError = desktop !== undefined && listFailed ? t.botReadError : null;
  function pickReviewer(key: string): void {
    setSelections(old => {
      if (!desktop) return { ...old, [logSeats]: [key] };
      const keys = old[logSeats];
      return { ...old, [logSeats]: keys.includes(key) ? keys.filter(each => each !== key) : [...keys, key] };
    });
  }
  function pickOpponent(row: ModelRow): void {
    setOpponents(old => ({ ...old, [players]: row.mode ?? rowKey(row) }));
  }
  const names = log ? Array.from({ length: logSeats }, (_, i) => {
    const name = log.name?.[i];
    return typeof name === 'string' && name.length ? name : `${t.player} ${i + 1}`;
  }) : null;

  // The tab is in the address too (App reads `/play` as the Play tab), without a step of its own in the history.
  function onTab(next: 'play' | 'review'): void {
    importing.current?.abort();
    if (importing.current) setBusy(null);
    setTab(next);
    window.history.replaceState(window.history.state, '', `${next === 'play' ? '/play' : '/'}${window.location.search}`);
  }

  function onText(value: string): void {
    const fromPaste = pasting.current;
    pasting.current = false;
    setText(value);
    setLinkLog(null);
    setError(null);
    setLeft(false);
    importing.current?.abort();
    asked.current += 1;
    if (busy === 'link') setBusy(null);
    const next = pastedLog(value);
    if (next === null) setSeat(null);
    else {
      const count = logPlayers(next);
      onPlayers(count);
      if (seat !== null && seat >= count) setSeat(null);
    }
    if (fromPaste) {
      const source = pastedKind(value);
      if (source === 'review') void onOpenReview(value);
      if (busy !== 'review' && (source === 'link' || source === 'majsoul')) void onReadLink(value);
    }
  }

  async function onOpenReview(link: string): Promise<void> {
    const path = pastedReview(link)!;
    if (hosted) {
      props.navigate(path);
      return;
    }
    importing.current?.abort();
    const request = new AbortController();
    importing.current = request;
    setBusy('link');
    setError(null);
    // The game and seat the review is of fill the form; the models chosen here analyse it once asked.
    try {
      const record = await readReviewLog(path, request.signal);
      if (!request.signal.aborted) {
        setLinkLog(record.log);
        onPlayers(logPlayers(record.log));
        setSeat(record.seat);
      }
    } catch {
      if (!request.signal.aborted) setError({ at: 'link', text: t.reviewImportFailed });
    } finally {
      if (!request.signal.aborted) setBusy(null);
      if (importing.current === request) importing.current = null;
    }
  }

  function onPaste(): void {
    pasting.current = true;
    // A paste that changes nothing makes no change event: the flag goes with the paste either way.
    window.setTimeout(() => { pasting.current = false; }, 0);
  }

  async function onReadLink(link: string): Promise<void> {
    const reading = ++asked.current;
    setBusy('link');
    setError(null);
    try {
      if (pastedKind(link) === 'majsoul') {
        const configured = services ?? await human.configuration();
        if (reading !== asked.current || !configured.majsoul_links) return;
      }
      const answer = await readLink(link.trim(), human.headers);
      if (reading !== asked.current) return;
      // The server declares the log it read as an open object; it is the tenhou.net/6 log the link names.
      const record = answer.log as TenhouLog;
      setLinkLog(record);
      onPlayers(logPlayers(record));
      setSeat(answer.seat);
    } catch (e) {
      if (reading !== asked.current) return;
      setError({ at: 'link', text: errorText(e) });
    } finally {
      if (reading === asked.current) setBusy(null);
    }
  }

  // A game opened from the desktop library: its history entry names it (Library.tsx), and it loads as pasted JSON
  // does, its size setting the seats. Back and Forward to this entry mount the page again and load it again.
  React.useEffect(() => {
    if (!desktop) return;
    const libraryGame = (window.history.state as { libraryGame?: Pick<LibraryEntry, 'id'> } | null)?.libraryGame;
    if (libraryGame === undefined) return;
    const reading = ++asked.current;
    setBusy('link');
    desktop.gameLog(libraryGame.id).then(record => {
      if (reading !== asked.current) return;
      onText(JSON.stringify(record));
      setBusy(null);
    }, () => {
      if (reading !== asked.current) return;
      setError({ at: 'link', text: t.libraryLoadFailed });
      setBusy(null);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount, that is per history entry; a language change must not reload it
  }, []);

  async function onReview(): Promise<void> {
    if (log === null || seat === null) return;
    const request = new AbortController();
    reviewing.current = request;
    setBusy('review');
    setError(null);
    let id: string;
    try {
      // The desktop asks every chosen model, each its own review; the review room shows the first it accepted.
      id = desktop ? await askLocalReviews(list!.revision, chosen, { log, seat }, human.headers)
        : (await askReview(log, seat, selected[0].mode!, human.headers, request.signal)).id;
    } catch (e) {
      if (request.signal.aborted) return;
      setError({ at: 'review', text: errorText(e) });
      setBusy(null);
      return;
    } finally {
      // Navigating unmounts Home. Only a submission still in flight belongs to its cleanup.
      reviewing.current = null;
    }
    if (!request.signal.aborted) props.navigate(`/r/${id}`);
  }

  const guide = hosted && (
    <div>
      <p>
        <a href="/understand" onClick={e => { e.preventDefault(); props.navigate('/understand'); }}>{t.understandLink}</a>
      </p>
      <p className="home-doc-date">{t.understandUpdated(UNDERSTAND_UPDATED)}</p>
    </div>
  );

  return (
    <div className="page page-home">
      <div className="riichi-home-heading">
        <HomeHeader title={<>{t.homeTitle}<span className="beta-badge">{hosted ? t.beta : t.localEdition}</span></>} />
        <PlayerSwitch players={players} onPlayers={onPlayers} />
      </div>

      <div className="choices home-tabs" role="group" aria-label={t.homeTabs}>
        <button type="button" aria-pressed={tab === 'review'} onClick={() => onTab('review')}>{t.tabReview}</button>
        <button type="button" aria-pressed={tab === 'play'} onClick={() => onTab('play')}>{t.tabPlay}</button>
      </div>

      <section className="card-panel" hidden={tab !== 'play'}>
        {hosted && <div className="home-doc-links">{guide}</div>}
        <label className="field">
          <span>{t.displayName}</span>
          <input type="text" value={name} maxLength={NAME_LENGTH} placeholder={t.player} spellCheck={false} onChange={e => setName(e.target.value)} />
        </label>
        <div className="field">
          <div className="choices" role="group" aria-label={t.gameLength}>
            <button type="button" aria-pressed={length === 'single'} onClick={() => setLength('single')}>{t.singleHand}</button>
            <button type="button" aria-pressed={length === 'east'} onClick={() => setLength('east')}>{t.eastOnly}</button>
            <button type="button" aria-pressed={length === 'hanchan'} onClick={() => setLength('hanchan')}>{t.hanchan}</button>
          </div>
        </div>
        <div className="field">
          <ModelChoices preparing={preparing} label={t.opponents} rows={playRows} chosen={row => row === opponentRow} onPick={pickOpponent} disabled={starting} />
          <p className="home-block-hint">{players === 4 ? t.rulesLine : t.rulesLineThree}</p>
        </div>
        <div className="link-anchor">
          <ActionWithError error={playError ?? listError ?? (notice !== null && tab === 'play' ? t[notice] : null)}>
            <button type="button" className="primary-button" disabled={starting || opponentRow === undefined} onClick={onPlay}>
              {starting ? t.starting : t.playStart}
            </button>
          </ActionWithError>
          {playHuman.slot}
        </div>
        {hosted && <TenhouDispatch players={players} east={length === 'single' ? null : length === 'east'} style={style} />}
      </section>

      <section className="card-panel" hidden={tab !== 'review'}>
        {hosted && <div className="home-doc-links">{guide}</div>}
        {hosted && (
          <div className="notice-anchor">
            <p className="home-block-hint review-source">
              <span aria-hidden="true">{t.reviewHint}</span>
              <span role="status">{reviewHint}</span>
            </p>
            {tab === 'review' && reviewNotice !== null && <ErrorBubble text={reviewNotice} className="health-notice" above />}
          </div>
        )}
        <label className="field">
          <span>{t.gameLog}</span>
          <textarea rows={2} aria-describedby={hosted ? pasteHint : undefined} value={text} spellCheck={false} placeholder={t.logPlaceholder} onPaste={onPaste} onChange={e => onText(e.target.value)} onBlur={() => setLeft(true)} />
        </label>
        {hosted && <p id={pasteHint} className="home-block-hint">{t.majsoulPasteHint}</p>}
        {/* Always in its place: usable only for a link not read yet. The human check opens under it when needed. */}
        <div className="log-actions">
          {desktop && <a className="secondary-button" href="/library" onClick={e => { e.preventDefault(); props.navigate('/library'); }}>{library}</a>}
          <ActionWithError error={error?.at === 'link' ? error.text : unread}>
            <button type="button" className="secondary-button" disabled={kind === 'review' ? busy !== null || linkLog !== null : !linkReady || linkLog !== null || busy !== null}
              onClick={() => (kind === 'review' ? onOpenReview(text) : onReadLink(text))}>
              {busy === 'link' ? t.readingLink : t.readLink}
            </button>
          </ActionWithError>
          <a className="secondary-button" href={editor} onClick={e => { e.preventDefault(); props.navigate(editor); }}>{t.editorLink}</a>
          {human.slot}
        </div>
        <div className="field">
          <span id={seatLabel}>{t.player}</span>
          <div className="choices" role="group" aria-labelledby={seatLabel}>
            {Array.from({ length: logSeats }, (_, i) => (
              <button type="button" key={i} title={names?.[i]} aria-pressed={seat === i} disabled={names === null} onClick={() => setSeat(i)}>
                <span className="choices-tag">{t.winds[i]}</span>
                <span>{names ? names[i] : '—'}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <ModelChoices preparing={preparing} label={t.models} rows={reviewers} chosen={reviewerChosen} onPick={row => pickReviewer(row.mode ?? rowKey(row))} disabled={busy !== null} />
        </div>
        {hosted && <p className="home-block-hint">{t.reviewRulesLine}</p>}
        <ActionWithError error={error?.at === 'review' ? error.text : listError}>
          <button type="button" className="primary-button" disabled={log === null || seat === null || busy !== null || selected.length === 0} onClick={onReview}>
            {busy === 'review' ? t.sending : t.reviewStart}
          </button>
        </ActionWithError>
      </section>

      {hosted ? (
        <HomeFooter navigate={props.navigate} updated={LATEST_CHANGELOG_DATE} partner={PARTNER} />
      ) : !desktop && (
        <footer className="home-footer">
          <LanguagePicker />
          <ThemeCorner />
        </footer>
      )}
    </div>
  );
}
