# D2Client Draw, Render, Wall Fade, Backdrop, Input & UI Panels (v1.13c)

Disassembly and MPQ notes verified against retail Diablo II: Lord of Destruction v1.13c (`D2Client.dll`, `D2Common.dll`, `d2data.mpq`) for the 11 Wave C4b Cluster F targets (`#2199`).

## 1. Wall & Roof Layer Encoding (`D2Common.dll` `0x6FDB8AB6` / `0x6FDB8E46` / `0x6FDB8FCA`)

- DRLG stores the 1-based wall/roof layer `(((rawFlags >> 18) & 3) + 1)` in `D2DrlgTileDataStrc::dwFlags` (`+0x14`) bits `14..16` (mask `0x1C000`): values `1..4` (`0x4000`, `0x8000`, `0xC000`, `0x10000`). Shadow tiles (`type == 0x0D`) skip this write (`0x6FDB8AB1`).

## 2. `DrawRoofs` (`D2Client.dll 0x6FAC3A00`)

- Outer 4-pass loop `ebx = 1..4` (`0x6FAC3A63..0x6FAC3C5F`) computes `edx = ebx << 14` and tests `(dwFlags & edx) == edx` (`0x6FAC3AB6..0x6FAC3ABC`).
- Note on the bitmask test: a layer-3 roof (`0xC000`) satisfies `(dwFlags & edx) == edx` on passes 1, 2, and 3; its final draw occurs on pass 3, so matching exact `wallLayer === pass` preserves final stacking order `1 -> 2 -> 3 -> 4` without triple-blending fading translucent roofs.
- Skips roofs with `dwFlags & 0x408` (`0x6FAC3B2F`) when not overridden by POPS fade visibility.

## 3. Upper-Wall Layer Ordering (`D2Client.dll 0x6FB2A340`)

- `0x6FB2A4A2..0x6FB2A4EA` inserts upper-wall entries into `[cell + 0x14]` ascending by the 3-bit wall layer `(dwFlags >> 14) & 7`.
- Note: 1.13c's linked-list insertion checks `while (cur->next != NULL)` and breaks on `newLayer < curLayer`, so it skips comparing against the lone tail node; DS1 wall layers arrive in ascending order `1..4`.
- `d2map.ts` and `scene-source.ts` preserve `wallLayer` and `tileFlags` (including `TOP_CORNER_LEFT_TYPE` companions) and break same-cell wall ties ascending by `resolveWallLayer113c` while preserving `(cellX + cellY, sortY)` monotonicity for entity interleaving (`0x6FB4EE90`).

## 4. Hover Tie-Break Distance (`D2Client.dll 0x6FB010B0`)

- Calls `D2Common.#10651` (`0x6FABC1D2`, pixel X `16 * (x - y)`) and `D2Common.#11142` (`0x6FABC1F6`, pixel Y `8 * (x + y)`), returning `(pxA - pxB)^2 + (pyA - pyB)^2`.
- Called by `0x6FB02119..0x6FB0212D` to break equal-priority hover ties against the local player (4:1 ratio between horizontal NE-SW and vertical NW-SE axes).

## 5. Screen-to-World Unprojection & Shake (`D2Client.dll 0x6FB010F0`)

- When `D2gfx.#10013` (`0x6FABD07E`, perspective) is non-zero (`0x6FB010F5..0x6FB01148`): `y -= trunc(y / 40)`, `x += trunc((40 - trunc(y / 4)) * (x - halfW) / halfW)` where `halfW = trunc(screenWidth / 2)`.
- Adds `gWorldOffsetX - gPanelOffset` (`0x6FBC9960 - 0x6FBCC418`) and `gWorldOffsetY - 8` (`0x6FBC995C - 8`), where `0x6FB3B158..0x6FB3B1A7` adds `UpdateScreenShake` pixel offsets into `gWorldOffsetX/Y`.
- The port feeds active `shakeOffsetX` / `shakeOffsetY` into `ViewportCamera` in `CommandMapper.syncCameraState()` and `session-render-builder.ts` (and keeps perspective mode optional behind `unwarpPerspectiveScreenPoint113c` since the renderer is 2D orthographic).

## 6. `GetSelectedUnit` Lock Validation (`D2Client.dll 0x6FB01A80`)

- If `gHasSelectedUnit` (`[0x6FBCC2F4]`) is `0`, returns `NULL` immediately (`0x6FB01A87`) without clearing `gSelectionLocked` (`[0x6FBCC2F8]`, preserving empty-ground hold lock `0x6FACB8F0`).
- Otherwise looks up the cached `(type, id)` unit via `0x6FB54E20` and validates `HitTest(unit, 0, 0, 0)` (`0x6FB568E0`). On `NULL` or `0`, clears BOTH `gSelectionLocked = 0` (`0x6FB01AC4`) and `gHasSelectedUnit = 0` (`0x6FB01ACE`).
- Note on `/nopickup` (`[0x6FBCC2F0]`): `D2Client.dll` reads `0x6FBCC2F0` only in hover-pick `0x6FB01E80` (`0x6FB01EDB`, `0x6FB02011`), not inside `HitTest` (`0x6FB568E0`).

## 7. FPS / Framerate Overlay (`D2Client.dll 0x6FB0A9A0`)

- Both `/fps` (`[0x6FBCC2C8] = 1`, `0x6FB20819`) and `/framerate` (`[0x6FBCC2C8] = 0`, `0x6FB2091F`) draw left-aligned via `D2gfx.#10050` (`0x6FABD174`):
  - `(10, 2)`: `"%d FPS  %d Skip"` (`0x6FB85844`)
  - `(160, 2)`: `"Ping: %d"` (`0x6FB85838`)
  - `(500, 2)`: `"Video: %s"` (`0x6FB857D0`, jump table `0x6FB0ABE4` on `D2gfx.#10078`: `1,2 = Software`, `3 = DirectDraw`, `4 = Glide`, `5 = OpenGL`, `6 = Direct3D`, `7 = RAVE`, else `Unknown`)
- `[0x6FBCC2C8]` is tested at `0x6FB0AB3B` after `Video: %s` to gate the extended diagnostic rows at `y = 0x78, 0x84, 0x90, 0x9C, 0xA8` (`GFX Memory->%i`, `COF Memory->%i of %i`, `Sprite Cache Memory->%i of %i`, `Async Files->%i`, `CelData Cache Memory->%i of %i`). Win32 `GlobalMemoryStatus` `Phys`/`Page` rows (`y = 0x10`) are omitted in the browser.
- Skip rate (`[0x6FBC9810]`): `0x6FAF23A0..0x6FAF23FE` averages `[0x6FBC9814]` (incremented at `0x6FAF4E94`) over a `3000 ms` (`0xBB8`) window via `trunc(skipped / 3)`.

## 8. `D2TextSlid_Draw` Message Log (`D2Client.dll 0x6FB17FD0`)

- Scrollbar arrow frames (`textslid.dc6`): up = `pressed ? 11 : 9` (`0x6FB18047..0x6FB18060`), down = `pressed ? 10 : 8` (`0x6FB180D2..0x6FB180E4`).
- Held-arrow auto-repeat (`0x6FB1832B..0x6FB18423`): resets `[ebx+0x18076E] = 0` on arrow mouse-down (`0x6FB17A71`, `0x6FB17A96`); on each draw while the arrow is pressed and cursor stays inside its hit rect, increments the counter and scrolls when `counter != 0 && counter % 10 != 0`.
- Entry layout (`0x6FB17E31`, `0x6FB17E59`, `0x6FB18187..0x6FB1819B`): `y = boxY + 25 + lineIdx * 14 + entryIdx * entrySpacing` (`entrySpacing = 2` in `0x6FB2C864`, giving `16 px` per single-line entry), capped at `0x80` (128) entries (`0x6FB18140`).
- Selected-entry highlight (`0x6FB1814C..0x6FB18161`): blue (`color = 3`) when `selectedIndex == i && selectable != 0`.
- Per-entry font (`0x6FB18166..0x6FB18173`): uses `[ebx+0x180744]` default font when `font == 0x0E`.

## 9. UI Item Sprite Renderer (`D2Client.dll 0x6FB1B5A0`)

- Gold stack tier (`0x6FB1B5C0..0x6FB1B5ED`): for `ITEMTYPE_Gold (4)`, reads stat `0x0E` (`STAT_GOLD`): `< 100 -> 0`, `100..499 -> 1`, `500..4999 -> 2`, `>= 5000 -> 3`.
- MPQ verification (`d2data.mpq`): `data\global\items\invgld.dc6` ships with **1 group × 1 frame (`28×28`)** (unlike `flpgld.dc6`, which has 4 groups × 17 frames). `resolveItemSpriteKey` / `resolveItemSpriteRect` resolve `invgld_0..3` when present in `itemRects` and fall back to `invgld`; `pack-ui.ts` emits `invgld_${g}` when a multi-group `invgld.dc6` is supplied.
- Item overlay (`0x6FB1B6B7..0x6FB1B6DF`): calls `DrawUnitOverlays` (`0x6FB1AEE0`, e.g. `itemgleam` / `multigleam`) centered at `(x + (w >>> 1), y + (h >>> 1))` over the rendered item icon.

## 10. Overhead Speech-Bubble De-Overlapper (`D2Client.dll 0x6FB2AF20`)

- Caps tracked rectangles at `16` (`0x10`, `0x6FB2AF28`), returning `0` (`null`) when full.
- Stores the first bubble unconditionally (`0x6FB2AF36`) and any subsequent non-intersecting bubble immediately (`USER32!IntersectRect`, `0x6FB2AF8B`).
- On collision (`0x6FB2AFA2..0x6FB2B0A0`), loops `dx = 50..350` step `50` (`0x32`), `dy = 35..245` step `35` (`0x23`), and `i = 0..7` (count `8` at `0x6FB913FC`), indexing `DWORD [i * 4 + 0x6FB913DC]` = `[1, 1, -1, 1, 1, -1, -1, -1]` for **both** X and Y offsets (original binary indexes stride 4 rather than stride 8 pairs). Each candidate tests a `400×280` (`0x190 × 0x118`) rect against `[0, ScreenW] × [0, ScreenH]` (`0x6FB8BC48` / `0x6FB8BC4C`) and all placed rects, returning `0` if none fits.

## 11. Arreat Summit Backdrop (`D2Client.dll 0x6FB3A6C0`)

- Early-returns immediately when `DWORD [0x6FBCC3A4] != 0` (`0x6FB3A6CE..0x6FB3A6E5`).
- On first call (`[0x6FBCBF28] == 0`), initializes 10 clouds and falls straight through into the step loop (`0x6FB3AB35 -> 0x6FB3AB3D`) without skipping the first tick.
- Reads live screen width `[0x6FBA9E14]` every frame for cloud wrap limit `(width + 0x170) * 16` (`0x6FB3AB3D`; sibling `ArcaneStarfield113c` respawn `0x6FB3AC40` likewise reads live width `[0x6FBA9E14]` and height `[0x6FBA9E18]`).
- Draws both additive `cloud01` frames with `dwColor = 0xDDDDDDDD` (`[221/255, 221/255, 221/255, 1]`, `0x6FB3ABCE`, `0x6FB3ABF1`).

## 12. Waypoint UI Mouse-Down & Hit-Tests (`D2Client.dll 0x6FB5A4E0`)

- Act tabs (`0x6FB5A290..0x6FB5A30E`): `0 <= relY <= 30` (`0x1E`), `0 <= relX <= 320` (`0x140`); 5×64 px in Expansion (`0x40` stride), 4×80 px in Classic (`0x50` stride). Plays `Sounds.txt` ID `6` (`cursor_switch`, `0x6FB5A54D`) only when switching to a different tab (`0x6FB5A53D`).
- Close button (`0x6FB5A579..0x6FB5A5A1`, `0x6FB5A310..0x6FB5A333`): inclusive `relX ∈ [273, 308]`, `relY ∈ [387, 420]`. Plays `Sounds.txt` ID `4` (`cursor_button_click`, `0x6FB5A5C3`) on mouse-down.
- Rows (`0x6FB5A240..0x6FB5A286`, `0x6FB59F00..0x6FB5A086`): strict open interval `(17, 297) × (rowY, rowY + 30)`. Plays `Sounds.txt` ID `4` (`0x6FB5A5C3`) on mouse-down only for unlocked, non-current rows.
