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
import { ErrorBubble, useStrings } from '@miai/ui';
import { strings } from '../i18n';
import type { SoundHost } from '../sounds/host';
import type { Pack } from '../sounds/packs';

type Import = SoundHost['read'];

/** Download and decode a whole pack, then keep it. The list outside gives packs to the player and the bots. */
export function SoundImport(props: {
  read: Import;
  save: (packs: Pack[]) => Promise<void>;
  close: () => void;
}) {
  const t = useStrings(strings);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const file = React.useRef<HTMLInputElement>(null);
  const [link, setLink] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  React.useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  async function read(local: File | null): Promise<Pack[]> {
    const source: Parameters<Import>[0] = local
      ? { kind: 'file', value: await local.text(), name: local.name }
      : { kind: 'link', value: link.trim() };
    const { name, audio, variants } = await props.read(source);
    const files = audio.map(part => ({ name: part.name, data: new Blob([part.bytes]) }));
    const context = new OfflineAudioContext(1, 1, 48000);
    await Promise.all(audio.map(part => context.decodeAudioData(part.bytes)));
    // The store reads packs by id, so the list keeps the order they came in.
    const at = Date.now();
    return variants.map((actions, i) => ({
      id: `pack-${at}-${i}-${crypto.randomUUID()}`, name: name.replace(/\.json$/i, ''), voice: variants.length === 1 ? 'single' : i === 0 ? 'male' : 'female',
      files: Object.fromEntries(Object.entries(actions).map(([action, id]) => [action, files[id]])),
    }));
  }

  async function importFrom(local: File | null) {
    setBusy(true);
    setMessage('');
    let failure = t.soundImportFailed;
    try {
      const packs = await read(local);
      // Closed meanwhile: nothing is kept.
      if (!dialog.current) return;
      failure = t.soundSaveFailed;
      await props.save(packs);
      props.close();
    } catch {
      setMessage(failure);
      setBusy(false);
    }
  }

  return (
    <dialog className="viewer-import sound-import" ref={dialog} aria-label={t.soundImport} onCancel={props.close}>
      <form className="card-panel" onSubmit={e => { e.preventDefault(); void importFrom(null); }}>
        <label className="field">
          <span>{t.soundLink}</span>
          <input type="url" autoFocus spellCheck={false} placeholder="https://…/sample.json"
            value={link} disabled={busy} onChange={e => setLink(e.target.value)} />
        </label>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => {
          const chosen = e.target.files?.[0];
          e.target.value = '';
          if (chosen) void importFrom(chosen);
        }} />
        <div className="settings-actions">
          <button type="button" className="secondary-button" onClick={props.close}>{t.cancel}</button>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => file.current?.click()}>{t.soundOpenFile}</button>
          <button type="submit" className="primary-button" disabled={busy || !link.trim()}>
            {busy ? t.readingLink : t.soundAdd}
          </button>
        </div>
      </form>
      {message && <ErrorBubble text={message} />}
    </dialog>
  );
}
