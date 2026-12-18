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
import { strings } from '../i18n';
import { modelDetails, rowKey } from '../modelList';
import type { ModelRow } from '../modelList';
import { SettingsTable } from '../settingsTable';

/** One full-width button per model. The caller decides which roles are available and
 *  whether one or several rows can be selected. Both home tabs keep the same height. */
export function ModelChoices(props: { preparing: boolean; label: string; rows: readonly ModelRow[]; chosen: (row: ModelRow) => boolean; onPick: (row: ModelRow) => void; disabled: boolean }): JSX.Element {
  const t = useStrings(strings);
  const label = React.useId();
  return (
    <>
      <span id={label}>{props.label}</span>
      <div className="model-choices" role="group" aria-labelledby={label}>
        <SettingsTable rows={5} error={null} widths={[null]} head={null}>
          {props.preparing && <tr><td className="settings-table-quiet"><span role="status">{t.preparingModels}</span></td></tr>}
          {props.rows.map(row => {
            const [name, aside] = modelDetails(row, t);
            return (
              <tr key={rowKey(row)}>
                <td className="settings-table-pick">
                  <button className="model-pair" type="button" aria-pressed={props.chosen(row)} disabled={props.disabled} title={`${name} ${aside}`}
                    onClick={() => props.onPick(row)}>
                    <span>{name}</span><span className="settings-table-aside">{aside}</span>
                  </button>
                </td>
              </tr>
            );
          })}
        </SettingsTable>
      </div>
    </>
  );
}
