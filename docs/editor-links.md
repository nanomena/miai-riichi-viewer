# Editor links

The editor keeps its position in the page address, so a position can be shared as a link:

```
https://riichi.miai.moe/e#d=<data>
```

The part after `#` never reaches the server. The page decodes it, checks that it is a position, and opens it.

## Encoding

`<data>` is the position as UTF-8 JSON, compressed with raw DEFLATE (no zlib or gzip header), then written in
base64url without padding. A browser encodes with `CompressionStream('deflate-raw')`
([editLink.ts](../miai/riichi/frontend/src/editor/editLink.ts)). In Python:

```python
import base64, json, zlib

def editor_link(position: dict) -> str:
    raw = json.dumps(position, ensure_ascii = False, separators = (",", ":")).encode("utf-8")
    deflate = zlib.compressobj(9, zlib.DEFLATED, -15)
    data = deflate.compress(raw) + deflate.flush()
    return "https://riichi.miai.moe/e#d=" + base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")
```

## The position

```json
{"seat": 0, "east": false, "mode": "balanced", "source": null, "events": [...]}
```

- `seat`: the seat the position is seen from, an index into `names` and `scores`.
- `east`: `true` for an East-only game, `false` for a half game.
- `mode`: the style Miai plays and judges in. Four players: `first`, `balanced`, `avoid_fourth` or `human`.
  Three players: `first`, `balanced` or `avoid_third`. A position opened from a review by another model says
  `custom`.
- `source`: `null`. The editor writes a review's id here when the position was opened from that review.
- `events`: one hand in [MJAI](https://mjai.app/docs/mjai-protocol) events, as the seat saw it, at most 190.

## Events

1. `{"type": "start_game", "names": [...]}`: three or four names. Their number decides the table size.
2. `{"type": "start_kyoku", ...}` with `bakaze`, `kyoku`, `honba`, `kyotaku`, `oya` (the dealer's seat), `scores` (one
   per seat), `dora_marker` and `tehais` (each seat's 13 dealt tiles).
3. The play so far, in order: `tsumo`, `dahai` (with `tsumogiri`), `chi`, `pon` and `daiminkan` (with `target`,
   `pai` and `consumed`), `ankan` (`consumed`), `kakan` (`pai` and `consumed`), `reach` just before its discard,
   `reach_accepted` (`actor`) once that discard passes without a win, `dora` after a kan, and `kita` at three players.
   The page works out each `reach_accepted`'s `scores` from `start_kyoku`'s, so a link may leave them out.
4. The last event also carries what the seat holds now: `tehai_seat` (the same seat), `tehai` (its concealed tiles,
   with a draw it has not yet discarded last) and `tehai_drawn` (that draw, or `null`).

The position is the moment after the last event. A position the server can check has at least one event after
`start_kyoku`.

## Tile names

- Numbers: `1m`–`9m`, `1p`–`9p`, `1s`–`9s`; red fives `5mr`, `5pr`, `5sr`.
- Honours: `E`, `S`, `W`, `N` for the winds; `P`, `F`, `C` for the white, green and red dragons.
- `?`: a tile that is not known at that point of the hand: other seats' dealt tiles and draws, and the seat's own
  dealt tiles and draws when only its hand now is known. The editor starts a new position this way.
- `""`: a tile still to be chosen, in the seat's `tehai` and `tehai_drawn` or in `dora_marker`. The editor marks
  these places to be filled.

Never write `?` for a tile that lies face up or that the seat holds now: discards, called and kan tiles, dora
indicators, and `tehai`. The editor has no face for it and shows the place as unavailable.

## Example

East 1, the dealer's first draw, seen from the dealer:

```json
{"seat": 0, "east": false, "mode": "balanced", "source": null, "events": [
  {"type": "start_game", "names": ["Player", "B", "C", "D"]},
  {"type": "start_kyoku", "bakaze": "E", "kyoku": 1, "honba": 0, "kyotaku": 0, "oya": 0,
   "scores": [25000, 25000, 25000, 25000], "dora_marker": "3p",
   "tehais": [["1m", "2m", "3m", "5mr", "6m", "4p", "4p", "7p", "2s", "3s", "4s", "E", "E"],
              ["?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?"],
              ["?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?"],
              ["?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?", "?"]]},
  {"type": "tsumo", "actor": 0, "pai": "8p", "tehai_seat": 0, "tehai_drawn": "8p",
   "tehai": ["1m", "2m", "3m", "5mr", "6m", "4p", "4p", "7p", "2s", "3s", "4s", "E", "E", "8p"]}
]}
```
