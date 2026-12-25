# D2Game.dll `SKILLS_SrvDo062` (`0x6FC6DAC0`) & `SKILLS_SrvDo063` (`0x6FC6DCD0`) Target GUID Parameter Storage (v1.13c)

## Summary

Multi-hit sequence skills `SKILLS_SrvDo062` (`0x6FC6DAC0`: Zeal, Fend, Fury) and `SKILLS_SrvDo063` (`0x6FC6DCD0`: Strafe) store the next target unit's `dwUnitId` in `pSkill->dwParam3` (`+0x20`) via `D2Common.#10748` (`SKILLS_SetParam3`, `D2Common:0x6FD9DEE0`, thunk `D2Game:0x6FC2AD0C`) — **NOT** `pSkill->dwFlags` (`+0x0C`, `SKILLS_SetParam0C`, `D2Common:0x6FD9DE60`).

Writing `pNextTarget->dwUnitId` into `pSkill->dwFlags` corrupts skill flag bits (such as `0x40000000` / aura/sequence state) and causes spurious `S2C 0x4C` (`CastOnUnit`) packets on subsequent hits (observed in `g1-blood-moor-paladin` at F734).

## Disassembly Proof (`samples/d2/D2Game.dll`)

### `SKILLS_SrvDo062` (`0x6FC6DAC0`)
```asm
6fc6dc95: mov    eax, DWORD PTR [ebx+0xc] ; pNextTarget->dwUnitId
6fc6dc98: push   eax                      ; dwValue = next target GUID
6fc6dc99: push   esi                      ; pSkill
6fc6dc9a: ...
6fc6dc9f: call   0x6fc2ad0c               ; D2Common.#10748 SKILLS_SetParam3 (writes [pSkill+0x20])
```

### `SKILLS_SrvDo063` (`0x6FC6DCD0`)
```asm
6fc6ded9: mov    eax, DWORD PTR [ebx+0xc] ; pNextTarget->dwUnitId
6fc6dedc: push   eax                      ; dwValue = next target GUID
6fc6dedd: push   esi                      ; pSkill
6fc6dee3: call   0x6fc2ad0c               ; D2Common.#10748 SKILLS_SetParam3 (writes [pSkill+0x20])
```

### `D2Common.dll` Offset Distinction
- `SKILLS_SetParam0C` (`D2Common:0x6FD9DE60`): writes `pSkill->dwFlags` (`+0x0C`).
- `SKILLS_SetParam3` (`D2Common:0x6FD9DEE0`, Ord `#10748`): writes `pSkill->dwParam3` (`+0x20`).

## Class-of-Bug Sweep

All callers of `SKILLS_SetParam0C113c` across `src/d2kern-113c/` were audited:
- Every other call site passes genuine `dwFlags` masks (`0`, `1`, `0x80`, `0x101`, `0x200`, `0x1000`, `0x1001`, `0x1080`, `0x1101`, `flags | 2`, `dwParam0C | 4`).
- Only `SKILLS_SrvDo062_6FC6DAC0_113c` and `SKILLS_SrvDo063_6FC6DCD0_113c` in `src/d2kern-113c/game/k2-w7b1-113c.ts` erroneously passed `pNextTarget->dwUnitId` to `SKILLS_SetParam0C113c`; both were fixed to call `SKILLS_SetParam3113c`.
