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
"""What crosses the page boundary in Riichi: its declarations over the shared ones of ``miai.server.wire``.

The HTTP process serves tables and their socket, analysis, editor checks, imported games, Tenhou
dispatches, evaluations and service statistics. The contract records each route's declared response.

A review is served as ``review_store.shown`` makes it from the stored FORMAT 4 payload: the store's fields as kept, its
chances and classes at the precision the page draws them, its agreement and its mode's place points.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, NotRequired, Optional, Required, TypedDict, Union

from pydantic import BaseModel, Field, StrictInt, TypeAdapter, model_validator, with_config

from miai.riichi.messages import MAX_POSITION_EVENTS, REVIEW_MODES, BotMode, BranchBelief, ReviewMode, RoomMode
from miai.server.errors import PlayerErrorCode
from miai.server.wire import (
    FORBID,
    Action,
    ActionTraffic,
    Hello,
    MeanCi,
    Ping,
    Pong,
    RoomAnswer,
    RoomMessage,
    ServerSnapshot,
    SocketRefusal,
    StateMessage,
)

TENHOU_ROOM_PATTERN = r"^[1-7][0-9]{3}$"  # Tenhou's permanent private rooms, L1000 to L7999
REVIEW_ID_PATTERN = r"^[0-9a-f]{20}$"


# ---- events -------------------------------------------------------------------

# A tenhou.net/6 log as its site or this server writes it: kept whole, every key as it came.
type TenhouLog = dict[str, Any]
# A hand's result entry as a tenhou.net/6 log states it: its head (a win's or a draw's name), then its figures.
type ResultEntry = list[Any]
# What the health watcher reads as the page's functions, and the page a report names (a path of the site).
type ReportFunction = Literal["analysis", "majsoul", "tenhou", "tables", "api", "bots"]
REPORT_PAGE_PATTERN = r"^/[A-Za-z0-9/_-]{0,63}$"


@with_config(FORBID)
class CompletedField(TypedDict):
    """A field of an event the server completed by a named belief, not by the record."""

    at: int
    field: str
    slot: NotRequired[int]


@with_config(FORBID)
class Completion(TypedDict):
    belief: str
    fields: list[CompletedField]


@with_config(FORBID)
class MjaiEvent(TypedDict, total = False):
    """One MJAI event as the Riichi runtime writes it, a kind naming the fields it has: every hand face up in a review, other
    seats' tiles ``?`` at a live table. Tile names: 1m..9m, 1p.., 1s.., E S W N P F C, 5mr 5pr 5sr."""

    # start_game, start_kyoku, tsumo, dahai, reach, reach_accepted, chi, pon, daiminkan, ankan, kakan, kita, dora, hora,
    # ryukyoku, end_kyoku, end_game; an option that passes a claim is `none`.
    # A North extraction, both as an option and when played, has type "kita", actor and pai "N".
    type: Required[str]
    # A live table's start_game: the seat it is sent to.
    id: int
    actor: int
    target: int
    pai: str
    tsumogiri: bool
    consumed: list[str]
    names: list[str]
    num_players: int
    aka_flag: bool
    # A recorded game's rule, as its log states it.
    rule: dict[str, Any]
    bakaze: str
    kyoku: int
    honba: int
    kyotaku: int
    oya: int
    dora_marker: str
    scores: list[int]
    deltas: list[int]
    tehais: list[list[str] | None]
    # A win's: the winner's concealed tiles, without the winning tile.
    tehai: list[str]
    # The observer of a timed private hand fact, whatever the event's actor.
    tehai_seat: int
    tehai_drawn: str | None
    completion: Completion
    ura_markers: list[str]
    reason: str
    # A win's details as its record states them: each yaku with its han (none for a yakuman), the point line, the
    # liable seat; a live table's own win also states its fu and han.
    yaku: list[tuple[str, int | None]]
    points: str
    pao: int | None
    fu: int | None
    han: int | None


# ---- reviews ----------------------------------------------------------------------


@with_config(FORBID)
class ReviewOption(TypedDict):
    # The move: `none` passes a claim.
    event: MjaiEvent
    p: float
    # The first outcome classes in units of 1/10000, in the server's order, at the step a bar can show.
    classes: list[int]
    # Expected final worth in hundredths of 10,000 points. Policy-only rows have empty classes and null worth.
    reward: int | None


@with_config(FORBID)
class ReviewDecision(TypedDict):
    # Index of the event the decision follows.
    at: int
    # The played option's index; none where the log cannot tell.
    played: int | None
    # The played move is Miai's likeliest; none for a decision not judged.
    matched: bool | None
    bad: bool | None
    # Likeliest first.
    options: list[ReviewOption]
    # Where Miai's likeliest option is a riichi, a chi or a pon: the discards it leads to; empty everywhere else.
    speculative_discards: list[ReviewOption]


@with_config(FORBID)
class HeldTile(TypedDict):
    """A held tile's deal-in chances against each opponent (next, opposite, previous), six point tiers each."""

    pai: str
    seats: list[list[int]]


@with_config(FORBID)
class ReviewTiles(TypedDict):
    """A held-tile table after event ``at``."""

    at: int
    tiles: list[HeldTile]


@with_config(FORBID)
class ReviewSummary(TypedDict):
    decisions: int
    matched: int
    bad: int
    # The sum of each judged decision's closeness to Miai's move (``review_store.agreement``).
    agreement: float


@with_config(FORBID)
class ReviewBranch(TypedDict):
    """A simulation's: the review whose hand Miai played on, from the point where ``at`` of its events had happened, and
    where each draw and indicator after it came from, in event order."""

    review: str
    at: int
    belief: str
    sources: list[Literal["recorded", "sampled", "borrowed"]]


@with_config(FORBID)
class EditedFrom(TypedDict):
    """An edited game's: the review it was edited from, the event its frame showed, the events edited, and what the
    server completed of the stream by a named belief (``belief``, none where it completed nothing)."""

    review: str | None
    focus: int
    edited: list[int]
    completion: Completion
    belief: str | None


@with_config(FORBID)
class Review(TypedDict):
    """A finished review, FORMAT 4."""

    format: Literal[4]
    names: list[str]
    # The seats Miai played, in log order.
    miai_seats: list[int]
    seat: int
    mode: BotMode
    bot_name: str
    east: bool
    events: list[MjaiEvent]
    # Each hand's result entry as its tenhou.net/6 log states it.
    results: list[ResultEntry]
    decisions: list[ReviewDecision]
    # Tables after each event that gives the reviewed seat a new observation, in event order.
    tiles: list[ReviewTiles]
    summary: ReviewSummary
    # Each place's points under the mode, in finishing order.
    place_points: list[float]
    points_per_pt: int | None
    # Only a simulation's and only an edited game's.
    branch: NotRequired[ReviewBranch]
    edited: NotRequired[EditedFrom]


@with_config(FORBID)
class EditConflict(TypedDict):
    """Where the tracker could not follow an edited stream: the frame and why."""

    at: int
    reason: str


@with_config(FORBID)
class Queued(TypedDict):
    id: str
    status: Literal["queued"]
    # Reviews ahead of it.
    ahead: int
    # Seconds already spent waiting and estimated total wait until the review starts.
    elapsed: float
    estimate: float


@with_config(FORBID)
class Running(TypedDict):
    id: str
    status: Literal["running"]
    ahead: int
    # Seconds so far of the `estimate` the server expects the review to take.
    elapsed: float
    estimate: float


@with_config(FORBID)
class Failed(TypedDict):
    id: str
    status: Literal["failed"]
    error: str
    # Where the tracker could not follow an edited stream; absent for any other failure.
    conflict: NotRequired[EditConflict]


@with_config(FORBID)
class Finished(TypedDict):
    id: str
    status: Literal["done"]


@with_config(FORBID)
class FinishedReview(TypedDict):
    id: str
    reviewer: Literal["miai", "external"]
    status: Literal["done"]
    review: Review


# What asking for a review answers: where it stands.
type ReviewProgress = Annotated[Union[Queued, Running, Failed, Finished], Field(discriminator = "status")]
# What a review's page reads: where it stands, the review itself once it is done.
type ReviewStatus = Annotated[Union[Queued, Running, Failed, FinishedReview], Field(discriminator = "status")]


# ---- requests -------------------------------------------------------------------


class TableRequest(BaseModel):
    mode: RoomMode
    east: bool
    # A single hand: East 1 of a hanchan, the game over at its end (with ``east`` false).
    single: bool = False
    style: ReviewMode
    display_name: str


class SeatRequest(BaseModel):
    player_token: str


class ReportRequest(BaseModel):
    """One click on the page's report button: the function, the page and the last refusal."""

    function: ReportFunction
    page: str = Field(pattern = REPORT_PAGE_PATTERN)
    code: Optional[PlayerErrorCode]


class BranchRequest(BaseModel):
    """The number of events shown at a review frame and how to draw from the wall after it."""

    at: int
    belief: BranchBelief


class LinkRequest(BaseModel):
    link: str


class ReviewRecord(BaseModel):
    log: dict
    seat: int
    mode: BotMode


class ReviewRequest(BaseModel):
    log: dict
    seat: int = Field(ge = 0, le = 3)
    mode: ReviewMode


class EditCheck(BaseModel):
    """A seat's own stream, edited on the page, to be checked before it is asked for."""

    seat: int = Field(ge = 0, le = 3)
    east: bool
    events: list[dict] = Field(min_length = 3, max_length = MAX_POSITION_EVENTS)


class EditRequest(BaseModel):
    """A seat's own stream, edited on the page, and what its review keeps of where it came from."""

    names: list[str] = Field(min_length = 3, max_length = 4)
    seat: int = Field(ge = 0, le = 3)
    east: bool
    mode: ReviewMode
    events: list[dict] = Field(min_length = 3, max_length = MAX_POSITION_EVENTS)
    # The review it was opened from, if any, and the event its frame shows.
    source: Optional[str] = Field(default = None, pattern = REVIEW_ID_PATTERN)
    # Each finished hand's result entry, as the log or the review it came from states it: the page shows them.
    results: list = Field(default_factory = list, max_length = 64)
    focus: int = Field(ge = 0)


class DispatchRequest(BaseModel):
    players: Literal[3, 4]
    room: str = Field(pattern = TENHOU_ROOM_PATTERN)
    east: bool
    count: int = Field(ge = 1, le = 3)
    style: ReviewMode
    speed: Literal["fast", "normal", "slow"]  # how the worker paces Miai's answers (miai/riichi/tenhou_pace.py, Pace)

    @model_validator(mode = "after")
    def match_table(self) -> DispatchRequest:
        if self.count >= self.players:
            raise ValueError("A dispatch must leave a seat for the player.")
        if self.style not in REVIEW_MODES[self.players]:
            raise ValueError("The dispatch style must match the table size.")
        return self


# ---- answers ----------------------------------------------------------------------


@with_config(FORBID)
class ProofOfWork(TypedDict):
    modulus: str
    steps: int
    now: int


@with_config(FORBID)
class HumanCheck(TypedDict):
    """The site's Turnstile key and the services available to the page."""

    site_key: str | None
    proof_of_work: ProofOfWork | None
    majsoul_links: bool
    tenhou_dispatch: bool
    health: bool


@with_config(FORBID)
class OpenedTable(TypedDict):
    """A new table against three Miai seats: the player's seat and the token that holds it."""

    room_id: str
    your_seat: int
    your_token: str


@with_config(FORBID)
class LeftTable(TypedDict):
    state: Literal["closed", "over"]


@with_config(FORBID)
class KeptLog(TypedDict):
    """Where a finished table's game is kept for good: its id, its tenhou.net/6 log served at ``/log/<id>``."""

    id: str


@with_config(FORBID)
class ReadLink(TypedDict):
    """A game read from a link, and the seat the link names, if it names one."""

    log: TenhouLog
    seat: int | None


@with_config(FORBID)
class CheckedEdit(TypedDict):
    """An edited stream the tracker can follow (no conflict), or where it cannot."""

    conflict: EditConflict | None


@with_config(FORBID)
class DispatchJoining(TypedDict):
    id: str
    state: Literal["joining"]


@with_config(FORBID)
class DispatchWaiting(TypedDict):
    id: str
    state: Literal["waiting"]
    # When an unfilled room is left, in epoch milliseconds.
    leaves_at: int


@with_config(FORBID)
class DispatchPlaying(TypedDict):
    id: str
    state: Literal["playing"]


@with_config(FORBID)
class DispatchedGame(TypedDict):
    log_id: str
    # The seat that was not Miai's; none when more than one was not.
    seat: int | None


@with_config(FORBID)
class DispatchFinished(TypedDict):
    id: str
    state: Literal["finished"]
    games: list[DispatchedGame]


@with_config(FORBID)
class DispatchUnfilled(TypedDict):
    id: str
    state: Literal["unfilled"]


@with_config(FORBID)
class DispatchFailed(TypedDict):
    id: str
    state: Literal["failed"]


# Miai sent into a Tenhou private room: where it stands.
type Dispatch = Annotated[Union[DispatchJoining, DispatchWaiting, DispatchPlaying, DispatchFinished, DispatchUnfilled,
                                DispatchFailed], Field(discriminator = "state")]


# ---- evaluations ------------------------------------------------------------------


@with_config(FORBID)
class EvaluationSide(TypedDict):
    key: str
    name: str
    style: str | None
    version: str | None


@with_config(FORBID)
class EvaluationRow(TypedDict):
    """Two sides' ratio of group totals, each with its standard error."""

    label: str
    kind: Literal["rate", "points", "number", "place"]
    left: float | None
    right: float | None
    left_error: float | None
    right_error: float | None


@with_config(FORBID)
class EvaluationSection(TypedDict):
    title: str
    rows: list[EvaluationRow]


@with_config(FORBID)
class EvaluationSpread(TypedDict):
    group_sd: float
    independent_sd: float
    variance_ratio: float


@with_config(FORBID)
class EvaluationScoring(TypedDict):
    key: str
    points: list[float]
    edge: MeanCi
    lone: list[MeanCi]
    spread: EvaluationSpread | None


@with_config(FORBID)
class EvaluationFaults(TypedDict):
    illegal_replies: int
    rejected_events: int
    rule_divergences: int
    unscored_wins: int


@with_config(FORBID)
class EvaluationSample(TypedDict):
    groups: int
    planned: int
    hanchans: int
    waiting: int
    hands: int


@with_config(FORBID)
class EvaluationSampleGame(TypedDict):
    """One sample hanchan from the evaluation: its id in the log store (its tenhou.net/6 log at ``/log/<id>``) and its
    pre-computed lone-seat review."""

    group: int
    lone: str
    seat: int
    scores: list[int]
    log_id: str
    review_id: str | None


@with_config(FORBID)
class Evaluation(TypedDict):
    """A duplicate evaluation of Miai against another bot, as ``server/evaluation.py`` writes it."""

    key: str
    title: str
    status: str
    started: str
    sides: list[EvaluationSide]
    points: list[float]
    length: str
    referee: str
    generated_at: str
    faults: EvaluationFaults
    sample: EvaluationSample
    edge: MeanCi
    lone: list[MeanCi]
    mean_place: EvaluationRow
    # The same games under each Miai style's own places, in an evaluation of Miai's styles; empty elsewhere.
    scorings: list[EvaluationScoring]
    sections: list[EvaluationSection]
    yaku: list[EvaluationRow]
    spread: EvaluationSpread | None
    samples: list[EvaluationSampleGame]


# ---- stats --------------------------------------------------------------------------


@with_config(FORBID)
class RunningReview(TypedDict):
    elapsed: float
    estimate: float
    mode: BotMode
    source: str


@with_config(FORBID)
class ReviewQueue(TypedDict):
    limit: int
    waiting: int
    running: RunningReview | None


@with_config(FORBID)
class RecentReviews(TypedDict):
    count: int
    mean_seconds: float | None


@with_config(FORBID)
class ReviewSeconds(TypedDict):
    mean: float
    p95: float
    max: float
    timed: int


@with_config(FORBID)
class Spread(TypedDict):
    median: float
    q1: float
    q3: float


@with_config(FORBID)
class DayReviews(TypedDict):
    count: int
    scripts: int
    by_source: dict[str, int]
    # From the desk's accepting a person's ask to its result, the reading of the game and the queue included.
    wait: ReviewSeconds | None
    # The review itself, once a worker has taken it.
    seconds: ReviewSeconds | None
    agreement: Spread | None
    bad_rate: Spread | None


@with_config(FORBID)
class Count(TypedDict):
    count: int


@with_config(FORBID)
class ThreePlayerModes(TypedDict):
    first: int
    balanced: int
    avoid_third: int


@with_config(FORBID)
class FourPlayerModes(TypedDict):
    first: int
    balanced: int
    avoid_fourth: int
    human: int


@with_config(FORBID)
class ReviewHour(TypedDict):
    """One UTC hour's reviews: by people and by scripts, and people's by where the game came from and by mode."""

    t: int
    people: int
    scripts: int
    tenhou: int
    majsoul: int
    table: int
    pasted: int
    simulation: int
    three: ThreePlayerModes
    four: FourPlayerModes


@with_config(FORBID)
class UsersByService(TypedDict):
    reviews: int
    tables: int
    tenhou: int


@with_config(FORBID)
class Users(TypedDict):
    last_24h: int
    last_7d: int
    reviews: int
    tables: int
    tenhou: int
    last_30d: UsersByService


@with_config(FORBID)
class ByWhom(TypedDict):
    people: int
    scripts: int


@with_config(FORBID)
class WhomHour(TypedDict):
    t: int
    people: int
    scripts: int


@with_config(FORBID)
class EditFigures(TypedDict):
    last_24h: ByWhom
    last_30d: ByWhom
    hourly: list[WhomHour]


@with_config(FORBID)
class ReviewFigures(TypedDict):
    last_10min: RecentReviews
    last_24h: DayReviews
    last_30d: Count
    hourly: list[ReviewHour]
    users: Users | None
    edits: EditFigures


@with_config(FORBID)
class RefusedLinks(TypedDict):
    code: str
    site: str
    count: int


@with_config(FORBID)
class Problems(TypedDict):
    refused: list[RefusedLinks]
    queue_full: int
    human_check_failed: int
    review_limit: int
    review_refused: dict[str, int]
    faults: dict[str, int]


@with_config(FORBID)
class MajsoulAccount(TypedDict):
    """One account of the Mahjong Soul pool, nothing that names it."""

    resting_seconds: int
    current: bool
    left: int
    cap: int
    calls: int


@with_config(FORBID)
class MajsoulPool(TypedDict):
    available: Literal[True]
    accounts: list[MajsoulAccount]
    ready_at: float | None
    fetched: int
    refusals: int
    fetched_24h: int
    calls_per_day: int


@with_config(FORBID)
class Places(TypedDict):
    """The player's places over some games: how many of each, and their mean with its interval."""

    key: str
    games: int
    places: list[int]
    place: MeanCi


@with_config(FORBID)
class PlayerRecord(TypedDict):
    games: int
    since: float | None
    hands: int
    wins: int
    deal_ins: int
    riichi: int
    places: list[Places]


@with_config(FORBID)
class TablesDay(TypedDict):
    opened: int
    finished: int
    scripts: int


@with_config(FORBID)
class TablesHour(TypedDict):
    t: int
    finished: int
    unfinished: int
    scripts: int
    hanchan: int
    east: int
    single: int
    take_over: int


@with_config(FORBID)
class TableRecords(TypedDict):
    current: PlayerRecord
    every: PlayerRecord


@with_config(FORBID)
class TableFigures(TypedDict):
    three: TableRecords
    four: TableRecords
    playing: int
    since: float | None
    opened: int
    finished: int
    last_24h: TablesDay
    hands: int
    wins: int
    deal_ins: int
    riichi: int
    hourly: list[TablesHour]


@with_config(FORBID)
class DispatchHour(TypedDict):
    t: int
    unfinished: int
    hanchan: int
    east: int


@with_config(FORBID)
class DispatchFigures(TypedDict):
    in_play: int
    hourly: list[DispatchHour]
    three: TableRecords
    four: TableRecords


@with_config(FORBID)
class CallsHour(TypedDict):
    t: float
    calls: int


@with_config(FORBID)
class RiichiActionTraffic(ActionTraffic):
    """The Action API's figures, with its calls by the hour over the last day."""

    hourly: list[CallsHour]


@with_config(FORBID)
class RiichiStats(TypedDict):
    """``GET /api/stats``: the operator dashboard's figures (``server/stats.py``)."""

    generated_at: str
    server: ServerSnapshot
    queue: ReviewQueue
    reviews: ReviewFigures
    problems: Problems | None
    links_read: dict[str, int] | None
    majsoul: MajsoulPool | None
    majsoul_status: Literal["unavailable", "disabled", "available"]
    tables: TableFigures | None
    tenhou: DispatchFigures | None
    action_api: RiichiActionTraffic


# ---- the live table's socket ------------------------------------------------------


@with_config(FORBID)
class SeatMeta(TypedDict):
    kind: Literal["human", "bot"]
    display_name: str


@with_config(FORBID)
class RoomMeta(TypedDict):
    code: str
    mode: RoomMode
    east: bool
    single: bool
    seats: dict[str, SeatMeta]


@with_config(FORBID)
class NoMatch(TypedDict):
    """A live table plays one game: its socket's match says nothing."""


@with_config(FORBID)
class LiveView(TypedDict):
    """The player's view of a live table: the game so far as the player's seat sees it, and the decision under way."""

    seat: int
    names: list[str]
    miai_seats: list[int]
    east: bool
    single: bool
    # Every event so far as the player's seat receives it: its own deal and draws, other seats' tiles ``?``.
    events: list[MjaiEvent]
    # Each finished hand's result entry, as its tenhou.net/6 log states it.
    results: list[ResultEntry]
    options: list[MjaiEvent]
    riichi_discards: list[MjaiEvent]
    # The decision the options answer: an action names it as its decision key.
    turn: int
    # A hand has ended and the table waits for the player to go on to the next.
    waiting: bool
    over: bool
    # A win is being announced: the page shows its declaration until the server lets its settlement show.
    announcing: bool
    # Each place's points under the style the Miai seats play, first to fourth.
    place_points: list[float]
    points_per_pt: int | None


@with_config(FORBID)
class Pick(TypedDict):
    """One of the table's options, by its place among them."""

    pick: StrictInt


@with_config(FORBID)
class Riichi(TypedDict):
    """A riichi, by its option's place, with its declaration discard, by its place among the riichi's discards."""

    riichi: StrictInt
    discard: StrictInt


@with_config(FORBID)
class NextHand(TypedDict):
    """On to the next hand, from a hand's end."""

    next: Literal[True]


# A move for the decision the action's ``decision_key`` names: the table's turn.
type LiveMove = Union[Pick, Riichi, NextHand]

PageMessage = Annotated[Union[Hello, Ping, Action[LiveMove]], Field(discriminator = "type")]
ServerMessage = Annotated[
    Union[Pong, SocketRefusal, RoomMessage[str, RoomMeta], StateMessage[str, RoomMeta, LiveView, NoMatch]],
    Field(discriminator = "type"),
]
RoomInfo = RoomAnswer[RoomMeta]
PAGE_MESSAGES: TypeAdapter[Any] = TypeAdapter(PageMessage)


@with_config(FORBID)
class Reported(TypedDict):
    reported: Literal[True]


# The values the page shares with the server: written to the contract's constants.
CONSTANTS: dict[str, Any] = dict(review_modes = REVIEW_MODES,
                                 report_page_pattern = REPORT_PAGE_PATTERN)


__all__ = [
    "CONSTANTS", "BranchRequest", "CheckedEdit", "Dispatch", "DispatchRequest", "EditCheck", "EditConflict", "EditRequest",
    "Evaluation", "HumanCheck", "KeptLog", "LeftTable", "LinkRequest", "LiveMove", "LiveView", "NextHand", "OpenedTable", "PAGE_MESSAGES",
    "PageMessage", "Pick", "REPORT_PAGE_PATTERN", "REVIEW_MODES", "ReadLink", "ReportFunction", "ReportRequest",
    "Reported", "Review", "ReviewMode", "ReviewProgress", "ReviewRequest", "ReviewStatus", "Riichi", "RiichiStats",
    "RoomInfo", "RoomMeta", "SeatRequest", "ServerMessage", "TENHOU_ROOM_PATTERN", "TableRequest", "TenhouLog",
]
