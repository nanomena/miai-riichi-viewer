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
"""Durable request progress; RabbitMQ owns delivery and stages ensure outputs."""

from __future__ import annotations

from contextlib import AbstractContextManager
from dataclasses import dataclass
import json
from pathlib import Path
import sqlite3
from typing import Literal

from miai.server.broker.limits import QueueFull
from miai.server.database import Database
from miai.server.broker.outbox import Outbox
from miai.server.broker.messages import JobMessage, Message, MessagePriority, Schemas


@dataclass(frozen = True)
class Stage:
    queue: str
    kind: str
    rebuild: bool = False

    def matches(self, row: dict | sqlite3.Row) -> bool:
        return (row['queue'], row['kind']) == (self.queue, self.kind)


@dataclass(frozen = True)
class Claim:
    """See the job contract table in miai/README.md."""
    action: Literal['ACK', 'ADVANCE', 'FAIL', 'RUN']
    row: dict | None = None


COLUMNS = dict(id = ('TEXT', 0), queue = ('TEXT', 1), kind = ('TEXT', 1), state = ('TEXT', 1),
    accepted_at = ('REAL', 1), stage_failures = ('INTEGER', 1), final_destination = ('TEXT', 1),
    result = ('TEXT', 0), published = ('INTEGER', 1), started_at = ('REAL', 0),
    finished_at = ('REAL', 0), worker = ('TEXT', 0), error = ('TEXT', 0), conflict = ('TEXT', 0),
    mode = ('TEXT', 0), source = ('TEXT', 0), client = ('TEXT', 0), seat = ('INTEGER', 0), events = ('INTEGER', 0),
    expected_seconds = ('REAL', 1), seconds = ('REAL', 0), slow = ('INTEGER', 1), indexed = ('INTEGER', 1))


class JobOutbox(Outbox):
    @staticmethod
    def message(row: sqlite3.Row, schemas: Schemas) -> JobMessage:
        return JobMessage.at_step(Outbox.message(row, schemas), row["id"], schemas = schemas)

    def confirmed_in(self, conn: sqlite3.Connection, row: sqlite3.Row) -> None:
        if row["producer"] == "analysis":
            conn.execute("""UPDATE jobs SET published = 1 WHERE id = ?
                AND EXISTS (SELECT 1 FROM job_steps WHERE id = jobs.id AND step = ?)""",
                (row["message_id"], row["id"]))
        super().confirmed_in(conn, row)


class JobTable:
    def __init__(self, path: Path) -> None:
        self.database = Database(path)
        self.outbox = JobOutbox(self.database)
        self.path, self.transitions = self.database.path, self.database.lock
        with self.connection() as database:
            database.executescript("""
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    queue TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    state TEXT NOT NULL CHECK (state IN ('queued', 'done', 'failed')),
                    accepted_at REAL NOT NULL,
                    stage_failures INTEGER NOT NULL CHECK (stage_failures >= 0),
                    final_destination TEXT NOT NULL CHECK (length(final_destination) > 0),
                    result TEXT,
                    published INTEGER NOT NULL CHECK (published IN (0, 1)),
                    started_at REAL,
                    finished_at REAL,
                    worker TEXT,
                    error TEXT,
                    conflict TEXT,
                    mode TEXT,
                    source TEXT,
                    client TEXT,
                    seat INTEGER,
                    events INTEGER,
                    expected_seconds REAL NOT NULL,
                    seconds REAL,
                    slow INTEGER NOT NULL CHECK (slow IN (0, 1)),
                    indexed INTEGER NOT NULL CHECK (indexed IN (0, 1))
                );
                CREATE TABLE IF NOT EXISTS job_steps (
                    id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
                    queue TEXT NOT NULL, kind TEXT NOT NULL, step INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS jobs_waiting ON jobs(queue, state, accepted_at);
                CREATE INDEX IF NOT EXISTS jobs_finished ON jobs(queue, finished_at);
                CREATE TABLE IF NOT EXISTS pools (
                    pool TEXT NOT NULL, worker TEXT NOT NULL, identity TEXT NOT NULL,
                    started_at REAL NOT NULL, state TEXT NOT NULL, PRIMARY KEY (pool, worker)
                );
            """)
            columns = {row['name']: row for row in database.execute('PRAGMA table_info(jobs)')}
            for name, (kind, required) in COLUMNS.items():
                column = columns.get(name)
                if column is None or column['type'].upper() != kind or column['notnull'] != required:
                    raise ValueError(f'Job database {path} requires {name} {kind}. Complete the offline schema update first.')
            invalid = database.execute("""SELECT id FROM jobs WHERE
                state NOT IN ('queued', 'done', 'failed') OR typeof(stage_failures) != 'integer' OR stage_failures < 0
                OR typeof(final_destination) != 'text' OR length(final_destination) = 0
                OR published NOT IN (0, 1) OR slow NOT IN (0, 1) OR indexed NOT IN (0, 1)
                OR (state = 'done') != (result IS NOT NULL)
                OR (result IS NOT NULL AND (typeof(result) != 'text' OR length(result) != 20 OR result GLOB '*[^0-9a-f]*'))
                LIMIT 1""").fetchone()
            if invalid is not None:
                raise ValueError(f'Job database {path} has invalid state, result or destination values; repair offline.')

    def close(self) -> None:
        self.database.close()

    def connection(self, *, timeout: float = 5.) -> AbstractContextManager[sqlite3.Connection]:
        return self.database.connection(timeout = timeout)

    def admit(self, id: str, queue: str, kind: str, *, accepted_at: float,
              final_destination: str, capacity: int, mode: str | None, source: str | None,
              client: str | None, seat: int | None, events: int | None, expected_seconds: float) -> bool:
        with self.database.write_transaction() as database:
            return self.admit_in(database, id, queue, kind, accepted_at = accepted_at,
                final_destination = final_destination, capacity = capacity, mode = mode, source = source,
                client = client, seat = seat, events = events, expected_seconds = expected_seconds)

    def admit_in(self, database: sqlite3.Connection, id: str, queue: str, kind: str, *, accepted_at: float,
              final_destination: str, capacity: int, mode: str | None, source: str | None,
              client: str | None, seat: int | None, events: int | None, expected_seconds: float) -> bool:
        """Reserve a destination slot; callers hold their result archive lock."""
        if not final_destination or type(capacity) is not int or capacity <= 0:
            raise ValueError('Admission needs a destination and a positive capacity.')
        old = database.execute('SELECT * FROM jobs WHERE id = ?', (id,)).fetchone()
        if old is not None and old['state'] in ('done', 'queued'):
            return False
        used = database.execute("""SELECT count(*) FROM jobs WHERE state = 'queued' AND final_destination = ?
            """, (final_destination,)).fetchone()[0]
        if used >= capacity:
            raise QueueFull(final_destination, capacity)
        database.execute("""
            INSERT INTO jobs (id, queue, kind, state, accepted_at, stage_failures, final_destination,
                              published, mode, source, client, seat, events, expected_seconds, slow, indexed)
            VALUES (?, ?, ?, 'queued', ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, 0, 0)
            ON CONFLICT(id) DO UPDATE SET queue = excluded.queue, kind = excluded.kind, state = 'queued',
                accepted_at = excluded.accepted_at, stage_failures = 0, final_destination = excluded.final_destination,
                published = 0, started_at = NULL, finished_at = NULL, worker = NULL,
                error = NULL, conflict = NULL, mode = excluded.mode, source = excluded.source,
                client = excluded.client, seat = excluded.seat, events = excluded.events,
                expected_seconds = excluded.expected_seconds, seconds = NULL, slow = 0, indexed = 0
        """, (id, queue, kind, accepted_at, final_destination, mode, source, client, seat, events, expected_seconds))
        return True

    def enqueue_in(self, database: sqlite3.Connection, producer: str, queue: str, message: Message,
                   priority: MessagePriority) -> int:
        """Each transition owns one outbox sequence, including a return to the same queue."""
        step = self.outbox.replace_in(database, producer, queue, message, priority = priority, due_at = message.enqueued_at)
        database.execute("INSERT OR REPLACE INTO job_steps VALUES (?, ?, ?, ?)",
                         (message.message_id, queue, message.kind, step))
        return step

    def expects(self, id: str, queue: str, kind: str, step: int) -> bool:
        with self.connection() as database:
            return database.execute("SELECT 1 FROM job_steps WHERE id = ? AND queue = ? AND kind = ? AND step = ?",
                                    (id, queue, kind, step)).fetchone() is not None

    def transfer(self, producer: str, source: Stage, step: int, destination: Stage,
                 message: Message, priority: MessagePriority) -> int | None:
        """Commit the next executable step without reversing visible progress during a rebuild."""
        with self.database.write_transaction() as database:
            current = database.execute("""SELECT 1 FROM job_steps JOIN jobs USING(id)
                WHERE id = ? AND job_steps.queue = ? AND job_steps.kind = ? AND step = ? AND state = 'queued'""",
                (message.message_id, source.queue, source.kind, step)).fetchone()
            if current is None:
                return None
            if not destination.rebuild:
                database.execute("""UPDATE jobs SET queue = ?, kind = ?, stage_failures = 0,
                    started_at = NULL, worker = NULL WHERE id = ? AND queue = ? AND kind = ?""",
                    (destination.queue, destination.kind, message.message_id, source.queue, source.kind))
            return self.enqueue_in(database, producer, destination.queue, message, priority)

    def published(self, id: str) -> bool:
        with self.connection() as database:
            changed = database.execute("""UPDATE jobs SET published = 1
                WHERE id = ? AND published = 0""", (id,)).rowcount
        return changed == 1

    def claim(self, id: str, worker: str, *, now: float, output: bool,
              attempt: int, application_limit: int, wire_limit: int, error: str) -> Claim:
        """See the job contract table in miai/README.md; the caller holds the archive lock."""
        with self.connection() as database:
            database.execute('BEGIN IMMEDIATE')
            row = database.execute('SELECT * FROM jobs WHERE id = ?', (id,)).fetchone()
            if row is None or row['state'] != 'queued':
                return Claim('ACK', None if row is None else self.record(row))
            # Consuming the initial message proves publication even if its
            # publisher loses the confirm. These facts latch once, never per stage.
            database.execute('UPDATE jobs SET published = 1 WHERE id = ? AND published = 0', (id,))
            row = database.execute('SELECT * FROM jobs WHERE id = ?', (id,)).fetchone()
            if output:
                return Claim('ADVANCE', self.record(row))
            if row['stage_failures'] >= application_limit or attempt >= wire_limit:
                database.execute("""UPDATE jobs SET state = 'failed', finished_at = ?, error = ?, conflict = NULL
                    WHERE id = ? AND result IS NULL""", (now, error, id))
                return Claim('FAIL', dict(self.record(row), state = 'failed', error = error, finished_at = now))
            database.execute("""UPDATE jobs SET worker = ?, started_at = coalesce(started_at, ?)
                WHERE id = ?""", (worker, now, id))
            return Claim('RUN', dict(self.record(row), worker = worker, started_at = now if row['started_at'] is None else row['started_at']))

    def advance(self, id: str, source: Stage, destination: Stage) -> bool:
        """Record forward progress only; a rebuild never moves the stage backwards."""
        with self.connection() as database:
            changed = database.execute("""UPDATE jobs SET queue = ?, kind = ?, stage_failures = 0,
                started_at = NULL, worker = NULL WHERE id = ? AND queue = ? AND kind = ?
                AND state = 'queued'""", (destination.queue, destination.kind, id, source.queue, source.kind)).rowcount
        return changed == 1

    def stage_failure(self, message: JobMessage, stage: Stage, *, timeout: float = 5.) -> bool:
        with self.connection(timeout = timeout) as database:
            changed = database.execute("""UPDATE jobs SET stage_failures = stage_failures + 1
                WHERE id = ? AND queue = ? AND kind = ? AND state = 'queued' AND result IS NULL
                AND EXISTS (SELECT 1 FROM job_steps WHERE id = jobs.id AND step = ?)""",
                (message.message_id, stage.queue, stage.kind, message.job_step)).rowcount
        return changed == 1

    def prepared(self, id: str, *, events: int, expected_seconds: float) -> None:
        with self.connection() as database:
            database.execute("""UPDATE jobs SET events = ?, expected_seconds = ?
                WHERE id = ? AND state = 'queued'""", (events, expected_seconds, id))

    def done(self, id: str, result: str, *, now: float, seconds: float | None, slow: bool, events: int) -> bool:
        """The first result pointer wins; its caller holds the result archive lock."""
        with self.connection() as database:
            changed = database.execute("""UPDATE jobs SET state = 'done', result = ?, finished_at = ?,
                seconds = ?, slow = ?, events = ?, error = NULL, conflict = NULL, indexed = 0
                WHERE id = ? AND result IS NULL""", (result, now, seconds, slow, events, id)).rowcount
        return changed == 1

    def failed(self, id: str, *, now: float, error: str, conflict: dict | None = None) -> bool:
        encoded = None if conflict is None else json.dumps(conflict, allow_nan = False)
        with self.connection() as database:
            changed = database.execute("""UPDATE jobs SET state = 'failed', finished_at = ?, error = ?, conflict = ?
                WHERE id = ? AND state = 'queued' AND result IS NULL""", (now, error, encoded, id)).rowcount
        return changed == 1

    def indexed(self, id: str) -> bool:
        with self.connection() as database:
            return database.execute("UPDATE jobs SET indexed = 1 WHERE id = ? AND state = 'done' AND indexed = 0", (id,)).rowcount == 1

    @staticmethod
    def record(row: sqlite3.Row) -> dict:
        result = {name: row[name] for name in COLUMNS}
        if result['conflict'] is not None:
            result['conflict'] = json.loads(result['conflict'])
        return result

    def get(self, id: str) -> dict | None:
        with self.connection() as database:
            row = database.execute('SELECT * FROM jobs WHERE id = ?', (id,)).fetchone()
        return None if row is None else self.record(row)

    def unindexed(self, queue: str) -> list[dict]:
        with self.connection() as database:
            rows = database.execute("SELECT * FROM jobs WHERE queue = ? AND state = 'done' AND indexed = 0 ORDER BY finished_at, id", (queue,)).fetchall()
        return [self.record(row) for row in rows]

    def active(self, queue: str) -> list[dict]:
        with self.connection() as database:
            rows = database.execute("SELECT * FROM jobs WHERE queue = ? AND state = 'queued' ORDER BY accepted_at, id", (queue,)).fetchall()
        return [self.record(row) for row in rows]

    def ahead(self, target: dict, preceding_queues: tuple[str, ...], *, now: float) -> tuple[int, float]:
        """Count earlier accepted, unfinished jobs for this destination and sum their estimated remaining seconds.

        A destination is an admission class that can have several final queues.
        Only time spent on the final stage reduces a job's estimate.
        """
        destination = target['final_destination']
        placeholders = ','.join('?' for _ in preceding_queues)
        with self.connection() as database:
            count, remaining = database.execute(f"""SELECT count(*), total(CASE
                WHEN queue NOT IN ({placeholders}) AND started_at IS NOT NULL
                    THEN max(expected_seconds - (? - started_at), 0)
                ELSE expected_seconds END)
                FROM jobs
                WHERE state = 'queued' AND accepted_at < ?
                AND final_destination = ?""", (*preceding_queues, now, target['accepted_at'], destination)).fetchone()
        return count, remaining

    def outcomes(self, queue: str, *, since: float) -> list[dict]:
        with self.connection() as database:
            rows = database.execute("""SELECT * FROM jobs WHERE queue = ? AND state IN ('done', 'failed')
                AND finished_at >= ? ORDER BY finished_at, id""", (queue, since)).fetchall()
        return [self.record(row) for row in rows]

    def evict(self, result: str) -> None:
        with self.connection() as database:
            database.execute('DELETE FROM jobs WHERE result = ?', (result,))

    def register_pool(self, pool: str, worker: str, identity: str, *, started_at: float, state: dict) -> None:
        with self.connection() as database:
            database.execute("""
                INSERT INTO pools (pool, worker, identity, started_at, state) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(pool, worker) DO UPDATE SET identity = excluded.identity,
                    started_at = excluded.started_at, state = excluded.state
            """, (pool, worker, identity, started_at, json.dumps(state, allow_nan = False)))

    def pool_state(self, pool: str, worker: str, state: dict) -> bool:
        with self.connection() as database:
            changed = database.execute("UPDATE pools SET state = ? WHERE pool = ? AND worker = ?",
                                       (json.dumps(state, allow_nan = False), pool, worker)).rowcount
        return changed == 1

    def pools(self, pool: str) -> list[dict]:
        with self.connection() as database:
            rows = database.execute("SELECT * FROM pools WHERE pool = ? ORDER BY started_at, worker", (pool,)).fetchall()
        return [dict(row, state = json.loads(row["state"])) for row in rows]

    def pool_descriptor(self, pool: str) -> dict | None:
        """The latest persisted admission contract, independent of consumer presence."""

        rows = self.pools(pool)
        return rows[-1] if rows else None
