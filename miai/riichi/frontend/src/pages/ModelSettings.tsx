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
import { CloseButton, useStrings } from '@miai/ui';
import { strings } from '../i18n';
import type { BotAddress, Comparison, DesktopBridge } from '../desktop';
import { modelDetails, modelRows, rowKey, withoutRow, withServed } from '../modelList';
import type { Players } from '../review/review';
import { reviewerLabels } from '../reviewerLabels';
import PlayerSwitch from './PlayerSwitch';
import { SettingsTable } from '../settingsTable';

type ModelBridge = Pick<DesktopBridge, 'saveComparisons' | 'probe' | 'cancelProbe'>;

/** The comparison lists the app stores for both sizes. */
export type StoredComparisons = Record<Players, Comparison[]>;

type Failure = 'botConnectError' | 'botUnavailable' | 'botSaveError' | 'modelsPresent';

/** The models of each table size in one table, the size picked on the block's line: a row per model, each with its own
 *  identity and goal or address. Settings only adds and removes models: which ones analyse a game, and which one plays, is chosen
 *  on the home page each time. The row after the last entry adds the models a MIAI Remote address serves, its form in
 *  that row. Nothing outside the box moves: the rows scroll inside it, and an error floats under it. */
export function ModelSettings(props: { stored: StoredComparisons | null; bridge: ModelBridge; version: string | null }): JSX.Element {
  const { bridge } = props;
  const t = useStrings(strings);
  const sizes = useStrings(reviewerLabels);
  const [players, setPlayers] = React.useState<Players>(4);
  const [saved, setSaved] = React.useState<StoredComparisons | null>(null);
  const stored = saved ?? props.stored;
  const [saving, setSaving] = React.useState(false);
  // Whether an address is being asked for its models.
  const [checking, setChecking] = React.useState(false);
  const [failed, setFailed] = React.useState<{ key: Failure } | { key: 'botDuplicates'; count: number } | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [host, setHost] = React.useState('127.0.0.1');
  const [port, setPort] = React.useState('');
  const probe = React.useRef<AbortController | null>(null);
  const body = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => () => probe.current?.abort(), []);
  // The form opens in the last row: it comes into view at the box's foot.
  React.useEffect(() => {
    if (adding && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [adding]);

  const busy = saving || checking;
  const items = stored?.[players] ?? [];
  const rows = modelRows(items, players);
  const integrated = items.some(item => item.slot.protocol !== 'miai');
  const size = players === 4 ? sizes.fourPlayer : sizes.threePlayer;
  const error = failed === null ? null : failed.key === 'botDuplicates' ? t.botDuplicates(failed.count) : t[failed.key];
  const engine = stored === null ? t.preparingModels : integrated ? `Mikiri (Miai ${props.version})` : `Mikiri · ${t.engineUnsupported}`;
  async function saveList(next: Comparison[]): Promise<boolean> {
    setSaving(true);
    try {
      await bridge.saveComparisons(players, next);
      setSaved({ ...stored!, [players]: next });
      return true;
    } catch {
      setFailed({ key: 'botSaveError' });
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function connect() {
    const address: BotAddress = { protocol: 'miai', host, port: Number(port) };
    // One probe at a time, cancelled by Stop, another size, or leaving the page.
    const control = new AbortController();
    probe.current = control;
    control.signal.addEventListener('abort', () => bridge.cancelProbe(players));
    setFailed(null);
    setChecking(true);
    const found = await bridge.probe(players, address).catch(() => null);
    if (control.signal.aborted) return;
    probe.current = null;
    setChecking(false);
    if (found === null) return setFailed({ key: 'botConnectError' });
    if (found.models.length === 0) {
      return setFailed(found.duplicates > 0 ? { key: 'botDuplicates', count: found.duplicates } : { key: 'botUnavailable' });
    }
    const next = withServed(items, address, found.models);
    if (next.added === 0) return setFailed({ key: 'modelsPresent' });
    if (!(await saveList(next.items))) return;
    setAdding(false);
    setFailed(found.duplicates > 0 ? { key: 'botDuplicates', count: found.duplicates } : null);
  }
  function stop() {
    probe.current?.abort();
    probe.current = null;
    setChecking(false);
  }
  function closeAdding() {
    stop();
    setFailed(null);
    setAdding(false);
  }

  return (
    <div className="field home-ruled settings-models" role="group" aria-label={t.models}>
      <div className="settings-block-head">
        <span>{t.models} · {engine}</span>
        {/* Another size is another table: a probe or a half-filled form of this one is dropped. */}
        <PlayerSwitch players={players} onPlayers={n => { if (n !== players && !saving) { closeAdding(); setPlayers(n); } }} />
      </div>
      <SettingsTable key={players} ref={body} rows={5} error={error} widths={[null, '40px']} head={null}>
        {rows.map(row => {
          const [name, aside] = modelDetails(row, t);
          return (
            <tr key={rowKey(row)}>
              <td title={`${name} ${aside}`}><span className="model-pair"><span>{name}</span><span className="settings-table-aside">{aside}</span></span></td>
              <td>
                {row.slot.protocol === 'miai' && (
                  <CloseButton label={t.removeComparisonNamed(name, size)} onClick={() => { if (!busy) void saveList(withoutRow(items, row)); }} />
                )}
              </td>
            </tr>
          );
        })}
        <tr>
          {!adding ? (
            <td colSpan={2} className="settings-table-action">
              <button type="button" disabled={stored === null || busy} onClick={() => { setFailed(null); setAdding(true); }}>{t.addComparison}</button>
            </td>
          ) : (
            <td colSpan={2} className="settings-table-form">
              <form className="settings-add" onSubmit={event => { event.preventDefault(); if (!busy) void connect(); }}>
                <input aria-label={t.botIP} placeholder={t.botIP} spellCheck={false} required disabled={busy}
                  value={host} onChange={event => { setFailed(null); setHost(event.target.value); }} />
                <input type="number" aria-label={t.botPort} placeholder={t.botPort} inputMode="numeric" required min="1" max="65535"
                  disabled={busy} value={port} onChange={event => { setFailed(null); setPort(event.target.value); }} />
                {checking ? (
                  <button key="stop" type="button" className="secondary-button" onClick={stop}>{t.stopCheck}</button>
                ) : (
                  <button key="connect" type="submit" className="secondary-button" disabled={busy}>{t.botConnect}</button>
                )}
                <CloseButton label={t.cancel} onClick={closeAdding} />
              </form>
            </td>
          )}
        </tr>
      </SettingsTable>
    </div>
  );
}
