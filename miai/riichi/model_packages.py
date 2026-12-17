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
"""Locate the engine and inspect package metadata without loading model weights."""

from collections.abc import Iterator
from pathlib import Path


def library_path(config: dict) -> Path:
    import mikiri

    return Path(mikiri.__file__).parent / config['mikiri_library']


def bindings(config: dict) -> Iterator[tuple[tuple[int, str], str]]:
    """One routing table for metadata, reviews and playing seats."""
    for size, bots in config["mikiri_bots"].items():
        for bot, key in bots.items():
            yield (int(size), bot), key


def package_paths(config: dict) -> dict[str, Path]:
    """Distinct packages in first-use order, even when several bots share one."""
    root = Path(config["checkpoint"])
    return {key: root / config["mikiri_models"][key] for _, key in bindings(config)}


def bind_packages(config: dict, loaded: dict) -> dict:
    from riichi_runtime.game.table_rules import TABLES

    models = {}
    for route, key in bindings(config):
        players, _ = route
        model = loaded[key]
        if model.players != players or model.identity.encoding != TABLES[players].encoding:
            raise ValueError(f'Expected a {players}-player Mikiri model for {TABLES[players].encoding}.')
        models[route] = model
    return models


def packages(config: dict) -> dict:
    from riichi_runtime.game.mikiri_descriptor import describe_mikiri_package

    return bind_packages(config, {key: describe_mikiri_package(path) for key, path in package_paths(config).items()})


def warmup_routes(models: dict) -> list[tuple[int, str]]:
    """Exercise each distinct native handle exactly once."""
    routes = {}
    for route, model in models.items():
        routes.setdefault(id(model), route)
    return list(routes.values())
