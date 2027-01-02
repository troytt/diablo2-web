# D2Launch.dll v1.13c Front-End Confirmation Dialogs (`0x6FA4A410`, `0x6FA4A590`, `0x6FA547A0`)

## 1. Binary & Asset Overview

- **`D2Launch.dll`** (ImageBase `0x6FA40000`, `.text` `0x6FA41000`, `.rdata` `0x6FA5C000`, `.data` `0x6FA60000`; byte-identical on disk in Project Diablo 2 with no runtime patches affecting these three dialogs).
- **MPQ art** (loaded in `0x6FA53550..0x6FA535E5`):
  - `%s\ui\FrontEnd\PopUpOKCancel` (`0x6FA5E488` -> cell global `0x6FA65C6C`), `264x176`.
  - `%s\ui\FrontEnd\PopUpOKCancel2` (`0x6FA5E468` -> cell global `0x6FA65C70`), `264x176` (`public/ui/frontend/popup-okcancel.png`, two carved `96x32` button wells at local `(13, 131)` and `(153, 131)`).
  - `%s\ui\FrontEnd\OkCancelButtonBlank` (`0x6FA5E444` -> cell global `0x6FA65C9C`), `96x32`.
  - `%s\ui\FrontEnd\CancelButtonBlank` (`0x6FA5E420` -> cell global `0x6FA65CA0`), `96x32` (`public/ui/frontend/btn-popup-small.png`, 2 states = `192x32`).
- **Dialog dismiss / control list**: `0x6FA653C0[0x6FA65E34]` (identical modal control stack used by `0x6FA4A700` Single Player "SELECT DIFFICULTY").

---

## 2. Delete Character Confirmation (`0x6FA4B5F0` -> `0x6FA4A410`)

- Trigger: `DELETE CHARACTER` button record `0x6FA62E40` (`x=433, y_bottom=528, w=168, h=60`, `y_top=468`) -> callback `0x6FA4B5F0` -> calls `0x6FA4A410`.
- Controls (`.data` `0x6FA63740..0x6FA637D0`, 48-byte `D2Win` control records, `y_top = y_bottom - h`):

| VA | Type | `x` | `y_bottom` | `w` | `h` | `y_top` | Asset / Font | Hotkey | `strId` | Callback | Role |
|---|---|---:|---:|---:|---:|---:|---|---|---:|---|---|
| `0x6FA63740` | `2` (`IMAGE`) | `268` | `350` | `264` | `176` | `174` | `PopUpOKCancel2.dc6` (`0x6FA65C70`) | — | — | — | Dialog frame |
| `0x6FA63770` | `6` (`BUTTON`) | `281` | `337` | `96` | `32` | `305` | `CancelButtonBlank.dc6` (`0x6FA65CA0`) | `0x1B` `VK_ESCAPE` | `5167` (`NO`) | `0x6FA4A3D0` | Cancel / dismiss |
| `0x6FA637A0` | `6` (`BUTTON`) | `421` | `337` | `96` | `32` | `305` | `CancelButtonBlank.dc6` (`0x6FA65CA0`) | `0x00` (none) | `5166` (`YES`) | `0x6FA4DB60` | Confirm delete |
| `0x6FA637D0` | `4` (`TEXTBOX`) | `268` | `320` | `264` | `120` | `200` | font `0x6FA60BD8` = `{1}` (`Font16`), flags `2` | — | `5163` (`0x142B`, added at `0x6FA4A523`) | — | Warning text |

- **Critical safety detail**: The confirm (`YES`) button at `0x6FA637A0` intentionally has **no `VK_RETURN` hotkey (`hk = 0`)**, while the cancel (`NO`) button at `0x6FA63770` has `VK_ESCAPE (0x1B)`. Accidental `Enter` never deletes a character.
- `0x6FA4A3D0` destroys all controls in `0x6FA653C0[0x6FA65E34]` without modifying the character roster.
- `0x6FA4DB60` resolves the selected slot from `0x6FA64DB0` in linked list `0x6FA65EC8`, calls `0x6FA56470` (Battle.net `MCP_CHARDELETE`) or `0x6FA4F3A0` (local `.d2s` deletion), and refreshes the roster (`0x6FA4D5D0`).

---

## 3. Convert to Expansion Confirmation (`0x6FA4A590`)

- Trigger: `CONVERT TO EXPANSION` button record `0x6FA62E10` (`x=233, y_bottom=528, w=168, h=60`, `y_top=468`) -> callback `0x6FA4A590`.
- Controls (`.data` `0x6FA63800..0x6FA63890`):

| VA | Type | `x` | `y_bottom` | `w` | `h` | `y_top` | Asset / Font | Hotkey | `strId` | Callback | Role |
|---|---|---:|---:|---:|---:|---:|---|---|---:|---|---|
| `0x6FA63800` | `2` (`IMAGE`) | `268` | `350` | `264` | `176` | `174` | `PopUpOKCancel2.dc6` (`0x6FA65C70`) | — | — | — | Dialog frame |
| `0x6FA63830` | `6` (`BUTTON`) | `281` | `337` | `96` | `32` | `305` | `CancelButtonBlank.dc6` (`0x6FA65CA0`) | `0x1B` `VK_ESCAPE` | `5167` (`NO`) | `0x6FA4A540` | Cancel / dismiss |
| `0x6FA63860` | `6` (`BUTTON`) | `421` | `337` | `96` | `32` | `305` | `CancelButtonBlank.dc6` (`0x6FA65CA0`) | `0x00` (none) | `5166` (`YES`) | `0x6FA4DC50` | Confirm convert |
| `0x6FA63890` | `4` (`TEXTBOX`) | `268` | `310` | `264` | `120` | `190` | font `0x6FA60BE0` = `{0, 4}`, flags `2` | — | `22734`, `22735`, `22736` (`0x58CE..0x58D0`) | — | Warning text |

---

## 4. Hardcore Character Creation Warning (`0x6FA5A8B7` -> `0x6FA547A0`)

- Trigger: Character Creation `OK` handler (`0x6FA5A860`): when `(flags & 0x04) != 0` (`isHardcore`, `0x6FA5A8AE..0x6FA5A8B7`), calls `0x6FA547A0` instead of immediately creating the character.
- Controls (`.data` `0x6FA63590..0x6FA63620`):

| VA | Type | `x` | `y_bottom` | `w` | `h` | `y_top` | Asset / Font | Hotkey | `strId` | Callback | Role |
|---|---|---:|---:|---:|---:|---:|---|---|---:|---|---|
| `0x6FA63590` | `2` (`IMAGE`) | `268` | `350` | `264` | `176` | `174` | `PopUpOKCancel.dc6` (`0x6FA65C6C`) | — | — | — | Dialog frame |
| `0x6FA635C0` | `6` (`BUTTON`) | `281` | `337` | `96` | `32` | `305` | `OkCancelButtonBlank.dc6` (`0x6FA65C9C`) | `0x00` | `5103` (`CANCEL`) | `0x6FA57680` | Cancel / stay on `char_create` |
| `0x6FA635F0` | `6` (`BUTTON`) | `421` | `337` | `96` | `32` | `305` | `OkCancelButtonBlank.dc6` (`0x6FA65C9C`) | `0x00` | `5102` (`OK`) | `0x6FA5B140` | Proceed to create Hardcore hero |
| `0x6FA63620` | `4` (`TEXTBOX`) | `268` | `320` | `264` | `120` | `200` | font `0x6FA60BD8` = `{1}`, flags `2` | — | `5303` (`0x14B7`, added at `0x6FA548AC`) | — | Warning text |

---

## 5. `.tbl` Strings (`string.tbl` / `expansionstring.tbl`)

| `.tbl` id | ENG (`d2data`/`d2exp`) | 1.13c CHI (`d2data`) | PD2 CHI (`Data/local/Lng/Chi`) |
|---:|---|---|---|
| `5102` | `OK` | `好` | `好` |
| `5103` | `CANCEL` | `取消` | `取消` |
| `5163` | `Are you sure that you want to delete this character? Take note: this will delete all versions of this Character.` | `你確定真的要刪除這個人物嗎？注意：這會刪除掉這個人物的所有版本。` | `你确定真的要删除这个人物吗？注意：这会删除掉这个人物的所有版本。` |
| `5166` | `YES` | `是` | `是` |
| `5167` | `NO` | `否` | `否` |
| `5303` | `WARNING: Once a Hardcore character dies, it cannot be played again. Are you sure you wish to create a Hardcore character?` | `警告：如果你的專家級人物死亡，就無法再次使用這個人物。你確定要創造的是專家級人物嗎？` | `警告：如果你的专家级人物死亡，就无法再次使用这个人物。你确定要创造的是专家级人物吗？` |
| `22734` | `Warning:  Once you convert a character to expansion, you cannot play it in original Diablo II games.` | `警告：當你轉換了你的人物之後，這個人物就只能出現在資料片中。` | `警告：当你转换了你的人物之后，这个人物就只能出现在资料片中。` |
| `22736` | `Are you sure you wish to continue?` | `你確定要繼續嗎？` | `你确定要继续吗？` |
