#!/usr/bin/env python3
"""Generate and record the [K6-S4] high-yield SP golden scenarios (zero C emitters).

Covers unreached SP combat procs, Necromancer Bone Armor / Blood Golem / Life Tap /
Corpse skills, Barbarian Throw / Double Throw / Find Potion / Find Item / Grim Ward,
Hell Sorceress Death / Resurrect / Corpse Recovery / Tome auto-stack /
Crafted & Set item equip, multi-Act DRLG / Waypoint / Tainted Sun / Act 5 Q3 triggers,
Act 1 Forgotten Tower L1..L5 crawl, Act 3 Ruined Temple crawl, and Act 5 Frigid Highlands
Imp / Siege Beast / Putrid Defiler combat.

Outputs (all under owned k6-s4 paths, strictly within the frozen 16 scenario key-paths):
  - tools/oracle/k6-s4/scenarios/<name>.json
  - tests/fixtures/oracle/k6-s4/saves/<name>.d2s
  - tests/fixtures/oracle/k6-s4/<name>.oracle.ndjson.gz
  - tests/fixtures/oracle/k6-s4/<name>.coverage.ndjson.gz

Environment overrides (portable, zero hardcoded machine paths):
  D2_ORACLE_ROOT   Path to headless 1.13c Wine/DLL bundle (default: `$HOME/.local/opt/d2oracle`)
  ORACLE_BUILD     Optional isolated build directory override
  WINEPREFIX       Optional isolated Wine prefix override

Usage:
  python3 -B tools/oracle/k6-s4/make-k6-s4-scenarios.py [--record] [--only <name>]
"""
import argparse
import gzip
import hashlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
SCN_OUT_DIR = os.path.join(HERE, 'scenarios')
FIX_DIR = os.path.join(REPO, 'tests', 'fixtures', 'oracle', 'k6-s4')
SAVES_DIR = os.path.join(FIX_DIR, 'saves')

ALLOWED_SCENARIO_KEYS = frozenset({
    'captures', 'description', 'difficulty', 'frames', 'inputs',
    'name', 'oracleEquip', 'oracleSetExp', 'oracleSetGold',
    'oracleSnapshot', 'save', 'seed', 'statIds',
})
ALLOWED_INPUT_KEYS = frozenset({'c2s', 'frame', 'note'})


def _load_mod(name: str, rel_path: str):
    abs_path = os.path.join(REPO, rel_path)
    spec = importlib.util.spec_from_file_location(name, abs_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


w9 = _load_mod('_k6s4_w9', os.path.join('tools', 'oracle', 'k6-s3', 'make-k6-wave9-scenarios.py'))
w4 = _load_mod('_k6s4_w4', os.path.join('tools', 'oracle', 'k6-s2', 'make-k6-wave4-scenarios.py'))

ALL_ACTS_UNLOCKED = {
    6: 0x2001, 7: 0x0001,
    14: 0x2001, 15: 0x0001,
    22: 0x2001, 23: 0x0001,
    26: 0x2001, 28: 0x2001,
}


def gzip_deterministic(data: bytes) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as gz:
        gz.write(data)
    return buf.getvalue()


def _validate_scenario_keys(scn: dict) -> None:
    bad_top = set(scn.keys()) - ALLOWED_SCENARIO_KEYS
    if bad_top:
        raise ValueError(f"{scn.get('name')}: disallowed top-level keys {sorted(bad_top)}")
    for idx, inp in enumerate(scn.get('inputs', [])):
        bad_in = set(inp.keys()) - ALLOWED_INPUT_KEYS
        if bad_in:
            raise ValueError(f"{scn.get('name')}: disallowed input[{idx}] keys {sorted(bad_in)}")


def _make_wp_chain_inputs(hops: list[tuple[int, int]]) -> tuple[list[dict], int]:
    """Walk Rogue Encampment spawn -> Act 1 WP (uid 15) -> sequential waypoint chain."""
    inputs: list[dict] = [
        {'frame': 4, 'c2s': w4.c2s_run(5644, 5908), 'note': 'run toward Act 1 waypoint'},
        {'frame': 24, 'c2s': w4.c2s_run(5636, 5896)},
        {'frame': 46, 'c2s': w4.c2s_run(5634, 5891)},
        {'frame': 62, 'c2s': w4.c2s_interact(15, 2), 'note': 'open Rogue Encampment waypoint'},
    ]
    cur_wp = 15
    cur_frame = 72
    for idx, (area_id, arrived_wp_uid) in enumerate(hops):
        inputs.append({
            'frame': cur_frame,
            'c2s': w4.c2s_waypoint(cur_wp, area_id),
            'note': f'waypoint to level {area_id}',
        })
        if idx == 0:
            inputs.append({'frame': cur_frame + 4, 'c2s': w4.c2s_sel_skill(54, False)})
        if idx < len(hops) - 1:
            inputs.append({'frame': cur_frame + 26, 'c2s': w4.c2s_interact(arrived_wp_uid, 2)})
            cur_wp = arrived_wp_uid
            cur_frame += 34
    return inputs, cur_frame + 35


def build_necro_procs() -> tuple[bytes, dict]:
    name = 'k6s4-combat-procs-necro-events'
    save = w9.build_char_save_from_template(
        'necromancer-l40-curses-summons.d2s', act=0, difficulty=1, unlock_all_waypoints=True,
    )
    raw = bytearray(save)
    if_off = raw.find(b'if')
    for idx in range(30):
        raw[if_off + 2 + idx] = 10
    save = w9.fix_d2s_checksum(raw)

    inputs = [
        {'frame': 4, 'c2s': w4.c2s_add_stat(0, 80), 'note': 'allocate str/dex/vit for unique gear'},
        {'frame': 5, 'c2s': w4.c2s_add_stat(0, 80)},
        {'frame': 6, 'c2s': w4.c2s_add_stat(2, 50)},
        {'frame': 7, 'c2s': w4.c2s_add_stat(3, 30)},
        {'frame': 12, 'c2s': w4.c2s_sel_skill(68, False), 'note': 'cast Bone Armor'},
        {'frame': 14, 'c2s': w4.c2s_r_loc(5653, 5918)},
        {'frame': 30, 'c2s': w4.c2s_sel_skill(85, False), 'note': 'summon Blood Golem'},
        {'frame': 32, 'c2s': w4.c2s_r_loc(5653, 5910)},
    ]
    inputs.extend(w4.blood_moor_route(48))
    inputs.extend([
        {'frame': 312, 'c2s': w4.c2s_run(5674, 5793)},
        {'frame': 332, 'c2s': w4.c2s_sel_skill(76, False), 'note': 'cast Iron Maiden'},
        {'frame': 334, 'c2s': w4.c2s_r_loc(5677, 5791)},
        {'frame': 396, 'c2s': w4.c2s_sel_skill(82, False), 'note': 'cast Life Tap'},
        {'frame': 398, 'c2s': w4.c2s_r_loc(5677, 5791)},
    ])
    for k, f in enumerate(range(410, 510, 14)):
        inputs.append({'frame': f, 'c2s': w4.c2s_l_unit(11 + (k % 3), 1)})
    inputs.append({'frame': 515, 'c2s': w4.c2s_swap_weapons(), 'note': 'swap to Tomb Reaver'})
    for k, f in enumerate(range(522, 650, 14)):
        inputs.append({'frame': f, 'c2s': w4.c2s_l_unit(11 + (k % 3), 1)})
    inputs.append({'frame': 655, 'c2s': w4.c2s_sel_skill(84, False), 'note': 'kill pack with Bone Spear'})
    for f, tid in [(657, 11), (671, 11), (685, 11), (699, 12), (713, 12), (727, 13), (741, 13), (755, 13)]:
        inputs.append({'frame': f, 'c2s': w4.c2s_r_unit(tid, 1)})
    inputs.extend([
        {'frame': 775, 'c2s': w4.c2s_sel_skill(83, False), 'note': 'Poison Explosion on corpse 12'},
        {'frame': 777, 'c2s': w4.c2s_r_unit(12, 1)},
        {'frame': 795, 'c2s': w4.c2s_sel_skill(74, False), 'note': 'Corpse Explosion on corpse 11'},
        {'frame': 797, 'c2s': w4.c2s_r_unit(11, 1)},
        {'frame': 815, 'c2s': w4.c2s_sel_skill(95, False), 'note': 'Revive corpse 13'},
        {'frame': 817, 'c2s': w4.c2s_r_unit(13, 1)},
        {'frame': 835, 'c2s': w4.c2s_sel_skill(217, False), 'note': 'Unsummon Blood Golem 9'},
        {'frame': 837, 'c2s': w4.c2s_r_unit(9, 1)},
    ])

    scn = {
        'name': name,
        'description': (
            'Nightmare Necromancer Bone Armor absorption, Blood Golem damage transfer & life share, '
            'Iron Maiden, Life Tap, unique hit/gethit procs, Poison/Corpse Explosion, Revive, and Unsummon'
        ),
        'seed': 12345,
        'difficulty': 1,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 860,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1600000000],
        'oracleSetGold': [2, 500000],
        'oracleEquip': [
            [2, 'ghm', 1, 7, 40], [2, 'gth', 3, 7, 40], [2, '9ha', 4, 7, 50],
            [2, 'spk', 5, 7, 30], [2, 'xlb', 9, 7, 45], [2, 'uvg', 10, 7, 85],
            [2, '7pa', 11, 7, 90],
        ],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_barb_corpses_throw() -> tuple[bytes, dict]:
    name = 'k6s4-barb-corpses-throw-procs'
    save = w9.build_char_save_from_template(
        'barbarian-l40-warcries.d2s', act=0, difficulty=0, unlock_all_waypoints=True,
    )
    raw = bytearray(save)
    if_off = raw.find(b'if')
    for idx in range(30):
        raw[if_off + 2 + idx] = 10
    save = w9.fix_d2s_checksum(raw)

    inputs = [
        {'frame': 4, 'c2s': w4.c2s_add_stat(0, 80), 'note': 'allocate stats for unique/rare gear'},
        {'frame': 5, 'c2s': w4.c2s_add_stat(0, 80)},
        {'frame': 6, 'c2s': w4.c2s_add_stat(2, 50)},
        {'frame': 7, 'c2s': w4.c2s_add_stat(3, 30)},
    ]
    inputs.extend(w4.blood_moor_route(16))
    inputs.extend([
        {'frame': 285, 'c2s': w4.c2s_swap_weapons(), 'note': 'swap to throwing axe + javelin'},
        {'frame': 288, 'c2s': w4.c2s_sel_skill(2, False), 'note': 'Throw'},
        {'frame': 290, 'c2s': w4.c2s_r_unit(9, 1)},
        {'frame': 306, 'c2s': w4.c2s_sel_skill(140, False), 'note': 'Double Throw'},
        {'frame': 308, 'c2s': w4.c2s_r_unit(10, 1)},
        {'frame': 326, 'c2s': w4.c2s_swap_weapons(), 'note': 'swap to Slow + Demon LAEK melee'},
        {'frame': 330, 'c2s': w4.c2s_sel_skill(147, False), 'note': 'Frenzy with CB/KB/Flee/Slow'},
    ])
    for f, tid in [(332, 9), (346, 9), (360, 10), (374, 10), (388, 11), (402, 11), (416, 11)]:
        inputs.append({'frame': f, 'c2s': w4.c2s_r_unit(tid, 1)})
    inputs.extend([
        {'frame': 440, 'c2s': w4.c2s_run(5662, 5795)},
        {'frame': 456, 'c2s': w4.c2s_sel_skill(131, False), 'note': 'Find Potion on corpse 9'},
        {'frame': 458, 'c2s': w4.c2s_r_unit(9, 1)},
        {'frame': 478, 'c2s': w4.c2s_sel_skill(142, False), 'note': 'Find Item on corpse 10'},
        {'frame': 480, 'c2s': w4.c2s_r_unit(10, 1)},
        {'frame': 498, 'c2s': w4.c2s_run(5645, 5790)},
        {'frame': 520, 'c2s': w4.c2s_sel_skill(150, False), 'note': 'Grim Ward on corpse 11'},
        {'frame': 522, 'c2s': w4.c2s_r_unit(11, 1)},
    ])

    scn = {
        'name': name,
        'description': (
            'Normal Barbarian Throw, Double Throw, Throwing Mastery, Crushing Blow, Knockback, '
            'Hit Causes Monster to Flee, Slow, Find Potion, Find Item, and Grim Ward on Fallen corpses'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 550,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1600000000],
        'oracleSetGold': [2, 500000],
        'oracleEquip': [
            [2, 'ghm', 1, 7, 40], [2, 'gth', 3, 7, 40],
            [2, 'fla', 4, 7, 35], [2, '9cl', 5, 7, 50],
            [2, 'tax', 11, 6, 40], [2, 'jav', 12, 6, 40],
        ],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_sorc_death_tomes_craft() -> tuple[bytes, dict]:
    name = 'k6s4-death-corpse-c2s-tomes-craft'
    extras = [
        w9.make_compact_jm('box ', 0, 0),
        w9.make_compact_jm('tbk ', 2, 0),
        w9.make_compact_jm('ibk ', 3, 0),
        w9.make_compact_jm('tsc ', 4, 0),
        w9.make_compact_jm('isc ', 5, 0),
        w9.make_compact_jm('key ', 6, 0),
    ]
    sorc_skills = dict(w9.SORC_SKILLS)
    sorc_skills.update({4: 5, 5: 5, 14: 5, 24: 5, 22: 1})
    save = w9.build_god_sorc_d2s(
        act=0, difficulty=2, extra_compact_items=extras, hp=15, mp=400,
    )
    raw = bytearray(save)
    if_off = raw.find(b'if')
    for idx, lvl in sorc_skills.items():
        raw[if_off + 2 + idx] = lvl & 0xFF
    save = w9.fix_d2s_checksum(raw)

    inputs = [
        {'frame': 8, 'c2s': w4.c2s_item_to_cursor(10), 'note': 'drop + pickup TP scroll into tome'},
        {'frame': 10, 'c2s': w4.c2s_drop_cursor(10)},
        {'frame': 14, 'c2s': w4.c2s_pickup(10, 0)},
        {'frame': 18, 'c2s': w4.c2s_item_to_cursor(11), 'note': 'drop + pickup ID scroll into tome'},
        {'frame': 20, 'c2s': w4.c2s_drop_cursor(11)},
        {'frame': 24, 'c2s': w4.c2s_pickup(11, 0)},
        {'frame': 28, 'c2s': w4.c2s_unequip(1), 'note': 'unequip/re-equip Set & Crafted gear'},
        {'frame': 30, 'c2s': w4.c2s_equip(15, 1)},
        {'frame': 32, 'c2s': w4.c2s_unequip(8)},
        {'frame': 34, 'c2s': w4.c2s_equip(17, 8)},
        {'frame': 36, 'c2s': w4.c2s_swap_weapons()},
        {'frame': 38, 'c2s': w4.c2s_swap_weapons()},
    ]
    inputs.extend(w4.blood_moor_route(44))
    inputs.extend([
        {'frame': 300, 'c2s': w4.c2s_sel_skill(40, False), 'note': 'Frozen Armor + Energy Shield'},
        {'frame': 301, 'c2s': w4.c2s_r_loc(5661, 5803)},
        {'frame': 315, 'c2s': w4.c2s_sel_skill(58, False)},
        {'frame': 316, 'c2s': w4.c2s_r_loc(5661, 5803)},
        {'frame': 330, 'c2s': w4.c2s_sel_skill(41, False), 'note': 'channel Inferno before death'},
        {'frame': 331, 'c2s': w4.c2s_r_loc(5677, 5791, hold=False)},
    ])
    for f in range(333, 345, 2):
        inputs.append({'frame': f, 'c2s': w4.c2s_r_loc(5677, 5791, hold=True)})
    inputs.extend([
        {'frame': 350, 'c2s': w4.c2s_run(5674, 5793), 'note': 'die in Blood Moor spawning corpse'},
        {'frame': 430, 'c2s': w4.c2s_resurrect(), 'note': 'C2S 0x41 resurrect back to town'},
    ])
    inputs.extend(w4.blood_moor_route(444))
    inputs.append({'frame': 675, 'c2s': w4.c2s_run(5673, 5794), 'note': 'approach player corpse'})

    scn = {
        'name': name,
        'description': (
            'Hell Sorceress scroll-to-tome auto-stack, Crafted/Set/LowQual item generation & equip, '
            'Energy Shield absorption, Inferno, player death, and C2S 0x41 resurrect'
        ),
        'seed': 12345,
        'difficulty': 2,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 710,
        'statIds': w9.STAT_IDS,
        'oracleSetGold': [2, 500000],
        'oracleEquip': [
            [2, 'ob1', 4, 4, 30], [2, 'wnd', 11, 1, 20], [2, 'cap', 1, 5, 30],
            [2, 'qui', 3, 5, 30], [2, 'lbl', 8, 8, 40], [2, 'vbt', 9, 5, 30],
            [2, 'lgl', 10, 3, 30],
        ],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_world_act12_drlg() -> tuple[bytes, dict]:
    name = 'k6s4-world-act12-drlg-eclipse'
    save = w9.build_god_sorc_d2s(act=0, difficulty=0, quest_words=ALL_ACTS_UNLOCKED)
    hops = [
        (3, 20), (5, 26), (6, 41), (27, 47), (29, 90), (32, 129),
        (42, 146), (57, 147), (43, 153), (44, 162), (52, 177),
    ]
    inputs, frames = _make_wp_chain_inputs(hops)
    scn = {
        'name': name,
        'description': (
            'Act 1 & Act 2 multi-zone waypoint tour exercising Jail/Crypts/Orifice DRLG builders, '
            'barrel cluster spawning, Ghostly champion mods, and Lost City Tainted Sun eclipse scheduling'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': frames,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1200000000],
        'oracleSetGold': [2, 500000],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_world_act35_drlg() -> tuple[bytes, dict]:
    name = 'k6s4-world-act35-drlg-quests'
    save = w9.build_god_sorc_d2s(act=0, difficulty=0, quest_words=ALL_ACTS_UNLOCKED)
    hops = [
        (76, 40), (77, 41), (78, 49), (79, 59), (80, 87), (81, 117),
        (111, 137), (112, 144), (113, 161), (115, 174), (117, 187), (123, 208),
    ]
    inputs, frames = _make_wp_chain_inputs(hops)
    scn = {
        'name': name,
        'description': (
            'Act 3 & Act 5 multi-zone waypoint tour exercising Kurast jungle border builders, '
            'Ice Caves & Baal Keep DRLG presets, Act 5 Q3 Frozen Anya quest callbacks, '
            'Sand Maggot burrowing AI, and Imp/Putrid Defiler AI'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': frames,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1200000000],
        'oracleSetGold': [2, 500000],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_act1_forgotten_tower() -> tuple[bytes, dict]:
    name = 'k6s4-act1-forgotten-tower-crawl'
    save = w9.build_god_sorc_d2s(act=0, difficulty=0, quest_words={})
    raw_inputs = [
        (4, '030c161417'), (24, '0304160817'), (46, '0302160317'),
        (62, '13020000000f000000'), (72, '490f00000006000000'), (76, '3c36000000ffffffff'),
        (82, '0cc63a4016'), (92, '0cb83a4e16'), (102, '0ca33a4916'), (114, '130500000001000000'),
        (140, '0c12274d1f'), (152, '130500000002000000'),
        (178, '0c37311f14'), (188, '0c34310e14'), (198, '0c37310314'), (208, '0c2731f313'),
        (218, '0c3731e713'), (228, '0c2731e513'), (238, '0c1b31e713'), (251, '0c0f31db13'),
        (261, '0c0031e813'), (271, '0cf030de13'), (281, '0ce430de13'), (291, '0cd530ed13'),
        (303, '130500000005000000'),
        (329, '0ced309219'), (339, '0cfc309f19'), (349, '0c0a319119'), (359, '0c0a318319'),
        (369, '0c02317919'), (381, '130500000007000000'),
        (407, '0c8c31501f'), (417, '0c7c314e1f'), (427, '0c7031501f'), (437, '0c60314e1f'),
        (447, '0c5431501f'), (457, '0c52315c1f'), (467, '0c5731691f'), (480, '0c4c31791f'),
        (490, '0c5a31871f'), (500, '0c5a31951f'), (510, '0c5231a51f'), (522, '130500000009000000'),
        (548, '0c3c317c25'), (558, '0c2c317a25'), (568, '0c20317c25'), (578, '0c10316c25'),
        (588, '0c04317c25'), (598, '0c02318825'), (608, '0c07319525'), (621, '0cfc30a525'),
        (631, '0ced30b425'), (641, '0ce030c125'), (651, '0cda30d125'), (663, '13050000000b000000'),
        (689, '0c5f313f2b'), (699, '0c4f313d2b'), (709, '3c30000000ffffffff'), (710, '0c4f313d2b'),
        (720, '0c4f313d2b'), (730, '3c36000000ffffffff'), (732, '0c43313f2b'), (742, '0c33312f2b'),
        (752, '3c30000000ffffffff'), (753, '0c33312f2b'), (763, '0c33312f2b'), (773, '3c36000000ffffffff'),
        (775, '0c4331232b'), (785, '0c4131132b'), (795, '3c30000000ffffffff'), (796, '0c4131132b'),
        (806, '0c4131132b'), (816, '3c36000000ffffffff'), (818, '0c4331072b'), (828, '0c3431102b'),
        (838, '3c30000000ffffffff'), (839, '0c3431102b'), (849, '0c3431102b'), (859, '3c36000000ffffffff'),
        (861, '0c2731232b'), (871, '0c25312f2b'), (881, '3c30000000ffffffff'), (882, '0c25312f2b'),
        (892, '0c25312f2b'), (902, '3c36000000ffffffff'), (904, '0c27313f2b'), (914, '0c25314b2b'),
        (924, '3c30000000ffffffff'), (925, '0c25314b2b'), (935, '0c25314b2b'), (945, '3c36000000ffffffff'),
        (947, '0c27315b2b'), (957, '0c33314b2b'), (967, '3c30000000ffffffff'), (968, '0c33314b2b'),
        (978, '0c33314b2b'), (988, '3c36000000ffffffff'), (990, '0c43315b2b'),
    ]
    inputs = [{'frame': f, 'c2s': c} for f, c in raw_inputs]
    scn = {
        'name': name,
        'description': (
            'Act 1 Black Marsh -> Forgotten Tower -> Tower Cellar L1..L5 full dungeon descent '
            'and Nova clear, exercising Act 1 Crypts DRLG presets and Act 1 Q3/Q5 quest callbacks'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 1040,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1200000000],
        'oracleSetGold': [2, 500000],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_act3_ruined_temple() -> tuple[bytes, dict]:
    name = 'k6s4-act3-ruined-temple-crawl'
    save = w9.build_god_sorc_d2s(act=0, difficulty=0, quest_words=ALL_ACTS_UNLOCKED)
    raw_inputs = [
        (4, '030c161417'), (24, '0304160817'), (46, '0302160317'),
        (62, '13020000000f000000'), (72, '490f00000050000000'), (76, '3c36000000ffffffff'),
        (82, '0c3914890a'), (92, '0c2914790a'), (102, '0c39146d0a'), (112, '0c29145d0a'),
        (122, '0c1d146d0a'), (132, '0c0d14790a'), (142, '0c1d14890a'), (152, '0c0d14790a'),
        (162, '0c0114890a'), (172, '0c0014780a'), (182, '0c01146d0a'), (194, '0cf513610a'),
        (204, '0ce613520a'), (214, '0ce613460a'), (224, '0cf6133c0a'), (236, '130500000001000000'),
        (262, '0cd53a9313'), (272, '0cc53a9113'), (282, '3c30000000ffffffff'), (283, '0cc53a9113'),
        (293, '3c36000000ffffffff'), (295, '0cb93a9313'), (305, '0ca93a9113'), (315, '3c30000000ffffffff'),
        (316, '0ca93a9113'), (326, '3c36000000ffffffff'), (328, '0c9d3a9313'), (338, '0ca93a9113'),
        (348, '3c30000000ffffffff'), (349, '0ca93a9113'), (359, '3c36000000ffffffff'), (361, '0cb73a9113'),
        (371, '0cc63a9e13'), (381, '3c30000000ffffffff'), (382, '0cc63a9e13'), (392, '3c36000000ffffffff'),
        (394, '0cc63aac13'), (404, '0cb73ab113'), (414, '3c30000000ffffffff'), (415, '0cb73ab113'),
        (425, '3c36000000ffffffff'), (427, '0cb73abb13'), (437, '0cb93acb13'), (447, '3c30000000ffffffff'),
        (448, '0cb93acb13'), (458, '3c36000000ffffffff'), (460, '0cc53abb13'), (470, '0cd53acb13'),
        (480, '3c30000000ffffffff'), (481, '0cd53acb13'), (491, '3c36000000ffffffff'), (493, '0cc53abb13'),
        (503, '0cd53aaf13'), (513, '3c30000000ffffffff'), (514, '0cd53aaf13'), (524, '3c36000000ffffffff'),
    ]
    inputs = [{'frame': f, 'c2s': c} for f, c in raw_inputs]
    scn = {
        'name': name,
        'description': (
            'Act 3 Kurast Bazaar -> Ruined Temple descent and Nova clear, '
            'exercising preset room replacement, Sewers/Kurast DRLG, and Temple AI'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 556,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1200000000],
        'oracleSetGold': [2, 500000],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


def build_act5_frigid_combat() -> tuple[bytes, dict]:
    name = 'k6s4-act5-frigid-highlands-combat'
    save = w9.build_god_sorc_d2s(act=0, difficulty=0, quest_words=ALL_ACTS_UNLOCKED)
    raw_inputs = [
        (4, '030c161417'), (24, '0304160817'), (46, '0302160317'),
        (62, '13020000000f000000'), (72, '490f0000006f000000'), (76, '3c36000000ffffffff'),
        (82, '0cc60ef813'), (92, '3c30000000ffffffff'), (93, '0cc60ef813'), (102, '0cc60ef813'),
        (111, '3c36000000ffffffff'), (113, '0cb60ee813'), (123, '3c30000000ffffffff'), (124, '0cb60ee813'),
        (133, '0cb60ee813'), (142, '3c36000000ffffffff'), (144, '0cc60edd13'), (154, '3c30000000ffffffff'),
        (155, '0cc60edd13'), (164, '0cc60edd13'), (173, '3c36000000ffffffff'), (175, '0cb50edb13'),
        (185, '3c30000000ffffffff'), (186, '0cb50edb13'), (195, '0cb50edb13'), (204, '3c36000000ffffffff'),
        (206, '0caa0edc13'), (216, '3c30000000ffffffff'), (217, '0caa0edc13'), (226, '0caa0edc13'),
        (235, '3c36000000ffffffff'), (237, '0c9a0ee813'), (247, '3c30000000ffffffff'), (248, '0c9a0ee813'),
        (257, '0c9a0ee813'), (266, '3c36000000ffffffff'), (268, '0ca70ef513'), (278, '3c30000000ffffffff'),
        (279, '0ca70ef513'), (288, '0ca70ef513'), (297, '3c36000000ffffffff'), (299, '0c930ef313'),
        (309, '3c30000000ffffffff'), (310, '0c930ef313'), (319, '0c930ef313'), (328, '3c36000000ffffffff'),
        (330, '0c8e0edc13'), (340, '3c30000000ffffffff'), (341, '0c8e0edc13'), (350, '0c8e0edc13'),
        (359, '3c36000000ffffffff'), (361, '0c8c0ecc13'), (371, '3c30000000ffffffff'), (372, '0c8c0ecc13'),
        (381, '0c8c0ecc13'), (390, '3c36000000ffffffff'), (392, '0c8e0ec013'), (402, '3c30000000ffffffff'),
        (403, '0c8e0ec013'), (412, '0c8e0ec013'), (421, '3c36000000ffffffff'),
    ]
    inputs = [{'frame': f, 'c2s': c} for f, c in raw_inputs]
    scn = {
        'name': name,
        'description': (
            'Act 5 Frigid Highlands Teleport + Nova sweep exercising Demon Imp mount/teleport AI, '
            'Putrid Defiler impregnation AI, Siege Beast skills, and D2Common unit path copy'
        ),
        'seed': 12345,
        'difficulty': 0,
        'save': f'tests/fixtures/oracle/k6-s4/saves/{name}.d2s',
        'frames': 463,
        'statIds': w9.STAT_IDS,
        'oracleSetExp': [2, 1200000000],
        'oracleSetGold': [2, 500000],
        'oracleSnapshot': [2],
        'inputs': inputs,
    }
    return save, scn


BUILDERS = [
    build_necro_procs,
    build_barb_corpses_throw,
    build_sorc_death_tomes_craft,
    build_world_act12_drlg,
    build_world_act35_drlg,
    build_act1_forgotten_tower,
    build_act3_ruined_temple,
    build_act5_frigid_combat,
]


def run_headless_capture(
    oracle_root: str, save_abs: str, scn: dict, with_cover: bool,
) -> tuple[bytes, bytes]:
    cache_base = os.path.join(os.path.expanduser('~'), '.cache', 'd2oracle-runs')
    os.makedirs(cache_base, exist_ok=True)
    work = tempfile.mkdtemp(prefix='k6s4-rec-', dir=cache_base)
    try:
        scn_run = dict(scn)
        scn_run['save'] = save_abs
        if with_cover:
            scn_run['oracleCover'] = [1, int(scn['frames'])]
        scn_p = os.path.join(work, 'scenario.json')
        out_p = os.path.join(work, 'trace.ndjson')
        with open(scn_p, 'w', encoding='utf-8') as f:
            json.dump(scn_run, f)
        env = os.environ.copy()
        env['ORACLE_ROOT'] = oracle_root
        env.pop('ORACLE_PREFIX', None)
        if not env.get('WINEPREFIX'):
            env['WINEPREFIX'] = os.path.join(work, 'winepfx')
        r = subprocess.run(
            ['bash', os.path.join(REPO, 'tools', 'oracle', 'run-headless-oracle.sh'), scn_p, out_p],
            cwd=REPO, env=env, capture_output=True, text=True, errors='replace',
        )
        if r.returncode != 0:
            raise RuntimeError(
                f"{scn['name']}: run-headless-oracle.sh failed (rc={r.returncode}): {r.stderr[-600:]}"
            )
        with open(out_p, 'rb') as ft:
            trace_bytes = ft.read()
        cov_bytes = b''
        if with_cover:
            cov_p = os.path.join(out_p + '.d', 'cover.ndjson')
            with open(cov_p, 'rb') as fc:
                cov_bytes = fc.read()
        return trace_bytes, cov_bytes
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        '--record', action='store_true',
        help='Record .oracle.ndjson.gz + .coverage.ndjson.gz with 2-run determinism check',
    )
    ap.add_argument('--only', default='', help='Optional scenario name filter')
    args = ap.parse_args()

    os.makedirs(SCN_OUT_DIR, exist_ok=True)
    os.makedirs(FIX_DIR, exist_ok=True)
    os.makedirs(SAVES_DIR, exist_ok=True)

    oracle_root = os.environ.get(
        'D2_ORACLE_ROOT',
        os.path.join(os.path.expanduser('~'), '.local', 'opt', 'd2oracle'),
    )

    for builder in BUILDERS:
        save_bytes, scn = builder()
        _validate_scenario_keys(scn)
        name = scn['name']
        if args.only and name != args.only:
            continue
        save_abs = os.path.join(REPO, scn['save'])
        with open(save_abs, 'wb') as fs:
            fs.write(save_bytes)
        scn_abs = os.path.join(SCN_OUT_DIR, f'{name}.json')
        with open(scn_abs, 'w', encoding='utf-8') as fj:
            json.dump(scn, fj, indent=2)
            fj.write('\n')

        if args.record:
            trace1, _ = run_headless_capture(oracle_root, save_abs, scn, with_cover=False)
            trace2, _ = run_headless_capture(oracle_root, save_abs, scn, with_cover=False)
            if hashlib.sha256(trace1).digest() != hashlib.sha256(trace2).digest():
                raise RuntimeError(f'non-deterministic golden trace for {name}')
            trace_cov, cov1 = run_headless_capture(oracle_root, save_abs, scn, with_cover=True)
            rows_gold = [json.loads(l) for l in trace1.decode('utf-8').splitlines() if l.strip()][1:]
            rows_cov = [json.loads(l) for l in trace_cov.decode('utf-8').splitlines() if l.strip()][1:]
            if len(rows_gold) != len(rows_cov):
                raise RuntimeError(f'{name}: frame count mismatch ({len(rows_gold)} vs {len(rows_cov)})')
            for rg, rc_row in zip(rows_gold, rows_cov):
                for key in ('frame', 't0', 't1', 't3', 't4', 'gs', 'in', 's2c'):
                    if rg.get(key) != rc_row.get(key):
                        raise RuntimeError(f"{name}: frame {rg.get('frame')} {key} differs under INT3 cover")

            hdr0 = json.loads(trace1.decode('utf-8').splitlines()[0])
            if hdr0.get('source') != 'oracle' or hdr0.get('s2c') is not True:
                raise RuntimeError(f'{name}: unexpected golden header {hdr0}')

            rc_counts: dict[int, int] = {}
            for row in rows_gold:
                for entry in row.get('in', []):
                    rc = int(entry[0])
                    rc_counts[rc] = rc_counts.get(rc, 0) + 1
            if list(rc_counts.keys()) != [0]:
                raise RuntimeError(f'{name}: non-zero C2S return codes: {rc_counts}')

            cov_hdr = json.loads(cov1.decode('utf-8').splitlines()[0])
            if int(cov_hdr.get('otherThreadHits', -1)) != 0:
                raise RuntimeError(f"{name}: non-zero otherThreadHits={cov_hdr.get('otherThreadHits')}")
            if int(cov_hdr.get('entries', 0)) != 4810:
                raise RuntimeError(f"{name}: unexpected cover entries={cov_hdr.get('entries')}")

            golden_gz = gzip_deterministic(trace1)
            cov_gz = gzip_deterministic(cov1)
            with open(os.path.join(FIX_DIR, f'{name}.oracle.ndjson.gz'), 'wb') as fg:
                fg.write(golden_gz)
            with open(os.path.join(FIX_DIR, f'{name}.coverage.ndjson.gz'), 'wb') as fc:
                fc.write(cov_gz)

            print(
                f'recorded {name:34s} frames={scn["frames"]:4d} rc={rc_counts} '
                f'hits={cov_hdr["hit"]:4d} other={cov_hdr["otherThreadHits"]} '
                f'sha={hashlib.sha256(trace1).hexdigest()[:12]} '
                f'golden={len(golden_gz):7d}B cov={len(cov_gz):5d}B',
                flush=True,
            )
        else:
            print(f'wrote {name}.json and {name}.d2s ({len(save_bytes)}B)')


if __name__ == '__main__':
    main()
