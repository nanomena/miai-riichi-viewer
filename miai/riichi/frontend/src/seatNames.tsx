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
import { strings } from './i18n';

/** How a review calls the players: by their names, or by where each sits from the viewer (自家, 下家, 対面, 上家), kept
 *  for the person's next visit. A game's table always shows the names its players chose; the editor, the seats alone. */
export function useNamesShown(): [boolean, (on: boolean) => void] {
  const [shown, setShown] = React.useState(() => {
    try { return localStorage.getItem('riichi-names') !== 'off'; } catch { return true; }
  });
  const change = (on: boolean) => {
    setShown(on);
    try { localStorage.setItem('riichi-names', on ? 'on' : 'off'); } catch { /* page preference only */ }
  };
  return [shown, change];
}

/** The header's switch for the players' names, left of the marks'. */
export function NamesSwitch(props: { shown: boolean; onChange: (on: boolean) => void }): JSX.Element {
  const t = useStrings(strings);
  return (
    <label className="od-switch">
      <input type="checkbox" checked={props.shown} onChange={e => props.onChange(e.target.checked)} />
      <span className="hand-sort-switch" aria-hidden="true" />
      <span>{t.navNames}</span>
    </label>
  );
}
