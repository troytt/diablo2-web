# 1.13c Battle.net Lobby & In-Game Chat Parity (`D2Multi.dll`, `D2Client.dll`, `D2Win.dll`, `Bnclient.dll`)

Reverse-engineering notes verified directly against Diablo II v1.13c DLL binaries (`ImageBase`: `D2Client.dll = 0x6FAB0000`, `D2Multi.dll = 0x6F9D0000`, `D2Win.dll = 0x6F8E0000`, `Bnclient.dll = 0x6FF20000`).

## 1. Editbox Character Limits

- **Lobby chat editbox (`D2Multi.dll` `0x6f9de2c7` & `0x6f9dd8c1`)**: `mov edx, 0xc8` (`200`) passed to `D2Win.dll` ordinal `#10202` (`0x6f8f36e0`, writes `DWORD [ecx+0x48] = edx` on editbox control type `1`). (Note: `0x6f9daeb6`'s `0x100` is the local `Unicode[256]` stack buffer for formatting error text, not the editbox max length.)
- **In-game chat editbox (`D2Client.dll` `0x6fb20ca5` & `0x6fb20cb5`)**: `0xFF` (`255`).
- **BNCS `SID_CHATCOMMAND (0x0E)` (`Bnclient.dll` `0x6ff2c400`)**: converts via UTF-8/Unicode up to `0x1FF` (`511`) bytes before framing opcode `0x0E`.

## 2. Lobby Slash-Command Dispatch & `/r` (`D2Multi.dll`)

- **Send entry (`0x6f9dd690` -> `0x6f9dd5b0` -> `0x6f9dcb30`)**:
  - Resets Tab history index `0x6f9e9c48 = -1` (`0x6f9dd6a0`).
  - Clears the editbox text via `D2Win` without blurring (`0x6f9dcb88`).
  - If the trimmed string starts with `'/'` (`0x2F`, `0x6f9dcb30`), calls `0x6f9db090`.
  - Otherwise sends via `pBnetCallbacks->vtable[+0x14]` (`0x6f9dcb7b`) and echoes locally via `0x6f9e0220` (`0x6f9dcb83`).
- **Command history (`0x6f9db090..0x6f9db0d1`, `0x6f9db8ab..0x6f9db8e5`)**:
  - Only `/` commands entering `0x6f9db090` are shifted into the 10-slot (`0x0A`) × 256-byte buffer at `0x6fa092b8` (count at `0x6fa0a08c`).
  - Editbox key callback `0x6f9db760` handles `0x0E` (`Ctrl+N`: insert selected channel user's character name via `0x6f9dec20`) and `0x09` (`Tab`: increment `0x6f9e9c48` modulo count and load slot into editbox `0x6fa0a0d0`).
- **Reply rewrite (`0x6f9dadc0..0x6f9daf9e`)**:
  - `0x6f9db090` intercepts `/r` (`0x6f9e7934`), `/reply` (`0x6f9e792c`), and `/d2notify` (`0x6f9e7920`).
  - `0x6f9dadfa` checks `strlen(0x6fa09198)` (last incoming whisper account) **first**; if empty, prints `"Nobody to reply to!"` (`0x6f9e78a4`, color `1` red).
  - `0x6f9dae70` checks for a second space-delimited token (message); if missing, prints `"Correct usage is: %s (message)"` (`0x6f9e7880`, color `1` red).
  - Otherwise formats `"/w *%s %s"` (`0x6f9e7874`) and sends via `vtable[+0x14]`.
  - `0x6fa09198` is written only by `0x6f9e0000` (called by `EID_WHISPER 0x04` handler `0x6f9e06a0`), after stripping everything up to and including `'*'` (`strchr(user, '*')`, `0x6f9e0740`). `EID_WHISPERSENT (0x0A)` (`0x6f9e0560`) does not overwrite it.
- **Left chat bar buttons (`0x6f9e9d30..0x6f9e9e20`)**:
  - `Send` (`0x6f9e1400`): calls `0x6f9dd5b0(isWhisper = 0)`.
  - `Whisper` (`0x6f9e13a0`): calls `0x6f9dd5b0(isWhisper = 1)`; when a channel user `0x6fa09f08` is selected and text does not start with `'/'`, formats `"/whisper *%s %s"` (`0x6f9e7864`).
  - `Help` (`0x6f9e0490` -> `0x6f9e21f0`): opens the built-in Battle.net help text panel (TBL `0x2AE..`) and returns focus to `0x6fa0a0d0`.
  - `Squelch` (`0x6f9dfe70`) / `Unsquelch` (`0x6f9dfd90`): strip to account via `strchr(name, '*')` and send `"/squelch *%s"` (`0x6f9e77e8`) / `"/unsquelch *%s"` (`0x6f9e77d8`).
  - `Emote` (`0x6f9e1310`): for non-empty non-slash text, sends `"/me %s"` (`0x6f9e77d0`).

## 3. Lobby `SID_CHATEVENT (0x0F)` Formatting (`D2Multi.dll` `0x6f9e9bc8`)

| `eventId` | Handler | Format / Behavior | Color |
| :--- | :--- | :--- | :--- |
| `0x04` (`EID_WHISPER`) | `0x6f9e06a0` -> `0x6f9e0000` | `"%s (*%s) whispers: %s"` (`0x6f9e75f0`) or `"%s whispers: %s"` (`0x6f9e7608`); updates `0x6fa09198` | `2` (green) |
| `0x06` (`EID_BROADCAST`) | `0x6f9e0200` | Raw message | `3` (blue) |
| `0x07` (`EID_CHANNEL`) | `0x6f9e11a0` | `"You have joined channel: %s"` (`0x6f9e7720`), updates active channel name | `5` (gray) |
| `0x0A` (`EID_WHISPERSENT`) | `0x6f9e0560` | `"You whisper to %s: %s"` (`0x6f9e75d8`) | `2` (green) |
| `0x0D` (`EID_CHANNELFULL`) | `0x6f9e01a0` | `'The channel "%s" is full. If you are having problems using Battle.net commands, please click the Help button.'` (`0x6f9e7698`) | `1` (red) |
| `0x0F` (`EID_CHANNELRESTRICTED`) | `0x6f9e0160` | `'The channel "%s" is restricted. If you are having problems using Battle.net commands, please click the Help button.'` (`0x6f9e7620`) | `1` (red) |
| `0x12` (`EID_INFO`) | `0x6f9e0200` | Raw message | `3` (blue) |
| `0x13` (`EID_ERROR`) | `0x6f9e01e0` | Raw message | `1` (red) |
| `0x17` (`EID_EMOTE`) | `0x6f9e07a0` -> `0x6f9e00d0` | `"*%s %s*"` (`0x6f9e7618`) | `5` (gray) |

## 4. In-Game Chat Prefix & Whisper Routing (`D2Client.dll`)

- **Prefix table (`0x6fb9285c`, 3 entries × 14 bytes, read by `0x6fb1ec30`)**:
  - `'/'` (`0x6fb84e40`): `wflag = 3`, `has_target = 0`, `allow_sp = 0`.
  - `'!'` (`0x6fb84e3c`): `wflag = 0`, `has_target = 0`, `allow_sp = 1` (rewrites `C2S 0x15` to `C2S 0x14` overhead speech at `0x6fb20b46`).
  - `'@'` (`0x6fb84e38`): `wflag = 2`, `has_target = 1`, `allow_sp = 0` (extracts token `< 0x32` bytes and sends `C2S 0x15` type `0x02` directly; does **not** route through BNCS).
- **Local commands checked before prefix table (`0x6fb207f0`)**: `/fps` (`0x6fb84e2c`), `/framerate` (`0x6fb84e20`), `/players` (`0x6fb84e14`, only `gameType` in `{0, 1, 6, 8}`), `/nopickup` (`0x6fb84df4`), `soundchaosdebug` (`0x6fb84de4`).
- **Slash whisper & help (`0x6fb20baf..0x6fb20c37`)**:
  - `/msg`, `/m`, `/whisper`, `/w` (`0x6fb20500`): prints `"<BattleNet>: Correct usage is: %s (name) (message)"` (`0x6fb84d44`, color `3` blue) if fewer than 3 tokens; matches target case-insensitively against `gRosterHead` (`0x6fbcbc14`, `+0x66`) -> if found sends `C2S 0x15` type `0x02`, otherwise forwards `"%s %s %s"` to `pBnetCallbacks->vtable[+0x14]`.
  - `/help`, `/?` (`0x6fb20700`): forwards without args, otherwise prints `"<BattleNet>: Correct usage is: %s"` (`0x6fb84d78`, color `3` blue).
  - All other `/` commands forward directly to `pBnetCallbacks->vtable[+0x14]` (`0x6fb20c34`).
- **BNCS whisper sender formatting (`0x6fb1eb70`, `0x6fb1ebb0`, `0x6fb1fdd0..0x6fb1fe76`)**: `CharName*AccountName` -> `"%s (*%s)"` (`0x6fb84dac`); `*AccountName` or plain names -> `"%s"` (`0x6fb84db8`).

## 5. Non-1.13c Features Explicitly Absent

Authentic 1.13c has **no** click-to-reply on chat log lines or the `M` Message Log panel, **no** friends/recent-contacts popup dialog, and **no** username autocomplete on chat inputs (only `Tab` recall of the 10-entry lobby slash-command history and `Ctrl+N` insertion of the selected channel user avatar).
