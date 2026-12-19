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
"""Review request shapes, ids and admission facts, without inference imports."""

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
import hashlib
import json
import re
from typing import TYPE_CHECKING

from fastapi import HTTPException, Request

from riichi_runtime.game.table_rules import tenhou_table

from miai.riichi.human import HEADERS
from miai.riichi.modes import bot_for
from miai.riichi.frames import ReviewFrame
from miai.requests.middleware import facts
from miai.requests.record import read_zone
from miai.server.database import Database
from miai.server.errors import PlayerError, player_http_error
from miai.requests.visitors import client_of, visitor_address

if TYPE_CHECKING:
    from miai.riichi.human import HumanCheck


STALL_SECONDS = 1800  # far past any review's length: a job running this long has stuck


TENHOU, MAJSOUL, PASTED, TABLE = "tenhou", "majsoul", "pasted", "table"
# A pasted export can also carry the source of a previously read link.
IMPORT_SOURCES = (PASTED, TENHOU, MAJSOUL)


SIMULATION = "simulation"  # a review's hand played on by Miai from a point (branches.py)


EDITED = "edited"  # a seat's own view, edited on the page (edits.py)


MAX_ANALYSIS_EVENTS = 8000
PACE_CEILING = 0.03


def check_analysis_size(events: int, *, multiplier: int = 1) -> None:
    if events * multiplier > MAX_ANALYSIS_EVENTS:
        raise PlayerError("log_too_long", "The record is too long to analyse. Choose a shorter record.")


SIMULATION_PACE = 3  # a simulation takes about this many reviews' time: four seats play the hand, then the review


ORIGINS_KEPT = 4096  # links read lately, whose reviews name them; a review follows its link within minutes


PACE = 0.009  # seconds a review takes per event of its game, until this process has timed its own
PACE_RUNS = 5  # completed review timings retained for the median seconds per event


UNREAD_EVENTS = 800  # about a hanchan: the estimate until its worker reads the recorded log


REVIEW_SLOW_FACTOR = 2.0


def source_of(log_json: dict) -> str:
    """Where a tenhou.net/6 log came from, as far as it says itself: Mahjong Soul's converted records name their room
    雀魂…, and a log this server did not hand out was pasted in."""

    rule = log_json.get("rule")
    return MAJSOUL if isinstance(rule, dict) and str(rule.get("disp", "")).startswith("雀魂") else PASTED


class LogOrigins:
    """Recently imported logs, shared between the fetch worker and every gateway generation."""

    def __init__(self, database: Database, limit: int = ORIGINS_KEPT) -> None:
        self.database, self.limit = database, limit
        with database.connection() as conn:
            conn.execute("CREATE TABLE IF NOT EXISTS log_origins (digest TEXT PRIMARY KEY, source TEXT NOT NULL)")

    @staticmethod
    def _key(log_json: dict) -> str:
        return hashlib.sha256(json.dumps(log_json.get("log"), sort_keys = True, ensure_ascii = False).encode("utf-8")).hexdigest()

    def note(self, log_json: dict, source: str) -> None:
        digest = self._key(log_json)
        with self.database.write_transaction() as conn:
            conn.execute("INSERT OR REPLACE INTO log_origins (digest, source) VALUES (?, ?)", (digest, source))
            conn.execute("""DELETE FROM log_origins WHERE rowid <=
                (SELECT rowid FROM log_origins ORDER BY rowid DESC LIMIT 1 OFFSET ?)""", (self.limit,))

    def of(self, log_json: dict) -> str:
        with self.database.connection() as conn:
            row = conn.execute("SELECT source FROM log_origins WHERE digest = ?", (self._key(log_json),)).fetchone()
        return source_of(log_json) if row is None else row["source"]


def _digest(named: dict) -> str:
    canonical = json.dumps(named, sort_keys = True, ensure_ascii = False, separators = (",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:20]


def recorded_fields(log: dict) -> dict:
    """Group a flat result after the last seat before selecting a model or reading the play."""
    def fields(entry):
        if isinstance(entry, list):
            for end in (13, 16):
                if len(entry) > end and isinstance(entry[end], str):
                    return [*entry[:end], entry[end:]]
        return entry

    if not isinstance(log.get("log"), list):
        return log.copy()
    return dict(log, log = [fields(entry) for entry in log["log"]])


def recorded_model(log_json: dict, mode: str, models: dict[str, dict[str, str]]) -> str | None:
    rules = tenhou_table(recorded_fields(log_json))
    return models[str(rules.players)][bot_for(rules.players, mode)] if rules is not None else None


def recorded_bot(log_json: dict, mode: str, seat: int) -> str | None:
    """An unreadable deal has no selected bot. Prepare owns its durable refusal."""
    rules = tenhou_table(recorded_fields(log_json))
    if rules is None:
        return None
    if seat not in rules.seats:
        raise PlayerError("invalid_request", "Choose a seat in this game.")
    return None if mode == "custom" else bot_for(rules.players, mode)


def review_id(log_json: dict, seat: int, mode: str, model: str | None) -> str:
    # Which seats were Miai's follows from where the log came from, so it is no part of the id: the same log asked
    # again is the same review.
    values = recorded_bot(log_json, mode, seat)
    return _digest({"log": log_json.get("log"), "rule": log_json.get("rule"), "name": log_json.get("name"), "seat": seat,
                    "mode": mode, "values": values, "model": model})


def simulation_id(review: str, at: int, deal: dict[str, list[int]], belief: str, model: str) -> str:
    """The review of a simulation: the review it branches, the point, the sampled deal, the belief and the model."""

    return _digest({"simulate": review, "at": at, "deal": deal, "belief": belief, "model": model})


def game_id(log_json: dict) -> str:
    """The game a log is, whichever seat or mode a review of it takes: what the day's limit counts."""

    return _digest({"log": log_json.get("log"), "rule": log_json.get("rule"), "name": log_json.get("name")})


WEB_ADDRESS = re.compile(r"(?:https?://|(?<![\w./])(?=(?:www\.)?tenhou\.net/|game\.maj-soul\.(?:com|net)/|"
                         r"game\.mahjongsoul\.com/|mahjongsoul\.game\.yo-star\.com/))[^\s\"'<>，。、；！？（）「」【】]+")


def link_in(text: str) -> str:
    """The link pasted text holds: its first web address, else the text itself (a bare Tenhou log id)."""

    found = WEB_ADDRESS.search(text)
    if not found:
        return text.strip()
    link = found.group(0)
    return link if re.match(r"https?://", link) else f"https://{link}"


STATUS = {"human_check_failed": 403, "log_not_found": 404, "review_not_found": 404, "review_queue_full": 429, "review_limit": 429,
          "log_fetch_failed": 502, "log_fetch_busy": 503, "report_limit": 429,
          "log_fetch_quota": 503, "link_limit": 429, "room_not_found": 404, "invalid_token": 403, "tables_full": 503, "service_unavailable": 503, "seat_limit": 429, "game_not_finished": 409,
          "branch_unavailable": 400}


def check_point(events: list[dict], at: int) -> None:
    """A point of a review's game a branch starts from (``wire.BranchRequest``), validated once, at the route, before
    opening a table or queuing a simulation."""

    ReviewFrame.read(events, at).record


def refused(error: PlayerError) -> HTTPException:
    headers = {"Retry-After": "5"} if error.code == "log_fetch_busy" else None
    return player_http_error(STATUS.get(error.code, 400), error.code, error.message, headers = headers)


@dataclass
class LinkCounters:
    """What the link endpoint met since this process started."""

    refused: Counter = field(default_factory = Counter)  # links refused, by (code, site)
    queue_full: int = 0  # reviews turned away with the queue full
    human_check_failed: int = 0  # link reads and reviews refused for a missing or failed human check


class RequestAdmission:
    """The shared human check and request facts for gateway and table backend."""

    def __init__(self, human: HumanCheck | None, links: LinkCounters) -> None:
        self.human, self.links = human, links

    async def checked(self, request: Request) -> str | None:
        check = dict(result = "not_asked", kind = None, zone = None, offset = None)
        facts(request)["human_check"] = check
        if self.human is None:
            return None
        tokens = [(kind, value) for kind, name in HEADERS.items() for value in request.headers.getlist(name)]
        check["result"] = "failed" if tokens else "absent"
        try:
            if len(tokens) != 1:
                raise PlayerError("human_check_failed", "Provide exactly one human check.")
            kind, token = tokens[0]
            check["kind"] = kind
            if not token:
                raise PlayerError("human_check_failed", "The request carries an empty human check.")
            remoteip = (request.headers.get("x-visitor") or "").strip() or None
            cdata = await asyncio.to_thread(self.human.verify, kind, token, remoteip = remoteip)
        except PlayerError as error:
            self.links.human_check_failed += 1
            raise refused(error) from None
        zone, offset = read_zone(cdata)
        check.update(result = 'passed', zone = zone, offset = offset)
        return cdata

