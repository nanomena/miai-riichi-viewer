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
"""The action API every Miai game serves, and the pieces of a game's bot it uses.

A client takes a player from ``POST /api/act/players``. A player holds the model's
memory of one seat, game after game, so it reads only what is new and nothing is
ever read again. ``POST /api/act/batch`` takes any of them, up to all, and answers
each with one complete action, after at least ten seconds. A player starts at the
start of a game and extends its history, including actions different from its
answers. The floor keeps it for offline play: an evaluation runs many players
side by side and loses nothing, and a game against people cannot wait that long
for each move.

``ActionQueryService`` owns the players, the floor and the accounting;
``build_action_router`` the routes and documentation; a ``PlayerBackend`` what
differs by game. This module also holds infoset validation
(``validate_active_infoset``) and serialized, prioritized access to the one
loaded model (``ModelLock``, ``call_timed``), and the sizing of a stateful
backend's resident hands (``resident_hand_capacity``).
"""

from __future__ import annotations

import asyncio
import contextlib
import enum
import logging
import os
import secrets
import time
from collections import deque
from dataclasses import dataclass
from functools import partial
from typing import Any, AsyncIterator, Awaitable, Callable, Optional, Protocol, TypeVar

from fastapi import APIRouter, HTTPException, Request
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.openapi.utils import get_openapi
from pydantic import BaseModel, ConfigDict, Field

from miai.server.file_io import file_lock as lock_descriptor
from miai.requests.middleware import facts
from miai.server.action_follow import FollowStats, InfosetHistory, InvalidInfosetError, PLAYER_IDLE_SECONDS
from miai.server.database import Database
from miai.server.faults import Faults
from miai.requests.sender import RequestLogSender
from miai.server.telemetry import LatencyWindow

log = logging.getLogger("miai.server")

T = TypeVar("T")

BATCH_LIMIT = 1024  # a bound on the body; a game's players bound a batch first
BATCH_SECONDS = 10.0
# Sweep idle players and refresh the last seat figures without making a stats request wait.
PLAYER_SWEEP_SECONDS = 60.0
# The swagger-ui release the docs page loads from its game site's own assets: every game build emits the swagger-ui-dist
# that miai/ui/package.json pins there (miai/ui/viteActDocs.ts), so the page names no other host.
SWAGGER_UI = "/assets/swagger-ui-5.35.1"
MOVED = "This API has moved: take a player from POST /api/act/players, then POST /api/act/batch. Your client is out of date; see /api/act/docs."




def validate_active_infoset(game: Any, infoset_str: str) -> None:
    """Accept only the canonical acting-player infoset of a live decision.

    ``game`` is the bot's nanopokerlib game module. Its parser rejects
    malformed strings and reports whether the string ends at an active
    player's decision; its encoder re-serializes the decoded trace. Requiring
    that round trip to be the identity rejects noncanonical spellings, other
    players' private heads, and views of a player who is not on turn, all
    before any inference.
    """
    try:
        decoded = game.parse_infoset_str(infoset_str)
    except (ValueError, RuntimeError) as exc:
        raise InvalidInfosetError(str(exc)) from exc
    if not decoded.last_available_action_strs or int(decoded.last_available_actions.player_id) < 0:
        raise InvalidInfosetError("The infoset must end at an active player's decision.")
    try:
        canonical = str(game.format_infoset_str(decoded))
    except (ValueError, RuntimeError) as exc:
        raise InvalidInfosetError(str(exc)) from exc
    if canonical != infoset_str:
        raise InvalidInfosetError(
            "Expected a canonical acting-player infoset containing only its own private head."
        )


class Priority(enum.IntEnum):
    """Who is waiting for the model, most urgent first."""

    # Live gameplay: a table's bot seats and the player's own hints. A person
    # is watching the table wait.
    TABLE = 0
    # A stateless public query: the action API and the bidding tool.
    QUERY = 1
    # A bot table replaying a finished deal for the baseline score. Nobody
    # waits on it, so it takes the model only when nothing above wants it.
    BOT_TABLE = 2


async def run_threaded(fn: Callable[..., T], /, *args: Any) -> T:
    """Finish accepted thread work before propagating cancellation to its caller."""

    worker = asyncio.create_task(asyncio.to_thread(fn, *args))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        while not worker.done():
            try:
                await asyncio.wait((worker,))
            except asyncio.CancelledError:
                continue
        if not worker.cancelled():
            # Retrieve the abandoned outcome so a failure is not
            # reported as an unretrieved task exception.
            worker.exception()
        raise


class ModelLock:
    """Serialized access to one loaded model, granted by priority.

    One call holds the model at a time and is never interrupted: inference
    threads cannot be cancelled. Priority only decides who goes next. When the
    model frees, the most urgent waiter takes it, first come first served
    within a priority. Live tables therefore never wait behind queries or bot
    tables, however many are queued: at most behind the one call already
    running. Queries wait for as long as live tables keep the model busy, and
    bot tables for as long as anyone else does.
    """

    def __init__(self) -> None:
        self._held = False
        self._waiters: dict[Priority, deque[asyncio.Future[None]]] = {
            priority: deque() for priority in Priority
        }

    def locked(self) -> bool:
        return self._held

    @contextlib.asynccontextmanager
    async def hold(self, priority: Priority) -> AsyncIterator[None]:
        """Hold the model for a short piece of work on the event loop."""
        await self._acquire(Priority(priority))
        try:
            yield
        finally:
            self._release()

    async def run(self, priority: Priority, fn: Callable[..., T], /, *args: Any) -> T:
        """Run blocking ``fn(*args)`` on a worker thread while holding the model.

        A cancelled caller keeps holding the model until its thread has
        finished, so the next holder never shares the model with a
        still-running call; the cancellation is then re-raised and the
        abandoned result is dropped.
        """
        async with self.hold(priority):
            return await run_threaded(fn, *args)

    async def _acquire(self, priority: Priority) -> None:
        if not self._held:
            self._held = True
            return
        grant = asyncio.get_running_loop().create_future()
        queue = self._waiters[priority]
        queue.append(grant)
        try:
            await grant
        except asyncio.CancelledError:
            if grant.cancelled():
                # Never granted. A release may already have skipped it.
                if grant in queue:
                    queue.remove(grant)
            else:
                # Cancelled just after the model was handed over: pass it on.
                self._release()
            raise

    def _release(self) -> None:
        # The model passes straight to the next waiter, so no new arrival can
        # take it in between. A waiter cancelled before it could leave the
        # queue is skipped.
        for priority in Priority:
            queue = self._waiters[priority]
            while queue:
                grant = queue.popleft()
                if not grant.done():
                    grant.set_result(None)
                    return
        self._held = False


def resident_hand_capacity(*, session_memory_mb: int, hand_nbytes: int) -> int:
    """How many hands' policy state ``session_memory_mb`` keeps resident.

    A stateful backend holds each hand's context from its first bot decision
    until the hand ends. A hand pushed out of memory is replayed from its
    first move on its next decision, so the budget has to cover every hand
    in play at once: each live table, plus the one bot table replaying a
    finished deal. ``hand_nbytes`` is what the backend measures for one hand
    of the loaded model, so the count follows the model rather than a guess.
    """
    if int(session_memory_mb) <= 0:
        raise ValueError(f"session_memory_mb must be positive, got {session_memory_mb!r}.")
    if int(hand_nbytes) <= 0:
        raise ValueError(f"hand_nbytes must be positive, got {hand_nbytes!r}.")
    hands = (int(session_memory_mb) << 20) // int(hand_nbytes)
    if hands < 2:
        raise ValueError(
            f"session_memory_mb={int(session_memory_mb)} keeps {hands} hand(s) resident at "
            f"{int(hand_nbytes) / (1 << 20):.1f} MB each; it must cover at least one live "
            "table and the bot table replaying a finished deal."
        )
    return hands


def call_timed(latency: LatencyWindow, fn: Callable[..., T], /, *args: Any) -> T:
    """Call ``fn(*args)`` and record its duration in ``latency`` once it returns.

    Run inside the worker thread, this measures pure inference time: lock
    waits and bot pacing happen outside it. Failed calls are not recorded.
    """
    started_at = time.perf_counter()
    result = fn(*args)
    latency.record(time.perf_counter() - started_at)
    return result


class ActionQuery(BaseModel):
    # A field this API does not read is passed over.
    model_config = ConfigDict(extra = "ignore", strict = True)

    player: str = Field(min_length = 1, max_length = 64, description = "A player from `POST /api/act/players`.")
    input: Any = Field(description = "What this player sees now, in the game's form.")


class ActionBatchRequest(BaseModel):
    model_config = ConfigDict(extra = "forbid", strict = True)

    queries: list[ActionQuery] = Field(min_length = 1, max_length = BATCH_LIMIT, description = "One query from each player.")


class ActionAnswer(BaseModel):
    player: str
    action: Any = Field(None, description = "One complete action, never an internal action prefix.")
    error: Optional[str] = Field(None, description = "Why this query has no action.")


class ActionBatchResponse(BaseModel):
    answers: list[ActionAnswer] = Field(description = "One answer for each query, in their order.")


class ActionPlayer(BaseModel):
    player: str


class PlayerBackend(Protocol):
    """What differs by game. A player's input is whatever ``parse`` makes of it."""

    capacity: int
    release: Callable[[str], None] | None

    def parse(self, raw: Any) -> Any:
        """The query's input, or ``InvalidInfosetError``."""

    def starts_game(self, update: Any) -> bool:
        """Whether this input opens a game."""

    def validate_continuation(self, player: str, previous: Any, update: Any) -> None:
        """Refuse a continuation that cannot follow the active history."""

    async def step(self, player: str, update: Any) -> Any:
        """The player's action, after reading what is new in ``update``."""


class InfosetPlayers:
    """A card game: an input is one semantic infoset, whose every segment after the head is a public event."""

    def __init__(self, choose: Callable[[str, str], Awaitable[str]], own_action: Callable[[str, str], Optional[str]], *,
                 capacity: int, release: Callable[[str], None] | None, starts_game: Optional[Callable[[str], bool]] = None,
                 settled: Callable[[str], str] = str) -> None:
        self._choose = choose
        self.history = InfosetHistory(own_action, starts_game = starts_game, settled = settled)
        self.capacity = int(capacity)
        self.release = release

    def parse(self, raw: Any) -> str:
        return self.history.parse(raw)

    def starts_game(self, update: str) -> bool:
        return self.history.starts_game(update)

    def validate_continuation(self, player: str, previous: str, update: str) -> None:
        self.history.continuation(previous, update)

    async def step(self, player: str, update: str) -> str:
        return await self._choose(update, player)


@dataclass(frozen = True)
class ActionReceipt:
    action: Any
    replayed: bool


class ActionTurns(Protocol):
    """One source of player identities and committed query receipts."""

    batch_limit: int
    player_counts: dict
    player_description: str
    player_responses: dict[int, dict]

    def open_player(self) -> str: ...
    async def sweep(self) -> int: ...
    async def drain(self) -> None: ...
    def begin(self, query: ActionQuery, run: Callable[[ActionQuery], Awaitable[dict]]) -> asyncio.Task[dict]: ...
    async def step(self, query: ActionQuery, *, record_id: str) -> ActionReceipt: ...


class ActionTasks:
    """Let accepted player turns finish even if the HTTP caller leaves during inference."""

    def __init__(self) -> None:
        self.tasks: set[asyncio.Task] = set()

    def begin(self, query: ActionQuery, run: Callable[[ActionQuery], Awaitable[dict]]) -> asyncio.Task[dict]:
        task = asyncio.create_task(run(query))
        self.tasks.add(task)
        task.add_done_callback(self.finished)
        return task

    def finished(self, task: asyncio.Task) -> None:
        self.tasks.remove(task)
        if not task.cancelled():
            task.exception()

    async def drain(self) -> None:
        await asyncio.gather(*self.tasks, return_exceptions = True)


class PlayerSessions(ActionTasks):
    """Durable registrations for full-infoset actors with no Riichi runtime seat storage."""

    player_responses = {429: {'description': 'Every player is taken'}}

    @property
    def player_description(self) -> str:
        return (f"A player holds one seat's history until it sits idle for {self.idle_seconds / 60:g} minutes. "
                "If every player is taken, POST /api/act/players returns HTTP 429 with Retry-After. "
                "Take a new player when a query reports an unknown player.")

    def __init__(self, backend: PlayerBackend, *, database: Database, idle_seconds: float = PLAYER_IDLE_SECONDS,
                 clock: Callable[[], float] = time.time) -> None:
        super().__init__()
        self.backend, self.idle_seconds, self.clock = backend, idle_seconds, clock
        self.db = database
        with self.db.connection() as conn:
            conn.execute("""CREATE TABLE IF NOT EXISTS action_players(
                slot INTEGER PRIMARY KEY, player TEXT NOT NULL UNIQUE, used REAL NOT NULL,
                previous TEXT, answer TEXT)""")

    @property
    def capacity(self) -> int:
        return self.backend.capacity

    @property
    def batch_limit(self) -> int:
        return self.capacity

    @property
    def player_counts(self) -> dict:
        return dict(held = self.held, capacity = self.capacity)

    @property
    def held(self) -> int:
        with self.db.connection() as conn:
            return conn.execute("SELECT COUNT(*) FROM action_players").fetchone()[0]

    def claim(self, slot: int) -> int | None:
        # The database allocates these slots. A process death releases a turn
        # immediately and leaves the player's last complete receipt intact.
        path = self.db.path.with_name(f"{self.db.path.name}.player-{slot}.lock")
        fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            lock_descriptor(fd, wait = False)
        except BlockingIOError:
            os.close(fd)
            return None
        except BaseException:
            os.close(fd)
            raise
        return fd

    def remove_idle(self) -> int:
        gone = []
        with self.db.write_transaction() as conn:
            rows = conn.execute("SELECT slot, player FROM action_players WHERE used < ?",
                                (self.clock() - self.idle_seconds,)).fetchall()
            for slot, player in rows:
                fd = self.claim(slot)
                if fd is not None:
                    os.close(fd)
                    conn.execute("DELETE FROM action_players WHERE slot = ?", (slot,))
                    gone.append(player)
        if self.backend.release is not None:
            for player in gone:
                self.backend.release(player)
        return len(gone)

    async def sweep(self) -> int:
        return self.remove_idle()

    def open_player(self) -> str:
        self.remove_idle()
        with self.db.write_transaction() as conn:
            used = {row[0] for row in conn.execute("SELECT slot FROM action_players")}
            if len(used) >= self.capacity:
                raise HTTPException(status_code = 429, detail = 'Every player is taken; retry later.',
                    headers = {'Retry-After': str(int(self.idle_seconds))})
            slot = next(index for index in range(self.capacity) if index not in used)
            key = secrets.token_hex(8)
            conn.execute("INSERT INTO action_players(slot, player, used) VALUES (?, ?, ?)", (slot, key, self.clock()))
            return key

    def begin(self, query: ActionQuery, run: Callable[[ActionQuery], Awaitable[dict]]) -> asyncio.Task[dict]:
        with contextlib.ExitStack() as claim:
            with self.db.write_transaction() as conn:
                row = conn.execute("UPDATE action_players SET used = ? WHERE player = ? RETURNING slot",
                                   (self.clock(), query.player)).fetchone()
                if row is None:
                    raise InvalidInfosetError('Unknown player: take one from POST /api/act/players.')
                fd = self.claim(row["slot"])
                if fd is None:
                    raise InvalidInfosetError("This player's last query is still running.")
                claim.callback(os.close, fd)
            task = super().begin(query, run)
            held = claim.pop_all()
            task.add_done_callback(lambda turn: held.close())
            return task

    async def step(self, query: ActionQuery, *, record_id: str) -> ActionReceipt:
        with self.db.connection() as conn:
            previous, answer = conn.execute("SELECT previous, answer FROM action_players WHERE player = ?",
                                            (query.player,)).fetchone()
        try:
            update = self.backend.parse(query.input)
            if previous is not None and update == previous:
                return ActionReceipt(answer, True)
            starts = self.backend.starts_game(update)
            if previous is None and not starts:
                raise InvalidInfosetError('A player starts at the start of a game.')
            try:
                if previous is not None and not starts:
                    self.backend.validate_continuation(query.player, previous, update)
                action = await self.backend.step(query.player, update)
            except Exception:
                previous = answer = None
                if self.backend.release is not None:
                    self.backend.release(query.player)
                raise
            previous, answer = update, action
            return ActionReceipt(action, False)
        finally:
            with self.db.connection() as conn:
                conn.execute("UPDATE action_players SET used = ?, previous = ?, answer = ? WHERE player = ?",
                             (self.clock(), previous, answer, query.player))


class ActionQueryService:
    """The players, the batch floor and process-local accounting around a game's backend.

    Response times are each query's own, from its turn to its action, so they
    include waiting for the model behind gameplay and exclude the batch floor.
    Only successful queries are timed. Requests and answers are captured by the shared request log.
    """

    def __init__(
        self,
        turns: ActionTurns,
        *,
        follow_stats: FollowStats,
        max_pending: Optional[int] = None,
        batch_seconds: float = BATCH_SECONDS,
        sweep_seconds: float = PLAYER_SWEEP_SECONDS,
    ) -> None:
        max_pending = 2 * turns.batch_limit if max_pending is None else max_pending
        if max_pending <= 0:
            raise ValueError("max_pending must be positive.")
        self.turns = turns
        self._follow_stats = follow_stats
        self._max_pending = int(max_pending)
        self._batch_seconds = float(batch_seconds)
        self._sweep_seconds = float(sweep_seconds)
        self._pending = 0
        self._completed = 0
        self._invalid = 0
        self._failed = 0
        self._rejected = 0
        self._cancelled = 0
        self._total_seconds = 0.0
        self._latency = LatencyWindow()
        self._started_at = time.monotonic()

    @property
    def max_pending(self) -> int:
        return self._max_pending

    @property
    def players(self) -> int:
        return self.turns.batch_limit

    async def sweep(self) -> int:
        return await self.turns.sweep()

    async def sweep_forever(self) -> None:
        """Sweeps every `sweep_seconds`, so the players a client left behind let their memory go without waiting
        for someone to ask for a player or the stats. A sweep that fails is logged, and the sweeping goes on."""
        while True:
            await asyncio.sleep(self._sweep_seconds)
            try:
                gone = await self.sweep()
            except Exception:  # noqa: BLE001 - one failed sweep must not end the sweeping
                log.exception("The idle players' sweep failed.")
                continue
            if gone:
                log.info("Let %d idle players go.", gone)

    def open_player(self) -> str:
        return self.turns.open_player()

    async def answer_batch(self, queries: list[ActionQuery], *, request_facts: dict) -> list[dict[str, Any]]:
        """Answer each query, never sooner than the floor. A query that cannot be answered says why in its own place."""
        if len(queries) > self.turns.batch_limit:
            raise HTTPException(status_code = 422, detail = f"A request holds at most {self.turns.batch_limit} queries, one from each player.")
        return await self.answer(queries, self.turns.step, self._batch_seconds, request_facts = request_facts)

    async def answer(self, queries: list[ActionQuery], step: Callable[..., Awaitable[ActionReceipt]], floor_seconds: float, *,
                     request_facts: dict) -> list[dict[str, Any]]:
        """Answer each query by `step`, one of the provider's ways to answer a query, never sooner than the floor."""
        started_at = time.monotonic()
        request_facts["query_count"] = len(queries)
        record_id = request_facts["request_id"]
        # No await between checking and reserving: admission is atomic on the
        # server event loop, and waiting queries cannot grow without bound.
        if self._pending + len(queries) > self._max_pending:
            self._rejected += len(queries)
            raise HTTPException(
                status_code = 429,
                detail = "Inference queue is full; retry later.",
                headers = {"Retry-After": str(int(self._batch_seconds) or 1)},
            )
        self._pending += len(queries)
        answers: list[dict[str, Any]] = []
        turns: list[tuple[str, asyncio.Task | dict]] = []
        seen: set[str] = set()
        # Reserve every player's existing turn slot before yielding. A later query
        # in this admitted batch must be protected from the idle sweep too.
        for query in queries:
            if query.player in seen:
                self._invalid += 1
                turn = {"error": "One request holds one query from each player."}
            else:
                seen.add(query.player)
                turn = self._begin(query, step, record_id = record_id)
            turns.append((query.player, turn))
        left = len(turns)
        try:
            for key, turn in turns:
                answer = await asyncio.shield(turn) if isinstance(turn, asyncio.Task) else turn
                answers.append({"player": key, **answer})
                left -= 1
                self._pending -= 1
        except asyncio.CancelledError:
            self._cancelled += 1
            raise
        finally:
            self._pending -= left
        await asyncio.sleep(max(0.0, floor_seconds - (time.monotonic() - started_at)))
        return answers

    def _begin(self, query: ActionQuery, step: Callable[..., Awaitable[ActionReceipt]], *,
               record_id: str) -> asyncio.Task[dict[str, Any]] | dict[str, str]:
        try:
            return self.turns.begin(query, partial(self._step, step = step, record_id = record_id))
        except InvalidInfosetError as error:
            self._invalid += 1
            return dict(error = str(error))

    async def _step(self, query: ActionQuery, *, step: Callable[..., Awaitable[ActionReceipt]], record_id: str) -> dict[str, Any]:
        started_at = time.monotonic()
        try:
            receipt = await step(query, record_id = record_id)
        except InvalidInfosetError as error:
            self._invalid += 1
            return dict(error = str(error))
        except asyncio.CancelledError:
            raise
        except HTTPException as error:
            if error.status_code == 429:
                self._rejected += 1
            raise
        except Exception:
            self._failed += 1
            log.exception("An action query failed.")
            return {"error": "The model could not answer this query."}
        if not receipt.replayed:
            elapsed = time.monotonic() - started_at
            self._completed += 1
            self._total_seconds += elapsed
            self._latency.record(elapsed)
        return dict(action = receipt.action)

    async def stats(self) -> dict:
        report = self._follow_stats.report()
        figures = self.traffic()
        calls = self._follow_stats.calls
        figures["last_24h"] = dict(calls = None, addresses = None) if calls is None else calls.counts()
        figures["last_24h"].update(dict(answered = None, followed = None, departed = None) if report is None else report.counts())
        return figures

    def traffic(self) -> dict:
        """Current process counters for health probes, without file or model work."""
        return {
            "scope": "queries_since_process_start",
            "uptime_seconds": time.monotonic() - self._started_at,
            "pending": self._pending,
            "players": self.turns.player_counts,
            "completed": self._completed,
            "invalid_infosets": self._invalid,
            "failed": self._failed,
            "queue_rejections": self._rejected,
            "cancelled": self._cancelled,
            "mean_response_seconds": (
                self._total_seconds / self._completed if self._completed else None
            ),
            "latency": self._latency.snapshot(),
        }

    def hourly(self) -> list[dict[str, float]]:
        """The calls of each of the last 24 hours, oldest first and the current one last, each with when it began
        (``t``, epoch seconds): what a stats page charts, apart from ``stats`` so the public statistics stay as they are."""

        calls = self._follow_stats.calls
        return [] if calls is None else calls.hourly


# What the docs open with, the same for every game: the footer calls it the evaluation API.
_PURPOSE = "For measuring a bot's strength against Miai in games you run yourself, not for live play."

_TRANSPORT_DESCRIPTION = """
### Players, batches and limits

Take a player from `POST /api/act/players`. Then send
`POST /api/act/batch` with at most __PLAYERS__ queries, one per player, and read one
answer for each, in order. A response takes at least 10 seconds however few queries
it holds, so run many players side by side.

A player starts at the start of a game. Later inputs extend that game's history;
they may play a different action from the answer. Sending the same input again
returns the same answer.

__PLAYER_DESCRIPTION__

A malformed body returns HTTP 422. A query that cannot be answered has an `error`
in its answer instead of an `action`.
The server holds at most __MAX_PENDING__ queries running or waiting;
a request past that receives HTTP 429 with `Retry-After`.
Retry with bounded backoff. If a response is lost, resend the same input before
sending the player's next input.

`GET /api/act/stats` reports this server process's query traffic since it started:
players held, completed, invalid, failed, rejected and cancelled queries, and each
query's response time, including the wait for the model. `last_24h` adds up the last
24 hours of queries and the addresses they came from, and how many answers were
played as answered (`followed`) or not (`departed`). Calls and addresses reset on
restart. `answered`, `followed` and `departed` are computed hourly from stored successful query
pairs in the preceding 24 complete UTC hours, refreshed three minutes after the
hour. Endpoints read the last completed report. Counts are null before the first
report or when no successful query input was observable. Identical
resends and game starts are excluded from these three counts. `answered` counts
successful queries in that same window; pairs without the required history are
unclassified. These figures describe no game outcomes; keep complete game records
to analyze results.

Requests and answers are kept without a fixed time limit, including when they came,
browser details and any time zone supplied with a human check. IP addresses are kept
for 60 full UTC days after the day they were recorded, then replaced with an identifier
made using a secret key. That identifier cannot be turned back into the address and
lets us tell visitors apart.
"""


def build_action_router(
    service: ActionQueryService,
    *,
    request_log: RequestLogSender,
    follow_stats: FollowStats,
    description: str,
    example_inputs: dict[str, Any],
) -> APIRouter:
    """Keep transport, error mapping and API documentation game-agnostic.

    ``description`` is the game's semantic documentation (grammar, actions,
    rules, one observed request); the shared contract is appended here so every
    game states it identically.
    """

    description = _PURPOSE + "\n\n" + description.strip() + "\n" + _TRANSPORT_DESCRIPTION.replace(
        "__MAX_PENDING__", str(service.max_pending),
    ).replace("__PLAYERS__", str(service.players)).replace('__PLAYER_DESCRIPTION__', service.turns.player_description)
    router = APIRouter()
    sweeper: list[asyncio.Task[None]] = []

    async def start_sweeping() -> None:
        sweeper.append(asyncio.create_task(service.sweep_forever()))
        faults = Faults(None, service = follow_stats.game, request_log = request_log)
        sweeper.append(asyncio.create_task(follow_stats.run(faults = faults)))
        sweeper.append(asyncio.create_task(follow_stats.run_calls(faults = faults, interval = PLAYER_SWEEP_SECONDS)))

    async def stop_sweeping() -> None:
        for task in sweeper:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        sweeper.clear()

    router.add_event_handler("startup", start_sweeping)
    router.add_event_handler("shutdown", stop_sweeping)

    async def open_player(request: Request) -> ActionPlayer:
        player = service.open_player()
        facts(request).setdefault("refs", {})["player"] = player
        return ActionPlayer(player = player)

    async def act(payload: ActionBatchRequest, request: Request) -> ActionBatchResponse:
        answers = await service.answer_batch(payload.queries, request_facts = facts(request))
        return ActionBatchResponse(answers = [ActionAnswer(**answer) for answer in answers])

    async def moved() -> None:
        raise HTTPException(status_code = 410, detail = MOVED)

    router.add_api_route("/api/act", moved, methods = ["POST"], include_in_schema = False)
    router.add_api_route(
        "/api/act/players", open_player, methods = ["POST"], response_model = ActionPlayer,
        summary = "Take a player", responses = service.turns.player_responses,
    )
    router.add_api_route(
        "/api/act/batch",
        act,
        methods = ["POST"],
        response_model = ActionBatchResponse,
        summary = "Ask many players for their next action",
        openapi_extra = {
            "requestBody": {"content": {"application/json": {"examples": {
                name: {"value": {"queries": [{"player": "PLAYER", "input": value}]}}
                for name, value in example_inputs.items()
            }}}},
        },
        responses = {422: {"description": "Invalid request"}, 429: {"description": "Queue full"}},
    )
    router.add_api_route(
        "/api/act/stats", service.stats, methods = ["GET"],
        summary = "Query traffic since this server process started; not game outcomes",
    )

    @router.get("/api/act/openapi.json", include_in_schema = False)
    async def openapi_schema() -> dict:
        return get_openapi(
            title = "Miai evaluation API", version = "2", description = description,
            routes = router.routes,
        )

    @router.get("/api/act/docs", include_in_schema = False)
    async def api_docs():
        return get_swagger_ui_html(
            openapi_url = "/api/act/openapi.json", title = "Miai evaluation API",
            swagger_js_url = f"{SWAGGER_UI}/swagger-ui-bundle.js", swagger_css_url = f"{SWAGGER_UI}/swagger-ui.css",
            swagger_favicon_url = "data:,",
        )

    return router
