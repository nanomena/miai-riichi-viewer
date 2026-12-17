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
"""Live tables: one player against Miai on the real rules.

Stateless-gateway edition: authoritative room metadata, event journals, and per-seat views live in
Riichi's SQLite database (:class:`miai.server.room_store.RoomStore`). The ``riichi-table`` worker
runs :class:`TableService`, driving Miai turns over ``riichi.seat.v3``,
committing every display frame to SQLite, and publishing lightweight ``{code, seq}`` notifications
over :class:`miai.server.room_bus.RoomBus`.
"""

from __future__ import annotations

import asyncio
from collections import deque
from functools import partial
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field, replace
import logging
from pathlib import Path
import secrets
import sqlite3
import string
import time
from typing import Awaitable, Callable, Optional, TypeVar
from weakref import WeakValueDictionary

import numpy as np

from riichi_runtime.game.branch import BELIEFS, Branch, BranchError, Shuffle, branch
from riichi_runtime.game.live_table import MahjongLiveTable, private
from riichi_runtime.game.table_rules import TABLES, TableRules
from riichi_runtime.game.tenhou6 import final_scores, hand_results, tenhou6_log
from riichi_runtime.mahjax.red_mahjong.action import Action

from miai.riichi.branch_deals import draw_deal, system_shuffle
from miai.riichi.frames import ReviewFrame
from miai.riichi.game_logs import GameLogs, LOG_ADDRESS, TABLE_TITLE
from miai.riichi.game_book import (
    GameBook,
    IDLE_AT_SWITCH,
    ROOM_MODES,
    ROOM_PLAYERS,
    NAME_LENGTH,
    STYLE_NAMES,
    available_mb,
)
from miai.riichi.lateness import Histogram
from miai.riichi.messages import REVIEW_MODES, SeatRestart
from miai.riichi.miai_seats import MiaiSeats, admit_miai_seats, promised_table_seats
from miai.riichi.modes import Scoring, bot_for, finish_scoring
from miai.riichi.review_requests import game_id
from miai.riichi.seat_tasks import SeatTasks
from miai.server.seats.tasks import SeatUnknownError
from miai.server.seats.turns import Submitted, playing
from miai.riichi.seat_identity import ROOM_GAME, room_identity
from miai.riichi.seat_turns import SeatTurn
from miai.server.bot import BotIdentity
from miai.server.broker.client import BrokerUnavailable
from miai.server.broker.worker import STORAGE_ERRORS
from miai.server.errors import PlayerError
from miai.server.faults import Faults, place_of
from miai.server.room_bus import RoomBus
from miai.server.room_store import (
    Revision,
    RoomCreationExistsError,
    RoomEventInput,
    RoomExistsError,
    RoomChanged,
    RoomRow,
    RoomStore,
)
from miai.server.table_worker import ClockedTables, STALLED, Stalls, stored_evidence


log = logging.getLogger("miai.riichi.server")

_ROOM_CODE_ALPHABET = string.ascii_uppercase + string.digits


def random_room_code() -> str:
    return "".join(secrets.choice(_ROOM_CODE_ALPHABET) for _ in range(6))


@dataclass(frozen = True)
class Pace:
    """How the table is paced, inference included in every wait:

    - after any discard, a pause drawn from `discard` before the table goes on (the next draw, a call or a win),
      the same whether or not anyone could call it, so the pause never tells;
    - a Miai seat thinks at least `think` after its draw before it plays;
    - a chi or pon stays `call` before its caller thinks on; a kan or North extraction stays `announce` before its
      replacement draw;
    - a riichi is announced with its discard, as Mahjong Soul shows it: the declaration goes straight on to the discard,
      which holds the table `announce`; a win stays `announce` before its settlement.
    """

    discard: tuple[float, float] = (0.4, 0.8)
    think: float = 0.8
    call: float = 0.8
    announce: float = 1.2
    draw_discard: Callable[[float, float], float] = secrets.SystemRandom().uniform

    def sample_discard(self) -> float:
        return self.draw_discard(*self.discard)

    def wait(self, events: list[dict], *, thinking: bool, discard_pause: float) -> float:
        """How long after the step that made `events` the next one plays; `thinking` when a Miai seat decides it."""

        kinds = {event["type"] for event in events}
        if "dahai" in kinds:
            return discard_pause
        if "reach" in kinds:
            return 0.0
        if kinds & REPLACEMENT_CALLS:
            return self.announce + (self.think if thinking else 0.0)
        if kinds & CALLS:
            return self.call + (self.think if thinking else 0.0)
        return self.think if thinking else 0.0


REPLACEMENT_CALLS = {"daiminkan", "ankan", "kakan", "kita"}
CALLS = {"chi", "pon"} | REPLACEMENT_CALLS

# The steps the warm-up plays: enough for draws, discards and claim windows to have compiled their programs.
WARM_STEPS = 60
# Rules replay has no model calls; yield between chunks even when rebuilding a long game from SQLite.
REPLAY_STEPS = 64

T = TypeVar("T")


class TableWorker:
    """One rules thread; model decisions await AMQP on the event loop."""

    def __init__(self) -> None:
        self._executor = ThreadPoolExecutor(max_workers = 1, thread_name_prefix = "riichi-tables")
        self._asked = 0
        self._waiting: set[asyncio.Future] = set()
        self._queue: deque[tuple] = deque()
        self._active: Optional[asyncio.Future] = None
        self._stopped = False

    async def run(self, fn: Callable[..., T], *args) -> T:
        # Shielded: a step that has started is finished and kept even if the caller goes away.
        if self._stopped:
            raise asyncio.CancelledError("The tables' worker has stopped.")
        self._asked += 1
        future = asyncio.get_running_loop().create_future()
        self._waiting.add(future)
        future.add_done_callback(self._answered)
        self._queue.append((fn, args, future))
        if self._active is None:
            self._start_next()
        return await asyncio.shield(future)

    def _start_next(self) -> None:
        # Only one rules job is submitted at a time; queued work can still be cancelled at shutdown.
        if self._queue and not self._stopped:
            fn, args, answer = self._queue.popleft()
            self._active = asyncio.get_running_loop().run_in_executor(self._executor, fn, *args)
            self._active.add_done_callback(lambda done: self._finished(done, answer))

    def _finished(self, done: asyncio.Future, answer: asyncio.Future) -> None:
        self._active = None
        if done.cancelled():
            answer.cancel()
        elif done.exception() is not None:
            answer.set_exception(done.exception())
        else:
            answer.set_result(done.result())
        self._start_next()

    def _answered(self, future: asyncio.Future) -> None:
        self._asked -= 1
        self._waiting.discard(future)

    async def stop(self) -> None:
        """Ends the worker for a process that is stopping: the step it is in finishes, every queued
        step is cancelled, and none is taken after."""

        waiting = list(self._waiting)
        self.close()
        if waiting:
            await asyncio.wait(waiting)

    def busy(self) -> bool:
        """Whether a rules job is running or queued."""

        return self._asked > 0

    def close(self) -> None:
        self._stopped = True
        while self._queue:
            *_, answer = self._queue.popleft()
            answer.cancel()
        self._executor.shutdown(wait = False, cancel_futures = True)


@dataclass
class Played:
    """What one table step made, computed on the worker and applied to the session on the event loop."""

    events: list[dict]
    over: bool
    deciding: list[int]
    options: list[dict]
    actions: list[int]
    # The wall the step dealt the next hand from, journalled beside the step; None when it dealt no hand.
    wall: Optional[list[int]]
    # The discards a riichi would allow the player now, so the page can ask for one before declaring.
    riichi_discards: list[dict] = field(default_factory = list)


@dataclass(frozen = True)
class DealtStep:
    """A journalled step that ended a hand, and the wall journalled beside it that dealt the next one."""

    actions: dict[int, int]
    wall: list[int]


def shuffled_wall(rules: TableRules, shuffle: Shuffle) -> list[int]:
    """A complete wall shuffled uniformly, in the layout the table deals from."""

    return shuffle(np.asarray(sorted(rules.inventory().elements()), dtype = np.int8)).tolist()


def hand_end(played: Played) -> tuple[Played, Optional[Played]]:
    """A step as the table plays it: the table deals the next hand in the step that ends a hand, but goes as far as
    the hand's `end_kyoku` and waits there for the player's Next hand, which brings the next hand's deal and the
    step's decision. A step that ends no hand, or ends the game, stays whole, with nothing to wait for."""

    end = next((at for at, event in enumerate(played.events) if event["type"] == "end_kyoku"), None)
    if end is None or played.over:
        return played, None
    return (
        Played(events = played.events[:end + 1], over = False, deciding = [], options = [], actions = [], wall = None),
        replace(played, events = played.events[end + 1:]),
    )


def play_table(table: MahjongLiveTable, actions: dict[int, int]) -> tuple[list[dict], bool]:
    """Advance the table and award its final deposits in first-dealer order."""
    events, over = table.play(actions)
    if over:
        end = events[-1]
        rotation = table.rotation
        scores = final_scores(rotation.native_values(end["scores"]), end["kyotaku"])
        events[-1] = dict(end, scores = rotation.public_values(scores), kyotaku = 0)
    return events, over


@dataclass
class TableGame:
    """Authoritative rules and SQLite-journal-derived decision cursors; no model state."""

    table: MahjongLiveTable
    bots: dict[int, SeatTurn]
    seat: int
    code: str
    shuffle: Shuffle  # draws the wall of each hand the table deals from now on
    played: list[Played] = field(default_factory = list)
    steps: int = 0
    records: int = 0
    closed: bool = False  # its seats were closed: the table holds none of Miai's any more
    _choices: dict[int, int] = field(default_factory = dict, init = False)

    def opened(self, pieces: list[list[dict]]) -> None:
        if self.played:
            raise RuntimeError("The table is already open.")
        for events in pieces:
            self._feed(self._record(events, False, None))

    def decisions(self) -> dict[int, bool]:
        return {
            seat: bool(self.table.declaring(seat))
            for seat in self.table.deciding()
            if seat in self.bots and seat not in self._choices
        }

    def selected(self, actions: dict[int, int]) -> dict[int, int]:
        if set(actions) - set(self.decisions()):
            raise ValueError("A seat answer belongs to another table decision.")
        self._choices.update(actions)
        return dict(self._choices)

    def play(self, actions: dict[int, int]) -> Played:
        missing = set(self.decisions())
        if missing:
            raise RuntimeError(f"Table {self.code} step {self.steps + 1}: ask Miai seats {sorted(missing)} before play.")
        played = self._advance(actions, lambda: shuffled_wall(self.table.rules, self.shuffle))
        self._feed(played)
        self.records += 1
        return played

    def replay(self, record: dict[int, int] | DealtStep | SeatRestart) -> None:
        if isinstance(record, SeatRestart):
            self.restarted(record)
            return
        for seat, declaring in self.decisions().items():
            self.bots[seat].replayed(self.steps, declaring = declaring)
        if isinstance(record, DealtStep):
            self._feed(self._advance(record.actions, lambda: record.wall))
        else:
            self._feed(self._advance(record, self._unjournalled))
        self.records += 1

    @staticmethod
    def _unjournalled() -> list[int]:
        raise RuntimeError("The journal holds no wall for the hand this step deals.")

    def restarted(self, record: SeatRestart) -> None:
        self.bots[record.seat].restarted(record.game)
        self.records += 1

    def _feed(self, played: Played) -> None:
        for bot in self.bots.values():
            bot.feed(played.events)

    def _advance(self, actions: dict[int, int], wall: Callable[[], list[int]]) -> Played:
        """One step; one that ends a hand with the match going on deals the next hand from ``wall()``."""

        events, over = play_table(self.table, actions)
        dealt = None
        if self.table.dealing:
            dealt = wall()
            events = [*events, *self.table.deal(dealt)]
        played = self._record(events, over, dealt)
        self.steps += 1
        self._choices.clear()
        return played

    def _record(self, events: list[dict], over: bool, wall: Optional[list[int]]) -> Played:
        played = TableSession._after(self.table, events, over, self.seat, wall)
        self.played.append(played)
        return played

    async def close(self, *, record_id: str) -> None:
        results = await asyncio.gather(
            *(bot.close(self.steps, record_id = record_id) for bot in self.bots.values()),
            return_exceptions = True,
        )
        errors = [result for result in results if isinstance(result, BaseException)]
        if errors:
            raise BaseExceptionGroup("The table seats could not all close.", errors)
        self.closed = True


@dataclass(frozen = True)
class HumanMove:
    """One accepted move; a riichi includes its declaration discard."""

    action: int
    discard: Optional[dict] = None


CommitFrame = Callable[..., Awaitable[int]]
Pause = Callable[[float], Awaitable[None]]


class TableSession:
    """One live game: the table, its Miai seats, and the player's decision when the table waits for one."""

    def __init__(
        self,
        *,
        game: TableGame,
        names: list[str],
        styles: list[Optional[str]],
        source_length: str,
        worker: TableWorker,
        pace: Pace,
        code: str,
        created: float,
        client: str,
        book: GameBook,
        keep_log: Callable[[TableSession], Awaitable[None]],
        bot: BotIdentity,
        scoring: Scoring | None,
        played_from: int,
        request_id: Callable[[], str],
        branch_of: Optional[str] = None,
    ) -> None:
        if sorted([*game.bots, game.seat]) != list(range(len(styles))):
            raise ValueError("A table seats one player and a Miai seat for each opponent.")
        self.game = game
        self.names = names
        self.styles = styles
        self.finish_scoring = finish_scoring(scoring)
        self.source_length = source_length
        self.branch_of = branch_of
        self.played_from = played_from
        self.worker = worker
        self.request_id = request_id
        self.pace = pace
        self.code = code
        self.created = created
        self.client = client
        self.book = book
        self.keep_log = keep_log
        self.finished: dict | None = None
        self.booked = False
        self.bot = bot
        self.events: list[dict] = []
        self.private: list[dict] = []
        self.results: list = []
        self.over = False
        self.deciding: list[int] = []
        self.options: list[dict] = []
        self.riichi_discards: list[dict] = []
        self.option_actions: list[int] = []
        self.frame = 0
        self.turn = 0
        self.announcing = False
        self.revealing: Played | None = None
        self.reveal_at: float | None = None
        self.dealt: Optional[Played] = None
        self.human_action: Optional[HumanMove] = None
        self.bot_actions: Optional[dict[int, int]] = None
        self.late = Histogram()
        self.choose_ms_max = self.play_ms_max = 0.0
        self.lateness: Optional[Histogram] = None
        self.played_at = 0.0
        self.last_events: list[dict] = []
        self.discard_pause = 0.0
        self._driving = asyncio.Lock()

    @property
    def table(self) -> MahjongLiveTable:
        return self.game.table

    @property
    def bots(self) -> dict[int, SeatTurn]:
        return self.game.bots

    @property
    def length(self) -> str:
        return self.table.length

    @property
    def seat(self) -> int:
        return self.game.seat

    @property
    def waiting(self) -> bool:
        """A hand has ended: the table waits for the player to go on."""

        return self.dealt is not None

    async def close(self) -> None:
        """End the logical room seats; worker teardown only discards this reconstruction."""
        async with self._driving:
            await self.game.close(record_id = self.request_id())

    def _restart_seat_record(self, seat: int) -> SeatRestart:
        record = SeatRestart(seat = seat, game = self.game.bots[seat].game, reason = "UnknownSeat")
        self.game.restarted(record)
        return record

    async def choose(self, commit: CommitFrame) -> dict[int, int]:
        decisions = await self.worker.run(self.game.decisions)
        record_id = self.request_id()

        async def answer(seat: int, declaring: bool) -> tuple[int, int]:
            bot = self.game.bots[seat]
            try:
                value = await bot.choose(self.game.steps, declaring = declaring, record_id = record_id)
            except SeatUnknownError:
                record = await self.worker.run(self._restart_seat_record, seat)
                await commit(events = [RoomEventInput(kind = "seat_restart", payload = record.model_dump())])
                try:
                    value = await bot.choose(self.game.steps, declaring = declaring, record_id = record_id)
                except SeatUnknownError as error:
                    raise RuntimeError("A reconstructed table seat is still unknown.") from error
            return seat, value

        results = await asyncio.gather(
            *(answer(seat, declaring) for seat, declaring in decisions.items()),
            return_exceptions = True,
        )
        errors = [result for result in results if isinstance(result, BaseException) and not isinstance(result, Submitted)]
        if errors:
            raise BaseExceptionGroup("The table seats could not all answer.", errors)
        if any(isinstance(result, Submitted) for result in results):
            raise Submitted
        return await self.worker.run(self.game.selected, dict(results))

    # ----- on the worker -----

    @staticmethod
    def _after(table: MahjongLiveTable, events: list[dict], over: bool, seat: int, wall: Optional[list[int]]) -> Played:
        deciding = [] if over else table.deciding()
        options = table.options(seat) if seat in deciding else []
        return Played(
            events = events,
            over = over,
            deciding = deciding,
            options = options,
            actions = [table.action_of(seat, option) for option in options],
            wall = wall,
            riichi_discards = table.riichi_discards(seat) if seat in deciding else [],
        )

    @staticmethod
    def _journal(actions: dict[int, int], played: Played) -> list[RoomEventInput]:
        """A step's journal entry, and beside it the wall of the hand it dealt, if it dealt one."""

        recorded = [RoomEventInput(kind = "step", payload = {str(seat): int(action) for seat, action in sorted(actions.items())})]
        if played.wall is not None:
            recorded.append(RoomEventInput(kind = "deal", payload = dict(wall = played.wall)))
        return recorded

    def _play(self, actions: dict[int, int], discard: Optional[dict] = None) -> tuple[Played, list[RoomEventInput]]:
        played = self.game.play(actions)
        recorded = self._journal(actions, played)
        if discard is None:
            return played, recorded
        # The rules still record two steps, as bots and replay do. Neither the page nor the session
        # waits between them; both events go out in one atomic SQLite commit.
        discard_actions = {self.seat: self.table.action_of(self.seat, discard)}
        discarded = self.game.play(discard_actions)
        recorded += self._journal(discard_actions, discarded)
        played = replace(discarded, events = [*played.events, *discarded.events])
        return played, recorded

    # ----- on the event loop -----

    def take(self, events: list[dict]) -> None:
        """Takes a step's events onto the table, and each finished hand's result."""

        self.events.extend(events)
        self.private.extend(private(event, self.seat) for event in events)
        if any(event["type"] in ("end_kyoku", "end_game") for event in events):
            self.results = hand_results(self.events)

    def _commit_turn(self) -> None:
        """Advance the decision turn and clear stale decision state before any broadcast of the next step."""

        self.turn += 1
        self.deciding = []
        self.options, self.option_actions = [], []
        self.riichi_discards = []
        self.human_action = None
        self.bot_actions = None

    def _install(self, played: Played) -> None:
        """Install the final events and next decision of an already-committed step; at a hand's end, as far as the
        hand's `end_kyoku`, the next hand's deal waiting for Next hand (`hand_end`)."""

        played, self.dealt = hand_end(played)
        self.take(played.events)
        self.over = played.over
        self.deciding = played.deciding
        self.options, self.option_actions = played.options, played.actions
        self.riichi_discards = played.riichi_discards
        self.played_at = time.monotonic()
        if any(event["type"] == "dahai" for event in played.events):
            declared = any(event["type"] == "reach" for event in [*self.last_events, *played.events])
            self.discard_pause = self.pace.announce if declared else self.pace.sample_discard()
        self.last_events = played.events

    def apply(self, played: Played) -> None:
        """Takes a step's outcome into the session without pacing: commit its turn, then install its state."""

        if self.waiting:
            self.go_on()
        self._commit_turn()
        self._install(played)

    def go_on(self) -> None:
        """The player's Next hand: the next hand's deal goes on the table with its decision, a step of its own."""

        if self.dealt is None:
            raise PlayerError("move_illegal", "The table is not waiting for the next hand.")
        dealt = self.dealt
        self._commit_turn()
        self._install(dealt)

    def view_for(self, viewer_seat: str) -> dict:
        if int(viewer_seat) != self.seat:
            raise ValueError(f"Seat {viewer_seat} is no player's seat at this table.")
        offered = self.human_action is None and not self.waiting
        return dict(
            seat = self.seat,
            names = self.names,
            miai_seats = [seat for seat, style in enumerate(self.styles) if style is not None],
            east = self.source_length == "east",
            single = self.length == "single",
            events = self.private,
            results = self.results,
            options = self.options if offered else [],
            riichi_discards = self.riichi_discards if offered else [],
            turn = self.turn,
            waiting = self.waiting,
            over = self.over,
            announcing = self.announcing,
            **self.finish_scoring,
        )

    async def submit_human_action(self, *, seat: str, action: dict, decision_key: str) -> None:
        """The player's move (`wire.LiveMove`, its shape already read) for the decision ``decision_key`` names."""

        if int(seat) != self.seat:
            raise RuntimeError(f"Seat {seat} does not play at this table.")
        if decision_key != str(self.turn):
            raise PlayerError("move_stale", "That move answers an earlier decision.")
        if "next" in action:
            self.go_on()
            return
        if self.waiting:
            raise PlayerError("table_waiting", "The table waits for the next hand.")
        if self.seat not in self.deciding:
            raise PlayerError("not_your_turn", "The table waits for another seat.")
        if self.human_action is not None:
            raise PlayerError("move_stale", "A move for this decision is already in.")
        if "riichi" in action:
            riichi, discard = action["riichi"], action["discard"]
            if (
                not 0 <= riichi < len(self.options)
                or self.options[riichi]["type"] != "reach"
                or not 0 <= discard < len(self.riichi_discards)
            ):
                raise PlayerError("move_illegal", "That move is not one of the table's options.")
            self.human_action = HumanMove(self.option_actions[riichi], self.riichi_discards[discard])
            return
        pick = action["pick"]
        if not 0 <= pick < len(self.option_actions) or self.options[pick]["type"] == "reach":
            raise PlayerError("move_illegal", "That move is not one of the table's options.")
        self.human_action = HumanMove(self.option_actions[pick])

    def display(self) -> dict:
        return dict(turn = self.turn, remaining = 0 if self.revealing is None else len(self.revealing.events),
                    announcing = self.announcing, reveal_at = self.reveal_at,
                    played_at = time.time() + self.played_at - time.monotonic(), discard_pause = self.discard_pause)

    async def drive(self, commit: CommitFrame, *, pause: Pause) -> None:
        """Play until the player is needed or the game ends."""

        async with self._driving:
            if self.reveal_at is not None:
                await pause(self.reveal_at - time.time())
                self.reveal_at = None
                if self.revealing is not None:
                    played, self.revealing = self.revealing, None
                    await self._reveal(played, [], commit, pause)
                else:
                    self.announcing = False
                    if self.over:
                        await self.finish(commit)
                    else:
                        await commit()
            while not self.over and not self.waiting:
                bots = [seat for seat in self.deciding if seat != self.seat]
                if self.bot_actions is None:
                    chose = time.monotonic()
                    with playing(self.code, self.created, "drive", str(self.game.steps)):
                        self.bot_actions = await self.choose(commit)
                    self.choose_ms_max = max(self.choose_ms_max, 1000.0 * (time.monotonic() - chose))
                actions = dict(self.bot_actions)
                discard = None
                paced = True
                if self.seat in self.deciding:
                    if self.human_action is None and len(self.option_actions) == 1:
                        self.human_action = HumanMove(self.option_actions[0])
                    elif self.human_action is None:
                        return
                    else:
                        paced = False
                    actions[self.seat] = self.human_action.action
                    discard = self.human_action.discard
                due = None
                if paced:
                    thinking = bool(bots) or self.seat in self.deciding
                    wait = self.pace.wait(self.last_events, thinking = thinking, discard_pause = self.discard_pause)
                    due = self.played_at + wait
                    await pause(max(0.0, due - time.monotonic()))
                play_started = time.monotonic()
                played, recorded = await self.worker.run(self._play, actions, discard)
                applied = time.monotonic()
                self.play_ms_max = max(self.play_ms_max, 1000.0 * (applied - play_started))
                if due is not None:
                    self.late.note(applied - due)
                    if self.lateness is not None:
                        self.lateness.note(applied - due)
                await self.show(played, recorded, commit, pause = pause)

    async def show(self, played: Played, recorded: list[RoomEventInput], commit: CommitFrame, *, pause: Pause) -> None:
        """Commit every display frame atomically to SQLite and notify connected gateways."""

        self._commit_turn()
        await self._reveal(played, list(recorded), commit, pause)

    async def _reveal(self, played: Played, pending: list[RoomEventInput], commit: CommitFrame, pause: Pause) -> None:
        events = played.events
        discard = next((at for at, event in enumerate(events) if event["type"] == "dahai"), None)
        if discard is not None and discard + 1 < len(events):
            declared = any(event["type"] == "reach" for event in [*self.last_events, *events[:discard + 1]])
            self.discard_pause = self.pace.announce if declared else self.pace.sample_discard()
            self.take(events[:discard + 1])
            self.revealing = replace(played, events = events[discard + 1:])
            self.reveal_at = time.time() + self.discard_pause
            await commit(events = pending)
            pending = []
            await pause(self.reveal_at - time.time())
            self.reveal_at = None
            played, self.revealing = self.revealing, None
            events = played.events
        cut = next(
            (at for at in range(1, len(events))
             if events[at]["type"] == "tsumo" and any(event["type"] in REPLACEMENT_CALLS for event in events[:at])),
            None,
        )
        if cut is not None:
            self.take(events[:cut])
            self.revealing = replace(played, events = events[cut:])
            self.reveal_at = time.time() + self.pace.announce
            await commit(events = pending)
            pending = []
            await pause(self.reveal_at - time.time())
            self.reveal_at = None
            played, self.revealing = self.revealing, None
        self.announcing = any(event["type"] == "hora" for event in played.events)
        self._install(played)
        if self.announcing:
            self.reveal_at = time.time() + self.pace.announce
        if played.over:
            await self.keep_log(self)
        await commit(events = pending)
        if played.over:
            await self.book_finish()
        if self.announcing:
            await pause(self.reveal_at - time.time())
            self.reveal_at = None
            self.announcing = False
            if not played.over:
                await commit()
        if played.over:
            await self.finish(commit)

    async def book_finish(self) -> None:
        """Append the game just committed by this delivery."""
        assert self.finished is not None
        await asyncio.to_thread(self.book.add, dict(self.finished["outcome"], log = self.log()))
        self.booked = True

    async def finish(self, commit: CommitFrame) -> None:
        """Release the finished game's seats before releasing its room's promise."""
        # A warm cache may precede another worker's append. Reconcile under the delivery
        # lock at the point of closing, even if recovery loaded this frame long ago.
        if not self.booked:
            self.booked = (self.code, self.created) in await asyncio.to_thread(self.book.closed)
            if not self.booked:
                await self.book_finish()
        # A seat close and the final room commit can fail independently.
        if not self.game.closed:
            await self.game.close(record_id = self.request_id())
        await commit(state = "over")

    def log(self) -> dict:
        """The finished game as a tenhou.net/6 log, which seats the first dealer first, titled as a table's game: where
        it was played, then where its kept log is served."""

        if not self.over:
            raise PlayerError("game_not_finished", "The game is not finished yet.")
        game = tenhou6_log(self.events, names = self.names, east = self.source_length == "east")
        return {"title": [TABLE_TITLE, LOG_ADDRESS + game_id(game)], **game}

    def outcome(self) -> dict:
        scores = next(event["scores"] for event in reversed(self.events) if event["type"] == "end_game")
        return dict(
            kind = "finished",
            players = len(self.styles),
            t = time.time(),
            code = self.code,
            opened = self.created,
            client = self.client,
            style = self.style,
            length = self.length,
            branch = self.branch_of,
            bot = asdict(self.bot),
            log = self.log(),
            pace = self.pace_line(),
            **self._standing(scores),
        )

    def abandonment(self) -> dict:
        scores = next(event["scores"] for event in reversed(self.events) if "scores" in event)
        hand = next(event for event in reversed(self.events) if event["type"] == "start_kyoku")
        return dict(
            kind = "abandoned",
            t = time.time(),
            code = self.code,
            opened = self.created,
            client = self.client,
            style = self.style,
            length = self.length,
            branch = self.branch_of,
            bot = asdict(self.bot),
            pace = self.pace_line(),
            round = f"{hand['bakaze']}{hand['kyoku']}-{hand['honba']}",
            **self._standing(scores),
        )

    def pace_line(self) -> dict:
        late = self.late.snapshot()
        return dict(
            decisions = self.late.total,
            late_ms = dict(edges = late["edges_ms"], counts = late["counts"]),
            max_ms = late["max_ms"],
            choose_ms_max = round(self.choose_ms_max, 1),
            play_ms_max = round(self.play_ms_max, 1),
        )

    def _standing(self, scores: list[int]) -> dict:
        first_dealer = (self.seat - self.log_seat) % len(scores)
        order = sorted(range(len(scores)), key = lambda seat: (-scores[seat], (seat - first_dealer) % len(scores)))
        played = self.events[self.played_from:]
        wins = [event for event in played if event["type"] == "hora"]
        return dict(
            seat = self.log_seat,
            place = order.index(self.seat) + 1,
            score = scores[self.seat],
            hands = sum(event["type"] == "end_kyoku" for event in played),
            wins = sum(event["actor"] == self.seat for event in wins),
            deal_ins = sum(event["target"] == self.seat != event["actor"] for event in wins),
            riichi = sum(event["type"] == "reach" and event["actor"] == self.seat for event in played),
        )

    @property
    def style(self) -> str:
        return next(style for style in self.styles if style is not None)

    @property
    def log_miai_seats(self) -> list[int]:
        hand = next(event for event in self.events if event["type"] == "start_kyoku")
        first_dealer = hand["oya"] - (hand["kyoku"] - 1)
        return sorted((seat - int(first_dealer)) % len(self.styles) for seat, style in enumerate(self.styles) if style is not None)

    @property
    def log_seat(self) -> int:
        hand = next(event for event in self.events if event["type"] == "start_kyoku")
        first_dealer = hand["oya"] - (hand["kyoku"] - 1)
        return (self.seat - int(first_dealer)) % len(self.styles)


def drawn_branch(events: list[dict], at: int, belief: str, shuffle: Shuffle) -> tuple[list[dict], dict, Branch]:
    """Extract the route-checked hand, draw ``belief`` for it with ``shuffle``, and branch on it through the native
    step containing its frame: the record, what the belief drew (its ``deal``, to keep) and the branch."""

    frame = ReviewFrame.read(events, at)
    record = frame.record
    deal = draw_deal(record, frame.point, belief, shuffle)
    return record, deal, _branch(record, frame.point, belief, deal)


def branch_point(events: list[dict], at: int, belief: str, deal: dict) -> tuple[list[dict], Branch]:
    """The branch ``drawn_branch`` made, again from its kept ``deal``."""

    frame = ReviewFrame.read(events, at)
    record = frame.record
    return record, _branch(record, frame.point, belief, deal)


def _branch(record: list[dict], point: int, belief: str, deal: dict) -> Branch:
    try:
        return branch(record, point, BELIEFS[belief](**deal))
    except BranchError as error:
        raise PlayerError("branch_unavailable", str(error)) from None


def opening_pieces(events: list[dict]) -> list[list[dict]]:
    """A branch's events in bounded feeds, ending at each discard. Sessions own all hand-boundary handling."""

    pieces: list[list[dict]] = []
    piece: list[dict] = []
    for event in events:
        piece.append(event)
        if event["type"] == "dahai":
            pieces.append(piece)
            piece = []
    return [*pieces, piece] if piece else pieces


def random_deal(players: int) -> tuple[int, Shuffle]:
    """A new table's player seat and the shuffle that draws its first dealer and walls, unpredictable: a player must
    not be able to know a wall."""

    return secrets.randbelow(players), system_shuffle


def room_meta(code: str, *, length: str, source_length: str, seat: int, names: list[str]) -> dict:
    seats = {str(s): dict(kind = "bot", display_name = names[s]) for s in range(len(names))}
    seats[str(seat)] = dict(kind = "human", display_name = names[seat])
    return dict(
        code = code,
        mode = ROOM_MODES[len(names)],
        east = source_length == "east",
        single = length == "single",
        seats = seats,
    )


@dataclass(frozen = True)
class TableCreation:
    id: str


class TableService(ClockedTables):
    """Authoritative SQLite-backed Riichi live-table engine hosted by ``riichi-table`` worker."""

    def __init__(
        self,
        *,
        store: RoomStore,
        bus: RoomBus,
        seat_tasks: SeatTasks,
        request_id: Callable[[], str],
        bots_by_players: dict[int, BotIdentity],
        library,
        directory: Path | str,
        logs: GameLogs,
        faults: Faults,
        min_available_mb: int,
        worker: TableWorker,
        seats: MiaiSeats,
        pace: Pace = Pace(),
        deal: Optional[Callable[[int], tuple[int, Shuffle]]] = None,
        code_generator: Optional[Callable[[], str]] = None,
    ) -> None:
        if min_available_mb < 0:
            raise ValueError("The memory floor is not negative.")
        self.store = store
        self.bus = bus
        self.seat_tasks = seat_tasks
        self.request_id = request_id
        self.bots_by_players = bots_by_players
        self.library = library
        self.directory = Path(directory)
        self.directory.mkdir(parents = True, exist_ok = True)
        self.book = GameBook(self.directory / "games.log")
        self.logs = logs
        self.faults = faults
        self.min_available_mb = min_available_mb
        self.worker = worker
        self.seats = seats
        self.pace = pace
        self.deal = deal
        self.code_generator = code_generator or random_room_code
        self.lateness = Histogram()
        self.created = 0
        self.refused = 0
        self.sessions: dict[str, TableSession] = {}
        self._drive_again: set[str] = set()
        self._drives: dict[str, asyncio.Task[None]] = {}
        self._load_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self._commit_locks: dict[str, asyncio.Lock] = {}
        self.stalls = Stalls(faults, log)

    def playing(self) -> int:
        return self.store.count_active()

    def promised_seats(self) -> int:
        return promised_table_seats(self.store)

    def short_of_memory(self) -> bool:
        return bool(self.min_available_mb) and available_mb() < self.min_available_mb

    def check_capacity(self) -> None:
        if self.short_of_memory():
            self.refused += 1
            log.warning("A table was refused: less than %d MB of memory is available.", self.min_available_mb)
            raise PlayerError("tables_full", "The server is short of memory for another table.")

    def opponent_label(self, style: str) -> str:
        return STYLE_NAMES[style]

    def seat_bot(self, header: dict, style: str) -> str:
        return bot_for(len(header["styles"]), style)

    def scoring(self, game: TableGame, players: int):
        return self.library.scoring(players, next(iter(game.bots.values())).bot)

    def _bots(self, header: dict, source_length: str, *, code: str, created: float) -> dict[int, SeatTurn]:
        room_id = room_identity(code, created)
        return {
            seat: SeatTurn(
                self.seat_tasks,
                room_id = room_id,
                game = ROOM_GAME,
                seat = seat,
                bot = self.seat_bot(header, style),
                east = source_length == "east",
                private = private,
                pass_action = int(Action.PASS),
            )
            for seat, style in enumerate(header["styles"])
            if style is not None
        }

    def warm_up(self, steps: int = WARM_STEPS) -> None:
        """Warm only rule kernels with deterministic legal inputs; seat workers warm their own models."""
        shuffle = np.random.default_rng(0).permutation
        for rules in TABLES.values():
            table = MahjongLiveTable.dealt(shuffled_wall(rules, shuffle), first_dealer = 0, length = "east")
            styles = REVIEW_MODES[rules.players]
            table.opening([STYLE_NAMES[styles[seat % len(styles)]] for seat in rules.seats])
            for _ in range(steps):
                actions = {seat: table.action_of(seat, table.options(seat)[0]) for seat in table.deciding()}
                _, over = play_table(table, actions)
                if over:
                    break
                if table.dealing:
                    table.deal(shuffled_wall(rules, shuffle))

    def _dealt(self, header: dict, *, code: str, shuffle: Shuffle) -> TableGame:
        """The table a room's header opens, before its journal: a new game's first hand from its kept wall and first
        dealer, or a review's hand from the belief it kept. ``shuffle`` draws the walls of the hands it deals next."""

        names, length, branched = list(header["names"]), header["length"], header.get("branch")
        if branched is None:
            table = MahjongLiveTable.dealt(header["wall"], first_dealer = int(header["dealer"]), length = length)
            pieces = [table.opening(names)]
        else:
            _, made = branch_point(branched["events"], branched["at"], branched["belief"], branched["deal"])
            table = made.table
            history = [dict(made.history[0], names = names), *made.history[1:]]
            pieces = opening_pieces(history)
        bots = self._bots(header, branched["source_length"] if branched is not None else length,
                          code = code, created = float(header["created"]))
        game = TableGame(table = table, bots = bots, seat = int(header["seat"]), code = code, shuffle = shuffle)
        game.opened(pieces)
        return game

    @staticmethod
    def _replay(game: TableGame, steps: list[dict[int, int] | DealtStep | SeatRestart]) -> None:
        for actions in steps:
            game.replay(actions)

    def _make_session(
        self,
        *,
        game: TableGame,
        names: list[str],
        styles: list[Optional[str]],
        length: str,
        code: str,
        created: float,
        client: str,
        branched: Optional[dict] = None,
    ) -> TableSession:
        source_length = branched["source_length"] if branched is not None else length
        session = TableSession(
            game = game,
            names = names,
            styles = styles,
            source_length = source_length,
            worker = self.worker,
            pace = self.pace,
            code = code,
            created = created,
            client = client,
            book = self.book,
            keep_log = self._keep_log,
            bot = self.bots_by_players[len(styles)],
            scoring = self.scoring(game, len(styles)),
            request_id = self.request_id,
            played_from = 0 if branched is None else branched["at"],
            branch_of = None if branched is None else branched["review"],
        )
        session.lateness = self.lateness
        return session

    async def _keep_log(self, session: TableSession) -> None:
        """Keep a table's finished game in the log store and name it in the room's header (``log_id``), where its player
        asks for it, before the frame that shows the game's end."""

        id, _ = await asyncio.to_thread(self.logs.put, session.log())
        review_input = dict(seat = session.log_seat, mode = session.style, miai_seats = session.log_miai_seats)
        # Only the immutable blob may precede the frame. Its pointer, score and book
        # intent become visible with the final replay records or none of them do.
        outcome = session.outcome()
        outcome.pop("log")
        session.finished = dict(log_id = id, review_input = review_input, outcome = outcome)

    def _room_evidence(self, code: str) -> dict:
        room = self.store.get(code)
        if room is None:
            return dict(code = code)
        header = dict(room.header)
        header.pop("token", None)
        events = self.store.events(code)
        return dict(header = header, steps = [dict(seq = e.seq, kind = e.kind, payload = e.payload) for e in events])

    async def _commit_and_publish(
        self,
        code: str,
        session: TableSession,
        *,
        events: list[RoomEventInput] | None = None,
        state: str | None = None,
        receipt: tuple[str, dict | None] | None = None,
        touch: bool = False,
    ) -> int:
        lock = self._commit_locks.setdefault(code, asyncio.Lock())
        async with lock:
            seat_key = str(session.seat)
            view = session.view_for(seat_key)
            seq = await asyncio.to_thread(
                self.store.commit_frame,
                code,
                Revision(session.created, session.frame),
                views = {seat_key: view},
                events = events,
                state = state,
                metadata = dict(session.finished or {}, display = session.display()),
                receipt = receipt,
                touch = touch,
                wake_at = session.reveal_at if session.reveal_at is not None else (self.store.clock() if receipt is not None else None),
            )
            session.frame = seq
        await self.bus.publish("riichi", code, seq)
        return seq

    async def _resume_decision(self, body) -> None:
        _, session = await self._ensure_loaded(body.code)
        if session.created == body.created and str(session.game.steps) == body.hand:
            await self._wake(body.code, body.created)

    async def _advance(self, code: str) -> None:
        room, session = await self._ensure_loaded(code)

        async def pause(seconds: float) -> None:
            if seconds > 0:
                if session.reveal_at is None:
                    await asyncio.to_thread(self.store.wake, code, Revision(session.created, session.frame),
                                            time.time() + seconds)
                self._schedule_drive(code)
                raise Submitted

        try:
            if session.over and not session.announcing:
                if room.state == "active":
                    await self._finish_rebuilt(room, session)
                return
            await session.drive(partial(self._commit_and_publish, code, session), pause = pause)
        except (Submitted, asyncio.CancelledError, RoomChanged, *STORAGE_ERRORS):
            raise
        except Exception as error:
            try:
                snapshot = await asyncio.to_thread(self.store.read_state, code, str(session.seat))
            except Exception:
                snapshot = None
            if snapshot is None or not snapshot.view["over"]:
                await self.stall(code, "table_stopped", error)
                return
            log.exception("Table %s could not close its seats.", code)
            self.faults.record("table_stopped", f"Table {code}: {type(error).__name__}: {error}",
                               evidence = stored_evidence(code, self._room_evidence), place = place_of(error))
            await self._retry(code)

    @staticmethod
    def _opened_answer(room: RoomRow) -> dict:
        token = next(iter(room.tokens))
        return dict(room_id = room.code, your_seat = int(room.header["seat"]), your_token = token)

    async def open(
        self,
        *,
        mode: str,
        length: str,
        style: str,
        display_name: str,
        client: str,
        creation: TableCreation | None = None,
    ) -> dict:
        if creation is not None:
            existing = await asyncio.to_thread(self.store.get_by_creation_id, creation.id)
            if existing is not None:
                return self._opened_answer(existing)
        name = display_name.strip()[:NAME_LENGTH]
        if not name:
            raise ValueError("A player needs a name at the table.")
        if length not in ("single", "east", "south"):
            raise ValueError(f"Unknown game length {length!r}.")
        modes = (*REVIEW_MODES[ROOM_PLAYERS[mode]], "custom")
        if style not in modes:
            raise ValueError(f"Miai plays {', '.join(modes)}, not {style!r}.")
        self.check_capacity()
        rules = TABLES[ROOM_PLAYERS[mode]]
        (seat, shuffle), token, created = (self.deal or random_deal)(rules.players), secrets.token_urlsafe(16), time.time()
        styles: list[Optional[str]] = [None if s == seat else style for s in rules.seats]
        names = [name if s == seat else self.opponent_label(style) for s in rules.seats]
        return await self._open_table(
            dict(
                dealer = int(shuffle(np.arange(rules.players))[0]),
                wall = shuffled_wall(rules, shuffle),
                length = length,
                seat = seat,
                names = names,
                styles = styles,
                token = token,
                created = created,
                client = client,
            ),
            shuffle,
            creation = creation,
        )

    async def from_review(
        self,
        *,
        events: list[dict],
        at: int,
        belief: str,
        seat: int,
        style: str,
        names: list[str],
        source_length: str,
        review: str,
        client: str,
        creation: TableCreation | None = None,
    ) -> dict:
        if creation is not None:
            existing = await asyncio.to_thread(self.store.get_by_creation_id, creation.id)
            if existing is not None:
                return self._opened_answer(existing)
        modes = (*REVIEW_MODES[len(names)], "custom")
        if style not in modes:
            raise ValueError(f"Miai plays {', '.join(modes)}, not {style!r}.")
        self.check_capacity()
        _, shuffle = (self.deal or random_deal)(len(names))
        record, deal, made = await self.worker.run(lambda: drawn_branch(events, at, belief, shuffle))
        point = len(made.history)
        token, created = secrets.token_urlsafe(16), time.time()
        styles: list[Optional[str]] = [None if s == seat else style for s in range(len(names))]
        seat_names = [names[seat][:NAME_LENGTH] if s == seat else self.opponent_label(style) for s in range(len(names))]
        branched = dict(events = record, at = point, belief = belief, deal = deal, review = review,
                        source_length = source_length)
        return await self._open_table(
            dict(
                length = "single",
                branch = branched,
                seat = seat,
                names = seat_names,
                styles = styles,
                token = token,
                created = created,
                client = client,
            ),
            shuffle,
            creation = creation,
        )

    def _admit_table_seats(self, creation: TableCreation | None, code: str, seats: int, conn: sqlite3.Connection) -> None:
        admit_miai_seats(conn, self.seats, "table", seats)

    async def _open_table(self, header: dict, shuffle: Shuffle, *, creation: TableCreation | None = None) -> dict:
        seats = len(header["styles"]) - 1
        self.seats.check("table", seats, tables = self.promised_seats())
        branched = header.get("branch")
        source_length = branched["source_length"] if branched is not None else header["length"]
        seat = int(header["seat"])
        token = str(header["token"])
        created = float(header["created"])
        for _ in range(32):
            code = self.code_generator()
            game = await self.worker.run(lambda c = code: self._dealt(header, code = c, shuffle = shuffle))
            session = self._make_session(
                game = game,
                names = list(header["names"]),
                styles = list(header["styles"]),
                length = header["length"],
                code = code,
                created = created,
                client = str(header["client"]),
                branched = branched,
            )
            for step in game.played:
                session.apply(step)
            meta = room_meta(code, length = header["length"], source_length = source_length, seat = seat, names = list(header["names"]))
            stored_header = dict(header, code = code, display = session.display())
            stored_header.pop("token", None)
            try:
                room = await asyncio.to_thread(
                    self.store.create,
                    code = code,
                    meta = meta,
                    match = {},
                    header = stored_header,
                    tokens = {token: str(seat)},
                    views = {str(seat): session.view_for(str(seat))},
                    state = "active",
                    created_at = created,
                    creation = (creation.id, self._opened_answer) if creation else None,
                    admit = partial(self._admit_table_seats, creation, code, seats),
                )
            except RoomCreationExistsError as conflict:
                return self._opened_answer(conflict.room)
            except RoomExistsError:
                continue
            session.frame = room.last_seq
            self.sessions[code] = session
            opened = dict(
                kind = "opened",
                t = created,
                code = code,
                client = header["client"],
                style = session.style,
                length = header["length"],
            )
            if branched is not None:
                opened["branch"] = branched["review"]
            self.book.add(opened)
            self.created += 1
            log.info(
                "Opened table %s (%s).",
                code,
                "a review's hand" if branched is not None else "a single hand" if header["length"] == "single" else "East only" if header["length"] == "east" else "hanchan",
            )
            await self.bus.publish("riichi", code, room.last_seq)
            self._schedule_drive(code)
            return self._opened_answer(room)
        raise RuntimeError("Could not allocate a unique room code.")

    async def _rebuilt(self, room: RoomRow) -> TableSession:
        """Reconstruct a discardable session at the supplied frame."""
        code, header = room.code, room.header
        branched = header.get("branch")
        _, shuffle = (self.deal or random_deal)(len(header["names"]))
        game = await self.worker.run(lambda: self._dealt(header, code = code, shuffle = shuffle))
        session = self._make_session(
            game = game,
            names = list(header["names"]),
            styles = list(header["styles"]),
            length = header["length"],
            code = code,
            created = float(header["created"]),
            client = str(header["client"]),
            branched = branched,
        )
        for step in game.played:
            session.apply(step)
        applied_idx = len(game.played)

        session.frame = room.last_seq
        events = await asyncio.to_thread(self.store.events, code, revision = room.revision)
        pending_records: list[dict[int, int] | DealtStep | SeatRestart] = []

        async def _flush_records(*, final: bool) -> None:
            nonlocal applied_idx
            offset = 0
            while offset < len(pending_records):
                chunk = pending_records[offset:offset + REPLAY_STEPS]
                await self.worker.run(self._replay, game, chunk)
                offset += len(chunk)
            pending_records.clear()
            while applied_idx < len(game.played):
                played = game.played[applied_idx]
                remaining = header["display"]["remaining"] if final and applied_idx + 1 == len(game.played) else 0
                if remaining:
                    session._commit_turn()
                    session.take(played.events[:-remaining])
                    session.revealing = replace(played, events = played.events[-remaining:])
                else:
                    session.apply(played)
                applied_idx += 1

        for event in events:
            if event.kind == "step":
                pending_records.append({int(seat): int(action) for seat, action in event.payload.items()})
            elif event.kind == "deal":
                # Journalled in the same commit as the step that ended the hand before it: that step is the last
                # record read, and its replay deals the hand from this wall.
                pending_records.append(DealtStep(pending_records.pop(), list(event.payload["wall"])))
            elif event.kind == "seat_restart":
                pending_records.append(SeatRestart.model_validate(event.payload))
            elif event.kind == "next":
                await _flush_records(final = False)
                if session.waiting:
                    session.go_on()
            elif event.kind == "human_action":
                await _flush_records(final = False)
                if game.steps == int(event.payload["step"]):
                    session.human_action = HumanMove(int(event.payload["action"]), event.payload.get("discard"))
            else:
                raise ValueError(f"Unknown Riichi room event kind {event.kind!r}.")
        await _flush_records(final = True)
        display = header["display"]
        # A combined riichi and discard occupies one visible turn and two rule steps.
        session.turn = display["turn"]
        session.reveal_at = display["reveal_at"]
        session.announcing = display["announcing"]
        session.played_at = time.monotonic() + display["played_at"] - time.time()
        session.discard_pause = display["discard_pause"]
        return session

    async def rebuild_failures(self) -> list[str]:
        """Rebuild every active or finished room the database holds, as a takeover would, without claiming or changing
        any, and name each that fails. The deploy runs it with the candidate's code before anything switches
        (``table_worker --check-startup``): a stalled room the candidate cannot rebuild either holds every deploy until
        a candidate can."""

        failures = []
        for room in await asyncio.to_thread(self.store.list_rooms):
            try:
                await self._rebuilt(room)
            except Exception as error:
                failures.append(f"{room.code}: {type(error).__name__}: {error}")
        return failures

    async def _finish_rebuilt(self, room: RoomRow, session: TableSession) -> None:
        session.finished = {key: room.header[key] for key in ("log_id", "review_input", "outcome")}
        session.announcing = False
        session.reveal_at = None
        await session.finish(partial(self._commit_and_publish, room.code, session))

    async def _ensure_loaded(self, code: str) -> tuple[RoomRow, TableSession]:
        async with self._load_locks.setdefault(code, asyncio.Lock()):
            room = await asyncio.to_thread(self.store.get, code)
            if room is None or room.state == "closed":
                raise PlayerError("room_not_found", f"Table {code!r} not found.")
            existing = self.sessions.get(code)
            if existing is not None and Revision(existing.created, existing.frame) == room.revision:
                return room, existing
            self.sessions.pop(code, None)
            try:
                session = await self._rebuilt(room)
                if session.over and room.state != "over":
                    if session.announcing:
                        session.finished = {key: room.header[key] for key in ("log_id", "review_input", "outcome")}
                    else:
                        await self._finish_rebuilt(room, session)
                        room = await asyncio.to_thread(self.store.get, code)
            except RoomChanged:
                raise
            except BrokerUnavailable:
                await self._retry(code)
                raise
            except STORAGE_ERRORS:
                raise
            except Exception as error:
                await self.stall(code, "table_rebuild_failed", error)
                raise PlayerError("move_failed", STALLED) from None
            self.stalls.clear(code)
            self.sessions[code] = session
            return room, session

    async def handle_action(self, *, command_id: str, code: str, seat: str, action: dict, decision_key: str) -> dict:
        _, session = await self._ensure_loaded(code)
        try:
            await session.submit_human_action(seat = seat, action = action, decision_key = decision_key)
        except PlayerError:
            self._schedule_drive(code)
            raise
        if "next" in action:
            seq = await self._commit_and_publish(
                code,
                session,
                events = [RoomEventInput(kind = "next", payload = {}, decision_key = f"next:{decision_key}")],
                receipt = (command_id, None),
                touch = True,
            )
        else:
            assert session.human_action is not None
            pending_move = dict(
                step = session.game.steps,
                action = int(session.human_action.action),
                discard = session.human_action.discard,
            )
            seq = await self._commit_and_publish(
                code,
                session,
                events = [RoomEventInput(kind = "human_action", payload = pending_move, decision_key = f"move:{decision_key}")],
                receipt = (command_id, None),
                touch = True,
            )
        self._schedule_drive(code)
        return dict(ok = True, seq = seq)

    async def record_observation(self) -> None:
        report = await self.worker.run(self.lateness.snapshot)
        await asyncio.to_thread(self.store.record_observation, report)

    async def _recover_room(self, code: str) -> None:
        await self._ensure_loaded(code)
        self._schedule_drive(code)

    async def discard(self, code: str) -> None:
        # A drive still under way would go on committing to the room once this worker holds it again.
        drive = self._drives.get(code)
        if drive is not None and drive is not asyncio.current_task():
            self._drives.pop(code, None)
            drive.cancel()
            await asyncio.gather(drive, return_exceptions = True)
        self.sessions.pop(code, None)
        self._commit_locks.pop(code, None)

    async def stall(self, code: str, kind: str, error: Exception) -> None:
        await self.discard(code)
        self.stalls.note(code, kind, error, self._room_evidence)
        await self._retry(code)

    def _remove_ended(self, room: RoomRow, line: dict | None, *, check_book: bool) -> bool:
        # The delivery lock and closed row fence this append. A crash before deletion leaves
        # the row for another sweep, which reconciles the log before appending.
        if line is not None and (not check_book or (room.code, room.created_at) not in self.book.closed()):
            self.book.add(line)
        return self.store.delete(room)

    def _unloaded_abandonment(self, room: RoomRow) -> dict:
        header = room.header
        branch = header.get("branch")
        steps = sum(event.kind == "step" for event in self.store.events(room.code))
        return dict(kind = "abandoned", t = time.time(), code = room.code, opened = room.created_at,
                    client = header["client"], style = next(style for style in header["styles"] if style is not None),
                    length = header["length"], branch = None if branch is None else branch["review"],
                    reason = IDLE_AT_SWITCH, steps = steps)

    async def _end_table(self, room: RoomRow, *, idle_before: float | None) -> bool:
        """Finish an eviction under the room's load lock, retaining its journal if closing a seat fails."""
        code = room.code
        session = self.sessions.get(code)
        if session is not None and Revision(session.created, session.frame) != room.revision:
            session = None
        if room.state == "active" and "log_id" in room.header:
            if session is None:
                session = await self._rebuilt(room)
            await self._finish_rebuilt(room, session)
            room = await asyncio.to_thread(self.store.get, code)
        if not await asyncio.to_thread(self.store.begin_eviction, room, idle_before = idle_before):
            return False
        drive = self._drives.pop(code, None)
        if drive is not None:
            drive.cancel()
            await asyncio.gather(drive, return_exceptions = True)

        line = None
        if room.state != "over":
            if session is None:
                line = await asyncio.to_thread(self._unloaded_abandonment, room)
            else:
                if not session.game.closed:
                    await session.close()
                if not session.over:
                    line = session.abandonment()
        removed = await asyncio.to_thread(self._remove_ended, room, line, check_book = session is None or room.state == "closed")
        if removed:
            self.sessions.pop(code, None)
            self._commit_locks.pop(code, None)
            self.stalls.clear(code)
            await self.bus.publish("riichi", code, gone = True)
        return removed

    async def leave(self, *, code: str, created_at: float) -> dict:
        lock = self._load_locks.setdefault(code, asyncio.Lock())
        async with lock:
            while True:
                room = await asyncio.to_thread(self.store.get, code)
                if room is None or room.created_at != created_at:
                    return dict(state = "closed")
                if room.state == "over":
                    return dict(state = "over")
                session = self.sessions.get(code)
                if session is not None and Revision(session.created, session.frame) != room.revision:
                    session = None
                if room.state == "active" and "log_id" in room.header and session is None:
                    await self._finish_rebuilt(room, await self._rebuilt(room))
                    return dict(state = "over")
                if session is not None and session.over:
                    await self._finish_rebuilt(room, session)
                    return dict(state = "over")
                if await self._end_table(room, idle_before = None):
                    return dict(state = "closed")
                raise RoomChanged(code)

    async def sweep_idle(self, *, idle_ttl_seconds: float) -> int:
        candidates = await asyncio.to_thread(self.store.expired_codes, idle_ttl_seconds = idle_ttl_seconds)
        count = 0
        for code in candidates:
            lock = self._load_locks.setdefault(code, asyncio.Lock())
            async with self.store.db.exclusive("room:" + code), lock:
                try:
                    room = await asyncio.to_thread(self.store.get, code)
                    cutoff = self.store.clock() - idle_ttl_seconds
                    if room is not None and await self._end_table(room, idle_before = cutoff):
                        count += 1
                except Exception as error:
                    # One room that cannot be ended keeps all it holds and leaves the others to the sweep.
                    log.exception("Table %s could not be ended after sitting idle.", code)
                    self.faults.record("tables_sweep_failed", f"Table {code}: {type(error).__name__}: {error}",
                                       evidence = stored_evidence(code, self._room_evidence), place = place_of(error))
        return count

    async def stop(self) -> None:
        """Stop all drives, finish at most one in-flight rules step, and discard cached sessions."""

        drives = list(self._drives.values())
        self._drives.clear()
        for task in drives:
            task.cancel()
        if drives:
            await asyncio.gather(*drives, return_exceptions = True)
        await self.worker.stop()
        self.sessions.clear()
        self._commit_locks.clear()


__all__ = [
    "CALLS",
    "CommitFrame",
    "DealtStep",
    "GameBook",
    "HumanMove",
    "IDLE_AT_SWITCH",
    "NAME_LENGTH",
    "Pace",
    "Played",
    "REPLACEMENT_CALLS",
    "REPLAY_STEPS",
    "STYLE_NAMES",
    "TableGame",
    "TableService",
    "TableSession",
    "TableWorker",
    "WARM_STEPS",
    "available_mb",
    "branch_point",
    "drawn_branch",
    "hand_end",
    "opening_pieces",
    "random_deal",
    "random_room_code",
    "room_meta",
    "shuffled_wall",
]
