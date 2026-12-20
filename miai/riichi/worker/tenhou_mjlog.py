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
"""A Tenhou game record (mjlog XML, as ``tenhou.net/0/log/`` serves it) written as Tenhou's own tenhou.net/6 log.

The fetch worker reads every Tenhou link through this: Tenhou's JSON endpoint (``mjlog2json.cgi``) answers no log for
some games it keeps (those of five-digit private lobbies), while its XML endpoint serves them all. The log written
here is the one that endpoint writes for the games it does answer, field for field, so a review's id is the same
whichever way a game was read. With a proxy the request leaves through it and never around it.
"""

from __future__ import annotations

import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass, field

from miai.riichi.log_transport import relay_opener
from miai.riichi.tenhou import TenhouLink
from miai.server.errors import PlayerError

LOG_ENDPOINT = "https://tenhou.net/0/log/?{log_id}"
FETCH_TIMEOUT_SECONDS = 15.0
MAX_LOG_BYTES = 2 * 1024 * 1024

# Tenhou's dan names, by the index ``UN dan`` writes.
DAN = ("新人", "９級", "８級", "７級", "６級", "５級", "４級", "３級", "２級", "１級", "初段", "二段", "三段", "四段", "五段",
       "六段", "七段", "八段", "九段", "十段", "天鳳位")

# Tenhou's yaku names, by the id ``AGARI yaku`` and ``yakuman`` write.
YAKU = ("門前清自摸和", "立直", "一発", "槍槓", "嶺上開花", "海底摸月", "河底撈魚", "平和", "断幺九", "一盃口", "自風 東", "自風 南",
        "自風 西", "自風 北", "場風 東", "場風 南", "場風 西", "場風 北", "役牌 白", "役牌 發", "役牌 中", "両立直", "七対子",
        "混全帯幺九", "一気通貫", "三色同順", "三色同刻", "三槓子", "対々和", "三暗刻", "小三元", "混老頭", "二盃口", "純全帯幺九",
        "混一色", "清一色", "人和", "天和", "地和", "大三元", "四暗刻", "四暗刻単騎", "字一色", "緑一色", "清老頭", "九蓮宝燈",
        "純正九蓮宝燈", "国士無双", "国士無双１３面", "大四喜", "小四喜", "四槓子", "ドラ", "裏ドラ", "赤ドラ")

# The name a limit hand's points carry, by ``AGARI ten``'s third value.
LIMIT = ("", "満貫", "跳満", "倍満", "三倍満", "役満")

# How a hand ended without a win, by ``RYUUKYOKU type``; a hand played out has no type.
DRAW = {"yao9": "九種九牌", "reach4": "四家立直", "ron3": "三家和了", "kan4": "四槓散了", "kaze4": "四風連打", "nm": "流し満貫"}

DRAWS = "TUVW"
DISCARDS = "DEFG"
TSUMOGIRI = 60
DAIMINKAN_DISCARD = 0
RED_FIVES = {16: 51, 52: 52, 88: 53}


def tile(id: int) -> int:
    """A tile of the 136 as tenhou.net/6 numbers it: 11..19, 21..29, 31..39 the suits, 41..47 the honours, 51..53 red fives."""

    if id in RED_FIVES:
        return RED_FIVES[id]
    kind = id // 4
    return (kind // 9 + 1) * 10 + kind % 9 + 1


def numbers(text: str) -> list[int]:
    return [int(value) for value in text.split(",")] if text else []


def number(text: str) -> int | float:
    """A decimal as Tenhou's JSON writes it: a whole number without its fraction."""

    value = float(text)
    return int(value) if value.is_integer() else value


@dataclass
class Meld:
    """A call as the caller's draw list (chi, pon, open kan) or discard list (closed and added kan) writes it."""

    text: str
    kind: str  # "chi", "pon", "daiminkan", "kakan", "ankan" or "nuki"


def meld(code: int) -> Meld:
    """``N m``: Tenhou's meld code, its tiles and the seat it was taken from (1 the next seat, 2 across, 3 the one before)."""

    source = code & 3
    if code & 0x4:
        shape = code >> 10
        called = shape % 3
        shape //= 3
        base = shape // 7 * 9 + shape % 7
        tiles = [(base + i) * 4 + (code >> (3 + 2 * i) & 3) for i in range(3)]
        rest = [tile(id) for i, id in enumerate(tiles) if i != called]
        return Meld("c" + "".join(str(value) for value in [tile(tiles[called])] + rest), "chi")
    if code & 0x18:
        unused = code >> 5 & 3
        shape = code >> 9
        called = shape % 3
        kind = shape // 3
        tiles = [kind * 4 + i for i in range(4) if i != unused]
        taken = tile(tiles[called])
        rest = [tile(id) for id in in_order(tiles) if id != tiles[called]]
        if code & 0x8:
            return Meld(_placed("p", taken, rest, source), "pon")
        added = tile(kind * 4 + unused)
        pon = _placed("p", taken, rest, source)
        at = pon.index("p")
        return Meld(pon[:at] + "k" + str(added) + pon[at + 1:], "kakan")
    if code & 0x20:
        return Meld("f" + str(tile(code >> 8)), "nuki")
    taken_id = code >> 8
    kind = taken_id // 4
    if source == 0:
        tiles = [tile(id) for id in in_order(range(kind * 4, kind * 4 + 4))]
        return Meld("".join(str(value) for value in tiles[:3]) + "a" + str(tiles[3]), "ankan")
    rest = [tile(id) for id in in_order(range(kind * 4, kind * 4 + 4)) if id != taken_id]
    return Meld(_placed("m", tile(taken_id), rest, source), "daiminkan")


def _placed(mark: str, taken: int, rest: list[int], source: int) -> str:
    """A called set with the taken tile behind its mark, the mark standing where the seat it came from sits."""

    at = {3: 0, 2: 1, 1: len(rest)}[source]
    spelled = [str(value) for value in rest]
    spelled.insert(at, mark + str(taken))
    return "".join(spelled)


@dataclass
class Hand:
    seats: int
    head: list
    doras: list[int]
    uras: list[int] = field(default_factory = list)
    deals: list[list[int]] = field(default_factory = list)
    draws: list[list] = field(default_factory = list)
    discards: list[list] = field(default_factory = list)
    result: list = field(default_factory = list)
    drawn: list[int | None] = field(default_factory = list)  # each seat's tile just drawn, None after a call
    riichi: list[bool] = field(default_factory = list)
    steps: int = 0

    def entry(self) -> list:
        seats = []
        for seat in range(4):
            seats += [self.deals[seat], self.draws[seat], self.discards[seat]]
        return [*self.head, self.doras, self.uras, *seats, self.result]


def fetch_mjlog(link: TenhouLink, proxy: str | None = None) -> bytes:
    """A Tenhou game's record, its mjlog as Tenhou sends it, fetched through the proxy when one is given
    (``read_mjlog`` reads it). Tenhou's answer for a game it has no log of yet is no record. Blocking: run it off the
    event loop."""

    request = urllib.request.Request(LOG_ENDPOINT.format(log_id = link.log_id), headers = {"User-Agent": "riichi.miai.moe"})
    try:
        with relay_opener(proxy).open(request, timeout = FETCH_TIMEOUT_SECONDS) as response:
            body = response.read(MAX_LOG_BYTES + 1)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise PlayerError("log_not_found", f"Tenhou has no log {link.log_id}.") from None
        raise PlayerError("log_fetch_failed", f"Tenhou answered {error.code} for log {link.log_id}.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise PlayerError("log_fetch_failed", f"Tenhou could not be reached: {error}.") from None
    if len(body) > MAX_LOG_BYTES:
        raise PlayerError("log_unreadable", "Tenhou's log is larger than any game log.")
    mjlog(body, link.log_id)
    return body


def mjlog(record: bytes, log_id: str) -> ElementTree.Element:
    """An mjlog's root; anything else Tenhou answers is no log of the game."""

    try:
        root = ElementTree.fromstring(record.decode("utf-8", errors = "replace"))
    except ElementTree.ParseError:
        raise PlayerError("log_not_found", f"Tenhou has no log {log_id}.") from None
    if root.tag != "mjloggm":
        raise PlayerError("log_not_found", f"Tenhou has no log {log_id}.")
    return root


def read_mjlog(record: bytes, log_id: str) -> dict:
    """The tenhou.net/6 log of an mjlog as Tenhou sent it; a record that is no game Tenhou plays is refused as
    unreadable."""

    root = mjlog(record, log_id)
    go = root.find("GO")
    players = root.find("UN")
    if go is None or players is None:
        raise PlayerError("log_unreadable", f"Tenhou's log {log_id} names no game.")
    rule = int(go.get("type"))
    seats = 3 if rule & 0x10 else 4
    log: list = []
    hand: Hand | None = None
    connection: list[dict] = []
    final = None
    for element in root:
        tag = element.tag
        if tag == "INIT":
            seed = numbers(element.get("seed"))
            hand = Hand(seats, [seed[:3], [value * 100 for value in numbers(element.get("ten"))]], [tile(seed[5])],
                        deals = [sorted_deal(element.get(f"hai{seat}")) for seat in range(4)],
                        draws = [[] for _ in range(4)], discards = [[] for _ in range(4)],
                        drawn = [None] * 4, riichi = [False] * 4)
            log.append(hand)
        elif tag[0] in DRAWS and tag[1:].isdigit():
            seat = DRAWS.index(tag[0])
            id = int(tag[1:])
            hand.draws[seat].append(tile(id))
            hand.drawn[seat] = id
            hand.steps += 1
        elif tag[0] in DISCARDS and tag[1:].isdigit():
            seat = DISCARDS.index(tag[0])
            id = int(tag[1:])
            spelled = TSUMOGIRI if hand.drawn[seat] == id else tile(id)
            if hand.riichi[seat]:
                spelled = "r" + str(spelled)
                hand.riichi[seat] = False
            hand.discards[seat].append(spelled)
            hand.drawn[seat] = None
            hand.steps += 1
        elif tag == "N":
            seat = int(element.get("who"))
            called = meld(int(element.get("m")))
            if called.kind in ("chi", "pon", "daiminkan"):
                hand.draws[seat].append(called.text)
                if called.kind == "daiminkan":
                    hand.discards[seat].append(DAIMINKAN_DISCARD)
            else:
                hand.discards[seat].append(called.text)
            hand.drawn[seat] = None
            hand.steps += 1
        elif tag == "REACH":
            if element.get("step") == "1":
                hand.riichi[int(element.get("who"))] = True
        elif tag == "DORA":
            hand.doras.append(tile(int(element.get("hai"))))
        elif tag == "AGARI":
            if not hand.result:
                hand.result.append("和了")
            hand.result += [deltas(element), win(element, hand)]
            if element.get("doraHaiUra") is not None and not hand.uras:
                hand.uras = [tile(id) for id in numbers(element.get("doraHaiUra"))]
            final = element.get("owari", final)
        elif tag == "RYUUKYOKU":
            kind = element.get("type")
            if kind is None:
                shown = [seat for seat in range(hand.seats) if element.get(f"hai{seat}") is not None]
                if any(numbers(element.get("sc"))[1::2]):
                    hand.result = ["流局", deltas(element)]
                else:
                    hand.result = ["全員聴牌" if len(shown) == hand.seats else "全員不聴"]
            elif kind == "nm":
                hand.result = [DRAW[kind], deltas(element)]
            else:
                hand.result = [DRAW[kind]]
            final = element.get("owari", final)
        elif tag == "BYE":
            connection.append(dict(what = 0, log = len(log) - 1, who = int(element.get("who")), step = steps(hand)))
        elif tag == "UN" and element is not players:
            who = next(seat for seat in range(4) if element.get(f"n{seat}") is not None)
            connection.append(dict(what = 1, log = len(log) - 1, who = who, step = steps(hand)))
    if final is None:
        raise PlayerError("log_unreadable", f"Tenhou's log {log_id} has no final scores.")
    game: dict = dict(ver = number(root.get("ver")), ref = log_id, log = [hand.entry() for hand in log])
    if connection:
        game["connection"] = connection
    game.update(ratingc = f"PF{seats}", rule = rule_of(rule), lobby = int(go.get("lobby", "0")),
        dan = [DAN[value] for value in numbers(players.get("dan"))],
        rate = [number(value) for value in players.get("rate").split(",")],
        sx = players.get("sx").split(","),
        sc = [value * 100 if i % 2 == 0 else value for i, value in enumerate(number(text) for text in final.split(","))],
        name = [urllib.parse.unquote(players.get(f"n{seat}", "")) for seat in range(4)])
    return game


def steps(hand: Hand | None) -> int:
    return 0 if hand is None else hand.steps


def in_order(ids) -> list[int]:
    """Tiles in Tenhou's order: by kind, a red five after the other fives of its suit."""

    return sorted(ids, key = lambda id: (id // 4, id in RED_FIVES))


def sorted_deal(text: str | None) -> list[int]:
    return [tile(id) for id in in_order(numbers(text or ""))]


def deltas(element: ElementTree.Element) -> list[int]:
    return [value * 100 for value in numbers(element.get("sc"))[1::2]]


def win(element: ElementTree.Element, hand: Hand) -> list:
    """A win's line: who won, from whom, who pays it all (the winner when nobody is liable), its points and its yaku."""

    who = int(element.get("who"))
    source = int(element.get("fromWho"))
    liable = int(element.get("paoWho", element.get("who")))
    fu, points, limit = numbers(element.get("ten"))
    yaku = numbers(element.get("yaku"))
    yakuman = numbers(element.get("yakuman"))
    named = [f"{YAKU[id]}({han}飜)" for id, han in zip(yaku[::2], yaku[1::2]) if han > 0]
    named += [f"{YAKU[id]}(役満)" for id in yakuman]
    han = sum(yaku[1::2])
    paid = payment(hand, who, source, fu, han, limit, points)
    worth = LIMIT[limit] + paid if limit else f"{fu}符{han}飜{paid}"
    return [who, source, liable, worth, *named]


def payment(hand: Hand, who: int, source: int, fu: int, han: int, limit: int, points: int) -> str:
    """What a win's points read as: the whole for a ron; for a tsumo what a child and the dealer pay, or what each pays
    the dealer, from the hand's base points whoever is liable, honba left out."""

    if who != source:
        return f"{points}点"
    dealer = hand.head[0][0] % 4
    if limit:
        base = points // (2 * (hand.seats - 1) if who == dealer else hand.seats)
    else:
        base = fu * 2 ** (han + 2)
    if who == dealer:
        return f"{hundreds(2 * base)}点∀"
    return f"{hundreds(base)}-{hundreds(2 * base)}点"


def hundreds(points: int) -> int:
    return -(-points // 100) * 100


def rule_of(rule: int) -> dict:
    """``GO type`` as the log's rule: its name (players, lobby, length, open tanyao, red fives, speed) and red fives."""

    level = {0x00: "般", 0x80: "上", 0x20: "特", 0xA0: "鳳"}[rule & 0xA0]
    disp = ("三" if rule & 0x10 else "") + level + ("南" if rule & 0x08 else "東") + ("" if rule & 0x04 else "喰") + \
        ("" if rule & 0x02 else "赤") + ("速" if rule & 0x40 else "")
    if rule & 0x02:
        return dict(disp = disp)
    return dict(disp = disp, aka53 = 1, aka52 = 1, aka51 = 1)
