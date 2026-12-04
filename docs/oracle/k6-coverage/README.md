# Milestone #37 (`[K6]` Open — Scenario-Only Real-DLL Audit): `D2Game` `2,194 / 3,331` (`65.87%`) & `D2Common` `1,322 / 1,479` (`89.38%`)

> **Milestone #37 (`[K6]`) remains open.** Primary numbers below measure **Scenario-Only Real-DLL Execution** (`INT3` function-entry hits inside genuine 1.13c `D2Game.dll` + `D2Common.dll` across committed `*.coverage.ndjson.gz` recordings, `otherThreadHits === 0`): **`3,516 / 4,810` (`73.10%`)** combined (`D2Common`: `1,322 / 1,479`, `89.38%`; `D2Game`: `2,194 / 3,331`, `65.87%`). The remaining **`1,294`** scenario-uncovered manifest VAs (`157` `D2Common` + `1,137` `D2Game`) are individually accounted for with PE-verified callers, callees, export ordinals, and dispatch tables in `docs/oracle/k6-coverage/scenario-unreached.json`. Supplemental emitter C source-text references are isolated in §4 and are **not** scenario execution evidence.

Generated and verified deterministically via:

```bash
python3 -B tools/oracle/k6/audit-dll-coverage.py
python3 -B tools/oracle/callgraph/sync-gates.py --check --strict-standins
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check
npx vitest run tests/oracle/k6/k6-scenario-coverage-registry.test.ts tests/oracle/k6/k6-showcase.test.ts
```

---

## 1. Scenario-Only Real-DLL Execution Summary (`3,516 / 4,810 = 73.10%`)

All counts below are computed deterministically against the frozen `tools/oracle/callgraph/manifest-113c.json` inventory (`1,479` `D2Common` + `3,331` `D2Game` = `4,810` server-closure functions) by `tools/oracle/k6/audit-dll-coverage.py` from raw `INT3` function-entry hits recorded inside live headless `D2Game.dll` + `D2Common.dll` (`d2host-113c.exe` + `d2oracle.dll` under Wine) across `tests/fixtures/oracle/{k1,k3,k4,k6*}/**/*.coverage.ndjson.gz`.

| Module | Manifest Total | Pre-K6 Baseline | Pre-Wave-S4 | Current Scenario DLL-Executed | Scenario-Only % | Uncovered (Registered) |
|---|---:|---:|---:|---:|---:|---:|
| **`D2Common`** | `1,479` | `838` (`56.66%`) | `1,305` (`88.24%`) | **`1,322 / 1,479`** (`+17` in `k6-s4`) | **`89.38%`** | `157` (`157` registered) |
| **`D2Game`** | `3,331` | `887` (`26.63%`) | `2,138` (`64.18%`) | **`2,194 / 3,331`** (`+56` in `k6-s4`) | **`65.87%`** | `1,137` (`1,137` registered) |
| **Combined** | `4,810` | `1,725` (`35.86%`) | `3,443` (`71.58%`) | **`3,516 / 4,810`** (`+73` in `k6-s4`) | **`73.10%`** | `1,294` (`1,294` registered) |

---

## 2. `D2Game` Scenario-Only Coverage by Subsystem (`2,194 / 3,331 = 65.87%`)

| Subsystem | Scenario Executed | Scenario Uncovered | Manifest Total | Scenario % |
|---|---:|---:|---:|---:|
| `C2S` | `77` | `3` | `80` | `96.2%` |
| `Skills` | `353` | `119` | `472` | `74.8%` |
| `Missiles` | `77` | `71` | `148` | `52.0%` |
| `MonAI` | `242` | `101` | `343` | `70.6%` |
| `Combat/SUnitDmg` | `282` | `54` | `336` | `83.9%` |
| `Items/Cube/Trade` | `217` | `93` | `310` | `70.0%` |
| `Quests` | `477` | `410` | `887` | `53.8%` |
| `DRLG/Room/SUnit` | `217` | `122` | `339` | `64.0%` |
| `Party/Player/Client` | `252` | `164` | `416` | `60.6%` |
| **Total `D2Game`** | **`2,194`** | **`1,137`** | **`3,331`** | **`65.87%`** |

### Scenario-Uncovered Reason Registry (`docs/oracle/k6-coverage/scenario-unreached.json`)

Every remaining scenario-uncovered manifest VA across **both** `D2Game` (`1,137`) and `D2Common` (`157`) is registered in `docs/oracle/k6-coverage/scenario-unreached.json` (`1,294` entries total), cross-checked directly against `D2Game.dll` and `D2Common.dll` PE32 disassembly, export ordinals, `.text`-anchored dispatch tables, `.text` `imm32` pointer installs, and `manifest-113c.json`:

| Module | Category | Structural | Count |
|---|---|---|---:|
| `D2Common` | `pre_frame1_game_create_init` | `true` | `2` |
| `D2Common` | `multiplayer_party_hostility_trade_chat` | `true` | `7` |
| `D2Common` | `noop_or_const_return_stub` | `true` | `2` |
| `D2Common` | `debug_logging_or_realm_event` | `true` | `1` |
| `D2Common` | `sp_unreached_drlg_collision_or_path` | `false` | `46` |
| `D2Common` | `sp_unreached_d2common_items_or_inventory` | `false` | `60` |
| `D2Common` | `sp_unreached_d2common_units_skills_or_chat` | `false` | `35` |
| `D2Common` | `sp_unreached_d2common_datatables` | `false` | `4` |
| `D2Game` | `pre_frame1_game_create_init` | `true` | `118` |
| `D2Game` | `outside_game_update_frame_cover_window` | `true` | `20` |
| `D2Game` | `post_frame_disconnect_save_teardown` | `true` | `60` |
| `D2Game` | `multiplayer_party_hostility_trade_chat` | `true` | `116` |
| `D2Game` | `noop_or_const_return_stub` | `true` | `33` |
| `D2Game` | `debug_logging_or_realm_event` | `true` | `5` |
| `D2Game` | `sp_unreached_quest_or_act_event` | `false` | `240` |
| `D2Game` | `sp_unreached_object_or_item_or_npc` | `false` | `218` |
| `D2Game` | `sp_unreached_skill_or_missile` | `false` | `193` |
| `D2Game` | `sp_unreached_monster_ai_or_umod` | `false` | `134` |
| **Total Registered** | **14 categories across 18 rows (`364` structural, `930` SP long-tail)** | — | **`1,294`** |

---

## 3. `[K6]` Headless 1.13c DLL Golden Scenario Suites (`34` Scenarios)

All `34` K6 golden scenarios (`k6`: `7`, `k6-s2`: `8`, `k6-s2c`: `3`, `k6-s3`: `8`, `k6-s4`: `8`) were executed against genuine 1.13c `D2Game.dll` + `D2Common.dll` under Wine (`d2host-113c.exe` + `d2oracle.dll`), verified 2-run SHA-256 identical with `otherThreadHits === 0`, `hdr.source === "oracle"`, and `hdr.s2c === true`. Longitudinal replay parity for the initial `23` suites (`k6`, `k6-s2`, `k6-s3`, `31,453` frames) is tracked in `tests/fixtures/oracle/{k6,k6-s2,k6-s3}/horizons.json` (repo-reported zero `F3+` runtime execution gap (see #2029); `F1..F2` setup exemptions live in `docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json`). Wave `k6-s4` adds `8` real-DLL SP gameplay scenarios (`5,107` frames, zero C emitters) covering `+73` net-new real-DLL manifest functions over the `26`-scenario `k6`/`k6-s2`/`k6-s2c`/`k6-s3` suite (`+56` `D2Game`, `+17` `D2Common`).

| Suite | Scenario | Frames | `D2Common` Hits | `D2Game` Hits | Coverage Focus |
|---|---|---:|---:|---:|---|
| `k6` | `k6-bloodmoor-consumables-auras-combat` | `380` | `609` | `487` | Combat, potions, auras |
| `k6` | `k6-act3-consumables-quest` | `140` | `397` | `329` | Act 3 Golden Bird / Lam Esen's Tome consumables |
| `k6` | `k6-druid-skills` | `390` | `719` | `529` | Druid skill tree (`221..250`), summons, shapeshifting |
| `k6` | `k6-assassin-skills` | `390` | `745` | `582` | Assassin skill tree (`251..280`), traps, charge-ups |
| `k6` | `k6-items-potions-belt-combat` | `340` | `716` | `568` | Belt/inventory/equip/swap/TP scroll/gold & combat |
| `k6` | `k6-town-npc-gamble-waypoint` | `275` | `578` | `413` | Stash, Cube, Waypoint, Vendor repair/sell, Gamble, Merc |
| `k6` | `k6-nightmare-bloodmoor-combat` | `360` | `577` | `493` | Nightmare Champion/Unique monster UMods & missile AI |
| `k6-s2` | `k6s2-amazon-skills` | `715` | `762` | `598` | Amazon bow/javelin/passive skills |
| `k6-s2` | `k6s2-sorceress-skills` | `680` | `742` | `623` | Sorceress fire/lightning/cold skills |
| `k6-s2` | `k6s2-necromancer-skills` | `775` | `763` | `663` | Necromancer curses/poison/bone/summons |
| `k6-s2` | `k6s2-paladin-skills` | `775` | `741` | `575` | Paladin combat skills & defensive/offensive auras |
| `k6-s2` | `k6s2-barbarian-skills` | `665` | `775` | `591` | Barbarian warcries, masteries & combat skills |
| `k6-s2` | `k6s2-act2-sewers-cube-merc` | `1,290` | `809` | `643` | Act 2 Lut Gholein Sewers, Cube transmutation, Act 2 Merc |
| `k6-s2` | `k6s2-act4-hell-chaos-shrines` | `1,225` | `896` | `759` | Hell Act 4 River of Flame, Chaos Sanctuary, Shrines |
| `k6-s2` | `k6s2-act5-harrogath-shenk-anya` | `860` | `828` | `760` | Act 5 Harrogath, Bloody Foothills, Shenk & Anya |
| `k6-s2c` | `k6s2c-act1-repair-merc-intro` | `660` | `780` | `668` | Broken buckler repair at Charsi (`0x7D`), level-up skill proc (`0x9A`), Act 1 Rogue merc XP (`0xA1`) |
| `k6-s2c` | `k6s2c-act5-evilhut` | `270` | `529` | `470` | Act 5 Frigid Highlands Evil Hut unit sync (`0x98`) |
| `k6-s2c` | `k6s2c-nm-merc-expword` | `440` | `635` | `510` | Nightmare Blood Moor combat yielding 16-bit merc XP (`0xA2`) |
| `k6-s3` | `k6s3-act1-bosses-cowlevel-imbue` | `1,611` | `924` | `877` | Secret Cow Level, Charsi Imbue, Andariel boss kill |
| `k6-s3` | `k6s3-act2-bosses-staff-duriel` | `3,028` | `932` | `924` | Radament, Horadric Staff orifice, Summoner & Duriel |
| `k6-s3` | `k6s3-act3-council-mephisto-quests` | `2,001` | `914` | `902` | Khalim's Will flail, Travincal Council & Mephisto |
| `k6-s3` | `k6s3-act4-izual-hellforge-diablo` | `4,217` | `931` | `879` | Izual, Hellforge Soulstone, 5 Chaos Seals & Diablo |
| `k6-s3` | `k6s3-act5-shenk-anya-ancients-baal` | `6,547` | `940` | `994` | Shenk, Larzuk Socket, Anya, 3 Ancients, 5 Waves & Baal |
| `k6-s3` | `k6s3-druid-full-30-skills` | `1,475` | `859` | `750` | 30-skill Druid deep combat & summon progression |
| `k6-s3` | `k6s3-assassin-full-30-skills` | `1,480` | `835` | `770` | 30-skill Assassin traps, shadows & finishers |
| `k6-s3` | `k6s3-crafting-runewords-c2s-monai` | `1,834` | `956` | `731` | Runewords, unsocket, rare upgrade, merc revive, Akara respec |
| `k6-s4` | `k6s4-combat-procs-necro-events` | `860` | `729` | `616` | Bone Armor, Blood Golem damage/life share, Iron Maiden, Life Tap, unique procs, Poison/Corpse Explosion, Revive, Unsummon |
| `k6-s4` | `k6s4-barb-corpses-throw-procs` | `550` | `733` | `561` | Throw, Double Throw, Throwing Mastery, Crushing Blow, Knockback, Flee, Slow, Find Potion, Find Item, Grim Ward |
| `k6-s4` | `k6s4-death-corpse-c2s-tomes-craft` | `710` | `807` | `639` | Scroll-to-tome auto-stack, Crafted/Set/LowQual item generation, Energy Shield, Inferno, player death, `0x41` resurrect |
| `k6-s4` | `k6s4-world-act12-drlg-eclipse` | `447` | `614` | `433` | Act 1 & Act 2 11-zone waypoint tour, Jail/Crypts/Orifice DRLG, Ghostly mods, Lost City Tainted Sun timer |
| `k6-s4` | `k6s4-world-act35-drlg-quests` | `481` | `684` | `507` | Act 3 & Act 5 12-zone waypoint tour, Kurast jungle borders, Ice Caves/Baal Keep DRLG, Act 5 Q3 callbacks, Sand Maggot AI |
| `k6-s4` | `k6s4-act1-forgotten-tower-crawl` | `1,040` | `754` | `588` | Black Marsh -> Forgotten Tower -> Cellar L1..L5 full descent & Nova clear, Crypts presets, Act 1 Q3/Q5 callbacks |
| `k6-s4` | `k6s4-act3-ruined-temple-crawl` | `556` | `693` | `560` | Kurast Bazaar -> Ruined Temple descent & Nova clear, preset room replacement, Sewers/Kurast DRLG, Temple AI |
| `k6-s4` | `k6s4-act5-frigid-highlands-combat` | `463` | `628` | `506` | Frigid Highlands Teleport + Nova sweep, Imp mount/teleport AI, Putrid Defiler impregnation AI, Siege Beast skills |

---

## 4. Supplemental (Non-Scenario): Emitter C Source-Referenced VAs

Separately from live gameplay scenarios, `tools/oracle/k6/audit-dll-coverage.py` scans `tools/oracle/vectors/*.c`, `tools/oracle/k6*/*.c`, `tools/oracle/vectors/requests/*.req.json`, and the `D2Common` ordinal table for manifest VA literals (`0x6F[CD]xxxxx`):

- `D2Common` source-referenced VAs: `1,479` of `1,479` manifest VAs (source-text reference count; **not** scenario execution).
- `D2Game` source-referenced VAs: `3,323` of `3,331` manifest VAs (`99.76%`; source-text reference count; **not** scenario execution).
- Informational combined Scenario-or-Emitter count: `D2Common` `1,479` of `1,479`, `D2Game` `3,331` of `3,331`. This combined figure is **not** scenario execution coverage and does not close Milestone #37 (`[K6]`). Actual per-function differential vector execution and depth are verified separately by each emitter's dual-wired vector test gate under `tests/oracle/k6*/`.
