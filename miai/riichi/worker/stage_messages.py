# SPDX-License-Identifier: CPAL-1.0
#
# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is Miai Riichi Viewer.
# The Initial Developer of the Original Code is nanomena.
# All portions of the code written by nanomena are Copyright (c) 2026 nanomena. All Rights
# Reserved.
"""Pure retained-input parsing and forward-stage message construction."""

from riichi_runtime.game.tenhou6 import TenhouGame

from miai.riichi.frames import event_rules
from miai.riichi.review_requests import EDITED, IMPORT_SOURCES
from miai.riichi.worker.import_log import read_import
from miai.riichi import reviews
from miai.server.broker.jobs import Stage
from miai.riichi.messages import EditReview, Kind, PrepareRun, PreparedRun
from miai.server.errors import PlayerError

MAIN, EDIT = 'riichi.prepared.v4', 'riichi.prepared.edit.v4'
DESTINATIONS = tuple(Stage(queue, Kind.EDIT_REVIEW.value if queue == EDIT else Kind.REVIEW.value)
                     for queue in (MAIN, EDIT))


def recorded_game(names: list[str], east: bool, events: list[dict]) -> TenhouGame:
    """Rebuild a prepared game's metadata from its recorded opening, without inventing a rule."""

    if (not events or events[0].get('type') != 'start_game'
            or not isinstance(events[0].get('rule'), dict)):
        raise PlayerError('log_unreadable', 'A recorded game opens with its rule.')
    return TenhouGame(tuple(names), east, True, events,
        rule = events[0]['rule'], source = None, issues = (), notes = ())


def edited_game(names: list[str], east: bool, events: list[dict]) -> TenhouGame:
    rules = event_rules(events)
    if names and len(names) != rules.players:
        raise PlayerError('log_unreadable', 'An edited hand needs one score per playing seat.')
    opening = dict(events[0], num_players = rules.players, rule = rules.record_rule(east = east))
    return recorded_game(names, east, [opening, *events[1:]])


def input_game(body: PrepareRun) -> TenhouGame:
    request = body.request
    if isinstance(request, EditReview):
        return edited_game(request.names, request.east, request.events)
    if request.source in IMPORT_SOURCES:
        return read_import(request.log)
    return reviews.read_game(request.log)


def prepared_body(body: PrepareRun, game: TenhouGame, reference, completion: dict | None) -> PreparedRun:
    """Pure output metadata, also used to re-drive a confirmed portable artifact. An edited stream's completion is
    its edited metadata, never a field of its events."""

    request = body.request
    edited = None
    if isinstance(request, EditReview):
        edited = dict(request.edited.model_dump(), completion = completion,
                      belief = completion['belief'] if completion['fields'] else None)
        source, results = EDITED, request.results
    else:
        source = request.source
        results = reviews.recorded_results(game.source)
    return PreparedRun(frames = reference, names = list(game.names), east = game.east, seat = request.seat,
        mode = request.mode, source = source, client = request.client, miai_seats = request.miai_seats,
        results = results, edited = edited, events = None)
