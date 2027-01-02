/*
 * k6-depth1-d2game-emitter.c — [K6] Depth Batch 1 Real-DLL Vector Deepening Emitter
 *
 * Loads real Diablo II: Lord of Destruction v1.13c DLLs (Storm.dll, Fog.dll,
 * D2Lang.dll, D2CMP.dll, D2Common.dll, D2Net.dll, D2Game.dll) under headless Wine,
 * hydrates canonical sgptDataTables + D2Common .data/.bss + Items linker table
 * from d2game-datatbls-113c.img, hooks Fog.#10024 (assert), Fog.#10042..10047 &
 * Storm.#401/#403/#405 (deterministic bump allocator), and KERNEL32!GetTickCount
 * + KERNEL32!QueryPerformanceCounter, and emits strictly new, non-asserting,
 * multi-branch real-DLL differential vectors for 32 Batch 1 target D2Game.dll VAs:
 *   - 1 zero-case VA in the 105-VA scope (0x6FCEA760, >= 6 cases)
 *   - 20 all-outputs-identical flagged VAs in the 105-VA scope
 *   - 1 hidden 1-OK / 3-Fog-assert near-degenerate VA in the 105-VA scope (0x6FD00D00)
 *   - 3 #2030-named all-fog-assert VAs outside the 105-VA scope (global 3 -> 0)
 *   - 7 #2030-named raw-identical VAs outside the 105-VA scope (mem_delta + raw >= 2)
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
#define STAGE_DMG         (STAGE_BASE + 0x6000u) /* 0x0100: D2DamageStrc */
#define STAGE_QUESTCTRL   (STAGE_BASE + 0x6100u) /* 0x0100: pQuestControl */
#define STAGE_QUEST0      (STAGE_BASE + 0x6200u) /* 0x0200: D2QuestDataStrc */
#define STAGE_QUESTEX0    (STAGE_BASE + 0x6400u) /* 0x0200: pQuestDataEx */
#define STAGE_SCRATCH     (STAGE_BASE + 0x8000u) /* 0x1000: out-params / packets / ctx */

#define U32(addr) (*(volatile uint32_t *)((uintptr_t)(addr)))
#define U16(addr) (*(volatile uint16_t *)((uintptr_t)(addr)))
#define U8(addr)  (*(volatile uint8_t  *)((uintptr_t)(addr)))
#define S32(addr) (*(volatile int32_t  *)((uintptr_t)(addr)))
#define S16(addr) (*(volatile int16_t  *)((uintptr_t)(addr)))

#define MAX_STACK 12
#define MAX_EXTRA_CAPS 4

static HMODULE g_hStorm = NULL;
static HMODULE g_hFog   = NULL;
static HMODULE g_hCom   = NULL;
static HMODULE g_hGame  = NULL;
static uintptr_t g_com_rebase  = 0;
static uintptr_t g_game_rebase = 0;

static int g_in_setup_phase = 1;
static uint32_t g_setup_top = STAGE_SETUP_BASE;
static uint32_t g_heap_top  = HEAP_BASE;

static uint32_t g_fake_tick_count = 0u;
static uint32_t g_fake_qpc_lo     = 0u;
static uint32_t g_fake_qpc_hi     = 0u;

typedef struct {
  uint32_t canonAddr;
  uint32_t len;
} ExtraCap;

static ExtraCap g_extra_caps[MAX_EXTRA_CAPS];
static uint32_t g_extra_cap_count = 0u;

static __attribute__((unused)) void add_extra_cap(uint32_t canonAddr, uint32_t len) {
  if (g_extra_cap_count < MAX_EXTRA_CAPS && len > 0u) {
    g_extra_caps[g_extra_cap_count].canonAddr = canonAddr;
    g_extra_caps[g_extra_cap_count].len = len;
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
typedef void  (__stdcall *Com_SetCursorItem_t)(void *pInv, void *pItem);
typedef void  (__stdcall *Com_PathSetTargetUnit_t)(void *pPath, void *pTarget);
typedef void *(__stdcall *Com_GetLevelsTxt_t)(int32_t levelId);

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
static Com_SetCursorItem_t      fn_SetCursorItem      = NULL;
static Com_PathSetTargetUnit_t  fn_PathSetTargetUnit  = NULL;
static Com_GetLevelsTxt_t       fn_GetLevelsTxt       = NULL;

static uint32_t g_item_sword = 0u;
static uint32_t g_item_ring  = 0u;
static uint32_t g_item_armor = 0u;
static uint32_t g_item_plate = 0u;
static uint32_t g_item_tbk   = 0u;
static uint32_t g_item_ibk   = 0u;
static uint32_t g_item_tsc   = 0u;
static uint32_t g_item_isc   = 0u;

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
    fprintf(stderr, "[k6-depth1] allocator overflow (setup=%d size=%u)\n", g_in_setup_phase, sz);
    TerminateProcess(GetCurrentProcess(), 21);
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

static void __fastcall stub_fog_10050(void *pCs, int line) { (void)pCs; (void)line; }
static void __stdcall stub_EnterCriticalSection(void *pCs) { (void)pCs; }
static void __stdcall stub_LeaveCriticalSection(void *pCs) { (void)pCs; }

static DWORD __stdcall stub_GetTickCount(void) { return g_fake_tick_count; }
static BOOL __stdcall stub_QueryPerformanceCounter(LARGE_INTEGER *lpOut) {
  if (lpOut) {
    lpOut->u.LowPart  = g_fake_qpc_lo;
    lpOut->u.HighPart = (LONG)g_fake_qpc_hi;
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

static void install_hooks(void) {
  struct { uint32_t ord; void *fn; } fogHooks[] = {
    { 10024u, (void *)(uintptr_t)stub_fog_10024 },
    { 10042u, (void *)(uintptr_t)stub_fog_10042 },
    { 10043u, (void *)(uintptr_t)stub_fog_10043 },
    { 10045u, (void *)(uintptr_t)stub_fog_10045 },
    { 10046u, (void *)(uintptr_t)stub_fog_10046 },
    { 10047u, (void *)(uintptr_t)stub_fog_10047 },
    { 10050u, (void *)(uintptr_t)stub_fog_10050 },
  };
  for (size_t i = 0; i < sizeof(fogHooks) / sizeof(fogHooks[0]); i++) {
    void *orig = (void *)(uintptr_t)GetProcAddress(g_hFog, MAKEINTRESOURCEA(fogHooks[i].ord));
    if (!orig) {
      fprintf(stderr, "[k6-depth1] missing Fog.#%u\n", fogHooks[i].ord);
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
  HMODULE hK32 = GetModuleHandleA("kernel32.dll");
  if (hK32) {
    void *origTick = (void *)(uintptr_t)GetProcAddress(hK32, "GetTickCount");
    if (origTick) {
      hook_module_iat_ptr(g_hCom, origTick, (void *)(uintptr_t)stub_GetTickCount);
      hook_module_iat_ptr(g_hGame, origTick, (void *)(uintptr_t)stub_GetTickCount);
    }
    void *origQpc = (void *)(uintptr_t)GetProcAddress(hK32, "QueryPerformanceCounter");
    if (origQpc) hook_module_iat_ptr(g_hGame, origQpc, (void *)(uintptr_t)stub_QueryPerformanceCounter);
    void *origEnterCs = (void *)(uintptr_t)GetProcAddress(hK32, "EnterCriticalSection");
    if (origEnterCs) hook_module_iat_ptr(g_hGame, origEnterCs, (void *)(uintptr_t)stub_EnterCriticalSection);
    void *origLeaveCs = (void *)(uintptr_t)GetProcAddress(hK32, "LeaveCriticalSection");
    if (origLeaveCs) hook_module_iat_ptr(g_hGame, origLeaveCs, (void *)(uintptr_t)stub_LeaveCriticalSection);
  }
}

/* ------------------------------- PAGEIMG Loader */

static void load_datatbls_img(const char *imgPath) {
  FILE *fp = fopen(imgPath, "rb");
  if (!fp) {
    fprintf(stderr, "[k6-depth1] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[k6-depth1] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  DWORD oldProt = 0;
  VirtualProtect((void *)(D2COM_PREF_BASE + 0x99000u + g_com_rebase), 0xA000u, PAGE_READWRITE, &oldProt);

  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[k6-depth1] short read at page %u\n", i);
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

static char g_pre_json[262144];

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
        fprintf(stderr, "[k6-depth1] stage json overflow\n");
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

static void reset_case(void) {
  memset((void *)(uintptr_t)STAGE_BASE, 0, STAGE_FIXED_SIZE);
  g_in_setup_phase  = 1;
  g_setup_top       = STAGE_SETUP_BASE;
  g_heap_top        = HEAP_BASE;
  g_alloc_count     = 0u;
  g_extra_cap_count = 0u;
  g_fake_tick_count = 0u;
  g_fake_qpc_lo     = 0u;
  g_fake_qpc_hi     = 0u;

  U8(STAGE_GAME + 0x6Du)  = 0u;
  U32(STAGE_GAME + 0x70u) = 1u;
  U16(STAGE_GAME + 0x78u) = 100u; /* item format v1.13c */
  U32(STAGE_GAME + 0xA8u) = 100u;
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

static uint32_t stage_room_with_coll(uint32_t pRoom, uint32_t pRoomEx, uint32_t pLevel, uint32_t levelId) {
  stage_room(pRoom, pRoomEx, pLevel, levelId);
  uint32_t ppNear = (uint32_t)(uintptr_t)bump_alloc(8u);
  U32(ppNear) = pRoom;
  U32(pRoom + 0x00u) = ppNear;
  U32(pRoom + 0x24u) = 1u;
  uint32_t pColl = (uint32_t)(uintptr_t)bump_alloc(0x28u);
  uint32_t pMap  = (uint32_t)(uintptr_t)bump_alloc(32u * 32u * 2u);
  U32(pColl + 0x00u) = 4992u;
  U32(pColl + 0x04u) = 4992u;
  U32(pColl + 0x08u) = 32u;
  U32(pColl + 0x0Cu) = 32u;
  U32(pColl + 0x10u) = 998u;
  U32(pColl + 0x14u) = 998u;
  U32(pColl + 0x18u) = 6u;
  U32(pColl + 0x1Cu) = 6u;
  U32(pColl + 0x20u) = pMap;
  U32(pColl + 0x24u) = pMap + 32u * 32u * 2u;
  U32(pRoom + 0x20u) = pColl;
  U32(pRoom + 0x4Cu) = 4992u;
  U32(pRoom + 0x50u) = 4992u;
  U32(pRoom + 0x54u) = 32u;
  U32(pRoom + 0x58u) = 32u;
  U32(pRoom + 0x5Cu) = 998u;
  U32(pRoom + 0x60u) = 998u;
  U32(pRoom + 0x64u) = 6u;
  U32(pRoom + 0x68u) = 6u;
  return pMap;
}

static void stage_dynamic_path(uint32_t pUnit, uint32_t pPath, uint32_t pRoom, uint16_t x, uint16_t y) {
  U32(pUnit + 0x2Cu)  = pPath;
  U16(pPath + 0x00u)  = 0x8000u;
  U16(pPath + 0x02u)  = x;
  U16(pPath + 0x04u)  = 0x8000u;
  U16(pPath + 0x06u)  = y;
  U32(pPath + 0x1Cu)  = pRoom;
  U32(pPath + 0x30u)  = pUnit;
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
    U32(pUData + 0x28u) = pAiGen;
    U32(pUData + 0x2Cu) = pAiCtrl;
  }
}

static void stage_item_unit(
    uint32_t pUnit, uint32_t pUData, uint32_t pPath, uint32_t pRoom,
    uint32_t classId, uint32_t guid, uint32_t quality, uint32_t ilvl,
    uint16_t format, uint32_t seedLo) {
  stage_unit_common(pUnit, pUData, pPath, pRoom, 4u, classId, guid, 3u, 5000u, 5000u, seedLo);
  U32(pUData + 0x00u) = quality;
  U32(pUData + 0x04u) = seedLo ? seedLo : 0x12345679u;
  U32(pUData + 0x08u) = 0x0000029Au;
  U32(pUData + 0x0Cu) = 0u;
  U32(pUData + 0x10u) = seedLo ? seedLo : 0x12345679u;
  U32(pUData + 0x18u) = 0x00000010u; /* ITEMFLAG_IDENTIFIED */
  U32(pUData + 0x2Cu) = ilvl;
  U16(pUData + 0x30u) = format;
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

static void stage_ai_param(
    uint32_t pAiParam, uint32_t pAiCtrl, uint32_t pTarget, uint32_t nDist, uint32_t bInMelee, uint32_t pMonStatsTxt) {
  U32(pAiParam + 0x00u) = pAiCtrl;
  U32(pAiParam + 0x08u) = pTarget;
  U32(pAiParam + 0x14u) = nDist;
  U32(pAiParam + 0x18u) = bInMelee;
  U32(pAiParam + 0x1Cu) = pMonStatsTxt;
}

static uint32_t attach_skill(uint32_t pUnit, int32_t skillId, int32_t level, int setUsed) {
  uint32_t pList = U32(pUnit + 0xA8u);
  if (pList == 0u) {
    pList = (uint32_t)(uintptr_t)fn_AllocSkillList(NULL);
    U32(pUnit + 0xA8u) = pList;
  }
  fn_SetSkillLevel((void *)(uintptr_t)pUnit, skillId, level, 1, 0, 0);
  uint32_t pSk = U32(pList + 0x04u); /* D2SkillListStrc.pFirstSkill is at +0x04 */
  uint32_t found = 0u;
  while (pSk != 0u) {
    uint32_t pTxt = U32(pSk + 0x00u);
    if (pTxt != 0u && (int32_t)S16(pTxt + 0x00u) == skillId) {
      found = pSk;
      break;
    }
    pSk = U32(pSk + 0x04u);
  }
  if (setUsed && found != 0u) {
    U32(pList + 0x10u) = found;
  }
  return found;
}

static uint32_t stage_player_inv(uint32_t pUnit) {
  uint32_t pInv = (uint32_t)(uintptr_t)fn_AllocInventory(NULL, (void *)(uintptr_t)pUnit);
  U32(pUnit + 0x60u) = pInv;
  return pInv;
}

static void set_unit_alignment(uint32_t pUnit, int32_t alignVal) {
  void *pSub = fn_AllocStatList(NULL, 0x40u, 0u, (int32_t)U32(pUnit + 0x00u), (int32_t)U32(pUnit + 0x0Cu));
  fn_SetStatListState(pSub, 0x69);
  fn_SetStatIfValid(pSub, 0xAC, alignVal, 0u);
  fn_MergeStatLists((void *)(uintptr_t)pUnit, pSub, 1);
  fn_ToggleGfxState((void *)(uintptr_t)pUnit, 0x69, 1);
}

static uint32_t stage_player_pets(uint32_t pUData) {
  uint32_t pPlayerPets = (uint32_t)(uintptr_t)bump_alloc(0x10u);
  uint32_t pSlots      = (uint32_t)(uintptr_t)bump_alloc(32u * 0x0Cu);
  for (uint32_t t = 0u; t < 32u; t++) {
    U32(pSlots + t * 0x0Cu + 0x08u) = (t == 7u) ? 1u : 8u; /* nMaxAllowed */
  }
  U32(pPlayerPets + 0x00u) = pSlots;
  U32(pUData + 0x44u)      = pPlayerPets;
  return pSlots;
}

static void stage_quest_records_for_player(uint32_t pUData) {
  for (uint32_t d = 0u; d < 3u; d++) {
    uint32_t pQRec = (uint32_t)(uintptr_t)bump_alloc(0x10u);
    uint32_t pBuf  = (uint32_t)(uintptr_t)bump_alloc(0x60u);
    U32(pQRec + 0x00u) = pBuf;
    U32(pQRec + 0x04u) = 0x60u;
    U32(pUData + 0x10u + d * 4u) = pQRec;
  }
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

static void canonicalize_d2game_ptrs_range(uint32_t startAddr, uint32_t endAddr) {
  uint32_t lo = (uint32_t)(uintptr_t)g_hGame;
  uint32_t hi = lo + 0x130000u;
  uint32_t delta = (uint32_t)g_game_rebase;
  uint32_t stkLo = (g_thunk_saved_esp > 0x4000u) ? (g_thunk_saved_esp - 0x4000u) : 0u;
  uint32_t stkHi = g_thunk_saved_esp + 0x1000u;
  for (uint32_t a = startAddr; a + 4u <= endAddr; a += 4u) {
    uint32_t v = U32(a);
    if (delta != 0u && v >= lo && v < hi && (v & 3u) == 0u) {
      U32(a) = v - delta;
    } else if (stkLo != 0u && v >= stkLo && v < stkHi) {
      U32(a) = 0x7E000000u;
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
  static char postJson[262144];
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
            "[k6-depth1] HW FAULT at %s (0x%08X) case %d (%s): code=0x%08X eip=0x%08X (gameVA=0x%08lX) addr=0x%08X\n",
            fnName, canonVa, caseIdx, label, g_fault_code, g_fault_eip, (unsigned long)gameOff, g_fault_addr);
    TerminateProcess(GetCurrentProcess(), 30);
  }

  if (expectAssert && g_thunk_faulted != 2) {
    fprintf(stderr, "[k6-depth1] EXPECTED ASSERT did not fire at %s (0x%08X) case %d (%s)\n",
            fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 31);
  }
  if (!expectAssert && g_thunk_faulted == 2) {
    fprintf(stderr, "[k6-depth1] UNEXPECTED Fog.#10024 assert line %u at %s (0x%08X) case %d (%s)\n",
            g_assert_line, fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 32);
  }

  if (g_thunk_faulted == 0) {
    uint32_t actualPop = g_thunk_esp_after - g_thunk_esp_before;
    if (actualPop != spec->calleePop) {
      fprintf(stderr,
              "[k6-depth1] ESP MISMATCH at %s (0x%08X) case %d (%s): actualPop=0x%X expected=0x%X\n",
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
    if (!g_item_sword && code == 0x20647373u) g_item_sword = id; /* 'ssd ' */
    if (!g_item_ring  && code == 0x206E6972u) g_item_ring  = id; /* 'rin ' */
    if (!g_item_armor && code == 0x20697571u) g_item_armor = id; /* 'qui ' */
    if (!g_item_plate && code == 0x20746C70u) g_item_plate = id; /* 'plt ' */
    if (!g_item_tbk   && code == 0x206B6274u) g_item_tbk   = id; /* 'tbk ' */
    if (!g_item_ibk   && code == 0x206B6269u) g_item_ibk   = id; /* 'ibk ' */
    if (!g_item_tsc   && code == 0x20637374u) g_item_tsc   = id; /* 'tsc ' */
    if (!g_item_isc   && code == 0x20637369u) g_item_isc   = id; /* 'isc ' */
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
  g_items_txtlink.dwPad    = 0u;
  g_items_txtlink.pNodes   = g_items_txtlink_nodes;
  U32(D2COM_PREF_BASE + 0x9FF6Cu + g_com_rebase) = (uint32_t)(uintptr_t)&g_items_txtlink;
}

/* =========================================================================
 * GROUP 1 — Zero-case 105-list VA: 0x6FCEA760 (MONREG_SelectRegionMonsterTypes)
 * ========================================================================= */
static void emit_group1_zero_case(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  static const struct {
    int32_t  levelId;
    uint32_t bAlt;
    uint32_t seedLo;
    const char *tag;
  } kCases[] = {
    {   2, 0u, 0x11223345u, "blood_moor_norm" },
    {   2, 1u, 0x22334457u, "blood_moor_nm" },
    {  41, 0u, 0x33445569u, "rocky_waste_norm" },
    {  76, 1u, 0x4455667Bu, "spider_forest_nm" },
    { 104, 0u, 0x5566778Du, "outer_steppes_norm" },
    { 110, 0u, 0x6677889Fu, "bloody_foothills_ranged_norm" },
    { 111, 1u, 0x778899B1u, "frigid_highlands_ranged_nm" },
  };

  for (size_t k = 0; k < sizeof(kCases) / sizeof(kCases[0]); k++) {
    reset_case();
    uint32_t pLevelsTxt = (uint32_t)(uintptr_t)fn_GetLevelsTxt(kCases[k].levelId);
    uint32_t pSeed   = STAGE_SCRATCH;
    uint32_t pMonReg = STAGE_SCRATCH + 0x40u; /* 0x2D0 bytes inside 0x1000 scratch */
    U32(pSeed + 0x00u) = kCases[k].seedLo;
    U32(pSeed + 0x04u) = 0x0000029Au;
    U8(pMonReg + 0x00u) = U8(pLevelsTxt + 0x03u);
    U32(pMonReg + 0x2C0u) = (uint32_t)kCases[k].levelId;

    c = make_call();
    c.eax = kCases[k].bAlt;
    c.ebx = pSeed;
    c.nargs = 2;
    c.args[0] = pLevelsTxt;
    c.args[1] = pMonReg;
    c.calleePop = 8u;
    ts[0] = (int64_t)kCases[k].bAlt;
    ts[1] = (int64_t)pSeed;
    ts[2] = (int64_t)pLevelsTxt;
    ts[3] = (int64_t)pMonReg;
    snprintf(lbl, sizeof(lbl), "monreg_%s", kCases[k].tag);
    run_and_emit(0x6FCEA760u, "MONREG_SelectRegionMonsterTypes_6FCEA760_113c",
                 (int)k, lbl, &c, ts, 4, 0u, 0);
  }
}

/* =========================================================================
 * GROUP 2 — 20 All-Outputs-Identical Flagged VAs in 105-list + 0x6FD00D00
 * ========================================================================= */

/* Helper: stage per-tile D2RoomLogicalInfoStrc on pRoomEx for 0x6FC36E30 */
static void stage_logical_room_grid(uint32_t pRoomEx, uint32_t idxLeft, uint32_t idxRight) {
  uint32_t pLogInfo  = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  uint32_t pNodeA    = (uint32_t)(uintptr_t)bump_alloc(0x30u);
  uint32_t pNodeB    = (uint32_t)(uintptr_t)bump_alloc(0x30u);
  uint32_t pRowOffs  = (uint32_t)(uintptr_t)bump_alloc(8u * 4u);
  uint32_t pCells    = (uint32_t)(uintptr_t)bump_alloc(8u * 8u * 4u);

  U32(pNodeA + 0x28u) = idxLeft;
  U32(pNodeB + 0x28u) = idxRight;
  for (uint32_t ry = 0u; ry < 8u; ry++) {
    U32(pRowOffs + ry * 4u) = ry * 8u;
    for (uint32_t rx = 0u; rx < 8u; rx++) {
      U32(pCells + (ry * 8u + rx) * 4u) = (rx < 3u) ? pNodeA : pNodeB;
    }
  }
  U32(pLogInfo + 0x00u) = 0u; /* grid mode (bit 0 = 0) */
  U32(pLogInfo + 0x1Cu) = pCells;
  U32(pLogInfo + 0x20u) = pRowOffs;
  U32(pRoomEx + 0x64u)  = pLogInfo;
}

static void emit_group2_part_a(void) {
  X86CallSpec c;
  int64_t ts[10];
  char lbl[64];

  /* [G2-01] 0x6FC36E30 AI_ThinkPatrolAndAttack_6FC36E30_113c */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    /* RoomEx tile X/Y = 998..1003; tile 998..1000 -> coordIdx=1, tile 1001..1003 -> coordIdx=2 */
    stage_logical_room_grid(STAGE_ROOMEX0, 1u, 2u);

    uint16_t monX = (k == 0) ? 5000u : 5012u; /* 5000/5=1000 (idx 1), 5012/5=1002 (idx 2) */
    uint16_t tgtX = (k == 1) ? 5000u : 5013u; /* 5000 -> idx 1, 5013 -> idx 2 */
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 701u + (uint32_t)k, 1u, monX, 5005u, 0xD1010001u + (uint32_t)k * 17u);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 1u, 1u, tgtX, 5005u, 0xD1010002u);

    uint32_t pAiCtrl = U32(STAGE_UDATA0 + 0x2Cu);
    uint32_t pAiGen  = U32(STAGE_UDATA0 + 0x28u);
    uint32_t pAiCmd  = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    /* cmdId=0x0A at +0x08, cmdX at +0x0C, cmdY at +0x10 -> tile (1002, 1001) -> coordIdx=2 */
    U32(pAiCmd + 0x08u) = 0x0Au;
    S32(pAiCmd + 0x0Cu) = 5012;
    S32(pAiCmd + 0x10u) = 5005;
    U32(pAiGen + 0x10u) = pAiCmd;

    uint32_t pMonTxt = STAGE_SCRATCH + 0x200u;
    U16(pMonTxt + 0x56u) = (k == 4) ? 0u : 100u; /* aip1 */
    U16(pMonTxt + 0x5Cu) = (k == 4) ? 0u : 100u; /* aip2 */
    U16(pMonTxt + 0x62u) = 100u; /* aip3 */
    U16(pMonTxt + 0x68u) = 20u;  /* aip4 */
    U16(pMonTxt + 0x6Eu) = 15u;  /* aip5 */

    uint32_t bInMelee = (k == 2) ? 1u : 0u;
    uint32_t nDist    = (k == 2) ? 2u : (k == 3 ? 6u : (k == 4 ? 30u : 10u));
    stage_ai_param(STAGE_SCRATCH, pAiCtrl, STAGE_UNIT1, nDist, bInMelee, pMonTxt);
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "patrol_attack_d%d", k);
    run_and_emit(0x6FC36E30u, "AI_ThinkPatrolAndAttack_6FC36E30_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-02] 0x6FC91E10 D2Game_6FC91E10_113c (transfer invPage=2 trade items & purge invPage=1) */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 11u, 1u, 5004u, 5004u, 0xD1020001u);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 22u, 1u, 5006u, 5004u, 0xD1020002u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 11u);
    stage_client_pkt_pool(STAGE_CLIENT1);
    link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT1, 22u);
    U8(STAGE_CLIENT1 + 0x0Au) = 4u; /* expansion client */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    if (k != 1) {
      stage_player_inv(STAGE_UNIT0);
    }
    uint32_t pInv2 = stage_player_inv(STAGE_UNIT1);

    /* Place item into player2's grid */
    stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_ring, 501u + (uint32_t)k, 2u, 10u, 100u, 0xD1020010u + (uint32_t)k);
    U32(STAGE_UNIT2 + 0x10u) = 0u; /* ITEMMODE_STORED */
    uint8_t page = (k == 2) ? 1u : 2u;
    U8(STAGE_UDATA2 + 0x45u) = page;
    fn_PlaceInGridCell((void *)(uintptr_t)pInv2, (void *)(uintptr_t)STAGE_UNIT2, 0, 0, 16, 0, (int32_t)page);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);

    if (k == 3) {
      /* Add a second item on page 1 so both branches execute in one pass */
      uint32_t pItemB  = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pIDataB = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pIPathB = (uint32_t)(uintptr_t)bump_alloc(0x40u);
      stage_item_unit(pItemB, pIDataB, pIPathB, STAGE_ROOM0, g_item_ring, 520u, 2u, 12u, 100u, 0xD1020020u);
      U32(pItemB + 0x10u) = 0u;
      U8(pIDataB + 0x45u) = 1u;
      fn_PlaceInGridCell((void *)(uintptr_t)pInv2, (void *)(uintptr_t)pItemB, 2, 0, 16, 0, 1);
      insert_server_unit(STAGE_GAME, pItemB);
    }

    c = make_call();
    c.eax = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT1;
    c.calleePop = 8u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_GAME; ts[2] = STAGE_UNIT1;
    snprintf(lbl, sizeof(lbl), "trade_xfer_d%d", k);
    run_and_emit(0x6FC91E10u, "D2Game_6FC91E10_113c", k, lbl, &c, ts, 3, 0xFFFFFFFFu, 0);
  }

  /* [G2-03] 0x6FC7B9B0 ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 111u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD1030001u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    stage_quest_records_for_player(STAGE_UDATA0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Soldier unit (UNIT1) at (5004, 5004) */
    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 434u, 801u, 1u, 5004u, 5004u, 0xD1030002u);
    /* Dead prison door monster (classId=0x1B2, mode=0x0C) at (5006, 5004) in STAGE_ROOM0+0x74 */
    stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, 0x1B2u, 802u, 0x0Cu, 5006u, 5004u, 0xD1030003u);
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT2;

    /* Quest 0x20 on STAGE_GAME+0x10F4 */
    U32(STAGE_GAME + 0x10F4u) = STAGE_QUESTCTRL;
    U32(STAGE_QUESTCTRL + 0x00u) = STAGE_QUEST0;
    U32(STAGE_QUEST0 + 0x00u) = 0x20u;
    U32(STAGE_QUEST0 + 0x04u) = STAGE_GAME;
    U32(STAGE_QUEST0 + 0x18u) = STAGE_QUESTEX0;

    /* Put soldier GUID 801 in prison group 0 slot 0 (pExt + 0xB0) */
    U32(STAGE_QUESTEX0 + 0xB0u) = 801u;
    S32(STAGE_QUESTEX0 + 0x8Cu) = 5000;
    S32(STAGE_QUESTEX0 + 0x90u) = 5004;
    U8(STAGE_QUESTEX0 + 0x84u)  = 1u;

    if (k == 0) {
      /* Partial rescue: nTotal=15, nDead=2 (<5), nSaved=5 */
      U32(STAGE_QUESTEX0 + 0xA4u) = 15u;
      U32(STAGE_QUESTEX0 + 0xA8u) = 2u;
      U32(STAGE_QUESTEX0 + 0xACu) = 5u;
    } else if (k == 1) {
      /* Full rescue completion: nTotal=15, nDead=0, nSaved=15, all 3 flags set */
      U32(STAGE_QUESTEX0 + 0xA4u) = 15u;
      U32(STAGE_QUESTEX0 + 0xA8u) = 0u;
      U32(STAGE_QUESTEX0 + 0xACu) = 15u;
      U8(STAGE_QUESTEX0 + 0x86u)  = 1u;
      U8(STAGE_QUESTEX0 + 0x87u)  = 1u;
      U8(STAGE_QUESTEX0 + 0x88u)  = 1u;
    } else if (k == 2) {
      /* Too few saved (nSaved=10 <= 0x0B): early alert sync return */
      U32(STAGE_QUESTEX0 + 0xA4u) = 15u;
      U32(STAGE_QUESTEX0 + 0xA8u) = 5u;
      U32(STAGE_QUESTEX0 + 0xACu) = 10u;
      U8(STAGE_QUESTEX0 + 0x86u)  = 1u;
      U8(STAGE_QUESTEX0 + 0x87u)  = 1u;
      U8(STAGE_QUESTEX0 + 0x88u)  = 1u;
    } else {
      /* nDead=6 >= 5: skips pQuest+0x14=0x20 update */
      U32(STAGE_QUESTEX0 + 0xA4u) = 15u;
      U32(STAGE_QUESTEX0 + 0xA8u) = 6u;
      U32(STAGE_QUESTEX0 + 0xACu) = 5u;
    }

    c = make_call();
    c.nargs = 3;
    c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = STAGE_UNIT1;
    c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT1;
    snprintf(lbl, sizeof(lbl), "act5q2_rescue_d%d", k);
    run_and_emit(0x6FC7B9B0u, "ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-04] 0x6FC9E640 AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 810u + (uint32_t)k, 1u, 5004u, 5004u, 0xD1040001u + (uint32_t)k * 13u);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5008u, 5004u, 0xD1040002u);

    uint32_t pAiCtrl = U32(STAGE_UDATA0 + 0x2Cu);
    uint32_t pMonTxt = STAGE_SCRATCH + 0x200u;
    /* skill0 = Fire Bolt (36), skill1 = Frozen Armor (40, auraState=10) */
    S16(pMonTxt + 0x170u) = 36;
    S16(pMonTxt + 0x172u) = 40;
    U16(pMonTxt + 0x56u) = 100u; /* aip1 */
    U16(pMonTxt + 0x5Cu) = 100u; /* aip2 */
    U16(pMonTxt + 0x62u) = 100u; /* aip3 */
    U16(pMonTxt + 0x68u) = 20u;  /* aip4 */
    U16(pMonTxt + 0x6Eu) = 5u;   /* aip5 (stall ticks) */
    U16(pMonTxt + 0x74u) = 3u;   /* aip6 (cooldown) */
    U16(pMonTxt + 0x7Au) = 100u; /* aip7 */

    /* Mark aura state 10 active on pUnit so inner branches execute */
    fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, 10, 1);

    uint32_t bInMelee = 0u;
    uint32_t nDist = 6u;
    if (k == 0) {
      /* pendingStall != 0 -> stalls and clears +0x18 */
      S32(pAiCtrl + 0x18u) = 7;
    } else if (k == 1) {
      /* ranged skill0 cast: +0x18 = aip5, +0x1c = aip6 */
      S32(pAiCtrl + 0x18u) = 0;
      S32(pAiCtrl + 0x1Cu) = 0;
    } else if (k == 2) {
      /* cooldown active (+0x1c > 0), not in melee -> approach & decrement */
      S32(pAiCtrl + 0x18u) = 0;
      S32(pAiCtrl + 0x1Cu) = 4;
    } else {
      /* in melee range -> melee attack mode 4 + cooldown decrement */
      S32(pAiCtrl + 0x18u) = 0;
      S32(pAiCtrl + 0x1Cu) = 2;
      bInMelee = 1u;
      nDist = 2u;
    }

    stage_ai_param(STAGE_SCRATCH, pAiCtrl, STAGE_UNIT1, nDist, bInMelee, pMonTxt);
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "aura_los_caster_d%d", k);
    run_and_emit(0x6FC9E640u, "AI_AuraBuffAndLineOfSightSkillCaster_6FC9E640_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-05] 0x6FC91B00 PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 11u, 1u, 5004u, 5004u, 0xD1050001u);
    stage_unit_common(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, 0u, 1u, 99u, 1u, 5006u, 5004u, 0xD1050002u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 11u);
    stage_client_pkt_pool(STAGE_CLIENT1);
    link_player_client(STAGE_UNIT2, STAGE_UDATA2, STAGE_CLIENT1, 99u);
    U32(STAGE_UNIT0 + 0x64u) = 99u; /* partner GUID */
    U32(STAGE_UNIT2 + 0x64u) = 11u;
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);

    uint32_t pTrade1 = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pTrade2 = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pJmBuf  = (uint32_t)(uintptr_t)bump_alloc(0x10u);
    U16(pJmBuf + 0x00u) = 0x4D4Au; /* 'JM' empty item stream for rollback case */
    U16(pJmBuf + 0x02u) = 0u;
    U32(pTrade1 + 0x00u) = 4u;
    U32(pTrade1 + 0x04u) = pJmBuf;
    U32(pTrade2 + 0x00u) = 4u;
    U32(pTrade2 + 0x04u) = pJmBuf;
    U32(STAGE_UDATA0 + 0x5Cu) = pTrade1;
    U32(STAGE_UDATA2 + 0x5Cu) = pTrade2;
    U32(STAGE_UDATA0 + 0x50u) = (k == 1) ? 4u : 1u;
    U32(STAGE_UDATA2 + 0x50u) = (k == 1) ? 4u : 1u;

    stage_player_inv(STAGE_UNIT0);
    if (k != 2) {
      stage_player_inv(STAGE_UNIT2);
    }

    uint32_t itemCls = (k == 3) ? g_item_sword : g_item_ring;
    stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, itemCls, 601u + (uint32_t)k, 2u, 10u, 100u, 0xD1050010u + (uint32_t)k);
    U32(STAGE_UNIT1 + 0x10u) = 0u;
    U8(STAGE_UDATA1 + 0x45u) = 2u;
    S32(STAGE_PATH1 + 0x04u) = k;
    S32(STAGE_PATH1 + 0x08u) = 0;
    S32(STAGE_PATH1 + 0x0Cu) = k;
    S32(STAGE_PATH1 + 0x10u) = 0;
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    c = make_call();
    c.eax = STAGE_UNIT1; c.ecx = STAGE_GAME;
    c.nargs = 1; c.args[0] = STAGE_UNIT0; c.calleePop = 4u;
    ts[0] = STAGE_UNIT1; ts[1] = STAGE_GAME; ts[2] = STAGE_UNIT0;
    snprintf(lbl, sizeof(lbl), "trade_mirror_d%d", k);
    run_and_emit(0x6FC91B00u, "PLRTRADE_MirrorItemToPartnerTradeGrid_6FC91B00_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-06] 0x6FC3C1E0 AI_StepTurnAndCastSkill4_6FC3C1E0_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 820u + (uint32_t)k, 1u, 5004u, 5004u, 0xD1060001u + (uint32_t)k);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5009u, 5004u, 0xD1060002u);

    uint32_t pAiCtrl = U32(STAGE_UDATA0 + 0x2Cu);
    uint32_t pMonTxt = STAGE_SCRATCH + 0x200u;
    S16(pMonTxt + 0x178u) = 36;  /* wSkill4 = Fire Bolt */
    U16(pMonTxt + 0x56u)  = 10u; /* aip1 = wMaxDist */
    U16(pMonTxt + 0x5Cu)  = 3u;  /* aip2 = wMaxBursts */
    U16(pMonTxt + 0x62u)  = 25u; /* aip3 = wCooldown */
    U16(pMonTxt + 0x68u)  = 5u;  /* aip4 = wTurnDelay */

    uint32_t nDist = 6u;
    if (k == 0) {
      /* curFrame (100) < pAiCtrl+0x14 (150) -> stall 10 */
      U32(pAiCtrl + 0x14u) = 150u;
    } else if (k == 1) {
      /* nDist (20) > wMaxDist (10), +0x18 = 3 -> decrements +0x18 to 2, stalls 15 */
      U32(pAiCtrl + 0x14u) = 50u;
      U32(pAiCtrl + 0x18u) = 3u;
      nDist = 20u;
    } else if (k == 2) {
      /* Ready, nDist <= wMaxDist, burst count 1 -> casts wSkill4, count 1->2 */
      U32(pAiCtrl + 0x14u) = 50u;
      U32(pAiCtrl + 0x18u) = 1u;
      U32(pAiCtrl + 0x1Cu) = 2u;
    } else {
      /* Ready, burst count 3 -> newCount 4 > wMaxBursts(3) -> resets +0x18=0, sets cooldown */
      U32(pAiCtrl + 0x14u) = 50u;
      U32(pAiCtrl + 0x18u) = 3u;
      U32(pAiCtrl + 0x1Cu) = 4u;
    }

    stage_ai_param(STAGE_SCRATCH, pAiCtrl, STAGE_UNIT1, nDist, 0u, pMonTxt);
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "step_turn_cast4_d%d", k);
    run_and_emit(0x6FC3C1E0u, "AI_StepTurnAndCastSkill4_6FC3C1E0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-07] 0x6FC373D0 AI_ThinkPackIdlePatrol_6FC373D0_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 830u + (uint32_t)k, 1u, 5006u, 5006u, 0xD1070001u + (uint32_t)k * 31u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    uint32_t pAiCtrl = U32(STAGE_UDATA0 + 0x2Cu);
    uint32_t pAiGen  = U32(STAGE_UDATA0 + 0x28u);
    uint32_t pMonTxt = STAGE_SCRATCH + 0x200u;

    if (k == 0) {
      /* Follower with cmdId=8 -> break pack */
      uint32_t pCmd = (uint32_t)(uintptr_t)bump_alloc(0x20u);
      U32(pCmd + 0x08u) = 8u;
      U32(pAiGen + 0x10u) = pCmd;
    } else if (k == 1) {
      /* Follower with cmdId=2 -> pops & approaches target pos */
      uint32_t pCmd = (uint32_t)(uintptr_t)bump_alloc(0x20u);
      U32(pCmd + 0x08u) = 2u;
      S32(pCmd + 0x10u) = 5012;
      S32(pCmd + 0x14u) = 5008;
      U32(pAiGen + 0x10u) = pCmd;
    } else if (k == 2) {
      /* Leader patrolling (pAiGen->pLeader == UNIT0) */
      U32(pAiGen + 0x28u) = STAGE_GAME;
      U32(pAiGen + 0x2Cu) = 832u;
      U32(pAiGen + 0x30u) = 1u; /* UNIT_MONSTER */
      S32(pAiCtrl + 0x14u) = 10;
    } else {
      /* MonsterData+0x54 == 3 -> bBreakPack=true */
      U32(STAGE_UDATA0 + 0x54u) = 3u;
      U32(pAiGen + 0x28u) = STAGE_GAME;
      U32(pAiGen + 0x2Cu) = 833u;
      U32(pAiGen + 0x30u) = 1u;
    }

    stage_ai_param(STAGE_SCRATCH, pAiCtrl, 0u, 15u, 0u, pMonTxt);
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "pack_idle_patrol_d%d", k);
    run_and_emit(0x6FC373D0u, "AI_ThinkPackIdlePatrol_6FC373D0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-08] 0x6FCCE200 ITEMEVENT_ReanimateCorpseAsReturned_6FCCE200_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_logical_room_grid(STAGE_ROOMEX0, 1u, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD1080001u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 25, 0); /* STAT_LEVEL = 25 */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Dead monster corpse (mode = 12) */
    uint32_t corpseMode = (k == 3) ? 1u : 12u;
    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 840u + (uint32_t)k, corpseMode, 5007u, 5005u, 0xD1080010u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    uint32_t monCls = (k == 0) ? 451u : (k == 1 ? 0u : (k == 2 ? 1u : 451u));
    c = make_call();
    c.ecx = STAGE_GAME;
    c.nargs = 5;
    c.args[0] = STAGE_UNIT1;
    c.args[1] = 0u;
    c.args[2] = 0u;
    c.args[3] = monCls;
    c.args[4] = 1u; /* owner GUID */
    c.calleePop = 20u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT1; ts[2] = 0; ts[3] = 0; ts[4] = (int64_t)monCls; ts[5] = 1;
    snprintf(lbl, sizeof(lbl), "reanimate_corpse_d%d", k);
    run_and_emit(0x6FCCE200u, "ITEMEVENT_ReanimateCorpseAsReturned_6FCCE200_113c", k, lbl, &c, ts, 6, 0xFFFFFFFFu, 0);
  }

  /* [G2-09] 0x6FC91330 PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 11u, 1u, 5004u, 5004u, 0xD1090001u);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 22u, 1u, 5006u, 5004u, 0xD1090002u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 11u);
    stage_client_pkt_pool(STAGE_CLIENT1);
    link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT1, 22u);
    U32(STAGE_UNIT0 + 0x64u) = 22u;
    U32(STAGE_UNIT1 + 0x64u) = 11u;
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    uint32_t pInv1 = stage_player_inv(STAGE_UNIT0);
    uint32_t pInv2 = stage_player_inv(STAGE_UNIT1);

    uint32_t pTrade1 = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pTrade2 = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    U32(STAGE_UDATA0 + 0x5Cu) = pTrade1;
    U32(STAGE_UDATA1 + 0x5Cu) = pTrade2;
    U32(STAGE_UDATA0 + 0x50u) = (k == 1) ? 4u : 1u;
    U32(STAGE_UDATA1 + 0x50u) = (k == 1) ? 4u : 1u;

    /* Item being removed from player0's trade grid */
    stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_ring, 701u, 2u, 10u, 100u, 0xD1090010u);
    U32(STAGE_UNIT2 + 0x10u) = 0u;
    U8(STAGE_UDATA2 + 0x45u) = 2u;
    fn_PlaceInGridCell((void *)(uintptr_t)pInv1, (void *)(uintptr_t)STAGE_UNIT2, 0, 0, 16, 0, 2);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);

    if (k >= 2) {
      /* Stage mirrored item in partner's inventory & matching trade node in pTrade1+0x08 */
      uint32_t pMirror  = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pMData   = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pMPath   = (uint32_t)(uintptr_t)bump_alloc(0x40u);
      stage_item_unit(pMirror, pMData, pMPath, STAGE_ROOM0, g_item_ring, 702u, 2u, 10u, 100u, 0xD1090020u);
      U32(pMirror + 0x10u) = 0u;
      U8(pMData + 0x45u) = 1u;
      fn_PlaceInGridCell((void *)(uintptr_t)pInv2, (void *)(uintptr_t)pMirror, 0, 0, 16, 0, 1);
      insert_server_unit(STAGE_GAME, pMirror);

      uint32_t pNode = (uint32_t)(uintptr_t)bump_alloc(0x14u);
      U32(pNode + 0x00u) = 701u; /* orig item GUID */
      U32(pNode + 0x04u) = 702u; /* mirrored item GUID */
      U32(pTrade1 + 0x08u) = pNode;
      if (k == 3) {
        U32(STAGE_UDATA0 + 0x50u) = 4u;
      }
    }

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 1; c.args[0] = STAGE_UNIT2; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT2;
    snprintf(lbl, sizeof(lbl), "trade_remove_d%d", k);
    run_and_emit(0x6FC91330u, "PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-10] 0x6FC65850 SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    uint32_t lvlId = (k == 0) ? 1u : 2u; /* 1=Rogue Encampment (town), 2=Blood Moor */
    uint32_t pMap  = stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, lvlId);
    if (k == 3) {
      /* Block entire collision grid -> reschedules event 5, returns 0 */
      memset((void *)(uintptr_t)pMap, 0xFF, 32u * 32u * 2u);
    }
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 5u, 1u, 1u, 5008u, 5008u, 0xD10A0001u + (uint32_t)k);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Armageddon (249, auraState=145) or Hurricane (250, auraState=144) */
    int32_t skId = (k == 2) ? 250 : 249;
    int32_t stId = (k == 2) ? 144 : 145;
    int32_t skLvl = (k == 2) ? 6 : 3;
    uint32_t pSk = attach_skill(STAGE_UNIT0, skId, skLvl, 1);
    if (pSk != 0u) {
      U32(pSk + 0x18u) = 12345u + (uint32_t)k * 777u; /* param1 seed */
    }
    fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, stId, 1);

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "event05_aura_strike_d%d", k);
    run_and_emit(0x6FC65850u, "SKILLS_Event05_PeriodicAuraRandomMissileStrike_6FC65850_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }
}

static void emit_group2_part_b(void) {
  X86CallSpec c;
  int64_t ts[10];
  char lbl[64];

  /* [G2-11] 0x6FCD3B20 SKILLS_DoFeralRageOrHungerHit_6FCD3B20_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 5u, 1u, 1u, 5004u, 5004u, 0xD10B0001u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 20, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 400 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 500 << 8, 0);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 850u, 1u, 5005u, 5004u, 0xD10B0002u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, (k == 2 ? (1 << 8) : (200 << 8)), 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 200 << 8, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    int32_t skId  = (k == 3) ? 242 : 232; /* 232=Feral Rage, 242=Hunger */
    int32_t skLvl = 5;
    uint32_t pSk = attach_skill(STAGE_UNIT0, skId, skLvl, 1);
    if (pSk != 0u) {
      U32(pSk + 0x18u) = (k == 0) ? 2u : 1u; /* hits remaining */
      U32(pSk + 0x1Cu) = 850u;               /* target GUID */
      U32(pSk + 0x20u) = 1u;                 /* target unit type (monster) */
    }
    U32(STAGE_UNIT0 + 0x48u) = 4u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "feral_hunger_hit_d%d", k);
    run_and_emit(0x6FCD3B20u, "SKILLS_DoFeralRageOrHungerHit_6FCD3B20_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-12] 0x6FC85E90 ACT1Q3_SpawnCairnStonePortalLightning_6FC85E90_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 4u); /* Stony Field */
    stage_logical_room_grid(STAGE_ROOMEX0, 1u, 1u);

    /* Cairn stone #1 (type 2, guid 55) */
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 2u, 17u, 55u, 1u, 5004u, 5004u, 0xD10C0001u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    if (k == 1 || k == 3) {
      /* Cairn stone #2 (type 2, guid 56) */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 2u, 18u, 56u, 1u, 5010u, 5008u, 0xD10C0002u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    }

    U32(STAGE_QUEST0 + 0x04u) = STAGE_GAME;
    U32(STAGE_QUEST0 + 0x18u) = STAGE_QUESTEX0;
    U8(STAGE_QUESTEX0 + 0x118u) = 1u; /* active flag */
    U8(STAGE_QUESTEX0 + 0x119u) = (k == 3) ? 1u : 0u; /* already-spawned early-return in k==3 */
    U16(STAGE_QUESTEX0 + 0x88u) = (k == 1) ? 2u : 1u; /* stone count */
    U32(STAGE_QUESTEX0 + 0x68u) = 55u; /* stone 0 guid */
    if (k == 1) {
      U32(STAGE_QUESTEX0 + 0x6Cu) = 56u; /* stone 1 guid */
    }
    if (k == 2) {
      /* Primary portal coords outside room -> exercises fallback pStone + (5, 5) */
      S32(STAGE_QUESTEX0 + 0x110u) = 9000;
      S32(STAGE_QUESTEX0 + 0x114u) = 9000;
    } else {
      S32(STAGE_QUESTEX0 + 0x110u) = 5008;
      S32(STAGE_QUESTEX0 + 0x114u) = 5008;
    }

    c = make_call();
    c.nargs = 2; c.args[0] = STAGE_QUEST0; c.args[1] = STAGE_QUESTEX0;
    c.calleePop = 8u;
    ts[0] = STAGE_QUEST0; ts[1] = STAGE_QUESTEX0;
    snprintf(lbl, sizeof(lbl), "cairn_lightning_d%d", k);
    run_and_emit(0x6FC85E90u, "ACT1Q3_SpawnCairnStonePortalLightning_6FC85E90_113c", k, lbl, &c, ts, 2, 0u, 0);
  }

  /* [G2-13] 0x6FC2DE70 SKILLS_SrvDo139_ChanneledHoseTick_6FC2DE70_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 860u, 1u, 5004u, 5004u, 0xD10D0001u + (uint32_t)k);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5010u, 5006u, 0xD10D0002u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    int32_t skId  = (k == 3) ? 230 : 41; /* 41=Inferno, 230=Arctic Blast */
    int32_t skLvl = (k == 3) ? 5 : 3;
    uint32_t pSk = attach_skill(STAGE_UNIT0, skId, skLvl, 1);
    if (pSk != 0u) {
      U32(pSk + 0x18u) = (k == 1) ? 90u : 120u; /* endFrame vs curFrame=100 */
    }
    U16(STAGE_PATH0 + 0x10u) = 5010u;
    U16(STAGE_PATH0 + 0x12u) = 5006u;
    if (k == 0 || k == 3) {
      fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, 0x0C, 1);
    }
    if (k == 2) {
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, 0x0C, 1);
    }

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "channeled_hose_d%d", k);
    run_and_emit(0x6FC2DE70u, "SKILLS_SrvDo139_ChanneledHoseTick_6FC2DE70_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-14] 0x6FC6CE10 SKILLS_SrvDo_LightningStrikeBounce_6FC6CE10_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD10E0001u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 24, 0);
    set_unit_alignment(STAGE_UNIT0, 2); /* STATE_ALIGNMENT(0x69) STAT_ALIGNMENT(0xAC) = 2 (player) */
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 870u, 1u, 5006u, 5004u, 0xD10E0002u);
    U32(STAGE_UNIT1 + 0xC4u) |= 0x08u; /* bit 3 required by filter 0xA783 */
    U32(U32(STAGE_UDATA1 + 0x28u) + 0x2Cu) = 0xFFFFFFFFu;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 200 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 200 << 8, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT1;
    if (k < 3) {
      /* Second bounce target monster in room unit list */
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, 1u, 871u, 1u, 5007u, 5004u, 0xD10E0003u);
      U32(STAGE_UNIT2 + 0xC4u) |= 0x08u; /* bit 3 required by filter 0xA783 */
      U32(U32(STAGE_UDATA2 + 0x28u) + 0x2Cu) = 0xFFFFFFFFu;
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 6, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 7, 200 << 8, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      U32(STAGE_UNIT1 + 0xE8u) = STAGE_UNIT2;
    }

    fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
    int32_t skLvl = (k == 0) ? 2 : (k == 1 ? 6 : (k == 2 ? 10 : 3));
    attach_skill(STAGE_UNIT0, 34, skLvl, 1); /* Lightning Strike = 34 */

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = 34u; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = 34; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "lightning_strike_bounce_d%d", k);
    run_and_emit(0x6FC6CE10u, "SKILLS_SrvDo_LightningStrikeBounce_6FC6CE10_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-15] 0x6FCF3A10 ITEMS_AutoStackGroundScrollIntoInventoryTome_6FCF3A10_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD10F0001u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    uint32_t pInv = stage_player_inv(STAGE_UNIT0);

    int useTp = (k >= 2);
    uint32_t tomeCls   = useTp ? g_item_tbk : g_item_ibk;
    uint32_t scrollCls = useTp ? g_item_tsc : g_item_isc;
    uint16_t suffix    = useTp ? 0x0016u : 0x0015u; /* matching +0x3E suffix */

    /* Tome in player inventory grid page 0 */
    stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, tomeCls, 901u, 2u, 1u, 100u, 0xD10F0010u);
    U32(STAGE_UNIT1 + 0x10u) = 0u; /* stored */
    U16(STAGE_UDATA1 + 0x3Eu) = suffix;
    U8(STAGE_UDATA1 + 0x45u) = 0u;
    int32_t tomeQty = (k == 0) ? 18 : (k == 1 ? 5 : (k == 2 ? 10 : 19));
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 70, tomeQty, 0); /* STAT_QUANTITY */
    fn_PlaceInGridCell((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT1, 0, 0, 16, 0, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    /* Scroll on ground / cursor */
    stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, scrollCls, 902u, 2u, 1u, 100u, 0xD10F0020u);
    U16(STAGE_UDATA2 + 0x3Eu) = suffix;
    int32_t scrollQty = (k == 0) ? 5 : (k == 1 ? 3 : (k == 2 ? 2 : 4));
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 70, scrollQty, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);

    c = make_call();
    c.nargs = 3;
    c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = STAGE_UNIT2;
    c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT2;
    snprintf(lbl, sizeof(lbl), "autostack_scroll_d%d", k);
    run_and_emit(0x6FCF3A10u, "ITEMS_AutoStackGroundScrollIntoInventoryTome_6FCF3A10_113c", k, lbl, &c, ts, 3, 0xFFFFFFFFu, 0);
  }

  /* [G2-16] 0x6FCD6840 SKILLS_SrvDoInfernoChannelTick_6FCD6840_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD1100001u + (uint32_t)k);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    int32_t skId  = (k == 3) ? 230 : 41;
    int32_t skLvl = (k == 3) ? 6 : (k == 2 ? 8 : 4);
    uint32_t pSk = attach_skill(STAGE_UNIT0, skId, skLvl, 1);
    if (pSk != 0u) {
      U32(pSk + 0x18u) = (k == 1) ? 80u : 130u; /* endFrame vs curFrame=100 */
    }
    U16(STAGE_PATH0 + 0x10u) = (k == 2) ? 5014u : 5010u;
    U16(STAGE_PATH0 + 0x12u) = (k == 2) ? 5002u : 5007u;
    if (k == 0 || k == 3) {
      fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, 0x0C, 1);
    }

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "inferno_channel_d%d", k);
    run_and_emit(0x6FCD6840u, "SKILLS_SrvDoInfernoChannelTick_6FCD6840_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-17] 0x6FCDB6A0 ACT4Q2_ProcessHellforgeSmashRewardWave_6FCDB6A0_113c */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 107u); /* River of Flame */
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 2u, 376u, 910u, 2u, 5006u, 5006u, 0xD1110001u + (uint32_t)k);

    /* Quest chain at STAGE_GAME+0x10F4 with seed at +0x18/+0x1C */
    U32(STAGE_GAME + 0x10F4u) = STAGE_QUESTCTRL;
    U32(STAGE_QUESTCTRL + 0x00u) = STAGE_QUEST0;
    U32(STAGE_QUESTCTRL + 0x18u) = 0x13572469u + (uint32_t)k * 97u;
    U32(STAGE_QUESTCTRL + 0x1Cu) = 0x0000029Au;

    U32(STAGE_QUEST0 + 0x04u) = STAGE_GAME;
    U32(STAGE_QUEST0 + 0x18u) = STAGE_QUESTEX0;

    if (k == 0) {
      U8(STAGE_QUESTEX0 + 0x03u) = 4u; /* wave 4 -> 3, 1 player */
      U8(STAGE_QUESTEX0 + 0x04u) = 1u;
    } else if (k == 1) {
      U8(STAGE_QUESTEX0 + 0x03u) = 2u; /* wave 2 -> 1, 2 players */
      U8(STAGE_QUESTEX0 + 0x04u) = 2u;
    } else if (k == 2) {
      U8(STAGE_QUESTEX0 + 0x03u) = 1u; /* final wave, Expansion Normal */
      U8(STAGE_QUESTEX0 + 0x04u) = 1u;
      U8(STAGE_GAME + 0x6Du) = 0u;
      U32(STAGE_GAME + 0x70u) = 1u;
    } else if (k == 3) {
      U8(STAGE_QUESTEX0 + 0x03u) = 1u; /* final wave, Expansion Hell */
      U8(STAGE_QUESTEX0 + 0x04u) = 1u;
      U8(STAGE_GAME + 0x6Du) = 2u;
      U32(STAGE_GAME + 0x70u) = 1u;
    } else {
      U8(STAGE_QUESTEX0 + 0x03u) = 1u; /* final wave, Classic (no rune) */
      U8(STAGE_QUESTEX0 + 0x04u) = 1u;
      U32(STAGE_GAME + 0x70u) = 0u;
    }

    c = make_call();
    c.esi = STAGE_UNIT0;
    c.nargs = 1; c.args[0] = STAGE_QUEST0; c.calleePop = 4u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_QUEST0;
    snprintf(lbl, sizeof(lbl), "hellforge_wave_d%d", k);
    run_and_emit(0x6FCDB6A0u, "ACT4Q2_ProcessHellforgeSmashRewardWave_6FCDB6A0_113c", k, lbl, &c, ts, 2, 0u, 0);
  }

  /* [G2-18] 0x6FCE1030 D2Game_6FCE1030_113c (Kashya merc hire) */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_logical_room_grid(STAGE_ROOMEX0, 1u, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5006u, 5006u, 0xD1120001u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 12, 0); /* player lvl 12 */
    /* Leave pClient NULL so 0x6FC68BA0's uninitialized 28B stack tail in S2C 0x27 is not copied into PKTNODE0 */
    uint32_t pPetSlots = stage_player_pets(STAGE_UDATA0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Stage pNpcControl at STAGE_GAME+0x1D24 with Kashya (150) at slot 0 */
    uint32_t pNpcCtrl = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    uint32_t pNpcTbl  = (uint32_t)(uintptr_t)bump_alloc(0x40u * 0x44u);
    uint32_t pShop    = (uint32_t)(uintptr_t)bump_alloc(64u * 16u);
    U32(STAGE_GAME + 0x1D24u) = pNpcCtrl;
    U32(pNpcCtrl + 0x04u)     = pNpcTbl;
    U32(pNpcTbl + 0x00u)      = 150u; /* Kashya classId */
    U32(pNpcTbl + 0x10u)      = pShop;

    /* Populate 2 hireling slots (16B each: u16 wHireId at +0, u32 bHired at +8, u32 bAvail at +0xC) */
    U16(pShop + 0x00u) = 1u;
    U16(pShop + 0x02u) = 0u; /* name index */
    U32(pShop + 0x04u) = 5u; /* level */
    U32(pShop + 0x08u) = (k == 1) ? 1u : 0u; /* slot 0 taken in case 1 */
    U32(pShop + 0x0Cu) = 1u;

    U16(pShop + 0x10u) = 2u;
    U16(pShop + 0x12u) = 1u;
    U32(pShop + 0x14u) = 7u;
    U32(pShop + 0x18u) = 0u;
    U32(pShop + 0x1Cu) = 1u;

    if (k == 2) {
      /* Expansion, already has a merc (petType=7) -> skips hire & refreshes roster */
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 271u, 920u, 1u, 5008u, 5006u, 0xD1120010u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      uint32_t pPetNode = (uint32_t)(uintptr_t)bump_alloc(0x28u);
      U32(pPetNode + 0x00u) = 0u;   /* flags: bit 0 = 0 (alive) */
      U32(pPetNode + 0x04u) = 920u; /* pet GUID */
      U32(pPetSlots + 7u * 0x0Cu) = pPetNode;
    } else if (k == 3) {
      /* Classic mode (bExpansion=0) */
      U32(STAGE_GAME + 0x70u) = 0u;
    }

    c = make_call();
    c.nargs = 3;
    c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = 150u;
    c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = 150;
    snprintf(lbl, sizeof(lbl), "kashya_merc_hire_d%d", k);
    run_and_emit(0x6FCE1030u, "D2Game_6FCE1030_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [G2-19] 0x6FCF57F0 ITEMS_EquipStoredItemToBodyLoc_6FCF57F0_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD1130001u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0, (k == 3 ? 5 : 100), 0); /* STR */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 2, (k == 3 ? 5 : 100), 0); /* DEX */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 30, 0);               /* LVL */
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    uint32_t pInv = stage_player_inv(STAGE_UNIT0);

    uint32_t itemCls = (k == 0 || k == 1) ? g_item_ring : (k == 2 ? g_item_armor : g_item_plate);
    uint32_t bodyLoc = (k == 0) ? 6u : (k == 1 ? 7u : 3u);
    stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, itemCls, 930u + (uint32_t)k, 2u, 10u, 100u, 0xD1130010u + (uint32_t)k);
    U32(STAGE_UNIT1 + 0x10u) = 0u; /* ITEMMODE_STORED */
    U8(STAGE_UDATA1 + 0x45u) = 0u;
    fn_PlaceInGridCell((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT1, 0, 0, 16, 0, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    c = make_call();
    c.eax = STAGE_UNIT0;
    c.nargs = 3;
    c.args[0] = STAGE_GAME; c.args[1] = 930u + (uint32_t)k; c.args[2] = bodyLoc;
    c.calleePop = 12u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_GAME; ts[2] = 930 + k; ts[3] = (int64_t)bodyLoc;
    snprintf(lbl, sizeof(lbl), "equip_stored_d%d", k);
    run_and_emit(0x6FCF57F0u, "ITEMS_EquipStoredItemToBodyLoc_6FCF57F0_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-20] 0x6FC71340 SKILLS_SrvDo_MonsterConvert_6FC71340_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 2u, 1u, 1u, 5004u, 5004u, 0xD1140001u + (uint32_t)k);
    int32_t plrLvl = (k == 1) ? 5 : 20;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, plrLvl, 0);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    stage_player_pets(STAGE_UDATA0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Dead usable monster corpse (mode=0x0C, classId=1 Skeleton) */
    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 940u, 0x0Cu, 5007u, 5004u, 0xD1140010u + (uint32_t)k);
    int32_t monLvl = (k == 1) ? 20 : 5;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, monLvl, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 0, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 120 << 8, 0);
    attach_skill(STAGE_UNIT1, 0, 1, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    U32(STAGE_GAME + 0x74u) = (k == 2) ? 0u : 1u;
    if (k == 2) {
      U32(STAGE_GAME + 0x70u) = 0u; /* Classic */
    }
    if (k == 3) {
      /* Living monster -> rejected early (returns 0) */
      U32(STAGE_UNIT1 + 0x10u) = 1u;
    }

    fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
    attach_skill(STAGE_UNIT0, 95, 5, 1); /* Revive = 95 */

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = 95u; c.args[1] = 5u;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = 95; ts[3] = 5;
    snprintf(lbl, sizeof(lbl), "monster_convert_revive_d%d", k);
    run_and_emit(0x6FC71340u, "SKILLS_SrvDo_MonsterConvert_6FC71340_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G2-21] 0x6FD00D00 SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00_113c (hidden 1-OK/3-assert in 105-list) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t uType = (uint32_t)k; /* 0=Player, 1=Monster, 2=Object, 3=Missile, 4=Item */
    uint16_t px = (uint16_t)(5002u + (uint32_t)k * 3u);
    uint16_t py = (uint16_t)(5003u + (uint32_t)k * 2u);
    if (uType == 1u) {
      stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 1u, 950u + (uint32_t)k, 1u, 5000u, 5000u, 0xD1150001u);
    } else if (uType == 4u) {
      stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, g_item_ring, 954u, 2u, 10u, 100u, 0xD1150005u);
      U32(STAGE_UNIT0 + 0x10u) = 3u; /* ITEMMODE_ON_GROUND -> sets dwExpire */
    } else {
      uint32_t cls = (uType == 2u) ? 1u : (uType == 3u ? 1u : 0u);
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, uType, cls, 950u + (uint32_t)k, 1u, 5000u, 5000u, 0xD1150001u + (uint32_t)k);
    }
    /* Clear room ptr on path so SUNIT_PlaceUnitAtRoomAndCoords genuinely links unit into STAGE_ROOM0 */
    if (uType == 2u || uType == 4u) {
      U32(STAGE_PATH0 + 0x00u) = 0u;
    } else {
      U32(STAGE_PATH0 + 0x1Cu) = 0u;
    }

    c = make_call();
    c.eax = py; c.ecx = STAGE_ROOM0; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = STAGE_GAME; c.args[1] = px;
    c.calleePop = 8u;
    ts[0] = py; ts[1] = STAGE_ROOM0; ts[2] = STAGE_UNIT0; ts[3] = STAGE_GAME; ts[4] = px;
    snprintf(lbl, sizeof(lbl), "place_unit_type%u", uType);
    run_and_emit(0x6FD00D00u, "SUNIT_PlaceUnitAtRoomAndCoords_6FD00D00_113c", k, lbl, &c, ts, 5, 0u, 0);
  }
}

/* =========================================================================
 * GROUP 3 — 3 #2030-Named all-fog-assert VAs (global all-fog-assert 3 -> 0)
 * ========================================================================= */
static void emit_group3_all_fog_assert(void) {
  X86CallSpec c;
  int64_t ts[10];
  char lbl[64];

  /* [G3-01] 0x6FC8B930 OBJECTS_LinkHellPortalToDestinationLevel_6FC8B930_113c */
  static const struct { uint32_t srcLvl; uint32_t dstLvl; const char *tag; } kHellPortals[] = {
    { 0x6Fu, 0x7Du, "frigid_to_abaddon" },
    { 0x70u, 0x7Eu, "arreat_to_pit_acheron" },
    { 0x71u, 0x7Fu, "tundra_to_infernal_pit" },
  };
  for (int k = 0; k < 3; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, kHellPortals[k].srcLvl);
    stage_room_with_coll(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, kHellPortals[k].dstLvl);
    U32(STAGE_ROOMEX1 + 0x28u) = 0x03100000u; /* DT1+preset+grid loaded */
    U32(STAGE_ROOM1 + 0x2Cu)   = STAGE_ACT0;
    U32(STAGE_ROOM1 + 0x34u)   = 3u;          /* populated + active */
    /* Link LEVEL0 -> LEVEL1 in DRLG level list (+0x1AC) */
    U32(STAGE_LEVEL0 + 0x1ACu) = STAGE_LEVEL1;
    /* Act 4 (index 4) points to STAGE_ACT0 (which owns STAGE_DRLG0) */
    U32(STAGE_GAME + 0xBCu + 4u * 4u) = STAGE_ACT0;
    /* Destination levels 0x7D..0x7F have LevelDef+0x90 == 1 -> stage portal target entry 0 (type 0x0B) */
    U32(STAGE_LEVEL1 + 0x1D8u) = 1u;
    U32(STAGE_LEVEL1 + 0x2Cu)  = 1000u + (uint32_t)k; /* tile X -> subtile 5003 + k*5 */
    U32(STAGE_LEVEL1 + 0x30u)  = 1000u;               /* tile Y -> subtile 5003 */
    U32(STAGE_LEVEL1 + 0x34u)  = 0x0Bu;               /* eType = 0x0B */

    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 2u, 0x3Cu, 960u + (uint32_t)k, 1u, 5004u, 5004u, 0xD1200001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.calleePop = 0u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0;
    snprintf(lbl, sizeof(lbl), "hell_portal_%s", kHellPortals[k].tag);
    run_and_emit(0x6FC8B930u, "OBJECTS_LinkHellPortalToDestinationLevel_6FC8B930_113c", k, lbl, &c, ts, 2, 0u, 0);
  }

  /* [G3-02] 0x6FC8BB60 OBJ_OperateFn_CowAndSpecialPortal_6FC8BB60_113c */
  static const struct { uint32_t objCls; uint32_t dstLvl; uint32_t actIdx; const char *tag; } kCowPortals[] = {
    { 0x064u, 0x49u, 1u, "duriel_chamber_0x64" },
    { 0x179u, 0x27u, 0u, "cow_level_0x27" },
    { 0x179u, 0x02u, 0u, "blood_moor_0x02" },
  };
  for (int k = 0; k < 3; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_room_with_coll(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, kCowPortals[k].dstLvl);
    U32(STAGE_ROOMEX1 + 0x28u) = 0x03100000u;
    U32(STAGE_ROOM1 + 0x2Cu)   = STAGE_ACT0;
    U32(STAGE_ROOM1 + 0x34u)   = 3u;
    U32(STAGE_LEVEL0 + 0x1ACu) = STAGE_LEVEL1;
    U32(STAGE_GAME + 0xBCu + kCowPortals[k].actIdx * 4u) = STAGE_ACT0;
    /* Stage portal target entry for LevelDef+0x90 == 1 (0x49) */
    U32(STAGE_LEVEL1 + 0x1D8u) = 1u;
    U32(STAGE_LEVEL1 + 0x2Cu)  = 1000u + (uint32_t)k;
    U32(STAGE_LEVEL1 + 0x30u)  = 1000u;
    U32(STAGE_LEVEL1 + 0x34u)  = 0u;

    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD1210001u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 2u, kCowPortals[k].objCls, 970u + (uint32_t)k, 1u, 5006u, 5004u, 0xD1210002u);
    if (kCowPortals[k].objCls == 0x179u) {
      U8(STAGE_UDATA1 + 0x04u) = (uint8_t)kCowPortals[k].dstLvl;
    }

    U32(STAGE_SCRATCH + 0x00u) = STAGE_GAME;
    U32(STAGE_SCRATCH + 0x04u) = STAGE_UNIT1;
    U32(STAGE_SCRATCH + 0x08u) = STAGE_UNIT0;

    c = make_call();
    c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "cow_portal_%s", kCowPortals[k].tag);
    run_and_emit(0x6FC8BB60u, "OBJ_OperateFn_CowAndSpecialPortal_6FC8BB60_113c", k, lbl, &c, ts, 1, 0xFFFFFFFFu, 0);
  }

  /* [G3-03] 0x6FD01C00 DUNGEON_ExecuteRoomTileWarpTransition_6FD01C00_113c */
  for (int k = 0; k < 3; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_room_with_coll(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, 8u); /* Den of Evil */
    U32(STAGE_ROOMEX1 + 0x28u) = 0x03100000u;
    U32(STAGE_ROOM1 + 0x2Cu)   = STAGE_ACT0;
    U32(STAGE_ROOM1 + 0x34u)   = 3u;
    U32(STAGE_LEVEL0 + 0x1ACu) = STAGE_LEVEL1;

    /* Link ROOMEX0 <-> ROOMEX1 via D2RoomTileStrc (+0x4C) and D2LvlWarpTxt (+0x10) */
    uint32_t pTile0 = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    uint32_t pTile1 = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    uint32_t pWarp0 = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pWarp1 = (uint32_t)(uintptr_t)bump_alloc(0x40u);

    U32(pWarp0 + 0x00u) = 4u; /* nSrcClassId */
    U32(pWarp1 + 0x00u) = 5u; /* nTargetWarpClassId */
    U32(pTile0 + 0x00u) = STAGE_ROOMEX1;
    U32(pTile0 + 0x10u) = pWarp0;
    U32(pTile1 + 0x00u) = STAGE_ROOMEX0;
    U32(pTile1 + 0x10u) = pWarp1;
    U32(STAGE_ROOMEX0 + 0x4Cu) = pTile0;
    U32(STAGE_ROOMEX1 + 0x4Cu) = pTile1;

    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 0u, 1u, 1u, 5004u, 5004u, 0xD1220001u);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0); /* Attack skill so hand-skill validation passes */
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    /* Source warp tile unit (type 5, classId=4) in ROOM0 */
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 5u, 4u, 980u, 0u, 5005u, 5004u, 0xD1220002u);

    if (k > 0) {
      /* Destination warp tile unit (type 5, classId=5) in ROOM1 at distinct coords */
      uint16_t wx = (k == 1) ? 5006u : 5012u;
      uint16_t wy = (k == 1) ? 5006u : 5010u;
      stage_unit_common(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM1, 5u, 5u, 981u, 0u, wx, wy, 0xD1220003u);
      U32(STAGE_ROOM1 + 0x74u) = STAGE_UNIT2;
    }

    c = make_call();
    c.eax = STAGE_UNIT1; c.esi = STAGE_UNIT0;
    c.nargs = 1; c.args[0] = STAGE_GAME; c.calleePop = 4u;
    ts[0] = STAGE_UNIT1; ts[1] = STAGE_UNIT0; ts[2] = STAGE_GAME;
    snprintf(lbl, sizeof(lbl), "tile_warp_d%d", k);
    run_and_emit(0x6FD01C00u, "DUNGEON_ExecuteRoomTileWarpTransition_6FD01C00_113c", k, lbl, &c, ts, 3, 0u, 0);
  }
}

/* =========================================================================
 * GROUP 4 — 7 #2030-Named Raw-Identical VAs (must clear mem_delta & raw >= 2)
 * ========================================================================= */
static void emit_group4_raw_identical(void) {
  X86CallSpec c;
  int64_t ts[10];
  char lbl[64];

  /* [G4-01] 0x6FCB8BA0 SKILLS_SrvDo_ApplyClawsOfThunderOrElementalCombo_6FCB8BA0_113c */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 6u, 1u, 1u, 5004u, 5004u, 0xD1300001u + (uint32_t)k * 37u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 30, 0);
    set_unit_alignment(STAGE_UNIT0, 2); /* STATE_ALIGNMENT(0x69) STAT_ALIGNMENT(0xAC) = 2 */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 19, (k == 3 ? 0 : 10000), 0); /* STAT_TOHIT */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 21, 50 + k * 10, 0);          /* STAT_MINDAMAGE */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 22, 80 + k * 15, 0);          /* STAT_MAXDAMAGE */
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    attach_skill(STAGE_UNIT0, 0, 1, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 990u, 1u, 5005u, 5004u, 0xD1300002u);
    U32(STAGE_UNIT1 + 0xC4u) |= 0x08u;
    U32(U32(STAGE_UDATA1 + 0x28u) + 0x2Cu) = 0xFFFFFFFFu;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 5, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 31, (k == 3 ? 50000 : 10), 0); /* STAT_ARMORCLASS */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 300 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 300 << 8, 0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    /* MUST use fn_PathSetTargetUnit so SUNIT_ValidatePathTargetUnit does NOT clear target */
    fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
    int32_t skId  = (k == 3) ? 274 : 269; /* 269=Claws of Thunder, 274=Blades of Ice */
    int32_t skLvl = 6 + k * 2;
    uint32_t pSk = attach_skill(STAGE_UNIT0, skId, skLvl, 1);
    if (pSk != 0u) {
      U32(pSk + 0x18u) = (uint32_t)(k % 3); /* combo charge tier 0, 1, 2 */
    }

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl;
    c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "claws_combo_d%d", k);
    run_and_emit(0x6FCB8BA0u, "SKILLS_SrvDo_ApplyClawsOfThunderOrElementalCombo_6FCB8BA0_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [G4-02] 0x6FCB3990 SKILLS_SpawnScatteredProjectilesAtTarget_6FCB3990_113c */
  static const struct { uint32_t nCount; uint32_t nSpread; const char *tag; } kScatter[] = {
    { 1u, 0u, "single_spread0" },
    { 3u, 4u, "triple_spread4" },
    { 5u, 6u, "penta_spread6" },
  };
  for (int k = 0; k < 3; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD1310001u + (uint32_t)k);
    stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 991u, 1u, 5010u, 5006u, 0xD1310002u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
    U16(STAGE_PATH0 + 0x10u) = 5010u;
    U16(STAGE_PATH0 + 0x12u) = 5006u;

    c = make_call();
    c.nargs = 8;
    c.args[0] = STAGE_GAME;
    c.args[1] = STAGE_UNIT0;
    c.args[2] = STAGE_UNIT0; /* pOwner */
    c.args[3] = 57u;         /* missileId = firebolt */
    c.args[4] = kScatter[k].nCount;
    c.args[5] = kScatter[k].nSpread;
    c.args[6] = 36u; /* skillId = Fire Bolt */
    c.args[7] = 5u;  /* skillLevel */
    c.calleePop = 0x20u;
    for (int i = 0; i < 8; i++) ts[i] = (int64_t)c.args[i];
    snprintf(lbl, sizeof(lbl), "scatter_%s", kScatter[k].tag);
    run_and_emit(0x6FCB3990u, "SKILLS_SpawnScatteredProjectilesAtTarget_6FCB3990_113c", k, lbl, &c, ts, 8, 0xFFFFFFFFu, 0);
  }

  /* [G4-03] 0x6FCDAD40 ACT4Q2_InitQuestData_6FCDAD40_113c */
  static const uint32_t kQuestAddrs[4] = {
    STAGE_QUEST0 + 0x100u,
    STAGE_SCRATCH + 0x200u,
    STAGE_SCRATCH + 0x400u,
    STAGE_SCRATCH + 0x600u,
  };
  for (int k = 0; k < 4; k++) {
    reset_case();
    uint32_t pQ = kQuestAddrs[k];
    U32(pQ + 0x04u) = STAGE_GAME;
    U8(STAGE_GAME + 0x6Du) = (uint8_t)(k % 3);
    c = make_call();
    c.ecx = pQ; c.calleePop = 0u;
    ts[0] = (int64_t)pQ;
    snprintf(lbl, sizeof(lbl), "act4q2_init_d%d", k);
    run_and_emit(0x6FCDAD40u, "ACT4Q2_InitQuestData_6FCDAD40_113c", k, lbl, &c, ts, 1, 0u, 0);
  }

  /* [G4-04] 0x6FCBFC00 SKILLS_ValidateSkillTargetAlignment113c */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD1330001u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    int32_t skId = 36; /* Fire Bolt */
    if (k == 0) {
      /* Invalid skillId = -1 -> returns 0 */
      skId = -1;
    } else if (k == 1) {
      /* Friendly player target + hostile skill -> returns 0 */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 0u, 2u, 1u, 5007u, 5004u, 0xD1330002u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      skId = 36;
    } else if (k == 2) {
      /* Corpse Explosion (74) on living monster -> clears target, returns 1 */
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 992u, 1u, 5007u, 5004u, 0xD1330003u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      skId = 74;
    } else if (k == 3) {
      /* Fire Bolt (36) on dead monster (mode=12) -> clears target, returns 1 */
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 993u, 12u, 5007u, 5004u, 0xD1330004u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      skId = 36;
    } else {
      /* Fire Bolt (36) on living hostile monster -> keeps target, returns 1 */
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 994u, 1u, 5007u, 5004u, 0xD1330005u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      skId = 36;
    }

    c = make_call();
    c.eax = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = STAGE_GAME; c.args[1] = (uint32_t)skId;
    c.calleePop = 8u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_GAME; ts[2] = skId;
    snprintf(lbl, sizeof(lbl), "validate_target_d%d", k);
    run_and_emit(0x6FCBFC00u, "SKILLS_ValidateSkillTargetAlignment113c", k, lbl, &c, ts, 3, 0xFFFFFFFFu, 0);
  }

  /* [G4-05] 0x6FC89C00 OBJ_RestoreUnitLifeAndManaToMax_6FC89C00_113c */
  static const struct { int32_t hp; int32_t maxHp; int32_t mana; int32_t maxMana; } kVitals[3] = {
    { 50 << 8, 350 << 8, 20 << 8, 220 << 8 },
    { 10 << 8, 500 << 8, 15 << 8,  90 << 8 },
    { 80 << 8, 120 << 8,  5 << 8, 410 << 8 },
  };
  for (int k = 0; k < 3; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD1340001u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, kVitals[k].hp, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, kVitals[k].maxHp, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 8, kVitals[k].mana, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 9, kVitals[k].maxMana, 0);
    U32(STAGE_SCRATCH + 0x00u) = STAGE_GAME;
    U32(STAGE_SCRATCH + 0x04u) = STAGE_UNIT1;
    U32(STAGE_SCRATCH + 0x08u) = STAGE_UNIT0;

    c = make_call();
    c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "restore_vitals_d%d", k);
    run_and_emit(0x6FC89C00u, "OBJ_RestoreUnitLifeAndManaToMax_6FC89C00_113c", k, lbl, &c, ts, 1, 0u, 0);
  }

  /* [G4-06] 0x6FCC3980 MONAI_ClearAiControlParam0_6FCC3980_113c */
  for (int k = 0; k < 3; k++) {
    reset_case();
    uint32_t pAiCtrl = STAGE_SCRATCH + 0x80u + (uint32_t)k * 0x40u;
    U32(pAiCtrl + 0x10u) = 0x11110001u + (uint32_t)k * 0x100u;
    U32(pAiCtrl + 0x14u) = 0xCAFE0001u + (uint32_t)k * 0x33u; /* cleared to 0 */
    U32(pAiCtrl + 0x18u) = 0x22220001u + (uint32_t)k * 0x100u;
    U32(STAGE_SCRATCH + 0x00u) = pAiCtrl;

    c = make_call();
    c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "clear_aictrl_param0_d%d", k);
    run_and_emit(0x6FCC3980u, "MONAI_ClearAiControlParam0_6FCC3980_113c", k, lbl, &c, ts, 1, 0u, 0);
  }

  /* [G4-07] 0x6FCC3990 MONAI_InitAiControlDefaultParams_6FCC3990_113c */
  for (int k = 0; k < 3; k++) {
    reset_case();
    uint32_t pAiCtrl = STAGE_SCRATCH + 0x80u + (uint32_t)k * 0x40u;
    U32(pAiCtrl + 0x10u) = 0x33330001u + (uint32_t)k * 0x100u;
    U32(pAiCtrl + 0x14u) = 0x1234u + (uint32_t)k;
    U32(pAiCtrl + 0x18u) = 0x5678u + (uint32_t)k;
    U32(pAiCtrl + 0x1Cu) = 0x9ABCu + (uint32_t)k;
    U32(STAGE_SCRATCH + 0x00u) = pAiCtrl;

    c = make_call();
    c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "init_aictrl_defaults_d%d", k);
    run_and_emit(0x6FCC3990u, "MONAI_InitAiControlDefaultParams_6FCC3990_113c", k, lbl, &c, ts, 1, 0u, 0);
  }
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "Usage: %s <d2game-datatbls-113c.img> <out.ndjson>\n", argv[0]);
    return 1;
  }
  const char *imgPath = argv[1];
  const char *outPath = argv[2];

  AddVectoredExceptionHandler(1, k6_veh);

  void *pTbls  = VirtualAlloc((void *)DATATBLS_BASE, DATATBLS_SIZE, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  void *pStage = VirtualAlloc((void *)STAGE_BASE, STAGE_TOTAL_SIZE, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  void *pHeap  = VirtualAlloc((void *)HEAP_BASE, HEAP_SIZE, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if ((uintptr_t)pTbls != DATATBLS_BASE || (uintptr_t)pStage != STAGE_BASE || (uintptr_t)pHeap != HEAP_BASE) {
    fprintf(stderr, "[k6-depth1] VirtualAlloc failed (%p %p %p)\n", pTbls, pStage, pHeap);
    fflush(stderr);
    return 1;
  }

  g_hStorm       = LoadLibraryA("Storm.dll");
  g_hFog         = LoadLibraryA("Fog.dll");
  HMODULE hLang  = LoadLibraryA("D2Lang.dll");
  HMODULE hCmp   = LoadLibraryA("D2CMP.dll");
  g_hCom         = LoadLibraryA("D2Common.dll");
  HMODULE hNet   = LoadLibraryA("D2Net.dll");
  g_hGame        = LoadLibraryA("D2Game.dll");
  if (!g_hStorm || !g_hFog || !hLang || !hCmp || !g_hCom || !hNet || !g_hGame) {
    fprintf(stderr, "[k6-depth1] LoadLibraryA failed\n");
    fflush(stderr);
    return 2;
  }

  g_com_rebase  = (uintptr_t)g_hCom - D2COM_PREF_BASE;
  g_game_rebase = (uintptr_t)g_hGame - D2GAME_PREF_BASE;
  if (g_com_rebase != 0) {
    fprintf(stderr, "[k6-depth1] unexpected D2Common rebase: %p\n", (void *)g_hCom);
    fflush(stderr);
    return 3;
  }

  {
    typedef void(__fastcall *FogInitSys_t)(int, void *);
    FogInitSys_t pInit = (FogInitSys_t)(uintptr_t)GetProcAddress(g_hFog, MAKEINTRESOURCEA(10089));
    if (pInit) pInit(1, NULL);
  }

  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110BE8u));
  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110BB8u));
  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110BD0u));
  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x111F58u));
  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x111C58u));
  InitializeCriticalSection((CRITICAL_SECTION *)(uintptr_t)STAGE_CS_GAME);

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
  fn_PlaceInGridCell    = (Com_PlaceInGridCell_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(11107));
  fn_SetCursorItem      = (Com_SetCursorItem_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10466));
  fn_PathSetTargetUnit  = (Com_PathSetTargetUnit_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10336));
  fn_GetLevelsTxt       = (Com_GetLevelsTxt_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10014));

  if (!fn_CreateStatListEx || !fn_SetUnitStat || !fn_AllocStatList || !fn_SetStatIfValid ||
      !fn_SetStatListState || !fn_MergeStatLists || !fn_ToggleGfxState || !fn_AllocSkillList ||
      !fn_SetSkillLevel || !fn_AllocInventory || !fn_PlaceItemInBodyLoc || !fn_PlaceInGridCell ||
      !fn_SetCursorItem || !fn_PathSetTargetUnit || !fn_GetLevelsTxt) {
    fprintf(stderr, "[k6-depth1] missing D2Common export\n");
    return 4;
  }

  discover_table_ids();

  g_out_fp = fopen(outPath, "wb");
  if (!g_out_fp) {
    fprintf(stderr, "[k6-depth1] failed to open %s for writing\n", outPath);
    return 5;
  }

  emit_group1_zero_case();
  emit_group2_part_a();
  emit_group2_part_b();
  emit_group3_all_fog_assert();
  emit_group4_raw_identical();

  fclose(g_out_fp);
  fprintf(stderr, "[k6-depth1] emitted %u vectors\n", g_total_emitted);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
