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
"""Promise live bot seats from the same byte budget used by the seat workers.

A game's seats may be created lazily or cleaned up between hands. Count each registered
room until it ends and each outstanding dispatch, plus one seat per bot account.
Dispatches and accounts stay within the external game workers' original reservation.
Live tables also use the state space released by moving KV rings to disk.
"""

from __future__ import annotations

from collections.abc import Callable
import logging
import sqlite3
import time
from typing import Literal, Protocol

from miai.riichi.game_book import ROOM_PLAYERS
from miai.riichi.seat_tasks import SEAT_POOLS
from miai.riichi.seat_identity import room_seat_ids_in
from miai.server.errors import PlayerError
from miai.server.room_store import RoomStore
from miai.server.seats.turns import Decisions

log = logging.getLogger("miai.riichi.server")


def seat_budget(config: dict, models: dict) -> dict:
    """The local server owns one Action handler and one consumer per seat pool."""
    sizes = [model.seat_bytes for model in models.values()]
    return dict(budget_mb = config['seat_dir_mb'], state_nbytes = max(size.state_bytes for size in sizes),
                cache_nbytes = max(size.cache_bytes for size in sizes), cache_seats = config['cache_seats'],
                processes = 1 + len(SEAT_POOLS), extra_calls = 0)


Kind = Literal["table", "dispatch"]


def table_promises_in(conn: sqlite3.Connection) -> dict[str, tuple[str | None, int]]:
    """Promises end with the room. Storage is charged separately at admission."""
    rooms = RoomStore.creations_in(conn, game = "riichi", states = ("active", "closed"))
    return {code: (creation, ROOM_PLAYERS[meta["mode"]] - 1) for code, (creation, meta, _) in rooms.items()}


def promised_table_seats(store: RoomStore) -> int:
    with store.db.connection() as conn:
        return sum(count for _, count in table_promises_in(conn).values())


Occupancy = Callable[[], tuple[set[str], int]]


def admit_miai_seats(conn: sqlite3.Connection, seats: "MiaiSeats", kind: Kind, requested: int) -> None:
    """Atomically check reserved Miai seat capacity inside a SQLite ``BEGIN IMMEDIATE`` transaction
    by delegating table reads to the owners of ``rooms`` (:class:`RoomStore`) and
    ``tenhou_dispatches`` (:class:`TenhouDispatchTable`)."""
    # A close may still be in the outbox or on the broker after the room disappears.
    # The write transaction fences room changes and decision receipts during the inventory.
    tables = room_seat_ids_in(conn) | Decisions.unsettled_seats_in(conn)
    stored, timed = seats.occupancy()
    dispatches = seats.dispatches.promised_seats_in(conn, now = time.time())
    seats.check_total(kind, requested, tables = len(tables | stored), guests = max(seats.bots + dispatches, timed))


class Promised(Protocol):
    def promised_seats(self) -> int: ...

    def promised_seats_in(self, conn: sqlite3.Connection, *, now: float) -> int: ...


class MiaiSeats:
    def __init__(self, *, capacity: int, reserve: int, bots: int, dispatches: Promised, occupancy: Occupancy) -> None:
        if bots < 0 or reserve < bots:
            raise ValueError("The reserved seats hold at least the bot accounts'.")
        self.capacity, self.reserve = capacity, reserve
        self.bots, self.dispatches = bots, dispatches
        self.occupancy = occupancy
        self.refused = 0

    def check(self, kind: Kind, requested: int, *, tables: int) -> None:
        dispatched = self.dispatches.promised_seats()
        self.check_total(kind, requested, tables = tables, guests = self.bots + dispatched)

    def check_total(self, kind: Kind, requested: int, *, tables: int, guests: int) -> None:
        """The HTTP preflight and the SQLite transaction apply the same limits."""
        if guests + tables + requested > self.capacity or (kind == "dispatch" and guests + requested > self.reserve):
            self.refused += 1
            log.warning("Refused %d %s seats with %d table and %d guest seats promised (capacity %d, guest reserve %d).",
                        requested, kind, tables, guests, self.capacity, self.reserve)
            raise PlayerError("tables_full", "Every Miai seat is taken for now.")
