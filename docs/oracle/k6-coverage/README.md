# Milestone #37 (`[K6]` — Scenario-Only Real-DLL Audit & Zero-Gap Replay): `D2Game` `2,194 / 3,331` (`65.87%`) & `D2Common` `1,322 / 1,479` (`89.38%`)

> **Milestone #37 (`[K6]`)** covers `#2028`, `#2029`, `#2030`, and `#2035`; issue and milestone state is tracked in the issue tracker, and the commands below re-verify every number on this page. Primary numbers below measure **Scenario-Only Real-DLL Execution** (`INT3` function-entry hits inside genuine 1.13c `D2Game.dll` + `D2Common.dll` across committed `*.coverage.ndjson.gz` recordings, `otherThreadHits === 0`): **`3,516 / 4,810` (`73.10%`)** combined (`D2Common`: `1,322 / 1,479`, `89.38%`; `D2Game`: `2,194 / 3,331`, `65.87%`). The remaining **`1,294`** scenario-uncovered manifest VAs (`157` `D2Common` + `1,137` `D2Game`) are individually accounted for with PE-verified callers, callees, export ordinals, and dispatch tables in `docs/oracle/k6-coverage/scenario-unreached.json`. All `23 / 23` longitudinal K6 replay suites (`31,453` frames) pass with zero frame divergence and full-AST-gated `f3Gap = (C: 0, G: 0)` (`4,804` bound kernel symbols, `4,810` legitimate leading VA hits, `0` hand-placed `hitD2*Va113c` calls) under frozen `F1..F2` pre-boot exemptions (`1,498` scenario×VA entries / `304` distinct VAs, zero additions). Supplemental emitter C source-text references are isolated in §4 and are **not** scenario execution evidence.

Generated and verified deterministically via:

```bash
python3 -B tools/oracle/k6/audit-dll-coverage.py
python3 -B tools/oracle/callgraph/sync-gates.py --check --strict-standins
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check
npx vitest run tests/oracle/k6/va-trace-instrumentation.test.ts tests/oracle/k6/k6-scenario-coverage-registry.test.ts tests/oracle/k6/k6-showcase.test.ts tests/oracle/milestone-scope-gates.test.ts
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

All `34` K6 golden scenarios (`k6`: `7`, `k6-s2`: `8`, `k6-s2c`: `3`, `k6-s3`: `8`, `k6-s4`: `8`) were executed against genuine 1.13c `D2Game.dll` + `D2Common.dll` under Wine (`d2host-113c.exe` + `d2oracle.dll`), verified 2-run SHA-256 identical with `otherThreadHits === 0`, `hdr.source === "oracle"`, and `hdr.s2c === true`. Longitudinal replay parity for the initial `23` suites (`k6`, `k6-s2`, `k6-s3`, `31,453` frames) is tracked in `tests/fixtures/oracle/{k6,k6-s2,k6-s3}/horizons.json` and verified with zero frame divergence, full-AST-gated `0` hand-placed `hitD2*Va113c` calls (`tools/oracle/callgraph/instrument-va-trace.py --check`), and `f3Gap = (C: 0, G: 0)` across all `23 / 23` scenarios (`#2029` closed); frozen `F1..F2` pre-boot setup exemptions live in `docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json` (`1,498` entries / `304` distinct VAs, zero additions). Wave `k6-s4` adds `8` real-DLL SP gameplay scenarios (`5,107` frames, zero C emitters) covering `+73` net-new real-DLL manifest functions over the `26`-scenario `k6`/`k6-s2`/`k6-s2c`/`k6-s3` suite (`+56` `D2Game`, `+17` `D2Common`).

| Suite | Scenario | Frames | `D2Common` Hits | `D2Game` Hits | Strict / Pos Parity | `F3+` Gap (`C / G`) | Pre-boot `F1..F2` Gap (`C / G`) | Coverage Focus |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `k6` | `k6-bloodmoor-consumables-auras-combat` | `380` | `609` | `487` | `380 / 380` | `0 / 0` | `0 / 0` | Combat, potions, auras |
| `k6` | `k6-act3-consumables-quest` | `140` | `397` | `329` | `140 / 140` | `0 / 0` | `5 / 6` | Act 3 Golden Bird / Lam Esen's Tome consumables |
| `k6` | `k6-druid-skills` | `390` | `719` | `529` | `390 / 390` | `0 / 0` | `65 / 27` | Druid skill tree (`221..250`), summons, shapeshifting |
| `k6` | `k6-assassin-skills` | `390` | `745` | `582` | `390 / 390` | `0 / 0` | `20 / 22` | Assassin skill tree (`251..280`), traps, charge-ups |
| `k6` | `k6-items-potions-belt-combat` | `340` | `716` | `568` | `340 / 340` | `0 / 0` | `27 / 15` | Belt/inventory/equip/swap/TP scroll/gold & combat |
| `k6` | `k6-town-npc-gamble-waypoint` | `275` | `578` | `413` | `275 / 275` | `0 / 0` | `0 / 0` | Stash, Cube, Waypoint, Vendor repair/sell, Gamble, Merc |
| `k6` | `k6-nightmare-bloodmoor-combat` | `360` | `577` | `493` | `360 / 360` | `0 / 0` | `2 / 9` | Nightmare Champion/Unique monster UMods & missile AI |
| `k6-s2` | `k6s2-amazon-skills` | `715` | `762` | `598` | `715 / 715` | `0 / 0` | `5 / 7` | Amazon bow/javelin/passive skills |
| `k6-s2` | `k6s2-sorceress-skills` | `680` | `742` | `623` | `680 / 680` | `0 / 0` | `62 / 27` | Sorceress fire/lightning/cold skills |
| `k6-s2` | `k6s2-necromancer-skills` | `775` | `763` | `663` | `775 / 775` | `0 / 0` | `37 / 18` | Necromancer curses/poison/bone/summons |
| `k6-s2` | `k6s2-paladin-skills` | `775` | `741` | `575` | `775 / 775` | `0 / 0` | `89 / 39` | Paladin combat skills & defensive/offensive auras |
| `k6-s2` | `k6s2-barbarian-skills` | `665` | `775` | `591` | `665 / 665` | `0 / 0` | `42 / 15` | Barbarian warcries, masteries & combat skills |
| `k6-s2` | `k6s2-act2-sewers-cube-merc` | `1,290` | `809` | `643` | `1,290 / 1,290` | `0 / 0` | `3 / 2` | Act 2 Lut Gholein Sewers, Cube transmutation, Act 2 Merc |
| `k6-s2` | `k6s2-act4-hell-chaos-shrines` | `1,225` | `896` | `759` | `1,225 / 1,225` | `0 / 0` | `7 / 11` | Hell Act 4 River of Flame, Chaos Sanctuary, Shrines |
| `k6-s2` | `k6s2-act5-harrogath-shenk-anya` | `860` | `828` | `760` | `860 / 860` | `0 / 0` | `9 / 11` | Act 5 Harrogath, Bloody Foothills, Shenk & Anya |
| `k6-s2c` | `k6s2c-act1-repair-merc-intro` | `660` | `780` | `668` | `—` | `—` | `—` | Broken buckler repair at Charsi (`0x7D`), level-up skill proc (`0x9A`), Act 1 Rogue merc XP (`0xA1`) |
| `k6-s2c` | `k6s2c-act5-evilhut` | `270` | `529` | `470` | `—` | `—` | `—` | Act 5 Frigid Highlands Evil Hut unit sync (`0x98`) |
| `k6-s2c` | `k6s2c-nm-merc-expword` | `440` | `635` | `510` | `—` | `—` | `—` | Nightmare Blood Moor combat yielding 16-bit merc XP (`0xA2`) |
| `k6-s3` | `k6s3-act1-bosses-cowlevel-imbue` | `1,611` | `924` | `877` | `1,611 / 1,611` | `0 / 0` | `4 / 7` | Secret Cow Level, Charsi Imbue, Andariel boss kill |
| `k6-s3` | `k6s3-act2-bosses-staff-duriel` | `3,028` | `932` | `924` | `3,028 / 3,028` | `0 / 0` | `6 / 9` | Radament, Horadric Staff orifice, Summoner & Duriel |
| `k6-s3` | `k6s3-act3-council-mephisto-quests` | `2,001` | `914` | `902` | `2,001 / 2,001` | `0 / 0` | `0 / 7` | Khalim's Will flail, Travincal Council & Mephisto |
| `k6-s3` | `k6s3-act4-izual-hellforge-diablo` | `4,217` | `931` | `879` | `4,217 / 4,217` | `0 / 0` | `24 / 13` | Izual, Hellforge Soulstone, 5 Chaos Seals & Diablo |
| `k6-s3` | `k6s3-act5-shenk-anya-ancients-baal` | `6,547` | `940` | `994` | `6,547 / 6,547` | `0 / 0` | `2 / 8` | Shenk, Larzuk Socket, Anya, 3 Ancients, 5 Waves & Baal |
| `k6-s3` | `k6s3-druid-full-30-skills` | `1,475` | `859` | `750` | `1,475 / 1,475` | `0 / 0` | `41 / 20` | 30-skill Druid deep combat & summon progression |
| `k6-s3` | `k6s3-assassin-full-30-skills` | `1,480` | `835` | `770` | `1,480 / 1,480` | `0 / 0` | `18 / 18` | 30-skill Assassin traps, shadows & finishers |
| `k6-s3` | `k6s3-crafting-runewords-c2s-monai` | `1,834` | `956` | `731` | `1,834 / 1,834` | `0 / 0` | `4 / 8` | Runewords, unsocket, rare upgrade, merc revive, Akara respec |
| `k6-s4` | `k6s4-combat-procs-necro-events` | `860` | `729` | `616` | `—` | `—` | `—` | Bone Armor, Blood Golem damage/life share, Iron Maiden, Life Tap, unique procs, Poison/Corpse Explosion, Revive, Unsummon |
| `k6-s4` | `k6s4-barb-corpses-throw-procs` | `550` | `733` | `561` | `—` | `—` | `—` | Throw, Double Throw, Throwing Mastery, Crushing Blow, Knockback, Flee, Slow, Find Potion, Find Item, Grim Ward |
| `k6-s4` | `k6s4-death-corpse-c2s-tomes-craft` | `710` | `807` | `639` | `—` | `—` | `—` | Scroll-to-tome auto-stack, Crafted/Set/LowQual item generation, Energy Shield, Inferno, player death, `0x41` resurrect |
| `k6-s4` | `k6s4-world-act12-drlg-eclipse` | `447` | `614` | `433` | `—` | `—` | `—` | Act 1 & Act 2 11-zone waypoint tour, Jail/Crypts/Orifice DRLG, Ghostly mods, Lost City Tainted Sun timer |
| `k6-s4` | `k6s4-world-act35-drlg-quests` | `481` | `684` | `507` | `—` | `—` | `—` | Act 3 & Act 5 12-zone waypoint tour, Kurast jungle borders, Ice Caves/Baal Keep DRLG, Act 5 Q3 callbacks, Sand Maggot AI |
| `k6-s4` | `k6s4-act1-forgotten-tower-crawl` | `1,040` | `754` | `588` | `—` | `—` | `—` | Black Marsh -> Forgotten Tower -> Cellar L1..L5 full descent & Nova clear, Crypts presets, Act 1 Q3/Q5 callbacks |
| `k6-s4` | `k6s4-act3-ruined-temple-crawl` | `556` | `693` | `560` | `—` | `—` | `—` | Kurast Bazaar -> Ruined Temple descent & Nova clear, preset room replacement, Sewers/Kurast DRLG, Temple AI |
| `k6-s4` | `k6s4-act5-frigid-highlands-combat` | `463` | `628` | `506` | `—` | `—` | `—` | Frigid Highlands Teleport + Nova sweep, Imp mount/teleport AI, Putrid Defiler impregnation AI, Siege Beast skills |
| **Longitudinal Totals (`23` replay)** | **`23 / 23` stepped suites** | **`31,453`** | — | — | **`31,453 / 31,453`** | **`0 / 0`** | **`472 / 299` (`771`)** | Zero frame divergence & zero stepped `F3+` VA gaps across all `23 / 23` suites |

#### Pre-boot `F1..F2` Exemption Freeze & Boot-Hydration Window Transparency Note

- **Cryptographically Frozen Exemption Registry**: `docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json` is permanently frozen (`23` scenarios, `1,498` scenario×VA entries = `652` `D2Common` + `846` `D2Game`, `304` distinct VAs = `183` `D2Common` + `121` `D2Game`, `304` `vaMetadata` entries; `rawSha256 = 17ac902b52a3151ff2cd97b55011a42dd83a5d9604d75c823adb848e44afbc03`, `canonicalSha256 = 2710be1fa678e221421c8d6069b1f3a4e68b951664d6e3a6da2150f4dd740429`). Every load enforces both SHA-256 digests and exact counts via `verifyK6PrebootExemptionsFreeze113c` in `tools/oracle/k6/k6-runtime-exec-exemptions.ts` and `tests/oracle/milestone-scope-gates.test.ts` Block 5.
- **Boot-Hydration Window Transparency**: In the replay runners, `beginVaTrace113c()` remains positioned before `bootFromSnapshot113c()` (unchanged under `#2029` scope), so TS VA execution covers both snapshot hydration at boot frame `2` and stepped gameplay frames `F3..lastGoldenFrame`. The Pass 2 TypeScript Compiler API full-AST gate (`tools/oracle/callgraph/audit-va-trace-ast.mjs`) parses every source file of the repository and accepts `hitD2*Va113c` only as the auto-instrumented leading statements of manifest-bound kernel symbols (`0` hand-placed calls in the tree). What that gate does and does not establish is listed in the next note.

#### VA-Trace Gate: What It Establishes and What Stays Open

`python3 -B tools/oracle/callgraph/instrument-va-trace.py --check` is a static gate plus a hardened recorder. It is not a runtime sandbox.

- **By construction**: `src/d2kern-113c/va-trace-113c.ts` records hits in module-private typed arrays (`Uint8Array` / `Uint32Array`), uses zero uncaptured globals at run time, builds the returned `Set<string>` through load-time-captured primitives, cross-checks result cardinality, and verifies both prototype chains and own-descriptor identity (blocking stateful getters and `toJSON` / `Symbol.species` hijacks) of the `Set`, `%SetIteratorPrototype%`, `Map`, `%MapIteratorPrototype%`, `Array`, `%ArrayIteratorPrototype%`, `%IteratorPrototype%`, `Number`, `String`, `Boolean`, `parseInt`, `Error`, `Buffer`, `JSON`, and `Object` bindings and prototype methods used by trace consumers inside `endVaTrace113c()`, so replacing shared builtin methods after module evaluation fails loudly instead of silently forging or altering recorded addresses (`tests/oracle/k6/va-trace-gate-redteam-r2.test.ts` runs such patches in child processes).
- **By pinning**: the content digest of `va-trace-113c.ts`; the kernel symbols reachable from every non-test file that drives the trace PLUS the exact content SHA-256 of all 22 core K6 replay, exemption, showcase, CI-gate, and Vite/Vitest config/setup trust-chain files (`tools/oracle/callgraph/va-trace-harness-pins.json`), with Vitest `setupFiles` and pinned non-test K6 drivers importing `va-trace-113c.ts` statically required to load `src/d2kern-113c/va-trace-113c.ts` as their very first non-`node:` static import so builtin primitives are captured before any setup or application module evaluates; and each individually accepted statement that trips a general code-shape rule (`tools/oracle/callgraph/va-trace-gate-allowlist.json`, deduplicated and pinned to exact `enclosingSymbol`, exact statement text, and exact occurrence `count` so missing symbols, duplicates, relocated statements, stale entries, and statement cloning all fail closed, never applicable to a hit-API violation, with `DYNAMIC_IMPORT`, `DYNAMIC_EVAL`, and `src/client/` `META_ACCESS` files transitively importer-restricted and unreachable from trace drivers and Vitest setup closures).
- **By default-deny static rules**: every source file under the repository root is parsed; outside the kernel nothing may import or name the hit functions; every relative specifier must resolve at gate time to an audited file or data asset (rejecting unresolved imports, relative `node_modules` imports, and symlink escapes); non-relative specifiers must be allowlisted Node builtins (rejecting `module`, `vm`, `inspector`, `repl`, `v8`) or declared non-loader dependencies (rejecting `tsx`, `vite` outside `vite.config.ts`, `@vitest/coverage-v8`, `esbuild`, `rollup`, `ts-node`, etc.), `'vitest'` outside test files, non-config `vitest/*` subpaths, and dynamic/CJS/re-exported `vitest` imports; `package.json` `imports`/`exports`/`workspaces`/`browser`/`main`/`module`, `tsconfig` `paths`/`baseUrl`/`rootDirs`/`jsxImportSource`/`plugins`/`typeRoots` (and path-like `types`), `vitest.workspace.*` / `vitest.projects.*` (all extensions), shadow/non-root `vitest.config.*` / `vite.config.*`, bundler/test-runner remap/plugin/transform/define/`execArgv`/`poolOptions`/`env`/non-builtin-`environment`/non-builtin-`pool` config (including shorthand, computed, spread, `export ... from` re-exports, CJS `require`/`module.exports`, and helper-imported config), and unverified `setupFiles`/`globalSetup` entries are rejected; dynamic-code primitives, Vite SSR-loader APIs, Vitest `vi`/`vitest` value-flow escapes (only direct static member reads of allowlisted methods inside test files), `expect` value-flow escapes and `expect.{extend,addEqualityTesters,addSnapshotSerializer}`, `vi.{mock,doMock,unmock,doUnmock,importActual,importMock,hoisted,stubGlobal}` and restricted `vi.spyOn` (forbidden across all `tests/oracle/k6*`, `milestone-scope-gates.test.ts`, non-test files, and builtins/globals/prototypes/Node builtin modules), reflection (`Reflect`, `Proxy`, `getPrototypeOf`, `setPrototypeOf`, `getOwnPropertyDescriptor(s)`, `getOwnPropertyNames`, `getOwnPropertySymbols`), `process.binding`/`_linkedBinding`, binding and assignment destructuring (including TS wrapper expressions and run-time-keyed destructuring), global-object escapes (including `.valueOf()` and `window` chains), writes via assignments or `for..of`/`for..in` to `.prototype`, builtin globals (bare or via `globalThis.<Builtin>`), or Node builtin module namespaces, direct invocations (call, tagged template, or `new`) on `.prototype` objects, aliased/spread `Object.{defineProperty,defineProperties,assign}`, untracked value escapes of immutable builtins or Node builtin modules (with `expect` matcher arguments scoped strictly to unshadowed `expect(...)` chains in non-K6 tests and primitive coercion callbacks restricted strictly to fresh inline array expressions), and dynamic indexing on functions/bound functions/Vitest mock functions/builtins/Node builtin modules/empty object literals are rejected across all audited files.

Open theoretical limits of static analysis (a parser cannot decide these in general; they rest on code review or runtime environment):

1. A run-time-keyed member read chained through an ordinary non-literal non-function object (for example `const o = { a: 1 }; o[k1][k2]`) can still reach `Function` via `Object.prototype.constructor` in any audited file without a runtime sandbox.
2. An external patch to shared builtins executed before `va-trace-113c.ts` is first evaluated: Vitest `setupFiles` and K6 replay drivers are statically required to import `va-trace-113c.ts` as their very first non-`node:` static import (so all in-repo Vitest/replay setup closures execute post-load where `endVaTrace113c()` catches tampering via cardinality + own-descriptor identity and prototype chains across `Set`/`%SetIteratorPrototype%`/`Map`/`%MapIteratorPrototype%`/`Array`/`%ArrayIteratorPrototype%`/`%IteratorPrototype%`/`Number`/`String`/`Boolean`/`parseInt`/`Error`/`Buffer`/`JSON`/`Object`), but an external pre-load hook outside the audited graph (e.g. `NODE_OPTIONS` or a manual script run before load) that keeps count and own-descriptor identities consistent before module load is not detectable in-process.
3. Semantic misuse inside permitted boundaries: one manifest-bound kernel function calling another manifest-bound kernel function with fabricated arguments, or an unpinned non-K6 harness calling a bound kernel function already in its pinned import list (all 22 core K6 replay, exemption, showcase, CI-gate, and Vite/Vitest config/setup files are additionally content-pinned by SHA-256).
4. Code outside the audited graph: package contents under `node_modules`, a source file overwritten on disk at run time before it is imported, files in unwalked directories executed by hand, and process-level hooks (`NODE_OPTIONS`, loader flags).
5. The gate script and its two JSON pin files are the trust root; changes to them are visible only in code review.

---

## 4. Supplemental (Non-Scenario): Emitter C Source-Referenced VAs

Separately from live gameplay scenarios, `tools/oracle/k6/audit-dll-coverage.py` scans `tools/oracle/vectors/*.c`, `tools/oracle/k6*/*.c`, `tools/oracle/vectors/requests/*.req.json`, and the `D2Common` ordinal table for manifest VA literals (`0x6F[CD]xxxxx`):

- `D2Common` source-referenced VAs: `1,479` of `1,479` manifest VAs (source-text reference count; **not** scenario execution).
- `D2Game` source-referenced VAs: `3,323` of `3,331` manifest VAs (`99.76%`; source-text reference count; **not** scenario execution).
- Informational combined Scenario-or-Emitter count: `D2Common` `1,479` of `1,479`, `D2Game` `3,331` of `3,331`. This combined figure is **not** scenario execution coverage and is not used as closure evidence for Milestone #37 (`[K6]`). Actual per-function differential vector execution and depth are verified separately by each emitter's dual-wired vector test gate under `tests/oracle/k6*/`.
