/** D2Client.dll 0x6fb4c32c `mov ebx, 1` -> 0x6fb4c341 PlaySound: store button mousedown sound (Sounds.txt 1 `cursor_pass`). */
export const VENDOR_BUTTON_PRESS_SOUND_ID = 1

export const isInsideRelRect = (x: number, y: number, r: { readonly relX0: number; readonly relX1: number; readonly relY0: number; readonly relY1: number }): boolean =>
  x >= r.relX0 && x <= r.relX1 && y >= r.relY0 && y <= r.relY1
