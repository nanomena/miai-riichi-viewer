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
"""What the host decides before the shared routes serve a request.

The shared routes decide nothing about who may ask for what. They ask the host's ``Admission`` for the requester's
address and client label, for the check a protected request must pass, and to enter each requested job into its
queue. Every host supplies its own; the desktop's is ``LocalAdmission``.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
import sqlite3
from typing import Mapping, Protocol

from fastapi import Request

from miai.server.broker.jobs import JobTable
from miai.server.broker.messages import Message, MessagePriority


class Ask(Enum):
    """What a requested job is."""

    REVIEW = "review"  # a game's review or a simulation, asked from a page
    EDIT = "edit"  # an editor analysis
    TABLE = "table"  # the review of a game played at a table here, asked by its player


@dataclass(frozen = True)
class Asker:
    """Who asked for a job and what it is of."""

    address: str
    game: str  # what the job is of: a game's id, or the job's own
    ask: Ask
    facts: dict  # the request's record


@dataclass(frozen = True)
class Entry:
    """A requested job on its way into its queue."""

    id: str
    queue: str
    kind: str
    message: Message
    destination: str  # the queue whose places the job takes
    capacity: int  # that queue's admission limit
    existing: bool  # kept or queued already: the job takes no new place
    mode: str
    source: str
    client: str | None
    seat: int
    events: int | None
    expected_seconds: float
    now: float


def enter_queue_in(conn: sqlite3.Connection, jobs: JobTable, entry: Entry, priority: MessagePriority, *,
                   capacity: int) -> int | None:
    """Admit a job that takes a new place and queue it: its outbox step, or None when it takes no place."""

    if entry.existing:
        return None
    admitted = jobs.admit_in(conn, entry.id, entry.queue, entry.kind, accepted_at = entry.now,
                             final_destination = entry.destination, capacity = capacity, mode = entry.mode,
                             source = entry.source, client = entry.client, seat = entry.seat, events = entry.events,
                             expected_seconds = entry.expected_seconds)
    return jobs.enqueue_in(conn, "analysis", entry.queue, entry.message, priority) if admitted else None


class Admission(Protocol):
    def address(self, request: Request) -> str:
        """The requester's address."""
        ...

    def client(self, headers: Mapping[str, str]) -> str:
        """The client label kept with a seat, a table or a table's review, from its request's headers."""
        ...

    async def check(self, request: Request) -> str:
        """Pass a protected request, or raise its refusal; the client label of one passed."""
        ...

    def enter_in(self, conn: sqlite3.Connection, jobs: JobTable, entry: Entry, asker: Asker) -> int | None:
        """Enter a requested job into its queue inside the job's transaction (``enter_queue_in``), or refuse it with a
        ``PlayerError`` or ``QueueFull``."""
        ...

    def check_options(self, request: Request) -> None:
        """Pass a query to the options entry of the Action API, or refuse it with an ``HTTPException``."""
        ...


LOCAL, BROWSER = "local", "browser"


class LocalAdmission:
    """The desktop's: one person on their own computer, whose every request passes. Reviews go ahead of editor
    analyses."""

    def address(self, request: Request) -> str:
        return LOCAL

    def client(self, headers: Mapping[str, str]) -> str:
        return BROWSER

    async def check(self, request: Request) -> str:
        return BROWSER

    def enter_in(self, conn: sqlite3.Connection, jobs: JobTable, entry: Entry, asker: Asker) -> int | None:
        priority = MessagePriority.NORMAL if asker.ask is Ask.EDIT else MessagePriority.HIGH
        return enter_queue_in(conn, jobs, entry, priority, capacity = entry.capacity)

    def check_options(self, request: Request) -> None:
        return None


__all__ = ["Admission", "Ask", "Asker", "BROWSER", "Entry", "LOCAL", "LocalAdmission", "enter_queue_in"]
