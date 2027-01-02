#!/usr/bin/env python3
"""L0 offline reference indexer (d2w-ref-index-v1).

Indexes *.cpp.map function metadata, exact source [startLine, endLine] bounds,
de-looped & disambiguated call graphs, function-pointer callback references,
source assertions, declared D2Game dispatch tables, D2Client SCmd S2C table
(0x00..0xAE + 0xAF..0xB4 connection-state dispatch), packet-ids.tsv cross-check,
and balanced-paren static_assert(sizeof(...)) struct sizes.

Pure Python 3 stdlib only. Exit codes: 0 = success, 2 = fatal input/pin error.
"""

from __future__ import annotations

import argparse
from bisect import bisect_right
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import Any

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from pe_util import (  # noqa: E402
    DEFAULT_SECURITY_COOKIE,
    collapse_dup_ns,
    is_source_path,
    norm_source_path,
)

SCHEMA_VERSION = "d2w-ref-index-v1"

# Authoritative metadata for the 32 verified D2Game/D2Common S1 dispatch tables.
# Note: `name` matches the key in tools/oracle/callgraph/dispatch-tables-113c.json
# (legacy historical names outside #2140 are preserved untouched in that JSON).
REF_DISPATCH_TABLE_HINTS: list[dict[str, Any]] = [
    {
        "name": "gpMonsterAiFunctionTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/Ai/AiThink.cpp",
        "guard": "D2Game::Monster::AI::GetAiFuncFromTable::arrGeneralAiList",
        "nestedStructField": None,
        "fieldPositions": {4: 1, 8: 2, 12: 3},
        "pointerOffsets": [4, 8, 12],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "gpHirelingAndPetAiFunctionTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/Ai/AiThink.cpp",
        "guard": "D2Game::Monster::AI::GetAiFuncFromTable::arrSpecialStateAiList",
        "nestedStructField": None,
        "fieldPositions": {4: 1, 8: 2, 12: 3},
        "pointerOffsets": [4, 8, 12],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "monUModTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/Monsters.cpp",
        "guard": "D2Game::Monsters::Umod::aUmodInitTable",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "monUModCallbackMatrixTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/Monsters.cpp",
        "guard": "g_MonsterUModHandlerTable",
        "nestedStructField": None,
        "fieldPositions": {0: 0, 4: 1, 8: 2, 12: 3, 16: 4, 20: 5},
        "pointerOffsets": [0, 4, 8, 12, 16, 20],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "monsterModeEventTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/MonsterMode.cpp",
        "guard": "D2Game::Monster::MonsterMode::MonmodeGetModeTableRow::gaMonModeTable",
        "nestedStructField": None,
        "fieldPositions": {0: 0, 4: 1, 8: 2},
        "pointerOffsets": [0, 4, 8],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "monsterEventFunctionsTable",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::GAME::Event::Dispatch::Monster::pTimerMethods",
        "nestedStructField": "fpFunctionExByType",
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "monAiScanModeTable",
        "module": "D2Game",
        "file": "Source/D2Game/Monster/Ai/AiUtil.cpp",
        "guard": "D2Game::Monster::AI::ForEach::MonsterAiForEachTable",
        "nestedStructField": None,
        "fieldPositions": {4: 1},
        "pointerOffsets": [4],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": True,
    },
    {
        "name": "skillsSrvStFuncTable",
        "module": "D2Game",
        "file": "Source/D2Game/Skills/SkillsServer.cpp",
        "guard": "SKILLSRVSTFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": True,
    },
    {
        "name": "skillsSrvDoFuncTable",
        "module": "D2Game",
        "file": "Source/D2Game/Skills/SkillsServer.cpp",
        "guard": "SKILLSRVDOFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": True,
    },
    {
        "name": "itemEventCallbacksTable",
        "module": "D2Game",
        "file": "Source/D2Game/Skills/SkillsServer.cpp",
        "guard": "D2Game::SKILLS::SkillsServer::D2SetAuraEvent::ITEMSTATCOST_ITEMEVENTFUNC",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "itemPSpellTable",
        "module": "D2Game",
        "file": "Source/D2Game/Skills/SkillItem.cpp",
        "guard": "ITEMSPELLFUNCS",
        "nestedStructField": None,
        "fieldPositions": {0: 0, 4: 1},
        "pointerOffsets": [0, 4],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    # --- Phase 2 S1 Expansion (18 SPEC §4.1 tables + 3 bonus verified 0-mismatch tables) ---
    {
        "name": "c2sPacketTable",
        "module": "D2Game",
        "file": "Source/D2Game/Player/PlayerMsg.cpp",
        "guard": "NET_D2GS_SERVER_INCOMING",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "c2sHandshakePacketTable",
        "module": "D2Game",
        "file": "Source/D2Game/Player/PlayerScreen.cpp",
        "guard": "D2Game::PLAYER::PlayerScreen::PartyScreenDispatchAction::gaPartyScreenActionTable",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "playerModeChangeTable",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::PLAYER::PlayerModes::gaPlayerModeMoveFuncs",
        "nestedStructField": None,
        "fieldPositions": {0: 0, 4: 1},
        "pointerOffsets": [0, 4],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "shrinesEffectDispatchTable",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::Objects::ObjectsMode::OBJECTSHRINEFUNCTION",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "unitTimerTypeHandlers",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::GAME::Event::Dispatch::pTimerMethods",
        "nestedStructField": "fpFunctionByType",
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": 15,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "playerEventFunctionsTable",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::GAME::Event::Dispatch::Player::pTimerMethods",
        "nestedStructField": "fpFunctionExByType",
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "questTimerDispatchTable",
        "module": "D2Game",
        "file": "Source/globals/D2Game.cpp",
        "guard": "D2Game::GAME::Event::Dispatch::Object::pTimerMethods",
        "nestedStructField": "fpFunctionByType",
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": 15,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "itemActionPacketSubTable",
        "module": "D2Game",
        "file": "Source/D2Game/Player/PlayerMsg.cpp",
        "guard": "gaPlayerModeNetMsgTable",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "playerSkillModeHandlersTable",
        "module": "D2Game",
        "file": "Source/D2Game/Player/PlayerModes.cpp",
        "guard": "D2Game::PLAYER::PlayerModes::PlrModesProcessPlayerMode::gaPlayerModeCallbacks",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": 20,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "questActInitTable",
        "module": "D2Game",
        "file": "Source/D2Game/Objects/ObjectsMode.cpp",
        "guard": "gapObjectOperateCallbacks",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "questsCallbacksTable",
        "module": "D2Game",
        "file": "Source/D2Game/Objects/ObjectsMode.cpp",
        "guard": "OBJECTSOPERATEFN",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "questSequenceTable",
        "module": "D2Game",
        "file": "Source/D2Game/Objects/ObjectsMode.cpp",
        "guard": "D2Game::Objects::ObjectsMode::sObjmodeDispatchOperateFunc::gaObjectsModeFuncTable",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "objectsInitFnTable",
        "module": "D2Game",
        "file": "Source/D2Game/Missiles/MissilesMode.cpp",
        "guard": "D2Game::MISSILES::MissilesMode::sMissileSrvDo::MISSILESSRVDOFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "objectsOperateFnTable",
        "module": "D2Game",
        "file": "Source/D2Game/Missiles/MissilesMode.cpp",
        "guard": "MISSILESSRVHITFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "shrinesOperateFnTable",
        "module": "D2Game",
        "file": "Source/D2Game/Missiles/MissilesMode.cpp",
        "guard": "MISSILESSRVDMGFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "npcDescriptorInitTable",
        "module": "D2Game",
        "file": "Source/D2Game/Quests/QUESTS.cpp",
        "guard": "D2Game::Quests::QUESTS::aQuestInitDataExtended",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "missilesSrvDoFuncTable",
        "module": "D2Game",
        "file": "Source/D2Game/Objects/Objects.cpp",
        "guard": "D2Game::Objects::InitObject::OBJECTSINITFN",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "missilesSrvDmgHitFuncTable",
        "module": "D2Game",
        "file": "Source/D2Game/Objects/Objects.cpp",
        "guard": "OBJECTSPOPULATEFN",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": 10,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "pathMovementTypeTable",
        "module": "D2Common",
        "file": "Source/D2Common/Path/Path.cpp",
        "guard": "D2Common::PATH::DynamicPath::CalcPath::PATHTYPEFUNC",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "itemsPropertyAssignTable",
        "module": "D2Common",
        "file": "Source/D2Common/Items/ItemMods.cpp",
        "guard": "D2Common::ITEMS::ItemMods::sApplyPropertyToUnitStats::gaPropertyFuncTable",
        "nestedStructField": None,
        "fieldPositions": {0: 0},
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "itemsModFuncTable",
        "module": "D2Common",
        "file": "Source/D2Common/Items/ItemMods.cpp",
        "guard": "D2Common::ITEMS::ItemMods::ApplyPropertyToUnitStatsExpansion::PROPERTIESFUNCTIONS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
]

# Verified v1.13c D2Client.dll dispatch tables (4 Stage-3 skill/missile tables +
# 2 backing tables for StatesDispatchSetFunc @ 0x6FB22530 / RemFunc @ 0x6FB220B0).
REF_CLIENT_DISPATCH_TABLE_HINTS: list[dict[str, Any]] = [
    {
        "name": "skillCltStFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Skills/Skills.cpp",
        "guard": "D2Client::SKILLS::Skills::sCastSkillClient::SKILLCLTSTFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB8E928",
        "stride": 4,
        "count113c": 70,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "skillCltDoFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Skills/Skills.cpp",
        "guard": "SKILLCLTDOFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB8EA48",
        "stride": 4,
        "count113c": 130,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "missileCltDoFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Unit/Missile.cpp",
        "guard": "D2Client::UNIT::Missile::ClientFrameUpdate::MISSILESCLTDOFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB8D8A0",
        "stride": 4,
        "count113c": 91,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "missileCltHitFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Unit/Missile.cpp",
        "guard": "D2Client::UNIT::Missile::ClientHitExplode::MISSILESCLTHITFUNCS",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB8DA10",
        "stride": 4,
        "count113c": 81,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
    {
        "name": "statesSetFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Unit/PlrSkills.cpp",
        "guard": "D2Client::UNIT::PlrSkills::StatesDispatchSetFunc::STATESSETFUNC",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB92678",
        "stride": 4,
        "count113c": 31,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": True,
    },
    {
        "name": "statesRemFuncTable",
        "module": "D2Client",
        "file": "Source/D2Client/Unit/PlrSkills.cpp",
        "guard": "D2Client::UNIT::PlrSkills::StatesDispatchRemFunc::STATESREMFUNC",
        "nestedStructField": None,
        "fieldPositions": None,
        "pointerOffsets": [0],
        "baseAddress113c": "0x6FB926F8",
        "stride": 4,
        "count113c": 30,
        "baseAddressOverride": None,
        "countOverride": None,
        "prefixMatchWithZeroTail": False,
    },
]

SCMD_FILE_REL = "Source/D2Client/Game/SCmd.cpp"
SCMD_GUARD_NAME = "NET_D2GS_CLIENT_INCOMING"
PACKET_IDS_TSV_REL = "docs/packet-ids.tsv"

# Lexer regex matching C++ line comments, block comments, string literals, and char literals.
_CPP_LEX_RE = re.compile(
    r"//[^\n]*|/\*[\s\S]*?\*/|\"(?:\\[\s\S]|[^\"\\])*\"|'(?:\\[\s\S]|[^'\\])*'"
)
_PREPROC_LINE_RE = re.compile(r"^[ \t]*#[^\n]*", re.MULTILINE)
_INCLUDE_LINE_RE = re.compile(r'^[ \t]*#\s*include\s*"([^"]+)"', re.MULTILINE)
_NON_NEWLINE_RE = re.compile(r"[^\n]")

_TOP_STRUCTURAL_RE = re.compile(r"[{};()]")
_NAMESPACE_OPEN_RE = re.compile(
    r"(?:^|\s)namespace(?:\s+([A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*))?\s*$"
)
_EXTERN_C_OPEN_RE = re.compile(r"(?:^|\s)extern\s*(?:\"[^\"]*\")?\s*$")
_AGGREGATE_OPEN_RE = re.compile(
    r"(?:^|\s)(?:typedef\s+)?(?:struct|class|union|enum(?:\s+class|\s+struct)?)"
    r"(?:\s+__attribute__\s*\(\([^)]*\)\))*"
    r"(?:\s+__declspec\s*\([^)]*\))*"
    r"(?:\s+[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)?"
    r"(?:\s*:\s*[^{;]*)?\s*$"
)
_TRAILING_FUNC_QUAL_RE = re.compile(
    r"^(?:\s*(?:const|volatile|noexcept(?:\s*\([^)]*\))?|override|final|mutable|"
    r"__attribute__\s*\(\([^)]*\)\)|->\s*[^:{;]+|&\s*|&&\s*|"
    r"throw\s*\([^)]*\)))*(?:\s*:\s*[\s\S]*)?$"
)
_NON_FUNC_NAMES = frozenset({
    "if", "for", "while", "switch", "catch", "else", "do", "return", "sizeof",
    "decltype", "alignas", "alignof", "static_assert", "typeid", "namespace",
    "extern", "struct", "class", "union", "enum", "typedef", "using", "case",
    "default", "try", "throw", "goto", "new", "delete", "__attribute__",
    "__declspec", "D2_STATIC_GUARD", "D2_GLOBAL_GUARD", "D2_STATIC_GUARD_BSS",
    "D2_GLOBAL_GUARD_BSS",
})

CPP_KEYWORDS = frozenset({
    "alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor",
    "bool", "break", "case", "catch", "char", "char8_t", "char16_t", "char32_t",
    "class", "compl", "concept", "const", "consteval", "constexpr", "constinit",
    "const_cast", "continue", "co_await", "co_return", "co_yield", "decltype",
    "default", "delete", "do", "double", "dynamic_cast", "else", "enum",
    "explicit", "export", "extern", "false", "float", "for", "friend", "goto",
    "if", "inline", "int", "long", "mutable", "namespace", "new", "noexcept",
    "not", "not_eq", "nullptr", "operator", "or", "or_eq", "private",
    "protected", "public", "register", "reinterpret_cast", "requires", "return",
    "short", "signed", "sizeof", "static", "static_assert", "static_cast",
    "struct", "switch", "template", "this", "thread_local", "throw", "true",
    "try", "typedef", "typeid", "typename", "union", "unsigned", "using",
    "virtual", "void", "volatile", "wchar_t", "while", "xor", "xor_eq",
    # Common C/Win32 macros & fixed-width types
    "NULL", "TRUE", "FALSE", "BOOL", "BYTE", "WORD", "DWORD", "QWORD",
    "INT", "UINT", "LONG", "ULONG", "SHORT", "USHORT", "CHAR", "UCHAR",
    "WCHAR", "HANDLE", "LPVOID", "LPCSTR", "LPSTR", "PVOID", "SIZE_T",
    "int8_t", "int16_t", "int32_t", "int64_t",
    "uint8_t", "uint16_t", "uint32_t", "uint64_t",
    "size_t", "ssize_t", "ptrdiff_t", "intptr_t", "uintptr_t",
    "__fastcall", "__stdcall", "__cdecl", "__thiscall", "__forceinline",
    "__inline", "__attribute__", "__declspec", "offsetof",
})

# Regexes for body features and references.
_STRING_LIT_RE = re.compile(r'"((?:\\[\s\S]|[^"\\])*)"')
_STRING_UNESCAPE_RE = re.compile(r'\\([\\"ntrv0\'?])')
_UNESCAPE_MAP = {
    "\\": "\\",
    '"': '"',
    "n": "\n",
    "t": "\t",
    "r": "\r",
    "v": "\v",
    "0": "\0",
    "'": "'",
    "?": "?",
}
_ASSERT_FWD_RE = re.compile(
    r'"([^"\n]+\.(?:cpp|c|h|hpp|inl))"\s*,\s*(0x[0-9a-fA-F]+|\d+)(?![A-Za-z0-9_])',
    re.IGNORECASE,
)
_ASSERT_REV_RE = re.compile(
    r'(?<![A-Za-z0-9_])(0x[0-9a-fA-F]+|\d+)\s*,\s*"([^"\n]+\.(?:cpp|c|h|hpp|inl))"',
    re.IGNORECASE,
)
_INT_LIT_RE = re.compile(
    r"(?<![A-Za-z0-9_.])(0x[0-9a-fA-F]+|\d+)[uUlL]*(?![A-Za-z0-9_.])"
)
_SWITCH_CASE_RE = re.compile(
    r"\bcase\s+(-?(?:0x[0-9a-fA-F]+|\d+))[uUlL]*\s*:"
)
_QUAL_REF_RE = re.compile(r"((?:::)?(?:[A-Za-z_]\w*::)+([A-Za-z_]\w*))")
_BARE_IDENT_RE = re.compile(r"(?<![A-Za-z0-9_:.>])([A-Za-z_]\w*)(?!\s*::)")

# Three callback / function-pointer reference patterns (SPEC §2.3 step 6).
_REF_ADDR_OF_RE = re.compile(
    r"&((?:::)?(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)(?!\s*(?:\(|->|\.|\[))"
)
_REF_CAST_RE = re.compile(
    r"\(\s*(?:const\s+)?(?:::)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*\s*\*?\s*\)"
    r"\s*&?\s*((?:::)?(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)(?!\s*(?:\(|->|\.|\[))"
)
_REF_BARE_ARG_RE = re.compile(
    r"(?<=[(,=])\s*((?:::)?(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)(?=\s*[,);])"
)

# Local variable declaration heuristic for shadowing filter.
_LOCAL_DECL_RE = re.compile(
    r"(?:^|[;{]|\bfor\s*\()\s*"
    r"(?:(?:const|volatile|static|register|unsigned|signed|struct|class|enum|union|short|long)\s+)*"
    r"(?:::)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*"
    r"(?:\s*<[^<>;{}]*>)?"
    r"(?:\s*(?:\*|&|const|volatile))*"
    r"\s+([A-Za-z_]\w*)"
    r"(?:\s*\[[^\]]*\])*"
    r"\s*(?=[=;,)])",
    re.MULTILINE,
)
_PARAM_DECL_RE = re.compile(r"([A-Za-z_]\w*)(?:\s*\[[^\]]*\])*\s*(?:=[\s\S]*)?$")
_KEEP_ADDR_RE = re.compile(r"\bkeep_([0-9a-fA-F]{6,8})\b")

# Static assert sizeof extraction.
_STATIC_ASSERT_RE = re.compile(r"\bstatic_assert\s*\(")
_SIZEOF_EQ_RE = re.compile(
    r"\bsizeof\s*\(\s*(?:struct\s+|class\s+|union\s+)?(?:::)?([A-Za-z_][A-Za-z0-9_:]*)\s*\)"
    r"\s*==\s*(0x[0-9a-fA-F]+|\d+)[uUlL]*(?![A-Za-z0-9_])"
)

# Dispatch table helpers.
_DESIGNATOR_PREFIX_RE = re.compile(r"^(?:\.[A-Za-z_]\w*|\[\s*[^\]]+\s*\])\s*=\s*")
_LEADING_C_CAST_RE = re.compile(r"^\(\s*[^()]+?\s*\)\s*")
_CPP_CAST_RE = re.compile(r"^(?:reinterpret_cast|static_cast|const_cast|bit_cast)\s*<[^>]+>\s*\(([\s\S]*)\)$")
_ZERO_LIT_RE = re.compile(r"^(?:0x0+|0+)[uUlL]*$", re.IGNORECASE)
_VALID_SYM_RE = re.compile(r"^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$")
_SCMD_COMMENT_RE = re.compile(
    r"/\*\s*\[\s*(0x[0-9a-fA-F]+|\d+)\s*\](?:\s+([^*]*?))?\s*\*/"
)
_CASE_LABEL_RE = re.compile(r"\bcase\s+(0x[0-9a-fA-F]+|\d+)[uUlL]*\s*:")
_CASE_OR_DEFAULT_RE = re.compile(r"\b(?:case\s+(?:0x[0-9a-fA-F]+|\d+)[uUlL]*|default)\s*:")
_CALL_SITE_RE = re.compile(r"((?:::)?(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)\s*\(")
_ASSIGN_RE = re.compile(r"(?<![=!<>])=(?!=)")
_HEADER_DECL_START_RE = re.compile(
    r"^(?:__attribute__\s*\(\([^)]*\)\)|__declspec\s*\([^)]*\)|"
    r"template\s*<|static|inline|__inline|__forceinline|extern|virtual|constexpr|"
    r"const|volatile|unsigned|signed|struct|class|enum|union|::|[A-Za-z_~])"
)


def _parse_c_int(tok: str) -> int:
    """Parse a C/C++ integer literal (hex, binary, C octal 077, or decimal)."""
    s = tok.strip().rstrip("uUlL")
    neg = False
    if s.startswith("-"):
        neg = True
        s = s[1:].strip()
    elif s.startswith("+"):
        s = s[1:].strip()
    s_l = s.lower()
    if s_l.startswith("0x"):
        val = int(s_l, 16)
    elif s_l.startswith("0b"):
        val = int(s_l, 2)
    elif len(s_l) > 1 and s_l.startswith("0") and all(ch in "01234567" for ch in s_l):
        val = int(s_l, 8)
    else:
        val = int(s_l, 10)
    return -val if neg else val


def _blank_keep_newlines(s: str) -> str:
    if "\n" not in s:
        return " " * len(s)
    return _NON_NEWLINE_RE.sub(" ", s)


def _strip_cpp(raw: str) -> tuple[str, str]:
    """Return (no_comment, code_clean) preserving exact length and newline offsets."""
    no_comment_parts: list[str] = []
    code_clean_parts: list[str] = []
    pos = 0
    for m in _CPP_LEX_RE.finditer(raw):
        start, end = m.span()
        if start > pos:
            chunk = raw[pos:start]
            no_comment_parts.append(chunk)
            code_clean_parts.append(chunk)
        tok = m.group(0)
        blank = _blank_keep_newlines(tok)
        if tok[0] == "/":
            no_comment_parts.append(blank)
            code_clean_parts.append(blank)
        else:
            no_comment_parts.append(tok)
            code_clean_parts.append(blank)
        pos = end
    if pos < len(raw):
        tail = raw[pos:]
        no_comment_parts.append(tail)
        code_clean_parts.append(tail)
    return "".join(no_comment_parts), "".join(code_clean_parts)


def _compute_line_starts(text: str) -> list[int]:
    starts = [0]
    idx = text.find("\n")
    while idx != -1:
        starts.append(idx + 1)
        idx = text.find("\n", idx + 1)
    return starts


def _offset_to_line(line_starts: list[int], offset: int) -> int:
    return bisect_right(line_starts, offset)


def _split_top_level_commas(clean: str, start: int, end: int) -> list[tuple[int, int]]:
    """Split clean[start:end] by top-level commas (outside {}, (), []).

    Ignores trailing empty/whitespace-only entries.
    """
    spans: list[tuple[int, int]] = []
    brace = 0
    paren = 0
    bracket = 0
    seg_start = start
    i = start
    while i < end:
        ch = clean[i]
        if ch == "{":
            brace += 1
        elif ch == "}":
            brace -= 1
        elif ch == "(":
            paren += 1
        elif ch == ")":
            paren -= 1
        elif ch == "[":
            bracket += 1
        elif ch == "]":
            bracket -= 1
        elif ch == "," and brace == 0 and paren == 0 and bracket == 0:
            if clean[seg_start:i].strip():
                spans.append((seg_start, i))
            seg_start = i + 1
        i += 1
    if clean[seg_start:end].strip():
        spans.append((seg_start, end))
    return spans


def _find_matching_open_brace(clean: str, close_idx: int) -> int | None:
    depth = 0
    i = close_idx
    while i >= 0:
        ch = clean[i]
        if ch == "}":
            depth += 1
        elif ch == "{":
            depth -= 1
            if depth == 0:
                return i
        i -= 1
    return None


def _find_matching_close(clean: str, open_idx: int, open_ch: str, close_ch: str) -> int | None:
    depth = 0
    n = len(clean)
    i = open_idx
    while i < n:
        ch = clean[i]
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def _find_matching_open_paren(text: str, close_idx: int) -> int | None:
    depth = 0
    i = close_idx
    while i >= 0:
        ch = text[i]
        if ch == ")":
            depth += 1
        elif ch == "(":
            depth -= 1
            if depth == 0:
                return i
        i -= 1
    return None


def _count_params(params_text: str) -> int:
    s = params_text.strip()
    if not s or s == "void":
        return 0
    return len(_split_top_level_commas(s, 0, len(s)))


def _extract_param_names(params_text: str) -> set[str]:
    names: set[str] = set()
    s = params_text.strip()
    if not s or s == "void":
        return names
    for a, b in _split_top_level_commas(s, 0, len(s)):
        part = s[a:b].strip()
        if not part or part == "...":
            continue
        # Handle function-pointer parameter: Ret (*name)(args)
        fp_m = re.search(r"\(\s*(?:__[a-z]+\s+)?\*\s*([A-Za-z_]\w*)\s*\)\s*\(", part)
        if fp_m:
            ident = fp_m.group(1)
            if ident not in CPP_KEYWORDS:
                names.add(ident)
            continue
        # Require at least 2 tokens (type + name) so unnamed params like `int` aren't added.
        if re.search(r"[\s*&]", part):
            m = _PARAM_DECL_RE.search(part)
            if m and m.group(1) not in CPP_KEYWORDS:
                names.add(m.group(1))
    return names


def _strip_template_args(sym: str) -> str:
    while "<" in sym and ">" in sym:
        nxt = re.sub(r"<[^<>]*>", "", sym)
        if nxt == sym:
            break
        sym = nxt
    return sym


@dataclass
class ParsedFuncDef:
    name: str
    namespace: str
    qualified_name: str
    start_line: int
    end_line: int
    body_start: int
    body_end: int
    param_counts: frozenset[int]
    param_names: frozenset[str]


@dataclass
class ParsedSourceFile:
    rel_path: str
    raw: str
    no_comment: str
    code_clean: str
    line_starts: list[int]
    defs: list[ParsedFuncDef]
    defs_by_name: dict[str, list[ParsedFuncDef]]
    keep_addrs: set[str]
    includes: list[str]
    # Namespace spans for querying active namespace at a byte offset.
    ns_spans: list[tuple[int, int, str]]

    def active_ns_at(self, offset: int) -> str:
        parts: list[str] = []
        for s, e, seg in self.ns_spans:
            if s <= offset < e and seg:
                parts.append(seg)
        return collapse_dup_ns("::".join(parts))


def _strip_preproc_keep_newlines(clean: str) -> str:
    return _PREPROC_LINE_RE.sub(lambda m: _blank_keep_newlines(m.group(0)), clean)


def _has_top_level_assign(prefix: str) -> bool:
    """Return True if prefix contains '=' outside parens/angles (excluding operator=)."""
    stripped = re.sub(r"\boperator\s*(?:==|!=|<=|>=|\+=|-=|\*=|/=|%=|&=|\|=|\^=|<<=|>>=|=)", "", prefix)
    paren = 0
    angle = 0
    bracket = 0
    for ch in stripped:
        if ch == "(":
            paren += 1
        elif ch == ")":
            paren -= 1
        elif ch == "<":
            angle += 1
        elif ch == ">":
            angle = max(0, angle - 1)
        elif ch == "[":
            bracket += 1
        elif ch == "]":
            bracket -= 1
        elif ch == "=" and paren == 0 and angle == 0 and bracket == 0:
            return True
    return False


_OPERATOR_TAIL_RE = re.compile(
    r"\boperator\s*(?:new\[\]|delete\[\]|new|delete|\(\)|\[\]|->\*|->|"
    r"<<=|>>=|<<|>>|<=|>=|==|!=|&&|\|\||\+\+|--|\+=|-=|\*=|/=|%=|&=|\|=|\^=|"
    r"[+\-*/%^&|~!=<>,])\s*$"
)
_PAREN_DECL_RE = re.compile(
    r"\(\s*(?:(?:__fastcall|__stdcall|__cdecl|__thiscall|__vectorcall)\s+)*"
    r"((?:::)?(?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*)\s*\)\s*$"
)


def _skip_angle_backward(text: str, gt_idx: int) -> int | None:
    """Given text[gt_idx] == '>', return index of matching '<' or None."""
    depth = 0
    i = gt_idx
    while i >= 0:
        ch = text[i]
        if ch == ">":
            depth += 1
        elif ch == "<":
            depth -= 1
            if depth == 0:
                return i
        elif ch in ";{}":
            return None
        i -= 1
    return None


def _extract_tail_qname(before_paren: str) -> tuple[str, int] | None:
    """Extract trailing C++ qualified function name with arbitrary nested template args.

    Returns (raw_qualified_name, start_index_in_before_paren) or None.
    """
    end = len(before_paren)
    while end > 0 and before_paren[end - 1].isspace():
        end -= 1
    if end == 0:
        return None

    # Parenthesized declarator such as `Ret * (__fastcall Name)(args)`.
    if before_paren[end - 1] == ")":
        pm = _PAREN_DECL_RE.search(before_paren[:end])
        if pm is not None:
            return (re.sub(r"\s*::\s*", "::", pm.group(1).strip()), pm.start())
        return None

    # Match the final unqualified name (operator..., ~Dtor<...>, or Ident<...>).
    op_m = _OPERATOR_TAIL_RE.search(before_paren[:end])
    if op_m is not None:
        seg_start = op_m.start()
    else:
        cur = end
        if before_paren[cur - 1] == ">":
            lt = _skip_angle_backward(before_paren, cur - 1)
            if lt is None:
                return None
            cur = lt
            while cur > 0 and before_paren[cur - 1].isspace():
                cur -= 1
        id_end = cur
        while cur > 0 and (before_paren[cur - 1].isalnum() or before_paren[cur - 1] == "_"):
            cur -= 1
        if cur == id_end or before_paren[cur].isdigit():
            return None
        if cur > 0 and before_paren[cur - 1] == "~":
            cur -= 1
        seg_start = cur

    # Walk backward across any `Qualifier<nested...>::` segments.
    pos = seg_start
    while True:
        ws = pos
        while ws > 0 and before_paren[ws - 1].isspace():
            ws -= 1
        if ws >= 2 and before_paren[ws - 2 : ws] == "::":
            prev = ws - 2
            while prev > 0 and before_paren[prev - 1].isspace():
                prev -= 1
            if prev > 0 and before_paren[prev - 1] == ">":
                lt = _skip_angle_backward(before_paren, prev - 1)
                if lt is None:
                    pos = ws - 2
                    break
                prev = lt
                while prev > 0 and before_paren[prev - 1].isspace():
                    prev -= 1
            q_end = prev
            while prev > 0 and (before_paren[prev - 1].isalnum() or before_paren[prev - 1] == "_"):
                prev -= 1
            if prev == q_end or before_paren[prev].isdigit():
                # Leading global `::` qualifier.
                pos = ws - 2
                break
            pos = prev
            continue
        break

    raw = re.sub(r"\s*::\s*", "::", before_paren[pos:end].strip())
    return (raw, pos)


def _split_last_ns_sep(qname: str) -> tuple[str, str]:
    """Split qname at the last '::' outside template angle brackets."""
    angle = 0
    i = len(qname) - 1
    while i >= 1:
        ch = qname[i]
        if ch == ">":
            angle += 1
        elif ch == "<":
            angle = max(0, angle - 1)
        elif ch == ":" and qname[i - 1] == ":" and angle == 0:
            return (qname[: i - 1], qname[i + 1 :])
        i -= 1
    return ("", qname)


def _parse_func_header(
    header_no_pp: str,
    header_clean_with_pp: str,
    header_base_off: int,
    active_ns: str,
    line_starts: list[int],
) -> tuple[str, str, int, frozenset[int], frozenset[str]] | None:
    """Attempt to parse a C++ function header preceding '{'.

    Handles optional calling convention, multi-line parameter lists, leading '::',
    nested template qualifiers, parenthesized declarators, __attribute__((noinline))
    inline, and #if/#else/#endif-split alternative headers.
    Returns (short_name, full_ns, start_line, param_counts, param_names) or None.
    """
    trimmed = header_no_pp.rstrip()
    if not trimmed:
        return None

    close_idx = trimmed.rfind(")")
    chosen: tuple[int, int, str, str] | None = None
    search_end = len(trimmed)
    while close_idx != -1:
        open_idx = _find_matching_open_paren(trimmed, close_idx)
        if open_idx is None:
            break
        suffix = trimmed[close_idx + 1 :]
        if not _TRAILING_FUNC_QUAL_RE.match(suffix):
            break
        before_paren = trimmed[:open_idx]
        if _has_single_colon_top_level(before_paren):
            search_end = open_idx
            close_idx = trimmed.rfind(")", 0, search_end)
            continue
        tail = _extract_tail_qname(before_paren)
        if tail is None:
            # Handle functions returning a function pointer: Ret (*Name(args))(args2).
            fp_ret_m = re.search(
                r"\(\s*(?:__[a-z]+\s+)?\*\s*((?:::)?(?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*)\s*\(([^()]*)\)\s*\)\s*$",
                before_paren,
            )
            if fp_ret_m is not None:
                raw_qname = re.sub(r"\s+", "", fp_ret_m.group(1))
                prefix = before_paren[: fp_ret_m.start()]
                if not _has_top_level_assign(prefix):
                    chosen = (open_idx, close_idx, raw_qname, fp_ret_m.group(2))
            break
        raw_qname, name_start = tail
        parent_ns, short_check = _split_last_ns_sep(raw_qname.lstrip(":"))
        short_check_clean = _strip_template_args(short_check)
        if short_check_clean in _NON_FUNC_NAMES:
            search_end = open_idx
            close_idx = trimmed.rfind(")", 0, search_end)
            continue
        prefix = before_paren[:name_start]
        if _has_top_level_assign(prefix):
            return None
        prefix_stripped = prefix.strip()
        _, parent_last = _split_last_ns_sep(parent_ns)
        is_ctor_dtor = short_check_clean.startswith("~") or (
            bool(parent_last) and _strip_template_args(parent_last) == short_check_clean
        )
        if not prefix_stripped and not is_ctor_dtor:
            return None
        if prefix_stripped.endswith((".", "->", "?", "+", "-", "/", "%", "|", "^", ",")):
            return None
        chosen = (open_idx, close_idx, raw_qname, trimmed[open_idx + 1 : close_idx])
        break

    if chosen is None:
        return None

    open_idx, close_idx, raw_qname, params_str = chosen
    is_global_qual = raw_qname.startswith("::")
    q_clean = raw_qname.lstrip(":")
    extra_ns, short_raw = _split_last_ns_sep(q_clean)
    if extra_ns:
        full_ns = collapse_dup_ns(
            extra_ns if (is_global_qual or not active_ns) else f"{active_ns}::{extra_ns}"
        )
    else:
        full_ns = collapse_dup_ns(active_ns)

    short_name = short_raw.strip()
    if short_name.startswith("operator"):
        short_name = re.sub(r"^operator\s+", "operator", short_name)

    param_counts: set[int] = {_count_params(params_str)}
    param_names: set[str] = _extract_param_names(params_str)

    # Locate declaration start offset cleanly:
    # Skip any leading blank/preproc lines. If the header contains `#if` / `#else`
    # splitting alternative declarations of the same function, collect all alternate
    # param counts & param names, and start at the matched function declaration line.
    decl_start_rel: int | None = None
    has_preproc_branch = bool(
        re.search(r"^[ \t]*#\s*(?:if|ifdef|ifndef|elif|else|endif)\b", header_clean_with_pp, re.MULTILINE)
    )
    if has_preproc_branch:
        # Look for earlier alternative headers of the same function name across #if/#else.
        alt_pat = re.compile(
            rf"(?<![A-Za-z0-9_]){re.escape(short_name)}\s*\(([^;{{}}]*)\)"
        )
        alt_matches = list(alt_pat.finditer(trimmed[: close_idx + 1]))
        for am in alt_matches:
            # Verify this match's parens balance.
            p_open = am.start() + am.group(0).find("(")
            p_close = _find_matching_close(trimmed, p_open, "(", ")")
            if p_close is not None:
                p_txt = trimmed[p_open + 1 : p_close]
                param_counts.add(_count_params(p_txt))
                param_names.update(_extract_param_names(p_txt))
        if alt_matches:
            # Start at the line of the first alternative header declaration.
            first_pos = alt_matches[0].start()
            line_start = trimmed.rfind("\n", 0, first_pos) + 1
            # Walk up across contiguous non-empty, non-preproc declaration lines (e.g. template/return type).
            decl_start_rel = _walk_up_decl_start(header_no_pp, header_clean_with_pp, line_start)
    if decl_start_rel is None:
        # Walk up from the line containing `(` over contiguous signature lines
        # (ignoring blank lines and `#...` directives).
        # First find the start of the line containing the function name before `(`.
        name_line_start = trimmed.rfind("\n", 0, open_idx) + 1
        decl_start_rel = _walk_up_decl_start(header_no_pp, header_clean_with_pp, name_line_start)

    start_line = _offset_to_line(line_starts, header_base_off + decl_start_rel)
    return (short_name, full_ns, start_line, frozenset(param_counts), frozenset(param_names))


def _has_single_colon_top_level(text: str) -> bool:
    """Return True if text contains a single ':' (not '::') at paren/angle/bracket depth 0."""
    paren = 0
    angle = 0
    bracket = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "(":
            paren += 1
        elif ch == ")":
            paren -= 1
        elif ch == "<":
            angle += 1
        elif ch == ">":
            angle = max(0, angle - 1)
        elif ch == "[":
            bracket += 1
        elif ch == "]":
            bracket -= 1
        elif ch == ":" and paren == 0 and angle == 0 and bracket == 0:
            if i + 1 < n and text[i + 1] == ":":
                i += 2
                continue
            return True
        i += 1
    return False


def _walk_up_decl_start(header_no_pp: str, header_with_pp: str, line_start: int) -> int:
    """Walk upward from line_start over return-type/attribute/template lines of a declaration."""
    cur = line_start
    while cur > 0:
        prev_nl = header_no_pp.rfind("\n", 0, cur - 1)
        prev_start = prev_nl + 1
        prev_pp_line = header_with_pp[prev_start : cur - 1].strip()
        prev_code_line = header_no_pp[prev_start : cur - 1].strip()
        if not prev_code_line:
            # Stop on blank lines or preprocessor lines above the declaration.
            break
        if prev_pp_line.startswith("#"):
            break
        # Stop if previous line looks like a standalone macro invocation with no semicolon.
        if prev_code_line.endswith(")") and not re.match(
            r"^(?:__attribute__|__declspec|D2_[A-Z_]*ATTR|EXTERN_C|CALLBACK|APIENTRY)",
            prev_code_line,
        ):
            break
        if _HEADER_DECL_START_RE.match(prev_code_line):
            cur = prev_start
            continue
        break
    # Advance past leading whitespace on `cur`'s line.
    n = len(header_no_pp)
    while cur < n and header_no_pp[cur] in " \t\r\n":
        cur += 1
    return cur


def _parse_source_file(path: Path, rel_path: str) -> ParsedSourceFile:
    raw = path.read_text(encoding="utf-8", errors="replace")
    no_comment, code_clean = _strip_cpp(raw)
    code_no_pp = _strip_preproc_keep_newlines(code_clean)
    line_starts = _compute_line_starts(raw)

    defs: list[ParsedFuncDef] = []
    defs_by_name: dict[str, list[ParsedFuncDef]] = {}
    ns_spans: list[tuple[int, int, str]] = []

    # Stack entries: (kind, segment_name, open_offset)
    # kind in {"ns", "extern", "agg"}
    scope_stack: list[tuple[str, str, int]] = []
    brace_depth = 0
    paren_depth = 0
    stmt_start = 0

    def _current_ns() -> str:
        segs = [seg for kind, seg, _ in scope_stack if kind in ("ns", "agg") and seg]
        return collapse_dup_ns("::".join(segs))

    # Track when inside a function body or initializer block to skip straight to its closing '}'.
    skip_until_depth: int | None = None
    in_func_def: tuple[str, str, int, int, frozenset[int], frozenset[str]] | None = None

    for m in _TOP_STRUCTURAL_RE.finditer(code_no_pp):
        ch = m.group(0)
        pos = m.start()

        if skip_until_depth is not None:
            if ch == "{":
                brace_depth += 1
            elif ch == "}":
                brace_depth -= 1
                if brace_depth == skip_until_depth:
                    if in_func_def is not None:
                        short_name, full_ns, start_line, body_start, pcounts, pnames = in_func_def
                        end_line = _offset_to_line(line_starts, pos)
                        qname = f"{full_ns}::{short_name}" if full_ns else short_name
                        fdef = ParsedFuncDef(
                            name=short_name,
                            namespace=full_ns,
                            qualified_name=qname,
                            start_line=start_line,
                            end_line=end_line,
                            body_start=body_start,
                            body_end=pos + 1,
                            param_counts=pcounts,
                            param_names=pnames,
                        )
                        defs.append(fdef)
                        defs_by_name.setdefault(short_name, []).append(fdef)
                        in_func_def = None
                    skip_until_depth = None
                    stmt_start = pos + 1
                    paren_depth = 0
            continue

        if ch == "(":
            paren_depth += 1
        elif ch == ")":
            if paren_depth > 0:
                paren_depth -= 1
        elif ch == ";" and paren_depth == 0:
            stmt_start = pos + 1
        elif ch == "{":
            if paren_depth > 0:
                # Brace inside parenthesized expression (rare at namespace scope).
                skip_until_depth = brace_depth
                brace_depth += 1
                continue
            header_no_pp = code_no_pp[stmt_start:pos]
            header_with_pp = code_clean[stmt_start:pos]
            header_trimmed = header_no_pp.strip()

            # 1. Namespace block: `namespace A::B {` or `namespace {`
            ns_m = _NAMESPACE_OPEN_RE.search(header_trimmed)
            if ns_m is not None and not _has_top_level_assign(header_trimmed):
                seg = re.sub(r"\s+", "", ns_m.group(1)) if ns_m.group(1) else ""
                scope_stack.append(("ns", seg, pos))
                brace_depth += 1
                stmt_start = pos + 1
                continue

            # 2. `extern "C" {`
            if _EXTERN_C_OPEN_RE.search(header_trimmed) is not None:
                scope_stack.append(("extern", "", pos))
                brace_depth += 1
                stmt_start = pos + 1
                continue

            # 3. `struct` / `class` / `union` / `enum` block
            if _AGGREGATE_OPEN_RE.search(header_trimmed) is not None and not _has_top_level_assign(
                header_trimmed
            ):
                # Enter class/struct body to capture inline member functions; skip enum bodies.
                if re.search(r"(?:^|\s)enum\b", header_trimmed):
                    skip_until_depth = brace_depth
                    brace_depth += 1
                    continue
                agg_name_m = re.search(
                    r"(?:^|\s)(?:struct|class|union)"
                    r"(?:\s+__attribute__\s*\(\([^)]*\)\))*"
                    r"(?:\s+__declspec\s*\([^)]*\))*"
                    r"\s+([A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)",
                    header_trimmed,
                )
                agg_seg = re.sub(r"\s+", "", agg_name_m.group(1)) if agg_name_m else ""
                scope_stack.append(("agg", agg_seg, pos))
                brace_depth += 1
                stmt_start = pos + 1
                continue

            # 4. Function definition check (also strip leading `public:`/`private:`/`protected:` inside agg).
            parse_offset = stmt_start
            if scope_stack and scope_stack[-1][0] == "agg":
                acc_m = re.search(r"(?:^|\s)(?:public|private|protected)\s*:", header_no_pp)
                if acc_m is not None:
                    # Take after the last access specifier label.
                    for acc_m in re.finditer(r"(?:^|\s)(?:public|private|protected)\s*:", header_no_pp):
                        pass
                    parse_offset = stmt_start + acc_m.end()
                    header_no_pp = code_no_pp[parse_offset:pos]
                    header_with_pp = code_clean[parse_offset:pos]

            parsed = _parse_func_header(
                header_no_pp, header_with_pp, parse_offset, _current_ns(), line_starts
            )
            if parsed is not None:
                short_name, full_ns, start_line, pcounts, pnames = parsed
                in_func_def = (short_name, full_ns, start_line, pos, pcounts, pnames)
            skip_until_depth = brace_depth
            brace_depth += 1
        elif ch == "}":
            if brace_depth > 0:
                brace_depth -= 1
            if scope_stack and brace_depth < len(scope_stack):
                kind, seg, open_off = scope_stack.pop()
                if kind == "ns" and seg:
                    ns_spans.append((open_off, pos, seg))
            stmt_start = pos + 1
            paren_depth = 0

    ns_spans.sort(key=lambda item: item[0])
    keep_addrs = {m.group(1).lower() for m in _KEEP_ADDR_RE.finditer(code_no_pp)}
    includes = [m.group(1) for m in _INCLUDE_LINE_RE.finditer(no_comment)]

    return ParsedSourceFile(
        rel_path=rel_path,
        raw=raw,
        no_comment=no_comment,
        code_clean=code_clean,
        line_starts=line_starts,
        defs=defs,
        defs_by_name=defs_by_name,
        keep_addrs=keep_addrs,
        includes=includes,
        ns_spans=ns_spans,
    )


def _pick_overload(cands: list[ParsedFuncDef], expected_params: int | None) -> ParsedFuncDef:
    if len(cands) == 1 or expected_params is None:
        return cands[0]
    exact = [c for c in cands if expected_params in c.param_counts]
    if exact:
        return exact[0]
    return min(cands, key=lambda c: min(abs(pc - expected_params) for pc in c.param_counts))


def _match_def_in_file(
    parsed: ParsedSourceFile,
    fn_name: str,
    norm_ns: str,
    expected_params: int | None,
) -> ParsedFuncDef | None:
    cands = parsed.defs_by_name.get(fn_name)
    if not cands:
        # Try stripping template suffix or normalized operator whitespace.
        alt = re.sub(r"^operator\s+", "operator", fn_name.strip())
        cands = parsed.defs_by_name.get(alt)
    # Fallback: match functions where map or source includes `<>` template suffix.
    if not cands:
        fn_stripped = _strip_template_args(fn_name)
        alt_cands = [d for d in parsed.defs if _strip_template_args(d.name) == fn_stripped]
        if alt_cands:
            cands = alt_cands
    if not cands:
        return None

    # 1. Exact collapsed namespace match.
    exact_ns = [d for d in cands if d.namespace == norm_ns]
    if exact_ns:
        return _pick_overload(exact_ns, expected_params)

    # Case-insensitive / whitespace-normalized exact namespace match (templates).
    norm_ns_l = norm_ns.lower()
    norm_ns_compact = re.sub(r"\s+", "", norm_ns_l).replace("<::", "<").replace(",::", ",")
    exact_ns_ci = [
        d
        for d in cands
        if d.namespace.lower() == norm_ns_l
        or re.sub(r"\s+", "", d.namespace.lower()).replace("<::", "<").replace(",::", ",")
        == norm_ns_compact
    ]
    if exact_ns_ci:
        return _pick_overload(exact_ns_ci, expected_params)

    # 2. Suffix / prefix namespace match (when map ns is more or less nested).
    if norm_ns:
        suffix_hits = [
            d
            for d in cands
            if d.namespace
            and (
                d.namespace.endswith("::" + norm_ns)
                or norm_ns.endswith("::" + d.namespace)
                or d.namespace.lower().endswith("::" + norm_ns_l)
                or norm_ns_l.endswith("::" + d.namespace.lower())
            )
        ]
        if suffix_hits:
            return _pick_overload(suffix_hits, expected_params)

    # 3. Unique name in file (handles minor map vs source ns drift).
    if len(cands) == 1:
        return cands[0]

    # 4. Disambiguate remaining same-file candidates by param count.
    if expected_params is not None:
        param_hits = [d for d in cands if expected_params in d.param_counts]
        if len(param_hits) == 1:
            return param_hits[0]

    return None


def _build_source_indices(
    source_root: Path,
) -> tuple[dict[str, Path], dict[tuple[str, str], list[Path]], list[Path]]:
    """Walk Source/ once to build case-folded path/basename lookups and header/source list."""
    rel_cf: dict[str, Path] = {}
    mod_base_cf: dict[tuple[str, str], list[Path]] = {}
    all_cpp_hdrs: list[Path] = []
    if not source_root.is_dir():
        return rel_cf, mod_base_cf, all_cpp_hdrs

    for dirpath, dirnames, filenames in os.walk(source_root):
        dirnames.sort()
        filenames.sort()
        dp = Path(dirpath)
        for fname in filenames:
            fp = dp / fname
            rel_posix = fp.relative_to(source_root).as_posix()
            rel_lower = rel_posix.lower()
            rel_cf[rel_lower] = fp
            parts = rel_lower.split("/", 1)
            if len(parts) >= 1:
                mod_base_cf.setdefault((parts[0], fname.lower()), []).append(fp)
            ext = fp.suffix.lower()
            if ext in (".h", ".hpp", ".cpp"):
                all_cpp_hdrs.append(fp)
    all_cpp_hdrs.sort(key=lambda p: p.as_posix())
    return rel_cf, mod_base_cf, all_cpp_hdrs


def _resolve_defined_in(
    defined_in: str,
    map_path: Path,
    cpp_path: Path,
    module: str,
    rel_cf: dict[str, Path],
    mod_base_cf: dict[tuple[str, str], list[Path]],
) -> Path:
    """4-step case-insensitive definedIn resolver (SPEC §2.3 step 4)."""
    key = defined_in.replace("\\", "/").strip()
    while key.startswith("./"):
        key = key[2:]
    key_l = key.lstrip("/").lower()
    if key_l.startswith("source/"):
        key_l = key_l[7:]

    # (a) Case-folded Source/<key>
    hit = rel_cf.get(key_l)
    if hit is not None:
        return hit

    # (b) Sibling in map_path.parent (case-folded basename)
    basename_l = key_l.rsplit("/", 1)[-1]
    if map_path.parent.is_dir():
        for entry in sorted(map_path.parent.iterdir(), key=lambda p: p.name):
            if entry.name.lower() == basename_l and entry.is_file():
                return entry

    # (c) Unique (mod_part, basename) under Source/<module>/
    mod_part_l = key_l.split("/", 1)[0] if "/" in key_l else module.lower()
    for candidate_mod in (mod_part_l, module.lower()):
        hits = mod_base_cf.get((candidate_mod, basename_l))
        if hits and len(hits) == 1:
            return hits[0]

    # (d) Fallback to the map's own .cpp file.
    return cpp_path


def _unescape_cpp_string(inner: str) -> str:
    return _STRING_UNESCAPE_RE.sub(lambda m: _UNESCAPE_MAP[m.group(1)], inner)


def _remove_include_lines(text: str) -> str:
    if "#include" not in text and "# include" not in text:
        return text
    return "\n".join(
        "" if re.match(r"^[ \t]*#\s*include\b", ln) else ln
        for ln in text.splitlines()
    )


def _extract_body_features(
    body_no_comment: str,
    body_code_clean: str,
) -> tuple[list[str], list[list[Any]], list[int], list[int]]:
    """Extract strings, forward+reversed sourceAssertions, constants, and switchCases."""
    nc_no_inc = _remove_include_lines(body_no_comment)
    cc_no_pp = _strip_preproc_keep_newlines(body_code_clean)

    strings: set[str] = set()
    for m in _STRING_LIT_RE.finditer(nc_no_inc):
        raw_inner = m.group(1)
        if not raw_inner:
            continue
        if is_source_path(raw_inner):
            norm_s = norm_source_path(raw_inner)
        else:
            norm_s = _unescape_cpp_string(raw_inner).replace("\\", "/").lower()
        if len(norm_s) >= 4:
            strings.add(norm_s)

    assertions: set[tuple[str, int]] = set()
    for m in _ASSERT_FWD_RE.finditer(nc_no_inc):
        line_no = _parse_c_int(m.group(2))
        if 1 <= line_no <= 50000:
            assertions.add((norm_source_path(m.group(1)), line_no))
    for m in _ASSERT_REV_RE.finditer(nc_no_inc):
        line_no = _parse_c_int(m.group(1))
        if 1 <= line_no <= 50000:
            assertions.add((norm_source_path(m.group(2)), line_no))

    constants: set[int] = set()
    for m in _INT_LIT_RE.finditer(cc_no_pp):
        val = _parse_c_int(m.group(1))
        if 256 <= val < 0xFFFFFFFF and val != DEFAULT_SECURITY_COOKIE:
            constants.add(val)

    switch_cases: set[int] = set()
    for m in _SWITCH_CASE_RE.finditer(cc_no_pp):
        switch_cases.add(_parse_c_int(m.group(1)))

    return (
        sorted(strings),
        [[p, ln] for p, ln in sorted(assertions)],
        sorted(constants),
        sorted(switch_cases),
    )


def _extract_local_vars(
    body_code_clean: str,
    def_param_names: frozenset[str],
    param_storage: list[Any],
) -> set[str]:
    locals_set: set[str] = set(def_param_names)
    for item in param_storage:
        if isinstance(item, (list, tuple)) and item and isinstance(item[0], str):
            name = item[0].strip()
            if name:
                locals_set.add(name)
    for m in _LOCAL_DECL_RE.finditer(body_code_clean):
        ident = m.group(1)
        if ident not in CPP_KEYWORDS:
            locals_set.add(ident)
    return locals_set


def _extract_qualifier_info(body_code_clean: str) -> tuple[dict[str, set[str]], set[str]]:
    """Return (short_name -> set of qualified refs, set of bare unqualified identifiers)."""
    qual_hits: dict[str, set[str]] = {}
    for m in _QUAL_REF_RE.finditer(body_code_clean):
        full_ref = m.group(1)
        short = m.group(2)
        qual_hits.setdefault(short, set()).add(full_ref)
    bare_hits = {m.group(1) for m in _BARE_IDENT_RE.finditer(body_code_clean)}
    return qual_hits, bare_hits


def _extract_referenced_raw_symbols(
    body_code_clean: str,
    local_vars: set[str],
) -> list[str]:
    """Extract candidate function-pointer reference tokens using the 3 spec patterns."""
    # Exclude the outer '{' ... '}' braces and preprocessor lines.
    inner = _strip_preproc_keep_newlines(body_code_clean)
    found: set[str] = set()
    for pat in (_REF_ADDR_OF_RE, _REF_CAST_RE, _REF_BARE_ARG_RE):
        for m in pat.finditer(inner):
            sym = m.group(1)
            if not sym:
                continue
            stripped = sym.lstrip(":")
            if not stripped:
                continue
            short = stripped.rsplit("::", 1)[-1]
            if short in CPP_KEYWORDS or stripped in CPP_KEYWORDS:
                continue
            # Local-variable & parameter shadowing applies to unqualified names on all 3 patterns.
            if "::" not in sym and stripped in local_vars:
                continue
            found.add(sym)
    return sorted(found)


class SymbolResolver:
    """Disambiguates qualified and bare reference function names to '<Mod>:<addr>' keys."""

    def __init__(self, functions: dict[str, dict[str, Any]]) -> None:
        self.qname_of: dict[str, str] = {}
        self.by_qname: dict[str, list[str]] = {}
        self.by_qname_ci: dict[str, list[str]] = {}
        self.by_file_short: dict[tuple[str, str], list[str]] = {}
        self.by_mod_short: dict[tuple[str, str], list[str]] = {}
        self.by_short: dict[str, list[str]] = {}

        for key in sorted(functions.keys()):
            fn = functions[key]
            qname = fn["qualifiedName"]
            name = fn["name"]
            mod = fn["module"]
            rel_file = fn["file"]
            self.qname_of[key] = qname
            self.by_qname.setdefault(qname, []).append(key)
            self.by_qname_ci.setdefault(qname.lower(), []).append(key)
            self.by_file_short.setdefault((rel_file, name), []).append(key)
            self.by_mod_short.setdefault((mod, name), []).append(key)
            self.by_short.setdefault(name, []).append(key)

    @staticmethod
    def _ancestor_prefixes(active_ns: str) -> list[str]:
        if not active_ns:
            return []
        parts = active_ns.split("::")
        return ["::".join(parts[:i]) for i in range(len(parts), 0, -1)]

    @staticmethod
    def _check_bucket(keys: list[str] | None) -> tuple[str | None, bool] | None:
        if not keys:
            return None
        if len(keys) == 1:
            return (keys[0], False)
        return (None, True)

    def _resolve_qualified(
        self, norm: str, active_ns: str, same_module: str
    ) -> tuple[str | None, bool]:
        # 1. Exact normalized qualifiedName.
        res = self._check_bucket(self.by_qname.get(norm))
        if res is not None:
            return res

        # 2. Ancestor namespace prefixes (innermost to outermost).
        ancestors = self._ancestor_prefixes(active_ns)
        for anc in ancestors:
            cand_q = collapse_dup_ns(f"{anc}::{norm}")
            res = self._check_bucket(self.by_qname.get(cand_q))
            if res is not None:
                return res

        # Case-insensitive exact & ancestor prefixes (e.g. `Ai::` vs `AI::`).
        norm_l = norm.lower()
        res = self._check_bucket(self.by_qname_ci.get(norm_l))
        if res is not None:
            return res
        for anc in ancestors:
            cand_ql = collapse_dup_ns(f"{anc}::{norm}").lower()
            res = self._check_bucket(self.by_qname_ci.get(cand_ql))
            if res is not None:
                return res

        # 3. Unique suffix match in same_module.
        last = norm.rsplit("::", 1)[-1]
        suffix = "::" + norm
        suffix_l = "::" + norm_l
        mod_cands = self.by_mod_short.get((same_module, last), ())
        hits = [k for k in mod_cands if self.qname_of[k] == norm or self.qname_of[k].endswith(suffix)]
        res = self._check_bucket(hits)
        if res is not None:
            return res
        hits_ci = [
            k
            for k in mod_cands
            if self.qname_of[k].lower() == norm_l or self.qname_of[k].lower().endswith(suffix_l)
        ]
        res = self._check_bucket(hits_ci)
        if res is not None:
            return res

        # 4. Unique suffix match across all modules.
        all_cands = self.by_short.get(last, ())
        hits = [k for k in all_cands if self.qname_of[k] == norm or self.qname_of[k].endswith(suffix)]
        res = self._check_bucket(hits)
        if res is not None:
            return res
        hits_ci = [
            k
            for k in all_cands
            if self.qname_of[k].lower() == norm_l or self.qname_of[k].lower().endswith(suffix_l)
        ]
        res = self._check_bucket(hits_ci)
        if res is not None:
            return res

        return (None, False)

    def resolve(
        self,
        raw_name: str,
        active_ns: str,
        same_file: str,
        same_module: str,
        qualifier_hits: dict[str, set[str]] | None = None,
        bare_hits: set[str] | None = None,
    ) -> tuple[str | None, bool]:
        """Resolve raw_name -> (resolved_key, is_ambiguous).

        is_ambiguous is True ONLY when candidate count >= 2 (never for 0-hit externals).
        """
        norm = collapse_dup_ns(raw_name.strip().lstrip(":"))
        if not norm:
            return (None, False)

        norm_active_ns = collapse_dup_ns(active_ns.strip().lstrip(":"))
        if "::" in norm:
            return self._resolve_qualified(norm, norm_active_ns, same_module)

        # Bare short name S.
        if qualifier_hits and norm in qualifier_hits:
            resolved_keys: set[str] = set()
            any_ambig = False
            for qref in sorted(qualifier_hits[norm]):
                qnorm = collapse_dup_ns(qref.strip().lstrip(":"))
                rk, ramb = self._resolve_qualified(qnorm, norm_active_ns, same_module)
                if rk is not None:
                    resolved_keys.add(rk)
                elif ramb:
                    any_ambig = True
            if len(resolved_keys) == 1 and not any_ambig:
                return (next(iter(resolved_keys)), False)
            if len(resolved_keys) >= 2 or any_ambig:
                return (None, True)
            # If S only appeared qualified (e.g. external Fog::Foo) and never bare, do not
            # mis-bind to an unrelated same-name function in another module.
            if bare_hits is not None and norm not in bare_hits:
                return (None, False)

        # Ancestor namespaces (innermost to outermost), then global scope.
        for anc in self._ancestor_prefixes(norm_active_ns):
            res = self._check_bucket(self.by_qname.get(f"{anc}::{norm}"))
            if res is not None:
                return res
        res = self._check_bucket(self.by_qname.get(norm))
        if res is not None:
            return res

        # Same file.
        res = self._check_bucket(self.by_file_short.get((same_file, norm)))
        if res is not None:
            return res

        # Unique in same module.
        res = self._check_bucket(self.by_mod_short.get((same_module, norm)))
        if res is not None:
            return res

        # Unique across all modules.
        res = self._check_bucket(self.by_short.get(norm))
        if res is not None:
            return res

        return (None, False)


def _guard_anchor_regex(guard: str) -> re.Pattern[str]:
    return re.compile(
        rf"\}}\s*;\s*D2_(?:STATIC|GLOBAL)_GUARD\s*\(\s*"
        rf"(?:[A-Za-z_]\w*\s*,\s*)?\"{re.escape(guard)}\"\s*\)"
    )


def _strip_outer_parens(s: str) -> str:
    s = s.strip()
    while s.startswith("(") and s.endswith(")"):
        close_idx = _find_matching_close(s, 0, "(", ")")
        if close_idx == len(s) - 1:
            s = s[1:-1].strip()
        else:
            break
    return s


def _parse_fn_ptr(expr: str) -> str | None:
    """Parse a comment-stripped C++ function-pointer initializer expression."""
    s = expr.strip()
    s = _DESIGNATOR_PREFIX_RE.sub("", s).strip()
    while True:
        prev = s
        s = _strip_outer_parens(s)
        cpp_m = _CPP_CAST_RE.match(s)
        if cpp_m is not None:
            s = cpp_m.group(1).strip()
            continue
        cast_m = _LEADING_C_CAST_RE.match(s)
        if cast_m is not None and cast_m.end() < len(s):
            s = s[cast_m.end() :].strip()
            continue
        if s.startswith("&"):
            s = s[1:].strip()
            continue
        if s == prev:
            break
    if not s or s in ("nullptr", "NULL") or _ZERO_LIT_RE.match(s):
        return None
    s = re.sub(r"\s*::\s*", "::", s).lstrip(":")
    s = collapse_dup_ns(s)
    if not _VALID_SYM_RE.match(s):
        raise ValueError(f"unexpected function pointer expression: {expr!r}")
    return s


def _qualify_table_symbol(
    sym: str | None,
    active_ns: str,
    rel_file: str,
    module: str,
    resolver: SymbolResolver,
) -> str | None:
    """Keep exact normalized qualified names verbatim; qualify bare/partial names if resolvable."""
    if sym is None:
        return None
    if sym in resolver.by_qname:
        return sym
    if "::" in sym:
        # Check ancestor qualification only when exact symbol isn't directly indexed.
        key, _ = resolver.resolve(sym, active_ns, rel_file, module)
        if key is not None:
            return resolver.qname_of[key]
        return sym
    key, _ = resolver.resolve(sym, active_ns, rel_file, module)
    if key is not None:
        return resolver.qname_of[key]
    return collapse_dup_ns(f"{active_ns}::{sym}") if active_ns else sym


def _find_guarded_block(
    parsed: ParsedSourceFile,
    guard: str,
    nested_field: str | None = None,
) -> tuple[int, int] | None:
    """Return (open_brace_idx, close_brace_idx) for the guarded initializer block, or None."""
    pat = _guard_anchor_regex(guard)
    m = pat.search(parsed.no_comment)
    if m is None:
        return None
    close_idx = m.start()
    open_idx = _find_matching_open_brace(parsed.code_clean, close_idx)
    if open_idx is None:
        raise ValueError(f"unmatched closing brace for guard '{guard}' in {parsed.rel_path}")
    if nested_field is None:
        return (open_idx, close_idx)

    # Locate either commented-out `/* .field = */ {` or bare `.field = {` inside outer block.
    field_re = re.compile(
        rf"(?:/\*\s*\.{re.escape(nested_field)}\s*=\s*\*/|\.{re.escape(nested_field)}\s*=)\s*\{{"
    )
    outer_raw = parsed.raw[open_idx + 1 : close_idx]
    fm = field_re.search(outer_raw)
    if fm is None:
        raise ValueError(
            f"nested field '{nested_field}' not found inside guard '{guard}' in {parsed.rel_path}"
        )
    nested_open = open_idx + 1 + fm.end() - 1
    nested_close = _find_matching_close(parsed.code_clean, nested_open, "{", "}")
    if nested_close is None or nested_close > close_idx:
        raise ValueError(
            f"unmatched brace for nested field '{nested_field}' in guard '{guard}' ({parsed.rel_path})"
        )
    return (nested_open, nested_close)


def _parse_dispatch_table(
    parsed: ParsedSourceFile,
    hint: dict[str, Any],
    block: tuple[int, int],
    resolver: SymbolResolver,
) -> dict[str, Any]:
    open_idx, close_idx = block
    clean = parsed.code_clean
    active_ns = parsed.active_ns_at(open_idx)
    rel_file = hint["file"]
    module = hint["module"]
    field_positions: dict[int, int] | None = hint["fieldPositions"]
    ptr_offsets: list[int] = list(hint["pointerOffsets"])

    elem_spans = _split_top_level_commas(clean, open_idx + 1, close_idx)
    rows: list[dict[str, Any]] = []
    for row_idx, (es, ee) in enumerate(elem_spans):
        if field_positions is None:
            sym = _qualify_table_symbol(
                _parse_fn_ptr(clean[es:ee]), active_ns, rel_file, module, resolver
            )
            fields = {str(ptr_offsets[0]): sym}
        else:
            row_open = clean.find("{", es, ee)
            if row_open == -1:
                raise ValueError(
                    f"expected struct initializer '{{...}}' at row {row_idx} of '{hint['name']}' in {rel_file}"
                )
            row_close = _find_matching_close(clean, row_open, "{", "}")
            if row_close is None or row_close >= ee:
                raise ValueError(
                    f"unmatched '{{' at row {row_idx} of '{hint['name']}' in {rel_file}"
                )
            col_spans = _split_top_level_commas(clean, row_open + 1, row_close)
            fields = {}
            for off in ptr_offsets:
                col_idx = field_positions[off]
                if col_idx < len(col_spans):
                    cs, ce = col_spans[col_idx]
                    sym = _qualify_table_symbol(
                        _parse_fn_ptr(clean[cs:ce]), active_ns, rel_file, module, resolver
                    )
                else:
                    sym = None
                fields[str(off)] = sym
        rows.append({"index": row_idx, "fields": fields})

    return {
        "module": hint["module"],
        "guard": hint["guard"],
        "file": rel_file,
        "count": len(rows),
        "pointerOffsets": ptr_offsets,
        "baseAddressOverride": hint["baseAddressOverride"],
        "countOverride": hint["countOverride"],
        "prefixMatchWithZeroTail": bool(hint["prefixMatchWithZeroTail"]),
        "rows": rows,
    }


def _parse_packet_ids_tsv(tsv_path: Path) -> tuple[bool, dict[int, tuple[str, str]]]:
    """Return (tsv_exists, {opcode: (name, evidence)}) for direction == 'server' rows."""
    if not tsv_path.is_file():
        return (False, {})
    server_rows: dict[int, tuple[str, str]] = {}
    col_idx: dict[str, int] | None = None
    for raw_line in tsv_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        parts = raw_line.rstrip("\r\n").split("\t")
        if col_idx is None:
            col_idx = {name.strip(): i for i, name in enumerate(parts)}
            continue
        dir_i = col_idx.get("direction", 0)
        id_i = col_idx.get("id", 1)
        name_i = col_idx.get("name", 2)
        ev_i = col_idx.get("evidence", 5)
        if dir_i >= len(parts) or id_i >= len(parts):
            continue
        if parts[dir_i].strip().lower() != "server":
            continue
        op = int(parts[id_i].strip(), 0)
        name = parts[name_i].strip() if name_i < len(parts) else ""
        evidence = parts[ev_i].strip() if ev_i < len(parts) else ""
        server_rows[op] = (name, evidence)
    return (True, server_rows)


def _parse_scmd_connection_state(
    parsed: ParsedSourceFile,
    functions: dict[str, dict[str, Any]],
    resolver: SymbolResolver,
) -> tuple[bool, dict[int, str | None]]:
    """Parse SCmdConnectionState switch cases 0xAF..0xB4 and resolve handlers in Pass 2."""
    # Find indexed SCmdConnectionState in D2Client (preferring SCmd.cpp).
    conn_fn: dict[str, Any] | None = None
    for key in sorted(functions.keys()):
        fn = functions[key]
        if fn["module"] == "D2Client" and fn["name"] == "SCmdConnectionState":
            conn_fn = fn
            if fn["file"] == parsed.rel_path:
                break

    conn_defs = parsed.defs_by_name.get("SCmdConnectionState", [])
    if not conn_defs and conn_fn is None:
        return (False, {})

    conn_def: ParsedFuncDef | None = conn_defs[0] if conn_defs else None
    if conn_fn is not None:
        conn_ns = conn_fn["namespace"]
        conn_qname = conn_fn["qualifiedName"]
        if conn_def is None and conn_fn["startLine"] is not None:
            for d in parsed.defs:
                if d.start_line == conn_fn["startLine"]:
                    conn_def = d
                    break
    else:
        assert conn_def is not None
        conn_ns = conn_def.namespace
        conn_qname = conn_def.qualified_name

    if conn_def is None:
        return (True, {op: None for op in range(0xAF, 0xB5)})

    body_clean = _strip_preproc_keep_newlines(
        parsed.code_clean[conn_def.body_start : conn_def.body_end]
    )
    # Locate the switch body (if present), else scan whole function body.
    sw_m = re.search(r"\bswitch\s*\(", body_clean)
    if sw_m is not None:
        sw_p_close = _find_matching_close(body_clean, sw_m.end() - 1, "(", ")")
        sw_b_open = body_clean.find("{", sw_p_close) if sw_p_close is not None else -1
        sw_b_close = (
            _find_matching_close(body_clean, sw_b_open, "{", "}") if sw_b_open != -1 else None
        )
        scan_text = (
            body_clean[sw_b_open + 1 : sw_b_close]
            if (sw_b_open != -1 and sw_b_close is not None)
            else body_clean
        )
    else:
        scan_text = body_clean

    # Group stacked fallthrough case labels sharing a body segment.
    labels = list(_CASE_OR_DEFAULT_RE.finditer(scan_text))
    case_bodies: dict[int, str] = {}
    i = 0
    while i < len(labels):
        group_ops: list[int] = []
        j = i
        while j < len(labels):
            cm = _CASE_LABEL_RE.match(labels[j].group(0))
            if cm is not None:
                group_ops.append(_parse_c_int(cm.group(1)))
            seg_start = labels[j].end()
            seg_end = labels[j + 1].start() if j + 1 < len(labels) else len(scan_text)
            seg_text = scan_text[seg_start:seg_end].strip()
            j += 1
            if seg_text:
                for op in group_ops:
                    case_bodies[op] = seg_text
                break
        i = j

    qual_hits, bare_hits = _extract_qualifier_info(body_clean)
    handlers: dict[int, str | None] = {}
    for op in range(0xAF, 0xB5):
        seg = case_bodies.get(op)
        if not seg:
            handlers[op] = None
            continue
        called_tok: str | None = None
        for cm in _CALL_SITE_RE.finditer(seg):
            tok = cm.group(1)
            short = tok.lstrip(":").rsplit("::", 1)[-1]
            if short in CPP_KEYWORDS:
                continue
            called_tok = tok
            break
        if called_tok is not None:
            rk, _ = resolver.resolve(
                called_tok, conn_ns, parsed.rel_path, "D2Client", qual_hits, bare_hits
            )
            if rk is not None:
                handlers[op] = functions[rk]["qualifiedName"]
            elif "::" in called_tok:
                handlers[op] = collapse_dup_ns(called_tok.lstrip(":"))
            else:
                handlers[op] = collapse_dup_ns(f"{conn_ns}::{called_tok}") if conn_ns else called_tok
        elif _ASSIGN_RE.search(seg):
            handlers[op] = conn_qname
        else:
            # Non-empty body with only return/break -> no-op; other executable expr -> conn_qname.
            trimmed = re.sub(r"\b(?:return|break)\s*;", "", seg).strip()
            handlers[op] = conn_qname if trimmed else None

    return (True, handlers)


def _parse_scmd_table(
    parsed: ParsedSourceFile,
    block: tuple[int, int],
    tsv_exists: bool,
    tsv_server: dict[int, tuple[str, str]],
    functions: dict[str, dict[str, Any]],
    resolver: SymbolResolver,
) -> list[dict[str, Any]]:
    open_idx, close_idx = block
    clean = parsed.code_clean
    raw = parsed.raw
    active_ns = parsed.active_ns_at(open_idx)
    elem_spans = _split_top_level_commas(clean, open_idx + 1, close_idx)

    entries: list[dict[str, Any]] = []
    for op, (es, ee) in enumerate(elem_spans):
        row_open = clean.find("{", es, ee)
        if row_open == -1:
            raise ValueError(f"expected '{{...}}' row at SCmd opcode 0x{op:02X}")
        row_close = _find_matching_close(clean, row_open, "{", "}")
        if row_close is None or row_close >= ee:
            raise ValueError(f"unmatched '{{' at SCmd opcode 0x{op:02X}")

        prefix_raw = raw[es:row_open]
        cm = _SCMD_COMMENT_RE.search(prefix_raw)
        has_comment = cm is not None
        comment_op = _parse_c_int(cm.group(1)) if cm is not None else None
        comment_name = (cm.group(2) or "").strip() if cm is not None else ""

        cols = _split_top_level_commas(clean, row_open + 1, row_close)
        if len(cols) < 3:
            raise ValueError(
                f"expected 3 fields at SCmd opcode 0x{op:02X}, got {len(cols)}"
            )
        handler = _qualify_table_symbol(
            _parse_fn_ptr(clean[cols[0][0] : cols[0][1]]),
            active_ns,
            parsed.rel_path,
            "D2Client",
            resolver,
        )
        size_tok = _DESIGNATOR_PREFIX_RE.sub("", clean[cols[1][0] : cols[1][1]].strip()).strip()
        size_tok = _strip_outer_parens(size_tok)
        expected_size = _parse_c_int(size_tok)
        unit_handler = _qualify_table_symbol(
            _parse_fn_ptr(clean[cols[2][0] : cols[2][1]]),
            active_ns,
            parsed.rel_path,
            "D2Client",
            resolver,
        )

        in_tsv = op in tsv_server
        tsv_name, tsv_evidence = tsv_server[op] if in_tsv else ("", "")

        table_conflict = False
        if tsv_exists and not in_tsv:
            table_conflict = True
        if has_comment:
            if comment_op != op:
                table_conflict = True
            if in_tsv and comment_name != tsv_name:
                table_conflict = True
            name = comment_name if comment_name else tsv_name
        else:
            name = tsv_name

        entries.append({
            "opcode": op,
            "opcodeHex": f"0x{op:02X}",
            "name": name,
            "expectedSize": expected_size,
            "handler": handler,
            "unitHandler": unit_handler,
            "tsvName": tsv_name,
            "tsvEvidence": tsv_evidence,
            "isSystem": False,
            "tableConflict": table_conflict,
        })

    # Append 0xAF..0xB4 system handlers when SCmdConnectionState exists or full 175-row table.
    has_conn_state, sys_handlers = _parse_scmd_connection_state(parsed, functions, resolver)
    if has_conn_state or len(entries) == 175:
        for op in range(0xAF, 0xB5):
            in_tsv = op in tsv_server
            tsv_name, tsv_evidence = tsv_server[op] if in_tsv else ("", "")
            entries.append({
                "opcode": op,
                "opcodeHex": f"0x{op:02X}",
                "name": tsv_name,
                "expectedSize": None,
                "handler": sys_handlers.get(op),
                "unitHandler": None,
                "tsvName": tsv_name,
                "tsvEvidence": tsv_evidence,
                "isSystem": True,
                "tableConflict": bool(tsv_exists and not in_tsv),
            })

    return entries


def _extract_struct_sizes(
    files: list[Path],
    parsed_cache: dict[Path, ParsedSourceFile],
) -> dict[str, int]:
    """Balanced-paren scan for static_assert(... sizeof(T) == N ...) across Source/."""
    sizes: dict[str, int] = {}
    for fp in files:
        cached = parsed_cache.get(fp)
        if cached is not None:
            if "static_assert" not in cached.code_clean:
                continue
            clean = cached.code_clean
        else:
            try:
                raw = fp.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            if "static_assert" not in raw:
                continue
            _, clean = _strip_cpp(raw)

        for sm in _STATIC_ASSERT_RE.finditer(clean):
            open_idx = sm.end() - 1
            close_idx = _find_matching_close(clean, open_idx, "(", ")")
            if close_idx is None:
                continue
            body = clean[open_idx + 1 : close_idx]
            for em in _SIZEOF_EQ_RE.finditer(body):
                type_name = collapse_dup_ns(em.group(1).lstrip(":"))
                size_val = _parse_c_int(em.group(2))
                if type_name not in sizes:
                    sizes[type_name] = size_val
    return sizes


def _verify_pin(ref_dir: Path, expected_commit: str, allow_unpinned: bool) -> str:
    """Verify git HEAD of ref_dir matches expected_commit. Exit 2 on failure unless allowed."""
    try:
        proc = subprocess.run(
            ["git", "-C", str(ref_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        if allow_unpinned:
            print(f"WARNING: unable to run git rev-parse on {ref_dir}: {exc}", file=sys.stderr)
            return "unpinned"
        print(f"ERROR: unable to verify pinned commit in {ref_dir}: {exc}", file=sys.stderr)
        sys.exit(2)

    if proc.returncode != 0:
        if allow_unpinned:
            print(
                f"WARNING: {ref_dir} is not a git repository (using --allow-unpinned)",
                file=sys.stderr,
            )
            return "unpinned"
        print(
            f"ERROR: {ref_dir} is not a valid git checkout (expected commit {expected_commit}): "
            f"{proc.stderr.strip()}",
            file=sys.stderr,
        )
        sys.exit(2)

    actual = proc.stdout.strip()
    if actual != expected_commit:
        if allow_unpinned:
            print(
                f"WARNING: {ref_dir} HEAD {actual} != pinned {expected_commit} (continuing via --allow-unpinned)",
                file=sys.stderr,
            )
            return actual
        print(
            f"ERROR: {ref_dir} HEAD {actual} does not match pinned commit {expected_commit}",
            file=sys.stderr,
        )
        sys.exit(2)
    return actual


def _write_json_atomic(out_path: Path, payload: dict[str, Any]) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=out_path.parent,
            prefix=f".{out_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = tmp.name
            tmp.write(serialized)
        os.replace(tmp_path, out_path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def build_index(
    ref_dir: Path,
    pin_data: dict[str, Any],
    modules: list[str],
    allow_unpinned: bool,
) -> dict[str, Any]:
    """Build the complete d2w-ref-index-v1 payload from ref_dir."""
    if not ref_dir.is_dir():
        print(f"ERROR: reference directory does not exist: {ref_dir}", file=sys.stderr)
        sys.exit(2)

    expected_commit = pin_data.get("pinnedCommit")
    if not isinstance(expected_commit, str) or not expected_commit:
        print("ERROR: PINNED_REF.json missing 'pinnedCommit'", file=sys.stderr)
        sys.exit(2)

    recorded_commit = _verify_pin(ref_dir, expected_commit, allow_unpinned)

    source_root = ref_dir / "Source"
    if not source_root.is_dir():
        print(f"ERROR: reference Source/ directory not found: {source_root}", file=sys.stderr)
        sys.exit(2)

    rel_cf, mod_base_cf, all_cpp_hdrs = _build_source_indices(source_root)
    parsed_cache: dict[Path, ParsedSourceFile] = {}

    def get_parsed(fp: Path) -> ParsedSourceFile:
        resolved = fp
        hit = parsed_cache.get(resolved)
        if hit is None:
            rel_posix = resolved.relative_to(ref_dir).as_posix()
            hit = _parse_source_file(resolved, rel_posix)
            parsed_cache[resolved] = hit
        return hit

    files_without_map: list[str] = []
    functions: dict[str, dict[str, Any]] = {}
    # Pass-2 deferred data per function key: (raw_called, parsed_file_or_None, func_def_or_None)
    pass2_data: dict[str, tuple[list[str], ParsedSourceFile | None, ParsedFuncDef | None]] = {}

    for module in modules:
        mod_dir = source_root / module
        if not mod_dir.is_dir():
            # Case-insensitive module dir lookup fallback if needed.
            alt_dir = next(
                (p for p in sorted(source_root.iterdir(), key=lambda x: x.name) if p.is_dir() and p.name.lower() == module.lower()),
                None,
            )
            if alt_dir is not None:
                mod_dir = alt_dir
            else:
                if allow_unpinned:
                    print(f"WARNING: module directory missing: {mod_dir}", file=sys.stderr)
                    continue
                print(f"ERROR: module directory missing: {mod_dir}", file=sys.stderr)
                sys.exit(2)

        cpp_files: list[Path] = []
        for dirpath, dirnames, filenames in os.walk(mod_dir):
            dirnames.sort()
            filenames.sort()
            dp = Path(dirpath)
            for fname in filenames:
                if fname.endswith(".cpp"):
                    cpp_files.append(dp / fname)
        cpp_files.sort(key=lambda p: p.relative_to(ref_dir).as_posix())

        for cpp_path in cpp_files:
            map_path = Path(str(cpp_path) + ".map")
            if not map_path.is_file():
                files_without_map.append(cpp_path.relative_to(ref_dir).as_posix())
                continue

            try:
                map_obj = json.loads(map_path.read_text(encoding="utf-8", errors="replace"))
            except (OSError, json.JSONDecodeError) as exc:
                print(f"ERROR: malformed map file {map_path}: {exc}", file=sys.stderr)
                sys.exit(2)

            if not isinstance(map_obj, dict) or not isinstance(map_obj.get("functions"), list):
                print(f"ERROR: invalid map schema in {map_path}", file=sys.stderr)
                sys.exit(2)

            for fn in map_obj["functions"]:
                if not isinstance(fn, dict) or "name" not in fn or "address" not in fn:
                    print(f"ERROR: invalid function entry in {map_path}", file=sys.stderr)
                    sys.exit(2)
                name = str(fn["name"])
                addr = str(fn["address"]).lower()
                if addr.startswith("0x"):
                    addr = addr[2:]
                raw_ns = str(fn.get("namespace") or "")
                norm_ns = collapse_dup_ns(raw_ns)
                qname = f"{norm_ns}::{name}" if norm_ns else name

                raw_param_storage = fn.get("paramStorage")
                param_storage: list[Any] = (
                    list(raw_param_storage) if isinstance(raw_param_storage, list) else []
                )
                expected_params = len(param_storage) if isinstance(raw_param_storage, list) else 0
                raw_used_types = fn.get("usedTypes")
                used_types: list[str] = (
                    [str(t) for t in raw_used_types] if isinstance(raw_used_types, list) else []
                )
                raw_called_obj = fn.get("calledFunctions")
                raw_called: list[str] = (
                    [str(c) for c in raw_called_obj] if isinstance(raw_called_obj, list) else []
                )

                defined_in = fn.get("definedIn")
                if isinstance(defined_in, str) and defined_in.strip():
                    target_path = _resolve_defined_in(
                        defined_in, map_path, cpp_path, module, rel_cf, mod_base_cf
                    )
                else:
                    target_path = cpp_path

                target_parsed = get_parsed(target_path)
                fdef = _match_def_in_file(target_parsed, name, norm_ns, expected_params)
                loc_parsed: ParsedSourceFile = target_parsed

                # Step 5(4): if unlocated in .cpp and either keep_<addr> exists or
                # sibling/included *.inline.h exists, check included & sibling inline headers.
                if fdef is None and target_path == cpp_path:
                    cand_headers: list[Path] = []
                    seen_hdrs: set[Path] = set()
                    # Prefer included *.inline.h (then sibling *.inline.h, then same-stem .h).
                    for inc in target_parsed.includes:
                        inc_l = inc.replace("\\", "/").lstrip("./").lower()
                        if inc_l.startswith("source/"):
                            inc_l = inc_l[7:]
                        if inc_l.endswith(".inline.h") or (
                            addr in target_parsed.keep_addrs and inc_l.endswith((".h", ".hpp"))
                        ):
                            hp = rel_cf.get(inc_l)
                            if hp is not None and hp not in seen_hdrs:
                                seen_hdrs.add(hp)
                                cand_headers.append(hp)
                    stem_l = cpp_path.stem.lower()
                    for suffix in (".inline.h", ".h"):
                        if suffix == ".h" and addr not in target_parsed.keep_addrs:
                            continue
                        for entry in sorted(cpp_path.parent.iterdir(), key=lambda p: p.name):
                            if (
                                entry.name.lower() == stem_l + suffix
                                and entry.is_file()
                                and entry not in seen_hdrs
                            ):
                                seen_hdrs.add(entry)
                                cand_headers.append(entry)
                    for hp in cand_headers:
                        hp_parsed = get_parsed(hp)
                        # Also check `#ifndef D2_DEFINED_INLINE_<addr>` anchor if present.
                        hdef = _match_def_in_file(hp_parsed, name, norm_ns, expected_params)
                        if hdef is not None:
                            fdef = hdef
                            loc_parsed = hp_parsed
                            break

                if fdef is not None:
                    start_line: int | None = fdef.start_line
                    end_line: int | None = fdef.end_line
                    body_nc = loc_parsed.no_comment[fdef.body_start : fdef.body_end]
                    body_cc = loc_parsed.code_clean[fdef.body_start : fdef.body_end]
                    strings, assertions, constants, switch_cases = _extract_body_features(
                        body_nc, body_cc
                    )
                else:
                    start_line = None
                    end_line = None
                    strings, assertions, constants, switch_cases = [], [], [], []

                fn_key = f"{module}:{addr}"
                functions[fn_key] = {
                    "module": module,
                    "address": addr,
                    "name": name,
                    "namespace": norm_ns,
                    "qualifiedName": qname,
                    "file": loc_parsed.rel_path,
                    "startLine": start_line,
                    "endLine": end_line,
                    "paramStorage": param_storage,
                    "usedTypes": used_types,
                    "calledFunctions": [],
                    "referencedFunctions": [],
                    "ambiguousCallees": [],
                    "strings": strings,
                    "sourceAssertions": assertions,
                    "constants": constants,
                    "switchCases": switch_cases,
                }
                pass2_data[fn_key] = (raw_called, loc_parsed if fdef is not None else None, fdef)

    files_without_map.sort()

    # Pass 2: resolve calledFunctions (stripping self-edges), ambiguousCallees,
    # and referencedFunctions (function-pointer / callback references).
    resolver = SymbolResolver(functions)
    for fn_key, (raw_called, loc_parsed, fdef) in pass2_data.items():
        fn = functions[fn_key]
        fn_name = fn["name"]
        active_ns = fn["namespace"]
        rel_file = fn["file"]
        module = fn["module"]

        if loc_parsed is not None and fdef is not None:
            body_cc = loc_parsed.code_clean[fdef.body_start : fdef.body_end]
            qual_hits, bare_hits = _extract_qualifier_info(body_cc)
            local_vars = _extract_local_vars(body_cc, fdef.param_names, fn["paramStorage"])
        else:
            body_cc = ""
            qual_hits = {}
            bare_hits = set()
            local_vars = set()

        called_keys: set[str] = set()
        ambig: set[str] = set()
        for callee_raw in raw_called:
            if not callee_raw or callee_raw == fn_name:
                continue
            rk, is_amb = resolver.resolve(
                callee_raw, active_ns, rel_file, module, qual_hits, bare_hits
            )
            if rk is not None:
                if rk != fn_key:
                    called_keys.add(rk)
            elif is_amb:
                ambig.add(callee_raw)

        ref_keys: set[str] = set()
        if body_cc:
            for ref_tok in _extract_referenced_raw_symbols(body_cc, local_vars):
                rk, _ = resolver.resolve(
                    ref_tok, active_ns, rel_file, module, qual_hits, bare_hits
                )
                if rk is not None and rk != fn_key and rk not in called_keys:
                    ref_keys.add(rk)

        fn["calledFunctions"] = sorted(called_keys)
        fn["referencedFunctions"] = sorted(ref_keys)
        fn["ambiguousCallees"] = sorted(ambig)

    # Pass 3: Dispatch tables (grouped by file for partial-guard handling under --allow-unpinned).
    module_set = set(modules)

    def _collect_dispatch_tables(
        hints: list[dict[str, Any]], include_client_layout: bool = False
    ) -> dict[str, dict[str, Any]]:
        out_tables: dict[str, dict[str, Any]] = {}
        hints_by_file: dict[str, list[dict[str, Any]]] = {}
        for hint in hints:
            if hint["module"] in module_set:
                hints_by_file.setdefault(hint["file"], []).append(hint)

        for rel_file, file_hints in hints_by_file.items():
            fp = ref_dir / rel_file
            if not fp.is_file():
                if allow_unpinned:
                    print(
                        f"WARNING: dispatch table file missing (skipped under --allow-unpinned): {rel_file}",
                        file=sys.stderr,
                    )
                    continue
                print(f"ERROR: required dispatch table file missing: {fp}", file=sys.stderr)
                sys.exit(2)

            parsed = get_parsed(fp)
            matched_in_file = 0
            missing_guards: list[str] = []
            for hint in file_hints:
                try:
                    block = _find_guarded_block(parsed, hint["guard"], hint["nestedStructField"])
                except ValueError as exc:
                    print(f"ERROR: {exc}", file=sys.stderr)
                    sys.exit(2)
                if block is None:
                    missing_guards.append(hint["guard"])
                    continue
                try:
                    tbl_doc = _parse_dispatch_table(parsed, hint, block, resolver)
                except ValueError as exc:
                    print(f"ERROR: failed parsing dispatch table '{hint['name']}': {exc}", file=sys.stderr)
                    sys.exit(2)
                if include_client_layout:
                    tbl_doc["module"] = hint["module"]
                    tbl_doc["baseAddress113c"] = hint["baseAddress113c"]
                    tbl_doc["stride"] = int(hint["stride"])
                    tbl_doc["count113c"] = int(hint["count113c"])
                out_tables[hint["name"]] = tbl_doc
                matched_in_file += 1

            if missing_guards:
                if not allow_unpinned:
                    print(
                        f"ERROR: missing required guard(s) in {rel_file}: {', '.join(missing_guards)}",
                        file=sys.stderr,
                    )
                    sys.exit(2)
                if matched_in_file == 0:
                    print(
                        f"ERROR: 0 expected guards matched in existing file {rel_file}: "
                        f"{', '.join(missing_guards)}",
                        file=sys.stderr,
                    )
                    sys.exit(2)
                for mg in missing_guards:
                    print(
                        f"WARNING: absent sibling guard '{mg}' in {rel_file} (skipped under --allow-unpinned)",
                        file=sys.stderr,
                    )
        return out_tables

    dispatch_tables = _collect_dispatch_tables(REF_DISPATCH_TABLE_HINTS)
    client_dispatch_tables = _collect_dispatch_tables(
        REF_CLIENT_DISPATCH_TABLE_HINTS, include_client_layout=True
    )

    # Pass 4: Client SCmd table (when D2Client is included).
    scmd_table: list[dict[str, Any]] = []
    if "D2Client" in module_set:
        scmd_path = ref_dir / SCMD_FILE_REL
        if not scmd_path.is_file():
            if allow_unpinned:
                print(
                    f"WARNING: {SCMD_FILE_REL} missing (skipped under --allow-unpinned)",
                    file=sys.stderr,
                )
            else:
                print(f"ERROR: required SCmd file missing: {scmd_path}", file=sys.stderr)
                sys.exit(2)
        else:
            scmd_parsed = get_parsed(scmd_path)
            try:
                scmd_block = _find_guarded_block(scmd_parsed, SCMD_GUARD_NAME, None)
            except ValueError as exc:
                print(f"ERROR: {exc}", file=sys.stderr)
                sys.exit(2)
            if scmd_block is None:
                print(
                    f"ERROR: guard '{SCMD_GUARD_NAME}' not found in {SCMD_FILE_REL}",
                    file=sys.stderr,
                )
                sys.exit(2)
            tsv_exists, tsv_server = _parse_packet_ids_tsv(ref_dir / PACKET_IDS_TSV_REL)
            try:
                scmd_table = _parse_scmd_table(
                    scmd_parsed, scmd_block, tsv_exists, tsv_server, functions, resolver
                )
            except ValueError as exc:
                print(f"ERROR: failed parsing SCmd table: {exc}", file=sys.stderr)
                sys.exit(2)

    # Pass 5: Balanced-paren static_assert(sizeof(...)) scan across Source/**/*.{h,hpp,cpp}.
    struct_sizes = _extract_struct_sizes(all_cpp_hdrs, parsed_cache)

    return {
        "schema": SCHEMA_VERSION,
        "pinnedCommit": recorded_commit,
        "modules": list(modules),
        "filesWithoutMap": files_without_map,
        "functions": functions,
        "dispatchTables": dispatch_tables,
        "clientDispatchTables": client_dispatch_tables,
        "scmdTable": scmd_table,
        "structSizes": struct_sizes,
    }


def _default_ref_dir() -> Path:
    env = os.environ.get("REDIVIVUS_DIR", "").strip()
    if env:
        return Path(os.path.expanduser(env))
    return Path(os.path.expanduser("~")) / "redivivus-ref"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build offline L0 reference index (d2w-ref-index-v1)."
    )
    parser.add_argument(
        "--ref-dir",
        type=Path,
        default=_default_ref_dir(),
        help="Path to external pinned reference checkout (default: $REDIVIVUS_DIR or ~/redivivus-ref)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(".cache/ref-audit/ref-index-114d.json"),
        help="Output JSON path (default: .cache/ref-audit/ref-index-114d.json)",
    )
    parser.add_argument(
        "--pin-file",
        type=Path,
        default=_SCRIPT_DIR / "PINNED_REF.json",
        help="Path to PINNED_REF.json (default: <script_dir>/PINNED_REF.json)",
    )
    parser.add_argument(
        "--modules",
        type=str,
        default=None,
        help="Comma-separated list of modules to index (default: PINNED_REF.json modules)",
    )
    parser.add_argument(
        "--allow-unpinned",
        action="store_true",
        help="Warn instead of exiting 2 when git HEAD differs from pinnedCommit or dir is not git",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    pin_path: Path = args.pin_file
    if not pin_path.is_file():
        print(f"ERROR: pin file not found: {pin_path}", file=sys.stderr)
        return 2
    try:
        pin_data = json.loads(pin_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: malformed pin file {pin_path}: {exc}", file=sys.stderr)
        return 2

    if args.modules is not None:
        modules = [m.strip() for m in args.modules.split(",") if m.strip()]
    else:
        raw_mods = pin_data.get("modules")
        if not isinstance(raw_mods, list) or not raw_mods:
            print(f"ERROR: pin file missing 'modules' list: {pin_path}", file=sys.stderr)
            return 2
        modules = [str(m) for m in raw_mods]

    if not modules:
        print("ERROR: empty module list", file=sys.stderr)
        return 2

    index_payload = build_index(args.ref_dir, pin_data, modules, args.allow_unpinned)
    _write_json_atomic(args.out, index_payload)
    return 0


if __name__ == "__main__":
    sys.exit(main())
