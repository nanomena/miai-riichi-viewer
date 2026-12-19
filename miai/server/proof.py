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
"""The public input of the Miai sequential proof of work."""

import hashlib


def proof_input(modulus: str, ts: int, nonce: str, note: str) -> int:
    seed = f"miai-pow-v1|{modulus}|{ts}|{nonce}|{note}|".encode("ascii")
    blocks = b"".join(hashlib.sha512(seed + counter).digest() for counter in (b"0", b"1", b"2", b"3"))
    return int.from_bytes(blocks, "big") % int(modulus, 16)
