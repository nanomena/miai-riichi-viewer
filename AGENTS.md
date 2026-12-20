# Miai Riichi Viewer

## Impeccable review for visible changes

Use [Impeccable](https://github.com/pbakaus/impeccable) for every change a player
can see. Viewer is an Operate surface. Preserve the existing design and the
player's place in the task. Keep the review focused on the changed interaction.

### Set up from a clean checkout

Run shell commands from the repository root. The skill, design hook and detector
are external tools. Viewer does not ship them or install them with `npm ci`.
Use Node.js 22 and npm. This example installs the skill and hook for Codex.
For Claude Code, replace `codex` with `claude`. In the context command, use the
file you are editing so Impeccable selects the right workspace.

```sh
npx impeccable@4.13.11 install -y --providers=codex --scope=project
npx impeccable@4.13.11 context --target miai/riichi/frontend/src/Viewer.tsx
```

Reload the agent. In Codex, review and approve the project hook in `/hooks`.
Keep local tool files and reports out of the change. You can run the source
checks below with `npx` even without an agent or an active hook.

### Design and check the change

1. Inspect the current window, the controls beside the target and their source.
   Load `SKILL.md` from `.agents/skills/impeccable/` (Claude Code uses
   `.claude/skills/impeccable/`). Read `reference/craft-floor.md` before editing
   and the relevant reference in that directory, such as `layout.md` for
   structure, `clarify.md` for copy or `harden.md` for loading, errors and overflow.
2. Address hook findings as you edit. Before committing, run
   `npx impeccable@4.13.11 detect --changed`. For committed work, pass the
   changed UI paths explicitly, for example
   `npx impeccable@4.13.11 detect miai/riichi/frontend/src/Viewer.tsx`.
   These source checks work without models. They cannot measure rendered layout.
3. Rebuild with `npm run build` and scan the running Electron window as below.
   Exit code 2 indicates findings. Exit code 1 means a scan failed. Resolve
   findings against Viewer's design system, which takes precedence over
   generic suggestions.
4. In the agent, run `$impeccable critique the import dialog`, substituting the
   changed surface and supplying the rendered evidence. Fix the highest-priority
   issue in scope, then run `$impeccable polish the import dialog` on the same
   target. Claude Code uses `/impeccable` in place of `$impeccable`. Rebuild,
   rescan and repeat the interaction after fixes.

### Inspect the real window

Follow [Build and test](BUILDING.md#build-and-test), then prepare the models
as described in [Running with models](BUILDING.md#running-with-models).
Use an isolated test data directory. Model weights are distributed separately.
With the virtual environment active and `DATA` set to that directory, launch a
local test instance with Electron's DevTools port enabled.

```sh
npm start -- --python="$(command -v python)" --data="$DATA" --port=8030 --remote-debugging-port=9222
```

Open the changed state. In a second terminal run
`npx impeccable@4.13.11 detect --cdp 9222`. With several windows open, select
one by URL or title, for example `--target /settings`. Close the test instance
when finished. A browser visiting port 8030 lacks the preload bridge that
provides desktop features such as Settings and Library.

## Design and acceptance

- Reuse the shells, controls and styles in [@miai/ui](miai/ui/) and
  [chrome.css](miai/ui/chrome.css). Read [tokens.css](miai/ui/tokens.css)
  before styling. Use shared font stacks, paired type sizes and weights, page
  spacing and semantic colors in both themes. Use `--live` for pending work,
  `--done` for completed work and `--button` for buttons. Keep Riichi layout
  in `miai/riichi/frontend/src/`.
- Update all four languages together in the relevant string table. Follow
  [i18n](miai/riichi/frontend/src/i18n/) and `useStrings`. Name the action once.
  Tell players what failed and how to recover.
- At a fixed layout, the same button must keep its width, height and alignment
  across languages and before, during and after loading. Size peer actions with
  equal grid columns. Reserve space for the widest rendered label across all
  languages and states, including icons and padding. Keep the shared control
  height. Labels must fit without clipping, wrapping or moving neighbors.
- In Electron, check English (`en`), Simplified Chinese (`zh-Hans`), Traditional
  Chinese (`zh-Hant`) and Japanese (`ja`) at normal and narrow window widths in
  day and night themes. At each size, wait for fonts to load and compare
  `getBoundingClientRect()` for the button and its neighbors across languages
  and states. Exercise keyboard focus, disabled, empty, success, error and retry states
  where applicable. Keep rows and values in place as data arrives.

## Engineering and verification

- Reproduce the problem, fix its cause and add a deterministic regression case.
  Reuse the existing implementation and update its callers together.
- Keep native file selection in Electron's main process. Expose desktop
  actions through [preload.cjs](miai/riichi/local/preload.cjs) and the typed
  [DesktopBridge](miai/riichi/frontend/src/desktop.ts). Preserve sandboxing and
  context isolation. Use [GameLogs](miai/riichi/game_logs.py) for stored games
  and the existing review reader for Tenhou logs. Preserve the original record.
- Follow [Build and test](BUILDING.md#build-and-test) in order. The
  [Linux viewer job](.github/workflows/ci.yml) pins the sibling Mikiri source,
  builds the native libraries, runs Python tests, generates sounds, builds the
  frontend and runs Electron tests serially under Xvfb. These tests need no
  model weights. Electron loads the built home page against a fixture service,
  so passing CI alone cannot establish that the installed engines work.
- Verify the changed interaction end to end. Reopen the same test profile after
  restart for persistence changes. In the PR, report tests, detector findings,
  review fixes and the sizes, languages, themes and states actually checked.
  Include measurements or sanitized screenshots for layout changes. Identify
  any missing checks, including real-window review if models were unavailable.
  Keep private records, credentials, signing keys and weights out of commits
  and PRs.
- Each host supplies its own [Admission](miai/riichi/admission.py) and
  [request check](miai/riichi/frontend/src/requestCheck.tsx). This repository
  holds the interfaces and the desktop's implementations only; keep every other
  host's rules, checks and operations out of it.

## GitHub release notes

End each **What's new** bullet with direct links to the merged pull requests
that shipped the change. Follow the [release checklist](BUILDING.md#github-release-notes)
when drafting or editing a release.
