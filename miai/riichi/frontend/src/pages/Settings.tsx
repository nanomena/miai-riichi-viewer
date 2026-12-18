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
import { ActionWithError, HomeHeader, chromeStrings, LANGUAGES, LANGUAGE_NAMES, chooseTheme, lazyComponent, readChosenTheme, type ThemeChoice, useLanguage, useStrings } from '@miai/ui';
import about from '../../../local/about.json';
import { strings } from '../i18n';
import type { RiichiStrings } from '../i18n';
import { desktop, sizeText } from '../desktop';
import type { DesktopBridge, DesktopSettings, UpdateKind, UpdateState } from '../desktop';
import { MiaiLogo } from '../MiaiLogo';
import { ModelSettings } from './ModelSettings';

// The table sounds, in the desktop build alone. The page waits for them, so nothing below moves when they come.
const SoundSettings = import.meta.env.MODE === 'desktop' ? lazyComponent(() => import('./SoundSettings')) : null;

export interface SettingsViewProps {
  /** What the app reported, or null until it has. */
  info: DesktopSettings | null;
  bridge: Pick<DesktopBridge, 'tenhouSounds' | 'saveComparisons' | 'probe' | 'cancelProbe'>;
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
  clearing: boolean;
  onClearCache: () => void;
  /** Why the data folder did not open, or null. */
  openError: string | null;
  onOpenData: () => void;
  /** The app's updates, or null until it has said. */
  update: UpdateState | null;
  /** Why the last check or download failed, or null. */
  updateError: string | null;
  onAutoUpdate: (enabled: boolean) => void;
  onCheckUpdates: () => void;
  onDownloadUpdate: (kind: UpdateKind) => void;
  navigate: (path: string) => void;
}

/** Where the update stands, in the status row's one value cell. */
function updateText(t: RiichiStrings, update: UpdateState | null): string {
  if (update === null) return '—';
  switch (update.status) {
    case 'checking': return t.updateChecking;
    case 'failed': return t.updateFailed;
    case 'current': return t.updateCurrent;
    case 'available': return update.kind === 'app' ? t.version(update.version) : t.updateModelsVersion(update.version);
    case 'downloading': return t.updateDownloading(Math.round(update.percent));
    case 'ready': return t.updateReady;
    case 'unavailable': return t.updateUnavailable;
    default: return '—';
  }
}

/** One line of a settings block: its name, and its value at the right edge, in the same place whatever it says. */
function Row(props: { name: React.ReactNode; children: React.ReactNode }): JSX.Element {
  return (
    <div className="settings-row">
      <span>{props.name}</span>
      <span className="settings-value">{props.children}</span>
    </div>
  );
}

/** The desktop app's settings: the page's language and colours, the model for each size, the room its data takes, and
 *  its version and updates. Every value has its place before the app answers. */
export function SettingsView(props: SettingsViewProps): JSX.Element {
  const t = useStrings(strings);
  const { builtBy } = useStrings(chromeStrings);
  const { language, choose } = useLanguage();
  const { info, update } = props;
  // A build that cannot update shows so and offers nothing to press; nothing is pressable before the app has said.
  const updating = update !== null && update.status !== 'unavailable';
  const size = (bytes: DesktopSettings['usage']['models'] | undefined) => {
    if (bytes === undefined) return '—';
    return bytes === 'unavailable' ? t.sizeUnavailable : sizeText(bytes);
  };
  const usage: [keyof DesktopSettings['usage'], keyof RiichiStrings][] = [
    ['models', 'models'], ['library', 'dataLibrary'], ['profile', 'dataProfile'], ['logs', 'dataLogs'],
  ];
  return (
    <div className="page page-home page-settings">
      <nav className="markdown-back">
        <a href="/" onClick={e => { e.preventDefault(); props.navigate('/'); }}>← {t.brand}</a>
      </nav>
      <HomeHeader title={t.settings} />
      <section className="card-panel">
        <div className="field">
          <span>{t.language}</span>
          <div className="choices" role="group" aria-label={t.language}>
            {LANGUAGES.map(code => (
              <button type="button" key={code} lang={code} aria-pressed={code === language} onClick={() => choose(code)}>
                {LANGUAGE_NAMES[code]}
              </button>
            ))}
          </div>
        </div>
        <div className="field home-ruled">
          <span>{t.theme}</span>
          <div className="choices" role="group" aria-label={t.theme}>
            {(['day', 'night', 'system'] as const).map(theme => (
              <button type="button" key={theme} aria-pressed={props.theme === theme} onClick={() => props.onTheme(theme)}>
                {theme === 'day' ? t.themeDayName : theme === 'night' ? t.themeNightName : t.themeSystemName}
              </button>
            ))}
          </div>
        </div>
        <ModelSettings stored={info && info.comparisons}
          bridge={props.bridge} version={info && info.modelVersion} />
        {SoundSettings !== null && <SoundSettings read={props.bridge.tenhouSounds} />}
        <div className="field home-ruled">
          <span>{t.data}</span>
          {usage.map(([key, name]) => <Row key={key} name={t[name] as string}>{size(info?.usage[key])}</Row>)}
          <Row name={t.dataCache}>{size(info?.usage.cache)}</Row>
          <div className="settings-actions">
            <button type="button" className="secondary-button" disabled={info === null || info.usage.cache === 'unavailable' || props.clearing} onClick={props.onClearCache}>
              {t.clearCache}
            </button>
            <ActionWithError error={props.openError}>
              <button type="button" className="secondary-button" onClick={props.onOpenData}>{t.openData}</button>
            </ActionWithError>
          </div>
        </div>
        <div className="field home-ruled">
          <span>{t.updates}</span>
          <Row name={t.autoUpdate}>
            <label className="od-switch">
              <input type="checkbox" aria-label={t.autoUpdate} checked={update?.automatic ?? false}
                disabled={!updating} onChange={e => props.onAutoUpdate(e.target.checked)} />
              <span className="hand-sort-switch" aria-hidden="true" />
            </label>
          </Row>
          <Row name={t.updateStatus}><span role="status">{props.updateError ?? updateText(t, update)}</span></Row>
          <div className="settings-actions">
            <button type="button" className="secondary-button" onClick={props.onCheckUpdates}
              disabled={!updating || ['checking', 'downloading', 'ready'].includes(update.status)}>
              {t.checkUpdates}
            </button>
            <button type="button" className="secondary-button" disabled={update?.status !== 'available'}
              onClick={() => props.onDownloadUpdate(update!.kind)}>
              {update?.kind === 'models' ? t.downloadModels : t.downloadUpdate}
            </button>
          </div>
        </div>
        <div className="field">
          <span>{t.about}</span>
          <Row name={t.project}>
            <a href={about.project} target="_blank" rel="noopener noreferrer">{t.homeTitle}</a>
          </Row>
          <Row name={builtBy}>
            <a href={about.author} target="_blank" rel="noopener noreferrer">@nanomena</a>
          </Row>
          <Row name={t.versionLabel}>{info === null ? '—' : info.version}</Row>
          <MiaiLogo />
        </div>
      </section>
    </div>
  );
}

/** The settings page in the desktop app, wired to its bridge. */
export default function Settings(props: { navigate: (path: string) => void }): JSX.Element {
  return <SettingsPage bridge={desktop!} navigate={props.navigate} />;
}

function SettingsPage(props: { bridge: DesktopBridge; navigate: (path: string) => void }): JSX.Element {
  const { bridge } = props;
  const [info, setInfo] = React.useState<DesktopSettings | null>(null);
  const [theme, setTheme] = React.useState<ThemeChoice>(() => readChosenTheme(document.cookie));
  const [clearing, setClearing] = React.useState(false);
  const [readFailed, setReadFailed] = React.useState(false);
  const t = useStrings(strings);
  const [openError, setOpenError] = React.useState<string | null>(null);
  const [update, setUpdate] = React.useState<UpdateState | null>(null);
  const [updateRefused, setUpdateRefused] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    void bridge.settings().then(read => { if (live) setInfo(read); }, () => { if (live) setReadFailed(true); });
    return () => { live = false; };
  }, [bridge]);
  // The pushed state is the truth; the first read only fills in until the first push.
  React.useEffect(() => {
    let live = true;
    const stop = bridge.onUpdates(next => { if (live) setUpdate(next); });
    void bridge.updates().then(read => { if (live) setUpdate(old => old ?? read); }, () => { if (live) setUpdateRefused(true); });
    return () => { live = false; stop(); };
  }, [bridge]);
  const ask = (request: () => Promise<UpdateState>) => {
    setUpdateRefused(false);
    void request().catch(() => setUpdateRefused(true));
  };
  return (
    <SettingsView info={info} bridge={bridge}
      theme={theme} clearing={clearing} openError={readFailed ? t.botReadError : openError} navigate={props.navigate}
      onTheme={next => { chooseTheme(next); setTheme(next); }}
      onClearCache={() => {
        setClearing(true);
        void bridge.clearCache().then(cache => {
          setInfo(read => read && { ...read, usage: { ...read.usage, cache } });
          setClearing(false);
        });
      }}
      onOpenData={() => { void bridge.openData().then(error => setOpenError(error === '' ? null : error)); }}
      update={update} updateError={updateRefused ? t.updateFailed : null}
      onAutoUpdate={enabled => ask(() => bridge.autoUpdate(enabled))}
      onCheckUpdates={() => ask(() => bridge.checkUpdates())}
      onDownloadUpdate={kind => ask(() => bridge.downloadUpdate(kind))} />
  );
}
