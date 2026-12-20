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
import { ServerError, type PlayerErrorCode } from './api';
import { useStrings } from './language';
import { chromeStrings, type ChromeStrings } from './strings';

type PlainTextKey = {
  [K in keyof ChromeStrings]: ChromeStrings[K] extends string ? K : never
}[keyof ChromeStrings];

const PLAYER_ERROR_TEXT: Readonly<Record<PlayerErrorCode, PlainTextKey>> = {
  room_not_found: 'errorRoomNotFound',
  invalid_token: 'errorInvalidToken',
  page_outdated: 'errorPageOutdated',
  not_authorized: 'errorNotAuthorized',
  room_not_invitable: 'errorRoomNotInvitable',
  seat_taken: 'errorSeatTaken',
  round_not_finished: 'errorRoundNotFinished',
  hand_not_found: 'errorHandNotFound',
  link_unrecognized: 'errorLinkUnrecognized',
  log_not_found: 'errorLogNotFound',
  log_fetch_failed: 'errorLogFetchFailed',
  log_fetch_busy: 'errorLogFetchBusy',
  log_fetch_quota: 'errorLogFetchQuota',
  link_limit: 'errorLogFetchQuota',
  log_unreadable: 'errorLogUnreadable',
  log_too_long: 'errorLogTooLong',
  log_unsupported: 'errorLogUnsupported',
  review_mode_mismatch: 'errorReviewModeMismatch',
  log_no_red_fives: 'errorLogNoRedFives',
  log_negative_scores: 'errorLogNegativeScores',
  log_kuikae: 'errorLogKuikae',
  log_outside_our_rules: 'errorLogOutsideOurRules',
  log_missing_information: 'errorLogMissingInformation',
  log_hand_not_rebuilt: 'errorLogHandNotRebuilt',
  log_ambiguous_record: 'errorLogAmbiguousRecord',
  review_not_found: 'errorReviewNotFound',
  review_queue_full: 'errorReviewQueueFull',
  review_limit: 'errorReviewLimit',
  review_failed: 'errorReviewFailed',
  human_check_failed: 'errorHumanCheckFailed',
  tables_full: 'errorTablesFull',
  seat_limit: 'errorSeatLimit',
  branch_unavailable: 'errorBranchUnavailable',
  game_not_finished: 'errorGameNotFinished',
  report_limit: 'errorReportLimit',
  invalid_request: 'errorInvalidRequest',
  service_unavailable: 'errorServiceUnavailable',
  internal_error: 'errorInternalError',
  dispatch_not_found: 'errorDispatchNotFound',
  evaluation_not_found: 'errorEvaluationNotFound',
  move_stale: 'errorMoveStale',
  not_your_turn: 'errorNotYourTurn',
  move_illegal: 'errorMoveIllegal',
  hand_over: 'errorHandOver',
  table_waiting: 'errorTableWaiting',
  game_not_started: 'errorGameNotStarted',
  move_failed: 'errorMoveFailed',
};

/** The text a player sees for a coded refusal (room gone, seat taken, …). */
export function usePlayerErrorText(): (code: PlayerErrorCode) => string {
  const t = useStrings(chromeStrings);
  return code => t[PLAYER_ERROR_TEXT[code]];
}

/** What to show a player for a failed request. A coded refusal in their
 * language; any other refusal names itself and keeps the server's own
 * (English) words rather than pretending to a translation. A bare 5xx status
 * page (no answer from the game itself) says the server is unavailable, and
 * `fetch` failing outright (a TypeError) that it could not be reached. */
export function useErrorText(): (error: unknown) => string {
  const t = useStrings(chromeStrings);
  const playerErrorText = usePlayerErrorText();
  return error => {
    if (error instanceof ServerError) {
      if (error.code !== null) return playerErrorText(error.code);
      if (!error.answered && error.status >= 500) return t.errorUnavailable(error.status);
      return t.errorRefused(error.message);
    }
    if (error instanceof TypeError) return t.errorNetwork;
    return t.errorRefused(error instanceof Error ? error.message : String(error));
  };
}
