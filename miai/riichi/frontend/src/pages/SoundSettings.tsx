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
import { SettingsTable } from '../settingsTable';
import { SoundImport } from './SoundImport';
import { BUILT_IN, WOOD } from '../sounds/packs';
import type { Library, Pack } from '../sounds/packs';
import { importPacks, onSoundsChanged, readSounds, removePack, selectPack, storeLevel } from '../sounds/clips';
import type { SoundHost } from '../sounds/host';
import { useLevel } from '../sounds/useLevel';

/** The volume and the sound packs, under the heading of the settings block or the table's window that holds them.
 *  The pack picked plays for the whole table. Import stays in the list's last row. */
export default function SoundSettings(props: { host: SoundHost }): JSX.Element {
  const t = useStrings(strings);
  const level = useLevel(props.host.level);
  const [sounds, setSounds] = React.useState<Library | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [added, setAdded] = React.useState<string | null>(null);
  const addedRow = React.useRef<HTMLTableRowElement>(null);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const label = (p: Pack) => p.id === WOOD ? t.soundDefault
    : p.voice === 'single' ? p.name : p.name + ' · ' + (p.voice === 'male' ? t.soundMale : t.soundFemale);

  React.useEffect(() => {
    let generation = 0;
    const read = async () => {
      const current = ++generation;
      try {
        const next = await readSounds();
        if (generation === current) setSounds(next);
      } catch {
        if (generation === current) setFailure(t.soundReadFailed);
      }
    };
    const stop = onSoundsChanged(() => { void read(); });
    void read();
    return () => { generation++; stop(); };
  }, [t]);

  // A pack just imported comes into view once, to be picked.
  React.useEffect(() => {
    if (addedRow.current === null) return;
    addedRow.current.scrollIntoView({ block: 'nearest' });
    setAdded(null);
  }, [added, sounds]);

  async function add(imported: Pack[]) {
    await importPacks(imported);
    setAdded(imported[0].id);
  }

  async function save(request: Promise<void>) {
    setFailure(null);
    setSaving(true);
    try {
      await request;
    } catch {
      setFailure(t.soundSaveFailed);
    } finally {
      setSaving(false);
    }
  }

  const busy = sounds === null || saving;
  const packs = sounds?.packs ?? [BUILT_IN];
  return (
    <>
      {importing && <SoundImport read={props.host.read} save={add} close={() => setImporting(false)} />}
      <label className="settings-row settings-volume">
        <span>{t.soundVolume}</span>
        <input type="range" min={0} max={100} step={1} value={level}
          onChange={event => storeLevel(event.target.valueAsNumber)} />
        <output className="settings-value">{level}</output>
      </label>
      <div className="model-choices" role="group" aria-label={t.soundPack}>
        <SettingsTable rows={Math.min(5, packs.length + 1)} error={failure} widths={[null, '40px']} head={null}>
          {packs.map(p => {
            const name = label(p);
            const chosen = sounds?.selected === p.id;
            return (
              <tr key={p.id} ref={p.id === added ? addedRow : undefined}>
                <td className="settings-table-pick" colSpan={p.id === WOOD ? 2 : 1}>
                  <button type="button" title={name} aria-pressed={chosen} disabled={busy} onClick={() => { if (!chosen) void save(selectPack(p.id)); }}>{name}</button>
                </td>
                {p.id !== WOOD && (
                  <td>
                    <CloseButton label={`${t.soundRemove} · ${name}`} onClick={() => { if (!busy) void save(removePack(p.id)); }} />
                  </td>
                )}
              </tr>
            );
          })}
          <tr>
            <td colSpan={2} className="settings-table-action">
              <button type="button" disabled={busy} onClick={() => { setFailure(null); setImporting(true); }}>{t.soundImport}</button>
            </td>
          </tr>
        </SettingsTable>
      </div>
    </>
  );
}
