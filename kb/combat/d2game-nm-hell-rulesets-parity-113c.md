# D2Game.dll Nightmare & Hell Rulesets Parity (v1.13c)

## Summary

Nightmare (`difficulty = 1`) and Hell (`difficulty = 2`) zero-divergence lockstep recording against
real v1.13c `D2Game.dll` (`#2104` / `[K9-10]`, 10 `K9-RULES` bot recordings across Acts 1–5) verified
all seven Nightmare/Hell gameplay rulesets and exposed five real v1.13c kernel parity bugs in
`src/d2kern-113c/game/k2-real-s2c-combat-113c.ts` and `src/d2kern-113c/game/replay-kernel-113c.ts`.

Every disassembly block and function VA below was extracted verbatim via
`objdump -d -M intel --no-show-raw-insn samples/d2/D2Game.dll` (image base `0x6FC20000`, `1,138,688B`)
and cross-checked against `tools/oracle/callgraph/manifest-113c.json`.

---

## 1. Exposed & Fixed Kernel Parity Bugs (Verbatim `objdump` Evidence)

### 1.1 `SUNITDMG_GetEffectiveResistance` (`D2Game:0x6FCFB3C0`) — Difficulty Penalty on Monster Life/Mana/Stamina Drain (`resStatId == -1`)

At `D2Game:0x6FCFB3C0..0x6FCFB43B`, `SUNITDMG_GetEffectiveResistance` initializes `esi = 0` when
`row->resStatId ([ebx+0x4]) == -1`, applies attacker pierce (`[ebx+0xc]`) if `res < 100` or defender
is player/hireling (`[edi+0x14] == 0`), and then applies the player/hireling difficulty resistance
penalty (`DifficultyLevels.txt` `+0x00 dwResistPenalty`: `0 / -40 / -100` Expansion, `0 / -20 / -50`
Classic) for **all** `resStatId` values except `0x24` (`STAT_DAMAGERESIST = 36`) and `0x25`
(`STAT_MAGICRESIST = 37`):

```asm
; Verbatim: objdump -d -M intel --no-show-raw-insn samples/d2/D2Game.dll
; ebx = D2ResAbsorbDescStrc* (row in 0x6FD22AB0), edi = D2CombatResCtx*
; ([edi+0x00]=pGame, [edi+0x04]=pDiffLevelsTxt via 0x6FC2A7BA at 0x6FCFC0C8,
;  [edi+0x08]=pAttacker, [edi+0x0c]=pDefender, [edi+0x14]=bDefNonHireMon)
6fcfb3c0:	mov    eax,DWORD PTR [ebx+0x4]
6fcfb3c3:	push   esi
6fcfb3c4:	xor    esi,esi
6fcfb3c6:	cmp    eax,0xffffffff
6fcfb3c9:	je     0x6fcfb3d8
6fcfb3cb:	push   esi
6fcfb3cc:	push   eax
6fcfb3cd:	mov    eax,DWORD PTR [edi+0xc]
6fcfb3d0:	push   eax
6fcfb3d1:	call   0x6fc2a42a
6fcfb3d6:	mov    esi,eax
6fcfb3d8:	mov    eax,DWORD PTR [ebx+0xc]
6fcfb3db:	cmp    eax,0xffffffff
6fcfb3de:	je     0x6fcfb3fe
6fcfb3e0:	cmp    esi,0x64
6fcfb3e3:	jl     0x6fcfb3ec
6fcfb3e5:	mov    ecx,DWORD PTR [edi+0x14]
6fcfb3e8:	test   ecx,ecx
6fcfb3ea:	jne    0x6fcfb3fe
6fcfb3ec:	mov    ecx,DWORD PTR [edi+0x8]
6fcfb3ef:	push   0x0
6fcfb3f1:	push   eax
6fcfb3f2:	push   ecx
6fcfb3f3:	call   0x6fc2a42a
6fcfb3f8:	test   eax,eax
6fcfb3fa:	je     0x6fcfb3fe
6fcfb3fc:	sub    esi,eax
6fcfb3fe:	mov    ecx,DWORD PTR [edi+0x14]
6fcfb401:	test   ecx,ecx
6fcfb403:	jne    0x6fcfb434
6fcfb405:	mov    eax,DWORD PTR [ebx+0x4]
6fcfb408:	cmp    eax,0x24
6fcfb40b:	je     0x6fcfb434
6fcfb40d:	cmp    eax,0x25
6fcfb410:	je     0x6fcfb434
6fcfb412:	mov    eax,DWORD PTR [edi]
6fcfb414:	mov    edx,DWORD PTR [eax+0x70]
6fcfb417:	test   edx,edx
6fcfb419:	je     0x6fcfb422
6fcfb41b:	mov    edx,DWORD PTR [edi+0x4]
6fcfb41e:	add    esi,DWORD PTR [edx]
6fcfb420:	jmp    0x6fcfb434
6fcfb422:	movzx  eax,BYTE PTR [eax+0x6d]
6fcfb426:	dec    eax
6fcfb427:	je     0x6fcfb431
6fcfb429:	dec    eax
6fcfb42a:	jne    0x6fcfb434
6fcfb42c:	sub    esi,0x32
6fcfb42f:	jmp    0x6fcfb434
6fcfb431:	sub    esi,0x14
6fcfb434:	test   esi,esi
6fcfb436:	jg     0x6fcfb446
6fcfb438:	cmp    esi,0xffffff9c
6fcfb43b:	jg     0x6fcfb4a4
```

In the 12-row resistance descriptor table at `D2Game:0x6FD22AB0` (stride `0x2C`), Rows 9..11
(`dwLifeLeech +0x38`, `dwManaLeech +0x3C`, `dwStamLeech +0x40`) have `resStatId = -1` and run when
`bAttNonHireMon != 0` (`[esp+0x20]`, looped at `0x6FCFC4CC..0x6FCFC4F5`). Because
`-1 != 0x24 && -1 != 0x25`, `0x6FCFB3C0` starts at `esi = 0`, adds `DWORD PTR [edx]`
(`DifficultyLevels.txt +0x00 dwResistPenalty`: `0 / -40 / -100` in Expansion), and scales the drain
by `(100 - res) / 100`: **`1.0x` Normal, `1.4x` Nightmare, `2.0x` Hell**.

- **Observed divergence**: `k9-rules-hell-nec-curses-break` F411 — Hell Swarm (`classId 87`) stamina
  drain `30,078` scaled to `60,156` (`2.0x`) in real `D2Game.dll`, while TS had gated difficulty
  penalties strictly to `resStatId ∈ [39..45, 110]`, leaving Rows 9..11 at `1.0x`.
- **Fix (`k2-real-s2c-combat-113c.ts`)**: Initialize `res = 0` when `resStatId === -1`, apply the
  difficulty penalty whenever `isPlrOrHire && resStatId !== 36 && resStatId !== 37`, and forward
  explicit `pGameOverride` (`pResGame`) from `0x6FCFC0B0` so callers with `pDefender+0x80 === 0`
  still resolve the authoritative difficulty.

### 1.2 `SUNITDMG_ApplyResistancesAndAbsorb` (`D2Game:0x6FCFC0B0` + `0x6FCFBD00` + `0x6FCFAD00`) — Pipeline Order, Independent Per-Channel PDR/MDR Subtraction & Negative Overflow into `dwDmgTotal`

The exact pipeline inside `D2Game:0x6FCFC0B0` is:
1. **`0x6FCFC125..0x6FCFC17B`**: Load flat PDR (`stat 0x22 << 8`) and flat MDR (`stat 0x23 << 8`),
   scaling each by `mulDiv(pDmg+0x54, dr, 0x400)` (`0x6FC214D0`) when both are `> 0`.
2. **`0x6FCFC17F..0x6FCFC462`**: Call `SUNITDMG_GetPvpOrPetDamageMultiplier` (`0x6FCFAC10`,
   returns `%` out of `100`: `17/25/35/50/100/200/400`); if `!= 0x64`, scale **all** `scalePvP != 0`
   rows in `0x6FD22AB0` (including Rows 9..11 regardless of `bAttNonHireMon`) in place by `/ 100`
   (using the `> 0x100000` divide-first integer rule) **before** dispatching event `0x0b`.
3. **`0x6FCFC463..0x6FCFC477`**: Dispatch defender event `0x0b` (Bone Armor / Energy Shield /
   Cyclone Armor) via `0x6FC57030`, then call `0x6FCFA7B0` (CBF / half-freeze / resist shrines).
4. **`0x6FCFC47C..0x6FCFC4CC`**: Compute `bSkipAbsorb` (`ebx`) from `dwHitFlags & 0x700` +
   `MONSTERS_IsDemonOrUndead` (`0x6FC2A508`) / `MONSTER_CheckMonTypeFlag0x20` (`0x6FC2A814`).
5. **`0x6FCFC4CC..0x6FCFC4F5`**: Iterate `0x6FD22AB0` (`12` rows, stride `0x2C`), breaking at Row 9
   (`onlyNonHireMon != 0`) when `bAttNonHireMon == 0`, calling `0x6FCFBD00` on each row.
6. **`0x6FCFC4F7..0x6FCFC525`**: Signed 32-bit sum of `+0x24, +0x28, +0x20, +0x1c, +0x10, +0x08`
   (plus `+0x38 dwLifeLeech` when `bAttNonHireMon != 0`) stored into `pDmg->dwDmgTotal (+0x4C)`.

```asm
; Verbatim: D2Game.dll:0x6FCFC125..0x6FCFC189 (flat PDR/MDR + PvP/pet mult before event 0x0b)
6fcfc125:	push   esi
6fcfc126:	push   0x22
6fcfc128:	push   edi
6fcfc129:	mov    DWORD PTR [esp+0x38],esi
6fcfc12d:	call   0x6fc2a42a
6fcfc132:	mov    edx,eax
6fcfc134:	shl    edx,0x8
6fcfc137:	cmp    edx,esi
6fcfc139:	jle    0x6fcfc14e
6fcfc13b:	mov    eax,DWORD PTR [ebp+0x54]
6fcfc13e:	cmp    eax,esi
6fcfc140:	jle    0x6fcfc14e
6fcfc142:	mov    ecx,0x400
6fcfc147:	call   0x6fc214d0
6fcfc14c:	mov    edx,eax
6fcfc14e:	push   esi
6fcfc14f:	push   0x23
6fcfc151:	push   edi
6fcfc152:	mov    DWORD PTR [esp+0x3c],edx
6fcfc156:	call   0x6fc2a42a
6fcfc15b:	mov    edx,eax
6fcfc15d:	shl    edx,0x8
6fcfc160:	cmp    edx,esi
6fcfc162:	jle    0x6fcfc177
6fcfc164:	mov    eax,DWORD PTR [ebp+0x54]
6fcfc167:	cmp    eax,esi
6fcfc169:	jle    0x6fcfc177
6fcfc16b:	mov    ecx,0x400
6fcfc170:	call   0x6fc214d0
6fcfc175:	mov    edx,eax
6fcfc177:	lea    eax,[esp+0x10]
6fcfc17b:	mov    DWORD PTR [esp+0x34],edx
6fcfc17f:	call   0x6fcfac10
6fcfc184:	mov    esi,eax
6fcfc186:	cmp    esi,0x64
6fcfc189:	je     0x6fcfc463

; Verbatim: D2Game.dll:0x6FCFC463..0x6FCFC477 & 0x6FCFC4CC..0x6FCFC526
6fcfc463:	mov    ecx,DWORD PTR [esp+0x3c]
6fcfc467:	push   ebp
6fcfc468:	push   ebx
6fcfc469:	push   0xb
6fcfc46b:	push   ecx
6fcfc46c:	mov    ebx,edi
6fcfc46e:	call   0x6fc57030
6fcfc473:	lea    esi,[esp+0x10]
6fcfc477:	call   0x6fcfa7b0
; ... 0x6FCFC47C..0x6FCFC4CC computes ebx = bSkipAbsorb (0x100 / 0x200 / 0x400) ...
6fcfc4cc:	mov    esi,0x6fd22ab0
6fcfc4d1:	xor    edi,edi
6fcfc4d3:	mov    eax,DWORD PTR [esi+0x1c]
6fcfc4d6:	test   eax,eax
6fcfc4d8:	je     0x6fcfc4e2
6fcfc4da:	mov    eax,DWORD PTR [esp+0x20]
6fcfc4de:	test   eax,eax
6fcfc4e0:	je     0x6fcfc4f7
6fcfc4e2:	push   ebx
6fcfc4e3:	mov    eax,esi
6fcfc4e5:	lea    ecx,[esp+0x14]
6fcfc4e9:	call   0x6fcfbd00
6fcfc4ee:	inc    edi
6fcfc4ef:	add    esi,0x2c
6fcfc4f2:	cmp    edi,0xc
6fcfc4f5:	jl     0x6fcfc4d3
6fcfc4f7:	mov    eax,DWORD PTR [ebp+0x24]
6fcfc4fa:	mov    edx,DWORD PTR [ebp+0x28]
6fcfc4fd:	mov    ebx,DWORD PTR [ebp+0x20]
6fcfc500:	mov    edi,DWORD PTR [ebp+0x1c]
6fcfc503:	mov    esi,DWORD PTR [ebp+0x10]
6fcfc506:	mov    ecx,DWORD PTR [esp+0x20]
6fcfc50a:	add    edx,eax
6fcfc50c:	mov    eax,DWORD PTR [ebp+0x8]
6fcfc50f:	add    edx,ebx
6fcfc511:	add    edx,edi
6fcfc513:	add    edx,esi
6fcfc515:	add    eax,edx
6fcfc517:	test   ecx,ecx
6fcfc519:	mov    DWORD PTR [ebp+0x4c],eax
6fcfc51c:	je     0x6fcfc526
6fcfc51e:	mov    ecx,DWORD PTR [ebp+0x38]
6fcfc521:	add    ecx,eax
6fcfc523:	mov    DWORD PTR [ebp+0x4c],ecx
6fcfc526:	pop    edi
```

Inside `SUNITDMG_ApplySingleChannelResistance` (`0x6FCFBD00`) and `SUNITDMG_ApplyElementalAbsorb`
(`0x6FCFAD00`), `sub esi, [edi+eax*4+0x1c]` subtracts `flatDr`/`flatMdr` **independently** per
active channel without clamping at `0`. When `esi <= 0`, `6fcfbd47: jle 0x6fcfbd6c` skips
**resistance scaling only** — it **still** calls `0x6FCFAD00` (`6fcfbd78: call 0x6fcfad00`) for
every active row with `bSkipAbsorb == 0`, including physical/poison rows where `0x6FCFAD00`
returns `edi` immediately on `cmp [ebx+0x10], 0xffffffff; je 0x6fcfad62`:

```asm
; Verbatim: D2Game.dll:0x6FCFBD00..0x6FCFBD87 (SUNITDMG_ApplySingleChannelResistance)
6fcfbd00:	push   ebx
6fcfbd01:	push   ebp
6fcfbd02:	push   esi
6fcfbd03:	push   edi
6fcfbd04:	mov    edi,ecx
6fcfbd06:	mov    ebp,DWORD PTR [edi+0x18]
6fcfbd09:	mov    ebx,eax
6fcfbd0b:	mov    ecx,DWORD PTR [ebx]
6fcfbd0d:	mov    esi,DWORD PTR [ebp+ecx*1+0x0]
6fcfbd11:	add    ebp,ecx
6fcfbd13:	test   esi,esi
6fcfbd15:	jg     0x6fcfbd27
6fcfbd17:	pop    edi
6fcfbd18:	pop    esi
6fcfbd19:	mov    DWORD PTR [ebp+0x0],0x0
6fcfbd20:	pop    ebp
6fcfbd21:	xor    eax,eax
6fcfbd23:	pop    ebx
6fcfbd24:	ret    0x4
6fcfbd27:	call   0x6fcfb3c0
6fcfbd2c:	mov    ecx,eax
6fcfbd2e:	mov    eax,DWORD PTR [esp+0x14]
6fcfbd32:	test   eax,eax
6fcfbd34:	je     0x6fcfbd3e
6fcfbd36:	test   ecx,ecx
6fcfbd38:	jle    0x6fcfbd45
6fcfbd3a:	xor    ecx,ecx
6fcfbd3c:	jmp    0x6fcfbd45
6fcfbd3e:	mov    eax,DWORD PTR [ebx+0x18]
6fcfbd41:	sub    esi,DWORD PTR [edi+eax*4+0x1c]
6fcfbd45:	test   esi,esi
6fcfbd47:	jle    0x6fcfbd6c
6fcfbd49:	test   ecx,ecx
6fcfbd4b:	je     0x6fcfbd6c
6fcfbd4d:	cmp    ecx,0x64
6fcfbd50:	jl     0x6fcfbd57
6fcfbd52:	mov    ecx,0x64
6fcfbd57:	mov    eax,0x64
6fcfbd5c:	sub    eax,ecx
6fcfbd5e:	mov    ecx,0x64
6fcfbd63:	mov    edx,esi
6fcfbd65:	call   0x6fc214d0
6fcfbd6a:	mov    esi,eax
6fcfbd6c:	mov    eax,DWORD PTR [esp+0x14]
6fcfbd70:	test   eax,eax
6fcfbd72:	jne    0x6fcfbd7f
6fcfbd74:	mov    eax,esi
6fcfbd76:	mov    ecx,edi
6fcfbd78:	call   0x6fcfad00
6fcfbd7d:	mov    esi,eax
6fcfbd7f:	pop    edi
6fcfbd80:	mov    DWORD PTR [ebp+0x0],esi
6fcfbd83:	mov    eax,esi
6fcfbd85:	pop    esi
6fcfbd86:	pop    ebp
6fcfbd87:	pop    ebx

; Verbatim: D2Game.dll:0x6FCFAD00..0x6FCFAD66 (SUNITDMG_ApplyElementalAbsorb)
6fcfad00:	push   esi
6fcfad01:	push   edi
6fcfad02:	mov    edi,eax
6fcfad04:	mov    eax,DWORD PTR [ebx+0x10]
6fcfad07:	cmp    eax,0xffffffff
6fcfad0a:	mov    esi,ecx
6fcfad0c:	je     0x6fcfad62
6fcfad0e:	push   0x0
6fcfad10:	push   eax
6fcfad11:	mov    eax,DWORD PTR [esi+0xc]
6fcfad14:	push   eax
6fcfad15:	call   0x6fc2a42a
6fcfad1a:	cmp    eax,0x28
6fcfad1d:	jl     0x6fcfad26
6fcfad1f:	mov    eax,0x28
6fcfad24:	jmp    0x6fcfad2a
6fcfad26:	test   eax,eax
6fcfad28:	jle    0x6fcfad3e
6fcfad2a:	mov    ecx,0x64
6fcfad2f:	mov    edx,edi
6fcfad31:	call   0x6fc214d0
6fcfad36:	mov    ecx,DWORD PTR [esi+0x18]
6fcfad39:	add    DWORD PTR [ecx+0x48],eax
6fcfad3c:	sub    edi,eax
6fcfad3e:	mov    ecx,DWORD PTR [ebx+0x14]
6fcfad41:	mov    edx,DWORD PTR [esi+0xc]
6fcfad44:	push   0x0
6fcfad46:	push   ecx
6fcfad47:	push   edx
6fcfad48:	call   0x6fc2a42a
6fcfad4d:	shl    eax,0x8
6fcfad50:	test   eax,eax
6fcfad52:	jle    0x6fcfad62
6fcfad54:	cmp    eax,edi
6fcfad56:	jl     0x6fcfad5a
6fcfad58:	mov    eax,edi
6fcfad5a:	mov    esi,DWORD PTR [esi+0x18]
6fcfad5d:	add    DWORD PTR [esi+0x48],eax
6fcfad60:	sub    edi,eax
6fcfad62:	mov    eax,edi
6fcfad64:	pop    edi
6fcfad65:	pop    esi
6fcfad66:	ret
```

- **Observed divergences**:
  - **Negative MDR overflow into `dwDmgTotal`**: `k9-rules-nm-hellforge` F344 (`ltng = -428`,
    `ret = 17,649`), `k9-rules-hell-pal-conviction-leech` F645 (`fire = -2,808`, `ret = 8,385`),
    `k9-rules-nm-resists-leech-chill-static` F656 (`cold = -6,690`, `ret = -101`), and
    `k9-rules-hell-nec-curses-break` F1211 (`ltng = -988`, `ret = 8,804`).
  - **Independent multi-channel MDR (no shared pool)**: `k9-rules-hell-hellforge` F1035
    (`phys = 37,401`, `fire = 60,416`, `cold = 28,627`, `ret = 126,444` — both Fire and Cold
    received full flat MDR independently).
- **Sibling fix (`MONSTER_EndDeath`, `D2Game:0x6FC96040`)**: Swapped `(game, mon)` -> `(mon, game)`
  in `SUNIT_DispatchItemEventCallbacks113c` matching `6fc96041..6fc96066` (`ebx = pMonster`,
  `esi = pGame`, `event = 0x0d`):
  ```asm
  6fc96040:	push   ebx
  6fc96041:	mov    ebx,edx
  6fc96043:	test   ebx,ebx
  6fc96045:	push   esi
  6fc96046:	mov    esi,ecx
  6fc96048:	je     0x6fc960e3
  6fc9604e:	push   edi
  6fc9604f:	push   esi
  6fc96050:	mov    edi,ebx
  6fc96052:	call   0x6fcfa750
  6fc96057:	push   0xc
  6fc96059:	push   ebx
  6fc9605a:	call   0x6fc2a4a2
  6fc9605f:	push   0x0
  6fc96061:	push   0x0
  6fc96063:	push   0xd
  6fc96065:	push   esi
  6fc96066:	call   0x6fc57030
  ```
- **Fix (`k2-real-s2c-combat-113c.ts`)**: Aligned the non-`dllAbi` path of
  `SUNITDMG_ApplyResistancesAndAbsorb113c` 1:1 with `0x6FCFC0B0` (PDR/MDR -> PvP/pet `/ 100`
  `scaleDivRatioDll113c` across all `scalePvP=1` rows including Rows 9..11 -> event `0x0b` ->
  `0x6FCFA7B0` -> `bSkipAbsorb` -> 12-row loop invoking `@va D2Game:0x6FCFBD00`
  `SUNITDMG_ApplySingleChannelResistance113c` directly, which calls `@va D2Game:0x6FCFAD00`
  `SUNITDMG_ApplyElementalAbsorb113c` whenever `raw > 0 && bSkipAbsorb === 0` with early return
  on `absPctStatId === -1` -> signed `dwDmgTotal`).

### 1.3 `SUNITDMG_ApplyDamage` (`D2Game:0x6FCFE0C0`, sites `0x6FCFE194..0x6FCFE1F7`) — `bApplyResists` Event Split & Defender `UNITEVENT_DAMAGEDINMELEE (1)`

In `SUNITDMG_ApplyDamage` (`D2Game:0x6FCFE0C0`; distinct from `SUNITDMG_ExecuteEvents` at
`0x6FCFED30`), after optionally calling `0x6FCFC0B0` when `bApplyResists != 0`, `0x6FCFE1A5..0x6FCFE1F7`
checks `RESULTFLAG_NO_EVENTS (0x20)` and `RESULTFLAG_HIT (0x01)`, then branches on `bApplyResists`:
- **`bApplyResists != 0`** (missile/skill/aura): requires `(dwHitFlags & 0x20) != 0`; dispatches
  attacker event `0x6` (`UNITEVENT_DOINGMISSILEDAMAGE`) when `!(dwHitFlags & 0x80)` (`0x6FCFE1CB`)
  and defender event `0x2` (`UNITEVENT_DAMAGEDBYMISSILE`, `0x6FCFE1F2`). Never fires melee events.
- **`bApplyResists == 0`** (melee): dispatches attacker event `0x5` (`UNITEVENT_DOINGMELEEDAMAGE`,
  `0x6FCFE1E2`) and defender event `0x1` (`UNITEVENT_DAMAGEDINMELEE`, `0x6FCFE1F2`).
Note: `SUNIT_DispatchItemEventCallbacks` (`0x6FC57030`) receives `pUnit` in **`ebx`**, and stack
arguments `(pGame, nEventType, pTarget, pDmg)`.

```asm
; Verbatim: D2Game.dll:0x6FCFE194..0x6FCFE1FB (SUNITDMG_ApplyDamage, 0x6FCFE0C0)
; ebx = pGame (saved at [esp+0x18]), edi = pAttacker, esi = pDefender, ebp = pDmg,
; [esp+0x20] = bApplyResists
6fcfe194:	mov    eax,DWORD PTR [esp+0x20]
6fcfe198:	test   eax,eax
6fcfe19a:	je     0x6fcfe1a5
6fcfe19c:	push   ebp
6fcfe19d:	push   esi
6fcfe19e:	push   edi
6fcfe19f:	push   ebx
6fcfe1a0:	call   0x6fcfc0b0
6fcfe1a5:	mov    ax,WORD PTR [ebp+0x4]
6fcfe1a9:	test   al,0x20
6fcfe1ab:	jne    0x6fcfe1fb
6fcfe1ad:	test   al,0x1
6fcfe1af:	je     0x6fcfe1fb
6fcfe1b1:	mov    eax,DWORD PTR [esp+0x20]
6fcfe1b5:	test   eax,eax
6fcfe1b7:	je     0x6fcfe1db
6fcfe1b9:	mov    eax,DWORD PTR [ebp+0x0]
6fcfe1bc:	test   al,0x20
6fcfe1be:	je     0x6fcfe1fb
6fcfe1c0:	test   al,al
6fcfe1c2:	js     0x6fcfe1d4
6fcfe1c4:	push   ebp
6fcfe1c5:	push   esi
6fcfe1c6:	push   0x6
6fcfe1c8:	push   ebx
6fcfe1c9:	mov    ebx,edi
6fcfe1cb:	call   0x6fc57030
6fcfe1d0:	mov    ebx,DWORD PTR [esp+0x18]
6fcfe1d4:	push   ebp
6fcfe1d5:	push   edi
6fcfe1d6:	push   0x2
6fcfe1d8:	push   ebx
6fcfe1d9:	jmp    0x6fcfe1f0
6fcfe1db:	push   ebp
6fcfe1dc:	push   esi
6fcfe1dd:	push   0x5
6fcfe1df:	push   ebx
6fcfe1e0:	mov    ebx,edi
6fcfe1e2:	call   0x6fc57030
6fcfe1e7:	mov    eax,DWORD PTR [esp+0x18]
6fcfe1eb:	push   ebp
6fcfe1ec:	push   edi
6fcfe1ed:	push   0x1
6fcfe1ef:	push   eax
6fcfe1f0:	mov    ebx,esi
6fcfe1f2:	call   0x6fc57030
6fcfe1f7:	mov    ebx,DWORD PTR [esp+0x18]
```

- **Observed divergence**: `k9-rules-hell-sorc-immunes-chill-static` F385 (and all Frozen Armor
  Sorceress traces) — `replay-kernel-113c.ts` `onDamagedInMeleeEvents` previously called
  `SUNIT_DispatchItemEventCallbacks113c(mem, 0, pg, 1, pAtt, dmgPtr)` (a no-op), skipping reactive
  skill events such as Frozen Armor (`0x6FC62C70`, `STATE_FREEZE = 1` + `S2C 0x11` overlay `0x2A`).
- **Fixes (`k2-real-s2c-combat-113c.ts` & `replay-kernel-113c.ts`)**:
  - Guard `effHooks.onDamagedInMeleeEvents` in `SUNITDMG_ApplyDamage113c` with
    `bApplyResists === 0`, so `bApplyResists !== 0` default-hook callers strictly take the missile
    branch (events `6`/`2` iff `(dwHitFlags & 0x20) !== 0`) and never misfire melee events `5`/`1`.
  - Inside `onDamagedInMeleeEvents`, skip when `(wResultFlags & 0x20) !== 0`, bind K2 kernel
    globals, accept valid event-list heads matching `dispatchItemEventsSafeK2`, and call
    `SUNIT_DispatchItemEventCallbacks113c(mem, pDef, pg, 1, pAtt, dmgPtr)`.

### 1.4 `SUNITDMG_ApplySideEffectsAndKill` (`D2Game:0x6FCFCF20`, sites `0x6FCFD2D2..0x6FCFD343`) — Player Block Mode Gate (`0x6FC98550` -> `0x6FC98340` & `0x6FC97FA0`)

```asm
; Verbatim: D2Game.dll:0x6FCFD2D2..0x6FCFD343 (edi = pDefender player, ebx = pGame)
6fcfd2d2:	test   eax,0x8010
6fcfd2d7:	je     0x6fcfd346
6fcfd2d9:	test   ah,0x40
6fcfd2dc:	jne    0x6fcfd442
6fcfd2e2:	push   0x0
6fcfd2e4:	push   0x5f
6fcfd2e6:	push   edi
6fcfd2e7:	call   0x6fc2a42a
6fcfd2ec:	push   0x0
6fcfd2ee:	push   0x66
6fcfd2f0:	push   edi
6fcfd2f1:	mov    esi,eax
6fcfd2f3:	call   0x6fc2a42a
6fcfd2f8:	mov    ebx,DWORD PTR [esp+0x34]
6fcfd2fc:	mov    ecx,DWORD PTR [ebx+0xa8]
6fcfd302:	cdq
6fcfd303:	and    edx,0x7
6fcfd306:	add    eax,edx
6fcfd308:	sar    eax,0x3
6fcfd30b:	sub    ecx,esi
6fcfd30d:	add    eax,0xf
6fcfd310:	cmp    ecx,eax
6fcfd312:	jle    0x6fcfd442
6fcfd318:	push   0x0
6fcfd31a:	push   0x0
6fcfd31c:	push   0x0
6fcfd31e:	push   0x9
6fcfd320:	push   0x0
6fcfd322:	mov    edx,edi
6fcfd324:	mov    ecx,ebx
6fcfd326:	call   0x6fc98550
6fcfd32b:	mov    edx,DWORD PTR [ebx+0xa8]
6fcfd331:	push   0x0
6fcfd333:	push   edx
6fcfd334:	push   0x5f
6fcfd336:	push   edi
6fcfd337:	call   0x6fc2a472
6fcfd33c:	pop    edi
6fcfd33d:	pop    esi
6fcfd33e:	pop    ebp
6fcfd33f:	pop    ebx
6fcfd340:	add    esp,0x20
6fcfd343:	ret    0xc
```

- **Observed divergences**: `k9-rules-nm-hellforge` F351 and `k9-rules-nm-resists-leech-chill-static`
  F1513 — a player in `PLRMODE_GETHIT (4)` blocking a melee hit interrupted `mode 4 -> 9` (extra
  `S2C 0x0D`), whereas `0x6FC98550` gates through `AITHINK_CanPlayerSwitchToMode` (`0x6FC98340`,
  rejecting `DEATH=0`, `GETHIT=4`, `BLOCK=9`, `DEAD=17`) and `AITHINK_CanPlayerStartSkillOrCast`
  (`0x6FC97FA0`), then unconditionally writes `stat(0x5F) = dwGameFrame` at `0x6FCFD337`.
- **Fix (`k2-real-s2c-combat-113c.ts`)**: Added `0x4000` short-circuit (without writing `0x5F`),
  signed `Math.trunc(fbr / 8) + 15` (`cmp ecx, eax; jle` requires strictly `>`), and
  `0x6FC98340` + `0x6FC97FA0` gating before `SUNITDMG_TriggerBlockEvents113c`.

### 1.5 `PLAYER_StepWalkOrRun` (`D2Game:0x6FC99B90`) & `PLAYER_StartWalkOrRunMode` (`D2Game:0x6FC98610`) — Exhausted Run Stamina Walk Downgrade

```asm
; Verbatim: D2Game.dll:0x6FC99BA8..0x6FC99BDA (esi = pPlayer, ebp = pGame)
6fc99ba8:	push   esi
6fc99ba9:	call   0x6fc2a68e
6fc99bae:	test   eax,eax
6fc99bb0:	je     0x6fc99bb8
6fc99bb2:	push   ebp
6fc99bb3:	call   0x6fc639a0
6fc99bb8:	test   esi,esi
6fc99bba:	je     0x6fc99bda
6fc99bbc:	cmp    DWORD PTR [esi+0x10],0x3
6fc99bc0:	jne    0x6fc99bda
6fc99bc2:	mov    edi,esi
6fc99bc4:	call   0x6fc97bb0
6fc99bc9:	test   eax,eax
6fc99bcb:	jne    0x6fc99bda
6fc99bcd:	push   ebp
6fc99bce:	mov    eax,0x2
6fc99bd3:	mov    ecx,esi
6fc99bd5:	call   0x6fc98610
6fc99bda:	mov    eax,esi

; Verbatim: D2Game.dll:0x6FC9865E..0x6FC98684 (PLAYER_StartWalkOrRunMode stamina == 0 -> mode 2/6)
6fc9865e:	push   0x0
6fc98660:	push   0xa
6fc98662:	push   edi
6fc98663:	call   0x6fc2a42a
6fc98668:	test   eax,eax
6fc9866a:	jne    0x6fc98696
6fc9866c:	push   edi
6fc9866d:	call   0x6fc2a478
6fc98672:	push   eax
6fc98673:	call   0x6fc2a808
6fc98678:	mov    esi,eax
6fc9867a:	neg    esi
6fc9867c:	sbb    esi,esi
6fc9867e:	and    esi,0x4
6fc98681:	add    esi,0x2
6fc98684:	jmp    0x6fc98696
```

- **Observed divergence**: `k9-rules-hell-nec-curses-break` F708 — Hell Swarm drained stamina to `0`
  on F707 (`mode = 3`); on F708 `0x6FC97BB0` returned `0`, downgrading `mode 3 -> 2` via `0x6FC98610`.
- **Fixes (`replay-kernel-113c.ts`)**: Ordered `STATE_BLAZE (0x0D)` before stamina drain, read live
  `dwAnimMode === PLRMODE_RUN` after `STATE_BLAZE`, call `PLAYER_StartWalkOrRunMode113c(mem, PLRMODE_WALK, plr, pg)`
  when hydrated, and in both non-hydrated fallbacks (`startPlayerWalkOrRun113c` & step downgrade)
  apply `computeNonHydratedPlayerMoveVelocity113c(m, plr, false)` (`effRun`, not `isRun`) so a
  downgraded walking player also moves at WALK velocity.

### 1.6 Death XP Level-Base+1 Floor (`0x6FC57730`) & 75% Corpse Recovery `mulDiv` (`0x6FC9941D`)

```asm
; Verbatim: D2Game.dll:0x6FC577A4..0x6FC577B5 (PLAYER_ApplyDeathExpPenalty, 0x6FC57730)
; ebx = startExpForLevel, edi = curExp, esi = penaltyExp -> clamps to baseExp + 1!
6fc577a4:	sub    edi,esi
6fc577a6:	cmp    edi,ebx
6fc577a8:	ja     0x6fc577b5
6fc577aa:	sub    edi,ebx
6fc577ac:	add    esi,edi
6fc577ae:	jns    0x6fc577b2
6fc577b0:	xor    esi,esi
6fc577b2:	lea    edi,[ebx+0x1]

; Verbatim: D2Game.dll:0x6FC9941D..0x6FC99468 (corpse 75% XP recovery: > 0x100000 -> trunc(loss/100)*75)
6fc9941d:	mov    ecx,DWORD PTR [ebx+0x508]
6fc99423:	cmp    ecx,0x100000
6fc99429:	jle    0x6fc9946a
; ...
6fc99452:	mov    eax,0x51eb851f
6fc99457:	imul   ecx
6fc99459:	sar    edx,0x5
6fc9945c:	mov    ecx,edx
6fc9945e:	shr    ecx,0x1f
6fc99461:	add    ecx,edx
6fc99463:	mov    eax,ecx
6fc99465:	imul   eax,eax,0x4b
6fc99468:	jmp    0x6fc9947e
```

Verified live:
- Hell Lv75 (`k9-rules-hell-death-xp-corpse`): delta `481,128,591 - 441,026,148 = 40,102,443`;
  `10%` loss = `4,010,244` (`> 0x100000`) -> `trunc(4,010,244 / 100) * 75 = 3,007,650` (not `3,007,683`).
- Hell Lv85 (`k9-rules-hell-nec-curses-break` F1240): `1,050,299,747 -> 1,050,299,748` (`baseExp + 1`).

---

## 2. Verified 1.13c Nightmare & Hell Ruleset VAs & Committed `K9-RULES` Recordings

All function VAs below are confirmed entries in `tools/oracle/callgraph/manifest-113c.json`:

| # | Ruleset | Authoritative `D2Game.dll` Function VAs | Committed Zero-Divergence OOF Recording(s) |
| --- | --- | --- | --- |
| 1 | Player resist penalties (`0 / -40 / -100`, cap `75%+max <= 95%`, floor `-100%`, `36/37` exempt, `-1` drain scaling) | `0x6FCFB3C0`, `0x6FCFC0B0`, `0x6FCFBD00`, `0x6FCFAD00` | `k9-rules-nm-resists-leech-chill-static` (`diff=1`), `k9-rules-hell-sorc-immunes-chill-static` (`diff=2`), `k9-rules-hell-pal-conviction-leech` (`diff=2`), `k9-rules-hell-nec-curses-break` (`diff=2`) |
| 2 | Monster immunities (`>= 100%`), unbroken Cold Mastery / Death's Web `= 0`, `1/5` breaking (`123:Conviction`, `91:Lower Resist`, `66:Amplify Damage`, `87:Decrepify`), full post-break pierce | `0x6FC6E230`, `0x6FCFB3C0` | `k9-rules-hell-sorc-immunes-chill-static`, `k9-rules-hell-pal-conviction-leech`, `k9-rules-hell-nec-curses-break` |
| 3 | Random Unique extra UMods (`2` NM, `3` Hell), triple-immunity cap, FE (`#9` Hephasto `SU#30` + `t3:117`), LE (`#17` + `t3:195`), CE (`#18` + `t3:194`), Mana Burn (`#25` F1073) | `0x6FC41BE0`, `0x6FC466B0`, `0x6FC62C70`, `0x6FCFE0C0` | `k9-rules-nm-resists-leech-chill-static`, `k9-rules-hell-sorc-immunes-chill-static`, `k9-rules-hell-pal-conviction-leech`, `k9-rules-hell-nec-curses-break`, `k9-rules-hell-hellforge` |
| 4 | Leech (`1/2` NM, `1/3` Hell), Chill (`1/2` NM, `1/4` Hell), Static Field HP floors (`33%` NM, `50%` Hell) | `0x6FCFBA40`, `0x6FCFC780`, `0x6FC62EC0` | `k9-rules-nm-resists-leech-chill-static`, `k9-rules-hell-sorc-immunes-chill-static`, `k9-rules-hell-pal-conviction-leech` |
| 5 | Death XP penalty (`5%` NM, `10%` Hell, `baseExp + 1` floor) & `75%` corpse recovery (`C2S 0x41` + `C2S 0x13`, site `0x6FC9941D`) | `0x6FC57730`, `0x6FC99E40`, `0x6FC99730` | `k9-rules-nm-death-xp-corpse`, `k9-rules-hell-death-xp-corpse`, `k9-rules-hell-nec-curses-break` |
| 6 | Nightmare (`r12..r22`) & Hell (`r15..r25`) Hellforge (`A4Q2`: `S2C 0x89 0x0E`, gems, rune tier, Cain `w27: 0 -> 0x2002 -> 0x2001`) | `0x6FCDB8D0`, `0x6FCDB6A0`, `0x6FC32380` | `k9-rules-nm-hellforge` (`r14 Dol`), `k9-rules-hell-hellforge` (`r17 Lum`) |
| 7 | Nightmare (`<40`, Lv35) & Hell (`<60`, Lv55) Ancients (`A5Q5`) level guards on `L120` (`Obj 547` refusal `0x13`, `Obj 546` altar -> `540..542`, `w39 === 0`) | `0x6FC77750`, `0x6FC7C100`, `0x6FC7D0A0`, `0x6FC7EED0` | `k9-rules-nm-ancients-guard`, `k9-rules-hell-ancients-guard` |
