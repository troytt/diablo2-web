# `D2Game:0x6FCFE0C0` (`SUNITDMG_ApplyDamage`) — Self-Hit Hostility Gate (`0x6FD00A60`) Parity (1.13c)

## Ground Truth Disassembly (`D2Game.dll` v1.13c, ImageBase `0x6FC20000`)

At entry to `SUNITDMG_ApplyDamage` (`D2Game:0x6FCFE0C0`), `D2Game.dll` invokes `SUNIT_AreUnitsHostileOrUnaligned` (`0x6FD00A60`) unconditionally before checking `dwHitFlags & 0x1000` or invoking `SUNITDMG_ApplyResistancesAndAbsorb` (`0x6FCFC0B0`):

```asm
6fcfe0d1: push   ebx            ; pGame
6fcfe0d2: mov    ecx, edi       ; pAttacker
6fcfe0d4: mov    esi, eax       ; pDefender
6fcfe0d6: call   0x6fd00a60     ; SUNIT_AreUnitsHostileOrUnaligned(pAttacker, pDefender, pGame)
6fcfe0db: test   eax, eax
6fcfe0dd: jne    0x6fcfe0e7
6fcfe0df: mov    eax, [ebp+0x0] ; pDmg->dwHitFlags
6fcfe0e2: test   ah, 0x10       ; (dwHitFlags & 0x1000) == 0?
6fcfe0e5: je     0x6fcfe0f1     ; -> pDmg->wResultFlags &= 0xFC; return 0
```

Inside `SUNIT_AreUnitsHostileOrUnaligned` (`D2Game:0x6FD00A60`), after resolving monster/missile owners to their root units (`edi`, `esi`), `0x6FD00AF8` explicitly returns `0` whenever `pRoot1 == pRoot2` (`cmp edi, esi; je -> xor eax, eax; ret 4`).

## Bug Fixed & Class-of-Bug Sweep

- In `src/server/game/k2-real-s2c-combat-113c.ts`, `SUNITDMG_ApplyDamage113c` had an extra `att !== def` guard that bypassed `SUNIT_AreUnitsHostileOrUnaligned113c` on self-hits (discovered in `mp-2p-act1-boss-cain-andariel` F5494 when a player-owned missile collided with the caster).
- Swept the entire `src/server/game/` tree for `att !== def`: zero other occurrences exist.
- Removing `&& att !== def` restored byte-exact `8888/8888` frame parity and zero unit-state `dmg` divergences against real 1.13c `D2Game.dll`.
