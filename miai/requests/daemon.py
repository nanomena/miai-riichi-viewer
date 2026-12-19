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
"""The only writer. Standard library only; socket activation is required by the entry point."""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import gzip
import hashlib
import json
import math
import os
import queue
import shutil
import signal
import socket
import threading
import time
import tomllib
from bisect import bisect_left
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs, urlsplit

from miai.requests.fields import ADDRESS_DAYS, DURATION_EDGES_MS, fault_function, MAX_DATAGRAM, OUR_REFUSALS, SERVICES, functions_for, project, record_functions, route_for
from miai.requests.record import AddressIds, REQUEST_ID, SCHEMA, atomic_json, canonical, edge_record, private_output, validate_job
from miai.requests.store import RequestStore, day_of
from miai.requests.scrub import scrub
from miai.requests.visitors import client_of

DAY = 86400
SLOT_SECONDS = 300


def slot_of(t: float) -> int:
    return math.floor(t / SLOT_SECONDS)


def classify(record: dict) -> tuple[str, ...]:
    """Failure kinds, derived once from each record, without an HTTP/app join."""

    kind = record["kind"]
    failures = []
    if kind == "edge" or (kind == "app" and not record["via_nginx"]):
        status = record["status"]
        upstream = record.get("upstream_status")
        last_upstream = upstream[-1] if isinstance(upstream, list) and upstream else upstream
        if kind == "app" and record.get("responded") is False:
            failures.append("499")
        elif status == 504 or last_upstream == 504:
            failures.append("timeout")
        elif status is not None and 500 <= status <= 599:
            failures.append("5xx")
        elif status == 499:
            failures.append("499")
    if kind == "app":
        if (record["status"] is not None and record["status"] < 500
                and record.get("error_code") in OUR_REFUSALS
                and record.get("refused") != "normal_throttle"):
            failures.append("refused")
        if record.get("fault"):
            failures.append("fault")
    if kind == "fault":
        failures.append("fault")
    if kind == "job":
        event = record["event"]
        if event in ("watchdog", "worker_crash"):
            failures.append(event)
        elif event == "expired" or event == "failed" and record.get("fault"):
            failures.append("job_failed")
    if kind == "log":
        failures.append({"gap": "log_gap", "malformed": "log_gap", "budget": "log_budget", "disk": "log_disk"}[record["event"]])
    return tuple(failures)


CLIENT_CLOSED = frozenset({"499"})  # failures kept in the statistics only (owner, 2026-12-06)


def fault_identity(record: dict) -> str:
    """One fault occurrence, the same however often its record is read again (a replayed tail, faults.json): the
    recording process and its count for a background fault, the request or the job's event for one they carried."""

    if record["kind"] == "fault":
        return f"{record['boot']}/{record['number']}"
    if record["kind"] == "job":
        return f"job/{record['job_id']}/{record['event']}"
    return f"request/{record['request_id']}"


def fault_place(record: dict) -> str:
    """Where a fault happened, as an alert names and groups it, never its free text: the place in our code it was
    recorded with, or the route or job of ours that carried it."""

    if record["kind"] == "fault":
        return record["place"]
    if record["kind"] == "job":
        return f"job {record.get('class', '')} {record['event']} {record.get('error_code') or ''}".strip()
    return f"{record.get('method', '')} {record.get('route', record.get('path', ''))} {record.get('status', '')}".strip()


class Slots:
    def __init__(self, *, clock: Callable[[], float]) -> None:
        self.clock = clock
        self.seq = 0
        self.slots: dict[str, dict] = {}
        self.failures: list[dict] = []
        # Every fault of ours the watcher has not taken yet, for its alerts (miai/watch/health.py FaultAlerts). One is
        # retired only once the watcher's cursor has passed it, and the rest are kept across a restart (`faults.json`).
        self.faults: list[dict] = []
        self.pending: dict[str, dict] = {}
        self.links: dict[str, dict] = {}

    def note(self, record: dict) -> None:
        if record["kind"] == "log":
            self._note(record, ("log",))
            return
        entry = route_for(record["service"], record.get("method", "GET"), record.get("path", ""))
        functions = record_functions(record)
        if entry.function == "link":
            request_id = record["request_id"]
            if record["kind"] == "app" and record.get("refs", {}).get("site") in ("tenhou", "majsoul"):
                self.links[request_id] = dict(t = record["t"], refs = record["refs"])
                pending = self.pending.pop(request_id, None)
                if pending is not None:
                    self._note(pending, functions)
            if record["kind"] == "edge":
                if request_id in self.links:
                    self._note(record, functions_for(entry, self.links[request_id]["refs"]))
                else:
                    self.pending[request_id] = record
                return
        self._note(record, functions)

    def _note(self, record: dict, functions: tuple[str, ...]) -> None:
        if not functions:
            return
        kinds = classify(record)
        kind = record["kind"]
        outcome = (kind == "edge" or kind == "app" and (not record["via_nginx"] or bool(kinds))
                   or kind == "job" and record["event"] in ("finished", "failed", "expired", "watchdog", "worker_crash")
                   or kind == "ws" and record["event"] == "close" or kind in ("log", "fault"))
        if not outcome:
            return
        self.seq += 1
        for function in functions:
            number = slot_of(record["t"])
            key = f"{number}:{function}"
            cell = self.slots.setdefault(key, dict(slot = number, function = function, service = record["service"],
                                                   counts = [0, 0, 0], failures = {}, durations = {}, seq = 0))
            cell["seq"] = self.seq
            # A client that closed its request (499) is counted, never judged: it neither opens nor keeps an incident.
            cell["counts"][1 if set(kinds) - CLIENT_CLOSED else 0] += 1
            cell["counts"][2] += int("fault" in kinds or "job_failed" in kinds and bool(record.get("fault")))
            for failure in kinds:
                cell["failures"][failure] = cell["failures"].get(failure, 0) + 1
            names = ("request_s",) if kind == "edge" else ("handler_s",) if kind == "app" and not record["via_nginx"] else ("queue_s", "compute_s") if kind == "job" else ()
            for name in names:
                if record.get(name) is not None:
                    buckets = cell["durations"].setdefault(name, [0] * (len(DURATION_EDGES_MS) + 1))
                    buckets[bisect_left(DURATION_EDGES_MS, max(0, record[name]) * 1000)] += 1
            if record.get("site_unknown"):
                cell["cause"] = "site_unknown"
        for failure in [name for name in kinds if name not in CLIENT_CLOSED]:
            # Explicit fields: an address or a body cannot leak through the watcher endpoint.
            self.failures.append(dict(t = record["t"], service = record["service"], route = record.get("route", ""),
                                      status = record.get("status"), failure = failure, request_id = record.get("request_id"),
                                      job_id = record.get("job_id")))
        self.failures = self.failures[-20:]

    def note_fault(self, record: dict) -> None:
        """A fault of ours, kept until the watcher takes it."""

        self.seq += 1
        self.faults.append(dict(seq = self.seq, id = fault_identity(record), t = record["t"], service = record["service"], fault = record["fault"],
                                fault_kind = record["fault"].rsplit("-", 1)[0], place = fault_place(record)))

    def expire(self) -> None:
        now = self.clock()
        for request_id, record in list(self.pending.items()):
            if now >= (slot_of(record["t"]) + 1) * SLOT_SECONDS + 60:
                self.pending.pop(request_id)
                self._note(dict(record, site_unknown = True), ("tenhou", "majsoul"))
        self.links = {key: value for key, value in self.links.items() if now - value["t"] < 600}
        self.slots = {key: value for key, value in self.slots.items() if value["slot"] >= slot_of(now - 2 * DAY)}

    def snapshot(self) -> dict:
        return dict(seq = self.seq, slots = self.slots, failures = self.failures, pending = self.pending, links = self.links)

    def restore(self, data: dict) -> None:
        self.seq, self.slots, self.failures, self.pending, self.links = (data[key] for key in ("seq", "slots", "failures", "pending", "links"))

    def changed(self, after: int) -> dict:
        self.expire()
        return dict(seq = self.seq, slots = [value for value in self.slots.values() if value["seq"] > after],
                    failures = self.failures, faults = [fault for fault in self.faults if fault["seq"] > after],
                    edges_ms = DURATION_EDGES_MS)

    def retire(self, after: int) -> None:
        """The faults up to `after` were taken: the watcher saved its cursor past them."""

        self.faults = [fault for fault in self.faults if fault["seq"] > after]

    def compare(self, before_start: float, before_end: float, after_start: float, after_end: float) -> dict:
        def span(start, end, function):
            counts, buckets = [0, 0, 0], [0] * (len(DURATION_EDGES_MS) + 1)
            for cell in self.slots.values():
                if cell["function"] != function or not start <= cell["slot"] * 300 < end:
                    continue
                counts = [a + b for a, b in zip(counts, cell["counts"])]
                buckets = [a + b for a, b in zip(buckets, cell["durations"].get("request_s", [0] * len(buckets)))]
            total = counts[0] + counts[1]
            seen, p90 = 0, None
            for index, count in enumerate(buckets):
                seen += count
                if sum(buckets) and seen >= math.ceil(sum(buckets) * 0.9):
                    p90 = DURATION_EDGES_MS[index] / 1000 if index < len(DURATION_EDGES_MS) else None
                    break
            return dict(requests = total, failed = counts[1], share = counts[1] / total if total else 0,
                        duration_samples = sum(buckets), p90 = p90)

        rows = []
        for function in sorted({cell["function"] for cell in self.slots.values()}):
            before, after = span(before_start, before_end, function), span(after_start, after_end, function)
            worse_share = (after["requests"] >= 20 and after["share"] > 2 * before["share"]
                           and after["share"] > before["share"] + 0.01)
            worse_time = (before["duration_samples"] >= 20 and after["duration_samples"] >= 20
                          and before["p90"] is not None and after["p90"] is not None and after["p90"] > 1.5 * before["p90"])
            rows.append(dict(function = function, before = before, after = after, worse = worse_share or worse_time))
        return dict(functions = rows, verdict = "worse" if any(row["worse"] for row in rows) else "no change")


def disk_free_bytes(path: Path) -> int:
    return shutil.disk_usage(path).free


class Writer:
    def __init__(self, root: Path, *, scrub_dirs: tuple[Path, ...], live_files: frozenset[Path], identifiers: AddressIds, max_bytes: int, free_floor: int,
                 clock: Callable[[], float], free_bytes: Callable[[Path], int]) -> None:
        self.root, self.scrub_dirs, self.max_bytes, self.free_floor = root, scrub_dirs, max_bytes, free_floor
        self.identifiers, self.live_files = identifiers, live_files
        self.reports: queue.SimpleQueue = queue.SimpleQueue()
        self.clock, self.free_bytes = clock, free_bytes
        root.mkdir(mode = 0o700, parents = True, exist_ok = True)
        if root not in scrub_dirs:
            raise ValueError("The request store must be included in scrub_dirs")
        for plain in root.glob("????-??-??/*.jsonl"):
            # A completed archive may have been renamed just before a crash, before unlinking its source.
            if plain.with_name(plain.name + ".gz").exists():
                plain.unlink()
        self.fds: dict[Path, int] = {}
        self.sealed: set[str] = set()
        self.queue: queue.Queue = queue.Queue(maxsize = 10000)
        self.errors: list[Exception] = []
        self.worker = threading.Thread(target = self._work, name = "request-archives", daemon = True)
        self.worker.start()

    @property
    def bodies_allowed(self) -> bool:
        return self.free_bytes(self.root) >= self.free_floor

    def blob(self, value: object) -> dict:
        raw = canonical(value)
        digest = hashlib.sha256(raw).hexdigest()
        folder = self.root / "blobs" / digest[:2]
        folder.mkdir(mode = 0o700, parents = True, exist_ok = True)
        path = folder / f"{digest}.json.gz"
        if not path.exists():
            partial = path.with_name(path.name + ".partial")
            # A single daemon owns this tree. An interrupted incomplete file is never published.
            partial.unlink(missing_ok = True)
            descriptor = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as out:
                out.write(gzip.compress(raw, mtime = 0))
                out.flush()
                os.fsync(out.fileno())
            partial.replace(path)
        return dict(blob = digest, bytes = len(raw))

    def append(self, record: dict, stream: str) -> int | None:
        if self.errors:
            raise RuntimeError("Archive worker failed") from self.errors[0]
        day = day_of(record["t"])
        folder = self.root / day
        folder.mkdir(mode = 0o700, parents = True, exist_ok = True)
        path = folder / f"{stream}.jsonl"
        if day < day_of(self.clock() - ADDRESS_DAYS * DAY):
            record = self.identifiers.replace(record)
        line = canonical(record) + b"\n"
        if day in self.sealed or path.with_suffix(".jsonl.gz").exists():
            try:
                self.queue.put_nowait(("late", path, line))
            except queue.Full:
                return None
        else:
            if path not in self.fds:
                # Checkpoints count encoded bytes, including exactly one LF per record.
                flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND
                if os.name == "nt":
                    flags |= os.O_BINARY
                self.fds[path] = os.open(path, flags, 0o600)
            if os.write(self.fds[path], line) != len(line):
                raise OSError("Incomplete request-log append")
        return len(line)

    def sync(self) -> None:
        if self.errors:
            raise RuntimeError("Archive worker failed") from self.errors[0]
        for descriptor in self.fds.values():
            os.fsync(descriptor)

    def close_days(self) -> None:
        # At 00:05 UTC yesterday becomes a closed day. Only the thread compresses it.
        first_open = day_of(self.clock() - 300)
        for folder in sorted(self.root.iterdir()):
            if not folder.is_dir():
                continue
            try:
                dt.date.fromisoformat(folder.name)
            except ValueError:
                continue
            if folder.name >= first_open or folder.name in self.sealed:
                continue
            paths = sorted(folder.glob("*.jsonl"))
            if len(paths) > self.queue.maxsize - self.queue.qsize():
                continue
            self.sealed.add(folder.name)
            for path in paths:
                descriptor = self.fds.pop(path, None)
                if descriptor is not None:
                    os.fsync(descriptor)
                    os.close(descriptor)
                self.queue.put_nowait(("close", path, b""))

    def _work(self) -> None:
        empty = object()
        pending = empty
        while True:
            item = self.queue.get() if pending is empty else pending
            pending = empty
            completed = 1
            try:
                if item is None:
                    return
                event, path, line = item
                if event == "scrub":
                    self._scrub()
                    continue
                if event == "close":
                    self._archive(path, None)
                else:
                    batches = {path: [line]}
                    while True:
                        try:
                            following = self.queue.get_nowait()
                        except queue.Empty:
                            break
                        if following is None or following[0] != "late":
                            pending = following
                            break
                        _, following_path, following_line = following
                        batches.setdefault(following_path, []).append(following_line)
                        completed += 1
                    for batch_path, lines in batches.items():
                        self._archive(batch_path, lines)
            except Exception as error:
                self.errors.append(error)
            finally:
                for _ in range(completed):
                    self.queue.task_done()

    def _archive(self, path: Path, lines: list[bytes] | None) -> None:
        archive = path.with_name(path.name + ".gz")
        partial = archive.with_name(archive.name + ".partial")
        with private_output(partial) as out:
            if archive.exists():
                with archive.open("rb") as previous:
                    shutil.copyfileobj(previous, out)
            with gzip.GzipFile(fileobj = out, mode = "wb", mtime = 0) as zipped:
                if lines is None:
                    with path.open("rb") as source:
                        shutil.copyfileobj(source, zipped)
                else:
                    for line in lines:
                        zipped.write(line)
            out.flush()
            os.fsync(out.fileno())
        partial.replace(archive)
        if lines is None:
            path.unlink()

    def over_budget(self) -> bool:
        return sum(path.stat().st_size for path in self.root.rglob("*") if path.is_file()) > self.max_bytes

    def schedule_scrub(self) -> bool:
        try:
            self.queue.put_nowait(("scrub", None, b""))
        except queue.Full:
            return False
        return True

    def _scrub(self) -> None:
        result = scrub(self.scrub_dirs, state_path = self.root / "scrub-state.json", live_files = self.live_files,
                       identifiers = self.identifiers, now = self.clock())
        self.reports.put(result)

    def close(self) -> None:
        self.queue.join()
        self.sync()
        for descriptor in self.fds.values():
            os.close(descriptor)
        self.fds.clear()
        self.queue.put(None)
        self.worker.join()
        if self.errors:
            raise RuntimeError("Archive worker failed") from self.errors[0]


class RequestLogDaemon:
    def __init__(self, writer: Writer, *, boot: str, hosts: dict[str, str], clock: Callable[[], float]) -> None:
        self.writer, self.boot, self.hosts, self.clock = writer, boot, hosts, clock
        self.slots = Slots(clock = clock)
        self.dropped: dict[str, int] = {}
        self.seen_edges: dict[str, float] = {}
        self.gaps = 0
        self.disk_slot: int | None = None
        self.offsets: dict[str, int] = {}
        self.state_path = writer.root / "state.json"
        # The faults the watcher had not taken at the last checkpoint, written beside the state at each checkpoint.
        self.faults_path = writer.root / "faults.json"
        if self.state_path.exists():
            state = json.loads(self.state_path.read_text(encoding = "utf-8"))
            self.slots.restore(state["slots"])
            self.dropped, self.seen_edges, self.gaps = state["dropped"], state["seen_edges"], state["gaps"]
            self.offsets = state["offsets"]
        if self.faults_path.exists():
            self.slots.faults = json.loads(self.faults_path.read_text(encoding = "utf-8"))
        self._replay()

    def _replay(self) -> None:
        # Counts after the last checkpoint are recovered from the durable lines, including a tail offset saved later.
        store = RequestStore(self.writer.root)
        first = dt.datetime.fromtimestamp(self.clock() - 2 * DAY, dt.timezone.utc).replace(hour = 0, minute = 0, second = 0, microsecond = 0).timestamp()
        for record, key, offset in store.tails(first, self.clock(), self.offsets):
            self.slots.note(record)
            if record.get("fault"):
                self.slots.note_fault(record)  # after the checkpoint, so not in faults.json
            self._track(record)
            self.offsets[key] = offset

    def _key(self, record: dict) -> str:
        return f"{day_of(record['t'])}/{self._stream(record)}"

    @staticmethod
    def _stream(record: dict) -> str:
        kind = record["kind"]
        if kind != "app":
            return kind
        entry = route_for(record["service"], record["method"], record["path"])
        return f"{record['service']}.{entry.record_class}"

    def _track(self, record: dict) -> None:
        if record["kind"] == "edge":
            self.seen_edges[record["request_id"]] = self.clock()
        if "boot" in record:
            self.dropped[record["boot"]] = max(self.dropped.get(record["boot"], 0), record["dropped"])
        if record["kind"] == "log" and record["event"] in ("gap", "malformed"):
            self.gaps += record.get("missing", 1)

    def _keep(self, record: dict) -> None:
        kinds = classify(record)
        functions = record_functions(record)
        if kinds and functions:
            record["failure"] = [dict(kind = kind, function = function) for kind in kinds for function in functions]
        written = self.writer.append(record, self._stream(record))
        if written is None:
            self.log("gap", missing = 1, process = self.boot)
            return
        self.slots.note(record)
        if record.get("fault"):
            self.slots.note_fault(record)
        self._track(record)
        key = self._key(record)
        self.offsets[key] = self.offsets.get(key, 0) + written

    def log(self, event: str, **fields) -> None:
        self._keep(dict(v = SCHEMA, t = round(self.clock(), 3), kind = "log", service = "requests", event = event, **fields))

    def ingest(self, datagram: bytes) -> None:
        try:
            header_bytes, body = datagram.split(b"\n", 1)
            if len(header_bytes) > 65536 or len(datagram) > MAX_DATAGRAM:
                raise ValueError("framing")
            header = json.loads(header_bytes)
            if not isinstance(header, dict) or header.get("v") != SCHEMA or header.get("kind") not in ("app", "job", "ws", "fault"):
                raise ValueError("schema")
            request_len, response_len = header["request_len"], header["response_len"]
            if (type(request_len) is not int or type(response_len) is not int or min(request_len, response_len) < 0
                    or request_len + response_len != len(body)):
                raise ValueError("lengths")
            if (header["service"] not in SERVICES or type(header["dropped"]) is not int or header["dropped"] < 0
                    or not math.isfinite(header["t"])):
                raise ValueError("metadata")
            if header["kind"] == "job":
                validate_job(header)
            elif header["kind"] == "fault":
                if (header["function"] != fault_function(header["service"], header["fault_kind"]) or not header["fault"] or type(header["place"]) is not str
                        or type(header["number"]) is not int
                        or "request_id" in header or "job_id" in header):
                    raise ValueError("fault fields")
            elif REQUEST_ID.fullmatch(header["request_id"]) is None:
                raise ValueError("request id")
            record = self._redact(header, body[:request_len], body[request_len:])
        except (ValueError, TypeError, KeyError, UnicodeError, AttributeError):
            self.log("malformed", reason = "invalid datagram")
            return
        if record is None:
            return
        previous = self.dropped.get(record["boot"], 0)
        if record["dropped"] > previous:
            self.log("gap", process = record["boot"], missing = record["dropped"] - previous)
        self._keep(record)

    def _redact(self, header: dict, request: bytes, response: bytes) -> dict | None:
        kind = header["kind"]
        common = ("v", "t", "kind", "service", "boot", "dropped") + (() if kind in ("job", "fault") else ("request_id",))
        if kind == "job":
            fields = ("job_id", "class", "event", "stage", "destination", "queue_s", "compute_s", "attempt", "worker", "error_code", "fault",
                      "message_id", "enqueued_at", "unit", "exit_status", "reason", "queue", "budget_s", "expected_s")
        elif kind == "fault":
            fields = ("fault", "fault_kind", "function", "place", "number")
        elif kind == "ws":
            fields = ("method", "path", "route", "room", "event", "seat", "protocol", "close_code", "closed_by",
                      "duration_s", "messages_in", "messages_out", "error_code", "address", "ua", "client", "via_nginx")
        else:
            fields = ("method", "path", "status", "responded", "address", "client", "ua", "via_nginx", "handler_s", "fault", "refused",
                      "refs.review", "refs.room", "refs.job", "refs.player", "refs.site",
                      "human_check.result", "human_check.kind", "human_check.zone", "human_check.offset")
        record = project(header, common + fields)
        if kind != "app":
            return record
        entry = route_for(record["service"], record["method"], record["path"])
        if not entry.logged:
            return None
        record.update(project(header, entry.facts))
        record["route"] = entry.path
        record["args_kept"] = project(header.get("args_kept", {}), entry.args)
        record["response"] = dict(bytes = header["response_bytes"])
        if not self.writer.bodies_allowed:
            record["bodies_withheld"] = True
            if self.disk_slot != slot_of(self.clock()):
                self.disk_slot = slot_of(self.clock())
                self.log("disk", free_bytes = self.writer.free_bytes(self.writer.root))
            return record
        if header.get("request_over_cap"):
            record["request"] = dict(bytes = header["request_bytes"], over_cap = True)
        elif entry.request or entry.blobs:
            record["request"] = self._body(request, entry.request + entry.blobs, entry.blobs)
        if header["response_over_cap"]:
            record["response"]["over_cap"] = True
        elif response:
            if entry.response:
                record["response"].update(self._body(response, entry.response, entry.response_blobs))
            if record["status"] is not None and record["status"] >= 400:
                try:
                    error = json.loads(response)
                except (ValueError, UnicodeError):
                    pass
                else:
                    if isinstance(error, dict) and isinstance(error.get("detail"), dict) and isinstance(error["detail"].get("code"), str):
                        record["error_code"] = error["detail"]["code"]
        return record

    def _body(self, raw: bytes, paths: tuple[str, ...], blobs: tuple[str, ...]) -> dict:
        try:
            value = json.loads(raw)
        except (ValueError, UnicodeError):
            return dict(unparsed_bytes = len(raw), sha256 = hashlib.sha256(raw).hexdigest())
        kept = project(value, paths)
        for path in blobs:
            # Blob paths are explicit top-level fields in the route table.
            if path in kept:
                kept[path] = self.writer.blob(kept[path])
        return kept

    def edge(self, raw: dict) -> None:
        raw = edge_record(raw)
        request_id = raw["request_id"]
        if REQUEST_ID.fullmatch(request_id) is None:
            self.log("malformed", reason = "invalid edge request id")
            return
        if request_id in self.seen_edges:
            return
        service = self.hosts.get(raw["host"], "unknown")
        entry = route_for(service, raw["method"], raw["path"])
        if not entry.logged:
            return
        fields = ("request_id", "host", "method", "path", "status", "address", "front", "ua", "bytes_in", "bytes_out",
                  "request_s", "upstream_s", "upstream_connect_s", "upstream_status")
        record = dict(project(raw, fields), v = SCHEMA, t = round(raw["t"], 3), kind = "edge", service = service,
                      route = entry.path, args_kept = project(raw.get("args_kept", {}), entry.args), client = client_of(raw.get("ua")))
        self._keep(record)

    def checkpoint(self) -> bool:
        # Never wait for compression on the socket reader. A later tick checkpoints once the queue has drained.
        if self.writer.queue.unfinished_tasks:
            return False
        self.writer.sync()
        self.slots.expire()
        self.seen_edges = {key: when for key, when in self.seen_edges.items() if self.clock() - when < 600}
        first_day = day_of(self.clock() - 2 * DAY)
        self.offsets = {key: offset for key, offset in self.offsets.items() if key.split("/", 1)[0] >= first_day}
        atomic_json(self.faults_path, self.slots.faults)
        atomic_json(self.state_path, dict(slots = self.slots.snapshot(), dropped = self.dropped,
                                          seen_edges = self.seen_edges, gaps = self.gaps, offsets = self.offsets))
        return True

    def taken(self, boot: str, after: int) -> None:
        """The watcher has taken everything up to `after` of the daemon `boot`. Only this process's own sequence
        numbers retire its faults: after a restart a cursor of the last process's means nothing here (a replayed tail is
        numbered anew), so nothing is retired until the watcher reads this process's."""

        if boot == self.boot:
            self.slots.retire(after)

    def read(self, after: int, boot: str) -> dict:
        """The watcher's read (`/internal/requests`): what it has taken is retired, and what is new after it sent."""

        self.taken(boot, after)
        return self.endpoint(after)

    def endpoint(self, after: int) -> dict:
        return dict(self.slots.changed(after), boot = self.boot, dropped = sum(self.dropped.values()), gaps = self.gaps,
                    bytes = [row for row in RequestStore(self.writer.root).bytes() if row["day"] == day_of(self.clock())])


class NginxTail:
    def __init__(self, path: Path, state_path: Path, *, consume: Callable[[dict], None], malformed: Callable[[], None],
                 gap: Callable[[dict], None]) -> None:
        self.path, self.state_path, self.consume, self.malformed, self.gap = path, state_path, consume, malformed, gap
        state = json.loads(state_path.read_text(encoding = "utf-8")) if state_path.exists() else dict(inode = None, offset = 0)
        self.inode, self.offset = state["inode"], state["offset"]

    def poll(self) -> int:
        read = 0
        rotations = sorted((path for path in self.path.parent.glob(self.path.name + "*")
                            if path != self.path and path.is_file() and not path.name.endswith((".gz", ".partial"))),
                           key = lambda path: (path.stat().st_mtime_ns, path.name))
        paths = rotations + ([self.path] if self.path.exists() else [])
        matches = [index for index, path in enumerate(paths) if path.stat().st_ino == self.inode]
        if self.inode is not None and not matches:
            self.gap(dict(source = "nginx", inode = self.inode, offset = self.offset))
            self.inode, self.offset = None, 0
        for path in paths[matches[0] if matches else 0:]:
            current = path.stat()
            if self.inode != current.st_ino:
                self.inode, self.offset = current.st_ino, 0
            if current.st_size < self.offset:
                self.gap(dict(source = "nginx", inode = self.inode, offset = self.offset))
                self.offset = 0
            read += self._read(path)
        return read

    def _read(self, path: Path) -> int:
        count = 0
        with path.open("rb") as source:
            source.seek(self.offset)
            while True:
                line = source.readline()
                if not line or not line.endswith(b"\n"):
                    break
                try:
                    raw = json.loads(line)
                    self.consume(raw)
                except (ValueError, KeyError, TypeError, UnicodeError):
                    self.malformed()
                self.offset = source.tell()
                count += 1
        return count

    def save(self) -> None:
        atomic_json(self.state_path, dict(inode = self.inode, offset = self.offset))


def activated_socket() -> socket.socket:
    if int(os.environ.get("LISTEN_PID", "0")) != os.getpid() or os.environ.get("LISTEN_FDS") != "1":
        raise RuntimeError("miai-requests requires one systemd datagram socket")
    inherited = socket.socket(fileno = 3)
    if inherited.family != socket.AF_UNIX or inherited.type != socket.SOCK_DGRAM:
        raise RuntimeError("miai-requests inherited the wrong socket type")
    inherited.setblocking(False)
    return inherited


async def serve_http(reader, writer, daemon: RequestLogDaemon) -> None:
    try:
        headers = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout = 5)
        method, target, _ = headers.split(b"\r\n", 1)[0].decode("ascii").split(" ")
        parsed = urlsplit(target)
        args = parse_qs(parsed.query)
        if method != "GET":
            status, data = 405, {"error": "GET required"}
        elif parsed.path == "/internal/requests":
            status, data = 200, daemon.read(int(args.get("after", ["0"])[0]), args.get("boot", [""])[0])
        elif parsed.path == "/internal/requests/compare":
            status, data = 200, daemon.slots.compare(**{
                key: float(args[key][0]) for key in ("before_start", "before_end", "after_start", "after_end")})
        else:
            status, data = 404, {"error": "No such endpoint"}
    except (ValueError, KeyError, UnicodeError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        status, data = 400, {"error": "Invalid request"}
    try:
        body = canonical(data)
        writer.write(f"HTTP/1.1 {status} Response\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode("ascii") + body)
        await writer.drain()
    finally:
        writer.close()
        await writer.wait_closed()


async def read_datagrams(loop, inherited: socket.socket, daemon: RequestLogDaemon) -> None:
    buffer = bytearray(MAX_DATAGRAM + 1)
    while True:
        received = await loop.sock_recv_into(inherited, buffer)
        daemon.ingest(bytes(memoryview(buffer)[:received]))


async def run(daemon: RequestLogDaemon, inherited: socket.socket, tail: NginxTail, *, host: str, port: int) -> None:
    loop = asyncio.get_running_loop()
    tail.poll()
    tail.save()
    daemon.writer.close_days()
    scrub_day = day_of(daemon.clock()) if daemon.writer.schedule_scrub() else None
    http = await asyncio.start_server(lambda reader, writer: serve_http(reader, writer, daemon), host, port, limit = 16384)

    async def maintenance():
        nonlocal scrub_day
        ticks = 0
        while True:
            await asyncio.sleep(1)
            tail.poll()
            tail.save()
            while not daemon.writer.reports.empty():
                report = daemon.writer.reports.get_nowait()
                if report.unknown:
                    daemon.log("malformed", reason = "unrecognised archived lines", missing = report.unknown)
            daemon.slots.expire()
            ticks += 1
            if ticks % 5 == 0:
                daemon.writer.sync()
            if ticks % 10 == 0:
                daemon.checkpoint()
            if ticks % 60 == 0:
                daemon.writer.close_days()
                if scrub_day != day_of(daemon.clock()) and daemon.writer.schedule_scrub():
                    scrub_day = day_of(daemon.clock())
            if ticks % 3600 == 0:
                over = await asyncio.to_thread(daemon.writer.over_budget)
                if over:
                    daemon.log("budget", max_bytes = daemon.writer.max_bytes)

    # A stop (systemd's SIGTERM) ends the loops and checkpoints once more, so a restart replays no tail and every fault
    # the watcher has not taken yet is in faults.json.
    loop.add_signal_handler(signal.SIGTERM, asyncio.current_task().cancel)
    try:
        async with http:
            await asyncio.gather(read_datagrams(loop, inherited, daemon), maintenance())
    except asyncio.CancelledError:
        daemon.writer.queue.join()
        daemon.checkpoint()
    finally:
        daemon.writer.close()


def main() -> None:
    parser = argparse.ArgumentParser(description = "Write the shared request log")
    parser.add_argument("--config", type = Path, required = True)
    parser.add_argument("--check-startup", action = "store_true")
    args = parser.parse_args()
    with args.config.open("rb") as source:
        config = tomllib.load(source)["requests"]
    try:
        identifiers = AddressIds.read(Path(config["address_key_file"]))
    except (RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    if args.check_startup:
        return
    import secrets

    inherited = activated_socket()
    writer = Writer(Path(config["requests_dir"]), scrub_dirs = tuple(Path(path) for path in config["scrub_dirs"]),
                    live_files = frozenset(Path(path) for path in config["live_files"]), identifiers = identifiers, max_bytes = config["max_bytes"],
                    free_floor = config["free_disk_bytes"], clock = time.time, free_bytes = disk_free_bytes)
    daemon = RequestLogDaemon(writer, boot = secrets.token_hex(16), hosts = config["hosts"], clock = time.time)
    tail = NginxTail(Path(config["nginx_log"]), writer.root / "nginx-state.json", consume = daemon.edge,
                     malformed = lambda: daemon.log("malformed", reason = "invalid edge line"),
                     gap = lambda fields: daemon.log("gap", missing = 1, **fields))
    asyncio.run(run(daemon, inherited, tail, host = "127.0.0.1", port = 8041))


if __name__ == "__main__":
    main()
