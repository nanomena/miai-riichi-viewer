# Build Miai Riichi Viewer on Linux

The desktop app runs a local server and uses [Mikiri](https://github.com/nanomena/mikiri) for inference and game events. You can build and test both projects without model weights.

## Build and test

Use Python 3.12, Node.js 22, CMake 3.16 or later, a C++17 compiler and Xvfb.
Start in the Viewer repository. CMake expects the Mikiri source in a sibling directory named `mikiri`.

```sh
git clone --branch v2613 https://github.com/nanomena/mikiri.git ../mikiri
```

Run the following commands from the Viewer directory.

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --target viewer_native
cmake --install build --prefix .
python -m pytest -q miai/riichi/tests
npm ci
python scripts/riichi_table_sounds.py
npm run build
node node_modules/electron/install.js
ELECTRON="$PWD/node_modules/electron/dist/electron" PYTHONPATH="$PWD" \
  xvfb-run -a -s '-screen 0 1920x1080x24' \
    node --test --test-concurrency=1 miai/riichi/local/tests/*.test.mjs
```

The website plays the same sounds from the MP3 files in `miai/riichi/frontend/src/sounds/compressed`: every take of a discard, a draw and a deal, and the first of each other sound. After changing the renderer, encode each of them again from its WAV.

```sh
ffmpeg -i discard-0.wav -codec:a libmp3lame -b:a 64k -map_metadata -1 -id3v2_version 0 discard-0.mp3
```

The browser keeps completed analyses, including each comparison, in IndexedDB under the review ID and page protocol.
A live table keeps only the last server view for the browser's seat. Reloading can show it while reconnecting, with play disabled until the server answers.
The desktop app reads its local library and table service directly. The portable profile test reopens the browser stores across process restarts.
Clearing site data removes these copies and the browser's seats.

The tests exercise local play, resume, editing, review, simulation and take-over with constructed model outputs. They use the native rule and projection libraries. The tests run without an account or a message broker.

After changing a page route or socket declaration, regenerate the desktop contract from the assembled app and then run the test again to check the generated files.

```sh
MIAI_UPDATE_CONTRACTS=1 python -m pytest -q miai/riichi/tests/test_local_viewer.py::test_desktop_contract
python -m pytest -q miai/riichi/tests/test_local_viewer.py::test_desktop_contract
```

The window drag test needs room to move the 1280-pixel-wide window. The Xvfb command above provides a 1920×1080 display. On Ubuntu 24.04, the CI runner uses an AppArmor profile for the Electron and portable test executables so Chromium can create its sandbox with user namespaces.

The [Linux viewer check](.github/workflows/ci.yml) runs these steps on each pull request and on pushes to `main`. Add desktop tests as `miai/riichi/local/tests/*.test.mjs`. The suite runs one file at a time under Xvfb so tests can reuse local ports.

## Running with models

Mikiri release numbers start at the release month in `YYMM` form. If a number is taken, increment it until a free number is found. Both table sizes and H share that number. A game record can also identify a model set by its six-digit release date.

Use a separate data directory for game records, settings, logs and models. Obtain the three-player model, the standard four-player model and the separate four-player H model from the distributor, together with their SHA-256 digests and the model release label (for example, `2613`). Use the filenames listed in [the model configuration](miai/deploy.toml). With those values set in the shell, run the installation command once for a new data directory.

```sh
python -m miai.riichi.local.packages --data "$DATA" --source "$MODELS" \
  --sha256-3p "$SHA3" --sha256-4p "$SHA4" --sha256-4h "$SHA4H" --version "$RELEASE"
npm start -- --python="$(command -v python)" --data="$DATA" --port=8030
```

For later starts repeat only the last command with the same data directory and port.

## Check a packaged runtime

Create a clean Python environment for each target platform from the release's `requirements.txt`. Use its interpreter to import `miai.riichi.local.__main__` and run the viewer without a network connection. Verify that the library, local play and reviews still work. Check that the environment contains the HTTP client, its certificate bundle and the challenge client.

The local runner keeps pending operations in SQLite. Reopen a disposable profile with an unfinished operation from the previous release and verify that it finishes with the same receipt. Run the link tests with a mock HTTP transport before testing an online import.

## Desktop startup

After acquiring the profile lock, Electron starts Python. The child reports its reserved port before importing the game. Electron uses that route to keep the installed origin, serves the built entry and assets from disk and shows the window once the home page has rendered. The player can type, switch tabs and open the import dialog while the engine starts. The model list fills in without reloading the page.

Python checks every package before loading the distinct models in parallel. Bots using the same package share one handle. The review pool runs the three-player and four-player first hands concurrently. Both reviews, seat and table warm-up, and listener startup must finish before Python sends the readiness byte. HTTP requests to the service and reads of the model catalog and game library wait for this signal. The settings bridge reads the installed version from the same release file as Python. Closing the window during warm-up still requests shutdown through the private pipe.

To measure a build, use a separate test profile. Time a fresh profile and a reopen separately, keeping the same runtime, frontend and models for both builds. Record elapsed time from process launch to the private readiness message, visible home page and a successful interaction, such as opening the import dialog. Check that closing the last window releases the listener. Test a failed digest in a disposable copy and confirm that the error dialog appears. The fixture-based tests above exercise the lifecycle without measuring real model startup.

### Testing Mahjong Soul imports

The desktop shell confirms a read only after the form accepts the game and its seat.
If you exercise the loopback server directly, keep the `X-Miai-Local-Delivery`
header from a successful Mahjong Soul response to `POST /api/logs`. Send that
header to `POST /desktop/received` on the same local server after accepting
the result. Without confirmation, reopening the same share resumes the pending
read. Closing a window, cancelling a read or losing the response must leave it
available for retry. Test both a named seat and a share with no seat.

## Local diagnostics

The desktop writes request timings, route templates, socket activity, job events and fault identifiers to daily files under `logs/requests` in the user data directory. Game links, game records and authentication headers do not enter these files. The local Action API keeps a digest of each player key and the fields needed to compare an answer with the next play. It skips those fields when free space falls below `requests.free_disk_bytes`. The writer stops appending at `requests.max_bytes`. Updates leave existing files in place.

## Portable builds

After building the frontend and native libraries, set `RESOURCES` to the target Electron distribution's resources directory and `TAG` to the release version. Start with a fresh copy of Electron. Run these commands from the Viewer checkout for each platform.

```sh
node scripts/stage_desktop.mjs "$TAG" "$RESOURCES"
cmake --install build --prefix "$RESOURCES/app"
```

The staging script creates `resources/app/` with the runtime sources, built page, data files and tagged package manifest. It also installs the public update key. CMake adds the native libraries and bindings. Place the installed `models/` directory under `resources/app/` next to `miai/`. Game records, settings and logs stay in the user data directory across upgrades.

Install the [clean target environment](#check-a-packaged-runtime) under `resources/python/`. The desktop imports `altcha` and `httpx` during startup, including offline launches. Test the packaged interpreter with a separate offline profile before publishing. The Electron port test uses the same staging script with a fixture server and does not verify the bundled Python dependencies.

The portable app asks the OS for a free loopback port on every launch. Python sends the bound port as two bytes over the private pipe before it starts listening. It sends a separate `R` once the listener is ready. Before the `ready` event, Electron sets Chromium’s `host-rules` switch to route connections for `127.0.0.1:17867` to that listener. The windows keep the 0.90 and 0.91 origin for navigation, saved seats, preferences and sound packs. Source builds still use the requested `--port` directly.

The Linux port test needs `127.0.0.1:17867` free to seed a temporary profile. It then occupies that port and checks HTTP and WebSocket traffic across two portable launches. Run it again when changing Electron or the startup sequence.

## Publishing desktop updates

Ship the latest model weights with each Windows and Linux release. The application and its bundled models share one signed archive per platform. Opening Settings checks the signed `updates.json` asset of the [latest stable GitHub release](https://github.com/nanomena/miai-riichi-viewer/releases/latest). Select **Download** to get the available release. Automatic downloads are off by default. Enable **Download updates automatically** to download an available release and check for new releases at startup. Existing download preferences carry over. The app verifies the archive size and SHA-256 before unpacking. A finished download installs when the last window closes and the local server exits.

Keep the application in its own writable directory. The old program remains in a sibling `.miai-*` directory after the swap. If needed, close the app and restore the previous program from that directory. User data stays separate.

For Windows also build the installer helper into the Windows resources directory.

```sh
x86_64-w64-mingw32-gcc -std=c11 -Os -Wall -Wextra -Werror -municode -static -s \
  -Wl,--no-insert-timestamp miai/riichi/local/update_windows.c -o "$RESOURCES/miai-update.exe"
```

Both archives contain a single top-level `Miai Riichi Viewer` directory. Name the files `Miai-Riichi-Viewer-$TAG-win-x64.zip` and `Miai-Riichi-Viewer-$TAG-linux-x64.tar.gz`. Sign the final bytes with the Ed25519 key corresponding to the bundled public key. Keep the private key outside the build and source directories.

```sh
node scripts/sign_updates.mjs "$TAG" "$RELEASE_DIR" < "$SIGNING_KEY"
```

[Check the release notes](#github-release-notes) and upload both archives and `updates.json` before making the release Latest. Check the packaged Settings page on both platforms. Test a current install and an older build through download, exit, and reopening. Source builds have no automatic update channel.

On Windows, extract both packages as the same standard user on an interactive desktop. Launch the executable with no arguments, open Settings, close all windows and reopen it with the same profile. A service session has no visible desktop, and running elevated can leave the profile owned by Administrators. Keep hardware acceleration at its default for this check.

For the first upgrade from 0.90, close the old app and open the freshly extracted 0.91 copy. Confirm that the existing library and settings are available. The 0.90 release has no update channel.

### GitHub release notes

1. Compare the previous release tag with the commit being packaged. Use
   `git log --first-parent --oneline "$PREVIOUS_TAG..$RELEASE_COMMIT"` to find
   the merged pull requests for each change players will see.
2. In **What's new**, describe each change in player terms. End each bullet with
   a linked PR number. When several PRs shipped one change, group their links
   in the same parentheses, as in [0.92](https://github.com/nanomena/miai-riichi-viewer/releases/tag/0.92.build261217).
3. Preview the draft and check that each link opens the PR that shipped the
   change. Keep upgrade instructions, downloads and licenses in their own sections.

Example Markdown for a single change

```markdown
- Switching between scores and point differences keeps the board visible. ([#3](https://github.com/nanomena/miai-riichi-viewer/pull/3))
```

## Source layout

- `riichi_runtime/` contains the game, rule tables and memory-backed seats. See `riichi_runtime/mahjax/NOTICE` and the accompanying license and source manifest.
- `miai/riichi/local/` owns the desktop process and the local HTTP server.
- `miai/riichi/frontend/` and `miai/ui/` contain the page and its shared components. Font and tile attributions accompany those files.
- `runtime.lock` and `viewer.revision` identify the source snapshots. Each is the first 40 hexadecimal digits of a SHA-256 digest of file paths and contents.

The shared page routes live in `miai/riichi/frontend/src/ViewerApp.tsx`. Hosts supply their own entry pages. The room, analysis and recorded game endpoints are installed from `room_routes.py`, `analysis_routes.py` and `review_logs.py`. A host supplies its link reader when installing analysis routes.
