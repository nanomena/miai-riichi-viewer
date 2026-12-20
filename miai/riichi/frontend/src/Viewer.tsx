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
import { CanvasCaption, navigate, useStrings } from '@miai/ui';
import type { Position } from './editor/editor';
import { useRequestCheck } from './requestCheck';
import { desktop } from './desktop';
import { strings } from './i18n';
import { reviewerLabels } from './reviewerLabels';
import { playMemory } from './board/playMemory';
import { editorPath, importPosition, importReview, positionLink } from './recordLink';
import { pastedReview } from './review/review';

// The editor supplies its live draft. The address bar write is debounced and may still describe an earlier step.
export const PositionContext = React.createContext<React.Dispatch<React.SetStateAction<Position | null>> | null>(null);

const icons = {
  back: 'M16.5 3l-9 9 9 9',
  forward: 'M7.5 3l9 9-9 9',
  home: 'M3 11l9-8 9 8M5 9.5V21h5v-7h4v7h5V9.5',
  library: 'M3 3h18M6 7.5h12M6 12h12M6 16.5h12M3 21h18',
  editor: 'M3 21l1-5L16 4q1.5-1.5 3 0l1 1q1.5 1.5 0 3L8 20zM14 6l4 4',
  import: 'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5',
  export: 'M12 15V3m-5 5 5-5 5 5M3 16v5h18v-5',
  pinned: 'M6 3h12M8 3v7l-3 4v1h14v-1l-3-4V3M12 15v6',
  loose: 'M12 3l9 9M14 5l-5 5-5 1 9 9 1-5 5-5M8.5 15.5L3 21',
  minimize: 'M3 12h18',
  maximize: 'M5 4h14q1 0 1 1v14q0 1-1 1H5q-1 0-1-1V5q0-1 1-1Z',
  restore: 'M3 7h14v14H3zM7 7V3h14v14h-4',
  close: 'M4 4l16 16M20 4L4 20',
  settings: 'M10 3h4l.6 2.3 1.8 1 2.2-.6 2 3.5-1.6 1.7v2.2l1.6 1.7-2 3.5-2.2-.6-1.8 1L14 21h-4l-.6-2.3-1.8-1-2.2.6-2-3.5L5 13.1v-2.2L3.4 9.2l2-3.5 2.2.6 1.8-1zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};

function Tool(props: { icon: keyof typeof icons; label: string; disabled: boolean; action: () => void }) {
  return (
    <button type="button" data-tool={props.icon} aria-label={props.label} title={props.label} disabled={props.disabled} onClick={props.action}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[props.icon]} /></svg>
    </button>
  );
}

function WindowButtons() {
  const t = useStrings(strings);
  const { caption } = desktop!;
  const [maximized, setMaximized] = React.useState(false);
  React.useEffect(() => {
    if (!caption.native) return caption.onMaximized(setMaximized);
  }, [caption]);
  if (caption.native) return null;
  return (
    <>
      <Tool icon="minimize" label={t.minimizeWindow} disabled={false} action={() => caption.minimize()} />
      <Tool icon={maximized ? 'restore' : 'maximize'} label={maximized ? t.restoreWindow : t.maximizeWindow}
        disabled={false} action={() => caption.toggleMaximize()} />
      <Tool icon="close" label={t.closeWindow} disabled={false} action={() => window.close()} />
    </>
  );
}

function ImportDialog(props: { close: () => void }) {
  const t = useStrings(strings);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [text, setText] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const request = React.useRef(new AbortController());
  const check = useRequestCheck();
  React.useEffect(() => {
    dialog.current!.showModal();
    const active = request.current;
    return () => active.abort();
  }, []);
  async function open() {
    const review = pastedReview(text);
    setBusy(true);
    setMessage('');
    const { signal } = request.current;
    try {
      const path = review ? await importReview(review, check.headers, signal) : await importPosition(text.trim());
      if (!signal.aborted) {
        props.close();
        navigate(path);
      }
    } catch {
      if (!signal.aborted) {
        setMessage(review ? t.reviewImportFailed : t.linkImportFailed);
        setBusy(false);
      }
    }
  }
  return (
    <dialog className="viewer-import" ref={dialog} aria-label={t.importLink} onCancel={props.close}>
      <form className="card-panel" onSubmit={event => { event.preventDefault(); void open(); }}>
        <label className="field">
          <span>{t.linkLabel}</span>
          <input type="text" autoFocus spellCheck={false} placeholder="https://riichi.miai.moe/…"
            value={text} disabled={busy} onChange={event => { setText(event.target.value); setMessage(''); }} />
        </label>
        {message && <div role="alert">{message}</div>}
        {check.slot}
        <div className="settings-actions">
          <button className="secondary-button" type="button" onClick={props.close}>{t.cancelImport}</button>
          <button className="primary-button" type="submit" disabled={busy || !text.trim()}>{busy ? t.readingLink : t.importLink}</button>
        </div>
      </form>
    </dialog>
  );
}

export function Viewer({ children }: { children: React.ReactNode }) {
  const t = useStrings(strings);
  const { library } = useStrings(reviewerLabels);
  const [position, publish] = React.useState<Position | null>(null);
  const [pinned, setPinned] = React.useState(true);
  const toolbar = React.useRef<HTMLElement | null>(null);
  const [captionHeight, setCaptionHeight] = React.useState(0);
  const measureToolbar = React.useCallback((element: HTMLElement | null) => {
    toolbar.current = element;
    if (element) setCaptionHeight(element.offsetHeight);
  }, []);
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    if (pinned) return;
    // Observe the pointer without putting an invisible hit target over the table.
    const move = (event: PointerEvent) => setNear(event.clientY >= 0 && event.clientY <= 48);
    const leave = () => setNear(false);
    window.addEventListener('pointermove', move, true);
    document.documentElement.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    return () => {
      window.removeEventListener('pointermove', move, true);
      document.documentElement.removeEventListener('pointerleave', leave);
      window.removeEventListener('blur', leave);
    };
  }, [pinned]);
  React.useEffect(() => {
    const { caption } = desktop!;
    if (caption.native) {
      const observer = new IntersectionObserver(([entry]) => caption.show(entry.intersectionRatio > 0), { threshold: 0.5 });
      observer.observe(toolbar.current!);
      return () => observer.disconnect();
    }
  }, []);
  const [importing, setImporting] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  // Electron's Navigation API observes pushState and replaceState as well as history traversal.
  const { navigation } = window as unknown as {
    navigation: EventTarget & { canGoBack: boolean; canGoForward: boolean };
  };
  const [entry, setEntry] = React.useState(() => new URL(window.location.href));
  React.useEffect(() => {
    const follow = () => setEntry(new URL(window.location.href));
    navigation.addEventListener('currententrychange', follow);
    return () => navigation.removeEventListener('currententrychange', follow);
  }, [navigation]);
  React.useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function copy() {
    if (!position) return;
    try {
      await navigator.clipboard.writeText(await positionLink(position));
      setNotice(t.linkCopied);
    } catch {
      setNotice(t.linkCopyFailed);
    }
  }
  const path = entry.pathname;
  const canExport = path === '/e' && position !== null;
  return (
    <PositionContext.Provider value={publish}>
      <CanvasCaption.Provider value={captionHeight}>{children}</CanvasCaption.Provider>
      {/* Native drag regions are applied in document order. Paint the caption after the scrolling content. */}
      <nav ref={measureToolbar} className="viewer-tools" data-pinned={pinned} data-near={near} aria-label={t.windowTools}>
        <Tool icon="back" label={t.goBack} disabled={!navigation.canGoBack} action={() => history.back()} />
        <Tool icon="forward" label={t.goForward} disabled={!navigation.canGoForward} action={() => history.forward()} />
        <Tool icon="home" label={t.backHome} disabled={path === '/'} action={() => navigate('/')} />
        <Tool icon="settings" label={t.settings} disabled={path === '/settings'} action={() => navigate('/settings')} />
        <Tool icon="library" label={library} disabled={path === '/library'} action={() => navigate('/library')} />
        <Tool icon="editor" label={t.editorLink} disabled={path === '/e'} action={() => navigate(editorPath(playMemory.settings().players))} />
        <Tool icon="import" label={t.importLink} disabled={false} action={() => setImporting(true)} />
        <Tool icon="export" label={t.exportLink} disabled={!canExport} action={() => void copy()} />
        <Tool icon={pinned ? 'pinned' : 'loose'} label={pinned ? t.hideToolbar : t.pinToolbar}
          disabled={false} action={() => { setNear(false); setPinned(!pinned); }} />
        {canExport && notice && <span role="status">{notice}</span>}
        <WindowButtons />
      </nav>
      {importing && <ImportDialog close={() => setImporting(false)} />}
    </PositionContext.Provider>
  );
}
