# `D2Game:0x6FC4D500` (`CLIENTS_FlushPositionsSaveAndPacketQueue`) — 3-Block Per-Frame Flush Cap (`0x6FC4D63A`) Parity (1.13c)

## Ground Truth Disassembly (`D2Game.dll` v1.13c, ImageBase `0x6FC20000`)

In `CLIENTS_FlushPositionsSaveAndPacketQueue` (`D2Game:0x6FC4D500`), after running `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20`) on `pClient`, the flush loop pops `0x208`-byte `D2PacketDataStrc` blocks from `pClient + 0x1B8` (`pPacketDataHead`) and sends them via `D2Net.#10002`, subject to an explicit per-frame block limit for `gameType == 1` (Open Battle.net) and `gameType == 2` (LAN / TCP-IP):

```asm
6fc4d62f: mov    al, BYTE PTR [ecx+0x6a]    ; pGame->bGameType
6fc4d632: cmp    al, 0x1
6fc4d634: je     0x6fc4d63a
6fc4d636: cmp    al, 0x2
6fc4d638: jne    0x6fc4d641                 ; gameType 0 (Closed Realm) & 3 (SP): unlimited
6fc4d63a: cmp    DWORD PTR [esp+0x18], 0x3  ; nSentCount >= 3 -> break!
6fc4d63f: jge    0x6fc4d65b
```

## Behavioral Consequence on `0x6FC4BE20` -> `0x6FCEC030` (`S2C 0x95`/`0x96`) Cadence

When a burst frame (such as entering Kurast Docks via Town Portal in `mp-2p-act3-council-mephisto` F1935: 182 packets spanning >3 `0x200`-byte blocks) queues more than 3 blocks onto `pClient + 0x1B8`, blocks 4+ remain linked on `pClient + 0x1B8` into the next frame (F1936). On F1936, `PLAYER_CheckAndSendCharSaveToClient` (`0x6FC4BE20`) observes `[pClient + 0x1B8] != 0` with `[pClient + 0x1B0] >= 10`, invokes `0x6FCEC030(..., bForceSync=1)`, and resets `[pClient + 0x1B0] = 0`.

## Fix

Updated `flushClientQueueToSink` in `src/server-host/d2gs-kernel-bridge-113c.ts` to track per-node reported bytes (`reportedQueueBytesByNode`) so every newly queued packet is still emitted on its enqueue frame, while popping at most 3 `D2PacketDataStrc` blocks per frame when `bGameType === 1 || bGameType === 2`. Verified byte-exact `5053/5053` frames (`8537/8537` S2C packets, zero divergences) on `mp-2p-act3-council-mephisto`.
