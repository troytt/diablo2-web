# D2Client v1.13c — Weather, Floor Drawing, Congratz & Disconnect Parity (Wave C4b Cluster C)

Disassembly reference for `D2Client.dll` (ImageBase `0x6FAB0000`), `D2Common.dll`, `D2gfx.dll`, `D2DDraw.dll`, `D2Direct3D.dll`, and retail `d2data.mpq` / `Patch_D2.mpq` / `d2exp.mpq` tables (issue #2199, 9 findings).

## 1. `DrawFloorTile` (`D2Client:0x6FAC3CE0`) & `View_SetRect` (`D2Client:0x6FB3A4D0`)

- At `0x6FAC3CED`, `DrawFloorTile` tests `dwFlags & 0x408` and returns immediately without drawing or registering the tile as a visible water tile (collision is still stamped when building the tile grid).
- At `0x6FAC3D24..0x6FAC3D55`, the tile's screen position is compared against `[view+0x14]` (`rcFloorClip`) using half-open signed bounds `jl` / `jge`: `sx in [left, right)` and `sy in [top, bottom)`.
- All 6 `USER32.SetRect` (`0x6FB7F110`) callers in `D2Client.dll` were audited; `View_SetRect` (`0x6FB3A4D0..0x6FB3A52C`) is the sole writer of `[view+0x14]`:
  - 2D: `(-80, -80, gnScreenWidth + 80, gnScreenHeight - 47)` (at `800x600`, `sx = -80` and `sy = -80` are **included**, `sy = 553` is **excluded**).
  - Perspective: `(-125, -110, gnScreenWidth + 110, gnScreenHeight - 47)`.
  - **Correction vs prior audit note**: `rcFloorClip` does **not** narrow X to half-width when a single side panel is open. `rcScreen` (`[view+0x04]`) shifts the camera origin by `±W/4` with width `W`; only `Weather_DrawParticles` (`0x6FB2FE80`) and `Weather_DrawCels` (`0x6FB2FC70`) narrow X to half-width, while both panels open (`panel == 3`) skips the entire world draw at `0x6FAF4361`.

## 2. `DrawFloors` (`D2Client:0x6FAC4050`) & `DRLG_InitActDefaultTile` (`D2Common:0x6FD7E0C0`)

- Floor tiles are emitted in 2 explicit layer passes (`floorLayer = 1..2`, from `(dwFlags >>> 14) & 7`), skipping `dwFlags & 0x408`.
- Cross-checked `data\global\excel\levels.bin` (137 rows, stride 544) against `Levels.txt` (100% match):
  - `DrawEdges` (`+0x09` u8) is non-zero on **22** levels: `[2, 3, 4, 5, 6, 7, 17, 38, 40, 41, 42, 43, 44, 45, 46, 79, 80, 81, 82, 83, 134, 136]`. All 89 indoor levels have `0`, and 25 outdoor levels also have `0`.
  - `FloorFilter` (`+0x214` u32) is `0` on **6** levels: `[110, 111, 112, 117, 120, 121]`; the remaining 130 playable levels have `1`.
- Edge-fill (`0x6FAC40C1`): runs only when no side panel is open (`[0x6FBCC414] == 0`) and resolution mode is `800x600` (`D2gfx.#10031 == 2`, with widescreen frustum skirt retained above `800x600` for wide viewports).
- Margins (`0x6FAC42CA..0x6FAC42EC`): min margin `30` (2D) / `33` (perspective), max margin `25` (2D) / `23` (perspective). `0x6FAC3FD0` snaps to a multiple of 5 and stamps `3` consecutive cells along each side with `bFloorFilter = 1` (`0x6FAC3FC3`).
- `D2Common:0x6FD7E0C0` (returned via `#10833` at `0x6FD8BAC0`) default Act floor tiles:
  - Act 1: `(style=0, sequence=0)`
  - Act 2: `(style=0, sequence=1)`
  - Act 3: `(style=29, sequence=12)`
  - Acts 4 & 5: returns early (`pTileGfx = null`).
- Backend filter flag: `D2DDraw:0x6F8C5FB0` ignores `bFloorFilter` (nearest); `D2Direct3D:0x6F88903A..0x6F889072` switches `D3DTSS_MAGFILTER` (`0x10`) and `D3DTSS_MINFILTER` (`0x11`) between `LINEAR` (`2`) and `POINT` (`1`). In the WebGL renderer, non-indexed RGBA atlases toggle `GL_LINEAR` / `GL_NEAREST`, while R8 palette-indexed tile atlases remain `GL_NEAREST` to avoid interpolating palette indices.

## 3. Victory Screen (`DrawCongratz` `0x6FAF3A70`, `DrawCongratzStaticText` `0x6FAF3710`, `DrawCongratzNameAndTitle` `0x6FAF2C70`)

- Switches on Expansion flag `[0x6FBC9854]`:
  - **Expansion (`!= 0`, 800x600)**: `data\global\ui\menu\endgame2.dc6` + `data\global\palette\endgame2\pal.pl2`. Font42 color 4 rows (bottom-anchored): `#5098` at `100`, character name at `187`, `#5100` at `272`, title+name at `357`. OK button `endgameok.dc6` at `(352, 520)`, `#5102` label at `512`.
  - **Classic (`== 0`, 640x480)**: resolution switches to `640x480` at `0x6FAF5219..0x6FAF5224` (centered at `(80, 60)` over `#000000` on the 800x600 canvas). Uses `data\global\ui\menu\endgame.dc6` (8 frames, non-flipped) and `data\global\palette\endgame\pal.pl2` (distinct `textShifts[4]`).
    - Exact 8-frame placement (`0x6FAF3BC5..0x6FAF3CE6`, noting `dec edx`/`dec ecx` bottom `H - 1 = 479` for frames 2 & 3 vs `H = 480` for frames 6 & 7):
      - `0` (`256x256`): `(0, 0)`
      - `1` (`64x256`): `(256, 0)`
      - `2` (`256x224`): `(0, 255)` (`479 - 224`)
      - `3` (`64x224`): `(256, 255)` (`479 - 224`)
      - `4` (`256x256`): `(320, 0)`
      - `5` (`64x256`): `(576, 0)`
      - `6` (`256x224`): `(320, 256)` (`480 - 224`)
      - `7` (`64x224`): `(576, 256)` (`480 - 224`)
    - Font42 color 4 rows (bottom-anchored, 640x480 coordinates): `#5098` at `62` (`0x3E`), `#5099` (`"You Have Vanquished Diablo"`) at `107` (`0x6B`), character name at `187` (`0xBB`), `#5100` at `232` (`0xE8`), title+name at `277` (`0x115`). OK button at `(272, 400)` (`320 - 48, 480 - 80`), `#5102` label at `392` (`480 - 88`).

## 4. Disconnect Error (`DrawDisconnectError` `0x6FAF3420`, `SetDisconnectError` `0x6FAF3550`, loop `0x6FAF3A40`)

- `SetDisconnectError` (`0x6FAF3550`):
  - Returns immediately if `[0x6FBCC3D0] != 0` (already active), `[0x6FBCC388] != 0` (Classic endgame armed), or `[0x6FBCC3B0] != 0` (Expansion completion armed).
  - Stores `errorCode` in `[0x6FBC9938]`; clamps `>= 0x1D` (`29`) (and `< 0`) to `9`.
  - Calls `CloseCancelableUI(1, 0)` (`0x6FB6E350`), closing chat, all HUD panels, and the automap.
  - Sets countdown `[0x6FBCC3D0] = 0x258` (`600` frames) and exits the game loop without tearing down BNCS/MCP (returning to lobby once complete; if BNCS/MCP already dropped via `pendingLost`, full session loss routes to login).
  - Mid-game connection loss passes `errorCode = 7` (`string #5357`, `"Your connection has been interrupted"`, `0x6FAF360A` / `0x6FB5CB3C`). S2C `0xB4` forwards `info.errorCode` via `0x6FB5CBF0`.
- `DrawDisconnectError` (`0x6FAF3420`):
  - Clears to black, looks up `u16 [0x6FBA4790 + errorCode * 2]` (29 entries; Expansion overrides `20 -> 21794` and `21 -> 21793`).
  - Measures text in Font 3 (`font42`). If `w < viewW - 40` (`0x28`), draws centered at `x = (viewW - w) >> 1`, `yBottom = 200` (`0xC8`), color `0` (white).
  - Otherwise switches to Font 2 (`font30`), wraps to `600` px (`0x258`), and draws each line `i` centered at `x = (viewW - lw) >> 1`, `yBottom = 200 + 2 * i * lineHeight` (`0x6FAF3511..0x6FAF3516`), color `0`.
- Modal callback `0x6FAF3A40` (entered from `0x6FAF5167` with no key/mouse handlers): draws the overlay, decrements `[0x6FBCC3D0]`, and exits when it reaches `0`.

## 5. Weather (`Weather_DrawParticles` `0x6FB2FE80`, `Weather_DrawOverlay` `0x6FB305A0`)

- `Weather_DrawParticles` (`0x6FB2FE83`): calls `D2gfx.#10047` (low-quality graphics gate) and returns immediately when active. The lightning flash is drawn in `Weather_DrawOverlay`, so it is **not** gated by `D2gfx.#10047`. The 9×4 snow-flake segment table at `0x6FB84988` matches `SNOW_SEGMENTS_113C`.
- `Weather_DrawOverlay` (`0x6FB305A0`):
  - Decrements the lightning trigger (`0x6FB3061E`) on every rendered world frame (`0x6FB3B2C6`), not only once per 25Hz simulation tick.
  - Fires thunder (`0x6FB30648..0x6FB306B5`) and its 3 RNG draws **before** checking `bRain` (`0x6FB306D6`), so `triggerThunder` is not suppressed by snowing or indoor/non-rainable levels.
