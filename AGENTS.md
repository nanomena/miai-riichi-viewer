# Miai Riichi Viewer

## Desktop interface

- Look at the running page and its neighboring controls before editing. Reuse components from `miai/ui/` and the type and color roles in `miai/ui/tokens.css`. Keep page-specific layout in `miai/riichi/frontend/src/`.
- Let the layout set button dimensions. At a given viewport size, changing a label, language or loading state must preserve the button's width, height and alignment. Use equal grid columns for groups of peer actions. For a standalone action, reserve enough space for the widest supported label and keep the shared control height.
- Check English, Simplified Chinese, Traditional Chinese and Japanese in Electron. Measure the same control before, during and after the action. Check that labels fit and neighboring controls stay put at narrow and normal window widths, in both themes.
- Use the [Impeccable](https://github.com/pbakaus/impeccable) workflow for visible changes. Inspect the running page, critique the result and polish it against the existing Viewer design.

## Development and verification

- Follow [BUILDING.md](BUILDING.md) for the native libraries, Python tests, frontend build and Electron tests. The [Linux CI workflow](.github/workflows/ci.yml) pins the Mikiri source. Tests use native rules and constructed model outputs without weights.
- Use an isolated data directory for testing. Keep private game records, credentials, signing keys and model weights out of commits and pull requests.
- Keep native file selection in the Electron main process. Expose operations through `miai/riichi/local/preload.cjs`. Use `GameLogs` for stored games and the review reader for interpreting imported logs. Preserve the original record.
- Verify the changed interaction end to end. For changes to stored data, reopen the same test profile and check the result after restart.
