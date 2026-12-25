# D2Client Sound & D2Sound Parity Notes (v1.13c)

Verified directly against `D2Client.dll`, `D2sound.dll`, `Sounds.txt`, and `SoundEnviron.txt` (v1.13c) for Gitea `#2199`.

## 1. Raw Sound Buffer Cache & `FreeSoundBuffer` (`D2Client:0x6FB0DD50`)

- `FreeSoundBuffer` (`0x6FB0DD50..0x6FB0DE0B`) checks `[row+0x86] != 0`, subtracts `[row+0x70]` from `gnSoundBufferBytesLoaded` (`[0x6fbcc27c]`), removes `id` from `[0x6fbcc264]` via `D2sound!#10062` (`0x6fabd258`), cancels async handle `[row+0x82]` via `Fog!#10097` (`0x6fabc052`) or frees `[row+0x6c]` via `Fog_Free` (`0x6fabbf86`), and clears `[row+0x7c]`, `[row+0x6c]`, and `[row+0x86]`.
- `EvictSoundBuffers` (`0x6FB0EA90..0x6FB0EB80`) and `LoadSound` (`0x6FB0EC84..0x6FB0ECA9`) keep `gnSoundBufferBytesLoaded + fileSize <= gnSoundBufferMaxBytes` (`[0x6fbcc278]`, clamped to `[0x300000, 0x500000]` = 3..5 MiB at `0x6FB50542..0x6FB50563`).
- `FreeSoundHdrTables` (`0x6FB0DF60..0x6FB0DFBF`, called from `SoundGameExit` `0x6FB0EF60` at `0x6FB0EF7D`) calls `FreeSoundBuffer` for every loaded entry `1..count-1`.
- Port (`src/client/audio/sfx-chunk-loader.ts`): `SfxChunkLoader` enforces an LRU byte cap on `packCache` (`DEFAULT_SFX_PACK_CACHE_MAX_BYTES_113C = 0x500000`, 5 MiB; the 27 baked `.bin` packs total 9,450,061 bytes / ~9.01 MiB), exposes `cachedPackBytes` / `cachedPackCount` / `hasCachedPack` / `freePack` / `clearPacks` / `clear` / `dispose`, and avoids caching stale in-flight fetches freed before completion. `AudioRuntime113c.dispose()` disposes an owned loader (`options.loader === undefined`), and `SharedAssetPool.clear()` disposes the shared loader.

## 2. `SoundGameInit` (`D2Client:0x6FB0EF90`) & `MusicReset` (`D2Client:0x6FAF5520`)

- `SoundGameInit` (`0x6FB0EF90..0x6FB0F01D`) reloads sound tables (`0x6FB0DFD0`), resets the channel pool (`0x6FB0D730`), sets `soundEnabled = 1` and `handleCounter = 0`, calls `AmbientReset` (`0x6FAFF7C0`) and `MusicReset` (`0x6FAF5520`), zeroes `0x400` area-speech dwords (`0x6FBCA7E8`), resets monster neutral cooldown globals (`0x6FBCC4C0..0x6FBCC4D0`), calls `D2sound!#10061(255)` (`0x6FB0EFFE`), and zeroes the sound clock (`0x6FBCC268..0x6FBCC274`).
- `MusicReset` (`0x6FAF5520..0x6FAF556E`) clears `0x6FBCC340..0x6FBCC354`, `0x6FBCC374`, and `rep stos` zeroes the 28-entry resume-marker table `[0x6FBC75B8]` (`4657..4684`).
- Port: `MusicStreamer.reset()` calls `stop()`, zeroes `resumeBlockFrames`, and resets `currentTick` / `roomStampTick`. `AudioRuntime113c.gameInit()` calls `musicStreamer.reset()` and restores `masterGain` to `isEffectiveMuted() ? 0 : 1`.

## 3. `UnitSoundPosition` (`D2Client:0x6FB37F30`)

- Calls `D2Common!#10628` (`GetClientCoords`) on both `gpPlayer` and `unit` without pre-rounding sub-tile coordinates (`x32 = floor(x * 32)`). Callers in `online-session.ts`, `session-event-processor.ts`, `audio-runtime-113c.ts`, and `skill-sounds-113c.ts` (lockstep with `pack-skill-sounds.ts`) pass unrounded fractional sub-tile world positions into `unitSoundPosition113c`.

## 4. `StopEventsExcept` (`D2Client:0x6FB38770`) & `StopAmbienceExcept` (`D2Client:0x6FB38810`)

- Both take two raw IDs `(keepId1, keepId2)` (`ret 0x8`) and compare `row[rec.id].groupBase` (`[row+0x60]`) directly against `keepId1` and `keepId2` (`0x6FB387B6` / `0x6FB387DD` and `0x6FB38856` / `0x6FB3887D`) without normalizing the arguments through `row(arg).groupBase`.
- `StopEventsExcept` spans `0x48..0xC9` (`72..201`); `StopAmbienceExcept` spans `0x34..0x47` (`52..71`).
- In `Sounds.txt`, 7 nested group leaders have `groupBase !== id` (134->133, 138->134, 991->986, 1139->1136, 1201->1198, 1288->1284, 2065->2061). `event_lair_1` (138, used in 7 slots across 5 `SoundEnviron.txt` environments) has `groupBase = 134` while `139..142` have `groupBase = 138`. Passing `keepId1 = 138` therefore spares `139..142` and stops `135..138`.

## 5. `StopMusic` (`D2Client:0x6FB388B0`) & `Fade` (`D2Client:0x6FB38230`)

- `StopMusic` (`0x6FB388B0..0x6FB3892F`) sets `stop = 1` on active records in `4657..4684` (`[0x6fbcc25c..0x6fbcc260]`) and calls `Fade(handle, fadeOut, 0, 0)` when `fadeOut != 0 && state == 1`.
- `Fade` (`0x6FB382B4..0x6FB382D3`) keeps an existing fade intact when `r.fading && target === r.ft && (now + dur) >= r.fe`, so repeated `StopMusic` / zone transitions never restart or extend an in-progress fade-out to 0.
- Port: `MusicStreamer.beginDeckFadeOut` preserves an existing `toGain === 0` fade-out whose remaining ticks are `<= fadeOutTicks` (shared by `fadeOutBgm` and `playTrack`). `AudioRuntime113c.stopMusic(immediate = false)` invokes `records.stopMusicRecords113c()` and `musicStreamer.stopMusic(immediate)` so `Fade Out` is honored.

## 6. `PlaySound` (`D2Client:0x6FB38A70`)

- Only validates `soundEnabled != 0`, `id > 0` (`0x6FB38A81`), and `row.volume != 0` (`0x6FB38AB7`). Stores `a2` verbatim (`[rec+0x38]`, independent of `SetVolume`), initializes `state = 0` (pending), and defers variant selection and channel start until `SoundUpdate` (`0x6FB38DD0`) -> `StartSound` (`0x6FB0D7A0`).
- All 4 unshipped monster rows (`1595..1598`, `regurgitator_neutral_1..4`) have `Volume = 0` in `Sounds.txt`, so `play()` returns `0` via the volume check. Removing the `play()` D9 pre-roll, the `options.volume -> a2 = 2` coercion, and `eagerStartOnPlay` eliminates double RNG draws on mixed groups and matches `0x6FB38A70`.

## 7. `DetachUnitFromSound` (`D2Client:0x6FB38C20`)

- Calls `D2sound!#10062` (`0x6f9b86c0`), which unlinks only the **first** matching node from `[unit+0x78]` and `[rec+0x28]`, preserving duplicate Compound-reuse reference counts. When `[rec+0x28]` becomes empty (`0x6FB38CB6`), calls `StopWithFade` (`0x6FB38550`) if `forceStop != 0` or if `row.loop && !(rec.fading && rec.ft == 0)`.
- `DetachAllUnitSounds` (`0x6FAD3120`) loops every node of `[unit+0x78]` calling `0x6FB38C20(handle, unit, bForceStop)` once per attachment.
- `IsUnitSoundPlaying` (`0x6FAD25D0..0x6FAD269D`) resolves `groupBase = row[soundId].groupBase` and `groupSize = row[groupBase].groupSize`, testing `rec.id in [groupBase, groupBase + groupSize)` (matches `resolveSoundGroupRange` using the leader row's `groupSize`).

## 8. `CircularFrameDistance` (`D2Client:0x6FB395D0`)

- Tests `(stepLen & (stepLen - 1)) == 0` (`0x6FB395D1..0x6FB395D9`). For power-of-2 `stepLen`, reduces both operands with bitwise AND (`x & (stepLen - 1)`, Euclidean wrap into `[0, stepLen - 1]`); otherwise uses signed `idiv` remainder (`0x6FB395E3..0x6FB395EB`).

## 9. `ExitGamePlayCutScene` (`D2Client:0x6FB399A0`)

- Before playback (`0x6FB39A9B..0x6FB39AA5`): calls `StopAllChannels` (`0x6FB0D110`), `StopAllRecords` (`0x6FB385A0`), and `MusicReset` (`0x6FAF5520`).
- After playback (`0x6FB39E2C..0x6FB39E64`): clears `[0x6fbbf2f4]` (`expansionDiabloCompleted`), sends `C2S 0x48` (`CancelController`), and when `[0x6fbbf2f0]` (`classicEndgameCompleted`) is set or `cinematicIdx == 7` (`D2X_OUT`), clears `[0x6fbbf2f0]` and calls `LeaveGame` (`0x6FAF2850`), setting `[0x6fbcc3b0]` only for `cinematicIdx == 7`.

## 10. `D2sound!#10039` `OpenStream` (`D2sound:0x6F9B66F0`)

- Passes byte offset `offsetFrames * 4` (`0x6F9B674A`) directly to `Storm!#255` (`0x6f9b5f3e`).
- Port (`MusicStreamer.seekDeck`): assigns `element.currentTime = seekSec` synchronously when `readyState !== 0`; when `readyState === 0` (`HAVE_NOTHING`) and `seekSec > 0` (or if synchronous assignment throws), defers the seek to `loadedmetadata` with an `error` listener and per-deck `seekToken` + `trackId` cleanup on `haltDeck`, reassignment, or completion.

## 11. `D2sound!#10023` `FadeOutGlobalVolume` (`D2sound:0x6F9B7510`)

- Steps global volume scale `[0x6f9c5994]` down to `0` over `ms` in 20 ms steps (no-op when already `0`). Called with `0xB4` (`180` ms) on game exit (`D2Client:0x6FAF4E38`, `0x6FAF5153`), followed by channel/record teardown and `D2sound!#10061(255)` (`0x6FAF4E47`).
- Port: `AudioRuntime113c.gameExit(immediate = false)` schedules `masterGain.gain.linearRampToValueAtTime(0, now + 0.18)` with deferred `AudioBufferSourceNode.stop(now + 0.18)` and deferred pause of WebAudio-routed BGM decks, then restores `masterGain` after 180 ms (cancelled immediately by `gameInit()`, `dispose()`, `onCutsceneStart113c()`, `unlock()`, or new playback).
