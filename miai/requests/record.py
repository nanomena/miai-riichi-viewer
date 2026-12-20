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
"""Record schema and the metadata safe to send from an application."""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
from pathlib import Path
from typing import BinaryIO, Literal, NotRequired, TypedDict, get_args

from miai.requests.fields import JOB_EVENTS, JOB_FUNCTIONS, SERVICES, Route, project

SCHEMA = 1
REQUEST_ID = re.compile(r"[0-9]{10}\.[0-9]{3}-[0-9a-f]{32}")
EST = dt.timezone(dt.timedelta(hours = -5), "EST")
LOCAL = "local"  # every request's address: the desktop serves its own computer


class Record(TypedDict):
    v: int
    t: float
    kind: str
    service: str
    address: NotRequired[str]
    address_id: NotRequired[str]


class AddressIds:
    """A process-local key, never included in records, representations or error text."""

    __slots__ = ("_key",)

    def __init__(self, key: bytes) -> None:
        if len(key) != 32:
            raise ValueError("The address identifier key must contain 32 bytes")
        self._key = key

    @classmethod
    def read(cls, path: Path) -> AddressIds:
        try:
            if path.stat().st_mode & 0o077:
                raise RuntimeError("The address identifier key must be private")
            key = path.read_bytes()
        except OSError:
            raise RuntimeError("The address identifier key is unavailable") from None
        return cls(key)

    def of(self, address: str) -> str:
        try:
            normalized = ipaddress.ip_address(address).compressed
        except ValueError:
            normalized = address
        return hmac.new(self._key, normalized.encode("utf-8"), hashlib.sha256).hexdigest()[:32]

    def replace(self, record: dict) -> dict:
        if "address" not in record:
            return record
        kept = {key: value for key, value in record.items() if key != "address"}
        kept["address_id"] = self.of(record["address"])
        return kept


JobClass = TypedDict("JobClass", {"class": str})
DeliveryStage = Literal['prepare', 'review', 'fetch', 'seat', 'riichilab', 'tenhou', 'table']
DELIVERY_STAGES = frozenset(get_args(DeliveryStage))


class JobRecord(Record, JobClass):
    event: Literal["queued", "started", "finished", "transferred", "failed", "expired", "watchdog", "worker_crash", "redelivered"]
    stage: NotRequired[DeliveryStage]
    destination: NotRequired[str]
    job_id: NotRequired[str]
    message_id: NotRequired[str]
    enqueued_at: NotRequired[float]
    attempt: NotRequired[int]
    queue_s: NotRequired[float]
    compute_s: NotRequired[float]
    worker: NotRequired[str]
    unit: NotRequired[str]
    exit_status: NotRequired[str]
    reason: NotRequired[str]
    queue: NotRequired[str]
    budget_s: NotRequired[float]
    expected_s: NotRequired[float]
    error_code: NotRequired[str]
    fault: NotRequired[str]


def validate_job(record: dict) -> None:
    """Validate the event variants once, including records emitted outside a worker."""

    if record["service"] not in SERVICES or record["class"] not in JOB_FUNCTIONS or record["event"] not in JOB_EVENTS:
        raise ValueError("Unknown job service, class or event")
    if "request_id" in record:
        raise ValueError("A job is identified by job_id, without a request id")
    if 'stage' in record and (type(record['stage']) is not str or record['stage'] not in DELIVERY_STAGES):
        raise ValueError('Unknown delivery stage')
    if record['event'] == 'transferred':
        if not isinstance(record.get('destination'), str) or not record['destination']:
            raise ValueError('A transfer needs its destination queue')
    elif 'destination' in record:
        raise ValueError('Only a transfer names a destination queue')
    if record["event"] == "worker_crash":
        if "worker" in record or "job_id" in record or not record.get("unit") or not record.get("exit_status"):
            raise ValueError("A worker crash names its unit and exit status, without a job id, request id or worker")
        return
    if not isinstance(record.get("job_id"), str) or not record["job_id"]:
        raise ValueError("A job event needs its job id")
    if not record.get('worker'):
        raise ValueError('A worker event needs its worker.')
    if record['event'] == 'redelivered' and (type(record.get('attempt')) is not int or record['attempt'] <= 0 or not record.get('message_id')):
        raise ValueError('Redelivery needs a positive count and message id.')
    if record['event'] == 'watchdog':
        if (any(type(record.get(key)) not in (int, float) or not math.isfinite(record[key]) or record[key] < 0
                       for key in ('budget_s', 'expected_s', 'compute_s'))):
            raise ValueError('A watchdog attempt needs finite nonnegative timings.')


def build_job_record(*, service: str, job_class: str, event: str, now: float, worker: str | None = None,
                     job_id: str | None = None, message_id: str | None = None,
                     enqueued_at: float | None = None, attempt: int | None = None, queue_s: float | None = None,
                     compute_s: float | None = None, fault: str | None = None, error_code: str | None = None,
                     unit: str | None = None, exit_status: str | None = None, reason: str | None = None,
                     queue: str | None = None, budget_s: float | None = None, expected_s: float | None = None,
                     stage: str | None = None, destination: str | None = None) -> JobRecord:
    record = dict(v = SCHEMA, t = round(now, 3), kind = "job", service = service, **{"class": job_class}, event = event)
    fields = dict(worker = worker, job_id = job_id, message_id = message_id,
                  enqueued_at = enqueued_at, attempt = attempt, queue_s = queue_s, compute_s = compute_s, fault = fault,
                  error_code = error_code, unit = unit, exit_status = exit_status, reason = reason, queue = queue, budget_s = budget_s, expected_s = expected_s,
                  stage = stage, destination = destination)
    record.update({key: value for key, value in fields.items() if value is not None})
    validate_job(record)
    return record


def canonical(value: object) -> bytes:
    return json.dumps(value, ensure_ascii = False, sort_keys = True, separators = (",", ":"), allow_nan = False).encode("utf-8")


def private_output(path: Path) -> BinaryIO:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    if os.name != "nt":
        os.fchmod(descriptor, 0o600)
    return os.fdopen(descriptor, "wb")


def atomic_json(path: Path, data: dict) -> None:
    partial = path.with_name(path.name + ".partial")
    with private_output(partial) as out:
        out.write(canonical(data))
        out.flush()
        os.fsync(out.fileno())
    partial.replace(path)


def build_app_record(*, service: str, entry: Route, path: str, headers: dict[str, str], request_id: str,
                     via_nginx: bool, status: int | None, now: float, handler_s: float, facts: dict,
                     args_kept: dict) -> dict:
    record = dict(v = SCHEMA, t = round(now, 3), kind = "app", request_id = request_id, service = service,
                  route = entry.path, method = entry.method, path = path, status = status, address = LOCAL,
                  ua = headers.get("user-agent", ""), via_nginx = via_nginx, responded = status is not None,
                  handler_s = round(handler_s, 6), args_kept = args_kept)
    for key in ("fault", "refused"):
        if key in facts:
            record[key] = facts[key]
    record.update(project(facts, entry.facts))
    refs = facts.get("refs")
    if isinstance(refs, dict):
        record["refs"] = {key: refs[key] for key in ("review", "room", "job", "player", "site") if key in refs}
    return record


def display_times(t: float) -> dict[str, str]:
    instant = dt.datetime.fromtimestamp(t, dt.timezone.utc)
    return dict(utc = instant.isoformat(timespec = "milliseconds"), est = instant.astimezone(EST).isoformat(timespec = "milliseconds"))
