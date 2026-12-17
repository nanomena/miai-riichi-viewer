# Build Miai Riichi Viewer on Linux

The desktop app runs a local server and uses [Mikiri](https://github.com/nanomena/mikiri) for inference and game events. You can build and test both projects without model weights.

## Build and test

Use Python 3.12, Node.js 22, CMake 3.16 or later, a C++17 compiler and Xvfb.
Start in the Viewer repository. CMake expects the Mikiri source in a sibling directory named `mikiri`.

```sh
git clone --branch v2612 https://github.com/nanomena/mikiri.git ../mikiri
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
ELECTRON="$PWD/node_modules/electron/dist/electron" PYTHONPATH="$PWD" xvfb-run -a node --test --test-concurrency=1 miai/riichi/local/tests/*.test.mjs
```

The tests exercise local play, resume, editing, review, simulation and take-over with constructed model outputs. They use the native rule and projection libraries. The tests run without an account or a message broker.

## Running with models

Use a separate data directory for game records, settings, logs and models. Obtain the three-player model, the standard four-player model and the separate four-player H model from the distributor, together with their SHA-256 digests and the model release label (for example, `2612`). Use the filenames listed in [the model configuration](miai/deploy.toml). With those values set in the shell, run the installation command once for a new data directory.

```sh
python -m miai.riichi.local.packages --data "$DATA" --source "$MODELS" \
  --sha256-3p "$SHA3" --sha256-4p "$SHA4" --sha256-4h "$SHA4H" --version "$RELEASE"
npm start -- --python="$(command -v python)" --data="$DATA" --port=8030
```

For later starts repeat only the last command with the same data directory and port.

## Desktop startup

After it acquires the profile lock, Electron starts Python and prepares a hidden window concurrently. Python checks every package before loading the distinct models in parallel. Bots using the same package share one handle. The review pool runs the three-player and four-player first hands concurrently. Both reviews, seat and table warm-up, and listener startup must finish before Python announces the address. Electron then loads the page from that address and waits for both page load and the first paint before showing the window.

To measure a build, use a separate test profile. Time a fresh profile and a reopen separately, keeping the same runtime, frontend and models for both builds. Record elapsed time from process launch to the private readiness message, visible home page and a successful interaction, such as opening the import dialog. Check that closing the last window releases the listener. Test a failed digest in a disposable copy and confirm that the error dialog appears. The fixture-based tests above exercise the lifecycle without measuring real model startup.

## Portable builds

The same Electron entry point starts both builds. In a portable build, place the installed `models/` directory under `resources/app/` next to `miai/`, and the Python environment under `resources/python/`. Keep the generated frontend in `miai/riichi/frontend/dist/`. The app reads the bundled models directly. Game records, settings and logs stay in the user data directory across upgrades. No source patch is needed.

## Publishing desktop updates

The Windows and Linux builds update the application and its three bundled models together. Settings checks the signed `updates.json` asset of the [latest stable GitHub release](https://github.com/nanomena/miai-riichi-viewer/releases/latest). After confirmation the app downloads the archive for that exact tag and platform. It verifies the size and SHA-256 before unpacking. A finished download installs when the last window closes and the local server exits. Automatic checks and downloads on launch are opt-in.

Keep the application in its own writable directory. The old program remains in a sibling `.miai-*` directory after the swap. If needed, close the app and restore the previous program from that directory. User data stays separate.

For a release, set the packaged `package.json` version to the tag, for example `0.91.build261217`. Copy `scripts/updates.pem` to `resources/updates.pem` in both builds. For Windows also build the installer helper into the Windows resources directory.

```sh
x86_64-w64-mingw32-gcc -std=c11 -Os -Wall -Wextra -Werror -municode -static -s \
  -Wl,--no-insert-timestamp miai/riichi/local/update_windows.c -o "$RESOURCES/miai-update.exe"
```

Both archives contain a single top-level `Miai Riichi Viewer` directory. Name the files `Miai-Riichi-Viewer-$TAG-win-x64.zip` and `Miai-Riichi-Viewer-$TAG-linux-x64.tar.gz`. Sign the final bytes with the Ed25519 key corresponding to the bundled public key. Keep the private key outside the build and source directories.

```sh
node scripts/sign_updates.mjs "$TAG" "$RELEASE_DIR" < "$SIGNING_KEY"
```

Upload both archives and `updates.json` together before making the release Latest. Check the packaged Settings page on both platforms. Test a current install and an older build through download, exit, and reopening. Source builds have no automatic update channel.

On Windows, extract both packages as the same standard user on an interactive desktop. Launch the executable with no arguments, open Settings, close all windows and reopen it with the same profile. A service session has no visible desktop, and running elevated can leave the profile owned by Administrators. Keep hardware acceleration at its default for this check.

For the first upgrade from 0.90, close the old app and open the freshly extracted 0.91 copy. Confirm that the existing library and settings are available. The 0.90 release has no update channel.

## Source layout

- `riichi_runtime/` contains the game, rule tables and memory-backed seats. See `riichi_runtime/mahjax/NOTICE` and the accompanying license and source manifest.
- `miai/riichi/local/` owns the desktop process and the local HTTP server.
- `miai/riichi/frontend/` and `miai/ui/` contain the page and its shared components. Font and tile attributions accompany those files.
- `runtime.lock` and `viewer.revision` identify the source snapshots. Each is the first 40 hexadecimal digits of a SHA-256 digest of file paths and contents.

The shared page routes live in `miai/riichi/frontend/src/ViewerApp.tsx`. Hosts supply their own entry pages. The room, analysis and recorded game endpoints are installed from `room_routes.py`, `analysis_routes.py` and `review_logs.py`. A host supplies its link reader when installing analysis routes.
