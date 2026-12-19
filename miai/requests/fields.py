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
"""The one allow-list for bodies, query arguments and health attribution."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

GAME_SERVICES = ("riichi", "doudizhu", "guandan", "bridge")
SERVICES = (*GAME_SERVICES, 'broker')
HEADERS = frozenset({"user-agent", "x-request-id", "x-visitor", "content-type", "content-length"})
SECRET_HEADERS = ("x-human-check", "x-proof-of-work", "x-miai-local", "cookie", "authorization")
DURATION_EDGES_MS = (50, 100, 250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000, 120000, 300000)
OUR_REFUSALS = frozenset({"review_queue_full", "tables_full"})
JOB_EVENTS = frozenset({"queued", "started", "finished", "transferred", "failed", "expired", "watchdog", "worker_crash", "redelivered"})
JOB_FUNCTIONS = {'seat': ('bots', 'api'), 'riichilab': ('bots',), 'tenhou': ('tables',), 'table': ('tables',), 'table_seat': ('tables', 'api'), 'review': ('analysis',), 'edit': ('analysis',), 'simulate': ('analysis',),
                 'table_review': ('tables',), 'fetch_tenhou': ('tenhou',), 'fetch_majsoul': ('majsoul',),
                 'fetch': ('tenhou', 'majsoul'), 'queue': ('queue',)}
FAULT_FUNCTIONS = {
    'action_follow_failed': 'api', 'action_calls_failed': 'api',
    "tenhou_log_refused": "tenhou", "majsoul_log_refused": "majsoul", "majsoul_unreadable": "majsoul",
    "table_log_refused": "tables", "table_rebuild_failed": "tables", "tables_sweep_failed": "tables",
    "tenhou_guest_failed": "tables", "tenhou_report_failed": "tables",
    "table_stopped": "tables", "reviews_sweep_failed": "analysis", "review_failed": "analysis",
    "review_ownership_failed": "analysis", "stats_report_failed": "site",
    "tables_follow_failed": "tables", "local_seat_follow_failed": "bots", "local_seat_failed": "bots",
    "table_seat_failed": "tables",
    'gateway_failed': 'analysis', 'table_message_failed': 'tables', 'table_move_failed': 'tables',
    'broker_message_invalid': 'queue', 'broker_job_missing': 'queue', 'broker_job_log_failed': 'queue',
}
# Faults a client reported (a page's own problem): alerted like any fault, but a browser's report is not a measurement of
# our serving, so no function's health counts it.
CLIENT_FAULTS = frozenset({'page_problem'})
REQUEST_CAP = 1024 * 1024
ERROR_CAP = 4096
ADDRESS_DAYS = 60
MAX_DATAGRAM = 2202009  # 2.1 MiB, including the header
REVIEW_STATUS = ("id", "status", "ahead", "elapsed", "estimate", "error", "conflict.at", "conflict.reason")
ALLOWANCE_FIELDS = ("allowance.t", "allowance.service", "allowance.id", "allowance.game")


@dataclass(frozen = True)
class Route:
    service: str
    method: str
    path: str
    function: str
    record_class: str = "other"
    request: tuple[str, ...] = ()
    response: tuple[str, ...] = ()  # empty means length only
    blobs: tuple[str, ...] = ()
    response_blobs: tuple[str, ...] = ()
    args: tuple[str, ...] = ()
    facts: tuple[str, ...] = ()
    logged: bool = True

    @property
    def response_cap(self) -> int:
        return REQUEST_CAP if self.response_blobs else 65536 if self.response else 0


def _routes() -> tuple[Route, ...]:
    entries = []
    for service in GAME_SERVICES:
        def add(method, path, function = "site", **kwargs):
            entries.append(Route(service, method, path, function, **kwargs))

        for path in ("/api/bot", "/api/stats", "/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
            add("GET", path, args = ("range", "version") if path == "/api/stats" and service != "riichi" else ())
            add("HEAD", path)
        add("POST", "/api/act/players", "api", record_class = "act", response = ("player",))
        add("POST", "/api/act/batch", "api", record_class = "act", facts = ("query_count",), request = ("queries[].player", "queries[].input"),
            response = ("answers[].player", "answers[].action", "answers[].error"))
        if service == "riichi":
            add("POST", "/api/act/options", "api", record_class = "act", facts = ("query_count",), request = ("queries[].player", "queries[].input"),
                response = ("answers[].player", "answers[].action", "answers[].error"))
        add("POST", "/api/act", "api", record_class = "act")
        for path in ("/api/act/stats", "/api/act/docs", "/api/act/openapi.json"):
            add("GET", path, "api", record_class = "act")
        add("GET", "/api/commands")  # The receipt and private outcome never enter the request record.
        add("GET", "/api/rooms/{code}", "tables")
        add("POST", "/api/page-problems")
        add("WS", "/ws/rooms/{code}", "tables", record_class = "ws")
        add("GET", "/internal/{path:path}", logged = False)
        add("POST", "/internal/{path:path}", logged = False)
        pages = ("/", "/debug", "/changelog", "/stats")
        if service == "riichi":
            pages += ("/play", "/e", "/p/{code}", "/r/{id}", "/r/{id}/simulate/{at}/{belief}",
                      "/r/{id}/take-over/{at}/{belief}", "/vs/{name}", "/understand", "/health")
        elif service == "bridge":
            pages = ("/", "/room/{code}", "/system", "/changelog", "/stats", "/auction_explorer", "/query")
        else:
            pages += ("/room/{code}", "/replay/{hand_id}")
        for path in (*pages, "/index.html", "/assets", "/assets/{path:path}"):
            add("GET", path)
            add("HEAD", path)
        if service == "riichi":
            add("POST", "/api/logs", "link", record_class = "people", request = ("link",), response = ("seat", "log"),
                response_blobs = ("log",), facts = ALLOWANCE_FIELDS)
            add("POST", "/api/reviews", "analysis", record_class = "people", request = ("seat", "mode"),
                blobs = ("log",), response = REVIEW_STATUS, facts = ALLOWANCE_FIELDS)
            add("GET", "/api/reviews/{id}", "analysis")
            add("GET", "/api/review-logs/{id}", "analysis")
            add("POST", "/api/reviews/{id}/simulate", "analysis", record_class = "people", request = ("at",), response = REVIEW_STATUS,
                facts = ALLOWANCE_FIELDS)
            add("POST", "/api/reviews/{id}/take-over", "tables", record_class = "people", request = ("at",), response = ("room_id",))
            add("POST", "/api/edits/check", "analysis", request = ("seat", "east"),
                blobs = ("events",), response = ("conflict.at", "conflict.reason"))
            add("POST", "/api/edits/review", "analysis", record_class = "people",
                request = ("names", "seat", "east", "mode", "source", "focus", "results"), blobs = ("events",), response = ("id",),
                facts = ALLOWANCE_FIELDS)
            add("POST", "/api/rooms", "tables", record_class = "people",
                request = ("mode", "east", "single", "style", "display_name"), response = ("room_id",))
            add("POST", "/api/rooms/{code}/review", "tables", response = ("id",))
            add("POST", "/api/tenhou/dispatches", "tables", record_class = "people", request = ("room", "east", "players", "count", "style", "speed"),
                response = ("id", "state"))
            add("GET", "/api/tenhou/dispatches/{id}", "tables")
            add("POST", "/api/rooms/{code}/leave", "tables", response = ("state",))
            add("POST", "/api/rooms/{code}/log", "tables", response = ("id",))
            add("POST", "/api/health/report", record_class = "people", request = ("function", "page", "code"), response = ("reported",),
                facts = ALLOWANCE_FIELDS)
            add("GET", "/api/human-check")
            add("GET", "/api/evaluations/{name}")
            add("GET", "/log/{id}")
        else:
            add("POST", "/api/rooms", "tables", request = ("mode", "seat", "seed", "display_name"), response = ("room_id",))
            action = {"doudizhu": "new_game", "guandan": "new_hand", "bridge": "new_board"}[service]
            add("POST", f"/api/rooms/{{code}}/{action}", "tables")
            if service in ("guandan", "bridge"):
                add("POST", "/api/rooms/{code}/join", "tables", request = ("display_name",), response = ("room_id",))
            if service in ("doudizhu", "guandan"):
                add("GET", "/api/hands/{hand_id}", "tables")
            if service == "bridge":
                add("GET", "/api/bidding/models", "api")
                add("POST", "/api/bidding/query", "api",
                    request = ("seed", "vul_ns", "vul_ew", "auction", "selected_hand", "model"),
                    response = ("seed", "vul_ns", "vul_ew", "auction", "current_actor", "current_position",
                                "selected_hand_seat", "selected_hand_position", "suggestion", "legal_actions", "view"))
    return tuple(entries)


ROUTES = _routes()
FUNCTIONS = {
    'riichi': ('analysis', 'tenhou', 'majsoul', 'tables', 'api', 'bots', 'site'),
    'doudizhu': ('doudizhu.tables', 'doudizhu.api', 'doudizhu.site'),
    'guandan': ('guandan.tables', 'guandan.api', 'guandan.site'),
    'bridge': ('bridge.tables', 'bridge.api', 'bridge.site'),
    'broker': ('broker.queue',),
}


def _pattern(path: str) -> re.Pattern:
    pieces = re.split(r"(\{[^}]+\})", path)
    return re.compile("".join(".*" if piece.endswith(":path}") else "[^/]+" if piece.startswith("{")
                              else re.escape(piece) for piece in pieces))


_MATCHERS = tuple((entry, _pattern(entry.path)) for entry in ROUTES)


def route_for(service: str, method: str, path: str) -> Route:
    for entry, pattern in _MATCHERS:
        if entry.service == service and entry.method == method and pattern.fullmatch(path):
            return entry
    return Route(service, method, "<unmatched>", "site")


def functions_for(entry: Route, refs: dict) -> tuple[str, ...]:
    if entry.service not in SERVICES:
        return ()
    if entry.function == "link":
        return (refs["site"],) if refs.get("site") in ("tenhou", "majsoul") else ("tenhou", "majsoul")
    return (entry.function if entry.service == "riichi" else f"{entry.service}.{entry.function}",)


def fault_function(service: str, kind: str) -> str:
    """The function a background fault counts against: none for a client's report."""

    if kind in CLIENT_FAULTS:
        return ""
    function = FAULT_FUNCTIONS[kind]
    return function if service == "riichi" else f"{service}.{function}"


def record_functions(record: dict) -> tuple[str, ...]:
    if record["kind"] == "log":
        return ("log",)
    if record["kind"] == "fault":
        return () if record["fault_kind"] in CLIENT_FAULTS else (record["function"],)
    if record["service"] not in SERVICES:
        return ()
    if record["kind"] == "job":
        functions = JOB_FUNCTIONS[record["class"]]
        return functions if record['service'] == 'riichi' else tuple(f"{record['service']}.{function}" for function in functions)
    entry = route_for(record["service"], record.get("method", "GET"), record.get("path", ""))
    return functions_for(entry, record.get("refs", {}))


def project(value: Any, paths: tuple[str, ...]) -> dict:
    """Select JSON paths, including array members, without retaining sibling fields."""

    tree: dict = {}
    for path in paths:
        node = tree
        for part in path.split("."):
            node = node.setdefault(part, {})

    def select(item, branches):
        kept = {}
        if not isinstance(item, dict):
            return kept
        for part, children in branches.items():
            key = part.removesuffix("[]")
            if key not in item:
                continue
            source = item[key]
            if not children or source is None:
                kept[key] = source
            elif part.endswith("[]") and isinstance(source, list):
                kept[key] = [select(member, children) for member in source]
            elif isinstance(source, dict):
                kept[key] = select(source, children)
        return kept

    return select(value, tree)
