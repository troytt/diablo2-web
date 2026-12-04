/*
 * Milestone 33 [K2] Exit-Gate D2TV Binary Vector Emitter: MONSPAWN
 *
 * Loads the real Diablo II v1.13c DLLs (Storm.dll, Fog.dll, D2Lang.dll,
 * D2CMP.dll, D2Common.dll @ 0x6FD50000, D2Net.dll, D2Game.dll @ 0x6FC20000)
 * and canonical DATATBLS image (d2game-datatbls-113c.img) with OS/runtime-
 * boundary IAT hooks ONLY (ZERO hooks inside D2Game.dll or D2Common.dll).
 *
 * Executes real unhooked D2Game.dll top-level monster population entry points
 * across 2,448 vectors spanning ALL 136 levels (1..136, including all 38 Act 1
 * wilderness/dungeon levels 2..39, all 125 monster-spawnable levels across
 * Acts 1..5, and all 11 town/special empty levels), difficulties 0..2,
 * Classic & Expansion modes, player counts 1..8, square & non-square rooms
 * (40x40, 50x40, 40x50 subtiles), and progression quotas:
 *
 *   1. D2Game:0x6FCEA760  MONREG_SelectRegionMonsterTypes
 *   2. D2Game:0x6FCFF1A0  MONREG_GenerateOutfitVariants
 *   3. D2Game:0x6FC67A20  REGPOP_PopulateRoomMonsters (full pack, party minion,
 *                         unique boss + minion, and champion pack pipeline)
 *
 * Walks every spawned UNIT_MONSTER in deterministic ascending dwUnitId order
 * (1 .. *(u32*)(pGame + 0x94)), classifies all 5 disjoint unit categories,
 * streams canonical 64-byte per-unit records through SHA-256 (seqSha256), and
 * captures dual post-call 64-bit PRNG seeds (pGame+0xD0 and pRoom+0x6C).
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "vector-format.h"

#define D2COM_PREF_BASE  ((uint32_t)0x6FD5u << 16)
#define D2GAME_PREF_BASE ((uint32_t)0x6FC2u << 16)
#define D2COM_VA(off)    (D2COM_PREF_BASE + (uint32_t)(off))
#define D2GAME_VA(off)   (D2GAME_PREF_BASE + (uint32_t)(off))

#define DATATBLS_BASE    0x20000000u
#define DATATBLS_SIZE    0x00800000u
#define STAGE_BASE       0x30000000u
#define STAGE_SIZE       0x00100000u
#define HEAP_BASE        0x40000000u
#define HEAP_SIZE        0x00400000u

#define MONSPAWN_LEVELS  136u
#define MONSPAWN_ROUNDS  18u
#define MONSPAWN_COUNT   (MONSPAWN_LEVELS * MONSPAWN_ROUNDS) /* 2,448 */
#define MONSPAWN_SEED    0x33334D4F4E535057ull

#define MAX_ALLOCS       32768u

#define U32(a) (*(volatile uint32_t *)(uintptr_t)(a))
#define U16(a) (*(volatile uint16_t *)(uintptr_t)(a))
#define U8(a)  (*(volatile uint8_t *)(uintptr_t)(a))
#define S32(a) (*(volatile int32_t *)(uintptr_t)(a))
#define S16(a) (*(volatile int16_t *)(uintptr_t)(a))

#pragma pack(push, 1)
typedef struct {
  /* Inputs (28 bytes, +0..+27) */
  uint32_t initGameSeedLo;     /* +0  */
  uint32_t initGameSeedHi;     /* +4  */
  uint32_t initRoomSeedLo;     /* +8  */
  uint32_t initRoomSeedHi;     /* +12 */
  uint16_t levelId;            /* +16 (1..136) */
  uint8_t  difficulty;         /* +18 (0..2) */
  uint8_t  bExpansion;         /* +19 (0=Classic, 1=Expansion) */
  uint8_t  nPlayers;           /* +20 (1..8) */
  uint8_t  roomsVisited;       /* +21 (initial pMonReg+0x04 before +1) */
  uint8_t  totalRooms;         /* +22 (pMonReg+0x0C & pLevel+0x08) */
  uint8_t  spawnedBosses;      /* +23 (initial pMonReg+0x2C8) */
  uint8_t  roomSubW;           /* +24 (coord box subtile width: 40 or 50) */
  uint8_t  roomSubH;           /* +25 (coord box subtile height: 40 or 50) */
  uint16_t reservedIn;         /* +26 (0) */

  /* Outputs from real unhooked 0x6FCEA760 + 0x6FCFF1A0 + 0x6FC67A20 (68 bytes, +28..+95) */
  uint8_t  poolCount;          /* +28 (pMonReg[0x10]) */
  uint8_t  totalRarity;        /* +29 (pMonReg[0x11]) */
  int16_t  slot0ClassId;       /* +30 (poolCount > 0 ? *(i16*)(pMonReg+0x14) : -1) */
  uint16_t spawnedTotal;       /* +32 (total live UNIT_MONSTER units) */
  uint16_t normalPackMembers;  /* +34 */
  uint16_t partyMinions;       /* +36 */
  uint16_t uniqueBosses;       /* +38 */
  uint16_t bossMinions;        /* +40 */
  uint16_t champions;          /* +42 */
  uint8_t  finalSpawnedBosses; /* +44 (post-call pMonReg[0x2C8]) */
  uint8_t  finalRoomsPopulated;/* +45 (post-call (u8)*(u32*)(pMonReg+0x08)) */
  uint16_t monRegSpawnCount;   /* +46 (post-call (u16)*(u32*)(pMonReg+0x2CC)) */
  uint8_t  seqSha256[32];      /* +48..+79 (SHA-256 over spawnedTotal * 64B entries) */
  uint32_t outGameSeedLo;      /* +80 (post-call *(u32*)(pGame+0xD0)) */
  uint32_t outGameSeedHi;      /* +84 (post-call *(u32*)(pGame+0xD4)) */
  uint32_t outRoomSeedLo;      /* +88 (post-call *(u32*)(pRoom+0x6C)) */
  uint32_t outRoomSeedHi;      /* +92 (post-call *(u32*)(pRoom+0x70)) */
} MonSpawnVectorRecord;
#pragma pack(pop)

typedef char MonSpawnSizeCheck[(sizeof(MonSpawnVectorRecord) == 96) ? 1 : -1];

#pragma pack(push, 1)
typedef struct {
  uint32_t dwUnitId;     /* +0  *(u32*)(pUnit + 0x0C) */
  int16_t  classId;      /* +4  (i16)*(u32*)(pUnit + 0x04) */
  uint16_t x;            /* +6  pPath ? *(u16*)(pPath + 0x02) : 0 */
  uint16_t y;            /* +8  pPath ? *(u16*)(pPath + 0x06) : 0 */
  uint8_t  monFlags;     /* +10 *(u8*)(pMonData + 0x16) */
  uint8_t  umods[9];     /* +11..+19 pMonData[0x1C..0x24] */
  uint16_t mlvl;         /* +20 (u16)GetUnitStat(pUnit, 12, 0) */
  int16_t  ac;           /* +22 (i16)GetUnitStat(pUnit, 31, 0) */
  int32_t  maxHp;        /* +24 GetUnitStat(pUnit, 7, 0) */
  int32_t  exp;          /* +28 GetUnitStat(pUnit, 13, 0) */
  int16_t  fireRes;      /* +32 (i16)GetUnitStat(pUnit, 39, 0) */
  int16_t  lightRes;     /* +34 (i16)GetUnitStat(pUnit, 41, 0) */
  int16_t  coldRes;      /* +36 (i16)GetUnitStat(pUnit, 43, 0) */
  int16_t  poisRes;      /* +38 (i16)GetUnitStat(pUnit, 45, 0) */
  int32_t  hpRegen;      /* +40 GetUnitStat(pUnit, 74, 0) */
  uint32_t leaderGuid;   /* +44 AI owner GUID: pAiGen ? *(u32*)(pAiGen + 0x2C) : 0xFFFFFFFFu */
  uint32_t unitSeedLo;   /* +48 *(u32*)(pUnit + 0x20) */
  uint32_t unitSeedHi;   /* +52 *(u32*)(pUnit + 0x24) */
  int16_t  physRes;      /* +56 (i16)GetUnitStat(pUnit, 36, 0) */
  int16_t  magRes;       /* +58 (i16)GetUnitStat(pUnit, 37, 0) */
  uint16_t nameSeed;     /* +60 *(u16*)(pMonData + 0x14) */
  uint16_t animMode;     /* +62 (u16)*(u32*)(pUnit + 0x10) */
} MonSpawnUnitSeqEntry;
#pragma pack(pop)

typedef char MonSpawnUnitSeqSizeCheck[(sizeof(MonSpawnUnitSeqEntry) == 64) ? 1 : -1];

/* ------------------------------- Streaming SHA-256 (FIPS 180-4) */

typedef struct {
  uint32_t h[8];
  uint64_t totalBytes;
  uint8_t  buf[64];
  uint32_t bufLen;
} Sha256Ctx;

static const uint32_t kSha256K[64] = {
  0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
  0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
  0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
  0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
  0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
  0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
  0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
  0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

static inline uint32_t rotr32(uint32_t x, uint32_t n) {
  return (x >> n) | (x << (32u - n));
}

static void sha256_compress(Sha256Ctx *ctx, const uint8_t block[64]) {
  uint32_t w[64];
  for (uint32_t i = 0; i < 16u; i++) {
    w[i] = ((uint32_t)block[i * 4u + 0u] << 24) |
           ((uint32_t)block[i * 4u + 1u] << 16) |
           ((uint32_t)block[i * 4u + 2u] << 8) |
           ((uint32_t)block[i * 4u + 3u]);
  }
  for (uint32_t i = 16u; i < 64u; i++) {
    uint32_t s0 = rotr32(w[i - 15u], 7u) ^ rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
    uint32_t s1 = rotr32(w[i - 2u], 17u) ^ rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
    w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
  }
  uint32_t a = ctx->h[0], b = ctx->h[1], c = ctx->h[2], d = ctx->h[3];
  uint32_t e = ctx->h[4], f = ctx->h[5], g = ctx->h[6], h = ctx->h[7];
  for (uint32_t i = 0; i < 64u; i++) {
    uint32_t S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
    uint32_t ch = (e & f) ^ ((~e) & g);
    uint32_t temp1 = h + S1 + ch + kSha256K[i] + w[i];
    uint32_t S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t temp2 = S0 + maj;
    h = g; g = f; f = e; e = d + temp1;
    d = c; c = b; b = a; a = temp1 + temp2;
  }
  ctx->h[0] += a; ctx->h[1] += b; ctx->h[2] += c; ctx->h[3] += d;
  ctx->h[4] += e; ctx->h[5] += f; ctx->h[6] += g; ctx->h[7] += h;
}

static void sha256_init(Sha256Ctx *ctx) {
  ctx->h[0] = 0x6a09e667u; ctx->h[1] = 0xbb67ae85u; ctx->h[2] = 0x3c6ef372u; ctx->h[3] = 0xa54ff53au;
  ctx->h[4] = 0x510e527fu; ctx->h[5] = 0x9b05688cu; ctx->h[6] = 0x1f83d9abu; ctx->h[7] = 0x5be0cd19u;
  ctx->totalBytes = 0;
  ctx->bufLen = 0;
}

static void sha256_update(Sha256Ctx *ctx, const uint8_t *data, size_t len) {
  ctx->totalBytes += (uint64_t)len;
  size_t off = 0;
  if (ctx->bufLen > 0) {
    size_t need = 64u - ctx->bufLen;
    size_t take = len < need ? len : need;
    memcpy(ctx->buf + ctx->bufLen, data, take);
    ctx->bufLen += (uint32_t)take;
    off += take;
    if (ctx->bufLen == 64u) {
      sha256_compress(ctx, ctx->buf);
      ctx->bufLen = 0;
    }
  }
  while (off + 64u <= len) {
    sha256_compress(ctx, data + off);
    off += 64u;
  }
  if (off < len) {
    size_t rem = len - off;
    memcpy(ctx->buf, data + off, rem);
    ctx->bufLen = (uint32_t)rem;
  }
}

static void sha256_final(Sha256Ctx *ctx, uint8_t out[32]) {
  uint64_t totalBits = ctx->totalBytes * 8ull;
  ctx->buf[ctx->bufLen++] = 0x80u;
  if (ctx->bufLen > 56u) {
    while (ctx->bufLen < 64u) ctx->buf[ctx->bufLen++] = 0u;
    sha256_compress(ctx, ctx->buf);
    ctx->bufLen = 0;
  }
  while (ctx->bufLen < 56u) ctx->buf[ctx->bufLen++] = 0u;
  for (int i = 7; i >= 0; i--) {
    ctx->buf[56 + (7 - i)] = (uint8_t)((totalBits >> (i * 8)) & 0xFFu);
  }
  sha256_compress(ctx, ctx->buf);
  for (uint32_t i = 0; i < 8u; i++) {
    out[i * 4u + 0u] = (uint8_t)((ctx->h[i] >> 24) & 0xFFu);
    out[i * 4u + 1u] = (uint8_t)((ctx->h[i] >> 16) & 0xFFu);
    out[i * 4u + 2u] = (uint8_t)((ctx->h[i] >> 8) & 0xFFu);
    out[i * 4u + 3u] = (uint8_t)(ctx->h[i] & 0xFFu);
  }
}

/* ------------------------------- Globals, Allocator & OS-Only IAT Hooks */

static HMODULE  g_hGame       = NULL;
static HMODULE  g_hCom        = NULL;
static HMODULE  g_hFog        = NULL;
static HMODULE  g_hNet        = NULL;
static HMODULE  g_hStorm      = NULL;
static intptr_t g_game_rebase = 0;
static intptr_t g_com_rebase  = 0;

static uint32_t g_cur_idx     = 0;
static uint32_t g_cur_lvl     = 0;
static uint32_t g_cur_diff    = 0;

static uint32_t g_stage_top          = STAGE_BASE;
static uint32_t g_heap_top           = HEAP_BASE;
static uint32_t g_heap_persist_mark  = HEAP_BASE;
static uint32_t g_alloc_persist_mark = 0;

typedef struct {
  uint32_t ptr;
  uint32_t size;
} AllocRec;

static AllocRec g_allocs[MAX_ALLOCS];
static uint32_t g_alloc_count = 0;

static uint32_t g_d2net_client_key = 0x11223344u;

static inline uint32_t game_global_live(uint32_t canonVa) {
  return (uint32_t)(canonVa + g_game_rebase);
}

static LONG WINAPI crash_filter(EXCEPTION_POINTERS *ep) {
  uintptr_t eip = (uintptr_t)ep->ExceptionRecord->ExceptionAddress;
  uintptr_t gameCanon = (g_hGame && eip >= (uintptr_t)g_hGame && eip < (uintptr_t)g_hGame + 0x130000u)
                            ? (eip - (uintptr_t)g_game_rebase)
                            : 0;
  uintptr_t comCanon = (g_hCom && eip >= (uintptr_t)g_hCom && eip < (uintptr_t)g_hCom + 0xB0000u)
                           ? (eip - (uintptr_t)g_com_rebase)
                           : 0;
  CONTEXT *c = ep->ContextRecord;
  fprintf(stderr,
          "[monspawn-emitter] CRASH idx=%u lvl=%u diff=%u code=0x%08lx eip=%p "
          "(gameVA=0x%08lx comVA=0x%08lx) addr=%p "
          "EAX=%08lx ECX=%08lx EDX=%08lx EBX=%08lx ESI=%08lx EDI=%08lx\n",
          g_cur_idx, g_cur_lvl, g_cur_diff,
          (unsigned long)ep->ExceptionRecord->ExceptionCode,
          (void *)eip, (unsigned long)gameCanon, (unsigned long)comCanon,
          (void *)ep->ExceptionRecord->ExceptionInformation[1],
          (unsigned long)c->Eax, (unsigned long)c->Ecx, (unsigned long)c->Edx,
          (unsigned long)c->Ebx, (unsigned long)c->Esi, (unsigned long)c->Edi);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 99);
  return EXCEPTION_EXECUTE_HANDLER;
}

static void record_alloc(uint32_t ptr, uint32_t size) {
  if (g_alloc_count < MAX_ALLOCS) {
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
  uint32_t p = (g_heap_top + 15u) & ~15u;
  if (p + sz > HEAP_BASE + HEAP_SIZE) {
    fprintf(stderr, "[monspawn-emitter] heap overflow idx=%u lvl=%u size=%u\n",
            g_cur_idx, g_cur_lvl, sz);
    TerminateProcess(GetCurrentProcess(), 21);
  }
  memset((void *)(uintptr_t)p, 0, sz);
  g_heap_top = p + sz;
  record_alloc(p, sz);
  return (void *)(uintptr_t)p;
}

static uint32_t stage_alloc(uint32_t size) {
  uint32_t sz = (size == 0u) ? 4u : size;
  uint32_t p = (g_stage_top + 15u) & ~15u;
  if (p + sz > STAGE_BASE + STAGE_SIZE) {
    fprintf(stderr, "[monspawn-emitter] stage overflow idx=%u lvl=%u size=%u\n",
            g_cur_idx, g_cur_lvl, sz);
    TerminateProcess(GetCurrentProcess(), 22);
  }
  memset((void *)(uintptr_t)p, 0, sz);
  g_stage_top = p + sz;
  return p;
}

static void __cdecl stub_fog_10024(const char *expr, const char *file, int line) {
  fprintf(stderr, "[monspawn-emitter] UNEXPECTED FOG ASSERT idx=%u lvl=%u diff=%u expr=%s file=%s line=%d\n",
          g_cur_idx, g_cur_lvl, g_cur_diff,
          expr ? expr : "(null)", file ? file : "(null)", line);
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
static void __fastcall stub_fog_10050(void *pCs, int line) {
  (void)pCs; (void)line;
}
static uint32_t __stdcall stub_fog_10055(void) {
  return 0u;
}
static void __cdecl stub_fog_10142(void **ppPool, const char *szName, uint32_t nBlockSz, uint32_t nAlign) {
  (void)szName; (void)nBlockSz; (void)nAlign;
  if (ppPool) {
    *ppPool = bump_alloc(0x40u);
  }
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
  if ((flags & 0x10u) != 0u) return NULL;
  if (newSize == 0u) return NULL;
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
  return g_d2net_client_key;
}
static void __stdcall stub_d2net_10021(uint32_t dwClientId, uint32_t dwGameKey) {
  (void)dwClientId;
  g_d2net_client_key = dwGameKey;
}

static void __stdcall stub_InitializeCriticalSection(void *pCs) { (void)pCs; }
static void __stdcall stub_EnterCriticalSection(void *pCs)      { (void)pCs; }
static void __stdcall stub_LeaveCriticalSection(void *pCs)      { (void)pCs; }
static void __stdcall stub_Sleep(DWORD ms)                      { (void)ms; }
static DWORD __stdcall stub_GetTickCount(void)                  { return 100000u; }
static void __stdcall stub_GetSystemTimeAsFileTime(FILETIME *lpOut) {
  if (lpOut) {
    lpOut->dwLowDateTime  = 0xD53E8000u;
    lpOut->dwHighDateTime = 0x019DB1DEu;
  }
}
static BOOL __stdcall stub_QueryPerformanceCounter(LARGE_INTEGER *lpOut) {
  if (lpOut) {
    lpOut->u.LowPart  = 1234567u;
    lpOut->u.HighPart = 0;
  }
  return TRUE;
}

static void hook_module_iat_ptr(HMODULE m, void *origFn, void *hookFn) {
  if (!m || !origFn || !hookFn) return;
  uint8_t *base = (uint8_t *)m;
  IMAGE_DOS_HEADER *dos = (IMAGE_DOS_HEADER *)base;
  IMAGE_NT_HEADERS32 *nt = (IMAGE_NT_HEADERS32 *)(base + dos->e_lfanew);
  DWORD impRva = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress;
  if (!impRva) return;
  IMAGE_IMPORT_DESCRIPTOR *imp = (IMAGE_IMPORT_DESCRIPTOR *)(base + impRva);
  for (; imp->Name; imp++) {
    IMAGE_THUNK_DATA32 *thunk = (IMAGE_THUNK_DATA32 *)(base + imp->FirstThunk);
    for (; thunk->u1.Function; thunk++) {
      if ((void *)(uintptr_t)thunk->u1.Function == origFn) {
        DWORD oldProt = 0;
        VirtualProtect(&thunk->u1.Function, sizeof(void *), PAGE_EXECUTE_READWRITE, &oldProt);
        thunk->u1.Function = (DWORD)(uintptr_t)hookFn;
        VirtualProtect(&thunk->u1.Function, sizeof(void *), oldProt, &oldProt);
      }
    }
  }
}

/* OS/runtime-boundary IAT hooks ONLY (Fog, Storm, D2Net, kernel32).
 * ZERO hooks inside D2Game.dll, D2Common.dll, or D2CMP.dll. */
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
      fprintf(stderr, "[monspawn-emitter] missing Fog.#%u\n", fogHooks[i].ord);
      TerminateProcess(GetCurrentProcess(), 23);
    }
    hook_module_iat_ptr(g_hCom, orig, fogHooks[i].fn);
    hook_module_iat_ptr(g_hGame, orig, fogHooks[i].fn);
  }
  struct { uint32_t ord; void *fn; } stormHooks[] = {
    { 401u, (void *)(uintptr_t)stub_storm_401 },
    { 403u, (void *)(uintptr_t)stub_storm_403 },
    { 405u, (void *)(uintptr_t)stub_storm_405 },
  };
  for (size_t i = 0; i < sizeof(stormHooks) / sizeof(stormHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hStorm, MAKEINTRESOURCEA(stormHooks[i].ord));
    if (orig) {
      hook_module_iat_ptr(g_hGame, orig, stormHooks[i].fn);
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
      hook_module_iat_ptr(g_hGame, orig, netHooks[i].fn);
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
        if (k32Hooks[i].alsoCom) hook_module_iat_ptr(g_hCom, orig, k32Hooks[i].fn);
        hook_module_iat_ptr(g_hGame, orig, k32Hooks[i].fn);
      }
    }
  }
}

/* ------------------------------- PAGEIMG Loader & Fog Linker Hydration */

typedef void   *(__stdcall *Fog_AllocLinker_t)(const char *szFile, int nLine);
typedef int32_t (__stdcall *Fog_AddCodeToLinker_t)(void *pLinker, uint32_t dwCode);

static void load_datatbls_img(const char *imgPath) {
  FILE *fp = fopen(imgPath, "rb");
  if (!fp) {
    fprintf(stderr, "[monspawn-emitter] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[monspawn-emitter] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  DWORD oldProt = 0;
  VirtualProtect((void *)(uintptr_t)(D2COM_VA(0x99000u) + (uint32_t)g_com_rebase),
                 0xA000u, PAGE_READWRITE, &oldProt);

  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[monspawn-emitter] short read at page %u\n", i);
      TerminateProcess(GetCurrentProcess(), 12);
    }
    uint32_t va = 0;
    memcpy(&va, pageBuf, 4);
    if (va >= DATATBLS_BASE && va < DATATBLS_BASE + DATATBLS_SIZE) {
      memcpy((void *)(uintptr_t)va, pageBuf + 4, 4096);
    } else if (va >= D2COM_VA(0x99000u) && va < D2COM_VA(0xA3000u)) {
      memcpy((void *)(uintptr_t)(va + (uint32_t)g_com_rebase), pageBuf + 4, 4096);
    }
  }
  fclose(fp);
}

static void hydrate_items_linker_once(void) {
  Fog_AllocLinker_t pAllocLinker =
      (Fog_AllocLinker_t)(void (*)(void))GetProcAddress(g_hFog, MAKEINTRESOURCEA(10211));
  Fog_AddCodeToLinker_t pAddCode =
      (Fog_AddCodeToLinker_t)(void (*)(void))GetProcAddress(g_hFog, MAKEINTRESOURCEA(10215));
  if (!pAllocLinker || !pAddCode) {
    fprintf(stderr, "[monspawn-emitter] missing Fog.#10211/#10215\n");
    TerminateProcess(GetCurrentProcess(), 13);
  }
  uint32_t nItems = U32(D2COM_VA(0x9FB94u) + (uint32_t)g_com_rebase);
  uint32_t pItems = U32(D2COM_VA(0x9FB98u) + (uint32_t)g_com_rebase);
  if (nItems == 0u || pItems == 0u) {
    fprintf(stderr, "[monspawn-emitter] empty ItemsTxt in PAGEIMG\n");
    TerminateProcess(GetCurrentProcess(), 14);
  }
  void *pLinker = pAllocLinker("monspawn-emitter.c", 1);
  if (!pLinker) {
    fprintf(stderr, "[monspawn-emitter] Fog.#10211 returned NULL\n");
    TerminateProcess(GetCurrentProcess(), 15);
  }
  for (uint32_t i = 0; i < nItems; i++) {
    uint32_t dwCode = U32(pItems + i * 0x1A8u + 0x80u);
    pAddCode(pLinker, dwCode);
  }
  U32(D2COM_VA(0x9FF6Cu) + (uint32_t)g_com_rebase) = (uint32_t)(uintptr_t)pLinker;
  g_heap_persist_mark  = g_heap_top;
  g_alloc_persist_mark = g_alloc_count;
}

/* ------------------------------- Real Unhooked D2Game Entry Trampolines */

/* D2Game:0x6FCEA760 (MONREG_SelectRegionMonsterTypes):
 * eax = bIsNmOrHell, ebx = pSeed, stack(pLevelsTxt, pMonReg), ret 8 */
static void __attribute__((noinline)) call_SelectRegionMonsterTypes(
    uint32_t bIsNmOrHell, void *pSeed, void *pLevelsTxt, void *pMonReg) {
  uintptr_t fn = 0x6FCEA760u + (uintptr_t)g_game_rebase;
  __asm__ volatile(
      "pushl %%edx\n\t"
      "pushl %%ecx\n\t"
      "call *%%esi\n\t"
      : "+a"(bIsNmOrHell), "+c"(pLevelsTxt), "+d"(pMonReg)
      : "b"(pSeed), "S"(fn)
      : "memory", "cc");
}

typedef void (__stdcall *D2Game_GenOutfits_t)(void *pSeed, void *pEntry, int32_t nMaxVariants);
typedef void (__stdcall *D2Game_PopulateRoom_t)(void *pGame, void *pRoom);

typedef uint8_t *(__stdcall *D2Common_GetLevelsTxt_t)(int32_t nLevelId);
typedef int32_t  (__stdcall *D2Common_GetActNo_t)(int32_t nLevelId);
typedef int32_t  (__stdcall *D2Common_GetUnitStat_t)(void *pUnit, int32_t nStatId, int32_t nLayer);

/* Deterministic hash-bucket lookup matching SUNIT_GetServerUnit (pGame+0x1320 for UNIT_MONSTER) */
static uint32_t lookup_monster_unit_by_id(uint32_t pGame, uint32_t targetId) {
  uint32_t headAddr = pGame + 0x1320u + ((targetId & 0x7Fu) << 2);
  uint32_t cur = U32(headAddr);
  while (cur != 0u) {
    uint32_t id = U32(cur + 0x0Cu);
    if (id == targetId) return cur;
    if (id < targetId) return 0u;
    cur = U32(cur + 0xE4u);
  }
  return 0u;
}

static uint64_t splitmix64(uint64_t *state) {
  uint64_t z = (*state += 0x9E3779B97F4A7C15ull);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
  return z ^ (z >> 31);
}

static void reset_per_case_arenas(void) {
  if (g_stage_top > STAGE_BASE) {
    memset((void *)(uintptr_t)STAGE_BASE, 0, g_stage_top - STAGE_BASE);
  }
  if (g_heap_top > g_heap_persist_mark) {
    memset((void *)(uintptr_t)g_heap_persist_mark, 0, g_heap_top - g_heap_persist_mark);
  }
  g_stage_top   = STAGE_BASE;
  g_heap_top    = g_heap_persist_mark;
  g_alloc_count = g_alloc_persist_mark;

  /* Ensure D2Game mutable globals start cleanly zeroed per case */
  U32(game_global_live(D2GAME_VA(0x111C1Cu))) = 0u; /* gnPlayersOverride */
  U32(game_global_live(D2GAME_VA(0x111C20u))) = 0u; /* gbDebugChat */
  U32(game_global_live(D2GAME_VA(0x111F90u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x111F98u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x111C50u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x1101E0u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x1101E4u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x111F74u))) = 0u;
  U32(game_global_live(D2GAME_VA(0x111F78u))) = 0u;
}

static uint32_t stage_timer_queue(void) {
  uint32_t pTimer = stage_alloc(0xA20u);
  uint32_t pChunk = stage_alloc(0x7088u);
  U32(pChunk + 0x7080u) = pChunk;
  U32(pChunk + 0x7084u) = 0u;
  for (uint32_t i = 0; i < 599u; i++) {
    uint32_t node = pChunk + i * 0x30u;
    U32(node + 0x1Cu) = pChunk + (i + 1u) * 0x30u;
  }
  U32(pChunk + 599u * 0x30u + 0x1Cu) = 0u;
  U32(pTimer + 0xA1Cu) = pChunk;
  return pTimer;
}

int main(int argc, char **argv) {
  const char *imgPath = argc > 1 ? argv[1] : "C:\\D2\\d2game-datatbls-113c.img";
  const char *outPath = argc > 2 ? argv[2] : "monspawn-113c.d2tv";

  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  SetUnhandledExceptionFilter(crash_filter);

  if (!VirtualAlloc((void *)(uintptr_t)DATATBLS_BASE, DATATBLS_SIZE,
                    MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE) ||
      !VirtualAlloc((void *)(uintptr_t)STAGE_BASE, STAGE_SIZE,
                    MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE) ||
      !VirtualAlloc((void *)(uintptr_t)HEAP_BASE, HEAP_SIZE,
                    MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)) {
    fprintf(stderr, "[monspawn-emitter] VirtualAlloc failed\n");
    return 1;
  }

  g_hStorm = LoadLibraryA("Storm.dll");
  g_hFog   = LoadLibraryA("Fog.dll");
  HMODULE hLang = LoadLibraryA("D2Lang.dll");
  HMODULE hCmp  = LoadLibraryA("D2CMP.dll");
  g_hCom   = LoadLibraryA("D2Common.dll");
  g_hNet   = LoadLibraryA("D2Net.dll");
  g_hGame  = LoadLibraryA("D2Game.dll");
  if (!g_hStorm || !g_hFog || !hLang || !hCmp || !g_hCom || !g_hNet || !g_hGame) {
    fprintf(stderr, "[monspawn-emitter] failed to load required 1.13c DLLs\n");
    return 2;
  }
  if ((uintptr_t)g_hCom != D2COM_PREF_BASE) {
    fprintf(stderr, "[monspawn-emitter] unexpected D2Common base %p\n", (void *)g_hCom);
    return 3;
  }
  g_com_rebase  = (intptr_t)((uintptr_t)g_hCom - D2COM_PREF_BASE);
  g_game_rebase = (intptr_t)((uintptr_t)g_hGame - D2GAME_PREF_BASE);

  install_os_iat_hooks();
  load_datatbls_img(imgPath);
  hydrate_items_linker_once();

  D2Common_GetLevelsTxt_t pGetLevelsTxt =
      (D2Common_GetLevelsTxt_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10014));
  D2Common_GetActNo_t pGetActNo =
      (D2Common_GetActNo_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10459));
  D2Common_GetUnitStat_t pGetUnitStat =
      (D2Common_GetUnitStat_t)(void (*)(void))GetProcAddress(g_hCom, MAKEINTRESOURCEA(10973));
  if (!pGetLevelsTxt || !pGetActNo || !pGetUnitStat) {
    fprintf(stderr, "[monspawn-emitter] missing D2Common exports\n");
    return 4;
  }

  D2Game_GenOutfits_t pGenOutfits =
      (D2Game_GenOutfits_t)(uintptr_t)(0x6FCFF1A0u + (uintptr_t)g_game_rebase);
  D2Game_PopulateRoom_t pPopulateRoom =
      (D2Game_PopulateRoom_t)(uintptr_t)(0x6FC67A20u + (uintptr_t)g_game_rebase);

  MonSpawnVectorRecord *records =
      (MonSpawnVectorRecord *)calloc(MONSPAWN_COUNT, sizeof(MonSpawnVectorRecord));
  if (!records) return 5;

  uint64_t rng = MONSPAWN_SEED;

  uint64_t sumSpawned = 0, sumNormal = 0, sumParty = 0, sumUniq = 0, sumBossMin = 0, sumChamp = 0;
  uint8_t  lvlSpawned[137];
  memset(lvlSpawned, 0, sizeof(lvlSpawned));

  for (uint32_t i = 0; i < MONSPAWN_COUNT; i++) {
    reset_per_case_arenas();
    MonSpawnVectorRecord *rec = &records[i];

    uint64_t s0 = splitmix64(&rng);
    uint64_t s1 = splitmix64(&rng);
    uint64_t s2 = splitmix64(&rng);

    uint16_t levelId    = (uint16_t)((i % MONSPAWN_LEVELS) + 1u);
    uint32_t round      = i / MONSPAWN_LEVELS;
    uint8_t  difficulty = (uint8_t)(round % 3u);
    uint32_t grp        = round / 3u;
    uint8_t  bExpansion = (levelId >= 109u) ? 1u : ((grp >= 4u) ? 0u : 1u);
    uint8_t  nPlayers   = (uint8_t)(((s1 >> 32) % 8u) + 1u);

    uint8_t roomSubW, roomSubH, totalRooms, roomsVisited, spawnedBosses;
    switch (grp) {
      case 0:
        roomSubW = 40u; roomSubH = 40u;
        totalRooms = 16u;
        roomsVisited = (uint8_t)(s1 % 4u);
        spawnedBosses = 0u;
        break;
      case 1:
        roomSubW = 50u; roomSubH = 40u;
        totalRooms = 12u;
        roomsVisited = (uint8_t)(4u + (s1 % 4u));
        spawnedBosses = (uint8_t)((s1 >> 8) % 2u);
        break;
      case 2:
        roomSubW = 40u; roomSubH = 50u;
        totalRooms = 8u;
        roomsVisited = (uint8_t)(6u + (s1 % 2u));
        spawnedBosses = 0u;
        break;
      case 3:
        roomSubW = 40u; roomSubH = 40u;
        totalRooms = 10u;
        roomsVisited = 5u;
        spawnedBosses = 15u;
        break;
      case 4:
        roomSubW = 50u; roomSubH = 40u;
        totalRooms = 8u;
        roomsVisited = (uint8_t)(5u + (s1 % 3u));
        spawnedBosses = 0u;
        break;
      default:
        roomSubW = 40u; roomSubH = 50u;
        totalRooms = (uint8_t)(4u + ((s1 >> 8) % 20u));
        roomsVisited = (uint8_t)((s1 >> 16) % (uint32_t)totalRooms);
        spawnedBosses = (uint8_t)((s1 >> 24) % 5u);
        break;
    }

    if (i == 0u) {
      rec->initGameSeedLo = 1u;          rec->initGameSeedHi = 666u;
      rec->initRoomSeedLo = 1u;          rec->initRoomSeedHi = 666u;
    } else if (i == 1u) {
      rec->initGameSeedLo = 0xFFFFFFFFu; rec->initGameSeedHi = 0xFFFFFFFFu;
      rec->initRoomSeedLo = 0xFFFFFFFFu; rec->initRoomSeedHi = 0xFFFFFFFFu;
    } else if (i == 2u) {
      rec->initGameSeedLo = 0u;          rec->initGameSeedHi = 1u;
      rec->initRoomSeedLo = 0u;          rec->initRoomSeedHi = 1u;
    } else {
      rec->initGameSeedLo = (uint32_t)s0;
      rec->initGameSeedHi = (uint32_t)(s0 >> 32);
      if (rec->initGameSeedLo == 0u && rec->initGameSeedHi == 0u) rec->initGameSeedHi = 666u;
      rec->initRoomSeedLo = (uint32_t)s2;
      rec->initRoomSeedHi = (uint32_t)(s2 >> 32);
      if (rec->initRoomSeedLo == 0u && rec->initRoomSeedHi == 0u) rec->initRoomSeedHi = 666u;
    }

    rec->levelId       = levelId;
    rec->difficulty    = difficulty;
    rec->bExpansion    = bExpansion;
    rec->nPlayers      = nPlayers;
    rec->roomsVisited  = roomsVisited;
    rec->totalRooms    = totalRooms;
    rec->spawnedBosses = spawnedBosses;
    rec->roomSubW      = roomSubW;
    rec->roomSubH      = roomSubH;
    rec->reservedIn    = 0u;

    g_cur_idx  = i;
    g_cur_lvl  = levelId;
    g_cur_diff = difficulty;

    uint8_t *pLevelsTxt = pGetLevelsTxt((int32_t)levelId);
    if (!pLevelsTxt) {
      fprintf(stderr, "[monspawn-emitter] null LevelsTxt for level %u\n", levelId);
      return 6;
    }
    int32_t nAct = pGetActNo((int32_t)levelId);

    /* Stage Game, Act, DRLG, Level, Safe-Zone Dummy, Room, CoordGrid, Collision & Water Floor */
    uint32_t pGame        = stage_alloc(0x1E00u);
    uint32_t pCS          = stage_alloc(0x20u);
    uint32_t pTimer       = stage_timer_queue();
    uint32_t pAct         = stage_alloc(0x60u);
    uint32_t pDrlg        = stage_alloc(0x490u);
    uint32_t pLevel       = stage_alloc(0x240u);
    uint32_t pSpawnRoomEx = stage_alloc(0x100u);
    uint32_t pRoom        = stage_alloc(0x80u);
    uint32_t pPopRoomEx   = stage_alloc(0x100u);
    uint32_t pLog         = stage_alloc(0x40u);
    uint32_t pCoordNode   = stage_alloc(0x30u);
    uint32_t pNearRoomArr = stage_alloc(0x10u);
    uint32_t pUpdateFlag  = stage_alloc(0x10u);
    uint32_t pMonReg      = stage_alloc(0x2E4u);

    uint32_t coordTileW = (uint32_t)roomSubW / 5u;
    uint32_t coordTileH = (uint32_t)roomSubH / 5u;
    uint32_t roomTileW  = coordTileW + 2u;
    uint32_t roomTileH  = coordTileH + 2u;
    uint32_t fullSubW   = (uint32_t)roomSubW + 10u;
    uint32_t fullSubH   = (uint32_t)roomSubH + 10u;
    uint32_t collBytes  = fullSubW * fullSubH * 2u;

    uint32_t pCollGrid = stage_alloc(0x28u);
    uint32_t pCollData = stage_alloc(collBytes);

    /* Water/swamp floor tiles covering rx = 1..coordTileW, ry = 1..coordTileH */
    uint32_t nFloors         = coordTileW * coordTileH;
    uint32_t pDummyTileEntry = stage_alloc(0x20u);
    uint32_t pFloorArr       = stage_alloc(nFloors * 0x30u);
    uint32_t pRoomTiles      = stage_alloc(0x20u);
    U16(pDummyTileEntry + 0x06u) = 2u;
    for (uint32_t ry = 1u; ry <= coordTileH; ry++) {
      for (uint32_t rx = 1u; rx <= coordTileW; rx++) {
        uint32_t idx = (ry - 1u) * coordTileW + (rx - 1u);
        uint32_t fl  = pFloorArr + idx * 0x30u;
        U32(fl + 0x08u) = rx;
        U32(fl + 0x0Cu) = ry;
        U32(fl + 0x18u) = pDummyTileEntry;
      }
    }
    U32(pRoomTiles + 0x08u) = pFloorArr;
    U32(pRoomTiles + 0x0Cu) = nFloors;

    /* Collision grid (all 0x0000 walkable, 1-tile walkable border around pCoordNode) */
    U32(pCollGrid + 0x00u) = 4800u;
    U32(pCollGrid + 0x04u) = 4800u;
    U32(pCollGrid + 0x08u) = fullSubW;
    U32(pCollGrid + 0x0Cu) = fullSubH;
    U32(pCollGrid + 0x10u) = 4800u;
    U32(pCollGrid + 0x14u) = 4800u;
    U32(pCollGrid + 0x18u) = fullSubW;
    U32(pCollGrid + 0x1Cu) = fullSubH;
    U32(pCollGrid + 0x20u) = pCollData;
    U32(pCollGrid + 0x24u) = pCollData + collBytes;

    /* Coord node (1-tile inset inside pRoom -> active spawn box roomSubW x roomSubH) */
    U32(pCoordNode + 0x00u) = 961u;
    U32(pCoordNode + 0x04u) = 961u;
    U32(pCoordNode + 0x08u) = 961u + coordTileW;
    U32(pCoordNode + 0x0Cu) = 961u + coordTileH;
    U32(pCoordNode + 0x10u) = 961u;
    U32(pCoordNode + 0x14u) = 961u;
    U32(pCoordNode + 0x18u) = 961u + coordTileW;
    U32(pCoordNode + 0x1Cu) = 961u + coordTileH;
    U32(pCoordNode + 0x20u) = 0u; /* dwFlags == 0 */
    U32(pCoordNode + 0x28u) = 1u; /* nNodeIdx == 1 */
    U32(pCoordNode + 0x2Cu) = 0u; /* pNext == 0 */

    /* Logical room (single-coord-list fast path bit 0 = 1) */
    U32(pLog + 0x00u) = 1u;
    U32(pLog + 0x30u) = pCoordNode;

    /* Populated RoomEx & ActiveRoom */
    U32(pPopRoomEx + 0x24u) = 0u;
    U32(pPopRoomEx + 0x28u) = 0x03100000u;
    U32(pPopRoomEx + 0x30u) = pRoom;
    U32(pPopRoomEx + 0x34u) = 960u;
    U32(pPopRoomEx + 0x38u) = 960u;
    U32(pPopRoomEx + 0x3Cu) = roomTileW;
    U32(pPopRoomEx + 0x40u) = roomTileH;
    U32(pPopRoomEx + 0x58u) = pLevel;
    U32(pPopRoomEx + 0x64u) = pLog;

    U32(pNearRoomArr)  = pRoom;
    U32(pRoom + 0x00u) = pNearRoomArr;
    U32(pRoom + 0x08u) = pRoomTiles;
    U32(pRoom + 0x10u) = pPopRoomEx;
    U32(pRoom + 0x20u) = pCollGrid;
    U32(pRoom + 0x24u) = 1u;
    U32(pRoom + 0x2Cu) = pUpdateFlag;
    U32(pRoom + 0x4Cu) = 4800u;
    U32(pRoom + 0x50u) = 4800u;
    U32(pRoom + 0x54u) = fullSubW;
    U32(pRoom + 0x58u) = fullSubH;
    U32(pRoom + 0x5Cu) = 960u;
    U32(pRoom + 0x60u) = 960u;
    U32(pRoom + 0x64u) = roomTileW;
    U32(pRoom + 0x68u) = roomTileH;
    U32(pRoom + 0x6Cu) = rec->initRoomSeedLo;
    U32(pRoom + 0x70u) = rec->initRoomSeedHi;
    U32(pRoom + 0x74u) = 0u;

    /* Far-away safe-zone dummy SpawnRoomEx + 0x240-byte D2DrlgLevelStrc + DRLG + Act */
    U32(pSpawnRoomEx + 0x24u) = 0u;
    U32(pSpawnRoomEx + 0x28u) = 0x03100000u;
    U32(pSpawnRoomEx + 0x30u) = pRoom;
    U32(pSpawnRoomEx + 0x34u) = 100u;
    U32(pSpawnRoomEx + 0x38u) = 100u;
    U32(pSpawnRoomEx + 0x3Cu) = 8u;
    U32(pSpawnRoomEx + 0x40u) = 8u;
    U32(pSpawnRoomEx + 0x58u) = pLevel;

    U32(pLevel + 0x08u)  = (uint32_t)totalRooms;
    U32(pLevel + 0x10u)  = pSpawnRoomEx;
    U32(pLevel + 0x1Cu)  = 100u;
    U32(pLevel + 0x20u)  = 100u;
    U32(pLevel + 0x24u)  = 8u;
    U32(pLevel + 0x28u)  = 8u;
    U32(pLevel + 0x2Cu)  = 100u;
    U32(pLevel + 0x30u)  = 100u;
    U32(pLevel + 0x1ACu) = 0u;
    U32(pLevel + 0x1B4u) = pDrlg;
    U32(pLevel + 0x1D0u) = (uint32_t)levelId;
    U32(pLevel + 0x1D8u) = 0u;
    U32(pLevel + 0x228u) = 0u;

    U32(pDrlg + 0x46Cu) = pAct;
    U32(pDrlg + 0x47Cu) = pLevel;

    U32(pAct + 0x0Cu) = (uint32_t)nAct;
    U32(pAct + 0x14u) = rec->initRoomSeedLo;
    U32(pAct + 0x1Cu) = pRoom;
    U32(pAct + 0x48u) = pDrlg;
    U32(pAct + 0x54u) = 0u;

    /* D2GameStrc fields matching D2Game:0x6FC4C6E0 */
    U32(pGame + 0x18u) = pCS;
    U32(pGame + 0x1Cu) = 0u;
    U8(pGame + 0x6Au)  = 3u; /* SP */
    U8(pGame + 0x6Du)  = difficulty;
    U32(pGame + 0x70u) = bExpansion ? 1u : 0u;
    U32(pGame + 0x74u) = 0u; /* bLadder */
    U16(pGame + 0x78u) = bExpansion ? 101u : 2u;
    U32(pGame + 0xB8u) = pTimer;
    for (uint32_t a = 0; a < 5u; a++) {
      U32(pGame + 0xBCu + a * 4u) = pAct;
    }
    U32(pGame + 0xD0u)   = rec->initGameSeedLo;
    U32(pGame + 0xD4u)   = rec->initGameSeedHi;
    U32(pGame + 0x10F4u) = 0u; /* pQuestControl */

    /* Stage nPlayers living dummy UNIT_PLAYER units in pGame+0x1120 */
    for (uint32_t p = 1u; p <= (uint32_t)nPlayers; p++) {
      uint32_t pPlr = stage_alloc(0xF4u);
      U32(pPlr + 0x00u) = 0u; /* UNIT_PLAYER */
      U32(pPlr + 0x0Cu) = p;
      U32(pPlr + 0x10u) = 1u; /* PLRMODE_NEUTRAL */
      U32(pPlr + 0x5Cu) = 0u;
      U32(pPlr + 0xC4u) = 0u;
      U32(pPlr + 0xE4u) = 0u;
      U32(pGame + 0x1120u + ((p & 0x7Fu) << 2)) = pPlr;
    }

    /* Stage the 0x2E4-byte D2MonRegStrc after D2Game:0x6FCEABDD..0x6FCEAC5A.
     * Harness deviation: +0x0C is staged with totalRooms (a recorded vector input),
     * whereas the DLL initialiser writes -1 there (0x6FCEAC1D). */
    U8(pMonReg + 0x00u)   = pLevelsTxt[0x03];
    U32(pMonReg + 0x04u)  = (uint32_t)roomsVisited;
    U32(pMonReg + 0x0Cu)  = (uint32_t)totalRooms;
    U32(pMonReg + 0x2B8u) = *(uint32_t *)(pLevelsTxt + 0x1Cu + (uint32_t)difficulty * 4u);
    U8(pMonReg + 0x2BCu)  = pLevelsTxt[0x28u + difficulty];
    U8(pMonReg + 0x2BDu)  = pLevelsTxt[0x2Bu + difficulty];
    U8(pMonReg + 0x2BEu)  = pLevelsTxt[0x2Eu];
    U32(pMonReg + 0x2C0u) = (uint32_t)levelId;
    U8(pMonReg + 0x2C8u)  = spawnedBosses;
    U32(pMonReg + 0x2D4u) = 0xFFFFFFFFu;
    U8(pMonReg + 0x2D8u)  = pLevelsTxt[0x30u];
    {
      uint32_t mlvlOff = (bExpansion ? 0x16u : 0x10u) + (uint32_t)difficulty * 2u;
      int32_t lvlMlvl  = (int32_t)(int16_t)(*(uint16_t *)(pLevelsTxt + mlvlOff));
      U32(pMonReg + 0x2DCu) = (uint32_t)lvlMlvl;
      U32(pMonReg + 0x2E0u) = (uint32_t)lvlMlvl;
    }
    U32(pGame + 0xF0u + (uint32_t)levelId * 4u) = pMonReg;

    /* 1. Real unhooked D2Game:0x6FCEA760 (MONREG_SelectRegionMonsterTypes) */
    call_SelectRegionMonsterTypes(
        difficulty != 0u ? 1u : 0u,
        (void *)(uintptr_t)(pRoom + 0x6Cu),
        pLevelsTxt,
        (void *)(uintptr_t)pMonReg);

    rec->poolCount    = U8(pMonReg + 0x10u);
    rec->totalRarity  = U8(pMonReg + 0x11u);
    rec->slot0ClassId = (rec->poolCount > 0u) ? S16(pMonReg + 0x14u) : -1;

    /* 2. Real unhooked D2Game:0x6FCFF1A0 (MONREG_GenerateOutfitVariants, matching 0x6FCEAC65..0x6FCEAC88) */
    for (uint32_t slot = 0u; slot < (uint32_t)rec->poolCount; slot++) {
      pGenOutfits((void *)(uintptr_t)(pRoom + 0x6Cu),
                  (void *)(uintptr_t)(pMonReg + 0x14u + slot * 0x34u),
                  3);
    }

    /* 3. Real unhooked D2Game:0x6FC67A20 (REGPOP_PopulateRoomMonsters) */
    pPopulateRoom((void *)(uintptr_t)pGame, (void *)(uintptr_t)pRoom);

    /* 4. Deterministic ascending dwUnitId traversal (1 .. U32(pGame + 0x94)) & streaming SHA-256 */
    Sha256Ctx sha;
    sha256_init(&sha);

    uint32_t lastMonId = U32(pGame + 0x94u);
    uint16_t spawnedTotal = 0u, normalPack = 0u, partyMin = 0u, uniqBoss = 0u, bossMin = 0u, champs = 0u;

    for (uint32_t id = 1u; id <= lastMonId; id++) {
      uint32_t pUnit = lookup_monster_unit_by_id(pGame, id);
      if (pUnit == 0u) continue;
      if (U32(pUnit + 0x00u) != 1u) continue; /* UNIT_MONSTER */

      uint32_t pMonData = U32(pUnit + 0x14u);
      uint32_t pPath    = U32(pUnit + 0x2Cu);
      uint32_t pAiGen   = pMonData ? U32(pMonData + 0x28u) : 0u;
      uint32_t leaderGuid = pAiGen ? U32(pAiGen + 0x2Cu) : 0xFFFFFFFFu;
      uint8_t  monFlags   = pMonData ? U8(pMonData + 0x16u) : 0u;

      spawnedTotal++;
      if ((monFlags & 0x04u) != 0u) {
        champs++;
      } else if ((monFlags & 0x10u) != 0u) {
        bossMin++;
      } else if ((monFlags & 0x08u) != 0u) {
        uniqBoss++;
      } else if (leaderGuid != 0u && leaderGuid != 0xFFFFFFFFu && leaderGuid != id) {
        partyMin++;
      } else {
        normalPack++;
      }

      MonSpawnUnitSeqEntry entry;
      memset(&entry, 0, sizeof(entry));
      entry.dwUnitId = U32(pUnit + 0x0Cu);
      entry.classId  = (int16_t)U32(pUnit + 0x04u);
      entry.x        = pPath ? U16(pPath + 0x02u) : 0u;
      entry.y        = pPath ? U16(pPath + 0x06u) : 0u;
      entry.monFlags = monFlags;
      if (pMonData) {
        for (uint32_t k = 0; k < 9u; k++) {
          entry.umods[k] = U8(pMonData + 0x1Cu + k);
        }
        entry.nameSeed = U16(pMonData + 0x14u);
      }
      entry.mlvl       = (uint16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 12, 0);
      entry.ac         = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 31, 0);
      entry.maxHp      = pGetUnitStat((void *)(uintptr_t)pUnit, 7, 0);
      entry.exp        = pGetUnitStat((void *)(uintptr_t)pUnit, 13, 0);
      entry.fireRes    = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 39, 0);
      entry.lightRes   = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 41, 0);
      entry.coldRes    = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 43, 0);
      entry.poisRes    = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 45, 0);
      entry.hpRegen    = pGetUnitStat((void *)(uintptr_t)pUnit, 74, 0);
      entry.leaderGuid = leaderGuid;
      entry.unitSeedLo = U32(pUnit + 0x20u);
      entry.unitSeedHi = U32(pUnit + 0x24u);
      entry.physRes    = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 36, 0);
      entry.magRes     = (int16_t)pGetUnitStat((void *)(uintptr_t)pUnit, 37, 0);
      entry.animMode   = (uint16_t)U32(pUnit + 0x10u);

      sha256_update(&sha, (const uint8_t *)&entry, sizeof(entry));
    }

    sha256_final(&sha, rec->seqSha256);
    rec->spawnedTotal        = spawnedTotal;
    rec->normalPackMembers   = normalPack;
    rec->partyMinions        = partyMin;
    rec->uniqueBosses        = uniqBoss;
    rec->bossMinions         = bossMin;
    rec->champions           = champs;
    rec->finalSpawnedBosses  = U8(pMonReg + 0x2C8u);
    rec->finalRoomsPopulated = (uint8_t)U32(pMonReg + 0x08u);
    rec->monRegSpawnCount    = (uint16_t)U32(pMonReg + 0x2CCu);
    rec->outGameSeedLo       = U32(pGame + 0xD0u);
    rec->outGameSeedHi       = U32(pGame + 0xD4u);
    rec->outRoomSeedLo       = U32(pRoom + 0x6Cu);
    rec->outRoomSeedHi       = U32(pRoom + 0x70u);

    sumSpawned += spawnedTotal;
    sumNormal  += normalPack;
    sumParty   += partyMin;
    sumUniq    += uniqBoss;
    sumBossMin += bossMin;
    sumChamp   += champs;
    if (spawnedTotal > 0u) lvlSpawned[levelId] = 1u;
  }

  uint32_t nSpawnLvls = 0, nA1SpawnLvls = 0;
  for (uint32_t l = 1u; l <= 136u; l++) {
    if (lvlSpawned[l]) {
      nSpawnLvls++;
      if (l >= 2u && l <= 39u) nA1SpawnLvls++;
    }
  }

  FILE *fp = fopen(outPath, "wb");
  if (!fp) {
    fprintf(stderr, "[monspawn-emitter] failed to open output: %s\n", outPath);
    return 7;
  }
  D2TVHeader hdr;
  d2tv_init_header(&hdr, "MONSPAWN", sizeof(MonSpawnVectorRecord), MONSPAWN_COUNT, MONSPAWN_SEED);
  if (fwrite(&hdr, sizeof(hdr), 1, fp) != 1 ||
      fwrite(records, sizeof(MonSpawnVectorRecord), MONSPAWN_COUNT, fp) != MONSPAWN_COUNT) {
    fclose(fp);
    return 8;
  }
  fclose(fp);
  printf("[monspawn-emitter] wrote %u MONSPAWN records (%uB) to %s: "
         "spawnLvls=%u/136 (A1=%u/38) total=%llu normal=%llu party=%llu uniq=%llu bossMin=%llu champ=%llu\n",
         MONSPAWN_COUNT, (unsigned)sizeof(MonSpawnVectorRecord), outPath,
         nSpawnLvls, nA1SpawnLvls,
         (unsigned long long)sumSpawned, (unsigned long long)sumNormal,
         (unsigned long long)sumParty, (unsigned long long)sumUniq,
         (unsigned long long)sumBossMin, (unsigned long long)sumChamp);
  fflush(stdout);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
