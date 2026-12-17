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
"""Prepare durable admission facts without loading an inference session."""

from __future__ import annotations

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import json
from pathlib import Path
import statistics
import time
from typing import Literal

from miai.riichi.messages import REVIEW_QUEUES
from miai.riichi.model_packages import bind_packages, library_path, package_paths, packages
from miai.riichi.review_store import index_entry
from miai.riichi.review_requests import EDITED, PACE, PACE_RUNS, SIMULATION
from miai.server.broker.jobs import JobTable


def prepare_descriptor(topology) -> dict:
    """The current tracker contract and declared callbacks, with no model import."""

    from miai.riichi.artifact_contract import contract_fields, frame_contracts, pool_identity

    contracts = frame_contracts()
    identity = pool_identity({str(players): contract.digest for players, contract in contracts.items()})
    pool = topology.pools['prepare']
    return dict(identity = identity, state = dict(contract_fields(contracts),
        queues = {queue: dict(prefetch = pool.prefetch, slots = pool.slots) for queue in pool.queues}))


def review_paces(directory: Path) -> list[float]:
    """The last timed reviews; simulations and edited positions have another cost."""

    index = directory / 'index.jsonl'
    paces: deque[float] = deque(maxlen = PACE_RUNS)
    if index.exists():
        with index.open() as stream:
            for line in stream:
                row = index_entry(line)
                if row['source'] in (SIMULATION, EDITED) or row['seconds'] is None or row['seconds'] == 0:
                    continue
                if row['events'] <= 0 or row['seconds'] < 0:
                    raise ValueError('A timed review needs positive events and seconds.')
                paces.append(row['seconds'] / row['events'])
    return list(paces) if paces else [PACE]


def load_models(config: dict, stack: ExitStack, *, with_outcome: bool | Literal["available"]) -> dict:
    """Load each configured model once, even when several bots use it."""
    from riichi_runtime.game.mikiri_model import MikiriModel
    from mikiri import MikiriLibrary

    library = MikiriLibrary(library_path(config))

    def load(path: Path, owner: ExitStack) -> MikiriModel:
        model = MikiriModel.load(path, library = library, with_outcome = with_outcome)
        owner.callback(model.close)
        return model

    # Each load owns its cleanup list. Join every worker before the outer stack
    # can close any handles, including when another package fails to load.
    with ThreadPoolExecutor() as loader:
        pending = {key: loader.submit(load, path, stack.enter_context(ExitStack()))
                   for key, path in package_paths(config).items()}
        loaded = {key: future.result() for key, future in pending.items()}
    return bind_packages(config, loaded)


def model_hashes(models: dict) -> dict[str, dict[str, str]]:
    """Only the package and settings of the selected bot affect its results."""
    import mikiri
    from miai.riichi.artifact_contract import pool_identity

    catalog = json.loads(Path(mikiri.__file__).with_name("mikiri.json").read_bytes())
    groups: dict[str, dict[str, str]] = {}
    for (players, bot), model in models.items():
        size = str(players)
        groups.setdefault(size, {})[bot] = pool_identity(dict(
            players = players, bot = bot, package = model.identity.artifact_sha256, settings = catalog[size][bot]))
    return groups


def revisions_after(current: dict | None, hashes: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    """Never reuse a link that a subsequent generation could have fulfilled."""
    from miai.riichi.artifact_contract import pool_identity

    if current is None:
        return hashes
    state = current["state"]
    revisions = {}
    for size, bots in hashes.items():
        revisions[size] = {}
        for bot, digest in bots.items():
            if size not in state["hashes"] or bot not in state["hashes"][size]:
                revision = pool_identity(dict(catalog = current["identity"], digest = digest))
            else:
                revision = state["models"][size][bot]
                if state["hashes"][size][bot] != digest:
                    revision = pool_identity(dict(previous = revision, digest = digest))
            revisions[size][bot] = revision
    return revisions


def stage_models(jobs: JobTable, hashes: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    """Record weights before consumption, even if the rollout never publishes."""
    from miai.riichi.artifact_contract import pool_identity

    from miai.server.file_io import file_lock

    with jobs.path.with_name(jobs.path.name + ".analysis.lock").open("ab") as lock:
        file_lock(lock.fileno())
        models = revisions_after(jobs.pool_descriptor("analysis-candidate"), hashes)
        jobs.register_pool("analysis-candidate", "catalog", pool_identity(models), started_at = time.time(),
                           state = dict(models = models, hashes = hashes, queues = {}))
        return models


def publish_models(jobs: JobTable, hashes: dict[str, dict[str, str]]) -> None:
    """Commit all analysis routes together after the previous consumers retire."""
    from miai.riichi.artifact_contract import pool_identity

    models = stage_models(jobs, hashes)
    queues = [*REVIEW_QUEUES, "riichi.prepared.edit.v4"]
    jobs.register_pool("analysis", "catalog", pool_identity(models), started_at = time.time(),
                       state = dict(models = models, queues = dict.fromkeys(queues, {})))


def model_descriptor(config: dict, queues: dict) -> dict:
    from miai.riichi.artifact_contract import contract_fields, frame_contracts, pool_identity

    hashes = model_hashes(packages(config))
    identity = pool_identity(hashes)
    return dict(identity = identity, state = dict(contract_fields(frame_contracts()), models = hashes,
        queues = {queue: dict(fields, model = identity) for queue, fields in queues.items()}))


def review_descriptor(config: dict) -> dict:
    pace = statistics.median(review_paces(Path(config['review_dir'])))
    return model_descriptor(config, {queue: dict(pace = pace) for queue in REVIEW_QUEUES})


def edit_descriptor(config: dict) -> dict:
    from riichi_runtime.game.mjai_history import OwnDraws

    return model_descriptor(config, {'riichi.prepared.edit.v4': dict(history_belief = OwnDraws.name)})
