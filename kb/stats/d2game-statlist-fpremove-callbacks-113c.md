# D2Game.dll Stat-List `fpRemove` Callbacks — Full Registration Sweep And Kernel Dispatch Map (v1.13c)

## Summary

`D2Common.dll` `0x6FD8A3B0` (`STATLIST_UnlinkSubListInternal`) ends by calling the removed
sub-list's `fpRemove (+0x38)` for **any** non-null pointer, with no allow-list:

```asm
6fd8a59d: mov    eax, DWORD PTR [esp+0x14]     ; saved pSubList->pUnit
6fd8a5a1: test   eax, eax
6fd8a5a5: je     0x6fd8a5b8
6fd8a5a7: mov    eax, DWORD PTR [ebp+0x38]     ; pSubList->fpRemove
6fd8a5aa: test   eax, eax
6fd8a5ac: je     0x6fd8a5b8
6fd8a5ae: mov    edx, DWORD PTR [ebp+0x14]     ; dwStateNo
6fd8a5b1: mov    ecx, DWORD PTR [esp+0xc]      ; pUnit
6fd8a5b5: push   ebp                           ; pSubList
6fd8a5b6: call   eax                           ; __fastcall(ecx = pUnit, edx = nState, [esp+4] = pSubList)
```

`fpRemove` is written only by `D2Common.#10911` (`0x6FD87D70`: `mov [eax+0x38], ecx`). `D2Game.dll`
imports it through IAT `0x6FD184D0` / thunk `0x6FC2A75A`.

## Registration Sweep (`samples/d2/D2Game.dll`)

### Direct `#10911` callers (thunk `0x6FC2A75A`, 34 call sites)

| `fpRemove` VA | Call site(s) |
| --- | --- |
| `0x6FC58E60` | `0x6FC5E64D` |
| `0x6FC62290` | `0x6FC644CB` |
| `0x6FC64A60` | `0x6FC66305` |
| `0x6FCB0F00` | `0x6FCB5412` |
| `0x6FCB0F10` | `0x6FCB5CA0` |
| `0x6FCB14F0` | `0x6FCB51B3` |
| `0x6FCB8950` | `0x6FCB999D` |
| `0x6FCBF7A0` | 23 sites (`0x6FC475CA`, `0x6FC48B79`, `0x6FC48F57`, `0x6FC49319`, `0x6FC5E9E1`, `0x6FC5ED4A`, `0x6FC65E0C`, `0x6FC65F9C`, `0x6FC6612E`, `0x6FC8D605`, `0x6FCBFFC1`, `0x6FCC0347`, …) |
| `0x6FCEB1A0` | `0x6FCEFEFF` |
| `0x6FCFB4C0` | `0x6FCFC86A` |
| `0x6FCFBD90` | `0x6FCFDBEE` |
| register operand | `0x6FCC0358` (inside `0x6FCC00B0`, see below) |

### Through `STATES_CreateOrUpdateAuraStatList` (`0x6FCC00B0`)

`0x6FCC00B0` takes a `0x24`-byte setup struct and forwards `pSetup->fpRemove (+0x20)`, defaulting to
`0x6FCBF7A0` when it is null:

```asm
6fcc033a: mov    edi, DWORD PTR [edi+0x20]     ; pSetup->fpRemove
6fcc033d: test   edi, edi
6fcc033f: jne    0x6fcc0356
6fcc0341: push   0x6fcbf7a0                    ; default: STATES_OnTimedStateRemoved
6fcc0346: push   esi
6fcc0347: call   0x6fc2a75a
...
6fcc0356: push   edi
6fcc0357: push   esi
6fcc0358: call   0x6fc2a75a
```

Its 24 callers store these immediates into `+0x20` of the setup struct:

| `fpRemove` VA | Caller (`call 0x6fcc00b0` at) | Store |
| --- | --- | --- |
| `0x6FC2C000` | `0x6FC2C690` (`SrvDo 131` Impregnate) | `0x6FC2C688: mov [esp+0x2c], 0x6fc2c000` |
| `0x6FC47190` | `0x6FC48531` | `0x6FC48529` |
| `0x6FC622B0` | `0x6FC629D8` | `0x6FC629D0` |
| `0x6FC6EB90` | `0x6FC70C47` | — |
| `0x6FC6EBE0` | `0x6FC71E44` | — |
| `0x6FC70130` | `0x6FCB3910` | — |
| `0x6FCB8450` | `0x6FCBA22C` | — |
| `0x6FCBF7A0` | `0x6FCB4C07` | — |
| `0x6FC8A900` / `0x6FC8A930` | `0x6FC8A9C2` (shrine helper `0x6FC8A960`, fifth stack argument copied to `+0x20`) | `0x6FC8ACA3: push 0x6fc8a900` (stamina shrine), `0x6FC8AB69: push 0x6fc8a930` (timed shrines) |

Distinct `fpRemove` callbacks: **20** (`0x6FC2C000`, `0x6FC47190`, `0x6FC58E60`, `0x6FC62290`,
`0x6FC622B0`, `0x6FC64A60`, `0x6FC6EB90`, `0x6FC6EBE0`, `0x6FC70130`, `0x6FC8A900`, `0x6FC8A930`,
`0x6FCB0F00`, `0x6FCB0F10`, `0x6FCB14F0`, `0x6FCB8450`, `0x6FCB8950`, `0x6FCBF7A0`, `0x6FCEB1A0`,
`0x6FCFB4C0`, `0x6FCFBD90`).

## Callback Bodies Verified For `#2083` & `#2094`

- `0x6FC2C000` (`STATES_OnRemoveImpregnatedSpawn`): clears gfx state `nState`
  (`D2Common.#10945(pUnit, nState, 0)` at `0x6FC2C00A`); reads the removed sub-list's skill record
  (`0x6FC2AE62(pSubList)` -> `SkillsTxt` stride `0x23C`) for a monster class at `+0xBC` (used when
  `> 0` and `< MonStats` count, default `0x227` = `551`) and a byte at `+0xBF` (used when `0..0xF`,
  default `1`); returns unless `pUnit->dwFlags` byte `+0xC6` bit `0` is set or the carrier is dead
  (player mode `0`/`0x11`, monster mode `0`/`0xC`, `0x6FC2C082..0x6FC2C0ED`); then, if
  `0x6FC2B204(pRoom)` accepts, calls `0x6FC2ADFC(pRoom, classId)` and `0x6FD0DDB0` to spawn. This
  is what turns a `546/547:putriddefiler` "Impregnate" (`STATE 0x6E`) into a `painworm` when the
  carrier dies.
- `0x6FC8A900` (`0x6FC8A900..0x6FC8A91F`): calls `0x6FCBF7A0` (`STATES_OnTimedStateRemoved`), then
  reads `D2Common.#10523` (`STATLIST_GetMaxStaminaFromUnit`, `0x6FC2A460`) and writes
  `D2Common.#10887` (`STATLIST_SetUnitStat(pUnit, STAT_STAMINA = 0x0A, maxStamina, 0)`,
  `0x6FC2A472`).
- `0x6FC8A930` (`0x6FC8A930..0x6FC8A95A`): calls `0x6FCBF7A0`, calls `D2Common.#11240`
  (`SKILLS_RefreshPassiveAuraSkills`, `0x6FC2AEB6`), and for `UNIT_PLAYER` (`[pUnit] == 0`) calls
  `0x6FCB6FA0(pUnit->pGame, pUnit)` (`PETS_RecalcAndClampAllPlayerPetCountsFromSkills`).
- `0x6FCEB1A0` (`0x6FCEB1A0..0x6FCEB1A9`): calls `D2Common.#10945(pUnit, nState, 0)` (`0x6FC2A3CA`)
  only, then `ret 4`.
- `0x6FCFB4C0` (`0x6FCFB4C0..0x6FCFB568`, `SUNITDMG_OnFreezeStateExpiredCallback`): skips clearing
  if dead/flagged with `STATES_CheckStateMaskExpOnUnit(pUnit, nState) != 0`; otherwise clears
  `nState`, clears `STATE_SHATTER (0x6B)` if living player/monster, and calls
  `UNITS_SetUnitAnimMode(pUnit, "SUnitDmg.cpp", 0x14E)` (`k2-w5b7-113c.ts`).
- `0x6FCFBD90` (`0x6FCFBD90..0x6FCFBEA5`, `SUNITDMG_OnStunOrFreezeEndNeutralCallback`): checks
  living/exp mask, clears `nState`, frees attacker combat list (`0x6FCFA750`), sets neutral anim
  mode `1`, and for monsters clears pending AI events (`type == 2`) and reschedules `EVENTTYPE_AITHINK`
  at `dwGameFrame + nAiDelay` (`k2-w5b7-113c.ts`).

## Direct Unlink Timing Verification (`samples/d2/D2Game.dll`)

Sweeping all 34 call sites of `D2Common.#10911` (`STATLIST_SetRemoveProc`, thunk `0x6FC2A75A`) and
all 39 call sites of `D2Common.#11111` (`STATLIST_UnlinkSubList`, thunk `0x6FC2ABB6`):

1. **Zero callers ever clear `fpRemove` to `0` before unlinking**: every one of the 34
   `0x6FC2A75A` sites installs one of the 20 non-null callback VAs (or forwards non-null
   `pSetup->fpRemove` inside `0x6FCC00B0`, defaulting null to `0x6FCBF7A0`). Thus `D2Common:0x6FD8A3B0`
   unconditionally fires `fpRemove` on every unlink, expiry, overwrite, and death cleanup.
2. **Cold / Freeze (`0x6FCFC780` / `0x6FCFDAC0`)**: `0x6FCFC780` registers `0x6FCFB4C0` (`0x6FCFC86A`)
   and `0x6FCFDAC0` registers `0x6FCFBD90` (`0x6FCFDBEE`). In `D2Game.dll`, `0x6FCFDAC0` does not
   unlink `STATE_COLD` (none of the 39 `0x6FC2ABB6` call sites lies inside `0x6FCFDAC0`); on any
   direct unlink of `STATE_COLD` (e.g. non-`dllAbi` helper paths or cleanse/death), `0x6FCFB4C0`
   runs cleanly.
3. **Curse Overwrite (`0x6FC70250` / `0x6FC70B70` -> `0x6FCC00B0`)**: `0x6FC70250` calls `0x6FCC00B0`
   (`0x6FC7034C`), which unlinks any existing flag-`0x20` curse via `0x6FC2ABB6` (`0x6FCC0265`)
   **before** allocating/merging the new curse, toggling the new curse's gfx state flag, and
   calling `0x6FC700A0` (`0x6FC70373`). Firing `oldFpRemove` inside `STATLIST_RemoveSubList113c`
   matches the exact DLL ordering and removes the post-curse re-enable workaround when the D2Common
   hook is active.

## Unified Kernel Dispatch Map (Hardened In `#2094`)

All **20** swept `fpRemove` VAs are consolidated in the single authoritative D2Common-level hook
`dispatchKernelCustomStatListRemoveProc113c` (`src/d2kern-113c/game/replay-kernel-113c.ts`,
registered via `registerStatListRemoveProcHook113c` in `ensureKernelRuntimeHooksRegistered113c`):

- `0x6FC2C000`, `0x6FC47190`, `0x6FC58E60`, `0x6FC62290`, `0x6FC622B0`, `0x6FC64A60`,
  `0x6FC6EB90`, `0x6FC6EBE0`, `0x6FC70130`, `0x6FC8A900`, `0x6FC8A930`, `0x6FCB0F00`,
  `0x6FCB0F10`, `0x6FCB14F0`, `0x6FCB8450`, `0x6FCB8950`, `0x6FCBF7A0`, `0x6FCEB1A0`,
  `0x6FCFB4C0` (`k2-w5b7-113c.ts`), `0x6FCFBD90` (`k2-w5b7-113c.ts`).
- Any unknown non-zero `fpRemove` VA throws loudly
  (`dispatchKernelCustomStatListRemoveProc113c: unknown fpRemove VA 0x...`) rather than returning
  silently.
- `hasStatListRemoveProcHook113c()` (`src/d2kern-113c/common/statlist.ts`) gates the legacy
  Layer-2 fallbacks (`unlinkSubListWithRemoveProc113c` in `k2-gap-melee-dot-113c.ts`, plus
  curse-overwrite wrappers in `k2-w5b3-113c.ts` and `k2-w7b1-113c.ts`) so that when the D2Common
  hook is installed (every replay and bridge runtime), every VA dispatches **exactly once** across
  direct `STATLIST_UnlinkSubList113c`, timed expiry (`0x6FC94870`), death cleanup (`0x6FD8AD60`),
  and curse overwrite — fixing both the `0x6FCBF7A0` double-call and the 9 previously dropped
  Layer-2/3 direct-unlink callbacks.
- The simplified Layer-3 stubs in `k2-real-s2c-combat-113c.ts` now delegate to the canonical
  manifest-bound `k2-w5b7-113c.ts` ports (`SUNITDMG_OnFreezeStateExpiredCallback_6FCFB4C0_113c` and
  `SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c`), and the redundant `replay-kernel-113c.ts`
  Layer-3 `onStatRemoveProc` wrapper and `k3-p52-sorc-handlers-113c.ts` `0x6FCB8450` drift are removed.

## Regression Test

`tests/oracle/k8b/a5g3-kernel-parity-113c.test.ts` proves by live execution (no source-regex
scraping):
- real PE binary sweep of `samples/d2/D2Game.dll` yields the exact 20 `fpRemove` VAs;
- every one of the 20 VAs executes its canonical manifest-bound `D2Game:0x...` function **exactly
  once** across direct `STATLIST_UnlinkSubList113c`, timed expiry (`MONSTER_Event12_ExpireTimedStats113c`),
  and death cleanup (`MONSTER_ExpireDeathStateSubLists113c`), with `0` Layer-3 fallback invocations;
- an unknown non-zero `fpRemove` VA (`0x6FC0DEAD`) throws loudly;
- behavioural execution proofs for `0x6FC2C000` (real recording Pain Worm `552` spawn),
  `0x6FC8A900` (Stamina Shrine refill to `maxStamina`), `0x6FC8A930` (passive/aura refresh + player
  pet cap clamp via `0x6FCB6FA0`), and `0x6FCEB1A0` (clears only target gfx state flag).
