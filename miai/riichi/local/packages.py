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
"""Install the matched Mikiri models from private local files into a fresh directory."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import tomllib

from miai.riichi.model_packages import packages
from miai.riichi.table_commands import table_bots
from miai.server.revision import ROOT
from riichi_runtime.native_files import MIKIRI


def settings(data: Path, model_dir: Path, version: str) -> dict:
    with (ROOT / 'miai/deploy.toml').open('rb') as stream:
        source = tomllib.load(stream)['riichi']
    # Only the public link service origin, no host paths, credentials, accounts or relay.
    shared = ('hosted_origin', 'bot_backend', 'seat_dir_mb', 'cache_seats',
              'internal_reserve_seats', 'review_keep_days', 'idle_ttl_seconds', 'table_min_available_mb')
    models = source["mikiri_models"]
    bots = source["mikiri_bots"]
    library = data / 'library'
    logs = data / 'logs'
    return dict({key: source[key] for key in shared},
                mikiri_library = MIKIRI, mikiri_models = models, mikiri_bots = bots, bot_version = version, checkpoint = model_dir,
                comparisons = data / 'comparisons.json', database = library / 'riichi.sqlite',
                review_dir = library / 'reviews',
                table_dir = library / 'tables', game_log_dir = library / 'games', seat_dir = library / 'seats',
                faults_dir = logs / 'faults', requests_dir = logs / 'requests')


def verify(config: dict, expected: dict[str, str]) -> None:
    root = Path(config['checkpoint'])
    for players, filename in config['mikiri_models'].items():
        with (root / filename).open('rb') as stream:
            actual = hashlib.file_digest(stream, 'sha256').hexdigest()
        if actual != expected[players]:
            raise ValueError(f'Wrong digest for {filename}.')
    packages(config)


def installed(data: Path, root: Path) -> dict:
    config = settings(data, root, (root / 'release.txt').read_text(encoding = 'utf-8'))
    verify(config, json.loads((root / 'sha256.json').read_text()))
    return config


def install(data: Path, source: Path, expected: dict[str, str], version: str) -> None:
    config = settings(data, data / 'models', version)
    table_bots(config)  # Use the same bot identity contract as the viewer before publishing the set.
    data.mkdir(parents = True, exist_ok = True)
    with TemporaryDirectory(dir = data) as staging:
        root = Path(staging)
        for filename in config['mikiri_models'].values():
            shutil.copyfile(source / filename, root / filename)
        verify(dict(config, checkpoint = root), expected)
        (root / 'sha256.json').write_text(json.dumps(expected, sort_keys = True))
        (root / 'release.txt').write_text(version, encoding = 'utf-8')
        root.rename(config['checkpoint'])


def main() -> None:
    parser = argparse.ArgumentParser(description = __doc__)
    parser.add_argument('--data', type = Path, required = True)
    parser.add_argument('--source', type = Path, required = True)
    parser.add_argument('--sha256-3p', required = True)
    parser.add_argument('--sha256-4p', required = True)
    parser.add_argument('--sha256-4h', required = True)
    parser.add_argument('--version', required = True)
    args = parser.parse_args()
    install(args.data, args.source, {'3': args.sha256_3p, '4': args.sha256_4p, '4H': args.sha256_4h}, args.version)


if __name__ == '__main__':
    main()
