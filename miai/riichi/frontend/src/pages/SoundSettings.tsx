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
import { CloseButton, StepIcon, useStrings } from '@miai/ui';
import { strings } from '../i18n';
import { SettingsTable } from '../settingsTable';
import { SoundImport } from './SoundImport';
import { BUILT_IN, WOOD } from '../sounds/packs';
import type { Library, Pack } from '../sounds/packs';
import { importPacks, onSoundsChanged, readSounds, removePack, renamePack, selectPack, setComputerPack, storeLevel } from '../sounds/clips';
import type { SoundHost } from '../sounds/host';
import { useLevel } from '../sounds/useLevel';
import { useSample } from '../sounds/useSample';

/** The volume and the sound packs, under the heading of the settings block or the table's window that holds them.
 *  Choose one pack for yourself and a pool for computer seats. With only the built-in
 *  sounds the assignments are implicit. Import stays in the list's last row. */
export default function SoundSettings(props: { host: SoundHost }): JSX.Element {
  const t = useStrings(strings);
  const level = useLevel(props.host.level);
  const [sounds, setSounds] = React.useState<Library | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [added, setAdded] = React.useState<string | null>(null);
  const addedRow = React.useRef<HTMLTableRowElement>(null);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [playing, sample] = useSample(props.host, level, () => setFailure(t.soundReadFailed));
  const voice = (p: Pack) => p.voice === 'single' ? null : p.voice === 'male' ? t.soundMale : t.soundFemale;
  const label = (p: Pack) => p.id === WOOD ? t.soundDefault : [p.name, voice(p)].filter(Boolean).join(' · ');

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

  // A pack just imported comes into view once, to be given to a seat.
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
  const several = packs.length > 1;
  return (
    <>
      {importing && <SoundImport read={props.host.read} save={add} close={() => setImporting(false)} />}
      <label className="settings-row settings-volume">
        <span>{t.soundVolume}</span>
        <input type="range" min={0} max={100} step={1} value={level}
          onChange={event => storeLevel(event.target.valueAsNumber)} />
        <output className="settings-value">{level}</output>
      </label>
      <SettingsTable rows={Math.min(5, packs.length + 1)} error={failure} widths={[null, '42px', '128px', '40px']} head={null}>
        {packs.map(p => {
          const name = label(p);
          const mine = sounds?.selected === p.id;
          const bots = sounds?.computers.includes(p.id) ?? false;
          return (
            <tr key={p.id} ref={p.id === added ? addedRow : undefined}>
              <td title={name}>
                {p.id === WOOD ? name : (
                  <span className="settings-sound-name">
                    <PackName name={p.name} label={`${t.soundName} · ${name}`} save={next => void save(renamePack(p.id, next))} />
                    {voice(p) !== null && <span className="settings-table-quiet">{voice(p)}</span>}
                  </span>
                )}
              </td>
              <td className="settings-sound-sample">
                <button type="button" disabled={sounds === null} aria-pressed={playing === p.id} title={playing === p.id ? t.soundStop : t.soundSample}
                  aria-label={`${playing === p.id ? t.soundStop : t.soundSample} · ${name}`} onClick={() => { setFailure(null); sample(sounds!, p.id); }}>
                  {playing === p.id ? <StopIcon /> : <StepIcon kind="next" />}
                </button>
              </td>
              <td>
                {several && (
                  <div className="choices settings-sound-roles" role="group" aria-label={name}>
                    <button type="button" aria-pressed={mine} disabled={busy} onClick={() => { if (!mine) void save(selectPack(p.id)); }}>{t.soundMine}</button>
                    <button type="button" aria-pressed={bots} disabled={busy} onClick={() => void save(setComputerPack(p.id, !bots))}>{t.soundBots}</button>
                  </div>
                )}
              </td>
              <td>
                {p.id !== WOOD && <CloseButton label={`${t.soundRemove} · ${name}`} onClick={() => { if (!busy) void save(removePack(p.id)); }} />}
              </td>
            </tr>
          );
        })}
        <tr>
          <td colSpan={4} className="settings-table-action">
            <button type="button" disabled={busy} onClick={() => { setFailure(null); setImporting(true); }}>{t.soundImport}</button>
          </td>
        </tr>
      </SettingsTable>
    </>
  );
}

/** A pack's name, changed where it stands: Enter or leaving it keeps the new one, Escape or an empty one the old. */
function PackName(props: { name: string; label: string; save: (name: string) => void }): JSX.Element {
  return (
    <input key={props.name} type="text" aria-label={props.label} spellCheck={false} autoComplete="off" defaultValue={props.name}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        if (event.key === 'Escape') event.currentTarget.value = props.name;
        event.currentTarget.blur();
      }}
      onBlur={event => {
        const next = event.currentTarget.value.trim();
        if (next && next !== props.name) props.save(next);
        else event.currentTarget.value = props.name;
      }} />
  );
}

/** The square that stops a sample, in the triangle's box. */
function StopIcon(): JSX.Element {
  return <svg className="step-icon" viewBox="0 0 10 10" width="0.85em" height="0.85em" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7" fill="currentColor" /></svg>;
}
