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
"""What crosses the page boundary in every game: the shared declarations.

Every message a page and a server exchange is declared here or in its game's ``miai/<game>/wire.py`` as a
``TypedDict`` that forbids keys it does not name. The servers validate what they send against these types (FastAPI
for HTTP answers, ``miai.server.room_gateway`` for socket messages) and parse what they receive with them; the contract and
the pages' TypeScript are derived from them (``miai.server.contract``, ``miai.server.contract_ts``). Builders keep
returning plain dicts.

The parts every game shares are generic in what differs: a room message carries the game's seat and room types, the
stats payload the game's own breakdown.
"""

from __future__ import annotations

from typing import Annotated, Any, Generic, Literal, TypedDict, TypeVar, Union, get_args

from pydantic import ConfigDict, Field, with_config

from miai.server.errors import (
    FATAL_SOCKET_ERROR_CODES,
    PLAYER_ERROR_CODES,
    ErrorParams,
    MoveRefusalCode,
    PlayerErrorCode,
    RefusalCode,
)

FORBID = ConfigDict(extra = "forbid")

S = TypeVar("S")
R = TypeVar("R")
V = TypeVar("V")
M = TypeVar("M")
A = TypeVar("A")
G = TypeVar("G")

# ---- errors --------------------------------------------------------------------


@with_config(FORBID)
class ErrorDetail(TypedDict):
    code: PlayerErrorCode
    # English, for logs and direct API callers; pages show the code in the player's language.
    message: str
    params: ErrorParams


@with_config(FORBID)
class ErrorEnvelope(TypedDict):
    """Every refused page request, on every page server and for every status."""

    detail: ErrorDetail


# ---- socket --------------------------------------------------------------------


@with_config(FORBID)
class Hello(TypedDict):
    type: Literal["hello"]
    player_token: str
    protocol: str


@with_config(FORBID)
class Ping(TypedDict):
    type: Literal["ping"]


@with_config(FORBID)
class Action(TypedDict, Generic[A]):
    """A move, answering the decision the page drew it from: a move to a decision the table has left is refused."""

    type: Literal["action"]
    action: A
    decision_key: str
    submission: str


@with_config(FORBID)
class Pong(TypedDict):
    type: Literal["pong"]


@with_config(FORBID)
class Refusal(TypedDict):
    type: Literal["error"]
    code: RefusalCode
    message: str
    params: ErrorParams


@with_config(FORBID)
class MoveRefusal(TypedDict):
    """A move the table did not take, naming the decision it answered so the page drops exactly that move."""

    type: Literal["error"]
    code: MoveRefusalCode
    message: str
    params: ErrorParams
    decision_key: str
    submission: str


@with_config(FORBID)
class OutdatedRefusal(TypedDict):
    """The page names another contract than the server's, which it names here so the page can wait for its entry."""

    type: Literal["error"]
    code: Literal["page_outdated"]
    message: str
    params: ErrorParams
    protocol: str


SocketRefusal = Annotated[Union[Refusal, MoveRefusal, OutdatedRefusal], Field(discriminator = "code")]


@with_config(FORBID)
class RoomMessage(TypedDict, Generic[S, R]):
    """A room whose game has not started."""

    type: Literal["room"]
    ready: Literal[False]
    your_seat: S
    revision: int
    submission: str
    refusal: MoveRefusal | None
    room: R


@with_config(FORBID)
class StateMessage(TypedDict, Generic[S, R, V, M]):
    type: Literal["state"]
    ready: Literal[True]
    your_seat: S
    revision: int
    submission: str
    refusal: MoveRefusal | None
    room: R
    view: V
    match: M


@with_config(FORBID)
class RoomAnswer(TypedDict, Generic[R]):
    """``GET /api/rooms/{code}``."""

    ready: bool
    room: R


@with_config(FORBID)
class BotPublic(TypedDict):
    """The bot a room plays against, as rooms and replays name it."""

    backend: str
    version: str


# ---- stats ---------------------------------------------------------------------

type StatsRange = Literal["all", "30d", "7d"]
type StatsVersion = Literal["current", "all"]


@with_config(FORBID)
class MeanCi(TypedDict):
    mean: float | None
    sem: float | None
    ci95_low: float | None
    ci95_high: float | None


@with_config(FORBID)
class PlayerWin(TypedDict):
    hands: int
    rate: float | None
    ci95_low: float | None
    ci95_high: float | None


@with_config(FORBID)
class SeriesPoint(TypedDict):
    hand: int
    value: float


@with_config(FORBID)
class Rolling(TypedDict):
    window: int | None
    points: list[SeriesPoint]


@with_config(FORBID)
class OutcomeShares(TypedDict):
    miai_better: float | None
    tie: float | None
    miai_worse: float | None


@with_config(FORBID)
class Overview(TypedDict):
    hands: int
    sessions: int
    players: int
    first_ts: str | None
    last_ts: str | None
    hands_last_24h: int
    sessions_last_24h: int
    hands_last_7d: int
    sessions_last_7d: int
    hands_per_session_mean: float | None
    hands_per_session_median: float | None
    single_hand_session_share: float | None


@with_config(FORBID)
class Performance(TypedDict):
    edge: MeanCi
    edge_total: float
    outcome_shares: OutcomeShares
    player_win: PlayerWin
    cumulative: list[SeriesPoint]
    rolling: Rolling
    # Exact per-hand edges and how often each came: ``[value, count]``.
    edge_counts: list[tuple[float, int]]


@with_config(FORBID)
class DayCount(TypedDict):
    date: str
    hands: int
    sessions: int


@with_config(FORBID)
class HourCount(TypedDict):
    hour: str
    hands: int
    sessions: int


@with_config(FORBID)
class SessionBand(TypedDict):
    label: str
    sessions: int


@with_config(FORBID)
class Activity(TypedDict):
    daily: list[DayCount]
    hourly_7d: list[HourCount]
    weekday_hour: list[list[int]]
    session_lengths: list[SessionBand]


@with_config(FORBID)
class ModeStats(TypedDict, Generic[G]):
    overview: Overview
    performance: Performance
    activity: Activity
    game: G


@with_config(FORBID)
class ModeSummary(TypedDict):
    key: str
    label: str
    hands: int


@with_config(FORBID)
class LeftOut(TypedDict):
    """Hands scripts played in the range, counted nowhere else."""

    hands: int
    sessions: int


@with_config(FORBID)
class LogSummary(TypedDict):
    records: int
    malformed_lines: int
    last_record_ts: str | None
    compute_ms: float


@with_config(FORBID)
class ServerSnapshot(TypedDict):
    started_at: str
    uptime_seconds: float
    memory_rss_mb: float | None
    memory_peak_mb: float


@with_config(FORBID)
class RoomsSnapshot(TypedDict):
    rooms_in_memory: int
    rooms_by_mode: dict[str, int]
    live_sessions: int
    connected_sockets: int
    pending_bot_tables: int


@with_config(FORBID)
class LatencySnapshot(TypedDict):
    count: int
    window: int
    mean_ms: float | None
    p50_ms: float | None
    p90_ms: float | None
    p99_ms: float | None
    max_ms: float | None
    per_minute_15m: float


@with_config(FORBID)
class BotHands(TypedDict):
    resident: int
    capacity: int
    rebuilt: int


@with_config(FORBID)
class LocalPlayers(TypedDict):
    """The players an in-process backend holds."""

    held: int
    capacity: int


@with_config(FORBID)
class SeatsByOrigin(TypedDict):
    external: int
    internal: int


@with_config(FORBID)
class SeatPlayers(TypedDict):
    """The players the seat workers hold, as their last probe answered."""

    capacity: int
    held: int
    held_by_origin: SeatsByOrigin
    external_capacity: int
    caches: int
    cached_by_origin: SeatsByOrigin


@with_config(FORBID)
class PlayersUnknown(TypedDict):
    error: Literal["unavailable", "malformed"]


@with_config(FORBID)
class QueryDay(TypedDict):
    calls: int | None
    addresses: int | None
    answered: int | None
    followed: int | None
    departed: int | None


@with_config(FORBID)
class ActionTraffic(TypedDict):
    scope: Literal["queries_since_process_start"]
    uptime_seconds: float
    pending: int
    players: LocalPlayers | SeatPlayers | PlayersUnknown
    completed: int
    invalid_infosets: int
    failed: int
    queue_rejections: int
    cancelled: int
    mean_response_seconds: float | None
    latency: LatencySnapshot
    last_24h: QueryDay


@with_config(FORBID)
class MatchLogSnapshot(TypedDict):
    configured: bool
    size_bytes: int | None
    modified_at: str | None


@with_config(FORBID)
class SystemSnapshot(TypedDict):
    """The live technical panel of one server process; it resets on restart."""

    server: ServerSnapshot
    rooms: RoomsSnapshot
    bot_decisions: LatencySnapshot
    bot_hands: BotHands | None
    action_api: ActionTraffic
    match_log: MatchLogSnapshot


@with_config(FORBID)
class StatsPayload(TypedDict, Generic[G]):
    """``GET /api/stats``: the match-log dashboard for a range and bots, and the process's technical panel."""

    generated_at: str
    range: StatsRange
    ranges: list[StatsRange]
    version: StatsVersion
    versions: list[StatsVersion]
    unit: str
    modes: list[ModeSummary]
    by_mode: dict[str, ModeStats[G]]
    left_out: LeftOut
    log: LogSummary
    system: SystemSnapshot


PageProblemKind = Literal["render", "error", "rejection", "unavailable"]


@with_config(FORBID)
class PageProblem(TypedDict):
    """``POST /api/page-problems``: one problem a page met. ``route`` is the page's route pattern (``/p/:code``),
    never the path it was opened at; ``build`` the page's own build identity; ``component_stack`` React's, for a
    render failure, else empty."""

    kind: PageProblemKind
    route: str
    build: str
    message: str
    stack: str
    component_stack: str


@with_config(FORBID)
class PageProblemAnswer(TypedDict):
    recorded: Literal[True]


STATS_RANGES: tuple[str, ...] = get_args(StatsRange.__value__)
STATS_VERSIONS: tuple[str, ...] = get_args(StatsVersion.__value__)

# What @miai/ui reads of every game's contract, by the names it reads them by: written to
# miai/ui/src/generated/sharedContract.ts.
SHARED_TYPES: dict[str, object] = dict(
    ErrorEnvelope = ErrorEnvelope,
    Hello = Hello,
    Ping = Ping,
    Pong = Pong,
    SocketRefusal = SocketRefusal,
    PageProblem = PageProblem,
    PageProblemAnswer = PageProblemAnswer,
    # Every game's payload, its own breakdown left open.
    StatsPayload = StatsPayload[Any],
)
SHARED_CONSTANTS: dict[str, tuple[str, ...]] = dict(
    player_error_codes = PLAYER_ERROR_CODES,
    fatal_socket_error_codes = FATAL_SOCKET_ERROR_CODES,
    stats_ranges = STATS_RANGES,
    stats_versions = STATS_VERSIONS,
)


__all__ = [
    "Action",
    "ActionTraffic",
    "BotPublic",
    "ErrorDetail",
    "ErrorEnvelope",
    "FORBID",
    "Hello",
    "ModeStats",
    "MoveRefusal",
    "OutdatedRefusal",
    "PageProblem",
    "PageProblemAnswer",
    "PageProblemKind",
    "Ping",
    "Pong",
    "Refusal",
    "RoomAnswer",
    "RoomMessage",
    "SHARED_CONSTANTS",
    "SHARED_TYPES",
    "STATS_RANGES",
    "STATS_VERSIONS",
    "SocketRefusal",
    "StateMessage",
    "StatsPayload",
    "StatsRange",
    "StatsVersion",
    "SystemSnapshot",
]
