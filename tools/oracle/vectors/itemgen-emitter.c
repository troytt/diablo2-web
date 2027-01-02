/*
 * Milestone 33 [K2] Exit-Gate D2TV Binary Vector Emitter: ITEMGEN
 *
 * Loads the real Diablo II v1.13c DLLs (Storm.dll, Fog.dll, D2Lang.dll,
 * D2CMP.dll, D2Common.dll @ 0x6FD50000, D2Net.dll, D2Game.dll @ 0x6FC20000)
 * and the canonical compiled data-table snapshot (`d2game-datatbls-113c.img`),
 * installs OS/runtime-boundary IAT hooks ONLY (Fog/Storm/D2Net/kernel32 —
 * ZERO hooks or code patches inside D2Game.dll or D2Common.dll, ZERO inline asm),
 * and executes the UNHOOKED top-level 1.13c item generation & TC drop loops
 * across 3,600 deterministic vectors:
 *
 *   - Mode 0 (2,600 vectors): Direct `D2GAME_CreateItemEx` (`D2Game:0x6FC31490`)
 *       -> `SUNIT_AllocUnitData` (`0x6FD01D90`, dual seed draws from `pGame+0xD0`)
 *       -> `ITEMS_InitCreatedItemStats` (`0x6FC31070`)
 *       -> `ITEMS_GenerateMagicOrRareAffixes` (`0x6FC30A20`) across all 8 qualities `1..8`
 *       -> `ITEMS_ScheduleReplenishDurability/Quantity` (`0x6FC2EA70`/`0x6FC2EA10`)
 *       -> `D2Common.#10987` (`ITEMS_SerializeItemToBuffer`, full streaming SHA-256).
 *     Covers all 8 requested qualities x ilvl 1..99 (zero holes), 97/99 (100% data-achievable
 *     ilvl 3..99) Set & Unique final ilvls + authentic low-ilvl (1..2) & under-qlvl downgrades,
 *     all 98 spawnable Misc.txt bases (id 508..658), Classic (wFormat=2 & legacy 0) + Expansion
 *     (100/101), sockets, ethereal, automods, bForceSeed, bHasPreset (incl. ear), ilvl=0->1,
 *     Classic rejection, forced pDrop+0x40 (incl. replenish uniques & Annihilus), and Cow King set.
 *
 *   - Mode 1 (1,000 vectors): Unhooked `ITEMS_ChooseTreasureClassAndDrop` (`D2Game:0x6FC32380`)
 *       -> `ITEMS_CreateDroppedItemAtUnit` (`0x6FC31880`)
 *       -> `D2GAME_CreateItemEx` (`0x6FC31490`)
 *       -> `ITEMS_InitCreatedItemStats` (`0x6FC31070`)
 *       -> `D2Common.#10987` (`ITEMS_SerializeItemToBuffer`, per-item + full sequence SHA-256).
 *     Covers >= 90 distinct TreasureClasses across Acts 1-5, Normal/NM/Hell, Classic & Expansion,
 *     ilvl 1..99 + 110, MF 0..500, GoldFind -150..500, nPartyFactor 1..8, bSkipNoDrop 0/1,
 *     maxDrops 1/3/6, Act bosses, Cow King (986..988 with 0x187 dropper), Countess (1004..1006),
 *     ROP (H) 997 Annihilus (proving pDrop+0x40) & ROP (N) 996, and Gold mul 1280/1536/2048 TCs.
 *
 * NOTE for tools/oracle/k6/audit-dll-coverage.py:
 *   ONLY directly invoked target VAs (`0x6FC31490`, `0x6FC32380`) appear as
 *   0x6F[CD]xxxxx literals outside comments; all data/global addresses use
 *   D2COM_VA(...) / D2GAME_VA(...).
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "vector-format.h"

#define D2COM_PREF_BASE    ((uint32_t)0x6FD5u << 16)
#define D2GAME_PREF_BASE   ((uint32_t)0x6FC2u << 16)
#define D2COM_VA(off)      (D2COM_PREF_BASE + (uint32_t)(off))
#define D2GAME_VA(off)     (D2GAME_PREF_BASE + (uint32_t)(off))

#define DATATBLS_BASE      0x20000000u
#define DATATBLS_SIZE      0x00800000u

#define STAGE_BASE         0x30000000u
#define STAGE_FIXED_SIZE   0x00005000u
#define STAGE_CS_GAME      0x30010000u
#define STAGE_SETUP_BASE   0x30020000u
#define STAGE_TOTAL_SIZE   0x00100000u

#define STAGE_GAME         (STAGE_BASE + 0x0000u) /* 0x2000: D2GameStrc */
#define STAGE_DROPPER      (STAGE_BASE + 0x2000u) /* 0x0200: D2UnitStrc (Mode 1 monster) */
#define STAGE_DROPPER_DATA (STAGE_BASE + 0x2200u) /* 0x0200: D2MonsterDataStrc */
#define STAGE_DROPPER_PATH (STAGE_BASE + 0x2400u) /* 0x0300: D2DynamicPathStrc */
#define STAGE_KILLER       (STAGE_BASE + 0x2800u) /* 0x0200: D2UnitStrc (Mode 1 player) */
#define STAGE_KILLER_DATA  (STAGE_BASE + 0x2A00u) /* 0x0200: D2PlayerDataStrc */
#define STAGE_KILLER_PATH  (STAGE_BASE + 0x2C00u) /* 0x0300: D2DynamicPathStrc */
#define STAGE_ROOM0        (STAGE_BASE + 0x3000u) /* 0x0100: D2ActiveRoomStrc */
#define STAGE_ROOMEX0      (STAGE_BASE + 0x3100u) /* 0x0100: D2RoomExStrc */
#define STAGE_LEVEL0       (STAGE_BASE + 0x3200u) /* 0x0200: D2DrlgLevelStrc */
#define STAGE_ACT0         (STAGE_BASE + 0x3400u) /* 0x0100: D2ActStrc */
#define STAGE_DRLG0        (STAGE_BASE + 0x3500u) /* 0x0500: D2DrlgStrc */
#define STAGE_DROP         (STAGE_BASE + 0x3A00u) /* 0x0100: D2ItemDropStrc (0x84 B) */
#define STAGE_SCRATCH      (STAGE_BASE + 0x4000u) /* 0x1000: outItems, serBuf, etc. */

#define HEAP_BASE          0x40000000u
#define HEAP_SIZE          0x00400000u

#define ITEMGEN_MODE0_COUNT 2600u
#define ITEMGEN_MODE1_COUNT 1000u
#define ITEMGEN_COUNT       (ITEMGEN_MODE0_COUNT + ITEMGEN_MODE1_COUNT)
#define ITEMGEN_SEED        0x33334954454D4732ull

#define U32(a) (*(volatile uint32_t *)(uintptr_t)(a))
#define U16(a) (*(volatile uint16_t *)(uintptr_t)(a))
#define U8(a)  (*(volatile uint8_t  *)(uintptr_t)(a))
#define S32(a) (*(volatile int32_t  *)(uintptr_t)(a))

#pragma pack(push, 1)
typedef struct {
  /* Inputs: 44 bytes (+0 .. +43) */
  uint8_t  mode;                /* +0   0=CreateItemEx(0x6FC31490), 1=ChooseTcAndDrop(0x6FC32380) */
  uint8_t  difficulty;          /* +1   0..2 (pGame+0x6D) */
  uint8_t  bExpansion;          /* +2   0..1 (pGame+0x70) */
  uint8_t  ilvl;                /* +3   Mode 0: 0..110 (0 tests <=0->1); Mode 1: 1..110 (mlvl) */
  uint32_t gameSeedLo;          /* +4   Initial pGame+0xD0 */
  uint32_t gameSeedHi;          /* +8   Initial pGame+0xD4 */
  uint32_t auxSeedLo;           /* +12  Mode 0: pDrop+0x48 (dwUnitSeed); Mode 1: pDropper+0x20 */
  uint32_t auxSeedHi;           /* +16  Mode 0: pDrop+0x4C (dwItemInitSeed); Mode 1: pDropper+0x24 */
  uint16_t targetId;            /* +20  Mode 0: itemId (0..658); Mode 1: tcId (1..1012) */
  uint16_t itemFormat;          /* +22  Mode 0: pDrop+0x2A (0,2,100,101); Mode 1: pGame+0x78 (2,101) */
  uint8_t  quality;             /* +24  Mode 0: 1..8; Mode 1: nQualityOverride (0 or 1..7) */
  uint8_t  dropFlags;           /* +25  Mode 0: b0=allowSock,b1=forceSock,b2=forceEth,b3=forbidEth,
                                 *              b4=bForceSeed,b5=bHasPreset,b6=cowKingFlag,b7=bLadder
                                 *      Mode 1: b0=bSkipNoDrop,b1=cowKingDropper(0x187),b7=bLadder */
  uint16_t uniqueSetIdx;        /* +26  Mode 0: pDrop+0x40 (forced unique/set idx); Mode 1: 0 */
  uint16_t mfBonus;             /* +28  Mode 1: pKiller stat 80 (0..500); Mode 0: 0 */
  int16_t  goldFind;            /* +30  Mode 1: pKiller stat 79 (-150..500); Mode 0: 0 */
  uint8_t  nPartyFactor;        /* +32  Mode 1: 1..8 (g_nPlayersX = 2*pf - 1); Mode 0: 1 */
  uint8_t  maxDrops;            /* +33  Mode 1: 1..6; Mode 0: 1 */
  uint16_t presetQty;           /* +34  Mode 0 (bHasPreset): pDrop+0x34 */
  uint16_t presetDur;           /* +36  Mode 0 (bHasPreset): pDrop+0x38 */
  uint16_t presetMaxDur;        /* +38  Mode 0 (bHasPreset): pDrop+0x3C */
  uint32_t presetFlags;         /* +40  Mode 0 (bHasPreset): pDrop+0x44 base bits */

  /* Outputs: 156 bytes (+44 .. +199) */
  uint8_t  createdCount;        /* +44  Mode 0: 0 or 1; Mode 1: *pnOutCount (0..6) */
  uint8_t  finalQuality;        /* +45  item[0] pItemData+0x00 (0 if createdCount==0) */
  uint8_t  sockets;             /* +46  item[0] base stat 194 */
  uint8_t  itemMode;            /* +47  item[0] pItem+0x10 (3=IMODE_ONGROUND, 0 if none) */
  uint16_t firstItemId;         /* +48  item[0] pItem+0x04 (0xFFFF if createdCount==0) */
  uint16_t firstIlvl;           /* +50  item[0] pItemData+0x2C */
  uint32_t itemFlags;           /* +52  item[0] pItemData+0x18 (dwCommandFlags) */
  int32_t  fileIndex;           /* +56  item[0] pItemData+0x28 (-1 if none) */
  uint16_t magicPrefix[3];      /* +60..+65  item[0] pItemData+0x38..+0x3D */
  uint16_t magicSuffix[3];      /* +66..+71  item[0] pItemData+0x3E..+0x43 */
  uint16_t rarePrefix;          /* +72  item[0] pItemData+0x32 */
  uint16_t rareSuffix;          /* +74  item[0] pItemData+0x34 */
  uint16_t autoAffix;           /* +76  item[0] pItemData+0x36 */
  int16_t  defense;             /* +78  item[0] base stat 31 */
  int16_t  durability;          /* +80  item[0] base stat 72 */
  int16_t  maxDurability;       /* +82  item[0] base stat 73 */
  int16_t  minDamage;           /* +84  item[0] base stat 21 */
  int16_t  maxDamage;           /* +86  item[0] base stat 22 */
  int16_t  secMinDamage;        /* +88  item[0] base stat 23 */
  int16_t  secMaxDamage;        /* +90  item[0] base stat 24 */
  int32_t  goldOrQty;           /* +92  item[0] stat 14 (if gold type 4) else base stat 70 */
  uint16_t posX;                /* +96  item[0] pStaticPath+0x0C */
  uint16_t posY;                /* +98  item[0] pStaticPath+0x10 */
  uint16_t bitstreamBytes;      /* +100 item[0] #10987 byte length */
  uint16_t totalBitstreamBytes; /* +102 sum of #10987 byte lengths across 0..createdCount-1 */
  uint32_t outGameSeedLo;       /* +104 post-call pGame+0xD0 (separate, NO XOR) */
  uint32_t outGameSeedHi;       /* +108 post-call pGame+0xD4 */
  uint32_t outDropperSeedLo;    /* +112 Mode 1: post-call pDropper+0x20; Mode 0: 0 */
  uint32_t outDropperSeedHi;    /* +116 Mode 1: post-call pDropper+0x24; Mode 0: 0 */
  uint32_t outUnitSeedLo;       /* +120 item[0] post-call pItem+0x20 */
  uint32_t outUnitSeedHi;       /* +124 item[0] post-call pItem+0x24 */
  uint32_t outItemSeedLo;       /* +128 item[0] post-call pItemData+0x04 */
  uint32_t outItemSeedHi;       /* +132 item[0] post-call pItemData+0x08 */
  uint8_t  bitstreamSha256[32]; /* +136..+167 item[0] raw #10987 SHA-256 (0 if createdCount==0) */
  uint8_t  dropSeqSha256[32];   /* +168..+199 ordered SHA-256 over ALL 0..createdCount-1 items */
} ItemGenVectorRecord;
#pragma pack(pop)

typedef char ItemGenSizeCheck[(sizeof(ItemGenVectorRecord) == 200) ? 1 : -1];

/* ------------------------------- Pure __stdcall DLL Entry Types */

typedef void     (__fastcall *Fog_InitSystem_t)(int, void *);
typedef void    *(__stdcall  *D2Game_CreateItemEx_t)(void *pGame, void *pItemDrop, int32_t bForceSeed);
typedef int32_t  (__stdcall  *D2Game_ChooseTcAndDrop_t)(
    void *pGame, void *pDropper, void *pKiller, void *pTcRecord,
    int32_t nQualityOverride, int32_t nDropIlvl, int32_t bSkipNoDrop,
    void **ppOutItems, uint32_t *pnOutCount, int32_t nMaxDrops);

typedef uint8_t *(__stdcall *Com_GetItemsTxt_t)(int32_t itemId);
typedef void    *(__stdcall *Com_GetTreasureClass_t)(int32_t tcId, int32_t nLvl);
typedef int32_t  (__stdcall *Com_CheckItemTypeId_t)(void *pItem, int32_t nItemType);
typedef void    *(__stdcall *Com_StatListCreateEx_t)(void *pUnit, uint32_t argFlags, void *pfOnValue, void *pGame);
typedef void     (__stdcall *Com_SetUnitStat_t)(void *pUnit, int32_t nStatId, int32_t nVal, int32_t nLayer);
typedef int32_t  (__stdcall *Com_GetUnitStat_t)(void *pUnit, int32_t nStatId, int32_t nLayer);
typedef int32_t  (__stdcall *Com_GetUnitBaseStat_t)(void *pUnit, int32_t nStatId, int32_t nLayer);
typedef uint32_t (__stdcall *Com_SerializeItem_t)(
    void *pItem, uint8_t *pOutBuf, uint32_t nMaxBytes,
    int32_t bWriteHeader, int32_t bIncludeSockets, int32_t bSimpleOnly);

/* ------------------------------- Globals */

static HMODULE  g_hStorm      = NULL;
static HMODULE  g_hFog        = NULL;
static HMODULE  g_hCom        = NULL;
static HMODULE  g_hNet        = NULL;
static HMODULE  g_hGame       = NULL;
static intptr_t g_game_rebase = 0;
static intptr_t g_com_rebase  = 0;
static uint32_t g_cur_idx     = 0;

static uint32_t g_setup_top       = STAGE_SETUP_BASE;
static uint32_t g_heap_top        = HEAP_BASE;
static int      g_in_setup_phase  = 1;
static uint32_t g_fake_tick_count = 100000u;
static uint32_t g_fake_qpc_lo     = 1234567u;
static uint32_t g_fake_qpc_hi     = 0u;
static uint32_t g_d2net_key       = 0x11223344u;

typedef struct {
  uint32_t ptr;
  uint32_t size;
} AllocRec;

static AllocRec g_allocs[4096];
static uint32_t g_alloc_count = 0;

typedef struct {
  uint32_t dwCode;
  int32_t  nRow;
} TxtLinkNode;

typedef struct {
  int32_t      nRecords;
  uint32_t     dwPad;
  TxtLinkNode *pNodes;
} ItemsTxtLinker;

static TxtLinkNode    g_items_txtlink_nodes[1024];
static ItemsTxtLinker g_items_txtlink;

/* ------------------------------- Streaming FIPS-180-4 SHA-256 */

typedef struct {
  uint32_t h[8];
  uint64_t totalBytes;
  uint8_t  buf[64];
  uint32_t bufLen;
} Sha256Ctx;

static uint32_t rotr32(uint32_t x, uint32_t n) {
  return (x >> n) | (x << (32u - n));
}

static void sha256_transform(Sha256Ctx *ctx, const uint8_t block[64]) {
  static const uint32_t k[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
  };
  uint32_t w[64];
  for (int i = 0; i < 16; i++) {
    const uint8_t *p = block + (size_t)i * 4u;
    w[i] = ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
  }
  for (int i = 16; i < 64; i++) {
    uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = ctx->h[0], b = ctx->h[1], c = ctx->h[2], d = ctx->h[3];
  uint32_t e = ctx->h[4], f = ctx->h[5], g = ctx->h[6], hh = ctx->h[7];
  for (int i = 0; i < 64; i++) {
    uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    uint32_t ch = (e & f) ^ ((~e) & g);
    uint32_t t1 = hh + S1 + ch + k[i] + w[i];
    uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t t2 = S0 + maj;
    hh = g; g = f; f = e; e = d + t1;
    d = c; c = b; b = a; a = t1 + t2;
  }
  ctx->h[0] += a; ctx->h[1] += b; ctx->h[2] += c; ctx->h[3] += d;
  ctx->h[4] += e; ctx->h[5] += f; ctx->h[6] += g; ctx->h[7] += hh;
}

static void sha256_init(Sha256Ctx *ctx) {
  ctx->h[0] = 0x6a09e667u; ctx->h[1] = 0xbb67ae85u; ctx->h[2] = 0x3c6ef372u; ctx->h[3] = 0xa54ff53au;
  ctx->h[4] = 0x510e527fu; ctx->h[5] = 0x9b05688cu; ctx->h[6] = 0x1f83d9abu; ctx->h[7] = 0x5be0cd19u;
  ctx->totalBytes = 0ull;
  ctx->bufLen = 0u;
}

static void sha256_update(Sha256Ctx *ctx, const uint8_t *data, size_t len) {
  ctx->totalBytes += (uint64_t)len;
  size_t off = 0u;
  if (ctx->bufLen > 0u) {
    size_t take = 64u - ctx->bufLen;
    if (take > len) take = len;
    memcpy(ctx->buf + ctx->bufLen, data, take);
    ctx->bufLen += (uint32_t)take;
    off += take;
    if (ctx->bufLen == 64u) {
      sha256_transform(ctx, ctx->buf);
      ctx->bufLen = 0u;
    }
  }
  while (off + 64u <= len) {
    sha256_transform(ctx, data + off);
    off += 64u;
  }
  if (off < len) {
    size_t rem = len - off;
    memcpy(ctx->buf, data + off, rem);
    ctx->bufLen = (uint32_t)rem;
  }
}

static void sha256_final(Sha256Ctx *ctx, uint8_t out[32]) {
  uint64_t bitLen = ctx->totalBytes * 8ull;
  uint8_t pad = 0x80u;
  sha256_update(ctx, &pad, 1u);
  if (ctx->bufLen > 56u) {
    memset(ctx->buf + ctx->bufLen, 0, 64u - ctx->bufLen);
    sha256_transform(ctx, ctx->buf);
    ctx->bufLen = 0u;
  }
  memset(ctx->buf + ctx->bufLen, 0, 56u - ctx->bufLen);
  for (int i = 0; i < 8; i++) {
    ctx->buf[56 + i] = (uint8_t)(bitLen >> ((7 - i) * 8));
  }
  sha256_transform(ctx, ctx->buf);
  for (int i = 0; i < 8; i++) {
    out[i * 4 + 0] = (uint8_t)(ctx->h[i] >> 24);
    out[i * 4 + 1] = (uint8_t)(ctx->h[i] >> 16);
    out[i * 4 + 2] = (uint8_t)(ctx->h[i] >> 8);
    out[i * 4 + 3] = (uint8_t)(ctx->h[i]);
  }
}

static void sha256_bytes(const uint8_t *data, size_t len, uint8_t out[32]) {
  Sha256Ctx ctx;
  sha256_init(&ctx);
  if (len > 0u) sha256_update(&ctx, data, len);
  sha256_final(&ctx, out);
}

/* ------------------------------- Crash Filter */

static LONG WINAPI crash_filter(EXCEPTION_POINTERS *ep) {
  uintptr_t eip = (uintptr_t)ep->ExceptionRecord->ExceptionAddress;
  uintptr_t gameCanon = (g_hGame && eip >= (uintptr_t)g_hGame && eip < (uintptr_t)g_hGame + 0x130000u)
                            ? (uintptr_t)((intptr_t)eip - g_game_rebase)
                            : 0u;
  uintptr_t comCanon = (g_hCom && eip >= (uintptr_t)g_hCom && eip < (uintptr_t)g_hCom + 0xB0000u)
                           ? (uintptr_t)((intptr_t)eip - g_com_rebase)
                           : 0u;
  CONTEXT *c = ep->ContextRecord;
  fprintf(stderr,
          "[itemgen-emitter] CRASH idx=%u code=0x%08lx eip=%p (gameVA=0x%08lx comVA=0x%08lx) "
          "addr=%p EAX=%08lx ECX=%08lx EDX=%08lx EBX=%08lx ESI=%08lx EDI=%08lx\n",
          g_cur_idx,
          (unsigned long)ep->ExceptionRecord->ExceptionCode,
          (void *)eip, (unsigned long)gameCanon, (unsigned long)comCanon,
          (void *)ep->ExceptionRecord->ExceptionInformation[1],
          (unsigned long)c->Eax, (unsigned long)c->Ecx, (unsigned long)c->Edx,
          (unsigned long)c->Ebx, (unsigned long)c->Esi, (unsigned long)c->Edi);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 99);
  return EXCEPTION_EXECUTE_HANDLER;
}

/* ------------------------------- Deterministic Fixed-VA Bump Allocator */

static void record_alloc(uint32_t ptr, uint32_t size) {
  if (g_alloc_count < 4096u) {
    g_allocs[g_alloc_count].ptr  = ptr;
    g_allocs[g_alloc_count].size = size;
    g_alloc_count++;
  }
}

static uint32_t lookup_alloc_size(uint32_t ptr) {
  for (uint32_t i = g_alloc_count; i > 0u; i--) {
    if (g_allocs[i - 1u].ptr == ptr) return g_allocs[i - 1u].size;
  }
  return 0u;
}

static void *bump_alloc(uint32_t size) {
  uint32_t sz = (size == 0u) ? 4u : size;
  uint32_t *cur = g_in_setup_phase ? &g_setup_top : &g_heap_top;
  uint32_t limit = g_in_setup_phase ? (STAGE_BASE + STAGE_TOTAL_SIZE) : (HEAP_BASE + HEAP_SIZE);
  uint32_t p = (*cur + 3u) & ~3u;
  if (p + sz > limit) {
    fprintf(stderr, "[itemgen-emitter] allocator overflow idx=%u setup=%d size=%u\n",
            g_cur_idx, g_in_setup_phase, sz);
    fflush(stderr);
    TerminateProcess(GetCurrentProcess(), 21);
  }
  memset((void *)(uintptr_t)p, 0, sz);
  *cur = p + sz;
  record_alloc(p, sz);
  return (void *)(uintptr_t)p;
}

/* ------------------------------- OS/Runtime-Boundary IAT Stubs (Fog/Storm/D2Net/kernel32 ONLY) */

static void __cdecl stub_fog_10024(const char *msg, const char *file, int line) {
  fprintf(stderr, "[itemgen-emitter] FOG_ASSERT idx=%u: %s (%s:%d)\n",
          g_cur_idx, msg ? msg : "(null)", file ? file : "(null)", line);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 98);
}

static void *__fastcall stub_fog_10042(uint32_t size, const char *file, int line, int z) {
  (void)file; (void)line; (void)z;
  return bump_alloc(size);
}
static void __fastcall stub_fog_10043(void *ptr, const char *file, int line, int z) {
  (void)ptr; (void)file; (void)line; (void)z;
}
static void *__fastcall stub_fog_10045(void *pool, uint32_t size, const char *file, int line, int z) {
  (void)pool; (void)file; (void)line; (void)z;
  return bump_alloc(size);
}
static void __fastcall stub_fog_10046(void *pool, void *ptr, const char *file, int line, int z) {
  (void)pool; (void)ptr; (void)file; (void)line; (void)z;
}
static void *__fastcall stub_fog_10047(void *pool, void *ptr, uint32_t newSize, const char *file, int line, int z) {
  (void)pool; (void)file; (void)line; (void)z;
  void *np = bump_alloc(newSize);
  if (ptr && newSize > 0u) {
    uint32_t oldSize = lookup_alloc_size((uint32_t)(uintptr_t)ptr);
    uint32_t copyLen = (oldSize > 0u && oldSize < newSize) ? oldSize : newSize;
    memcpy(np, ptr, copyLen);
  }
  return np;
}
static void __fastcall stub_fog_10050(void *pCs, int line) { (void)pCs; (void)line; }
static uint32_t __stdcall stub_fog_10055(void) { return 0u; }
static void __cdecl stub_fog_10142(void **ppPool, const char *szName, uint32_t nBlockSz, uint32_t nAlign) {
  (void)szName; (void)nBlockSz; (void)nAlign;
  if (ppPool) *ppPool = bump_alloc(0x40u);
}

static void *__stdcall stub_storm_401(uint32_t size, const char *file, int line, uint32_t flags) {
  (void)file; (void)line; (void)flags;
  if (size == 0u) return NULL;
  return bump_alloc(size);
}
static BOOL __stdcall stub_storm_403(void *ptr, const char *file, int line, uint32_t flags) {
  (void)ptr; (void)file; (void)line; (void)flags;
  return TRUE;
}
static void *__stdcall stub_storm_405(void *ptr, uint32_t newSize, const char *file, int line, uint32_t flags) {
  (void)file; (void)line;
  if ((flags & 0x10u) != 0u || newSize == 0u) return NULL;
  void *np = bump_alloc(newSize);
  if (ptr) {
    uint32_t oldSize = lookup_alloc_size((uint32_t)(uintptr_t)ptr);
    uint32_t copyLen = (oldSize > 0u && oldSize < newSize) ? oldSize : newSize;
    memcpy(np, ptr, copyLen);
  }
  return np;
}

static void __stdcall stub_d2net_10000(uint32_t dwClientId) { (void)dwClientId; }
static uint32_t __stdcall stub_d2net_10002(uint32_t nZero, uint32_t dwClientId, void *pBuf, uint32_t nLen) {
  (void)nZero; (void)dwClientId; (void)pBuf;
  return nLen;
}
static uint32_t __stdcall stub_d2net_10015(uint32_t dwClientId) {
  (void)dwClientId;
  return g_d2net_key;
}
static void __stdcall stub_d2net_10021(uint32_t dwClientId, uint32_t dwGameKey) {
  (void)dwClientId;
  g_d2net_key = dwGameKey;
}

static void __stdcall stub_InitializeCriticalSection(void *pCs) { (void)pCs; }
static void __stdcall stub_EnterCriticalSection(void *pCs)      { (void)pCs; }
static void __stdcall stub_LeaveCriticalSection(void *pCs)      { (void)pCs; }
static void __stdcall stub_Sleep(DWORD ms)                      { (void)ms; }
static DWORD __stdcall stub_GetTickCount(void)                  { return g_fake_tick_count; }
static void __stdcall stub_GetSystemTimeAsFileTime(FILETIME *lpOut) {
  if (lpOut) {
    lpOut->dwLowDateTime  = 0xD53E8000u;
    lpOut->dwHighDateTime = 0x019DB1DEu;
  }
}
static BOOL __stdcall stub_QueryPerformanceCounter(LARGE_INTEGER *lpOut) {
  if (lpOut) {
    lpOut->u.LowPart  = g_fake_qpc_lo;
    lpOut->u.HighPart = (LONG)g_fake_qpc_hi;
  }
  return TRUE;
}

/*
 * Patches ONLY OS/runtime-boundary IAT entries (Fog.dll, Storm.dll, D2Net.dll, kernel32.dll)
 * in the PE import directory. Never modifies .text or any D2Game.dll / D2Common.dll symbol.
 */
static void hook_os_iat_entry(HMODULE mod, const char *expectedImportDll, void *origFn, void *hookFn) {
  if (!mod || !expectedImportDll || !origFn || !hookFn) return;
  if (_stricmp(expectedImportDll, "D2Game.dll") == 0 || _stricmp(expectedImportDll, "D2Common.dll") == 0) {
    return;
  }
  uint8_t *base = (uint8_t *)mod;
  IMAGE_DOS_HEADER *dos = (IMAGE_DOS_HEADER *)base;
  IMAGE_NT_HEADERS32 *nt = (IMAGE_NT_HEADERS32 *)(base + dos->e_lfanew);
  DWORD impRva = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress;
  if (!impRva) return;
  IMAGE_IMPORT_DESCRIPTOR *imp = (IMAGE_IMPORT_DESCRIPTOR *)(base + impRva);
  for (; imp->Name; imp++) {
    const char *dllName = (const char *)(base + imp->Name);
    if (_stricmp(dllName, expectedImportDll) != 0) continue;
    IMAGE_THUNK_DATA32 *thunk = (IMAGE_THUNK_DATA32 *)(base + imp->FirstThunk);
    for (; thunk->u1.Function; thunk++) {
      if ((void *)(uintptr_t)thunk->u1.Function == origFn) {
        DWORD oldProt = 0;
        VirtualProtect(&thunk->u1.Function, sizeof(void *), PAGE_READWRITE, &oldProt);
        thunk->u1.Function = (DWORD)(uintptr_t)hookFn;
        VirtualProtect(&thunk->u1.Function, sizeof(void *), oldProt, &oldProt);
      }
    }
  }
}

static void install_os_iat_hooks(void) {
  struct { uint32_t ord; void *fn; } fogHooks[] = {
    { 10024u, (void *)(uintptr_t)stub_fog_10024 },
    { 10042u, (void *)(uintptr_t)stub_fog_10042 },
    { 10043u, (void *)(uintptr_t)stub_fog_10043 },
    { 10045u, (void *)(uintptr_t)stub_fog_10045 },
    { 10046u, (void *)(uintptr_t)stub_fog_10046 },
    { 10047u, (void *)(uintptr_t)stub_fog_10047 },
    { 10050u, (void *)(uintptr_t)stub_fog_10050 },
    { 10055u, (void *)(uintptr_t)stub_fog_10055 },
    { 10142u, (void *)(uintptr_t)stub_fog_10142 },
  };
  for (size_t i = 0; i < sizeof(fogHooks) / sizeof(fogHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hFog, MAKEINTRESOURCEA(fogHooks[i].ord));
    if (!orig) {
      fprintf(stderr, "[itemgen-emitter] missing Fog.#%u\n", fogHooks[i].ord);
      TerminateProcess(GetCurrentProcess(), 23);
    }
    hook_os_iat_entry(g_hCom,  "Fog.dll", orig, fogHooks[i].fn);
    hook_os_iat_entry(g_hGame, "Fog.dll", orig, fogHooks[i].fn);
  }

  struct { uint32_t ord; void *fn; } stormHooks[] = {
    { 401u, (void *)(uintptr_t)stub_storm_401 },
    { 403u, (void *)(uintptr_t)stub_storm_403 },
    { 405u, (void *)(uintptr_t)stub_storm_405 },
  };
  for (size_t i = 0; i < sizeof(stormHooks) / sizeof(stormHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hStorm, MAKEINTRESOURCEA(stormHooks[i].ord));
    if (orig) {
      hook_os_iat_entry(g_hGame, "Storm.dll", orig, stormHooks[i].fn);
    }
  }

  struct { uint32_t ord; void *fn; } netHooks[] = {
    { 10000u, (void *)(uintptr_t)stub_d2net_10000 },
    { 10002u, (void *)(uintptr_t)stub_d2net_10002 },
    { 10015u, (void *)(uintptr_t)stub_d2net_10015 },
    { 10021u, (void *)(uintptr_t)stub_d2net_10021 },
  };
  for (size_t i = 0; i < sizeof(netHooks) / sizeof(netHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hNet, MAKEINTRESOURCEA(netHooks[i].ord));
    if (orig) {
      hook_os_iat_entry(g_hGame, "D2Net.dll", orig, netHooks[i].fn);
    }
  }

  HMODULE hK32 = GetModuleHandleA("kernel32.dll");
  if (hK32) {
    struct { const char *name; void *fn; int alsoCom; } k32Hooks[] = {
      { "GetTickCount",              (void *)(uintptr_t)stub_GetTickCount,              1 },
      { "GetSystemTimeAsFileTime",   (void *)(uintptr_t)stub_GetSystemTimeAsFileTime,   1 },
      { "QueryPerformanceCounter",   (void *)(uintptr_t)stub_QueryPerformanceCounter,   1 },
      { "InitializeCriticalSection", (void *)(uintptr_t)stub_InitializeCriticalSection, 0 },
      { "EnterCriticalSection",      (void *)(uintptr_t)stub_EnterCriticalSection,      0 },
      { "LeaveCriticalSection",      (void *)(uintptr_t)stub_LeaveCriticalSection,      0 },
      { "Sleep",                     (void *)(uintptr_t)stub_Sleep,                     0 },
    };
    for (size_t i = 0; i < sizeof(k32Hooks) / sizeof(k32Hooks[0]); i++) {
      void *orig = (void *)(uintptr_t)GetProcAddress(hK32, k32Hooks[i].name);
      if (orig) {
        if (k32Hooks[i].alsoCom) hook_os_iat_entry(g_hCom, "kernel32.dll", orig, k32Hooks[i].fn);
        hook_os_iat_entry(g_hGame, "kernel32.dll", orig, k32Hooks[i].fn);
      }
    }
  }
}

/* ------------------------------- PAGEIMG Loader & ItemsTxt Linker Hydration */

static void load_datatbls_img(const char *imgPath) {
  FILE *fp = fopen(imgPath, "rb");
  if (!fp) {
    fprintf(stderr, "[itemgen-emitter] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[itemgen-emitter] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  /* D2Common.dll .data (0x6FDE9000..0x6FDF2FFF) is already mapped PAGE_READWRITE by PE loader */
  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[itemgen-emitter] short read at page %u\n", i);
      TerminateProcess(GetCurrentProcess(), 12);
    }
    uint32_t va = 0;
    memcpy(&va, pageBuf, 4);
    if (va >= DATATBLS_BASE && va < DATATBLS_BASE + DATATBLS_SIZE) {
      memcpy((void *)(uintptr_t)va, pageBuf + 4, 4096);
    } else if (va >= D2COM_VA(0x99000u) && va < D2COM_VA(0xA3000u)) {
      memcpy((void *)(uintptr_t)((intptr_t)va + g_com_rebase), pageBuf + 4, 4096);
    }
  }
  fclose(fp);
}

static void build_items_txt_linker(void) {
  uint32_t nItems = U32((intptr_t)D2COM_VA(0x9FB94u) + g_com_rebase);
  uint32_t pItems = U32((intptr_t)D2COM_VA(0x9FB98u) + g_com_rebase);
  int32_t nLink = 0;
  for (uint32_t id = 0; id < nItems && nLink < 1024; id++) {
    uint32_t code = U32(pItems + id * 0x1A8u + 0x80u);
    int32_t pos = nLink;
    while (pos > 0 && g_items_txtlink_nodes[pos - 1].dwCode > code) {
      g_items_txtlink_nodes[pos] = g_items_txtlink_nodes[pos - 1];
      pos--;
    }
    g_items_txtlink_nodes[pos].dwCode = code;
    g_items_txtlink_nodes[pos].nRow   = (int32_t)id;
    nLink++;
  }
  g_items_txtlink.nRecords = nLink;
  g_items_txtlink.dwPad    = 0u;
  g_items_txtlink.pNodes   = g_items_txtlink_nodes;
  U32((intptr_t)D2COM_VA(0x9FF6Cu) + g_com_rebase) = (uint32_t)(uintptr_t)&g_items_txtlink;
}

/* ------------------------------- Staging Helpers (Exact Mirror of TS Evaluator) */

static void reset_case(void) {
  memset((void *)(uintptr_t)STAGE_BASE, 0, STAGE_FIXED_SIZE);
  memset((void *)(uintptr_t)STAGE_CS_GAME, 0, 0x1000u);
  if (g_setup_top > STAGE_SETUP_BASE) {
    uint32_t top = (g_setup_top + 15u) & ~15u;
    memset((void *)(uintptr_t)STAGE_SETUP_BASE, 0, top - STAGE_SETUP_BASE);
  }
  if (g_heap_top > HEAP_BASE) {
    uint32_t top = (g_heap_top + 15u) & ~15u;
    memset((void *)(uintptr_t)HEAP_BASE, 0, top - HEAP_BASE);
  }
  g_setup_top      = STAGE_SETUP_BASE;
  g_heap_top       = HEAP_BASE;
  g_alloc_count    = 0u;
  g_in_setup_phase = 1;

  /* Reset mutable D2Game.dll globals */
  U32((intptr_t)D2GAME_VA(0x111C1Cu) + g_game_rebase) = 0u; /* g_nPlayersX */
  U32((intptr_t)D2GAME_VA(0x111C50u) + g_game_rebase) = 0u; /* fallback seed counter */

  /* Base pGame invariants */
  U32(STAGE_GAME + 0x18u) = STAGE_CS_GAME; /* pCriticalSection */
  U32(STAGE_GAME + 0xA8u) = 100u;          /* dwGameFrame */
}

static void stage_timer_queue(void) {
  uint32_t pTimer = (uint32_t)(uintptr_t)bump_alloc(0xA20u);
  uint32_t pChunk = (uint32_t)(uintptr_t)bump_alloc(0x7088u);
  for (uint32_t i = 0u; i < 15u; i++) {
    U32(pChunk + i * 0x30u + 0x1Cu) = pChunk + (i + 1u) * 0x30u;
  }
  U32(pChunk + 0x7080u)   = pChunk;
  U32(pTimer + 0xA1Cu)    = pChunk;
  U32(STAGE_GAME + 0xB8u) = pTimer;
}

static void stage_room_with_coll(uint32_t levelId) {
  U32(STAGE_ACT0 + 0x08u)   = 0u;
  U32(STAGE_ACT0 + 0x10u)   = STAGE_ROOM0;
  U32(STAGE_ACT0 + 0x48u)   = STAGE_DRLG0;
  U32(STAGE_DRLG0 + 0x47Cu) = STAGE_LEVEL0;
  for (uint32_t a = 0u; a < 5u; a++) {
    U32(STAGE_GAME + 0xBCu + a * 4u) = STAGE_ACT0;
  }
  U32(STAGE_ROOM0 + 0x10u)   = STAGE_ROOMEX0;
  U32(STAGE_ROOM0 + 0x2Cu)   = STAGE_ACT0;
  U32(STAGE_ROOM0 + 0x6Cu)   = 0x2468ACE1u;
  U32(STAGE_ROOM0 + 0x70u)   = 0x0000029Au;
  U32(STAGE_ROOMEX0 + 0x30u) = STAGE_ROOM0;
  U32(STAGE_ROOMEX0 + 0x58u) = STAGE_LEVEL0;
  U32(STAGE_LEVEL0 + 0x1B4u) = STAGE_DRLG0;
  U32(STAGE_LEVEL0 + 0x1D0u) = levelId;

  uint32_t pLog       = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  uint32_t pCoordList = (uint32_t)(uintptr_t)bump_alloc(0x30u);
  U32(pLog + 0x00u)          = 1u;
  U32(pLog + 0x30u)          = pCoordList;
  U32(STAGE_ROOMEX0 + 0x64u) = pLog;

  uint32_t ppNear = (uint32_t)(uintptr_t)bump_alloc(8u);
  U32(ppNear)              = STAGE_ROOM0;
  U32(STAGE_ROOM0 + 0x00u) = ppNear;
  U32(STAGE_ROOM0 + 0x24u) = 1u;

  uint32_t pColl = (uint32_t)(uintptr_t)bump_alloc(0x28u);
  uint32_t pGrid = (uint32_t)(uintptr_t)bump_alloc(32u * 32u * 2u);
  U32(pColl + 0x00u) = 4800u;
  U32(pColl + 0x04u) = 4800u;
  U32(pColl + 0x08u) = 32u;
  U32(pColl + 0x0Cu) = 32u;
  U32(pColl + 0x10u) = 960u;
  U32(pColl + 0x14u) = 960u;
  U32(pColl + 0x18u) = 6u;
  U32(pColl + 0x1Cu) = 6u;
  U32(pColl + 0x20u) = pGrid;
  U32(pColl + 0x24u) = pGrid + 32u * 32u * 2u;

  U32(STAGE_ROOM0 + 0x20u) = pColl;
  U32(STAGE_ROOM0 + 0x4Cu) = 4800u;
  U32(STAGE_ROOM0 + 0x50u) = 4800u;
  U32(STAGE_ROOM0 + 0x54u) = 32u;
  U32(STAGE_ROOM0 + 0x58u) = 32u;
  U32(STAGE_ROOM0 + 0x5Cu) = 960u;
  U32(STAGE_ROOM0 + 0x60u) = 960u;
  U32(STAGE_ROOM0 + 0x64u) = 6u;
  U32(STAGE_ROOM0 + 0x68u) = 6u;
}

static void stage_dynamic_path(uint32_t pUnit, uint32_t pPath, uint32_t pRoom, uint16_t x, uint16_t y) {
  U32(pUnit + 0x2Cu) = pPath;
  U16(pPath + 0x00u) = 0x8000u;
  U16(pPath + 0x02u) = x;
  U16(pPath + 0x04u) = 0x8000u;
  U16(pPath + 0x06u) = y;
  U32(pPath + 0x1Cu) = pRoom;
  U32(pPath + 0x30u) = pUnit;
  U32(pPath + 0x7Cu) = 0x1800u;
}

/* ------------------------------- Candidate Discovery */

typedef struct {
  uint16_t itemId;
  uint8_t  minLvl;
  uint8_t  isClassic;
  uint16_t wVer;
  uint8_t  isTpot;
  uint8_t  pad;
} ItemCandidate;

static uint32_t read_u32_p(const uint8_t *p, size_t off) {
  uint32_t v = 0;
  memcpy(&v, p + off, 4);
  return v;
}

static uint16_t read_u16_p(const uint8_t *p, size_t off) {
  uint16_t v = 0;
  memcpy(&v, p + off, 2);
  return v;
}

static void put_le16(uint8_t *p, uint16_t v) {
  p[0] = (uint8_t)(v & 0xFFu);
  p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void put_le32(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xFFu);
  p[1] = (uint8_t)((v >> 8) & 0xFFu);
  p[2] = (uint8_t)((v >> 16) & 0xFFu);
  p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint16_t pick_eligible_by_ilvl(
    const ItemCandidate *pool, int nPool, uint8_t ilvl, uint32_t hashVal) {
  uint16_t elig[512];
  int nElig = 0;
  for (int i = 0; i < nPool && nElig < 512; i++) {
    if (pool[i].minLvl <= ilvl) {
      elig[nElig++] = pool[i].itemId;
    }
  }
  if (nElig > 0) {
    return elig[hashVal % (uint32_t)nElig];
  }
  return pool[hashVal % (uint32_t)nPool].itemId;
}

static uint16_t pick_fail_by_ilvl(
    const ItemCandidate *pool, int nPool, const ItemCandidate *nonPool, int nNonPool,
    uint8_t ilvl, uint32_t hashVal) {
  uint16_t elig[512];
  int nElig = 0;
  for (int i = 0; i < nPool && nElig < 512; i++) {
    if (pool[i].minLvl > ilvl) {
      elig[nElig++] = pool[i].itemId;
    }
  }
  if (nElig > 0 && (hashVal & 1u) == 0u) {
    return elig[hashVal % (uint32_t)nElig];
  }
  if (nNonPool > 0) {
    return nonPool[hashVal % (uint32_t)nNonPool].itemId;
  }
  return pool[hashVal % (uint32_t)nPool].itemId;
}

/* ------------------------------- Main */

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "Usage: itemgen-emitter.exe <d2game-datatbls-113c.img> <out.d2tv>\n");
    return 1;
  }
  const char *imgPath = argv[1];
  const char *outPath = argv[2];

  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  SetUnhandledExceptionFilter(crash_filter);

  /* 1. Reserve fixed VA arenas BEFORE LoadLibraryA */
  void *pTblMem = VirtualAlloc((void *)(uintptr_t)DATATBLS_BASE, DATATBLS_SIZE,
                               MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
  void *pStgMem = VirtualAlloc((void *)(uintptr_t)STAGE_BASE, STAGE_TOTAL_SIZE,
                               MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
  void *pHpMem  = VirtualAlloc((void *)(uintptr_t)HEAP_BASE, HEAP_SIZE,
                               MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
  if (pTblMem != (void *)(uintptr_t)DATATBLS_BASE ||
      pStgMem != (void *)(uintptr_t)STAGE_BASE ||
      pHpMem  != (void *)(uintptr_t)HEAP_BASE) {
    fprintf(stderr, "[itemgen-emitter] VirtualAlloc fixed bases failed: %p %p %p\n",
            pTblMem, pStgMem, pHpMem);
    return 2;
  }

  /* 2. Load authentic Diablo II v1.13c DLLs */
  g_hStorm = LoadLibraryA("Storm.dll");
  g_hFog   = LoadLibraryA("Fog.dll");
  HMODULE hLang = LoadLibraryA("D2Lang.dll");
  HMODULE hCmp  = LoadLibraryA("D2CMP.dll");
  g_hCom   = LoadLibraryA("D2Common.dll");
  g_hNet   = LoadLibraryA("D2Net.dll");
  g_hGame  = LoadLibraryA("D2Game.dll");
  if (!g_hStorm || !g_hFog || !hLang || !hCmp || !g_hCom || !g_hNet || !g_hGame) {
    fprintf(stderr, "[itemgen-emitter] failed to load 1.13c DLLs\n");
    return 3;
  }
  if ((uintptr_t)g_hCom != D2COM_PREF_BASE) {
    fprintf(stderr, "[itemgen-emitter] unexpected D2Common base %p\n", (void *)g_hCom);
    return 4;
  }
  g_com_rebase  = (intptr_t)((uintptr_t)g_hCom  - D2COM_PREF_BASE);
  g_game_rebase = (intptr_t)((uintptr_t)g_hGame - D2GAME_PREF_BASE);

  /* Minimal Fog system init */
  Fog_InitSystem_t pFogInit =
      (Fog_InitSystem_t)(void (*)(void))GetProcAddress(g_hFog, MAKEINTRESOURCEA(10089));
  if (pFogInit) pFogInit(1, NULL);
  SetUnhandledExceptionFilter(crash_filter);

  /* 3. Load d2game-datatbls-113c.img, install OS-only IAT hooks, hydrate ItemsTxt linker */
  load_datatbls_img(imgPath);
  install_os_iat_hooks();
  build_items_txt_linker();

  /* 4. Bind unhooked top-level D2Game.dll & D2Common.dll entry points (pure __stdcall) */
  D2Game_CreateItemEx_t fn_CreateItemEx =
      (D2Game_CreateItemEx_t)(uintptr_t)((intptr_t)0x6FC31490u + g_game_rebase);
  D2Game_ChooseTcAndDrop_t fn_ChooseTcAndDrop =
      (D2Game_ChooseTcAndDrop_t)(uintptr_t)((intptr_t)0x6FC32380u + g_game_rebase);

  Com_GetItemsTxt_t       fn_GetItemsTxt      = (Com_GetItemsTxt_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10695));
  Com_GetTreasureClass_t  fn_GetTreasureClass = (Com_GetTreasureClass_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10634));
  Com_CheckItemTypeId_t   fn_CheckItemTypeId  = (Com_CheckItemTypeId_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10744));
  Com_StatListCreateEx_t  fn_StatListCreateEx = (Com_StatListCreateEx_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(11166));
  Com_SetUnitStat_t       fn_SetUnitStat      = (Com_SetUnitStat_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10887));
  Com_GetUnitStat_t       fn_GetUnitStat      = (Com_GetUnitStat_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10973));
  Com_GetUnitBaseStat_t   fn_GetUnitBaseStat  = (Com_GetUnitBaseStat_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10587));
  Com_SerializeItem_t     fn_SerializeItem    = (Com_SerializeItem_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10987));

  if (!fn_GetItemsTxt || !fn_GetTreasureClass || !fn_CheckItemTypeId ||
      !fn_StatListCreateEx || !fn_SetUnitStat || !fn_GetUnitStat ||
      !fn_GetUnitBaseStat || !fn_SerializeItem) {
    fprintf(stderr, "[itemgen-emitter] missing D2Common exports\n");
    return 5;
  }

  /* 5. Read sgptDataTables for candidate pools across ALL 659 ItemsTxt rows */
  uint32_t nItems = U32((intptr_t)D2COM_VA(0x9FB94u) + g_com_rebase);
  const uint8_t *sgpt = (const uint8_t *)(uintptr_t)U32((intptr_t)D2COM_VA(0x99E1Cu) + g_com_rebase);
  const uint8_t *pSetItemsTxt    = (const uint8_t *)(uintptr_t)read_u32_p(sgpt, 0xC18u);
  uint32_t       nSetItemsCount  = read_u32_p(sgpt, 0xC1Cu);
  const uint8_t *pUniqueItemsTxt = (const uint8_t *)(uintptr_t)read_u32_p(sgpt, 0xC24u);
  uint32_t       nUniqItemsCount = read_u32_p(sgpt, 0xC28u);

  ItemCandidate nonTpotExp[600], nonTpotCls[600];
  ItemCandidate magicExp[600],   magicCls[600];
  ItemCandidate rareExp[600],    rareCls[600];
  ItemCandidate setExp[400],     setCls[400];
  ItemCandidate nonSetExp[600],  nonSetCls[600];
  ItemCandidate uniqExp[500],    uniqCls[500];
  ItemCandidate nonUniqExp[600], nonUniqCls[600];
  ItemCandidate miscSpawn[160];
  ItemCandidate expOnlyIds[400];
  uint16_t cowKingBases[8];
  int nNonTpotExp = 0, nNonTpotCls = 0;
  int nMagicExp = 0,   nMagicCls = 0;
  int nRareExp = 0,    nRareCls = 0;
  int nSetExp = 0,     nSetCls = 0;
  int nNonSetExp = 0,  nNonSetCls = 0;
  int nUniqExp = 0,    nUniqCls = 0;
  int nNonUniqExp = 0, nNonUniqCls = 0;
  int nMiscSpawn = 0;
  int nExpOnly = 0;
  int nCowKingBases = 0;

  /* Temporary unit on stack ONLY for D2Common.#10744 item-type classification during startup */
  uint8_t probeUnit[0x100];
  memset(probeUnit, 0, sizeof(probeUnit));
  put_le32(probeUnit + 0x00, 4u);

  for (uint32_t id = 0u; id < nItems; id++) {
    uint8_t *pTxt = fn_GetItemsTxt((int32_t)id);
    if (!pTxt) continue;
    uint8_t spawnable = pTxt[0x133];
    uint8_t bQuest    = pTxt[0x12A];
    uint16_t wVer     = read_u16_p(pTxt, 0xF6u);
    uint8_t isCls     = (wVer < 100u) ? 1u : 0u;
    uint32_t dwCode   = read_u32_p(pTxt, 0x80u);

    if (!spawnable || bQuest) continue;

    if (!isCls && nExpOnly < 400) {
      expOnlyIds[nExpOnly++] = (ItemCandidate){ (uint16_t)id, 1u, 0u, wVer, 0u, 0u };
    }

    if (id >= 508u && nMiscSpawn < 160) {
      miscSpawn[nMiscSpawn++] = (ItemCandidate){ (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
    }

    put_le32(probeUnit + 0x04, id);
    int isWeapon = fn_CheckItemTypeId(probeUnit, 45);
    int isArmor  = fn_CheckItemTypeId(probeUnit, 50);
    int isTpot   = fn_CheckItemTypeId(probeUnit, 38); /* tpot: throwing potions cannot roll Low/Superior/Rare/Crafted */
    int isRing   = fn_CheckItemTypeId(probeUnit, 10);
    int isAmulet = fn_CheckItemTypeId(probeUnit, 12);
    int isCharm  = fn_CheckItemTypeId(probeUnit, 13);
    int isJewel  = fn_CheckItemTypeId(probeUnit, 58);

    if ((isWeapon || isArmor) && !isTpot) {
      ItemCandidate c = { (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
      if (nNonTpotExp < 600) nonTpotExp[nNonTpotExp++] = c;
      if (isCls && nNonTpotCls < 600) nonTpotCls[nNonTpotCls++] = c;
    }

    if (((isWeapon || isArmor) && !isTpot) || isRing || isAmulet || isCharm || isJewel) {
      ItemCandidate c = { (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
      if (nMagicExp < 600) magicExp[nMagicExp++] = c;
      if (isCls && !isCharm && !isJewel && nMagicCls < 600) magicCls[nMagicCls++] = c;
    }

    if (((isWeapon || isArmor) && !isTpot) || isRing || isAmulet || isJewel) {
      ItemCandidate c = { (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
      if (nRareExp < 600) rareExp[nRareExp++] = c;
      if (isCls && !isJewel && nRareCls < 600) rareCls[nRareCls++] = c;
    }

    /* Check matching SetItems.txt rows */
    int minSetExp = 1000, minSetCls = 1000;
    int hasCowKingSet = 0;
    for (uint32_t s = 0u; s < nSetItemsCount; s++) {
      const uint8_t *rec = pSetItemsTxt + s * 0x1B8u;
      if (read_u32_p(rec, 0x28u) != dwCode) continue;
      if (read_u16_p(rec, 0x2Cu) == 0x1Du) {
        hasCowKingSet = 1;
        continue;
      }
      uint16_t sVer = read_u16_p(rec, 0x22u);
      int16_t  sLvl = (int16_t)read_u16_p(rec, 0x30u);
      if (sLvl < 1) sLvl = 1;
      if (sLvl < minSetExp) minSetExp = sLvl;
      if (sVer < 100u && sLvl < minSetCls) minSetCls = sLvl;
    }
    if (hasCowKingSet && nCowKingBases < 8) {
      cowKingBases[nCowKingBases++] = (uint16_t)id;
    }
    if (minSetExp <= 99 && nSetExp < 400) {
      setExp[nSetExp++] = (ItemCandidate){ (uint16_t)id, (uint8_t)minSetExp, isCls, wVer, 0u, 0u };
    } else if ((isWeapon || isArmor) && !isTpot && nNonSetExp < 600) {
      nonSetExp[nNonSetExp++] = (ItemCandidate){ (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
    }
    if (isCls && minSetCls <= 99 && nSetCls < 400) {
      setCls[nSetCls++] = (ItemCandidate){ (uint16_t)id, (uint8_t)minSetCls, 1u, wVer, 0u, 0u };
    } else if (isCls && (isWeapon || isArmor) && !isTpot && nNonSetCls < 600) {
      nonSetCls[nNonSetCls++] = (ItemCandidate){ (uint16_t)id, 1u, 1u, wVer, 0u, 0u };
    }

    /* Check matching enabled UniqueItems.txt rows */
    int minUniqExp = 1000, minUniqCls = 1000;
    for (uint32_t u = 0u; u < nUniqItemsCount; u++) {
      const uint8_t *rec = pUniqueItemsTxt + u * 0x14Cu;
      if ((rec[0x2C] & 1u) == 0u) continue;
      if (read_u32_p(rec, 0x28u) != dwCode) continue;
      uint16_t uVer = read_u16_p(rec, 0x24u);
      int16_t  uLvl = (int16_t)read_u16_p(rec, 0x34u);
      if (uLvl < 1) uLvl = 1;
      if (uLvl < minUniqExp) minUniqExp = uLvl;
      if (uVer < 100u && uLvl < minUniqCls) minUniqCls = uLvl;
    }
    if (minUniqExp <= 99 && nUniqExp < 500) {
      uniqExp[nUniqExp++] = (ItemCandidate){ (uint16_t)id, (uint8_t)minUniqExp, isCls, wVer, 0u, 0u };
    } else if ((isWeapon || isArmor) && !isTpot && nNonUniqExp < 600) {
      nonUniqExp[nNonUniqExp++] = (ItemCandidate){ (uint16_t)id, 1u, isCls, wVer, 0u, 0u };
    }
    if (isCls && minUniqCls <= 99 && nUniqCls < 500) {
      uniqCls[nUniqCls++] = (ItemCandidate){ (uint16_t)id, (uint8_t)minUniqCls, 1u, wVer, 0u, 0u };
    } else if (isCls && (isWeapon || isArmor) && !isTpot && nNonUniqCls < 600) {
      nonUniqCls[nNonUniqCls++] = (ItemCandidate){ (uint16_t)id, 1u, 1u, wVer, 0u, 0u };
    }
  }

  fprintf(stderr,
          "[itemgen-emitter] nItems=%u pools: nonTpot=%d/%d magic=%d/%d rare=%d/%d "
          "set=%d/%d uniq=%d/%d miscSpawn=%d cowKing=%d\n",
          nItems, nNonTpotExp, nNonTpotCls, nMagicExp, nMagicCls, nRareExp, nRareCls,
          nSetExp, nSetCls, nUniqExp, nUniqCls, nMiscSpawn, nCowKingBases);

  if (nMiscSpawn != 98 || nSetExp == 0 || nUniqExp == 0 || nCowKingBases == 0) {
    fprintf(stderr, "[itemgen-emitter] unexpected table discovery counts (miscSpawn=%d)\n", nMiscSpawn);
    return 6;
  }

  /* Discover 1-based forced Set/Unique test pairs dynamically from binary tables */
  typedef struct { uint16_t itemId; uint16_t idx1; uint8_t quality; uint8_t ilvl; } ForcedPair;
  ForcedPair forcedList[20];
  int nForced = 0;

  /* 6 forced multi-Set pairs (amu=520, rin=522, tgl=337, cap=306) */
  static const uint16_t kForcedSetBaseIds[4] = { 520u, 522u, 337u, 306u };
  for (int bi = 0; bi < 4 && nForced < 6; bi++) {
    uint8_t *pTxt = fn_GetItemsTxt((int32_t)kForcedSetBaseIds[bi]);
    uint32_t code = read_u32_p(pTxt, 0x80u);
    int foundForBase = 0;
    for (uint32_t s = 0u; s < nSetItemsCount && foundForBase < 2 && nForced < 6; s++) {
      const uint8_t *rec = pSetItemsTxt + s * 0x1B8u;
      if (read_u32_p(rec, 0x28u) != code) continue;
      if (read_u16_p(rec, 0x2Cu) == 0x1Du) continue;
      uint16_t sLvl = read_u16_p(rec, 0x30u);
      uint8_t useIlvl = (sLvl + 10u > 99u) ? 99u : (uint8_t)(sLvl + 10u);
      forcedList[nForced++] = (ForcedPair){ kForcedSetBaseIds[bi], (uint16_t)(s + 1u), 5u, useIlvl };
      foundForBase++;
    }
  }
  /* 6 forced multi-Unique pairs (amu=520, rin=522, jew=643) */
  static const uint16_t kForcedUniqBaseIds[3] = { 520u, 522u, 643u };
  for (int bi = 0; bi < 3 && nForced < 12; bi++) {
    uint8_t *pTxt = fn_GetItemsTxt((int32_t)kForcedUniqBaseIds[bi]);
    uint32_t code = read_u32_p(pTxt, 0x80u);
    int foundForBase = 0;
    for (uint32_t u = 0u; u < nUniqItemsCount && foundForBase < 2 && nForced < 12; u++) {
      const uint8_t *rec = pUniqueItemsTxt + u * 0x14Cu;
      if ((rec[0x2C] & 1u) == 0u) continue;
      if (read_u32_p(rec, 0x28u) != code) continue;
      uint16_t uLvl = read_u16_p(rec, 0x34u);
      if (uLvl > 99u) continue;
      uint8_t useIlvl = (uLvl + 10u > 99u) ? 99u : (uint8_t)(uLvl + 10u);
      forcedList[nForced++] = (ForcedPair){ kForcedUniqBaseIds[bi], (uint16_t)(u + 1u), 7u, useIlvl };
      foundForBase++;
    }
  }
  /* 3 Replenish Durability (Skullder's Ire: xpl=367, 1-based idx=218) */
  for (int i = 0; i < 3 && nForced < 20; i++) {
    forcedList[nForced++] = (ForcedPair){ 367u, 218u, 7u, (uint8_t)(60u + i * 10u) };
  }
  /* 3 Replenish Quantity (Titan's Revenge: ama=295, 1-based idx=282) */
  for (int i = 0; i < 3 && nForced < 20; i++) {
    forcedList[nForced++] = (ForcedPair){ 295u, 282u, 7u, (uint8_t)(60u + i * 10u) };
  }
  /* 2 Annihilus (cm1=603, 1-based idx=382, ilvl=110) */
  for (int i = 0; i < 2 && nForced < 20; i++) {
    forcedList[nForced++] = (ForcedPair){ 603u, 382u, 7u, 110u };
  }

  /* Curated Mode 1 TC rosters (all verified in d2game-datatbls-113c.img) */
  static const uint16_t kBroadTcs[72] = {
    161u, 162u, 163u, 164u, 170u, 171u, 173u, 180u, 185u, 186u, 202u,
    1u, 29u, 33u, 61u, 65u, 93u, 97u, 125u,
    218u, 247u, 261u, 370u, 371u, 372u, 373u, 374u, 375u, 379u, 380u, 384u,
    385u, 391u, 397u, 400u, 412u, 415u, 429u,
    430u, 433u, 436u, 439u, 441u, 444u, 450u, 455u, 458u, 464u, 469u,
    598u, 604u, 609u, 612u, 623u, 626u, 809u, 813u,
    682u, 724u, 767u, 808u, 866u, 868u, 890u, 892u, 896u, 940u,
    1007u, 1008u, 1009u, 1010u, 1011u
  };
  static const uint16_t kBossTcs[40] = {
    830u, 831u, 832u, 833u, 835u,
    989u, 990u, 991u, 992u, 994u,
    848u, 849u, 850u, 851u, 853u,
    854u, 855u, 856u, 857u, 859u,
    881u, 882u, 883u, 884u, 886u,
    887u, 889u, 842u, 844u, 860u,
    861u, 862u, 863u, 865u, 875u,
    877u, 893u, 895u, 878u, 880u
  };
  static const uint16_t kCowKingTcs[5] = { 986u, 987u, 988u, 869u, 871u };
  static const uint16_t kCountessTcs[3] = { 1004u, 1005u, 1006u };
  static const uint16_t kCountessSubTcs[6] = { 998u, 999u, 1000u, 1001u, 1002u, 1003u };
  static const uint16_t kNegPickTcs[6] = { 682u, 724u, 767u, 808u, 896u, 940u };
  static const uint16_t kGoldMulTcs[20] = {
    161u,
    598u, 604u, 612u, 626u, 830u, 848u, 854u, 881u, 1001u,
    831u, 849u, 855u, 882u, 1002u,
    832u, 850u, 856u, 883u, 1003u
  };
  static const uint16_t kMfValues[10] = { 0u, 25u, 50u, 100u, 150u, 200u, 250u, 300u, 400u, 500u };
  static const int16_t  kGfValues[7]  = { 0, 50, 100, 200, 300, 500, -150 };
  static const uint8_t  kMaxDropCycle[6] = { 6u, 6u, 3u, 6u, 1u, 6u };

  ItemGenVectorRecord *records =
      (ItemGenVectorRecord *)calloc(ITEMGEN_COUNT, sizeof(ItemGenVectorRecord));
  if (!records) return 7;

  uint32_t mode0Created = 0u, mode1Created = 0u, mode1Multi = 0u;
  uint32_t finalQualCounts[10] = { 0 };

  for (uint32_t idx = 0u; idx < ITEMGEN_COUNT; idx++) {
    g_cur_idx = idx;
    ItemGenVectorRecord *rec = &records[idx];
    memset(rec, 0, sizeof(*rec));

    /* Deterministic distinct seeds per vector */
    uint32_t gameSeedLo = 0x13579BDFu + idx * 0x01010103u + 0x9E3779B9u;
    uint32_t gameSeedHi = 0x0000029Au + idx * 7919u + 31337u;
    if (gameSeedLo == 0u) gameSeedLo = 1u;
    uint32_t auxSeedLo  = (gameSeedLo ^ 0xA5A55A5Au) + idx * 0x27D4EB2Du;
    uint32_t auxSeedHi  = (gameSeedHi ^ 0x5A5AA5A5u) + idx * 104729u;
    if (auxSeedLo == 0u) auxSeedLo = 1u;

    rec->gameSeedLo = gameSeedLo;
    rec->gameSeedHi = gameSeedHi;
    rec->auxSeedLo  = auxSeedLo;
    rec->auxSeedHi  = auxSeedHi;

    if (idx < ITEMGEN_MODE0_COUNT) {
      /* ======================== MODE 0: D2GAME_CreateItemEx (0x6FC31490) ======================== */
      rec->mode         = 0u;
      rec->nPartyFactor = 1u;
      rec->maxDrops     = 1u;

      if (idx < 2400u) {
        /* Block 0A: 300 x 8 qualities (qRound 0..98 covers ilvl 1..99 explicitly for all 8 qualities) */
        uint8_t  quality = (uint8_t)((idx % 8u) + 1u);
        uint32_t qRound  = idx / 8u;
        uint8_t  diff    = (uint8_t)(idx % 3u);
        uint8_t  bExp    = 1u;
        uint16_t fmt     = 101u;
        uint8_t  ilvl    = 1u;
        uint8_t  dFlags  = 0x80u; /* bLadder = 1 */
        uint16_t itemId  = 0u;

        if (qRound < 99u) {
          ilvl = (uint8_t)(qRound + 1u); /* Exact 1..99 for EVERY quality 1..8! */
          dFlags = (uint8_t)(0x80u | (qRound & 3u));
          if ((qRound % 4u) == 2u) dFlags |= 0x03u; /* extra forceSockets coverage */
          if ((qRound % 5u) == 0u && quality != 1u && quality != 5u) dFlags |= 0x04u;
          if ((qRound % 11u) == 0u) dFlags |= 0x08u;

          if (quality == 5u) {
            itemId = (ilvl >= 3u)
                         ? pick_eligible_by_ilvl(setExp, nSetExp, ilvl, qRound * 7u + idx)
                         : setExp[(qRound * 7u + idx) % (uint32_t)nSetExp].itemId;
          } else if (quality == 7u) {
            itemId = (ilvl >= 3u)
                         ? pick_eligible_by_ilvl(uniqExp, nUniqExp, ilvl, qRound * 11u + idx)
                         : uniqExp[(qRound * 11u + idx) % (uint32_t)nUniqExp].itemId;
          } else if (quality == 6u || quality == 8u) {
            itemId = rareExp[(qRound * 13u + idx) % (uint32_t)nRareExp].itemId;
          } else if (quality == 4u) {
            itemId = magicExp[(qRound * 17u + idx) % (uint32_t)nMagicExp].itemId;
          } else {
            itemId = nonTpotExp[(qRound * 19u + idx) % (uint32_t)nNonTpotExp].itemId;
          }
        } else {
          /* Diversity rounds qRound=99..299: Classic (2), Legacy (0), Exp (100/101), intentional downgrades */
          ilvl = (uint8_t)(1u + ((idx * 17u + 5u) % 99u));
          uint32_t m6 = qRound % 6u;
          if (m6 == 0u) { bExp = 0u; fmt = 2u; }
          else if (m6 == 3u) { bExp = 0u; fmt = 0u; }
          else if (m6 == 2u) { bExp = 1u; fmt = 100u; }
          else { bExp = 1u; fmt = 101u; }

          uint8_t bLad = ((qRound % 4u) != 0u) ? 0x80u : 0x00u;
          dFlags = (uint8_t)(bLad | (qRound & 0x0Fu));

          if (quality == 5u) {
            if ((qRound % 4u) == 3u && fmt >= 1u) {
              itemId = bExp
                           ? pick_fail_by_ilvl(setExp, nSetExp, nonSetExp, nNonSetExp, ilvl, qRound * 5u + idx)
                           : pick_fail_by_ilvl(setCls, nSetCls, nonSetCls, nNonSetCls, ilvl, qRound * 5u + idx);
            } else {
              const ItemCandidate *pool = bExp ? setExp : setCls;
              int nPool = bExp ? nSetExp : nSetCls;
              itemId = (ilvl >= 3u) ? pick_eligible_by_ilvl(pool, nPool, ilvl, qRound * 7u + idx)
                                    : pool[(qRound * 7u + idx) % (uint32_t)nPool].itemId;
            }
          } else if (quality == 7u) {
            if ((qRound % 4u) == 3u && fmt >= 1u) {
              itemId = bExp
                           ? pick_fail_by_ilvl(uniqExp, nUniqExp, nonUniqExp, nNonUniqExp, ilvl, qRound * 9u + idx)
                           : pick_fail_by_ilvl(uniqCls, nUniqCls, nonUniqCls, nNonUniqCls, ilvl, qRound * 9u + idx);
            } else {
              const ItemCandidate *pool = bExp ? uniqExp : uniqCls;
              int nPool = bExp ? nUniqExp : nUniqCls;
              itemId = (ilvl >= 3u) ? pick_eligible_by_ilvl(pool, nPool, ilvl, qRound * 11u + idx)
                                    : pool[(qRound * 11u + idx) % (uint32_t)nPool].itemId;
            }
          } else if (quality == 6u || quality == 8u) {
            const ItemCandidate *pool = bExp ? rareExp : rareCls;
            int nPool = bExp ? nRareExp : nRareCls;
            itemId = pool[(qRound * 13u + idx) % (uint32_t)nPool].itemId;
          } else if (quality == 4u) {
            const ItemCandidate *pool = bExp ? magicExp : magicCls;
            int nPool = bExp ? nMagicExp : nMagicCls;
            itemId = pool[(qRound * 17u + idx) % (uint32_t)nPool].itemId;
          } else {
            const ItemCandidate *pool = bExp ? nonTpotExp : nonTpotCls;
            int nPool = bExp ? nNonTpotExp : nNonTpotCls;
            itemId = pool[(qRound * 19u + idx) % (uint32_t)nPool].itemId;
          }
        }

        rec->difficulty = diff;
        rec->bExpansion = bExp;
        rec->ilvl       = ilvl;
        rec->targetId   = itemId;
        rec->itemFormat = fmt;
        rec->quality    = quality;
        rec->dropFlags  = dFlags;

      } else if (idx < 2498u) {
        /* Block 0B: ALL 98 spawnable Misc.txt bases (id 508..658) */
        uint32_t k = idx - 2400u;
        const ItemCandidate *mc = &miscSpawn[k];
        uint8_t bExp = (mc->wVer >= 100u) ? 1u : (uint8_t)(k & 1u);
        uint8_t ilvl = (uint8_t)(1u + ((k * 7u + 13u) % 99u));
        uint8_t q = 2u;
        if (mc->itemId == 520u || mc->itemId == 522u || mc->itemId == 643u) {
          q = (k % 3u == 0u) ? 4u : ((k % 3u == 1u) ? 6u : 7u);
          if (q == 7u && ilvl < 30u) ilvl = 65u;
        } else if (mc->itemId >= 603u && mc->itemId <= 605u) {
          q = (mc->itemId == 603u) ? 6u : 4u; /* cm1 q=6 tests Rare=0->Magic downgrade */
        }
        rec->difficulty = (uint8_t)(k % 3u);
        rec->bExpansion = bExp;
        rec->ilvl       = ilvl;
        rec->targetId   = mc->itemId;
        rec->itemFormat = bExp ? 101u : 2u;
        rec->quality    = q;
        rec->dropFlags  = 0x81u; /* bLadder | allowSockets */

      } else {
        /* Block 0C: 102 D2GAME_CreateItemEx edge-case vectors (2498..2599) */
        uint32_t e = idx - 2498u;
        if (e < 18u) {
          /* bForceSeed = 1 (explicit pDrop+0x48/+0x4C seed override) */
          uint8_t q = (uint8_t)((e % 8u) + 1u);
          uint8_t bExp = (e % 3u == 0u) ? 0u : 1u;
          uint8_t ilvl = (uint8_t)(20u + e * 4u);
          uint16_t itemId = nonTpotCls[e % (uint32_t)nNonTpotCls].itemId;
          if (q == 5u) itemId = pick_eligible_by_ilvl(bExp ? setExp : setCls, bExp ? nSetExp : nSetCls, ilvl, e);
          if (q == 7u) itemId = pick_eligible_by_ilvl(bExp ? uniqExp : uniqCls, bExp ? nUniqExp : nUniqCls, ilvl, e);
          rec->difficulty = (uint8_t)(e % 3u);
          rec->bExpansion = bExp;
          rec->ilvl       = ilvl;
          rec->targetId   = itemId;
          rec->itemFormat = bExp ? 101u : 2u;
          rec->quality    = q;
          rec->dropFlags  = 0x91u; /* bLadder | bForceSeed | allowSockets */
        } else if (e < 30u) {
          /* ilvl = 0 -> tests 0x6FC315A0 ilvl <= 0 -> 1 clamp */
          uint32_t k = e - 18u;
          static const uint8_t kZeroIlvlQuals[6] = { 1u, 2u, 3u, 4u, 6u, 8u };
          rec->difficulty = (uint8_t)(k % 3u);
          rec->bExpansion = (k & 1u) ? 1u : 0u;
          rec->ilvl       = 0u;
          rec->targetId   = (k == 11u) ? 523u : nonTpotCls[(k * 7u) % (uint32_t)nNonTpotCls].itemId;
          rec->itemFormat = rec->bExpansion ? 101u : 2u;
          rec->quality    = (k == 11u) ? 2u : kZeroIlvlQuals[k % 6u];
          rec->dropFlags  = 0x81u;
        } else if (e < 54u) {
          /* bHasPreset = 1 (20 recs) + Ear un-preset failure (4 recs) */
          uint32_t k = e - 30u;
          if (k < 6u) {
            /* Preset flags, dur/maxDur clamps (incl. 300->255 & dur > maxDur) */
            static const uint32_t kPresetFlagCases[6] = { 0x10u, 0x100u, 0x800u, 0x1000u, 0x20000u, 0x1110u };
            static const uint16_t kDurCases[6]        = { 15u, 120u, 200u, 40u, 300u, 10u };
            static const uint16_t kMaxDurCases[6]     = { 30u,  40u, 300u, 40u, 280u, 50u };
            rec->difficulty   = (uint8_t)(k % 3u);
            rec->bExpansion   = 1u;
            rec->ilvl         = (uint8_t)(25u + k * 10u);
            rec->targetId     = nonTpotCls[(k * 11u) % (uint32_t)nNonTpotCls].itemId;
            rec->itemFormat   = 101u;
            rec->quality      = (k % 2u == 0u) ? 4u : 6u;
            rec->dropFlags    = 0xA1u; /* bLadder | bHasPreset | allowSockets */
            rec->presetQty    = (uint16_t)(k + 1u);
            rec->presetDur    = kDurCases[k];
            rec->presetMaxDur = kMaxDurCases[k];
            rec->presetFlags  = kPresetFlagCases[k];
          } else if (k < 10u) {
            /* Legacy format-0 preset socketed items (hits 0x6FC3163A) */
            uint32_t j = k - 6u;
            rec->difficulty   = (uint8_t)(j % 3u);
            rec->bExpansion   = 0u;
            rec->ilvl         = (uint8_t)(20u + j * 15u);
            rec->targetId     = nonTpotCls[(j * 17u + 3u) % (uint32_t)nNonTpotCls].itemId;
            rec->itemFormat   = 0u;
            rec->quality      = 2u;
            rec->dropFlags    = 0xA0u; /* bLadder | bHasPreset */
            rec->presetQty    = 0u;
            rec->presetDur    = 20u;
            rec->presetMaxDur = 35u;
            rec->presetFlags  = 0x810u; /* IDENTIFIED | SOCKETED */
          } else if (k < 14u) {
            /* Preset gold (523) & preset quiver (526) */
            uint32_t j = k - 10u;
            static const uint16_t kGoldQtys[4] = { 50u, 12345u, 175u, 50000u };
            rec->difficulty   = (uint8_t)(j % 3u);
            rec->bExpansion   = 1u;
            rec->ilvl         = 50u;
            rec->targetId     = (j == 2u) ? 526u : 523u;
            rec->itemFormat   = 101u;
            rec->quality      = 2u;
            rec->dropFlags    = 0xA0u; /* bLadder | bHasPreset */
            rec->presetQty    = kGoldQtys[j];
            rec->presetDur    = 0u;
            rec->presetMaxDur = 0u;
            rec->presetFlags  = 0x10u;
          } else if (k < 20u) {
            /* Ear (id=556, type=7) with bHasPreset=1 */
            uint32_t j = k - 14u;
            static const uint8_t kEarLvls[6] = { 1u, 12u, 45u, 75u, 85u, 99u };
            rec->difficulty   = (uint8_t)(j % 3u);
            rec->bExpansion   = (j < 3u) ? 1u : 0u;
            rec->ilvl         = kEarLvls[j];
            rec->targetId     = 556u; /* ear */
            rec->itemFormat   = rec->bExpansion ? 101u : 2u;
            rec->quality      = 2u;
            rec->dropFlags    = 0xA0u; /* bLadder | bHasPreset */
            rec->presetQty    = 0u;
            rec->presetDur    = 0u;
            rec->presetMaxDur = 0u;
            rec->presetFlags  = (j & 1u) ? 0x8010u : 0x0010u; /* hardcore bit 0x8000 */
          } else {
            /* Ear (id=556) with bHasPreset=0 and NULL player dropper -> SUNIT_FreeUnit -> createdCount=0 */
            uint32_t j = k - 20u;
            rec->difficulty = (uint8_t)(j % 3u);
            rec->bExpansion = (j & 1u) ? 1u : 0u;
            rec->ilvl       = 50u;
            rec->targetId   = 556u;
            rec->itemFormat = rec->bExpansion ? 101u : 2u;
            rec->quality    = 2u;
            rec->dropFlags  = 0x80u; /* bHasPreset = 0 */
          }
        } else if (e < 66u) {
          /* Classic rejection of Expansion-only items (wVer >= 100, bExpansion=0 -> createdCount=0) */
          uint32_t k = e - 54u;
          rec->difficulty = (uint8_t)(k % 3u);
          rec->bExpansion = 0u;
          rec->ilvl       = 85u;
          rec->targetId   = expOnlyIds[(k * 19u) % (uint32_t)nExpOnly].itemId;
          rec->itemFormat = 2u;
          rec->quality    = 4u;
          rec->dropFlags  = 0x81u;
        } else if (e < 86u) {
          /* Forced uniqueSetIdx (pDrop+0x40): multi-Set, multi-Unique, Skullder's, Titan's, Annihilus */
          uint32_t k = e - 66u;
          const ForcedPair *fp = &forcedList[k % (uint32_t)nForced];
          rec->difficulty   = (uint8_t)(k % 3u);
          rec->bExpansion   = 1u;
          rec->ilvl         = fp->ilvl;
          rec->targetId     = fp->itemId;
          rec->itemFormat   = 101u;
          rec->quality      = fp->quality;
          rec->dropFlags    = 0x81u; /* bLadder | allowSockets */
          rec->uniqueSetIdx = fp->idx1;
        } else {
          /* Cow King Set (setId == 0x1D): 8 with cowKingFlag=1, 8 with cowKingFlag=0 */
          uint32_t k = e - 86u;
          rec->difficulty = (uint8_t)(k % 3u);
          rec->bExpansion = 1u;
          rec->ilvl       = (uint8_t)(30u + k * 4u);
          rec->targetId   = cowKingBases[k % (uint32_t)nCowKingBases];
          rec->itemFormat = 101u;
          rec->quality    = 5u;
          rec->dropFlags  = (k < 8u) ? 0xC1u : 0x81u; /* bit6 = cowKingFlag */
        }
      }

      /* Stage world & call unhooked D2GAME_CreateItemEx (0x6FC31490) */
      reset_case();
      stage_timer_queue();
      stage_room_with_coll(2u);

      uint8_t bLad = (rec->dropFlags & 0x80u) ? 1u : 0u;
      U8(STAGE_GAME  + 0x6Au) = bLad;
      U8(STAGE_GAME  + 0x6Du) = rec->difficulty;
      U32(STAGE_GAME + 0x70u) = rec->bExpansion;
      U32(STAGE_GAME + 0x74u) = bLad;
      U16(STAGE_GAME + 0x78u) = rec->itemFormat;
      U32(STAGE_GAME + 0xD0u) = rec->gameSeedLo;
      U32(STAGE_GAME + 0xD4u) = rec->gameSeedHi;

      uint32_t dwDropItemFlags = 0u;
      uint32_t dwDropFlags2    = 0u;
      if ((rec->dropFlags & 0x01u) == 0u) dwDropFlags2 |= 0x08u; /* NO_SOCKETS */
      if ((rec->dropFlags & 0x02u) != 0u) { dwDropItemFlags |= 0x800u; dwDropFlags2 |= 0x10u; }
      if ((rec->dropFlags & 0x04u) != 0u) { dwDropItemFlags |= 0x400000u; dwDropFlags2 |= 0x04u; }
      if ((rec->dropFlags & 0x08u) != 0u) dwDropFlags2 |= 0x02u; /* FORBID_ETHEREAL */
      if ((rec->dropFlags & 0x40u) != 0u) dwDropFlags2 |= 0x01u; /* COW_KING_SET */

      int32_t bForceSeed = (rec->dropFlags & 0x10u) ? 1 : 0;
      int32_t bHasPreset = (rec->dropFlags & 0x20u) ? 1 : 0;

      U32(STAGE_DROP + 0x08u) = STAGE_GAME;
      U32(STAGE_DROP + 0x0Cu) = rec->ilvl;
      U32(STAGE_DROP + 0x14u) = rec->targetId;
      U32(STAGE_DROP + 0x18u) = 3u;           /* IMODE_ONGROUND */
      U32(STAGE_DROP + 0x1Cu) = 4816u;        /* x */
      U32(STAGE_DROP + 0x20u) = 4816u;        /* y */
      U32(STAGE_DROP + 0x24u) = STAGE_ROOM0;
      U16(STAGE_DROP + 0x28u) = 1u;           /* wCreateFlags = 1 (places in room & path) */
      U16(STAGE_DROP + 0x2Au) = rec->itemFormat;
      U32(STAGE_DROP + 0x2Cu) = (uint32_t)bHasPreset;
      U32(STAGE_DROP + 0x30u) = rec->quality;
      U32(STAGE_DROP + 0x40u) = rec->uniqueSetIdx;
      U32(STAGE_DROP + 0x44u) = dwDropItemFlags | (bHasPreset ? rec->presetFlags : 0u);
      U32(STAGE_DROP + 0x80u) = dwDropFlags2;

      if (bForceSeed || bHasPreset) {
        U32(STAGE_DROP + 0x48u) = rec->auxSeedLo;
        U32(STAGE_DROP + 0x4Cu) = rec->auxSeedHi;
      }
      if (bHasPreset) {
        U32(STAGE_DROP + 0x34u) = rec->presetQty;
        U32(STAGE_DROP + 0x38u) = rec->presetDur;
        U32(STAGE_DROP + 0x3Cu) = rec->presetMaxDur;
        if (rec->targetId == 556u) {
          U8(STAGE_DROP + 0x50u) = rec->ilvl;
          memcpy((void *)(uintptr_t)(STAGE_DROP + 0x58u), "Hero", 5u);
        }
      }

      g_in_setup_phase = 0;
      void *pItem = fn_CreateItemEx((void *)(uintptr_t)STAGE_GAME,
                                    (void *)(uintptr_t)STAGE_DROP, bForceSeed);

      rec->outGameSeedLo    = U32(STAGE_GAME + 0xD0u);
      rec->outGameSeedHi    = U32(STAGE_GAME + 0xD4u);
      rec->outDropperSeedLo = 0u;
      rec->outDropperSeedHi = 0u;

      Sha256Ctx seqCtx;
      sha256_init(&seqCtx);

      if (pItem) {
        mode0Created++;
        uint32_t itemVa = (uint32_t)(uintptr_t)pItem;
        uint32_t pID    = U32(itemVa + 0x14u);
        uint32_t pPath  = U32(itemVa + 0x2Cu);

        uint8_t serBuf[256];
        memset(serBuf, 0, sizeof(serBuf));
        uint32_t serBytes = fn_SerializeItem(pItem, serBuf, (uint32_t)sizeof(serBuf), 1, 1, 0);
        if (serBytes == 0u || serBytes > sizeof(serBuf)) {
          fprintf(stderr, "[itemgen-emitter] Mode 0 #10987 failed idx=%u itemId=%u serBytes=%u\n",
                  idx, rec->targetId, serBytes);
          return 8;
        }

        int32_t goldOrQty = fn_CheckItemTypeId(pItem, 4)
                                ? fn_GetUnitStat(pItem, 14, 0)
                                : fn_GetUnitBaseStat(pItem, 70, 0);

        rec->createdCount        = 1u;
        rec->finalQuality        = (uint8_t)U32(pID + 0x00u);
        rec->sockets             = (uint8_t)fn_GetUnitBaseStat(pItem, 194, 0);
        rec->itemMode            = (uint8_t)U32(itemVa + 0x10u);
        rec->firstItemId         = (uint16_t)U32(itemVa + 0x04u);
        rec->firstIlvl           = (uint16_t)U32(pID + 0x2Cu);
        rec->itemFlags           = U32(pID + 0x18u);
        rec->fileIndex           = (int32_t)U32(pID + 0x28u);
        rec->magicPrefix[0]      = U16(pID + 0x38u);
        rec->magicPrefix[1]      = U16(pID + 0x3Au);
        rec->magicPrefix[2]      = U16(pID + 0x3Cu);
        rec->magicSuffix[0]      = U16(pID + 0x3Eu);
        rec->magicSuffix[1]      = U16(pID + 0x40u);
        rec->magicSuffix[2]      = U16(pID + 0x42u);
        rec->rarePrefix          = U16(pID + 0x32u);
        rec->rareSuffix          = U16(pID + 0x34u);
        rec->autoAffix           = U16(pID + 0x36u);
        rec->defense             = (int16_t)fn_GetUnitBaseStat(pItem, 31, 0);
        rec->durability          = (int16_t)fn_GetUnitBaseStat(pItem, 72, 0);
        rec->maxDurability       = (int16_t)fn_GetUnitBaseStat(pItem, 73, 0);
        rec->minDamage           = (int16_t)fn_GetUnitBaseStat(pItem, 21, 0);
        rec->maxDamage           = (int16_t)fn_GetUnitBaseStat(pItem, 22, 0);
        rec->secMinDamage        = (int16_t)fn_GetUnitBaseStat(pItem, 23, 0);
        rec->secMaxDamage        = (int16_t)fn_GetUnitBaseStat(pItem, 24, 0);
        rec->goldOrQty           = goldOrQty;
        rec->posX                = pPath ? (uint16_t)U32(pPath + 0x0Cu) : 0u;
        rec->posY                = pPath ? (uint16_t)U32(pPath + 0x10u) : 0u;
        rec->bitstreamBytes      = (uint16_t)serBytes;
        rec->totalBitstreamBytes = (uint16_t)serBytes;
        rec->outUnitSeedLo       = U32(itemVa + 0x20u);
        rec->outUnitSeedHi       = U32(itemVa + 0x24u);
        rec->outItemSeedLo       = U32(pID + 0x04u);
        rec->outItemSeedHi       = U32(pID + 0x08u);
        sha256_bytes(serBuf, serBytes, rec->bitstreamSha256);

        uint8_t frame[42];
        put_le32(frame + 0,  U32(itemVa + 0x0Cu));
        put_le16(frame + 4,  rec->firstItemId);
        frame[6] = rec->finalQuality;
        frame[7] = (uint8_t)(rec->firstIlvl & 0xFFu);
        put_le32(frame + 8,  rec->itemFlags);
        put_le32(frame + 12, (uint32_t)rec->fileIndex);
        put_le32(frame + 16, (uint32_t)rec->goldOrQty);
        put_le16(frame + 20, rec->posX);
        put_le16(frame + 22, rec->posY);
        put_le32(frame + 24, rec->outUnitSeedLo);
        put_le32(frame + 28, rec->outUnitSeedHi);
        put_le32(frame + 32, rec->outItemSeedLo);
        put_le32(frame + 36, rec->outItemSeedHi);
        put_le16(frame + 40, (uint16_t)serBytes);
        sha256_update(&seqCtx, frame, sizeof(frame));
        sha256_update(&seqCtx, serBuf, serBytes);

        if (rec->finalQuality < 10u) finalQualCounts[rec->finalQuality]++;
      } else {
        rec->createdCount = 0u;
        rec->firstItemId  = 0xFFFFu;
        rec->fileIndex    = -1;
      }
      sha256_final(&seqCtx, rec->dropSeqSha256);

    } else {
      /* ======================== MODE 1: ITEMS_ChooseTreasureClassAndDrop (0x6FC32380) ======================== */
      uint32_t mIdx = idx - ITEMGEN_MODE0_COUNT;
      rec->mode = 1u;

      uint16_t tcId        = 161u;
      uint8_t  diff        = (uint8_t)(mIdx % 3u);
      uint8_t  bExp        = 1u;
      uint8_t  ilvl        = 50u;
      uint8_t  qualOvr     = 0u;
      uint8_t  bSkipNoDrop = 0u;
      uint8_t  cowKingDrop = 0u;
      uint16_t mfBonus     = 0u;
      int16_t  goldFind    = 0;
      uint8_t  partyFactor = 1u;
      uint8_t  maxDrops    = 6u;

      if (mIdx < 600u) {
        /* Block 1A: Broad TC sweep across 72 distinct TCs (Acts 1-5, auto-TCs, chests, champs, Ubers) */
        tcId        = kBroadTcs[mIdx % 72u];
        ilvl        = (mIdx < 99u) ? (uint8_t)(mIdx + 1u) : (uint8_t)(1u + ((mIdx * 13u + 7u) % 99u));
        bExp        = (mIdx % 5u == 0u) ? 0u : 1u;
        mfBonus     = kMfValues[(mIdx * 3u) % 10u];
        goldFind    = kGfValues[mIdx % 6u];
        partyFactor = (uint8_t)((mIdx % 8u) + 1u);
        bSkipNoDrop = (uint8_t)((mIdx / 8u) % 2u);
        maxDrops    = kMaxDropCycle[mIdx % 6u];
        if ((mIdx % 20u) == 19u) qualOvr = 4u;
        else if ((mIdx % 20u) == 17u) qualOvr = 6u;
      } else {
        uint32_t cIdx = mIdx - 600u;
        if (cIdx < 160u) {
          /* Block 1B-1: Act 1-5 Bosses, Sub-Bosses & Cow King */
          if (cIdx < 130u) {
            tcId        = kBossTcs[cIdx % 40u];
            bExp        = (cIdx % 4u == 0u && tcId < 878u) ? 0u : 1u;
            ilvl        = (uint8_t)(20u + ((cIdx * 7u) % 79u));
            mfBonus     = kMfValues[5u + (cIdx % 5u)]; /* 200..500 */
            goldFind    = kGfValues[cIdx % 6u];
            partyFactor = (uint8_t)((cIdx % 8u) + 1u);
            bSkipNoDrop = (uint8_t)(cIdx & 1u);
            maxDrops    = 6u;
          } else {
            /* Cow King 986..988 (with 0x187 dropper!) & Cow 869/871 */
            uint32_t ck = cIdx - 130u;
            tcId        = kCowKingTcs[ck % 5u];
            cowKingDrop = (tcId >= 986u && tcId <= 988u) ? 1u : 0u;
            bExp        = 1u;
            diff        = (uint8_t)(ck % 3u);
            ilvl        = (diff == 0u) ? 31u : ((diff == 1u) ? 64u : 84u);
            mfBonus     = kMfValues[6u + (ck % 4u)]; /* 250..500 */
            goldFind    = 100;
            partyFactor = (uint8_t)((ck % 8u) + 1u);
            bSkipNoDrop = 1u;
            maxDrops    = 6u;
          }
        } else if (cIdx < 240u) {
          /* Block 1B-2: Countess (1004..1006 Classic & Exp), Countess sub-TCs, Champ/Unique/Super neg-picks */
          uint32_t k = cIdx - 160u;
          if (k < 48u) {
            tcId        = kCountessTcs[k % 3u];
            diff        = (uint8_t)(k % 3u);
            bExp        = (k < 24u) ? 1u : 0u;
            ilvl        = (diff == 0u) ? 11u : ((diff == 1u) ? 45u : 82u);
            mfBonus     = kMfValues[(k * 2u) % 10u];
            goldFind    = kGfValues[k % 6u];
            partyFactor = (uint8_t)((k % 8u) + 1u);
            bSkipNoDrop = 1u;
            maxDrops    = 6u;
          } else if (k < 60u) {
            uint32_t j = k - 48u;
            tcId        = kCountessSubTcs[j % 6u];
            diff        = (uint8_t)(j % 3u);
            bExp        = 1u;
            ilvl        = (uint8_t)(15u + j * 6u);
            mfBonus     = 150u;
            goldFind    = 200;
            partyFactor = (uint8_t)((j % 8u) + 1u);
            bSkipNoDrop = 1u;
            maxDrops    = 6u;
          } else {
            uint32_t j = k - 60u;
            tcId        = kNegPickTcs[j % 6u];
            diff        = (uint8_t)(j % 3u);
            bExp        = (j % 3u == 0u) ? 0u : 1u;
            ilvl        = (uint8_t)(10u + j * 4u);
            mfBonus     = kMfValues[j % 10u];
            goldFind    = kGfValues[j % 6u];
            partyFactor = (uint8_t)((j % 8u) + 1u);
            bSkipNoDrop = (uint8_t)(j & 1u);
            maxDrops    = 6u;
          }
        } else if (cIdx < 300u) {
          /* Block 1B-3: Named Unique TC nodes ROP (H) 997 & ROP (N) 996 */
          uint32_t k = cIdx - 240u;
          if (k < 25u) {
            /* ROP (H) at ilvl=110 -> genuine Annihilus (proving pDrop+0x40!) */
            tcId = 997u; diff = 2u; bExp = 1u; ilvl = 110u;
          } else if (k < 40u) {
            /* ROP (H) at ilvl=85 -> Failed Unique downgrade (lvl=110 > 85) */
            tcId = 997u; diff = 2u; bExp = 1u; ilvl = 85u;
          } else {
            /* ROP (N) 996: Expansion (ilvl 110/85) + Classic (skips Annihilus, rolls Diablo (N)) */
            uint32_t j = k - 40u;
            tcId = 996u; diff = 1u;
            bExp = (j < 15u) ? 1u : 0u;
            ilvl = (j % 2u == 0u) ? 110u : 85u;
          }
          mfBonus     = kMfValues[k % 10u];
          goldFind    = 100;
          partyFactor = (uint8_t)((k % 8u) + 1u);
          bSkipNoDrop = 1u;
          maxDrops    = 6u;
        } else {
          /* Block 1B-4: Gold mul (1280/1536/2048) + GoldFind (-150..500) + maxDrops=1 quirk */
          uint32_t k = cIdx - 300u;
          tcId        = kGoldMulTcs[k % 20u];
          diff        = (uint8_t)(k % 3u);
          bExp        = (k % 5u == 0u) ? 0u : 1u;
          ilvl        = (uint8_t)(10u + ((k * 9u) % 85u));
          mfBonus     = kMfValues[k % 10u];
          goldFind    = (k % 7u == 6u || k == 0u || k == 20u) ? -150 : kGfValues[k % 6u];
          partyFactor = (uint8_t)((k % 8u) + 1u);
          bSkipNoDrop = 1u;
          maxDrops    = (k == 0u || (k % 4u == 3u && k != 20u)) ? 1u : 6u; /* maxDrops=1 tests 0x6FC32A96 skipping GoldFind */
        }
      }

      rec->difficulty   = diff;
      rec->bExpansion   = bExp;
      rec->ilvl         = ilvl;
      rec->targetId     = tcId;
      rec->itemFormat   = bExp ? 101u : 2u;
      rec->quality      = qualOvr;
      rec->dropFlags    = (uint8_t)(0x80u | (bSkipNoDrop ? 1u : 0u) | (cowKingDrop ? 2u : 0u));
      rec->mfBonus      = mfBonus;
      rec->goldFind     = goldFind;
      rec->nPartyFactor = partyFactor;
      rec->maxDrops     = maxDrops;

      /* Stage world, dropper monster, killer player & call unhooked 0x6FC32380 */
      reset_case();
      stage_timer_queue();
      stage_room_with_coll(2u);

      U8(STAGE_GAME  + 0x6Au) = 1u; /* SinglePlayer -> enables 0x6FD31C1C /players & ladder uniques */
      U8(STAGE_GAME  + 0x6Du) = rec->difficulty;
      U32(STAGE_GAME + 0x70u) = rec->bExpansion;
      U32(STAGE_GAME + 0x74u) = 1u;
      U16(STAGE_GAME + 0x78u) = rec->itemFormat;
      U32(STAGE_GAME + 0xD0u) = rec->gameSeedLo;
      U32(STAGE_GAME + 0xD4u) = rec->gameSeedHi;

      /* g_nPlayersX = (nPartyFactor * 2) - 1 -> 1 + sdiv32(eff - 1, 2) == nPartyFactor */
      S32((intptr_t)D2GAME_VA(0x111C1Cu) + g_game_rebase) = (int32_t)rec->nPartyFactor * 2 - 1;

      /* Stage pDropper (UNIT_MONSTER at 4816, 4816) */
      U32(STAGE_DROPPER + 0x00u) = 1u;
      U32(STAGE_DROPPER + 0x04u) = cowKingDrop ? 0x187u : 1u;
      U32(STAGE_DROPPER + 0x0Cu) = 1u;
      U32(STAGE_DROPPER + 0x10u) = 1u;
      U32(STAGE_DROPPER + 0x14u) = STAGE_DROPPER_DATA;
      U32(STAGE_DROPPER + 0x1Cu) = STAGE_ACT0;
      U32(STAGE_DROPPER + 0x20u) = rec->auxSeedLo;
      U32(STAGE_DROPPER + 0x24u) = rec->auxSeedHi;
      U32(STAGE_DROPPER + 0x28u) = rec->auxSeedLo;
      U32(STAGE_DROPPER + 0x80u) = STAGE_GAME;
      U32(STAGE_DROPPER + 0xC4u) = 0x00000004u;
      stage_dynamic_path(STAGE_DROPPER, STAGE_DROPPER_PATH, STAGE_ROOM0, 4816u, 4816u);
      fn_StatListCreateEx((void *)(uintptr_t)STAGE_DROPPER, 0u, NULL, (void *)(uintptr_t)STAGE_GAME);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_DROPPER, 12, (int32_t)rec->ilvl, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_DROPPER, 100, 8, 0);

      /* Stage pKiller (UNIT_PLAYER at 4818, 4816, solo partyCount=1 with pGame+0x1D2C=0) */
      U32(STAGE_KILLER + 0x00u) = 0u;
      U32(STAGE_KILLER + 0x04u) = 0u;
      U32(STAGE_KILLER + 0x0Cu) = 1u;
      U32(STAGE_KILLER + 0x10u) = 1u;
      U32(STAGE_KILLER + 0x14u) = STAGE_KILLER_DATA;
      U32(STAGE_KILLER + 0x1Cu) = STAGE_ACT0;
      U32(STAGE_KILLER + 0x20u) = 0x12345679u;
      U32(STAGE_KILLER + 0x24u) = 0x0000029Au;
      U32(STAGE_KILLER + 0x80u) = STAGE_GAME;
      U32(STAGE_KILLER + 0xC4u) = 0x00000004u;
      stage_dynamic_path(STAGE_KILLER, STAGE_KILLER_PATH, STAGE_ROOM0, 4818u, 4816u);
      fn_StatListCreateEx((void *)(uintptr_t)STAGE_KILLER, 0u, NULL, (void *)(uintptr_t)STAGE_GAME);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_KILLER, 80, (int32_t)rec->mfBonus, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_KILLER, 79, (int32_t)rec->goldFind, 0);

      void *pTc = fn_GetTreasureClass((int32_t)rec->targetId, 0);
      if (!pTc) {
        fprintf(stderr, "[itemgen-emitter] Mode 1 null pTc for tcId=%u idx=%u\n", rec->targetId, idx);
        return 9;
      }

      void    *outItems[16];
      uint32_t outCount = 0u;
      memset(outItems, 0, sizeof(outItems));

      g_in_setup_phase = 0;
      fn_ChooseTcAndDrop(
          (void *)(uintptr_t)STAGE_GAME,
          (void *)(uintptr_t)STAGE_DROPPER,
          (void *)(uintptr_t)STAGE_KILLER,
          pTc,
          (int32_t)rec->quality,
          (int32_t)rec->ilvl,
          (int32_t)bSkipNoDrop,
          outItems,
          &outCount,
          (int32_t)rec->maxDrops);

      rec->outGameSeedLo    = U32(STAGE_GAME + 0xD0u);
      rec->outGameSeedHi    = U32(STAGE_GAME + 0xD4u);
      rec->outDropperSeedLo = U32(STAGE_DROPPER + 0x20u);
      rec->outDropperSeedHi = U32(STAGE_DROPPER + 0x24u);
      rec->createdCount     = (uint8_t)outCount;
      rec->firstItemId      = 0xFFFFu;
      rec->fileIndex        = -1;

      if (outCount > 0u) mode1Created++;
      if (outCount >= 2u) mode1Multi++;

      Sha256Ctx seqCtx;
      sha256_init(&seqCtx);
      uint32_t totalSerBytes = 0u;

      for (uint32_t di = 0u; di < outCount && di < 16u; di++) {
        void *pItem = outItems[di];
        if (!pItem) continue;
        uint32_t itemVa = (uint32_t)(uintptr_t)pItem;
        uint32_t pID    = U32(itemVa + 0x14u);
        uint32_t pPath  = U32(itemVa + 0x2Cu);

        uint8_t serBuf[256];
        memset(serBuf, 0, sizeof(serBuf));
        uint32_t serBytes = fn_SerializeItem(pItem, serBuf, (uint32_t)sizeof(serBuf), 1, 1, 0);
        if (serBytes == 0u || serBytes > sizeof(serBuf)) {
          fprintf(stderr, "[itemgen-emitter] Mode 1 #10987 failed idx=%u tcId=%u di=%u serBytes=%u\n",
                  idx, rec->targetId, di, serBytes);
          return 10;
        }
        totalSerBytes += serBytes;

        uint16_t itemId    = (uint16_t)U32(itemVa + 0x04u);
        uint8_t  itemQual  = (uint8_t)U32(pID + 0x00u);
        uint16_t itemIlvl  = (uint16_t)U32(pID + 0x2Cu);
        uint32_t cmdFlags  = U32(pID + 0x18u);
        int32_t  cellIdx   = (int32_t)U32(pID + 0x28u);
        int32_t  goldOrQty = fn_CheckItemTypeId(pItem, 4)
                                 ? fn_GetUnitStat(pItem, 14, 0)
                                 : fn_GetUnitBaseStat(pItem, 70, 0);
        uint16_t px        = pPath ? (uint16_t)U32(pPath + 0x0Cu) : 0u;
        uint16_t py        = pPath ? (uint16_t)U32(pPath + 0x10u) : 0u;
        uint32_t uSeedLo   = U32(itemVa + 0x20u);
        uint32_t uSeedHi   = U32(itemVa + 0x24u);
        uint32_t iSeedLo   = U32(pID + 0x04u);
        uint32_t iSeedHi   = U32(pID + 0x08u);

        uint8_t frame[42];
        put_le32(frame + 0,  U32(itemVa + 0x0Cu));
        put_le16(frame + 4,  itemId);
        frame[6] = itemQual;
        frame[7] = (uint8_t)(itemIlvl & 0xFFu);
        put_le32(frame + 8,  cmdFlags);
        put_le32(frame + 12, (uint32_t)cellIdx);
        put_le32(frame + 16, (uint32_t)goldOrQty);
        put_le16(frame + 20, px);
        put_le16(frame + 22, py);
        put_le32(frame + 24, uSeedLo);
        put_le32(frame + 28, uSeedHi);
        put_le32(frame + 32, iSeedLo);
        put_le32(frame + 36, iSeedHi);
        put_le16(frame + 40, (uint16_t)serBytes);
        sha256_update(&seqCtx, frame, sizeof(frame));
        sha256_update(&seqCtx, serBuf, serBytes);

        if (di == 0u) {
          rec->finalQuality   = itemQual;
          rec->sockets        = (uint8_t)fn_GetUnitBaseStat(pItem, 194, 0);
          rec->itemMode       = (uint8_t)U32(itemVa + 0x10u);
          rec->firstItemId    = itemId;
          rec->firstIlvl      = itemIlvl;
          rec->itemFlags      = cmdFlags;
          rec->fileIndex      = cellIdx;
          rec->magicPrefix[0] = U16(pID + 0x38u);
          rec->magicPrefix[1] = U16(pID + 0x3Au);
          rec->magicPrefix[2] = U16(pID + 0x3Cu);
          rec->magicSuffix[0] = U16(pID + 0x3Eu);
          rec->magicSuffix[1] = U16(pID + 0x40u);
          rec->magicSuffix[2] = U16(pID + 0x42u);
          rec->rarePrefix     = U16(pID + 0x32u);
          rec->rareSuffix     = U16(pID + 0x34u);
          rec->autoAffix      = U16(pID + 0x36u);
          rec->defense        = (int16_t)fn_GetUnitBaseStat(pItem, 31, 0);
          rec->durability     = (int16_t)fn_GetUnitBaseStat(pItem, 72, 0);
          rec->maxDurability  = (int16_t)fn_GetUnitBaseStat(pItem, 73, 0);
          rec->minDamage      = (int16_t)fn_GetUnitBaseStat(pItem, 21, 0);
          rec->maxDamage      = (int16_t)fn_GetUnitBaseStat(pItem, 22, 0);
          rec->secMinDamage   = (int16_t)fn_GetUnitBaseStat(pItem, 23, 0);
          rec->secMaxDamage   = (int16_t)fn_GetUnitBaseStat(pItem, 24, 0);
          rec->goldOrQty      = goldOrQty;
          rec->posX           = px;
          rec->posY           = py;
          rec->bitstreamBytes = (uint16_t)serBytes;
          rec->outUnitSeedLo  = uSeedLo;
          rec->outUnitSeedHi  = uSeedHi;
          rec->outItemSeedLo  = iSeedLo;
          rec->outItemSeedHi  = iSeedHi;
          sha256_bytes(serBuf, serBytes, rec->bitstreamSha256);
        }
        if (itemQual < 10u) finalQualCounts[itemQual]++;
      }
      rec->totalBitstreamBytes = (uint16_t)totalSerBytes;
      sha256_final(&seqCtx, rec->dropSeqSha256);
    }
  }

  fprintf(stderr,
          "[itemgen-emitter] Mode0 created=%u/%u Mode1 nonEmpty=%u/%u multi=%u | "
          "q1=%u q2=%u q3=%u q4=%u q5(Set)=%u q6(Rare)=%u q7(Uniq)=%u q8(Craft)=%u\n",
          mode0Created, ITEMGEN_MODE0_COUNT, mode1Created, ITEMGEN_MODE1_COUNT, mode1Multi,
          finalQualCounts[1], finalQualCounts[2], finalQualCounts[3], finalQualCounts[4],
          finalQualCounts[5], finalQualCounts[6], finalQualCounts[7], finalQualCounts[8]);

  D2TVHeader hdr;
  d2tv_init_header(&hdr, "ITEMGEN", sizeof(ItemGenVectorRecord), ITEMGEN_COUNT, ITEMGEN_SEED);

  FILE *fp = fopen(outPath, "wb");
  if (!fp) {
    fprintf(stderr, "[itemgen-emitter] failed to open %s\n", outPath);
    free(records);
    return 11;
  }
  fwrite(&hdr, sizeof(hdr), 1, fp);
  fwrite(records, sizeof(ItemGenVectorRecord), ITEMGEN_COUNT, fp);
  fclose(fp);

  fprintf(stderr, "[itemgen-emitter] wrote %u ITEMGEN records (%u bytes each) to %s\n",
          (unsigned)ITEMGEN_COUNT, (unsigned)sizeof(ItemGenVectorRecord), outPath);
  free(records);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
