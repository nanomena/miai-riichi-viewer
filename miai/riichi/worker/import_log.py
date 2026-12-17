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
"""Match incomplete player exports to the facts Tenhou's reader can represent."""

from __future__ import annotations

import re

from riichi_runtime.game.mjai_events import private
from riichi_runtime.game.mjai_projection import BETWEEN
from riichi_runtime.game.prepared_review import PreparedReview
from riichi_runtime.game.table_rules import TABLES, tenhou_table
from riichi_runtime.game.tenhou6 import TenhouGame

from miai.riichi import reviews
from miai.riichi.review_requests import recorded_fields


def _rule(rule: dict) -> dict:
    """Keep the table declaration. A room title alone leaves length to the reader's round inference."""
    title = rule.get("disp")
    if not isinstance(title, str) or not title:
        return rule
    if "東" in title or "南" in title:
        return rule
    title = title.strip().replace("东", "東").replace("半庄", "南").replace("半荘", "南")
    title = re.sub(r"\bEast\b", "東", title, flags = re.I)
    title = re.sub(r"\bSouth\b", "南", title, flags = re.I)
    if "東" not in title and "南" not in title:
        # Keep the explicit no-red policy even when the title gives no game length.
        if not ("赤" in title or any(key in rule for key in ("aka", "aka51", "aka52", "aka53"))):
            return rule
        title = ""
    return dict(rule, disp = title)


def _actions(game: TenhouGame, play: list[dict], seat: int, library) -> set[str] | None:
    """Ask the review's own legal-action reader only about an otherwise unidentified ending."""
    players = len(game.names)
    projector = library.new_projector(players = players, seat = seat, east_only = game.east,
                                      bot = library.bots(players)[0])
    try:
        for event in play:
            if event.get("dora_marker") == "?":
                return None
            frame = projector.apply(private(event, seat))
        return {event["type"] for _, event in frame.actions} if frame else set()
    except RuntimeError:
        # Ordinary preparation reports conflicts in the recorded moves.
        return None
    finally:
        projector.close()


def _aborts(play: list[dict]) -> list[str]:
    players = len(play[0]["scores"])
    discards = [e["pai"] for e in play if e["type"] == "dahai"]
    kans = [i for i, e in enumerate(play) if e["type"] in ("ankan", "kakan", "daiminkan")]
    reasons = []
    if (players == 4 and len(discards) == 4 and len(set(discards)) == 1 and discards[0] in ("E", "S", "W", "N")
            and not kans and not any(e["type"] in ("chi", "pon") for e in play)):
        reasons.append("四風連打")
    if (players == 4 and play[-2]["type"] == "reach"
            and len({e["actor"] for e in play if e["type"] == "reach"}) == 4):
        reasons.append("四家立直")
    if (len(kans) == 4 and len({play[i]["actor"] for i in kans}) > 1
            and not any(e["type"] == "dahai" for e in play[kans[-1]:-1])):
        reasons.append("四槓散了")
    return reasons


def _ending(game: TenhouGame, play: list[dict], result: list, library) -> list | None:
    """Narrow by the reported result family and payments before matching a terminal action."""
    if len(play) < 2:
        return None
    last = play[-1]
    actor = last["actor"]
    rules = TABLES[len(game.names)]
    head = result[0]
    delta = result[1] if len(result) > 1 else None
    if delta is not None and (not isinstance(delta, list) or len(delta) not in (rules.players, 4)
                              or any(type(n) is not int for n in delta) or any(delta[rules.players:])):
        return None
    if head == "和了" and last["type"] in ("tsumo", "dahai", "ankan", "kakan", "kita"):
        candidates = [actor] if last["type"] == "tsumo" else [s for s in rules.seats if s != actor]
        if delta is not None:
            paid = [s for s in rules.seats if delta[s] > 0]
            if len(paid) != 1 or paid[0] not in candidates:
                return None
            candidates = paid
        winners = []
        for seat in candidates:
            actions = _actions(game, play, seat, library)
            if actions is None:
                return None
            if "hora" in actions:
                winners.append(seat)
        if len(winners) == 1:
            return ["和了", delta, [winners[0], actor]]
    if head == "流局" and not any(delta or []):
        if last["type"] == "tsumo":
            actions = _actions(game, play, actor, library)
            if actions and "ryukyoku" in actions:
                return ["九種九牌"]
        if last["type"] == "dahai":
            reasons = _aborts(play)
            if len(reasons) == 1:
                return reasons
    return None


# Tenhou result labels, also written in romaji or English by Mahjong Soul exporters.
# Read the stated outcome before asking legal actions to resolve omissions.
_ENDINGS = {
    "ryuukyoku": "流局", "ryukyoku": "流局", "ryūkyoku": "流局", "exhaustive draw": "流局",
    "nagashi mangan": "流し満貫", "mangan at draw": "流し満貫",
    "kyuushu kyuuhai": "九種九牌", "nine terminal abortion": "九種九牌",
    "suufon renda": "四風連打", "four wind abortion": "四風連打",
    "suucha riichi": "四家立直", "four riichi abortion": "四家立直",
    "suukaikan": "四槓散了", "four kan abortion": "四槓散了",
    "sanchahou": "三家和了", "three ron abortion": "三家和了", "三家和": "三家和了",
}


def _recorded_hand(hand: object) -> object:
    if not isinstance(hand, list) or len(hand) not in (14, 17):
        return hand
    result = hand[-1]
    if not isinstance(result, list) or not result or not isinstance(result[0], str):
        return hand
    head = result[0].strip()
    label = _ENDINGS.get(" ".join(head.casefold().split()), head)
    return [*hand[:-1], [label, *result[1:]]]


def read_import(log: dict) -> TenhouGame:
    """Read one interpretation, keeping the submitted object intact for identity and evidence."""
    source = recorded_fields(log)
    if tenhou_table(source) is not None:
        if isinstance(log.get("rule"), dict):
            source["rule"] = _rule(log["rule"])
        source["log"] = [_recorded_hand(hand) for hand in source["log"]]
    return reviews.read_game(source)


def match_endings(game: TenhouGame, library) -> TenhouGame:
    """Use the physical reader's timeline. Only confirmed changes need new settlement events."""
    if any(issue.start == issue.stop or issue.reason == "ambiguous_record" for issue in game.issues):
        return game
    starts = [i for i, event in enumerate(game.events) if event["type"] == "start_kyoku"]
    hands = list(game.source["log"])
    for index, (start, result) in enumerate(zip(starts, reviews.recorded_results(game.source), strict = True)):
        if not result or len(result) > 2 or result[0] not in ("流局", "和了"):
            continue
        stop = next(i for i in range(start, len(game.events))
                    if game.events[i]["type"] in ("hora", "ryukyoku", "end_kyoku"))
        while game.events[stop - 1]["type"] in BETWEEN:
            stop -= 1
        ending = _ending(game, game.events[start:stop], result, library)
        if ending is not None:
            hands[index] = [*hands[index][:-1], ending]
    return reviews.read_game(dict(game.source, log = hands)) if hands != game.source["log"] else game


def unanswered(prepared: PreparedReview) -> set[int]:
    """A complete decision whose answer alone is absent. Never excuse a lost observation."""
    ends = {issue.start for issue in prepared.issues if issue.reason == "missing_information"
            and issue.stop == issue.start + 1 and prepared.events[issue.start]["type"] == "end_kyoku"}
    positions = set()
    for end in ends:
        at = end - 1
        while prepared.events[at]["type"] in BETWEEN:
            at -= 1
        positions.add(at)
    return {d.at for hand in prepared.hands for d in hand.decisions
            if d.at in positions and d.step is not None and d.unjudged_reason == "missing_information"}
