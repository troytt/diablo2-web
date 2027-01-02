# D2Launch.dll v1.13c Single Player "SELECT DIFFICULTY" Dialog (`0x6FA4DEC0`, `0x6FA4A700`, `DifficultyLevels.dc6`)

## 1. Binary & Asset Overview

- **`D2Launch.dll`** (ImageBase `0x6FA40000`, `.text` `0x6FA41000`, `.rdata` `0x6FA5C000`, `.data` `0x6FA60000`)
  - Character Selection `OK` handler (`0x6FA4DEC0`): callback of the `OK` button record `0x6FA62D80`
    (`x=627, y_bottom=572, 128x35`, hotkey `VK_RETURN`, `.tbl` `5102`). The slot double-click path
    (`0x6FA4E1E0..0x6FA4E1F3`, second click on the same slot within `0x1F4 = 500` ms of `GetTickCount`) calls the
    same function.
  - Dialog constructor (`0x6FA4A700`, `ret 0x4`, `arg0 = isExpansion`, `ebx = progression`).
  - Button callbacks `0x6FA4E240` / `0x6FA4E230` / `0x6FA4E220` -> `0x6FA4DE20(0 | 1 | 2)`.
  - Dialog dismiss (`0x6FA53A00`): destroys every control in the dialog list `0x6FA653C0[0x6FA65E34]`.
- **MPQ art**: `data\global\ui\CharSelect\DifficultyLevels.dc6` (format string `%s\ui\CharSelect\DifficultyLevels`
  at `0x6FA5E5DC`, loaded at `0x6FA533D2` into the cell-file global `0x6FA65C58`): 1 direction, 2 cells,
  `256x200` + `70x200` = `326x200`.
- **Strings** (`data\local\lng\<lng>\patchstring.tbl`, index = id − 10000):

| `.tbl` id | ENG | CHI |
|---:|---|---|
| `10016` | `HELL` | `地獄` |
| `10017` | `NIGHTMARE` | `惡夢` |
| `10018` | `NORMAL` | `普通` |
| `10019` | `SELECT DIFFICULTY` | `選擇困難度` |

---

## 2. `OK` Handler Gate (`0x6FA4DEC0`)

Globals: `0x6FA65ABC` = launcher game-config block, `0x6FA65AD4` = menu mode (`0` Single Player, `1` Battle.net,
`2` Other Multiplayer, `3` Open Battle.net), `0x6FA64DB0` = selected slot index, `0x6FA65EC8` = character list head
(`next` at `+0x34C`). Per-character status word at `+0x324`: `0x04` hardcore, `0x08` dead, `0x20` expansion,
`(w >> 8) & 0x1F` progression.

1. `0x6FA4DEF0`: `mov byte [cfg+0x20C], 0` — the game difficulty is **always reset to Normal** first.
2. `0x6FA4E071..0x6FA4E09B`: hardcore **and** dead while mode is `0` or `2` -> popup `.tbl` `5304`
   (`"You cannot create or join games with a dead hardcore character."`), no game.
3. `0x6FA4E0B0..0x6FA4E0BD`: the difficulty dialog is only considered for mode `0` (Single Player), or mode `2`
   with `[cfg+0x15] == 8`. Battle.net modes fall through to `0x6FA4E0F8` (difficulty is chosen in the
   `D2Multi.dll` Create Game panel instead).
4. `0x6FA4E0BF..0x6FA4E0E3`:

```
ebx = (status >> 8) & 0x1F            ; progression
if (status & 0x20)  need = 5          ; Expansion: 5 acts per difficulty
else                need = 4          ; Classic:   4 acts per difficulty
if (ebx < need) goto 0x6FA4E0F8       ; enter the game directly (Normal)
push (status & 0x20); call 0x6FA4A700 ; open "SELECT DIFFICULTY"
```

So a character that has not completed Normal never sees the dialog and always starts a Normal game.

---

## 3. Dialog Controls (`0x6FA4A700`, `.data` `0x6FA62EA0..0x6FA62F90`)

48-byte (`0x30`) D2Win control records:
`[type, x, y_bottom, w, h, hotkeyVK / param, strId, ppCellFile, callback, 0, pFontInfo, flags]`, `y_top = y_bottom - h`.

| VA | Type | `x` | `y_bottom` | `w` | `h` | `y_top` | Asset / Font | Hotkey | `strId` | Callback | Role |
|---|---|---:|---:|---:|---:|---:|---|---|---:|---|---|
| `0x6FA62F60` | `2` (`IMAGE`) | `237` | `400` | `326` | `200` | `200` | `DifficultyLevels.dc6` (`0x6FA65C58`) | — | — | — | Dialog frame |
| `0x6FA62F30` | `4` (`TEXTBOX`) | `264` | `260` | `272` | `35` | `225` | font info `0x6FA60BD0` = `{7}` (Font24), flags `2` | — | `10019` (set at `0x6FA4A78E`) | — | Title |
| `0x6FA62EA0` | `6` (`BUTTON`) | `264` | `297` | `272` | `35` | `262` | `WideButtonBlank.dc6` (`0x6FA65C24`) | `0x52` `'R'` | `10018` | `0x6FA4E240` -> `0x6FA4DE20(0)` | NORMAL |
| `0x6FA62ED0` | `6` (`BUTTON`) | `264` | `340` | `272` | `35` | `305` | `WideButtonBlank.dc6` | `0x4E` `'N'` | `10017` | `0x6FA4E230` -> `0x6FA4DE20(1)` | NIGHTMARE |
| `0x6FA62F00` | `6` (`BUTTON`) | `264` | `383` | `272` | `35` | `348` | `WideButtonBlank.dc6` | `0x48` `'H'` | `10016` | `0x6FA4E220` -> `0x6FA4DE20(2)` | HELL |
| `0x6FA62F90` | `6` (`BUTTON`) | `900` | `900` | `10` | `10` | `890` | none (off-screen) | `0x1B` `VK_ESCAPE` | — | `0x6FA53A00` | Close dialog |

- Title text: `D2Win.#10000(pTextBox, D2Lang(10019), 7, 0, 0)` at `0x6FA4A780..0x6FA4A7A1`. The first stack
  argument is stored per line at `line+0x14` (`D2Win.dll` `0x6F8E95B6..0x6F8E95D0`) and is passed as `7` here,
  versus `0` for the white popup message lines elsewhere in `D2Launch.dll`; the port renders it as colour index `7`.
- NORMAL and NIGHTMARE are created enabled (`D2Win.#10001(pBtn, 1)` only).
- HELL (`0x6FA4A833..0x6FA4A862`) is first disabled (`D2Win.#10147(pBtn, 0)`), then re-enabled only when
  `progression >= 10` (Expansion, `arg0 != 0`) or `progression >= 8` (Classic).
- `0x6FA4DE20(n)`: `mov byte [cfg+0x20C], n`, then continues into the normal "enter game with this character" path
  (`0x6FA52B60`, `0x6FA5AAB0`).
- `VK_ESCAPE` only destroys the dialog controls; the Character Selection screen stays as it was.

Unlock summary (matches `D2Multi.dll` `0x6F9E5182..0x6F9E52CD` for Battle.net Create Game):

| Character | Dialog shown | NIGHTMARE | HELL |
|---|---|---|---|
| Expansion | `progression >= 5` | `>= 5` | `>= 10` |
| Classic | `progression >= 4` | `>= 4` | `>= 8` |

---

## 4. Web Port Mapping

| 1.13c | Port |
|---|---|
| `0x6FA4DEC0` gate | `openSinglePlayerDifficultyDialog` (`src/client/frontend/flow-state.ts`), called from `FrontendRenderer.confirmCharSelect` for the `OK` button, slot double-click and Enter |
| `0x6FA4A700` controls | `SINGLE_PLAYER_DIFFICULTY_DIALOG_113C` + `FrontendRenderer.renderSinglePlayerDifficultyDialog` / `getSinglePlayerDifficultyButtons` |
| `0x6FA4DE20(n)` | `chooseSinglePlayerDifficulty` -> `state.difficulty` -> `lobby.enterGame({ difficulty })` in `startSinglePlayerGame` (`src/client/main.ts`) |
| `0x6FA53A00` | `closeSinglePlayerDifficultyDialog` |
| `DifficultyLevels.dc6` | `public/ui/frontend/difficulty-levels.png` (`326x200`, `sky` palette, `pack-frontend-ui.ts`) |

Not derived from the binary / not ported:

- The port treats the dialog as modal (clicks and keys outside the three buttons and Escape are swallowed), the
  same way it treats its `popupModal`. How D2Win routes input to the Character Selection controls that remain
  alive underneath the dialog has not been traced.
- The title is vertically centred in its `272x35` text box; the exact D2Win text-box baseline was not traced.
- The dead-hardcore popup (`.tbl` `5304`, step 2 above) is not ported; the roster model has no `dead` flag.
