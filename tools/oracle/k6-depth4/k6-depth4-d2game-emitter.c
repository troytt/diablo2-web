/*
 * k6-depth4-d2game-emitter.c — [K6] Depth Batch 4 Real-DLL Vector Deepening Emitter (23 VAs)
 *
 * Loads real Diablo II: Lord of Destruction v1.13c DLLs (Storm.dll, Fog.dll,
 * D2Lang.dll, D2CMP.dll, D2Common.dll, D2Net.dll, D2Game.dll) under headless Wine,
 * hydrates canonical sgptDataTables + D2Common .data/.bss + Items linker table
 * from d2game-datatbls-113c.img, hooks external OS/Fog/Storm/D2Net runtime
 * boundaries (zero internal D2Game jmp hooks), and emits strictly new,
 * non-asserting, multi-branch real-DLL differential vectors for the final 23
 * un-deepened D2Game.dll VAs in the Issue #2030 105-VA ledger:
 *   - Group 1: 7 Party / Player / Client functions
 *   - Group 2: 7 DRLG / Room / SUnit functions
 *   - Group 3: 6 Quests functions
 *   - Group 4: 2 Missiles + 1 Combat/SUnitDmg functions
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define D2COM_PREF_BASE   0x6FD50000u
#define D2GAME_PREF_BASE  0x6FC20000u

#define DATATBLS_BASE     0x20000000u
#define DATATBLS_SIZE     0x00800000u

#define HASH_VTABLE_ADDR  0x28000000u

#define STAGE_BASE        0x30000000u
#define STAGE_FIXED_SIZE  0x00009000u
#define STAGE_SETUP_BASE  0x30020000u
#define STAGE_CS_GAME     0x30078000u
#define STAGE_TOTAL_SIZE  0x00080000u

#define HEAP_BASE         0x40000000u
#define HEAP_SIZE         0x00200000u

/* Fixed staged object addresses inside 0x30000000..0x30008FFF */
#define STAGE_GAME        (STAGE_BASE + 0x0000u) /* 0x2000: D2GameStrc */
#define STAGE_CLIENT      (STAGE_BASE + 0x2000u) /* 0x0600: D2ClientStrc #0 */
#define STAGE_PKTNODE0    (STAGE_BASE + 0x2600u) /* 0x0210: D2PacketDataStrc #0 */
#define STAGE_PKTNODE1    (STAGE_BASE + 0x2810u) /* 0x0210: D2PacketDataStrc #1 */
#define STAGE_CLIENT1     (STAGE_BASE + 0x2A20u) /* 0x0580: D2ClientStrc #1 */
#define STAGE_UNIT0       (STAGE_BASE + 0x3000u) /* 0x0200: primary D2UnitStrc */
#define STAGE_UDATA0      (STAGE_BASE + 0x3200u) /* 0x0200: primary unit data */
#define STAGE_UNIT1       (STAGE_BASE + 0x3400u) /* 0x0200: secondary D2UnitStrc */
#define STAGE_UDATA1      (STAGE_BASE + 0x3600u) /* 0x0200: secondary unit data */
#define STAGE_UNIT2       (STAGE_BASE + 0x3800u) /* 0x0200: tertiary D2UnitStrc */
#define STAGE_UDATA2      (STAGE_BASE + 0x3A00u) /* 0x0200: tertiary unit data */
#define STAGE_PATH0       (STAGE_BASE + 0x4000u) /* 0x0300: path for UNIT0 */
#define STAGE_PATH1       (STAGE_BASE + 0x4300u) /* 0x0300: path for UNIT1 */
#define STAGE_PATH2       (STAGE_BASE + 0x4600u) /* 0x0300: path for UNIT2 */
#define STAGE_ROOM0       (STAGE_BASE + 0x5000u) /* 0x0100: D2ActiveRoomStrc #0 */
#define STAGE_ROOMEX0     (STAGE_BASE + 0x5100u) /* 0x0100: D2RoomExStrc #0 */
#define STAGE_LEVEL0      (STAGE_BASE + 0x5200u) /* 0x0200: D2DrlgLevelStrc #0 */
#define STAGE_ROOM1       (STAGE_BASE + 0x5400u) /* 0x0100: D2ActiveRoomStrc #1 */
#define STAGE_ROOMEX1     (STAGE_BASE + 0x5500u) /* 0x0100: D2RoomExStrc #1 */
#define STAGE_LEVEL1      (STAGE_BASE + 0x5600u) /* 0x0200: D2DrlgLevelStrc #1 */
#define STAGE_ACT0        (STAGE_BASE + 0x5800u) /* 0x0100: D2ActStrc #0 */
#define STAGE_ACT1        (STAGE_BASE + 0x5900u) /* 0x0100: D2ActStrc #1 */
#define STAGE_DRLG0       (STAGE_BASE + 0x5A00u) /* 0x0500: D2DrlgStrc #0 */
#define STAGE_PARTYCTRL   (STAGE_BASE + 0x6000u) /* 0x0100: D2PartyControlStrc */
#define STAGE_QUESTCTRL   (STAGE_BASE + 0x6100u) /* 0x0100: pQuestControl */
#define STAGE_QUEST0      (STAGE_BASE + 0x6200u) /* 0x0200: D2QuestDataStrc */
#define STAGE_QUESTEX0    (STAGE_BASE + 0x6400u) /* 0x0200: pQuestDataEx */
#define STAGE_QUESTARG    (STAGE_BASE + 0x6600u) /* 0x0100: D2QuestArgStrc */
#define STAGE_SCRATCH     (STAGE_BASE + 0x8000u) /* 0x1000: out-params / packets / ctx */

#define U32(addr) (*(volatile uint32_t *)((uintptr_t)(addr)))
#define U16(addr) (*(volatile uint16_t *)((uintptr_t)(addr)))
#define U8(addr)  (*(volatile uint8_t  *)((uintptr_t)(addr)))
#define S32(addr) (*(volatile int32_t  *)((uintptr_t)(addr)))
#define S16(addr) (*(volatile int16_t  *)((uintptr_t)(addr)))

#define MAX_STACK 14
#define MAX_EXTRA_CAPS 8

static HMODULE g_hStorm = NULL;
static HMODULE g_hFog   = NULL;
static HMODULE g_hCom   = NULL;
static HMODULE g_hNet   = NULL;
static HMODULE g_hGame  = NULL;
static uintptr_t g_com_rebase  = 0;
static uintptr_t g_game_rebase = 0;

static int g_in_setup_phase = 1;
static uint32_t g_setup_top = STAGE_SETUP_BASE;
static uint32_t g_heap_top  = HEAP_BASE;

static uint32_t g_fake_tick_count  = 0u;
static uint32_t g_fake_qpc_lo      = 0u;
static uint32_t g_fake_qpc_hi      = 0u;
static uint32_t g_d2net_send_ok    = 1u;
static uint32_t g_d2net_client_key = 0u;

typedef struct {
  uint32_t canonAddr;
  uint32_t len;
} ExtraCap;

static ExtraCap g_extra_caps[MAX_EXTRA_CAPS];
static uint32_t g_extra_cap_count = 0u;

static void add_extra_cap(uint32_t canonAddr, uint32_t len) {
  if (g_extra_cap_count < MAX_EXTRA_CAPS && len > 0u) {
    g_extra_caps[g_extra_cap_count].canonAddr = canonAddr;
    g_extra_caps[g_extra_cap_count].len       = len;
    g_extra_cap_count++;
  }
}

/* D2Common helper function pointers (resolved by ordinal on g_hCom) */
typedef void *(__stdcall *Com_CreateStatListEx_t)(void *pOwner, uint32_t flags, void *pfnCb, void *pGame);
typedef void  (__stdcall *Com_SetUnitStat_t)(void *pUnit, int32_t statId, int32_t val, int32_t layer);
typedef void *(__stdcall *Com_AllocStatList_t)(void *pPool, uint32_t flags, uint32_t timeout, int32_t uType, int32_t guid);
typedef int32_t(__stdcall *Com_SetStatIfValid_t)(void *pList, int32_t statId, int32_t val, uint32_t param);
typedef void  (__stdcall *Com_SetStatListState_t)(void *pList, int32_t state);
typedef void  (__stdcall *Com_MergeStatLists_t)(void *pUnit, void *pSubList, int32_t bType);
typedef void  (__stdcall *Com_ToggleGfxState_t)(void *pUnit, int32_t state, int32_t bSet);
typedef void *(__stdcall *Com_AllocSkillList_t)(void *pPool);
typedef void  (__stdcall *Com_SetSkillLevel_t)(void *pUnit, int32_t skId, int32_t lvl, int32_t bRem, int32_t u5, int32_t u6);
typedef void *(__stdcall *Com_AllocInventory_t)(void *pPool, void *pOwner);
typedef int32_t(__stdcall *Com_PlaceItemInBodyLoc_t)(void *pInv, void *pItem, int32_t bodyLoc);
typedef int32_t(__stdcall *Com_PlaceInGridCell_t)(void *pInv, void *pItem, int32_t x, int32_t y, int32_t invRecId, int32_t u6, int32_t page);

static Com_CreateStatListEx_t   fn_CreateStatListEx   = NULL;
static Com_SetUnitStat_t        fn_SetUnitStat        = NULL;
static Com_AllocStatList_t      fn_AllocStatList      = NULL;
static Com_SetStatIfValid_t     fn_SetStatIfValid     = NULL;
static Com_SetStatListState_t   fn_SetStatListState   = NULL;
static Com_MergeStatLists_t     fn_MergeStatLists     = NULL;
static Com_ToggleGfxState_t     fn_ToggleGfxState     = NULL;
static Com_AllocSkillList_t     fn_AllocSkillList     = NULL;
static Com_SetSkillLevel_t      fn_SetSkillLevel      = NULL;
static Com_AllocInventory_t     fn_AllocInventory     = NULL;
static Com_PlaceItemInBodyLoc_t fn_PlaceItemInBodyLoc = NULL;
static Com_PlaceInGridCell_t    fn_PlaceInGridCell    = NULL;

/* Discovered PAGEIMG item class IDs */
static uint32_t g_item_cap = 0u;
static uint32_t g_item_qui = 0u;
static uint32_t g_item_ssd = 0u;
static uint32_t g_item_ice = 0u;
static uint32_t g_item_bks = 0u;
static uint32_t g_item_qf2 = 0u;
static uint32_t g_item_qf1 = 0u;
static uint32_t g_item_qey = 0u;
static uint32_t g_item_qbr = 0u;
static uint32_t g_item_qhr = 0u;

/* ------------------------------- Generic Register+Stack Thunk & VEH */

uint32_t g_thunk_target = 0;
uint32_t g_thunk_nargs  = 0;
uint32_t g_thunk_args[MAX_STACK];
uint32_t g_thunk_in_eax = 0;
uint32_t g_thunk_in_ecx = 0;
uint32_t g_thunk_in_edx = 0;
uint32_t g_thunk_in_ebx = 0;
uint32_t g_thunk_in_esi = 0;
uint32_t g_thunk_in_edi = 0;

uint32_t g_thunk_out_eax    = 0;
uint32_t g_thunk_saved_esp  = 0;
uint32_t g_thunk_saved_ebp  = 0;
uint32_t g_thunk_esp_before = 0;
uint32_t g_thunk_esp_after  = 0;

volatile LONG g_thunk_in_call = 0;
volatile LONG g_thunk_faulted = 0;
uint32_t g_fault_code  = 0;
uint32_t g_fault_eip   = 0;
uint32_t g_fault_addr  = 0;
uint32_t g_assert_line = 0;
uint32_t g_assert_a2   = 0;
static uint32_t g_total_emitted = 0;

void thunk_resume(void);

__attribute__((naked)) static void thunk_invoke(void) {
  __asm__ volatile(
      "pushl %ebp\n\t"
      "pushl %ebx\n\t"
      "pushl %esi\n\t"
      "pushl %edi\n\t"
      "movl %esp, _g_thunk_saved_esp\n\t"
      "movl %ebp, _g_thunk_saved_ebp\n\t"
      "movl _g_thunk_nargs, %ecx\n\t"
      "1:\n\t"
      "testl %ecx, %ecx\n\t"
      "jz 2f\n\t"
      "decl %ecx\n\t"
      "pushl _g_thunk_args(,%ecx,4)\n\t"
      "jmp 1b\n\t"
      "2:\n\t"
      "leal -0x380(%esp), %edi\n\t"
      "xorl %eax, %eax\n\t"
      "movl $0xE0, %ecx\n\t"
      "cld\n\t"
      "rep stosl\n\t"
      "movl %esp, _g_thunk_esp_before\n\t"
      "movl _g_thunk_in_eax, %eax\n\t"
      "movl _g_thunk_in_ecx, %ecx\n\t"
      "movl _g_thunk_in_edx, %edx\n\t"
      "movl _g_thunk_in_ebx, %ebx\n\t"
      "movl _g_thunk_in_esi, %esi\n\t"
      "movl _g_thunk_in_edi, %edi\n\t"
      "call *_g_thunk_target\n\t"
      "movl %eax, _g_thunk_out_eax\n\t"
      "movl %esp, _g_thunk_esp_after\n\t"
      ".globl _thunk_resume\n\t"
      "_thunk_resume:\n\t"
      "movl _g_thunk_saved_esp, %esp\n\t"
      "movl _g_thunk_saved_ebp, %ebp\n\t"
      "popl %edi\n\t"
      "popl %esi\n\t"
      "popl %ebx\n\t"
      "popl %ebp\n\t"
      "ret\n\t");
}

static LONG WINAPI k6_veh(EXCEPTION_POINTERS *ep) {
  if (!g_thunk_in_call) return EXCEPTION_CONTINUE_SEARCH;
  DWORD code = ep->ExceptionRecord->ExceptionCode;
  if (code == EXCEPTION_ACCESS_VIOLATION ||
      code == EXCEPTION_INT_DIVIDE_BY_ZERO ||
      code == EXCEPTION_ILLEGAL_INSTRUCTION ||
      code == EXCEPTION_BREAKPOINT ||
      code == EXCEPTION_STACK_OVERFLOW ||
      code == EXCEPTION_PRIV_INSTRUCTION) {
    g_thunk_faulted = 1;
    g_fault_code    = (uint32_t)code;
    g_fault_eip     = (uint32_t)ep->ContextRecord->Eip;
    g_fault_addr    = (ep->ExceptionRecord->NumberParameters >= 2)
                          ? (uint32_t)ep->ExceptionRecord->ExceptionInformation[1]
                          : 0;
    ep->ContextRecord->Eip = (DWORD)(uintptr_t)&thunk_resume;
    ep->ContextRecord->Esp = (DWORD)g_thunk_saved_esp;
    ep->ContextRecord->Ebp = (DWORD)g_thunk_saved_ebp;
    return EXCEPTION_CONTINUE_EXECUTION;
  }
  return EXCEPTION_CONTINUE_SEARCH;
}

/* ------------------------------- Deterministic Allocator & Hooks */

typedef struct {
  uint32_t ptr;
  uint32_t size;
} AllocRec;

static AllocRec g_allocs[2048];
static uint32_t g_alloc_count = 0;

static void record_alloc(uint32_t ptr, uint32_t size) {
  if (g_alloc_count < 2048u) {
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
  uint32_t limit = g_in_setup_phase ? STAGE_CS_GAME : (HEAP_BASE + HEAP_SIZE);
  uint32_t p = (*cur + 3u) & ~3u;
  if (p + sz > limit) {
    fprintf(stderr, "[k6-depth4] allocator overflow (setup=%d size=%u)\n", g_in_setup_phase, sz);
    TerminateProcess(GetCurrentProcess(), 21);
  }
  if (p > *cur) {
    memset((void *)(uintptr_t)*cur, 0, p - *cur);
  }
  memset((void *)(uintptr_t)p, 0, sz);
  *cur = p + sz;
  record_alloc(p, sz);
  return (void *)(uintptr_t)p;
}

void record_fog_assert(void) {
  g_thunk_in_call = 0;
  g_thunk_faulted = 2;
  g_assert_line = g_assert_a2;
}

__attribute__((naked)) static void stub_fog_10024(void) {
  __asm__ volatile(
      "movl 12(%esp), %eax\n\t"
      "movl %eax, _g_assert_a2\n\t"
      "call _record_fog_assert\n\t"
      "jmp _thunk_resume\n\t");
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

static void __stdcall stub_d2net_10000(uint32_t dwClientId) {
  (void)dwClientId;
}
static uint32_t __stdcall stub_d2net_10002(uint32_t nZero, uint32_t dwClientId, void *pBuf, uint32_t nLen) {
  (void)nZero; (void)dwClientId; (void)pBuf;
  return g_d2net_send_ok ? nLen : 0u;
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
static void __stdcall stub_Sleep(DWORD ms)                      { (void)ms;  }
static DWORD __stdcall stub_GetTickCount(void)                  { return g_fake_tick_count; }
static void __stdcall stub_GetSystemTimeAsFileTime(FILETIME *lpOut) {
  if (lpOut) {
    /* 116444736000000000ULL = 1970-01-01T00:00:00Z -> CRT time(0) == 0 */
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

/* Storm TSHashTable<D2GameStrc> deterministic vtable callbacks (installed at HASH_VTABLE_ADDR) */
typedef struct {
  int32_t  linkOffset;
  uint32_t prev;
  uint32_t next;
} TSExplicitList;

static void __stdcall game_hash_dtor_stub(void *arg) { (void)arg; }

static void *__fastcall game_hash_alloc_node(
    void *self, void *unusedEdx, TSExplicitList *pBucket, uint32_t extraBytes, uint32_t flags) {
  (void)self; (void)unusedEdx; (void)flags;
  uint32_t totalSize = 0x1DF4u + extraBytes;
  uint8_t *node = (uint8_t *)bump_alloc(totalSize);
  uintptr_t headAddr = (uintptr_t)&pBucket->prev;
  uint32_t prevPtr = pBucket->prev;
  uint32_t *prevNextField = (prevPtr == (uint32_t)headAddr)
                                ? &pBucket->next
                                : (uint32_t *)(uintptr_t)(prevPtr + (uint32_t)pBucket->linkOffset + 4u);
  *(uint32_t *)(node + 0x04) = prevPtr;
  *(uint32_t *)(node + 0x08) = *prevNextField;
  *prevNextField = (uint32_t)(uintptr_t)node;
  pBucket->prev = (uint32_t)(uintptr_t)node;
  return node;
}

static void __fastcall game_hash_scalar_dtor(void *self, void *unusedEdx, uint32_t flags) {
  (void)self; (void)unusedEdx; (void)flags;
}
static void __fastcall game_hash_unlink_all(void *self, void *unusedEdx) {
  (void)self; (void)unusedEdx;
}

static void init_explicit_list_at(uint32_t addr, int32_t linkOffset) {
  uint32_t headAddr = addr + 4u;
  S32(addr + 0u) = linkOffset;
  U32(addr + 4u) = headAddr;
  U32(addr + 8u) = ~headAddr;
}

static uint32_t stage_game_hash_table(uint32_t hashMask, uint32_t nextHashKey) {
  uint32_t nBuckets = hashMask + 1u;
  uint32_t pTbl     = (uint32_t)(uintptr_t)bump_alloc(0x68u);
  uint32_t pBuckets = (uint32_t)(uintptr_t)bump_alloc(nBuckets * 12u);
  U32(pTbl + 0x00u) = HASH_VTABLE_ADDR;
  init_explicit_list_at(pTbl + 0x04u, 0x0C);
  U32(pTbl + 0x10u) = 0u;
  U32(pTbl + 0x14u) = nBuckets;
  U32(pTbl + 0x18u) = nBuckets;
  U32(pTbl + 0x1Cu) = pBuckets;
  U32(pTbl + 0x20u) = 4u;
  U32(pTbl + 0x24u) = hashMask;
  for (uint32_t i = 0; i < nBuckets; i++) {
    init_explicit_list_at(pBuckets + i * 12u, 0x04);
  }
  init_explicit_list_at(pTbl + 0x28u, 0x04);
  U32(pTbl + 0x34u) = 0x10u;
  init_explicit_list_at(pTbl + 0x38u, 0x10);
  U32(pTbl + 0x48u) = nextHashKey;
  U32(pTbl + 0x4Cu) = 0u;
  return pTbl;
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

static void install_hooks(void) {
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
      fprintf(stderr, "[k6-depth4] missing Fog.#%u\n", fogHooks[i].ord);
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
    if (orig) hook_module_iat_ptr(g_hGame, orig, stormHooks[i].fn);
  }
  struct { uint32_t ord; void *fn; } netHooks[] = {
    { 10000u, (void *)(uintptr_t)stub_d2net_10000 },
    { 10002u, (void *)(uintptr_t)stub_d2net_10002 },
    { 10015u, (void *)(uintptr_t)stub_d2net_10015 },
    { 10021u, (void *)(uintptr_t)stub_d2net_10021 },
  };
  for (size_t i = 0; i < sizeof(netHooks) / sizeof(netHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hNet, MAKEINTRESOURCEA(netHooks[i].ord));
    if (orig) hook_module_iat_ptr(g_hGame, orig, netHooks[i].fn);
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

/* ------------------------------- PAGEIMG Loader */

static void load_datatbls_img(const char *imgPath) {
  FILE *fp = fopen(imgPath, "rb");
  if (!fp) {
    fprintf(stderr, "[k6-depth4] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[k6-depth4] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  DWORD oldProt = 0;
  VirtualProtect((void *)(D2COM_PREF_BASE + 0x99000u + g_com_rebase), 0xA000u, PAGE_READWRITE, &oldProt);

  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[k6-depth4] short read at page %u\n", i);
      TerminateProcess(GetCurrentProcess(), 12);
    }
    uint32_t va = 0;
    memcpy(&va, pageBuf, 4);
    if (va >= DATATBLS_BASE && va < DATATBLS_BASE + DATATBLS_SIZE) {
      memcpy((void *)(uintptr_t)va, pageBuf + 4, 4096);
    } else if (va >= (D2COM_PREF_BASE + 0x99000u) && va < (D2COM_PREF_BASE + 0xA3000u)) {
      memcpy((void *)(uintptr_t)(va + g_com_rebase), pageBuf + 4, 4096);
    }
  }
  fclose(fp);
}

/* ------------------------------- Staged Arena Memory Serializer */

static char g_pre_json[524288];

static uint8_t read_canon_byte(uint32_t addr, uint32_t startAddr, uint32_t endAddr) {
  uint32_t aligned = addr & ~3u;
  if (g_game_rebase != 0 && aligned >= startAddr && aligned + 4u <= endAddr) {
    uint32_t lo = (uint32_t)(uintptr_t)g_hGame;
    uint32_t hi = lo + 0x130000u;
    uint32_t v = U32(aligned);
    if (v >= lo && v < hi && (v & 3u) == 0u) {
      v -= (uint32_t)g_game_rebase;
      return (uint8_t)((v >> ((addr & 3u) * 8u)) & 0xFFu);
    }
  }
  return U8(addr);
}

static void format_mem_runs_range(
    char *out, size_t cap, size_t *lenPtr, uint32_t startAddr, uint32_t endAddr, int *first, uint32_t displayDelta) {
  static const char hexChars[] = "0123456789abcdef";
  size_t len = *lenPtr;
  uint32_t a = startAddr;
  while (a < endAddr) {
    uint32_t chunkEnd = (a + 16u <= endAddr) ? (a + 16u) : endAddr;
    int nz = 0;
    for (uint32_t k = a; k < chunkEnd; k++) {
      if (read_canon_byte(k, startAddr, endAddr) != 0) { nz = 1; break; }
    }
    if (!nz) { a = chunkEnd; continue; }
    uint32_t runStart = a;
    uint32_t runEnd   = chunkEnd;
    while (runEnd < endAddr && (runEnd - runStart) < 512u) {
      uint32_t nextEnd = (runEnd + 16u <= endAddr) ? (runEnd + 16u) : endAddr;
      int nextNz = 0;
      for (uint32_t k = runEnd; k < nextEnd; k++) {
        if (read_canon_byte(k, startAddr, endAddr) != 0) { nextNz = 1; break; }
      }
      if (!nextNz) break;
      runEnd = nextEnd;
    }
    int n = snprintf(out + len, cap - len, "%s{\"addr\":\"0x%08X\",\"hex\":\"", (*first ? "" : ","), runStart - displayDelta);
    len += (size_t)n;
    *first = 0;
    for (uint32_t k = runStart; k < runEnd; k++) {
      uint8_t b = read_canon_byte(k, startAddr, endAddr);
      if (len + 4 >= cap) {
        fprintf(stderr, "[k6-depth4] stage json overflow\n");
        TerminateProcess(GetCurrentProcess(), 24);
      }
      out[len++] = hexChars[(b >> 4) & 0xFu];
      out[len++] = hexChars[b & 0xFu];
    }
    out[len++] = '"';
    out[len++] = '}';
    out[len] = '\0';
    a = runEnd;
  }
  *lenPtr = len;
}

static void capture_stage_json(char *out, size_t cap, uint32_t setupTop) {
  size_t len = 0;
  int first = 1;
  out[len++] = '[';
  out[len] = '\0';
  format_mem_runs_range(out, cap, &len, STAGE_BASE, STAGE_BASE + STAGE_FIXED_SIZE, &first, 0u);
  if (setupTop > STAGE_SETUP_BASE) {
    format_mem_runs_range(out, cap, &len, STAGE_SETUP_BASE, setupTop, &first, 0u);
  }
  for (uint32_t i = 0u; i < g_extra_cap_count; i++) {
    uint32_t liveAddr = g_extra_caps[i].canonAddr + (uint32_t)g_game_rebase;
    format_mem_runs_range(out, cap, &len, liveAddr, liveAddr + g_extra_caps[i].len, &first, (uint32_t)g_game_rebase);
  }
  out[len++] = ']';
  out[len] = '\0';
}

/* ------------------------------- Staged World Builders */

static uint32_t game_global_live(uint32_t canonVa) {
  return canonVa + (uint32_t)g_game_rebase;
}

static void reset_d2game_globals(void) {
  U32(game_global_live(D2GAME_PREF_BASE + 0x10D8BCu)) = 0u;
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x10E350u), 0, 0x08u);
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110200u), 0, 0x140u);
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110398u), 0, 0x20u);
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x1103B8u), 0, 0x800u);
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110C04u), 0, 0x1008u);
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x111C0Cu), 0, 0x40u);
  U32(game_global_live(D2GAME_PREF_BASE + 0x111F84u)) = 0u;
  memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x119FA0u), 0, 0x08u);
}

static void reset_case(void) {
  memset((void *)(uintptr_t)STAGE_BASE, 0, STAGE_FIXED_SIZE);
  reset_d2game_globals();
  g_in_setup_phase   = 1;
  g_setup_top        = STAGE_SETUP_BASE;
  g_heap_top         = HEAP_BASE;
  g_alloc_count      = 0u;
  g_extra_cap_count  = 0u;
  g_fake_tick_count  = 0u;
  g_fake_qpc_lo      = 0u;
  g_fake_qpc_hi      = 0u;
  g_d2net_send_ok    = 1u;
  g_d2net_client_key = 0u;

  U8(STAGE_GAME + 0x6Du)  = 0u;
  U32(STAGE_GAME + 0x70u) = 1u;
  U16(STAGE_GAME + 0x78u) = 100u;
  U32(STAGE_GAME + 0xA8u) = 250u;
  U32(STAGE_GAME + 0xD0u) = 0x13579BDFu;
  U32(STAGE_GAME + 0xD4u) = 0x0000029Au;

  U32(STAGE_PKTNODE0 + 0x204u) = STAGE_PKTNODE1;
  U32(STAGE_CLIENT + 0x1C0u)   = STAGE_PKTNODE0;
  U32(STAGE_CLIENT + 0x1A8u)   = STAGE_GAME;
}

static uint32_t stage_timer_queue(void) {
  uint32_t pTimer = (uint32_t)(uintptr_t)bump_alloc(0xA20u);
  uint32_t pChunk = (uint32_t)(uintptr_t)bump_alloc(0x7088u);
  for (uint32_t i = 0; i < 15u; i++) {
    U32(pChunk + i * 0x30u + 0x1Cu) = pChunk + (i + 1u) * 0x30u;
  }
  U32(pChunk + 0x7080u) = pChunk;
  U32(pTimer + 0xA1Cu)  = pChunk;
  U32(STAGE_GAME + 0xB8u) = pTimer;
  return pTimer;
}

static uint32_t stage_game_mon_region(uint32_t levelId) {
  uint32_t pReg = (uint32_t)(uintptr_t)bump_alloc(0x2E8u);
  U8(pReg + 0x00u) = 1u;
  U8(pReg + 0x01u) = 5u;
  U32(STAGE_GAME + 0xF0u + levelId * 4u) = pReg;
  if (levelId != 0u && U32(STAGE_GAME + 0xF0u) == 0u) {
    U32(STAGE_GAME + 0xF0u) = pReg;
  }
  return pReg;
}

static void stage_room(uint32_t pRoom, uint32_t pRoomEx, uint32_t pLevel, uint32_t levelId) {
  uint32_t pAct = (pRoom == STAGE_ROOM1) ? STAGE_ACT1 : STAGE_ACT0;
  U32(pAct + 0x08u)         = 1u;
  U32(pAct + 0x10u)         = pRoom;
  U32(pAct + 0x48u)         = STAGE_DRLG0;
  if (U32(STAGE_DRLG0 + 0x47Cu) == 0u) {
    U32(STAGE_DRLG0 + 0x47Cu) = pLevel;
  }
  for (uint32_t a = 0; a < 5u; a++) {
    if (U32(STAGE_GAME + 0xBCu + a * 4u) == 0u) {
      U32(STAGE_GAME + 0xBCu + a * 4u) = pAct;
    }
  }
  U32(pRoom + 0x10u)    = pRoomEx;
  U32(pRoom + 0x2Cu)    = pAct;
  U32(pRoom + 0x4Cu)    = 4800u;
  U32(pRoom + 0x50u)    = 4800u;
  U32(pRoom + 0x54u)    = 1000u;
  U32(pRoom + 0x58u)    = 1000u;
  U32(pRoom + 0x6Cu)    = 0x2468ACE1u;
  U32(pRoom + 0x70u)    = 0x0000029Au;
  U32(pRoomEx + 0x30u)  = pRoom;
  U32(pRoomEx + 0x34u)  = 998u;
  U32(pRoomEx + 0x38u)  = 998u;
  U32(pRoomEx + 0x3Cu)  = 6u;
  U32(pRoomEx + 0x40u)  = 6u;
  U32(pRoomEx + 0x58u)  = pLevel;
  U32(pLevel + 0x10u)   = pRoomEx;
  U32(pLevel + 0x1Cu)   = 998u;
  U32(pLevel + 0x20u)   = 998u;
  U32(pLevel + 0x24u)   = 6u;
  U32(pLevel + 0x28u)   = 6u;
  U32(pLevel + 0x1B4u)  = STAGE_DRLG0;
  U32(pLevel + 0x1C4u)  = 0x12345679u;
  U32(pLevel + 0x1C8u)  = 0x0000029Au;
  U32(pLevel + 0x1D0u)  = levelId;
}

static uint32_t stage_room_with_coll_rect(
    uint32_t pRoom, uint32_t pRoomEx, uint32_t pLevel, uint32_t levelId,
    uint32_t x0, uint32_t y0, uint32_t w, uint32_t h, uint16_t fillVal) {
  stage_room(pRoom, pRoomEx, pLevel, levelId);
  uint32_t pLog = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  U32(pLog + 0x00u) = 1u;
  U32(pRoomEx + 0x64u) = pLog;
  uint32_t ppNear = (uint32_t)(uintptr_t)bump_alloc(8u);
  U32(ppNear) = pRoom;
  U32(pRoom + 0x00u) = ppNear;
  U32(pRoom + 0x24u) = 1u;
  uint32_t pColl = (uint32_t)(uintptr_t)bump_alloc(0x28u);
  uint32_t pMap  = (uint32_t)(uintptr_t)bump_alloc(w * h * 2u);
  if (fillVal != 0u) {
    for (uint32_t i = 0u; i < w * h; i++) {
      U16(pMap + i * 2u) = fillVal;
    }
  }
  U32(pColl + 0x00u) = x0;
  U32(pColl + 0x04u) = y0;
  U32(pColl + 0x08u) = w;
  U32(pColl + 0x0Cu) = h;
  U32(pColl + 0x10u) = x0 / 5u;
  U32(pColl + 0x14u) = y0 / 5u;
  U32(pColl + 0x18u) = w / 5u;
  U32(pColl + 0x1Cu) = h / 5u;
  U32(pColl + 0x20u) = pMap;
  U32(pColl + 0x24u) = pMap + w * h * 2u;
  U32(pRoom + 0x20u) = pColl;
  U32(pRoom + 0x4Cu) = x0;
  U32(pRoom + 0x50u) = y0;
  U32(pRoom + 0x54u) = w;
  U32(pRoom + 0x58u) = h;
  U32(pRoom + 0x5Cu) = x0 / 5u;
  U32(pRoom + 0x60u) = y0 / 5u;
  U32(pRoom + 0x64u) = w / 5u;
  U32(pRoom + 0x68u) = h / 5u;
  U32(pRoomEx + 0x34u) = x0 / 5u;
  U32(pRoomEx + 0x38u) = y0 / 5u;
  U32(pRoomEx + 0x3Cu) = w / 5u;
  U32(pRoomEx + 0x40u) = h / 5u;
  return pMap;
}

static uint32_t stage_room_with_coll(uint32_t pRoom, uint32_t pRoomEx, uint32_t pLevel, uint32_t levelId) {
  return stage_room_with_coll_rect(pRoom, pRoomEx, pLevel, levelId, 4980u, 4980u, 64u, 64u, 0u);
}

static void stage_dynamic_path(uint32_t pUnit, uint32_t pPath, uint32_t pRoom, uint16_t x, uint16_t y) {
  U32(pUnit + 0x2Cu)  = pPath;
  U16(pPath + 0x00u)  = 0x8000u;
  U16(pPath + 0x02u)  = x;
  U16(pPath + 0x04u)  = 0x8000u;
  U16(pPath + 0x06u)  = y;
  U32(pPath + 0x1Cu)  = pRoom;
  U32(pPath + 0x30u)  = pUnit;
  U32(pPath + 0x48u)  = 1u;
  U32(pPath + 0x7Cu)  = 0x1800u;
}

static void stage_static_path(uint32_t pUnit, uint32_t pPath, uint32_t pRoom, int32_t x, int32_t y) {
  U32(pUnit + 0x2Cu) = pPath;
  U32(pPath + 0x00u) = pRoom;
  S32(pPath + 0x04u) = x;
  S32(pPath + 0x08u) = y;
  S32(pPath + 0x0Cu) = x;
  S32(pPath + 0x10u) = y;
}

static void insert_server_unit(uint32_t pGame, uint32_t pUnit) {
  static const uint32_t kHashOff[6] = { 0x1120u, 0x1320u, 0x1520u, 0x1920u, 0x1720u, 0x1B20u };
  uint32_t uType = U32(pUnit + 0x00u);
  if (uType >= 6u) return;
  uint32_t guid = U32(pUnit + 0x0Cu);
  uint32_t headAddr = (uType == 5u)
                          ? (pGame + kHashOff[uType])
                          : (pGame + kHashOff[uType] + ((guid & 0x7Fu) << 2));
  uint32_t prev = 0u;
  uint32_t cur = U32(headAddr);
  while (cur != 0u && U32(cur + 0x0Cu) > guid) {
    prev = cur;
    cur = U32(cur + 0xE4u);
  }
  U32(pUnit + 0xE4u) = cur;
  if (prev == 0u) U32(headAddr) = pUnit;
  else            U32(prev + 0xE4u) = pUnit;
}

static void link_unit_into_room(uint32_t pRoom, uint32_t pUnit) {
  uint32_t prevHead = U32(pRoom + 0x74u);
  U32(pUnit + 0xE8u) = prevHead;
  U32(pRoom + 0x74u) = pUnit;
}

static void stage_unit_common(
    uint32_t pUnit, uint32_t pUData, uint32_t pPath, uint32_t pRoom,
    uint32_t uType, uint32_t classId, uint32_t guid, uint32_t mode,
    uint16_t x, uint16_t y, uint32_t seedLo) {
  uint32_t pAct = (pRoom == STAGE_ROOM1) ? STAGE_ACT1 : STAGE_ACT0;
  U32(pUnit + 0x00u) = uType;
  U32(pUnit + 0x04u) = classId;
  U32(pUnit + 0x0Cu) = guid;
  U32(pUnit + 0x10u) = mode;
  U32(pUnit + 0x14u) = pUData;
  U8(pUnit + 0x18u)  = 0u;
  U32(pUnit + 0x1Cu) = pAct;
  U32(pUnit + 0x20u) = seedLo ? seedLo : 0x12345679u;
  U32(pUnit + 0x24u) = 0x0000029Au;
  U32(pUnit + 0x28u) = seedLo ? seedLo : 0x12345679u;
  U32(pUnit + 0x80u) = STAGE_GAME;
  U32(pUnit + 0xC4u) = 0x00000004u;
  if (pPath != 0u) {
    if (uType == 2u || uType == 4u || uType == 5u) {
      stage_static_path(pUnit, pPath, pRoom, (int32_t)x, (int32_t)y);
    } else {
      stage_dynamic_path(pUnit, pPath, pRoom, x, y);
    }
  }
  if (uType == 2u && pUData != 0u) {
    uint32_t pObjectsBase = U32(D2COM_PREF_BASE + 0xA0B94u + g_com_rebase);
    uint32_t nObjectsCnt  = U32(D2COM_PREF_BASE + 0xA0B98u + g_com_rebase);
    if (classId < nObjectsCnt) {
      U32(pUData + 0x00u) = pObjectsBase + classId * 0x1C0u;
    }
  }
  fn_CreateStatListEx((void *)(uintptr_t)pUnit, 0u, NULL, (void *)(uintptr_t)STAGE_GAME);
}

static void stage_monster_full(
    uint32_t pUnit, uint32_t pUData, uint32_t pPath, uint32_t pRoom,
    uint32_t classId, uint32_t guid, uint32_t mode,
    uint16_t x, uint16_t y, uint32_t seedLo) {
  if (U32(STAGE_GAME + 0xF0u) == 0u) {
    U32(STAGE_GAME + 0xF0u) = (uint32_t)(uintptr_t)bump_alloc(0x300u);
  }
  stage_unit_common(pUnit, pUData, pPath, pRoom, 1u, classId, guid, mode, x, y, seedLo);
  if (pUData != 0u) {
    uint32_t pTables  = U32(D2COM_PREF_BASE + 0x99E1Cu + g_com_rebase);
    uint32_t pMonBase = U32(pTables + 0xA78u);
    uint32_t nMonCnt  = U32(pTables + 0xA80u);
    if (classId < nMonCnt) {
      U32(pUData + 0x00u) = pMonBase + classId * 0x1A8u;
    }
    uint32_t pAiGen  = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pAiCtrl = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    U32(pAiGen + 0x14u) = 0u;
    U32(pUData + 0x28u) = pAiGen;
    U32(pUData + 0x2Cu) = pAiCtrl;
  }
}

static void stage_missile_unit(
    uint32_t pUnit, uint32_t pUData, uint32_t pPath, uint32_t pRoom,
    uint32_t misCls, uint32_t guid, uint16_t x, uint16_t y, uint32_t seedLo,
    int hasOwner, uint32_t ownerType, uint32_t ownerGuid,
    uint16_t skillId, uint16_t skillLvl, uint16_t totalFr, uint16_t remFr,
    uint32_t targetX, uint32_t targetY) {
  stage_unit_common(pUnit, pUData, pPath, pRoom, 3u, misCls, guid, 0u, x, y, seedLo);
  U16(pUData + 0x0Au) = skillId;
  U16(pUData + 0x0Cu) = skillLvl;
  U16(pUData + 0x0Eu) = totalFr;
  U16(pUData + 0x10u) = remFr;
  U32(pUData + 0x28u) = targetX;
  U32(pUData + 0x2Cu) = targetY;
  if (hasOwner) {
    U32(pUnit + 0x94u) = ownerType;
    U32(pUnit + 0x98u) = ownerGuid;
    U32(pUnit + 0xC8u) = (1u << 10);
  }
}

static void stage_player_quest_flags(uint32_t pPlayerData, uint32_t *outFlagBuf) {
  uint32_t pQRec = (uint32_t)(uintptr_t)bump_alloc(0x10u);
  uint32_t pBuf  = (uint32_t)(uintptr_t)bump_alloc(0x60u);
  U32(pQRec + 0x00u) = pBuf;
  U32(pQRec + 0x04u) = 0x60u;
  U32(pPlayerData + 0x10u) = pQRec;
  U32(pPlayerData + 0x14u) = pQRec;
  U32(pPlayerData + 0x18u) = pQRec;
  if (outFlagBuf) *outFlagBuf = pBuf;
}

static void set_quest_flag_bit(uint32_t pBuf, uint32_t questId, uint32_t bit) {
  uint32_t byteOff = questId * 2u + (bit >> 3);
  U8(pBuf + byteOff) |= (uint8_t)(1u << (bit & 7u));
}

static void link_player_client(uint32_t pUnit, uint32_t pUData, uint32_t pCli, uint32_t guid) {
  U32(pUData + 0x9Cu) = pCli;
  U32(pCli + 0x00u)   = guid;
  U32(pCli + 0x04u)   = 4u;
  U32(pCli + 0x16Cu)  = 0u;
  U32(pCli + 0x170u)  = guid;
  U32(pCli + 0x174u)  = pUnit;
  U32(pCli + 0x1A8u)  = STAGE_GAME;
  U32(pCli + 0x3D4u)  = 1u;
  if (U32(STAGE_GAME + 0x88u) == 0u) {
    U32(STAGE_GAME + 0x88u) = pCli;
  }
}

static void stage_client_pkt_pool(uint32_t pCli) {
  uint32_t n0 = (uint32_t)(uintptr_t)bump_alloc(0x210u);
  uint32_t n1 = (uint32_t)(uintptr_t)bump_alloc(0x210u);
  U32(n0 + 0x204u) = n1;
  U32(pCli + 0x1C0u) = n0;
  U32(pCli + 0x1A8u) = STAGE_GAME;
}

static uint32_t stage_statlist_state(
    uint32_t pTarget, uint32_t flags, int32_t stateId, uint32_t expireFrame, uint32_t skId, uint32_t skLvl) {
  void *pSl = fn_AllocStatList(NULL, flags, expireFrame, (int32_t)U32(pTarget + 0x00u), (int32_t)U32(pTarget + 0x0Cu));
  fn_SetStatListState(pSl, stateId);
  if (skId != 0u) U32((uintptr_t)pSl + 0x1Cu) = skId;
  if (skLvl != 0u) U32((uintptr_t)pSl + 0x20u) = skLvl;
  fn_MergeStatLists((void *)(uintptr_t)pTarget, pSl, 1);
  fn_ToggleGfxState((void *)(uintptr_t)pTarget, stateId, 1);
  return (uint32_t)(uintptr_t)pSl;
}

static uint32_t alloc_item_unit(uint32_t classId, uint32_t guid, uint32_t mode, uint32_t seedLo) {
  uint32_t pUnit  = (uint32_t)(uintptr_t)bump_alloc(0x100u);
  uint32_t pUData = (uint32_t)(uintptr_t)bump_alloc(0x100u);
  uint32_t pPath  = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  stage_unit_common(pUnit, pUData, pPath, STAGE_ROOM0, 4u, classId, guid, mode, 5000u, 5000u, seedLo);
  U32(pUData + 0x00u) = 2u; /* normal quality */
  U32(pUData + 0x04u) = seedLo ? seedLo : 0x12345679u;
  U32(pUData + 0x08u) = 0x0000029Au;
  U32(pUData + 0x10u) = seedLo ? seedLo : 0x12345679u;
  U32(pUData + 0x18u) = 0x00000010u; /* ITEMFLAG_IDENTIFIED */
  U32(pUData + 0x2Cu) = 10u;
  U16(pUData + 0x30u) = 100u;
  return pUnit;
}

static void attach_inv_item_raw(uint32_t pUnit, uint32_t pItem, uint8_t invPage, uint8_t bodyLoc, uint8_t nodePosOther) {
  uint32_t pInv = U32(pUnit + 0x60u);
  if (pInv == 0u) {
    pInv = (uint32_t)(uintptr_t)fn_AllocInventory(NULL, (void *)(uintptr_t)pUnit);
    U32(pUnit + 0x60u) = pInv;
  }
  uint32_t pItemData = U32(pItem + 0x14u);
  uint32_t oldFirst  = U32(pInv + 0x0Cu);
  U8(pItemData + 0x45u)  = invPage;
  U8(pItemData + 0x44u)  = bodyLoc;
  U32(pItemData + 0x5Cu) = pInv;
  U32(pItemData + 0x60u) = 0u;
  U32(pItemData + 0x64u) = oldFirst;
  U8(pItemData + 0x69u)  = nodePosOther;
  if (oldFirst != 0u) {
    U32(U32(oldFirst + 0x14u) + 0x60u) = pItem;
  } else {
    U32(pInv + 0x10u) = pItem;
  }
  U32(pInv + 0x0Cu) = pItem;
  U32(pInv + 0x14u) = U32(pInv + 0x14u) + 1u;
}

static void stage_quest_node(uint32_t questId, uint8_t bActive, uint8_t bStage) {
  uint32_t pQRec = (uint32_t)(uintptr_t)bump_alloc(0x10u);
  uint32_t pQBuf = (uint32_t)(uintptr_t)bump_alloc(0x60u);
  U32(pQRec + 0x00u)           = pQBuf;
  U32(pQRec + 0x04u)           = 0x60u;
  U32(STAGE_QUEST0 + 0x00u)    = questId;
  U32(STAGE_QUEST0 + 0x04u)    = STAGE_GAME;
  U8(STAGE_QUEST0 + 0x09u)     = bActive;
  U8(STAGE_QUEST0 + 0x0Cu)     = bStage;
  U32(STAGE_QUEST0 + 0x18u)    = STAGE_QUESTEX0;
  U32(STAGE_QUESTCTRL + 0x00u) = STAGE_QUEST0;
  U32(STAGE_QUESTCTRL + 0x08u) = 1u;
  U32(STAGE_QUESTCTRL + 0x0Cu) = pQRec;
  U32(STAGE_GAME + 0x10F4u)    = STAGE_QUESTCTRL;
}

static void stage_saveable_player(
    uint32_t pUnit, uint32_t pUData, uint32_t pPath, uint32_t pCli,
    uint32_t charClass, uint32_t guid, const char *charName, const char *acctName,
    int32_t level, int32_t strStat, uint32_t seedLo) {
  stage_unit_common(pUnit, pUData, pPath, STAGE_ROOM0, 0u, charClass, guid, 1u, 5000u, 5000u, seedLo);
  strncpy((char *)(uintptr_t)pUData, charName, 15);
  link_player_client(pUnit, pUData, pCli, guid);
  U8(pCli + 0x08u) = (uint8_t)charClass;
  strncpy((char *)(uintptr_t)(pCli + 0x0Du), charName, 15);
  strncpy((char *)(uintptr_t)(pCli + 0x1Du), acctName, 15);

  uint32_t qBuf = 0u;
  stage_player_quest_flags(pUData, &qBuf);
  set_quest_flag_bit(qBuf, 1u, 0u);

  for (uint32_t d = 0; d < 3u; d++) {
    uint32_t wp = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    U16(wp + 0x00u) = 0x0102u;
    U32(wp + 0x02u) = 0x00000001u | (d << 4);
    U32(pUData + 0x1Cu + d * 4u) = wp;

    uint32_t pIntro = (uint32_t)(uintptr_t)bump_alloc(0x08u);
    uint32_t pQHold = (uint32_t)(uintptr_t)bump_alloc(0x08u);
    uint32_t pQBuf  = (uint32_t)(uintptr_t)bump_alloc(0x10u);
    uint32_t pNHold = (uint32_t)(uintptr_t)bump_alloc(0x08u);
    uint32_t pNBuf  = (uint32_t)(uintptr_t)bump_alloc(0x10u);
    U32(pIntro + 0x00u) = pQHold; U32(pQHold) = pQBuf;
    U32(pIntro + 0x04u) = pNHold; U32(pNHold) = pNBuf;
    U32(pUData + 0x60u + d * 4u) = pIntro;
  }

  void *pSkList = fn_AllocSkillList(NULL);
  uint32_t skListAddr = (uint32_t)(uintptr_t)pSkList;
  U32(pUnit + 0xA8u) = skListAddr;
  fn_SetSkillLevel((void *)(uintptr_t)pUnit, 0, 1, 0, 0, 0);
  if (charClass == 1u) {
    fn_SetSkillLevel((void *)(uintptr_t)pUnit, 36, 3, 0, 0, 0);
  }
  uint32_t pFirstSk = U32(skListAddr + 0x04u);
  U32(skListAddr + 0x08u) = pFirstSk;
  U32(skListAddr + 0x0Cu) = pFirstSk;
  fn_AllocInventory(NULL, (void *)(uintptr_t)pUnit);
  fn_SetUnitStat((void *)(uintptr_t)pUnit, 12, level, 0);
  fn_SetUnitStat((void *)(uintptr_t)pUnit, 0, strStat, 0);
  fn_SetUnitStat((void *)(uintptr_t)pUnit, 6, 100 << 8, 0);
  fn_SetUnitStat((void *)(uintptr_t)pUnit, 7, 100 << 8, 0);
}

/* ------------------------------- Call Execution & Vector Writer */

typedef struct {
  uint32_t eax, ecx, edx, ebx, esi, edi;
  uint32_t nargs;
  uint32_t args[MAX_STACK];
  uint32_t calleePop;
} X86CallSpec;

static X86CallSpec make_call(void) {
  X86CallSpec s;
  memset(&s, 0, sizeof(s));
  return s;
}

static uint32_t invoke_setup_va(uint32_t canonVa, const X86CallSpec *spec) {
  g_thunk_target = (uint32_t)((canonVa - D2GAME_PREF_BASE) + (uintptr_t)g_hGame);
  g_thunk_in_eax = spec->eax;
  g_thunk_in_ecx = spec->ecx;
  g_thunk_in_edx = spec->edx;
  g_thunk_in_ebx = spec->ebx;
  g_thunk_in_esi = spec->esi;
  g_thunk_in_edi = spec->edi;
  g_thunk_nargs  = spec->nargs;
  for (uint32_t i = 0; i < spec->nargs; i++) {
    g_thunk_args[i] = spec->args[i];
  }
  g_thunk_out_eax = 0;
  g_thunk_faulted = 0;
  g_assert_line   = 0;
  g_thunk_in_call = 1;
  thunk_invoke();
  g_thunk_in_call = 0;
  if (g_thunk_faulted != 0) {
    fprintf(stderr, "[k6-depth4] setup helper 0x%08X faulted (%ld, line=%u)\n",
            canonVa, (long)g_thunk_faulted, g_assert_line);
    TerminateProcess(GetCurrentProcess(), 29);
  }
  return g_thunk_out_eax;
}

/* NOTE: Strictly rebases genuine D2Game pointers only — NEVER rewrites Wine ESP ranges! */
static void canonicalize_d2game_ptrs_range(uint32_t startAddr, uint32_t endAddr) {
  uint32_t lo = (uint32_t)(uintptr_t)g_hGame;
  uint32_t hi = lo + 0x130000u;
  uint32_t delta = (uint32_t)g_game_rebase;
  if (delta == 0u) return;
  for (uint32_t a = startAddr; a + 4u <= endAddr; a += 4u) {
    uint32_t v = U32(a);
    if (v >= lo && v < hi && (v & 3u) == 0u) {
      U32(a) = v - delta;
    }
  }
}

static FILE *g_out_fp = NULL;

static void run_and_emit(
    uint32_t canonVa,
    const char *fnName,
    int caseIdx,
    const char *label,
    const X86CallSpec *spec,
    const int64_t *tsArgs,
    uint32_t nTsArgs,
    uint32_t retMask,
    int expectAssert) {
  static char postJson[524288];
  static const char hexChars[] = "0123456789abcdef";

  uint32_t setupTop = (g_setup_top + 15u) & ~15u;
  capture_stage_json(g_pre_json, sizeof(g_pre_json), setupTop);

  g_in_setup_phase = 0;
  g_heap_top = HEAP_BASE;

  g_thunk_target = (uint32_t)((canonVa - D2GAME_PREF_BASE) + (uintptr_t)g_hGame);
  g_thunk_in_eax = spec->eax;
  g_thunk_in_ecx = spec->ecx;
  g_thunk_in_edx = spec->edx;
  g_thunk_in_ebx = spec->ebx;
  g_thunk_in_esi = spec->esi;
  g_thunk_in_edi = spec->edi;
  g_thunk_nargs  = spec->nargs;
  for (uint32_t i = 0; i < spec->nargs; i++) {
    g_thunk_args[i] = spec->args[i];
  }
  g_thunk_out_eax = 0;
  g_thunk_faulted = 0;
  g_assert_line   = 0;
  g_thunk_in_call = 1;

  thunk_invoke();
  g_thunk_in_call = 0;

  if (g_thunk_faulted == 1) {
    uintptr_t gameOff = (g_fault_eip >= (uintptr_t)g_hGame && g_fault_eip < (uintptr_t)g_hGame + 0x130000u)
                            ? (g_fault_eip - g_game_rebase)
                            : 0;
    fprintf(stderr,
            "[k6-depth4] HW FAULT at %s (0x%08X) case %d (%s): code=0x%08X eip=0x%08X (gameVA=0x%08lX) addr=0x%08X\n",
            fnName, canonVa, caseIdx, label, g_fault_code, g_fault_eip, (unsigned long)gameOff, g_fault_addr);
    TerminateProcess(GetCurrentProcess(), 30);
  }
  if (expectAssert && g_thunk_faulted != 2) {
    fprintf(stderr, "[k6-depth4] EXPECTED ASSERT did not fire at %s (0x%08X) case %d (%s)\n",
            fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 31);
  }
  if (!expectAssert && g_thunk_faulted == 2) {
    fprintf(stderr, "[k6-depth4] UNEXPECTED Fog.#10024 assert line %u at %s (0x%08X) case %d (%s)\n",
            g_assert_line, fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 32);
  }
  if (g_thunk_faulted == 0) {
    uint32_t actualPop = g_thunk_esp_after - g_thunk_esp_before;
    if (actualPop != spec->calleePop) {
      fprintf(stderr,
              "[k6-depth4] ESP MISMATCH at %s (0x%08X) case %d (%s): actualPop=0x%X expected=0x%X\n",
              fnName, canonVa, caseIdx, label, actualPop, spec->calleePop);
      TerminateProcess(GetCurrentProcess(), 33);
    }
  }

  canonicalize_d2game_ptrs_range(STAGE_BASE, STAGE_BASE + STAGE_FIXED_SIZE);
  if (setupTop > STAGE_SETUP_BASE) {
    canonicalize_d2game_ptrs_range(STAGE_SETUP_BASE, setupTop);
  }
  if (g_heap_top > HEAP_BASE) {
    canonicalize_d2game_ptrs_range(HEAP_BASE, g_heap_top);
  }
  capture_stage_json(postJson, sizeof(postJson), setupTop);

  fprintf(g_out_fp,
          "{\"va\":\"0x%08X\",\"name\":\"%s\",\"caseIdx\":%d,\"label\":\"%s\",\"tsArgs\":[",
          canonVa, fnName, caseIdx, label);
  for (uint32_t i = 0; i < nTsArgs; i++) {
    fprintf(g_out_fp, "%s%lld", (i == 0 ? "" : ","), (long long)tsArgs[i]);
  }
  uint32_t maskedRet = g_thunk_out_eax & retMask;
  if (g_game_rebase != 0 && retMask == 0xFFFFFFFFu) {
    uint32_t lo = (uint32_t)(uintptr_t)g_hGame;
    if (maskedRet >= lo && maskedRet < lo + 0x130000u) {
      maskedRet -= (uint32_t)g_game_rebase;
    }
  }
  fprintf(g_out_fp, "],\"extraCaps\":[");
  for (uint32_t i = 0u; i < g_extra_cap_count; i++) {
    fprintf(g_out_fp, "%s{\"addr\":\"0x%08X\",\"len\":%u}",
            (i == 0u ? "" : ","), g_extra_caps[i].canonAddr, g_extra_caps[i].len);
  }
  fprintf(g_out_fp,
          "],\"retMask\":\"0x%08X\",\"asserted\":%s,\"assertLine\":%u,\"ret\":\"0x%08X\","
          "\"setupTop\":\"0x%08X\",\"preMem\":%s,\"postMem\":%s,\"heapTop\":\"0x%08X\",\"heapHex\":\"",
          retMask,
          (g_thunk_faulted == 2 ? "true" : "false"),
          (g_thunk_faulted == 2 ? g_assert_line : 0u),
          maskedRet,
          setupTop,
          g_pre_json,
          postJson,
          g_heap_top);
  for (uint32_t a = HEAP_BASE; a < g_heap_top; a++) {
    uint32_t off = a - HEAP_BASE;
    if (off > 0u && (off & 63u) == 0u) fputc(' ', g_out_fp);
    uint8_t b = U8(a);
    fputc(hexChars[(b >> 4) & 0xFu], g_out_fp);
    fputc(hexChars[b & 0xFu], g_out_fp);
  }
  fprintf(g_out_fp, "\"}\n");
  g_total_emitted++;
}

typedef struct {
  uint32_t dwCode;
  int32_t  nRow;
} TxtLinkNode;

typedef struct {
  int32_t      nRecords;
  uint32_t     dwPad;
  TxtLinkNode *pNodes;
} TxtLinkHeader;

static TxtLinkNode   g_items_txtlink_nodes[1024];
static TxtLinkHeader g_items_txtlink;

static void discover_table_ids(void) {
  reset_case();
  uint32_t nItems = U32(D2COM_PREF_BASE + 0x9FB94u + g_com_rebase);
  uint32_t pItems = U32(D2COM_PREF_BASE + 0x9FB98u + g_com_rebase);
  int32_t  nLink  = 0;
  for (uint32_t id = 0; id < nItems; id++) {
    uint32_t code = U32(pItems + id * 0x1A8u + 0x80u);
    if (!g_item_cap && code == 0x20706163u) g_item_cap = id;
    if (!g_item_qui && code == 0x20697571u) g_item_qui = id;
    if (!g_item_ssd && code == 0x20647373u) g_item_ssd = id;
    if (!g_item_ice && code == 0x20656369u) g_item_ice = id;
    if (!g_item_bks && code == 0x20736b62u) g_item_bks = id;
    if (!g_item_qf2 && code == 0x20326671u) g_item_qf2 = id;
    if (!g_item_qf1 && code == 0x20316671u) g_item_qf1 = id;
    if (!g_item_qey && code == 0x20796571u) g_item_qey = id;
    if (!g_item_qbr && code == 0x20726271u) g_item_qbr = id;
    if (!g_item_qhr && code == 0x20726871u) g_item_qhr = id;
    if (nLink < 1024) {
      int32_t pos = nLink;
      while (pos > 0 && g_items_txtlink_nodes[pos - 1].dwCode > code) {
        g_items_txtlink_nodes[pos] = g_items_txtlink_nodes[pos - 1];
        pos--;
      }
      g_items_txtlink_nodes[pos].dwCode = code;
      g_items_txtlink_nodes[pos].nRow   = (int32_t)id;
      nLink++;
    }
  }
  g_items_txtlink.nRecords = nLink;
  g_items_txtlink.dwPad    = 0;
  g_items_txtlink.pNodes   = g_items_txtlink_nodes;
  U32(D2COM_PREF_BASE + 0x9FF6Cu + g_com_rebase) = (uint32_t)(uintptr_t)&g_items_txtlink;
  if (!g_item_cap || !g_item_qui || !g_item_ssd || !g_item_ice || !g_item_bks ||
      !g_item_qf2 || !g_item_qf1 || !g_item_qey || !g_item_qbr || !g_item_qhr) {
    fprintf(stderr, "[k6-depth4] missing item class ID(s): cap=%u qui=%u ssd=%u ice=%u bks=%u qf2=%u qf1=%u qey=%u qbr=%u qhr=%u\n",
            g_item_cap, g_item_qui, g_item_ssd, g_item_ice, g_item_bks,
            g_item_qf2, g_item_qf1, g_item_qey, g_item_qbr, g_item_qhr);
    TerminateProcess(GetCurrentProcess(), 25);
  }
}

/* ============================================================================
 * GROUP 1: 7 VAs — Party / Player / Client
 * ============================================================================ */

static void emit_group_1_party_player_client(void) {
  X86CallSpec c;
  int64_t ts[12];

  /* [01/23] 0x6FC4C2D0 GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c
   * (eax=dwArenaFlags, s0..s10 = 11 args, ret 0x2C) */
  {
    static const char *const kLabels[4] = {
      "sp_classic_hardcore_seed_a",
      "tcpip_nm_ladder_pala",
      "tcpip_hell_barb_arena4",
      "sp_exp_necro_slot2_preocc",
    };
    static const char *const kGameNames[4] = { "D4SpHc", "D4NmTcp", "D4Hell", "D4Slot2" };
    static const char *const kCharNames[4] = { "AmaHc", "PalNm", "BarbHl", "NecroS2" };
    static const uint32_t kArena[4]  = { 0x00000800u, 0x00100000u, 0x00300004u, 0x00100000u };
    static const uint32_t kType[4]   = { 1u, 2u, 2u, 1u };
    static const uint32_t kCls[4]    = { 0u, 3u, 4u, 2u };
    static const uint32_t kDiff[4]   = { 0u, 1u, 2u, 0u };
    static const uint32_t kTmpl[4]   = { 0u, 1u, 0u, 0u };
    static const uint32_t kLoc[4]    = { 0u, 0u, 1u, 0u };
    static const uint32_t kSeed[4]   = { 0x13572468u, 0x24681357u, 0xCAFEBABEu, 0x0001A2B3u };
    static const uint32_t kKey[4]    = { 1u, 2u, 4u, 7u };

    for (int k = 0; k < 4; k++) {
      reset_case();
      U32(game_global_live(D2GAME_PREF_BASE + 0x10E350u)) = 1u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x10E354u)) = kSeed[k];
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C18u)) = 1u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C3Cu)) = 0u;
      U8(game_global_live(D2GAME_PREF_BASE + 0x111C30u))  = 1u;
      uint32_t pTbl = stage_game_hash_table(7u, kKey[k]);
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C24u)) = pTbl;
      if (k == 3) {
        U32(game_global_live(D2GAME_PREF_BASE + 0x110C04u) + 4u) = 1u;
      }
      add_extra_cap(D2GAME_PREF_BASE + 0x10E350u, 0x08u);
      add_extra_cap(D2GAME_PREF_BASE + 0x110C04u, 0x20u);
      add_extra_cap(D2GAME_PREF_BASE + 0x110398u, 0x10u);
      add_extra_cap(D2GAME_PREF_BASE + 0x1103B8u, 0x800u);
      add_extra_cap(D2GAME_PREF_BASE + 0x111C18u, 0x30u);

      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x00u), kGameNames[k]);
      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x40u), kCharNames[k]);

      c = make_call();
      c.eax = kArena[k];
      c.nargs = 11;
      c.args[0]  = 2u + (uint32_t)k;
      c.args[1]  = STAGE_SCRATCH + 0x00u;
      c.args[2]  = kType[k];
      c.args[3]  = kCls[k];
      c.args[4]  = STAGE_SCRATCH + 0x40u;
      c.args[5]  = 0u;
      c.args[6]  = kTmpl[k];
      c.args[7]  = kDiff[k];
      c.args[8]  = kLoc[k];
      c.args[9]  = 0u;
      c.args[10] = 0u;
      c.calleePop = 0x2Cu;
      ts[0] = (int64_t)c.eax;
      for (int i = 0; i < 11; i++) ts[i + 1] = (int64_t)c.args[i];
      run_and_emit(0x6FC4C2D0u, "GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c",
                   k, kLabels[k], &c, ts, 12, 0u, 0);
    }
  }

  /* [02/23] 0x6FC4C570 GAME_CreateMultiClientGame_6FC4C570_113c (s0..s7 = 8 args, ret 0x20) */
  {
    static const char *const kLabels[4] = {
      "mc_classic_norm_pw_desc",
      "mc_exp_nm_hc_flags",
      "mc_exp_hell_ladder",
      "mc_slot1_preocc_picks_slot2",
    };
    static const char *const kName[4] = { "mc_d4a", "mc_d4b", "mc_d4c", "mc_d4d" };
    static const char *const kPass[4] = { "p4a", "", "sec4c", "pw4d" };
    static const char *const kDesc[4] = { "da", "db", "", "dd" };
    static const uint32_t kArena[4]   = { 0x00000000u, 0x00101800u, 0x00302000u, 0x00100000u };
    static const uint32_t kSeed[4]    = { 0x31415926u, 0x27182818u, 0x16180339u, 0x14142135u };
    static const uint32_t kKey[4]     = { 1u, 2u, 5u, 8u };

    for (int k = 0; k < 4; k++) {
      reset_case();
      U32(game_global_live(D2GAME_PREF_BASE + 0x10E350u)) = 1u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x10E354u)) = kSeed[k];
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C3Cu)) = 0u;
      uint32_t pTbl = stage_game_hash_table(7u, kKey[k]);
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C24u)) = pTbl;
      if (k == 3) {
        U32(game_global_live(D2GAME_PREF_BASE + 0x110C04u) + 4u) = 1u;
      }
      add_extra_cap(D2GAME_PREF_BASE + 0x10E350u, 0x08u);
      add_extra_cap(D2GAME_PREF_BASE + 0x110C04u, 0x20u);
      add_extra_cap(D2GAME_PREF_BASE + 0x110398u, 0x10u);
      add_extra_cap(D2GAME_PREF_BASE + 0x111C24u, 0x20u);

      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x00u), kName[k]);
      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x20u), kPass[k]);
      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x40u), kDesc[k]);
      uint32_t pOutSlot = STAGE_SCRATCH + 0x80u;

      c = make_call();
      c.nargs = 8;
      c.args[0] = STAGE_SCRATCH + 0x00u;
      c.args[1] = STAGE_SCRATCH + 0x20u;
      c.args[2] = STAGE_SCRATCH + 0x40u;
      c.args[3] = kArena[k];
      c.args[4] = (k == 1) ? 2u : (k == 0 ? 1u : 0u);
      c.args[5] = (uint32_t)(k + 2);
      c.args[6] = (uint32_t)(k & 3);
      c.args[7] = pOutSlot;
      c.calleePop = 0x20u;
      for (int i = 0; i < 8; i++) ts[i] = (int64_t)c.args[i];
      run_and_emit(0x6FC4C570u, "GAME_CreateMultiClientGame_6FC4C570_113c",
                   k, kLabels[k], &c, ts, 8, 0xFFFFFFFFu, 0);
    }
  }

  /* [03/23] 0x6FC6AE90 CLIENTS_BuildPlayerPortraitDescString_6FC6AE90_113c (eax=pOutBuf, ecx=pClient) */
  {
    static const char *const kLabels[4] = {
      "valid_sorc_lvl42_softcore_exp",
      "valid_pal_lvl85_hc_dead_flag0c",
      "flag3d4_clear_live_unit_with_equip",
      "invalid_flags_wipes_outbuf",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
      uint32_t cls   = (k == 0) ? 1u : (k == 1 ? 3u : (k == 2 ? 4u : 0u));
      uint32_t mode  = (k == 1) ? 0x11u : 1u;
      int32_t  level = (k == 0) ? 42 : (k == 1 ? 85 : (k == 2 ? 60 : 10));
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, cls, 10u, mode, 5000u, 5000u, 5001u + (uint32_t)k);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, level, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);

      U32(STAGE_CLIENT + 0x16Cu) = 0u;
      U32(STAGE_CLIENT + 0x170u) = 10u;
      U32(STAGE_CLIENT + 0x174u) = STAGE_UNIT0;
      U32(STAGE_CLIENT + 0x1A8u) = STAGE_GAME;
      U8(STAGE_CLIENT + 0x3D4u)  = (k == 2) ? 0u : 1u;
      U16(STAGE_CLIENT + 0x0Au)  = (k == 0) ? 0x20u : (k == 1 ? 0x24u : (k == 2 ? 0x20u : 0x01u));
      U16(STAGE_CLIENT + 0x45Eu) = (uint16_t)(k + 1);
      U8(STAGE_CLIENT + 0x480u)  = (k == 0) ? 1u : 0u;
      U8(STAGE_CLIENT + 0x481u)  = (k == 1) ? 2u : 0u;
      U8(STAGE_CLIENT + 0x482u)  = (k == 2) ? 3u : 0u;
      U32(STAGE_CLIENT + 0x460u) = 0u;

      if (k == 2) {
        void *pInv = fn_AllocInventory(NULL, (void *)(uintptr_t)STAGE_UNIT0);
        U32(STAGE_UNIT0 + 0x60u) = (uint32_t)(uintptr_t)pInv;
        uint32_t helm  = alloc_item_unit(g_item_cap, 201u, 1u, 5101u);
        uint32_t armor = alloc_item_unit(g_item_qui, 202u, 1u, 5102u);
        uint32_t weap  = alloc_item_unit(g_item_ssd, 203u, 1u, 5103u);
        fn_PlaceItemInBodyLoc(pInv, (void *)(uintptr_t)helm,  1);
        fn_PlaceItemInBodyLoc(pInv, (void *)(uintptr_t)armor, 3);
        fn_PlaceItemInBodyLoc(pInv, (void *)(uintptr_t)weap,  4);
      }

      uint32_t pOut = STAGE_SCRATCH;
      memset((void *)(uintptr_t)pOut, 0x5A, 0x30u);
      c = make_call();
      c.eax = pOut; c.ecx = STAGE_CLIENT; c.calleePop = 0u;
      ts[0] = pOut; ts[1] = STAGE_CLIENT;
      run_and_emit(0x6FC6AE90u, "CLIENTS_BuildPlayerPortraitDescString_6FC6AE90_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [04/23] 0x6FC74000 PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000_113c
   * (ecx=bUnkFlag, edx=pPlayerUnit, s0..s5, ret 0x18) */
  {
    static const char *const kLabels[4] = {
      "unchanged_save_dedup_ret0",
      "cached_checksum_match_body_diff_commits",
      "cached_size_mismatch_commits",
      "diff_class_ama_lvl25_bUnk1_commits",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
      U32(game_global_live(D2GAME_PREF_BASE + 0x10D8BCu)) = 1u; /* gbSaveEnabled */
      U32(game_global_live(D2GAME_PREF_BASE + 0x111C3Cu)) = 0u; /* gpServerCallbackTable */
      U32(game_global_live(D2GAME_PREF_BASE + 0x111F84u)) = 0u; /* gdwUnchangedSaves */
      add_extra_cap(D2GAME_PREF_BASE + 0x10D8BCu, 0x04u);
      add_extra_cap(D2GAME_PREF_BASE + 0x111F84u, 0x04u);

      uint32_t cls   = (k == 3) ? 0u : 1u;
      int32_t  lvl   = (k == 3) ? 25 : 15;
      int32_t  strV  = (k == 3) ? 40 : 25;
      const char *ch = (k == 3) ? "AmaRealm" : "SorcDedup";
      stage_saveable_player(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_CLIENT,
                            cls, 10u + (uint32_t)k, ch, "AcctD4", lvl, strV, 6901u + (uint32_t)k);

      uint32_t bUnkFlag  = (k == 3) ? 1u : 0u;
      uint32_t bSaveMerc = (k == 3) ? 1u : 0u;
      if (k <= 2) {
        /* Pre-serialize player in setup phase to populate pClient cached save buffer & checksum */
        uint32_t pCached  = (uint32_t)(uintptr_t)bump_alloc(0x2000u);
        uint32_t pOutSz   = (uint32_t)(uintptr_t)bump_alloc(0x10u);
        X86CallSpec sc = make_call();
        sc.ecx = STAGE_UNIT0;
        sc.edx = STAGE_GAME;
        sc.nargs = 5;
        sc.args[0] = pCached;
        sc.args[1] = pOutSz;
        sc.args[2] = 0x2000u;
        sc.args[3] = bUnkFlag;
        sc.args[4] = bSaveMerc;
        sc.calleePop = 0x14u;
        invoke_setup_va(D2GAME_PREF_BASE + 0xEC7F0u, &sc);
        uint32_t nSz = U32(pOutSz);

        X86CallSpec cc = make_call();
        cc.esi = pCached;
        cc.nargs = 1;
        cc.args[0] = nSz;
        cc.calleePop = 4u;
        uint32_t cksum = invoke_setup_va(D2GAME_PREF_BASE + 0x53170u, &cc);

        if (k == 0) {
          /* Mutate ignored timestamp field +0x30 (ver > 0x5b) -> still deduplicates! */
          U32(pCached + 0x30u) = 0x11223344u;
        } else if (k == 1) {
          /* Mutate a non-ignored byte inside cached save -> checksum matches, memcmp fails! */
          U8(pCached + 0x18u) ^= 0x01u;
        }
        U32(STAGE_CLIENT + 0x17Cu) = pCached;
        U32(STAGE_CLIENT + 0x180u) = (k == 2) ? (nSz - 4u) : nSz;
        U32(STAGE_CLIENT + 0x18Cu) = cksum;
      }

      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x00u), "AcctD4");
      strcpy((char *)(uintptr_t)(STAGE_SCRATCH + 0x20u), ch);
      c = make_call();
      c.ecx = bUnkFlag; c.edx = STAGE_UNIT0;
      c.nargs = 6;
      c.args[0] = STAGE_GAME;
      c.args[1] = STAGE_SCRATCH + 0x00u;
      c.args[2] = STAGE_SCRATCH + 0x20u;
      c.args[3] = 0x7770u + (uint32_t)k;
      c.args[4] = bSaveMerc;
      c.args[5] = 0x45670000u + (uint32_t)k;
      c.calleePop = 0x18u;
      ts[0] = (int64_t)c.ecx; ts[1] = STAGE_UNIT0;
      for (int i = 0; i < 6; i++) ts[i + 2] = (int64_t)c.args[i];
      run_and_emit(0x6FC74000u, "PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000_113c",
                   k, kLabels[k], &c, ts, 8, 0xFFFFFFFFu, 0);
    }
  }

  /* [05/23] 0x6FC93570 D2Game_6FC93570_113c (ecx=pGame, edx=pPlayer, s0=0, s1=0, ret 8) */
  {
    static const char *const kLabels[5] = {
      "trade_state_5_to_6_ev0d",
      "trade_state_6_to_3_clear_flags",
      "trade_state_9_to_10_ev0d",
      "trade_state_11_wait_ev0d",
      "trade_state_12_to_13_ev0d",
    };
    static const uint32_t kStates[5] = { 5u, 6u, 9u, 11u, 12u };
    for (int k = 0; k < 5; k++) {
      reset_case();
      stage_timer_queue();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 0u, 1u, 1u, 5000u, 5000u, 5501u + (uint32_t)k);
      U32(STAGE_UNIT0 + 0xC8u)  = 0x00C00000u;
      U32(STAGE_UDATA0 + 0x5Cu) = STAGE_SCRATCH + 0x100u;
      U32(STAGE_UDATA0 + 0x50u) = kStates[k];
      U32(STAGE_SCRATCH + 0x114u) = (k == 3) ? 10u : 0u; /* >= tick(0) for state 11 */
      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
      c.nargs = 2; c.args[0] = 0u; c.args[1] = 0u; c.calleePop = 8u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = 0; ts[3] = 0;
      run_and_emit(0x6FC93570u, "D2Game_6FC93570_113c",
                   k, kLabels[k], &c, ts, 4, 0u, 0);
    }
  }

  /* [06/23] 0x6FCBC270 PARTY_DistributeGoldPickupAndReturnRemainder_6FCBC270_113c (s0=pGame, s1=pPlayer, s2=amt, ret 12) */
  {
    static const char *const kLabels[4] = {
      "three_party_same_level_remainder",
      "teammate_near_cap_leftover_to_picker",
      "teammate_different_level_excluded",
      "both_capped_returns_nonzero_remainder",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
      if (k == 2) {
        stage_room(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, 2u);
      }
      int32_t lvl   = (k == 0) ? 10 : 1;
      int32_t g0    = (k == 3) ? 9990 : 0;
      int32_t g1    = (k == 1) ? 9980 : (k == 3 ? 9995 : 0);
      uint32_t amt  = (k == 2) ? 120u : 100u;

      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5000u, 5000u, 6101u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, lvl, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 14, g0, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);

      uint32_t r1 = (k == 2) ? STAGE_ROOM1 : STAGE_ROOM0;
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, r1, 0u, 1u, 2u, 1u, 5000u, 5000u, 6102u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, lvl, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 14, g1, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);

      uint32_t pParty = STAGE_PARTYCTRL + 0x20u;
      uint32_t pMem0  = STAGE_PARTYCTRL + 0x40u;
      uint32_t pMem1  = STAGE_PARTYCTRL + 0x50u;
      uint32_t pMem2  = STAGE_PARTYCTRL + 0x60u;
      U32(STAGE_GAME + 0x1D2Cu)    = STAGE_PARTYCTRL;
      U32(STAGE_PARTYCTRL + 0x04u) = pParty;
      U16(pParty + 0x00u)          = 1u;
      U32(pParty + 0x04u)          = pMem0;
      U32(pMem0 + 0x00u)           = 1u;
      U32(pMem0 + 0x04u)           = pMem1;
      U32(pMem1 + 0x00u)           = 2u;

      if (k == 0) {
        stage_unit_common(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, 0u, 2u, 3u, 1u, 5000u, 5000u, 6103u);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 12, lvl, 0);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 14, 0, 0);
        insert_server_unit(STAGE_GAME, STAGE_UNIT2);
        U32(pMem1 + 0x04u) = pMem2;
        U32(pMem2 + 0x00u) = 3u;
      }

      c = make_call();
      c.nargs = 3; c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = amt; c.calleePop = 12u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = (int64_t)amt;
      run_and_emit(0x6FCBC270u, "PARTY_DistributeGoldPickupAndReturnRemainder_6FCBC270_113c",
                   k, kLabels[k], &c, ts, 3, 0xFFFFFFFFu, 0);
    }
  }

  /* [07/23] 0x6FCEC030 PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c
   * (eax=pPlayer, ecx=pUnit, s0=bForceSync, ret 4, u32) */
  {
    static const char *const kLabels[5] = {
      "sub_10pct_delta_skips_sync_ret0",
      "dead_life0_prev_nonzero_skips_ret0",
      "packet_0x18_regen_change_ret1",
      "packet_0x96_walk_verify_coord_drift_ret1",
      "packet_0x95_mana_only_drop_ret1",
    };
    for (int k = 0; k < 5; k++) {
      reset_case();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 10u, 1u, 5000u, 5000u, 6701u + (uint32_t)k);
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 10u);
      stage_client_pkt_pool(STAGE_CLIENT);

      int32_t curLife = (k == 0) ? 195 : (k == 1 ? 0 : 200);
      int32_t curMana = (k == 4) ? 40 : 80;
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, curLife << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 8, curMana << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 9, 100 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 10, 50 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 14, 100, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 13, 1000, 0);

      if (k == 2) {
        /* Active healing potion state 0x64 so PLAYER_CalcHealingPotionPercent returns > 0 */
        uint32_t pSl = stage_statlist_state(STAGE_UNIT0, 0x40u, 0x64, 300u, 0u, 0u);
        fn_SetStatIfValid((void *)(uintptr_t)pSl, 0x4A, 256, 0u);
      }

      uint32_t pSync = STAGE_CLIENT + 0x48Cu;
      U32(pSync + 0x00u) = (k == 3) ? 5u : 0u;    /* tickCounter */
      U16(pSync + 0x04u) = 200u;                  /* prevLife */
      U16(pSync + 0x06u) = 80u;                   /* prevMana */
      U16(pSync + 0x08u) = 50u;                   /* prevStam */
      U16(pSync + 0x0Cu) = (k == 3) ? 4990u : 5000u; /* prevX */
      U16(pSync + 0x0Eu) = 5000u;                 /* prevY */
      U32(pSync + 0x14u) = 100u;                  /* prevGold */
      U32(pSync + 0x18u) = 1000u;                 /* prevExp */

      uint32_t force = (k >= 2) ? 1u : 0u;
      c = make_call();
      c.eax = STAGE_UNIT0; c.ecx = STAGE_UNIT0;
      c.nargs = 1; c.args[0] = force; c.calleePop = 4u;
      ts[0] = STAGE_UNIT0; ts[1] = STAGE_UNIT0; ts[2] = (int64_t)force;
      run_and_emit(0x6FCEC030u, "PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c",
                   k, kLabels[k], &c, ts, 3, 0xFFFFFFFFu, 0);
    }
  }
}

/* ============================================================================
 * GROUP 2: 7 VAs — DRLG / Room / SUnit
 * ============================================================================ */

static void emit_group_2_drlg_room_sunit(void) {
  X86CallSpec c;
  int64_t ts[8];

  /* [08/23] 0x6FC2B9A0 OBJRGN_AllocObjectControl_6FC2B9A0_113c (s0=pGame, ret 4, u32) */
  {
    static const char *const kLabels[4] = {
      "seed_prime_a_classic",
      "seed_prime_b_exp_nm",
      "seed_high_carry_hell",
      "seed_zero_lo_nonzero_hi",
    };
    static const uint32_t kLo[4]   = { 0x12345678u, 0x9ABCDEF0u, 0xFFFFFFFFu, 0x00000000u };
    static const uint32_t kHi[4]   = { 0x00000001u, 0x00000007u, 0x7FFFFFFFu, 0x0000BEEFu };
    static const uint8_t  kDiff[4] = { 0u, 1u, 2u, 0u };
    static const uint32_t kExp[4]  = { 0u, 1u, 1u, 0u };
    static const uint32_t kPool[4] = { 0u, 0x1000u, 0u, 0x2000u };

    for (int k = 0; k < 4; k++) {
      reset_case();
      U32(STAGE_GAME + 0x1Cu) = kPool[k];
      U8(STAGE_GAME + 0x6Du)  = kDiff[k];
      U32(STAGE_GAME + 0x70u) = kExp[k];
      U32(STAGE_GAME + 0xD0u) = kLo[k];
      U32(STAGE_GAME + 0xD4u) = kHi[k];
      c = make_call();
      c.nargs = 1; c.args[0] = STAGE_GAME; c.calleePop = 4u;
      ts[0] = STAGE_GAME;
      run_and_emit(0x6FC2B9A0u, "OBJRGN_AllocObjectControl_6FC2B9A0_113c",
                   k, kLabels[k], &c, ts, 1, 0xFFFFFFFFu, 0);
    }
  }

  /* [09/23] 0x6FC4FEC0 OBJECTS_PopulateGridObjectsInRect_6FC4FEC0_113c (ecx=pGame, edx=pRoom, s0=pRect, ret 4, u32) */
  {
    static const char *const kLabels[4] = {
      "clear_rect_14x14_spawns_barrels",
      "small_rect_10x10_classic_diff_seed",
      "partial_blocked_grid_skips_walls",
      "large_rect_hits_0x20_cap",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint32_t pMap = stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                                4980u, 4980u, 64u, 64u, 0u);
      uint32_t pObjSeed = (uint32_t)(uintptr_t)bump_alloc(0x10u);
      U32(pObjSeed + 0x00u) = 0x11223344u + (uint32_t)k * 0x1020304u;
      U32(pObjSeed + 0x04u) = 0x0000029Au;
      U32(STAGE_GAME + 0x10F0u) = pObjSeed;
      U32(STAGE_GAME + 0x70u)   = (k == 1) ? 0u : 1u;

      if (k == 2) {
        /* Block right half (x >= 4994) with wall bit 0x0001 */
        for (uint32_t row = 0u; row < 64u; row++) {
          for (uint32_t col = 14u; col < 64u; col++) {
            U16(pMap + (row * 64u + col) * 2u) = 0x0001u;
          }
        }
      }

      uint32_t rx = (k == 1) ? 4988u : 4984u;
      uint32_t ry = (k == 1) ? 4988u : 4984u;
      uint32_t rw = (k == 0) ? 14u : (k == 1 ? 10u : (k == 2 ? 16u : 30u));
      uint32_t rh = rw;
      U32(STAGE_SCRATCH + 0x00u) = rx;
      U32(STAGE_SCRATCH + 0x04u) = ry;
      U32(STAGE_SCRATCH + 0x08u) = rw;
      U32(STAGE_SCRATCH + 0x0Cu) = rh;

      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_ROOM0;
      c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_ROOM0; ts[2] = STAGE_SCRATCH;
      run_and_emit(0x6FC4FEC0u, "OBJECTS_PopulateGridObjectsInRect_6FC4FEC0_113c",
                   k, kLabels[k], &c, ts, 3, 0xFFFFFFFFu, 0);
    }
  }

  /* [10/23] 0x6FC671E0 REGPOP_SpawnMonsterFormation_6FC671E0_113c
   * (stdcall pGame, pRoom, pCoordNode, nClassId, pFormation, pOutX, pOutY, ret 28, u32) */
  {
    static const char *const kLabels[4] = {
      "clear_room_spawns_1_mon_ret1",
      "clear_room_pow2_spawns_2_mons_ret1",
      "non_pow2_box_spawns_1_mon_ret1",
      "coord_node_mismatch_retries_ret0",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      stage_game_mon_region(2u);
      /* When pCoordNode==0, boxW = roomW - 1: roomW=33 -> boxW=32 (pow2), roomW=32 -> boxW=31 (non-pow2) */
      uint32_t dim = (k == 1) ? 33u : 32u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, dim, dim, 0u);
      U32(STAGE_ROOM0 + 0x6Cu) = 0x22334455u + (uint32_t)k * 0x101u;
      U32(STAGE_ROOM0 + 0x70u) = 0x0000029Au;

      uint32_t pCoordNode = 0u;
      if (k == 3) {
        pCoordNode = STAGE_SCRATCH + 0x100u;
        U32(pCoordNode + 0x10u) = 996u; /* left tile -> 4980 */
        U32(pCoordNode + 0x14u) = 996u; /* top tile */
        U32(pCoordNode + 0x18u) = 1002u; /* right tile -> 5010 */
        U32(pCoordNode + 0x1Cu) = 1002u; /* bottom tile */
        U32(pCoordNode + 0x28u) = 99u;  /* non-matching expectedIdx */
      }

      uint32_t pForm = STAGE_SCRATCH + 0x00u;
      uint32_t pOutX = STAGE_SCRATCH + 0x80u;
      uint32_t pOutY = STAGE_SCRATCH + 0x84u;
      U32(pForm + 0x00u) = (k == 1) ? 2u : 1u;
      S32(pForm + 0x0Cu) = (k == 2) ? 1 : 0;
      S32(pForm + 0x10u) = (k == 2) ? 1 : 0;
      if (k == 1) {
        S32(pForm + 0x18u) = 2;
        S32(pForm + 0x1Cu) = 0;
      }

      uint32_t cls = (k == 0) ? 1u : (k == 1 ? 5u : 0u);
      c = make_call();
      c.nargs = 7;
      c.args[0] = STAGE_GAME;
      c.args[1] = STAGE_ROOM0;
      c.args[2] = pCoordNode;
      c.args[3] = cls;
      c.args[4] = pForm;
      c.args[5] = pOutX;
      c.args[6] = pOutY;
      c.calleePop = 28u;
      for (int i = 0; i < 7; i++) ts[i] = (int64_t)c.args[i];
      run_and_emit(0x6FC671E0u, "REGPOP_SpawnMonsterFormation_6FC671E0_113c",
                   k, kLabels[k], &c, ts, 7, 0xFFFFFFFFu, 0);
    }
  }

  /* [11/23] 0x6FC8BF00 OBJ_SpawnCompanionObjectsA2AndA0_6FC8BF00_113c (ecx=pGame, edx=pSourceUnit) */
  {
    static const char *const kLabels[4] = {
      "right_edge_skips_companion_a0",
      "classic_mode_clears_exp_flag",
      "act3_level75_bact2",
      "guid_wrap_fffffffe_to_1",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint32_t lvlId = (k == 2) ? 75u : 2u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, lvlId,
                                4980u, 4980u, 32u, 32u, 0u);
      if (k == 1) U32(STAGE_GAME + 0x70u) = 0u; /* Classic */
      if (k == 3) U32(STAGE_GAME + 0x98u) = 0xFFFFFFFEu; /* wraps to 1 */
      uint16_t srcX = (k == 0) ? 5011u : 4996u; /* 5011+1 == 5012 == 4980+32 -> out of room */
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        2u, 1u, 380u + (uint32_t)k, 0u, srcX, 4996u, 7101u + (uint32_t)k);
      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.calleePop = 0u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0;
      run_and_emit(0x6FC8BF00u, "OBJ_SpawnCompanionObjectsA2AndA0_6FC8BF00_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [12/23] 0x6FC8C200 OBJ_ShrineEffectPoisonPotionsAndClouds_6FC8C200_113c (ecx=pOperateArgs, edx=pShrineTxt) */
  {
    static const char *const kLabels[4] = {
      "zero_potions_6_clouds_only",
      "high_lvl60_equal_minmax_skip_rng",
      "monster_operator_ilvl_branch",
      "edge_fallback_and_blocked_drop",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint16_t fill = (k == 3) ? 0xFFFFu : 0u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, 32u, 32u, fill);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        2u, 2u, 60u, 0u, 4996u, 4996u, 7201u + (uint32_t)k * 19u);
      uint16_t opX = (k == 3) ? 5010u : 4998u;
      uint16_t opY = (k == 3) ? 5010u : 4998u;
      if (k == 2) {
        stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                           1u, 11u, 1u, opX, opY, 7211u);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 25, 0);
      } else {
        stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                          0u, 0u, 1u, 1u, opX, opY, 7211u);
        int32_t lvl = (k == 0) ? 10 : (k == 1 ? 60 : 20);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, lvl, 0);
      }
      uint32_t pArgs   = STAGE_SCRATCH + 0x00u;
      uint32_t pShrine = STAGE_SCRATCH + 0x40u;
      U32(pArgs + 0x00u)   = STAGE_GAME;
      U32(pArgs + 0x04u)   = STAGE_UNIT0;
      U32(pArgs + 0x08u)   = STAGE_UNIT1;
      U32(pShrine + 0x04u) = (k == 0) ? 0u : (k == 1 ? 2u : 1u);
      U32(pShrine + 0x08u) = (k == 0) ? 0u : (k == 1 ? 2u : 1u);
      c = make_call();
      c.ecx = pArgs; c.edx = pShrine; c.calleePop = 0u;
      ts[0] = pArgs; ts[1] = pShrine;
      run_and_emit(0x6FC8C200u, "OBJ_ShrineEffectPoisonPotionsAndClouds_6FC8C200_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [13/23] 0x6FC8C580 OBJ_ShrineEffectExplodingPotionsAndMissiles_6FC8C580_113c (ecx=pOperateArgs, edx=pShrineTxt) */
  {
    static const char *const kLabels[4] = {
      "zero_potions_6_fire_missiles_only",
      "lvl25_fixed_2_potions_sklvl5",
      "object_operator_level_ilvl_branch",
      "blocked_coll_skips_drop_lvl60",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint16_t fill = (k == 3) ? 0xFFFFu : 0u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, 32u, 32u, fill);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        2u, 2u, 61u, 0u, 4996u, 4996u, 7301u + (uint32_t)k * 19u);
      if (k == 2) {
        stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                          2u, 5u, 62u, 0u, 4998u, 4998u, 7311u);
      } else {
        stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                          0u, 1u, 1u, 1u, 4998u, 4998u, 7311u);
        int32_t lvl = (k == 0) ? 15 : (k == 1 ? 25 : 60);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, lvl, 0);
      }
      uint32_t pArgs   = STAGE_SCRATCH + 0x00u;
      uint32_t pShrine = STAGE_SCRATCH + 0x40u;
      U32(pArgs + 0x00u)   = STAGE_GAME;
      U32(pArgs + 0x04u)   = STAGE_UNIT0;
      U32(pArgs + 0x08u)   = STAGE_UNIT1;
      U32(pShrine + 0x04u) = (k == 0) ? 0u : (k == 1 ? 2u : 1u);
      U32(pShrine + 0x08u) = (k == 0) ? 0u : (k == 1 ? 2u : (k == 2 ? 1u : 2u));
      c = make_call();
      c.ecx = pArgs; c.edx = pShrine; c.calleePop = 0u;
      ts[0] = pArgs; ts[1] = pShrine;
      run_and_emit(0x6FC8C580u, "OBJ_ShrineEffectExplodingPotionsAndMissiles_6FC8C580_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [14/23] 0x6FC8C900 OBJ_ShrineEffectFireNovaAndHpDamage_6FC8C900_113c (ecx=pOperateArgs, edx=pShrineTxt) */
  {
    static const char *const kLabels[4] = {
      "lvl60_pct50_damages_plr_and_mon",
      "dead_mon_skipped_alive_plr_damaged",
      "flag_c6_bit0_mon_skipped",
      "small_radius_no_victims_nova_only",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, 64u, 64u, 0u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        2u, 2u, 62u, 0u, 4996u, 4996u, 7401u + (uint32_t)k * 19u);
      uint16_t pX = (k == 3) ? 5020u : 4998u;
      uint16_t pY = (k == 3) ? 5020u : 4998u;
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 0u, 1u, 1u, pX, pY, 7411u);
      int32_t lvl = (k == 0) ? 60 : (k == 1 ? 25 : (k == 2 ? 10 : 35));
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, lvl, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 200 << 8, 0);
      link_unit_into_room(STAGE_ROOM0, STAGE_UNIT1);

      if (k <= 2) {
        uint32_t mMode = (k == 1) ? 0x0Cu : 1u;
        stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                           5u, 20u, mMode, 4999u, 4997u, 7421u);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 6, 160 << 8, 0);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 7, 160 << 8, 0);
        if (k == 2) U8(STAGE_UNIT2 + 0xC6u) = 1u;
        link_unit_into_room(STAGE_ROOM0, STAGE_UNIT2);
      }

      uint32_t pArgs   = STAGE_SCRATCH + 0x00u;
      uint32_t pShrine = STAGE_SCRATCH + 0x40u;
      U32(pArgs + 0x00u)   = STAGE_GAME;
      U32(pArgs + 0x04u)   = STAGE_UNIT0;
      U32(pArgs + 0x08u)   = STAGE_UNIT1;
      U32(pShrine + 0x04u) = (k == 0) ? 50u : (k == 1 ? 25u : (k == 2 ? 40u : 50u));
      U32(pShrine + 0x08u) = (k == 3) ? 1u : 12u;
      c = make_call();
      c.ecx = pArgs; c.edx = pShrine; c.calleePop = 0u;
      ts[0] = pArgs; ts[1] = pShrine;
      run_and_emit(0x6FC8C900u, "OBJ_ShrineEffectFireNovaAndHpDamage_6FC8C900_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }
}

/* ============================================================================
 * GROUP 3: 6 VAs — Quests
 * ============================================================================ */

static void emit_group_3_quests(void) {
  X86CallSpec c;
  int64_t ts[8];

  /* [15/23] 0x6FC548A0 QUESTS_AllocAndInitGameQuests_6FC548A0_113c (s0=pGame, ret 4, void) */
  {
    static const char *const kLabels[4] = {
      "classic_norm_seed_a",
      "exp_nm_seed_b",
      "exp_hell_seed_overflow",
      "classic_hell_pool_seed_d",
    };
    static const uint8_t  kDiff[4] = { 0u, 1u, 2u, 2u };
    static const uint32_t kExp[4]  = { 0u, 1u, 1u, 0u };
    static const uint32_t kPool[4] = { 0u, 0u, 0u, 0x2000u };
    static const uint32_t kLo[4]   = { 0x11223344u, 0x55667788u, 0xFFFFFFFEu, 0x0A0B0C0Du };
    static const uint32_t kHi[4]   = { 0x00000005u, 0x00000009u, 0x80000001u, 0x00000000u };

    for (int k = 0; k < 4; k++) {
      reset_case();
      U32(STAGE_GAME + 0x1Cu) = kPool[k];
      U8(STAGE_GAME + 0x6Du)  = kDiff[k];
      U32(STAGE_GAME + 0x70u) = kExp[k];
      U32(STAGE_GAME + 0xD0u) = kLo[k];
      U32(STAGE_GAME + 0xD4u) = kHi[k];
      c = make_call();
      c.nargs = 1; c.args[0] = STAGE_GAME; c.calleePop = 4u;
      ts[0] = STAGE_GAME;
      run_and_emit(0x6FC548A0u, "QUESTS_AllocAndInitGameQuests_6FC548A0_113c",
                   k, kLabels[k], &c, ts, 1, 0u, 0);
    }
  }

  /* [16/23] 0x6FC7A310 ACT5Q2_Callback02_MonsterKilled_6FC7A310_113c (ecx=pQuestData, edx=pQuestArg) */
  {
    static const char *const kLabels[4] = {
      "door_0x1b2_saves_alive_skips_dead",
      "saved_captive_early_ret_group0_complete",
      "unsaved_kill_below_5_updates_group1",
      "fifth_unsaved_kill_live_plr_trans_0c",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 0x6Fu);
      stage_quest_node(0x20u, 1u, 1u);
      U32(STAGE_QUEST0 + 0xE0u) = 0x24u;
      U8(STAGE_QUEST0 + 0x0Bu)  = 2u;

      if (k == 0) {
        stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0x1B2u, 170u, 1u, 5000u, 5000u, 8101u);
        stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0x216u, 171u, 1u, 5004u, 5002u, 8102u);
        stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, 0x216u, 172u, 0x0Cu, 5002u, 5001u, 8103u);
        link_unit_into_room(STAGE_ROOM0, STAGE_UNIT1);
        link_unit_into_room(STAGE_ROOM0, STAGE_UNIT2);
      } else if (k == 1) {
        stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0x216u, 171u, 0x0Cu, 5000u, 5000u, 8104u);
        U32(STAGE_QUESTEX0 + 0x120u) = 171u; /* saved list[0] */
        U32(STAGE_QUESTEX0 + 0x15Cu) = 1u;   /* nSaved = 1 */
        U32(STAGE_QUESTEX0 + 0x0B0u) = 171u; /* group 0 slot 0 */
        U32(STAGE_QUESTEX0 + 0x114u) = 4u;   /* 4 -> 5 triggers pExt+0x108 = 1 */
      } else if (k == 2) {
        stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0x216u, 181u, 0x0Cu, 5000u, 5000u, 8105u);
        U32(STAGE_QUESTEX0 + 0x0A8u) = 1u;   /* 1 -> 2 (<5) */
        U32(STAGE_QUESTEX0 + 0x0C4u) = 181u; /* group 1 slot 0 */
      } else {
        stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0x216u, 191u, 0x0Cu, 5000u, 5000u, 8106u);
        U32(STAGE_QUESTEX0 + 0x0A8u) = 4u;   /* 4 -> 5 transitions +0x0b = 0x0c */
        U8(STAGE_QUESTEX0 + 0x84u)   = 1u;
        stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 7u, 1u, 5005u, 5005u, 8107u);
        link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT, 7u);
        stage_client_pkt_pool(STAGE_CLIENT);
        uint32_t qBuf = 0u;
        stage_player_quest_flags(STAGE_UDATA1, &qBuf);
        set_quest_flag_bit(qBuf, 0x24u, 2u);
        insert_server_unit(STAGE_GAME, STAGE_UNIT1);
        U32(STAGE_QUESTARG + 0x0Cu) = STAGE_UNIT1;
      }
      U32(STAGE_QUESTARG + 0x00u) = STAGE_GAME;
      U32(STAGE_QUESTARG + 0x08u) = STAGE_UNIT0;
      c = make_call();
      c.ecx = STAGE_QUEST0; c.edx = STAGE_QUESTARG; c.calleePop = 0u;
      ts[0] = STAGE_QUEST0; ts[1] = STAGE_QUESTARG;
      run_and_emit(0x6FC7A310u, "ACT5Q2_Callback02_MonsterKilled_6FC7A310_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [17/23] 0x6FC7CD50 ACT5Q3_Callback02_OnFrozenAnyaObjectActivate_6FC7CD50_113c (ecx=pQuestArg) */
  {
    static const char *const kLabels[4] = {
      "no_ice_state1_to_3_live_plr",
      "no_ice_state2_pkt27_only",
      "has_ice_full_thaw_and_timer",
      "has_ice_timer_already_armed",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 0x72u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 1u, 1u, 5000u, 5000u, 8201u + (uint32_t)k);
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
      stage_client_pkt_pool(STAGE_CLIENT);
      uint32_t qBuf = 0u;
      stage_player_quest_flags(STAGE_UDATA0, &qBuf);
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);

      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        2u, 0x22Eu, 165u, 0u, 5002u, 5002u, 8211u);
      stage_quest_node(0x21u, 1u, 1u);
      U32(STAGE_QUEST0 + 0xE0u) = 0x25u;
      U8(STAGE_QUEST0 + 0x0Bu)  = (k == 1) ? 2u : 1u;

      if (k >= 2) {
        U32(STAGE_QUESTEX0 + 0xD8u) = 1u;
        U8(STAGE_QUESTEX0 + 0x100u) = (k == 3) ? 1u : 0u;
        void *pInv = fn_AllocInventory(NULL, (void *)(uintptr_t)STAGE_UNIT0);
        U32(STAGE_UNIT0 + 0x60u) = (uint32_t)(uintptr_t)pInv;
        uint32_t pIce = alloc_item_unit(g_item_ice, 210u, 0u, 8221u);
        fn_PlaceInGridCell(pInv, (void *)(uintptr_t)pIce, 0, 0, 0, 0, 0);
        insert_server_unit(STAGE_GAME, pIce);
      }

      U32(STAGE_QUESTARG + 0x00u) = STAGE_GAME;
      U32(STAGE_QUESTARG + 0x04u) = STAGE_UNIT1;
      U32(STAGE_QUESTARG + 0x08u) = STAGE_UNIT0;
      c = make_call();
      c.ecx = STAGE_QUESTARG; c.calleePop = 0u;
      ts[0] = STAGE_QUESTARG;
      run_and_emit(0x6FC7CD50u, "ACT5Q3_Callback02_OnFrozenAnyaObjectActivate_6FC7CD50_113c",
                   k, kLabels[k], &c, ts, 1, 0u, 0);
    }
  }

  /* [18/23] 0x6FC85760 ACT1Q1_OnMonsterKilled_6FC85760_113c (ecx=pQuestData, edx=pQuestArg) */
  {
    static const char *const kLabels[4] = {
      "den_cleared_appends_timer_and_completes",
      "den_cleared_timer_already_set",
      "remaining_le_5_sends_alert01_live_plr",
      "state4_remaining_gt_5_resends_alert",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 8u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 7u, 1u, 5000u, 5000u, 8301u + (uint32_t)k);
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 7u);
      stage_client_pkt_pool(STAGE_CLIENT);
      uint32_t qBuf = 0u;
      stage_player_quest_flags(STAGE_UDATA0, &qBuf);
      set_quest_flag_bit(qBuf, 1u, 2u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);

      stage_quest_node(1u, 1u, 1u);
      U32(STAGE_QUEST0 + 0xE0u)    = 1u;
      U32(STAGE_QUEST0 + 0xA8u)    = 1u;
      U32(STAGE_QUEST0 + 0xC0u)    = 1u;
      U8(STAGE_QUESTCTRL + 0x20u)  = 1u;

      uint32_t pDenStats = (uint32_t)(uintptr_t)bump_alloc(0x300u);
      U32(STAGE_GAME + 0x110u)  = pDenStats;
      U32(pDenStats + 0x04u)    = 5u;

      if (k == 0 || k == 1) {
        U32(pDenStats + 0x2CCu) = 10u;
        U32(pDenStats + 0x2D0u) = 10u; /* remaining = 0 -> Den cleared! */
        U8(STAGE_QUESTEX0 + 0x87u) = (k == 1) ? 1u : 0u;
      } else if (k == 2) {
        U32(pDenStats + 0x2CCu) = 10u;
        U32(pDenStats + 0x2D0u) = 8u; /* remaining = 2 <= 5 */
      } else {
        U32(pDenStats + 0x2CCu) = 20u;
        U32(pDenStats + 0x2D0u) = 10u; /* remaining = 10 > 5 */
        U8(STAGE_QUEST0 + 0x0Bu) = 4u;
      }

      U32(STAGE_QUESTARG + 0x00u) = STAGE_GAME;
      U32(STAGE_QUESTARG + 0x0Cu) = STAGE_UNIT0;
      c = make_call();
      c.ecx = STAGE_QUEST0; c.edx = STAGE_QUESTARG; c.calleePop = 0u;
      ts[0] = STAGE_QUEST0; ts[1] = STAGE_QUESTARG;
      run_and_emit(0x6FC85760u, "ACT1Q1_OnMonsterKilled_6FC85760_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }

  /* [19/23] 0x6FC85B40 ACT1Q4_OperateInifussTree_6FC85B40_113c (ecx=pOpStrc, ret 0, u32) */
  {
    static const char *const kLabels[4] = {
      "inactive_quest_anim_mode1_live",
      "player_has_bks_scroll_plays_sound13",
      "full_drop_bks_scroll_clear_room",
      "drop_blocked_marks_tree_operated",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint16_t fill = (k == 3) ? 0xFFFFu : 0u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 5u,
                                4980u, 4980u, 64u, 64u, fill);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 1u, 1u, 5000u, 5000u, 8401u + (uint32_t)k);
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
      stage_client_pkt_pool(STAGE_CLIENT);
      uint32_t qBuf = 0u;
      stage_player_quest_flags(STAGE_UDATA0, &qBuf);
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);

      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        2u, 0x1Eu, 160u, 0u, 5002u, 5002u, 8411u + (uint32_t)k);
      stage_quest_node(4u, (k == 0 ? 0u : 1u), 1u);
      U32(STAGE_QUEST0 + 0xE0u) = 4u;

      if (k == 1) {
        uint32_t pBks = alloc_item_unit(g_item_bks, 220u, 0u, 8421u);
        attach_inv_item_raw(STAGE_UNIT0, pBks, 0u, 0u, 0u);
      }

      U32(STAGE_SCRATCH + 0x00u) = STAGE_GAME;
      U32(STAGE_SCRATCH + 0x04u) = STAGE_UNIT1;
      U32(STAGE_SCRATCH + 0x08u) = STAGE_UNIT0;
      c = make_call();
      c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
      ts[0] = STAGE_SCRATCH;
      run_and_emit(0x6FC85B40u, "ACT1Q4_OperateInifussTree_6FC85B40_113c",
                   k, kLabels[k], &c, ts, 1, 0xFFFFFFFFu, 0);
    }
  }

  /* [20/23] 0x6FD06190 ACT3Q3_OnKhalimRelicPickedUp_6FD06190_113c (ecx=pQuestData, edx=pQuestArg) */
  {
    static const char *const kLabels[4] = {
      "pickup_qf1_all_organs_bit5_clear_sub5",
      "pickup_qf1_all_organs_bit5_set_sub7",
      "pickup_qey_brain_flail_no_heart_sub4",
      "pickup_qhr_brain_flail_eye_sub7",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 75u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 10u, 1u, 5000u, 5000u, 8501u + (uint32_t)k);
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 10u);
      stage_client_pkt_pool(STAGE_CLIENT);
      uint32_t qBuf = 0u;
      stage_player_quest_flags(STAGE_UDATA0, &qBuf);
      set_quest_flag_bit(qBuf, 0x0Fu, 0u); /* Act 3 Q3 started */
      if (k == 1) {
        set_quest_flag_bit(qBuf, 0x12u, 5u);
      }

      uint32_t pickedCls = (k <= 1) ? g_item_qf1 : (k == 2 ? g_item_qey : g_item_qhr);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        4u, pickedCls, 70u, 0u, 5000u, 5000u, 8511u + (uint32_t)k);

      if (k <= 1) {
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qey, 231u, 0u, 8521u), 0u, 0u, 0u);
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qbr, 232u, 0u, 8522u), 0u, 0u, 0u);
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qhr, 233u, 0u, 8523u), 0u, 0u, 0u);
      } else if (k == 2) {
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qbr, 234u, 0u, 8524u), 0u, 0u, 0u);
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qf1, 235u, 0u, 8525u), 0u, 0u, 0u);
      } else {
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qbr, 236u, 0u, 8526u), 0u, 0u, 0u);
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qf1, 237u, 0u, 8527u), 0u, 0u, 0u);
        attach_inv_item_raw(STAGE_UNIT0, alloc_item_unit(g_item_qey, 238u, 0u, 8528u), 0u, 0u, 0u);
      }

      stage_quest_node(0x10u, 1u, 1u);
      U8(STAGE_QUEST0 + 0x0Bu)    = 3u;
      U8(STAGE_QUEST0 + 0x14u)    = 1u;
      U32(STAGE_QUESTARG + 0x00u) = STAGE_GAME;
      U32(STAGE_QUESTARG + 0x08u) = STAGE_UNIT1;
      U32(STAGE_QUESTARG + 0x0Cu) = STAGE_UNIT0;
      c = make_call();
      c.ecx = STAGE_QUEST0; c.edx = STAGE_QUESTARG; c.calleePop = 0u;
      ts[0] = STAGE_QUEST0; ts[1] = STAGE_QUESTARG;
      run_and_emit(0x6FD06190u, "ACT3Q3_OnKhalimRelicPickedUp_6FD06190_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }
}

/* ============================================================================
 * GROUP 4: 2 Missiles + 1 Combat / SUnitDmg
 * ============================================================================ */

static void emit_group_4_missiles_combat(void) {
  X86CallSpec c;
  int64_t ts[8];

  /* [21/23] 0x6FC60070 MISSILE_SrvDo_ScatterSubMissile_6FC60070_113c (ecx=pGame, edx=pMissile, u32) */
  {
    static const char *const kLabels[4] = {
      "volcano_479_elapsed12_lvl5_spawns_sub",
      "volcano_479_elapsed24_lvl1_diff_seed",
      "volcano_479_elapsed2_at_min_bound_skips",
      "cairnstones_288_direct_params_off_step",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 5u, 1u, 1u, 5000u, 5000u, 9101u + (uint32_t)k);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 30, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);

      uint32_t misId   = (k == 3) ? 288u : 479u; /* 479=volcano, 288=cairnstones */
      uint16_t skLvl   = (k == 0 || k == 2) ? 5u : 1u;
      uint16_t totalFr = (k == 3) ? 300u : 150u;
      uint16_t remFr   = (k == 0) ? 138u : (k == 1 ? 126u : (k == 2 ? 148u : 280u));
      uint32_t tgtX    = (k == 0) ? 0x12345u : (k == 1 ? 0x99999u : 0x54321u);
      stage_missile_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                         misId, 350u + (uint32_t)k, 5004u, 5004u, 9111u + (uint32_t)k,
                         1, 0u, 1u, 244u, skLvl, totalFr, remFr, tgtX, 0u);
      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.calleePop = 0u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0;
      run_and_emit(0x6FC60070u, "MISSILE_SrvDo_ScatterSubMissile_6FC60070_113c",
                   k, kLabels[k], &c, ts, 2, 0xFFFFFFFFu, 0);
    }
  }

  /* [22/23] 0x6FC608D0 MISSILES_SrvDo_StashGoldFountain_6FC608D0_113c (ecx=pGame, edx=pMissile, u32) */
  {
    static const char *const kLabels[4] = {
      "towerchest_332_rem250_triggers_stash_op",
      "towerchest_332_rem248_targetY1_drops_gold",
      "towerchest_332_rem248_blocked_skips_gold",
      "towerchest_332_rem247_off_interval",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      uint16_t fill = (k == 2) ? 0xFFFFu : 0u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, 64u, 64u, fill);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        2u, 5u, 317u, 0u, 5004u, 5004u, 9201u + (uint32_t)k);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);

      uint16_t remFr = (k == 0) ? 250u : (k == 3 ? 247u : 248u);
      uint32_t tgtY  = (k == 0) ? 0u : 1u;
      stage_missile_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                         332u, 360u + (uint32_t)k, 5004u, 5004u, 9211u + (uint32_t)k,
                         0, 0u, 0u, 0u, 1u, 400u, remFr, 317u, tgtY);
      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.calleePop = 0u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0;
      run_and_emit(0x6FC608D0u, "MISSILES_SrvDo_StashGoldFountain_6FC608D0_113c",
                   k, kLabels[k], &c, ts, 2, 0xFFFFFFFFu, 0);
    }
  }

  /* [23/23] 0x6FC43E20 MONUMOD_EventReviveOrCorpseCheck_6FC43E20_113c
   * (ecx=pGame, edx=pUnit, s0=0, s1=0, ret 8, void) */
  {
    static const char *const kLabels[4] = {
      "blocked_tile_reschedules_event7",
      "clear_tile_revives_corpse_event2",
      "frees_type2_event_and_revives_1_to_2",
      "revive_cap2_frees_type2_event_only",
    };
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_timer_queue();
      U32(STAGE_GAME + 0xA8u) = 100u;
      uint16_t fill = (k == 0) ? 0xFFFFu : 0u;
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u,
                                4980u, 4980u, 64u, 64u, fill);
      /* Class 436 = reanimatedhorde1 (corpseSel=1, vel=1, aip1=30) */
      stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                         436u, 29u, 0x0Cu, 5004u, 5004u, 9301u + (uint32_t)k);
      U32(STAGE_UNIT0 + 0xC4u) = 0x04020004u;
      uint32_t pAiGen = U32(STAGE_UDATA0 + 0x28u);
      U32(pAiGen + 0x14u) = (k == 2) ? 1u : (k == 3 ? 2u : 0u);

      if (k >= 2) {
        /* Attach real type-5 and type-2 events onto STAGE_UNIT0 via EVENT_SetEvent (0x6FCAEA80) */
        X86CallSpec ev = make_call();
        ev.ecx = STAGE_GAME;
        ev.edx = STAGE_UNIT0;
        ev.nargs = 5;
        ev.args[0] = 5u;   /* type 5 (kept) */
        ev.args[1] = 180u; /* frame */
        ev.args[2] = 0u;
        ev.args[3] = 0u;
        ev.args[4] = 0u;
        ev.calleePop = 0x14u;
        invoke_setup_va(D2GAME_PREF_BASE + 0x8EA80u, &ev);

        ev.args[0] = 2u;   /* type 2 (freed by 0x6FC43E20!) */
        ev.args[1] = 160u;
        invoke_setup_va(D2GAME_PREF_BASE + 0x8EA80u, &ev);
      }

      c = make_call();
      c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
      c.nargs = 2; c.args[0] = 0u; c.args[1] = 0u; c.calleePop = 8u;
      ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0;
      run_and_emit(0x6FC43E20u, "MONUMOD_EventReviveOrCorpseCheck_6FC43E20_113c",
                   k, kLabels[k], &c, ts, 2, 0u, 0);
    }
  }
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "Usage: %s <datatbls.img> <out.ndjson>\n", argv[0]);
    return 1;
  }
  const char *imgPath = argv[1];
  const char *outPath = argv[2];

  AddVectoredExceptionHandler(1, k6_veh);

  void *pTbls  = VirtualAlloc((void *)DATATBLS_BASE,    DATATBLS_SIZE,    MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  void *pVtbl  = VirtualAlloc((void *)HASH_VTABLE_ADDR, 0x1000u,          MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  void *pStage = VirtualAlloc((void *)STAGE_BASE,       STAGE_TOTAL_SIZE, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  void *pHeap  = VirtualAlloc((void *)HEAP_BASE,        HEAP_SIZE,        MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if ((uintptr_t)pTbls != DATATBLS_BASE || (uintptr_t)pVtbl != HASH_VTABLE_ADDR ||
      (uintptr_t)pStage != STAGE_BASE   || (uintptr_t)pHeap != HEAP_BASE) {
    fprintf(stderr, "[k6-depth4] VirtualAlloc failed (%p %p %p %p)\n", pTbls, pVtbl, pStage, pHeap);
    fflush(stderr);
    return 1;
  }

  U32(HASH_VTABLE_ADDR + 0x00u) = (uint32_t)(uintptr_t)game_hash_dtor_stub;
  U32(HASH_VTABLE_ADDR + 0x04u) = (uint32_t)(uintptr_t)game_hash_alloc_node;
  U32(HASH_VTABLE_ADDR + 0x08u) = (uint32_t)(uintptr_t)game_hash_scalar_dtor;
  U32(HASH_VTABLE_ADDR + 0x0Cu) = (uint32_t)(uintptr_t)game_hash_unlink_all;

  g_hStorm       = LoadLibraryA("Storm.dll");
  g_hFog         = LoadLibraryA("Fog.dll");
  HMODULE hLang  = LoadLibraryA("D2Lang.dll");
  HMODULE hCmp   = LoadLibraryA("D2CMP.dll");
  g_hCom         = LoadLibraryA("D2Common.dll");
  g_hNet         = LoadLibraryA("D2Net.dll");
  g_hGame        = LoadLibraryA("D2Game.dll");
  if (!g_hStorm || !g_hFog || !hLang || !hCmp || !g_hCom || !g_hNet || !g_hGame) {
    fprintf(stderr, "[k6-depth4] LoadLibraryA failed\n");
    fflush(stderr);
    return 2;
  }

  g_com_rebase  = (uintptr_t)g_hCom  - D2COM_PREF_BASE;
  g_game_rebase = (uintptr_t)g_hGame - D2GAME_PREF_BASE;
  if (g_com_rebase != 0) {
    fprintf(stderr, "[k6-depth4] unexpected D2Common rebase: %p\n", (void *)g_hCom);
    fflush(stderr);
    return 3;
  }

  {
    typedef void(__fastcall *FogInitSys_t)(int, void *);
    FogInitSys_t pInit = (FogInitSys_t)(uintptr_t)GetProcAddress(g_hFog, MAKEINTRESOURCEA(10089));
    if (pInit) pInit(1, NULL);
  }

  load_datatbls_img(imgPath);
  install_hooks();

  fn_CreateStatListEx   = (Com_CreateStatListEx_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(11166));
  fn_SetUnitStat        = (Com_SetUnitStat_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10887));
  fn_AllocStatList      = (Com_AllocStatList_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(11013));
  fn_SetStatIfValid     = (Com_SetStatIfValid_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10188));
  fn_SetStatListState   = (Com_SetStatListState_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10785));
  fn_MergeStatLists     = (Com_MergeStatLists_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10807));
  fn_ToggleGfxState     = (Com_ToggleGfxState_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10945));
  fn_AllocSkillList     = (Com_AllocSkillList_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10856));
  fn_SetSkillLevel      = (Com_SetSkillLevel_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10302));
  fn_AllocInventory     = (Com_AllocInventory_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10387));
  fn_PlaceItemInBodyLoc = (Com_PlaceItemInBodyLoc_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(11041));
  fn_PlaceInGridCell    = (Com_PlaceInGridCell_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10249));

  if (!fn_CreateStatListEx || !fn_SetUnitStat || !fn_AllocStatList || !fn_SetStatIfValid ||
      !fn_SetStatListState || !fn_MergeStatLists || !fn_ToggleGfxState || !fn_AllocSkillList ||
      !fn_SetSkillLevel || !fn_AllocInventory || !fn_PlaceItemInBodyLoc || !fn_PlaceInGridCell) {
    fprintf(stderr, "[k6-depth4] missing D2Common export\n");
    return 4;
  }

  discover_table_ids();

  g_out_fp = fopen(outPath, "wb");
  if (!g_out_fp) {
    fprintf(stderr, "[k6-depth4] failed to open %s for writing\n", outPath);
    return 5;
  }

  emit_group_1_party_player_client();
  emit_group_2_drlg_room_sunit();
  emit_group_3_quests();
  emit_group_4_missiles_combat();

  fclose(g_out_fp);
  fprintf(stderr, "[k6-depth4] emitted %u vectors\n", g_total_emitted);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
