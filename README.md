# Miai Riichi Viewer

*Miai (ミアイ) refers to a pair of available moves of equal value.*

---

Miai Mahjong is a free and open-source AI for Riichi Mahjong. We trained it from scratch using self-play reinforcement learning.

Use it online at [riichi.miai.moe](https://riichi.miai.moe/) or download the desktop app for Windows and Linux from [GitHub Releases](https://github.com/nanomena/miai-riichi-viewer/releases).

The inference engine and model weights are available in [Mikiri](https://github.com/nanomena/mikiri).

![Miai Riichi Viewer analyzing a four-player self-play game in Japanese](docs/miai-riichi-viewer.jpg)

You can paste a game log and select a seat as soon as the desktop window opens. The model list appears when the app is ready to review or play.

## Import local game logs

In the desktop **Game library**, choose **Bulk import** and select one or more JSON files, each containing one tenhou.net/6 game. This includes Mahjong Soul exports in that format. The library shows how many games it added, skipped as duplicates or could not import. Expand the result to see failed filenames.

Games are listed by the time they were saved to the library. Importing the same game again keeps the first record and its timestamp. Open a game, choose a seat and start a review when ready.

[Build from source](BUILDING.md) · [Licenses and credits](LICENSES.md)
