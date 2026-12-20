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
import type { RequestHeaders } from '@miai/ui';
import type { HumanCheck as Services } from './generated/contract';

/** What a page asks of its host before some of its requests. Each host supplies its own through `createViewerApp`. */
export interface RequestCheck {
  /** The services the site offers, once read. */
  services: Services | null;
  /** The services the site offers, read if they are not yet. */
  configuration: () => Promise<Services>;
  /** The headers such a request carries. */
  headers: RequestHeaders;
  /** What the host shows of its check, placed under the button that sends the request. */
  slot: JSX.Element;
  /** Whether the slot is on the page. A page that asks as soon as it opens waits for this. */
  ready: boolean;
}

/** A hook that gives each caller its own check. */
export type UseRequestCheck = () => RequestCheck;

const Supplied = React.createContext<UseRequestCheck | null>(null);

export const RequestCheckProvider = Supplied.Provider;

/** The host's check, for one page or one form of it. */
export function useRequestCheck(): RequestCheck {
  const use = React.useContext(Supplied);
  if (use === null) throw new Error('No request check: createViewerApp supplies one.');
  return use();
}
