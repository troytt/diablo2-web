/*
 * k6-depth2-d2game-emitter.c — [K6] Depth Batch 2 Real-DLL Vector Deepening Emitter
 *
 * Loads real Diablo II: Lord of Destruction v1.13c DLLs (Storm.dll, Fog.dll,
 * D2Lang.dll, D2CMP.dll, D2Common.dll, D2Net.dll, D2Game.dll) under headless Wine,
 * hydrates canonical sgptDataTables + D2Common .data/.bss + Items linker table
 * from d2game-datatbls-113c.img, hooks Fog.#10024 (assert), Fog.#10042..10047 &
 * Storm.#401/#403/#405 (deterministic bump allocator), and KERNEL32!GetTickCount
 * + KERNEL32!QueryPerformanceCounter, and emits strictly new, non-asserting,
 * multi-branch real-DLL differential vectors for the 19 remaining >= 1,000B D2Game.dll
 * VAs in the frozen 105-VA scope (bringing >= 1,000B deepening to 22/22):
 *   - Group A (7 MonAI thinkers >= 1,000B, incl. 0x6FCA0F20 3,410B)
 *   - Group B (3 room object populators >= 1,000B)
 *   - Group C (3 object / quest operate handlers >= 1,000B)
 *   - Group D (6 skills / client / trade / items / NPC handlers >= 1,000B)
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
static uint32_t g_item_jav   = 0u;
static uint32_t g_item_key   = 0u;
static uint32_t g_item_bkd   = 0u;
static uint32_t g_item_vip   = 0u;
static uint32_t g_item_aqv   = 0u;
static uint32_t g_obj_chest  = 0u;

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
    fprintf(stderr, "[k6-depth2] allocator overflow (setup=%d size=%u)\n", g_in_setup_phase, sz);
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
      fprintf(stderr, "[k6-depth2] missing Fog.#%u\n", fogHooks[i].ord);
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
    fprintf(stderr, "[k6-depth2] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[k6-depth2] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  DWORD oldProt = 0;
  VirtualProtect((void *)(D2COM_PREF_BASE + 0x99000u + g_com_rebase), 0xA000u, PAGE_READWRITE, &oldProt);

  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[k6-depth2] short read at page %u\n", i);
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
        fprintf(stderr, "[k6-depth2] stage json overflow\n");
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
            "[k6-depth2] HW FAULT at %s (0x%08X) case %d (%s): code=0x%08X eip=0x%08X (gameVA=0x%08lX) addr=0x%08X\n",
            fnName, canonVa, caseIdx, label, g_fault_code, g_fault_eip, (unsigned long)gameOff, g_fault_addr);
    TerminateProcess(GetCurrentProcess(), 30);
  }

  if (expectAssert && g_thunk_faulted != 2) {
    fprintf(stderr, "[k6-depth2] EXPECTED ASSERT did not fire at %s (0x%08X) case %d (%s)\n",
            fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 31);
  }
  if (!expectAssert && g_thunk_faulted == 2) {
    fprintf(stderr, "[k6-depth2] UNEXPECTED Fog.#10024 assert line %u at %s (0x%08X) case %d (%s)\n",
            g_assert_line, fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 32);
  }

  if (g_thunk_faulted == 0) {
    uint32_t actualPop = g_thunk_esp_after - g_thunk_esp_before;
    if (actualPop != spec->calleePop) {
      fprintf(stderr,
              "[k6-depth2] ESP MISMATCH at %s (0x%08X) case %d (%s): actualPop=0x%X expected=0x%X\n",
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
    if (!g_item_jav   && code == 0x2076616Au) g_item_jav   = id; /* 'jav ' */
    if (!g_item_key   && code == 0x2079656Bu) g_item_key   = id; /* 'key ' */
    if (!g_item_bkd   && code == 0x20646B62u) g_item_bkd   = id; /* 'bkd ' */
    if (!g_item_vip   && code == 0x20706976u) g_item_vip   = id; /* 'vip ' */
    if (!g_item_aqv   && code == 0x20767161u) g_item_aqv   = id; /* 'aqv ' */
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
  uint32_t pObjs = U32(D2COM_PREF_BASE + 0xA0B94u + g_com_rebase);
  uint32_t nObjs = U32(D2COM_PREF_BASE + 0xA0B98u + g_com_rebase);
  for (uint32_t id = 1u; id < nObjs; id++) {
    uint32_t rec = pObjs + id * 0x1C0u;
    if (!g_obj_chest && U8(rec + 0x140u) == 1u && U8(rec + 0x121u) == 0u && (U32(rec + 0xDCu) >> 8) > 0u) {
      g_obj_chest = id;
    }
  }
  if (!g_obj_chest) g_obj_chest = 5u;
}

/* ------------------------------- Depth2 Staging Helpers */

static uint32_t stage_room_with_coll_rect(
    uint32_t pRoom, uint32_t pRoomEx, uint32_t pLevel, uint32_t levelId,
    uint32_t x0, uint32_t y0, uint32_t w, uint32_t h, uint16_t fillVal) {
  stage_room(pRoom, pRoomEx, pLevel, levelId);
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

static void stage_op_args(
    uint32_t pOp, uint32_t pGame, uint32_t pObj, uint32_t pPlr, uint32_t pSeed, uint32_t objId) {
  U32(pOp + 0x00u) = pGame;
  U32(pOp + 0x04u) = pObj;
  U32(pOp + 0x08u) = pPlr;
  U32(pOp + 0x0Cu) = pSeed;
  U32(pOp + 0x10u) = objId;
  if (pSeed != 0u && U32(pSeed) == 0u) {
    U32(pSeed + 0x00u) = 0x24681357u;
    U32(pSeed + 0x04u) = 0x00000123u;
  }
  if (pGame != 0u && pSeed != 0u) {
    U32(pGame + 0x10F0u) = pSeed;
  }
}

static void set_qbit(uint32_t pBuf, uint32_t questId, uint32_t bitIdx) {
  uint32_t idx = questId * 16u + bitIdx;
  U8(pBuf + (idx >> 3)) |= (uint8_t)(1u << (idx & 7u));
}

static void stage_quest_node(uint32_t questId, uint8_t bActive, uint8_t bStage) {
  U32(STAGE_QUEST0 + 0x00u) = questId;
  U32(STAGE_QUEST0 + 0x04u) = STAGE_GAME;
  U8(STAGE_QUEST0 + 0x09u)  = bActive;
  U8(STAGE_QUEST0 + 0x0Cu)  = bStage;
  U32(STAGE_QUEST0 + 0x18u) = STAGE_QUESTEX0;
  U32(STAGE_QUESTCTRL + 0x00u) = STAGE_QUEST0;
  U32(STAGE_QUESTCTRL + 0x0Cu) = 0x3579BDF1u;
  U32(STAGE_QUESTCTRL + 0x10u) = 0x0000029Au;
  U32(STAGE_GAME + 0x10F4u) = STAGE_QUESTCTRL;
}

/* =========================================================================
 * GROUP A — 7 Large MonAI Thinkers (>= 1,000B)
 * ========================================================================= */
static void emit_group_a_monai(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  /* [A1] 0x6FCA0F20 MONAI_GloamPackLightningDanceThink (3,410B, #2030 largest-9!) */
  for (int k = 0; k < 6; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 105u);
    uint16_t monX = 5004u, monY = 5004u;
    uint16_t tgtX = 5006u, tgtY = 5004u;
    if (k == 2) {
      /* dance6_walk_dest: far from dest coord (tgt + walk[1+24] = tgt + (-10,-3) or similar) */
      monX = 5020u; monY = 5020u; tgtX = 5002u; tgtY = 5002u;
    } else if (k == 3 || k == 4 || k == 5) {
      /* dance6_near: place monster near dest coord so dist <= 3 */
      /* idx = slot + aiState*4; for slot=1, aiState=6 -> idx=25; S + 25*8 + 0x98 = S + 0x160 = WALK[0..1] = (-10, -3) */
      tgtX = 5014u; tgtY = 5008u;
      if (k == 5) {
        /* aiState=12, slot=1 -> idx=49; S+49*8+0x98 = S+0x220 = WALK[48..49] */
        monX = 5008u; monY = 5008u;
      } else {
        monX = 5004u; monY = 5005u; /* tgt + (-10,-3) = (5004, 5005) */
      }
    }
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       118u, 7101u + (uint32_t)k, 1u, monX, monY, 0xD2010001u + (uint32_t)k * 29u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 24, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 180 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 180 << 8, 0);
    attach_skill(STAGE_UNIT0, 53, 5, 0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      0u, 1u, 7151u + (uint32_t)k, 1u, tgtX, tgtY, 0xD2010100u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 24, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 300 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 300 << 8, 0);

    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    if (k == 0) {
      U32(pAiParam + 0x14u) = 4u; /* pack gather scan (<4 gloams -> reset to 2, stall 8) */
    } else if (k == 1) {
      U32(pAiParam + 0x14u) = 6u;
      U32(pAiParam + 0x1Cu) = 5u; /* slot > 4 -> reset to 2, stall 8 */
    } else if (k == 2) {
      U32(pAiParam + 0x14u) = 6u;
      U32(pAiParam + 0x1Cu) = 1u; /* walk to dance dest */
    } else if (k == 3) {
      U32(pAiParam + 0x14u) = 6u;
      U32(pAiParam + 0x1Cu) = 1u;
      U32(STAGE_GAME + 0xA8u) = 100u; /* 100 % 67 != 0 -> stall 34 */
    } else if (k == 4) {
      U32(pAiParam + 0x14u) = 6u;
      U32(pAiParam + 0x18u) = 0u; /* shotCount = 0 < 3 */
      U32(pAiParam + 0x1Cu) = 1u;
      U32(STAGE_GAME + 0xA8u) = 134u; /* 134 % 67 == 0 -> cast lightning mode 7 */
    } else {
      U32(pAiParam + 0x14u) = 6u;
      U32(pAiParam + 0x18u) = 3u; /* shotCount >= 3 -> advance state & grant MF+50 statlist + event 0x0c */
      U32(pAiParam + 0x1Cu) = 1u;
      U32(STAGE_GAME + 0xA8u) = 134u;
      U8(STAGE_GAME + 0x6Du)  = 1u; /* NM -> MF +100 */
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, STAGE_UNIT1, (k == 2 ? 20u : 10u), 0u, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FCA0F20u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "gloam_dance_d%d", k);
    run_and_emit(0x6FCA0F20u, "MONAI_GloamPackLightningDanceThink_6FCA0F20_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A2] 0x6FC39E70 AI_ThinkHomeLeashedCaster (1,757B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 41u);
    uint16_t tgtX = (k == 1) ? 5060u : (k == 4 ? 5002u : 5012u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       267u, 7201u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2020001u + (uint32_t)k * 31u);
    U32(STAGE_PATH0 + 0x3Cu) = 2u;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 22, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 200 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    attach_skill(STAGE_UNIT0, 167, 4, 0);
    attach_skill(STAGE_UNIT0, 168, 4, 0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      0u, 1u, 7251u + (uint32_t)k, 1u, tgtX, 5004u, 0xD2020100u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t nDist = 10u, bMelee = 0u;
    if (k == 0) {
      nDist = 50u; /* > 0x2d -> stall 5 */
    } else if (k == 1) {
      nDist = 30u; /* target at 5060 >= 50 tiles from home 5004 -> leash return home */
    } else if (k == 2) {
      nDist = 25u; /* > 0x14 && distTargetToHome < 0x32 -> RunWanderAroundUnit */
    } else if (k == 3) {
      nDist = 10u;
      U32(pAiParam + 0x14u) = 99u; /* guarantees roll < 102 -> cast skill0 */
    } else {
      nDist = 2u; bMelee = 1u;
      U32(pAiParam + 0x18u) = 20u; /* >= maxCasts -> melee/close fallback */
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, STAGE_UNIT1, nDist, bMelee, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FC39E70u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "home_leash_caster_d%d", k);
    run_and_emit(0x6FC39E70u, "AI_ThinkHomeLeashedCaster_6FC39E70_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A3] 0x6FCA9C30 AI_Think_BurrowingScarabOrFrog (1,571B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 41u);
    if (k == 2) {
      stage_room_with_coll(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, 41u);
    }
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       110u, 7301u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2030001u + (uint32_t)k * 19u);
    U32(STAGE_PATH0 + 0x3Cu) = 2u;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 20, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 200 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
    attach_skill(STAGE_UNIT0, 223, 3, 0);

    uint32_t tgtPtr = 0u;
    uint32_t nDist = 12u;
    if (k >= 2) {
      uint32_t tgtRoom = (k == 2) ? STAGE_ROOM1 : STAGE_ROOM0;
      uint16_t tgtX = (k == 3) ? 5012u : 5022u;
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, tgtRoom,
                        0u, 1u, 7351u + (uint32_t)k, 1u, tgtX, 5004u, 0xD2030100u + (uint32_t)k);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      tgtPtr = STAGE_UNIT1;
      nDist = (k == 3) ? 8u : 18u;
    }
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    U32(STAGE_UNIT0 + 0xE8u) = tgtPtr;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    if (k == 0) {
      U32(pAiParam + 0x14u) = 0u; /* null target, state=0 -> schedule timer 0x0c */
    } else if (k == 1) {
      U32(pAiParam + 0x14u) = 3u; /* null target, state>0 -> unburrow & state=-1 */
    } else if (k == 2) {
      U32(pAiParam + 0x14u) = 0u; /* diff room + far -> StepRelative */
    } else if (k == 3) {
      U32(pAiParam + 0x14u) = 5u; /* burrowed state > 1 with dest -> burrow move mode 8 */
      S32(pAiParam + 0x18u) = 5008;
      S32(pAiParam + 0x1Cu) = 5006;
    } else {
      U32(pAiParam + 0x14u) = 0u; /* same room, far -> burrow roll */
      U32(STAGE_UNIT0 + 0x20u) = 0x00000003u; /* low roll for burrow < 60 */
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, tgtPtr, nDist, 0u, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FCA9C30u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "burrow_scarab_d%d", k);
    run_and_emit(0x6FCA9C30u, "AI_Think_BurrowingScarabOrFrog_6FCA9C30_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A4] 0x6FCA2990 AI_ThinkRegenBoostRetreatMelee (1,317B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       48u, 7401u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2040001u + (uint32_t)k * 23u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 20, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x4A, 30, 0); /* STAT_HPREGEN */
    attach_skill(STAGE_UNIT0, 223, 3, 0);

    uint16_t tgtX = (k == 2) ? 5032u : (k >= 3 ? 5005u : 5010u);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      0u, 1u, 7451u + (uint32_t)k, 1u, tgtX, 5004u, 0xD2040100u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0) {
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 40 << 8, 0);
      U32(pAiParam + 0x14u) = 3u; U32(pAiParam + 0x1Cu) = 6u; /* retreat flee */
    } else if (k == 1) {
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 180 << 8, 0); /* > 75% HP */
      U32(pAiParam + 0x14u) = 1u; U32(pAiParam + 0x1Cu) = 10u; /* restore regen & approach */
    } else if (k == 2) {
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 50 << 8, 0);
      U32(pAiParam + 0x14u) = 4u; nDist = 28u; /* >= 24 far -> strafe/stall 20 */
    } else if (k == 3) {
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 20 << 8, 0);
      U32(STAGE_UDATA0 + 0x54u) = 3u; /* hasChaseState */
      U32(STAGE_UNIT0 + 0x20u) = 0x00000001u;
      nDist = 1u; bMelee = 1u; /* trigger regen boost + retreat */
    } else {
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 200 << 8, 0);
      nDist = 1u; bMelee = 1u; /* normal melee attack */
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, STAGE_UNIT1, nDist, bMelee, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FCA2990u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "regen_retreat_d%d", k);
    run_and_emit(0x6FCA2990u, "AI_ThinkRegenBoostRetreatMelee_6FCA2990_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A5] 0x6FC3A550 AI_ThinkPutridDefiler (1,170B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 110u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       492u, 7501u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2050001u + (uint32_t)k * 37u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 30, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, (k == 3 ? 20 : 200) << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    attach_skill(STAGE_UNIT0, 330, 4, 0);
    attach_skill(STAGE_UNIT0, 322, 4, 0);
    attach_skill(STAGE_UNIT0, 283, 4, 0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      0u, 1u, 7551u + (uint32_t)k, 1u, (k == 3 ? 5005u : 5012u), 5004u, 0xD2050100u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t nDist = 8u, bMelee = 0u;
    if (k == 0 || k == 1) {
      /* Living unowned monster host (STAGE_UNIT2) */
      uint16_t hx = (k == 0) ? 5022u : 5005u;
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         1u, 7580u + (uint32_t)k, 1u, hx, 5004u, 0xD2050200u + (uint32_t)k);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 6, 100 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 7, 100 << 8, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      U32(pAiParam + 0x14u) = 7580u + (uint32_t)k; /* k=0 far approach host; k=1 close cast skill0 on host */
    } else if (k == 2) {
      U32(pAiParam + 0x14u) = 9999u; /* missing host -> resets pAiGen+0x14 = -1 */
    } else if (k == 3) {
      U32(pAiParam + 0x14u) = 0xFFFFFFFFu;
      nDist = 1u; bMelee = 1u; /* melee low-hp scatter cast */
    } else {
      U32(pAiParam + 0x14u) = 0xFFFFFFFFu;
      nDist = 3u; bMelee = 0u; /* close flee/approach/wander */
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, STAGE_UNIT1, nDist, bMelee, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FC3A550u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "putrid_defiler_d%d", k);
    run_and_emit(0x6FC3A550u, "AI_ThinkPutridDefiler_6FC3A550_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A6] 0x6FC3B2F0 AI_ThinkMinionCommandSkirmisher (1,168B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 104u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       396u, 7601u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2060001u + (uint32_t)k * 41u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 25, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 200 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    attach_skill(STAGE_UNIT0, 158, 3, 0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      0u, 1u, 7651u + (uint32_t)k, 1u, (k == 2 ? 5024u : 5009u), 5004u, 0xD2060100u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

    uint32_t pAiGen   = U32(STAGE_UDATA0 + 0x28u);
    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0 || k == 1) {
      uint32_t pCmd = (uint32_t)(uintptr_t)bump_alloc(0x20u);
      U32(pCmd + 0x00u) = pCmd; /* circular list pNext */
      U32(pCmd + 0x04u) = pCmd; /* pPrev */
      U32(pCmd + 0x08u) = (k == 0) ? 1u : 0x0Eu; /* cmdType 1 (attack) or 0x0e (approach) */
      U32(pCmd + 0x0Cu) = 7651u + (uint32_t)k; /* target GUID */
      U32(pCmd + 0x10u) = 0u; /* UNIT_PLAYER */
      U32(pAiGen + 0x20u) = pCmd;
    } else if (k == 2) {
      nDist = 25u; bMelee = 0u; /* > monstats aip1 -> walk wander */
    } else if (k == 3) {
      U32(pAiParam + 0x14u) = 0u;
      U32(pAiParam + 0x18u) = 6u; /* cnt > maxCnt -> transition state 0->1 */
      nDist = 8u; bMelee = 0u;
    } else {
      U32(pAiParam + 0x14u) = 2u; /* state 2 melee branch */
      nDist = 2u; bMelee = 1u;
    }
    stage_ai_param(STAGE_SCRATCH, pAiParam, STAGE_UNIT1, nDist, bMelee, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FC3B2F0u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "minion_cmd_skirm_d%d", k);
    run_and_emit(0x6FC3B2F0u, "AI_ThinkMinionCommandSkirmisher_6FC3B2F0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [A7] 0x6FCC7580 MONAI_NihlathakThink (1,162B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 124u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       526u, 7701u + (uint32_t)k, 1u, 5004u, 5004u, 0xD2070001u + (uint32_t)k * 43u);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 68, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 400 << 8, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 400 << 8, 0);
    attach_skill(STAGE_UNIT0, 223, 5, 0);
    attach_skill(STAGE_UNIT0, 330, 5, 0);
    attach_skill(STAGE_UNIT0, 295, 5, 0);
    attach_skill(STAGE_UNIT0, 351, 5, 0);

    uint32_t tgtPtr = 0u;
    uint32_t nDist = 10u, bMelee = 0u;
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;
    if (k == 0) {
      /* null target + pMonData+0x54 == 3 -> random scatter teleport */
      U32(STAGE_UDATA0 + 0x54u) = 3u;
    } else {
      uint16_t tx = (k == 1) ? 5005u : (k == 3 ? 5007u : 5012u);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 1u, 7751u + (uint32_t)k, 1u, tx, 5004u, 0xD2070100u + (uint32_t)k);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
      tgtPtr = STAGE_UNIT1;
      if (k == 1) {
        nDist = 1u; bMelee = 1u; /* melee teleport/skill1 */
        U32(STAGE_UNIT0 + 0x20u) = 0x00000001u;
      } else if (k == 2) {
        /* Dead monster corpse next to player -> Corpse Explosion (skill3) */
        stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                           1u, 7780u, 12u, 5011u, 5004u, 0xD2070200u);
        insert_server_unit(STAGE_GAME, STAGE_UNIT2);
        U32(STAGE_UNIT1 + 0xE8u) = STAGE_UNIT2;
        nDist = 8u; bMelee = 0u;
        U32(STAGE_UNIT0 + 0x20u) = 0x00000002u;
      } else if (k == 3) {
        nDist = 3u; bMelee = 0u; /* close flee branch */
        U32(STAGE_UNIT0 + 0x20u) = 0x00000005u;
      } else {
        nDist = 9u; bMelee = 0u; /* mid-range arctic blast / summon */
        U8(STAGE_GAME + 0x6Du) = 2u; /* Hell */
      }
    }
    uint32_t pAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    stage_ai_param(STAGE_SCRATCH, pAiParam, tgtPtr, nDist, bMelee, U32(STAGE_UDATA0 + 0x00u));
    U32(STAGE_SCRATCH + 0x04u) = 0x6FCC7580u;
    U32(STAGE_SCRATCH + 0x10u) = 1u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "nihlathak_think_d%d", k);
    run_and_emit(0x6FCC7580u, "MONAI_NihlathakThink_6FCC7580_113c", k, lbl, &c, ts, 3, 0u, 0);
  }
}

/* =========================================================================
 * GROUP B — 3 Large Room Object Populators (>= 1,000B)
 * ========================================================================= */
static void emit_group_b_room_objs(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  /* [B1] 0x6FC50150 OBJECTS_PopulateCrateClustersInRoom (1,709B) */
  static const struct { uint32_t dens; uint32_t objId; uint32_t prob; uint32_t seed; uint16_t fill; } kCrates[5] = {
    { 0x40u, 0x2Eu, 100u, 0xD2110001u, 0x0000u },
    { 0x60u, 0x05u, 100u, 0xD2110017u, 0x0000u },
    { 0x80u, 0x2Eu, 100u, 0xD2110035u, 0x0000u },
    { 0x20u, 0x05u, 100u, 0xD2110059u, 0x0000u },
    { 0x40u, 0x2Eu,  10u, 0xD211007Du, 0xFFFFu },
  };
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u, 4990u, 4990u, 32u, 32u, kCrates[k].fill);
    U32(STAGE_SCRATCH + 0x300u) = kCrates[k].seed;
    U32(STAGE_SCRATCH + 0x304u) = 0x0000029Au;
    U32(STAGE_GAME + 0x10F0u)   = STAGE_SCRATCH + 0x300u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_ROOM0;
    c.nargs = 3; c.args[0] = kCrates[k].dens; c.args[1] = kCrates[k].objId; c.args[2] = kCrates[k].prob;
    c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_ROOM0;
    ts[2] = (int64_t)kCrates[k].dens; ts[3] = (int64_t)kCrates[k].objId; ts[4] = (int64_t)kCrates[k].prob;
    snprintf(lbl, sizeof(lbl), "crate_clusters_d%d", k);
    run_and_emit(0x6FC50150u, "OBJECTS_PopulateCrateClustersInRoom_6FC50150_113c", k, lbl, &c, ts, 5, 0xFFFFFFFFu, 0);
  }

  /* [B2] 0x6FC50800 OBJECTS_PopulateBarrelClustersInRoom (1,607B) */
  static const struct { uint32_t dens; uint32_t prob; uint32_t seed; uint16_t fill; } kBarrels[5] = {
    { 0x30u, 100u, 0xD2120003u, 0x0000u },
    { 0x50u, 100u, 0xD212001Bu, 0x0000u },
    { 0x80u, 100u, 0xD212003Fu, 0x0000u },
    { 0x20u, 100u, 0xD2120061u, 0x0000u },
    { 0x60u,  15u, 0xD2120089u, 0xFFFFu },
  };
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u, 4990u, 4990u, 32u, 32u, kBarrels[k].fill);
    U32(STAGE_SCRATCH + 0x300u) = kBarrels[k].seed;
    U32(STAGE_SCRATCH + 0x304u) = 0x0000029Au;
    U32(STAGE_GAME + 0x10F0u)   = STAGE_SCRATCH + 0x300u;

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_ROOM0;
    c.nargs = 3; c.args[0] = kBarrels[k].dens; c.args[1] = 7u; c.args[2] = kBarrels[k].prob;
    c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_ROOM0;
    ts[2] = (int64_t)kBarrels[k].dens; ts[3] = 7; ts[4] = (int64_t)kBarrels[k].prob;
    snprintf(lbl, sizeof(lbl), "barrel_clusters_d%d", k);
    run_and_emit(0x6FC50800u, "OBJECTS_PopulateBarrelClustersInRoom_6FC50800_113c", k, lbl, &c, ts, 5, 0xFFFFFFFFu, 0);
  }

  /* [B3] 0x6FC4FA90 OBJECTS_PopulateRoomEdgeObjects (1,066B) */
  /* stepSeed64: low = (seedLo * 0x6AC690C5 + seedHi); parity flips between even/odd seedLo when seedHi is fixed */
  static const struct { uint32_t grp; uint32_t seedLo; uint32_t w; uint16_t fill; } kEdge[5] = {
    { 0u, 0xD2130000u, 24u, 0x0000u },
    { 0u, 0xD2130001u, 24u, 0x0000u },
    { 1u, 0xD2130002u, 24u, 0x0000u },
    { 1u, 0xD2130003u, 24u, 0x0000u },
    { 0u, 0xD2130004u, 20u, 0xFFFFu },
  };
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u, 4990u, 4990u, kEdge[k].w, kEdge[k].w, kEdge[k].fill);
    U32(STAGE_SCRATCH + 0x300u) = kEdge[k].seedLo;
    U32(STAGE_SCRATCH + 0x304u) = 0x00000111u;
    U32(STAGE_GAME + 0x10F0u)   = STAGE_SCRATCH + 0x300u;
    U32(STAGE_SCRATCH + 0x00u)  = 4990u;
    U32(STAGE_SCRATCH + 0x04u)  = 4990u;
    U32(STAGE_SCRATCH + 0x08u)  = kEdge[k].w;
    U32(STAGE_SCRATCH + 0x0Cu)  = kEdge[k].w;

    c = make_call();
    c.eax = kEdge[k].grp; c.ecx = STAGE_GAME;
    c.nargs = 2; c.args[0] = STAGE_ROOM0; c.args[1] = STAGE_SCRATCH; c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_ROOM0; ts[2] = STAGE_SCRATCH; ts[3] = (int64_t)kEdge[k].grp;
    snprintf(lbl, sizeof(lbl), "room_edge_objs_d%d", k);
    run_and_emit(0x6FC4FA90u, "OBJECTS_PopulateRoomEdgeObjects_6FC4FA90_113c", k, lbl, &c, ts, 4, 0u, 0);
  }
}

/* =========================================================================
 * GROUP C — 3 Large Object / Quest Operate Handlers (>= 1,000B)
 * ========================================================================= */
static void emit_group_c_obj_quests(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  /* [C1] 0x6FC8F040 OBJ_OperateChestAndSparkyChest (1,193B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t plrCls = (k == 1) ? 6u : 1u; /* k=1 Assassin auto-unlocks locked chest */
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, plrCls, 1u, 1u, 5004u, 5004u, 0xD2210001u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 20, 0);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    stage_player_inv(STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    uint32_t objCls = (k >= 3) ? 0x18Du : g_obj_chest; /* 0x18D = Sparkly Chest */
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 2u, objCls, 7801u + (uint32_t)k, 0u, 5006u, 5004u, 0xD2210101u + (uint32_t)k);
    if (k == 1) U8(STAGE_UDATA1 + 0x04u) = 0x80u; /* locked */
    if (k == 2) U8(STAGE_UNIT1 + 0x78u)  = 1u;    /* superchest flag */
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    U32(STAGE_SCRATCH + 0x300u) = 0xD2210201u + (uint32_t)k * 0x12345u;
    U32(STAGE_SCRATCH + 0x304u) = 0x0000029Au;
    stage_op_args(STAGE_SCRATCH, STAGE_GAME, STAGE_UNIT1, STAGE_UNIT0, STAGE_SCRATCH + 0x300u, objCls);

    c = make_call();
    c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "operate_chest_d%d", k);
    run_and_emit(0x6FC8F040u, "OBJ_OperateChestAndSparkyChest_6FC8F040_113c", k, lbl, &c, ts, 1, 0xFFFFFFFFu, 0);
  }

  /* [C2] 0x6FCE76B0 ACT2Q3_OperateTaintedSunAltar (1,166B) */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 61u);
    U32(STAGE_ACT0 + 0x04u) = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD2220001u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 22, 0);
    stage_quest_records_for_player(STAGE_UDATA0);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    uint32_t pInv = stage_player_inv(STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 2u, 149u, 7851u + (uint32_t)k, 0u, 5006u, 5004u, 0xD2220101u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    U8(STAGE_GAME + 0x6Du) = (k == 2) ? 1u : 0u; /* k=2 Nightmare */
    stage_quest_node(0x0Au, (k == 0 ? 0u : 1u), 1u);
    U8(STAGE_QUESTCTRL + 0x08u) = 1u;
    {
      uint32_t pGameQRec = (uint32_t)(uintptr_t)bump_alloc(0x10u);
      uint32_t pGameQBuf = (uint32_t)(uintptr_t)bump_alloc(0x60u);
      U32(pGameQRec + 0x00u) = pGameQBuf;
      U32(pGameQRec + 0x04u) = 0x60u;
      U32(STAGE_QUESTCTRL + 0x0Cu) = pGameQRec;
    }
    U32(STAGE_QUESTCTRL + 0x18u) = 0xD2220201u + (uint32_t)k * 97u;
    U32(STAGE_QUESTCTRL + 0x1Cu) = 0x0000029Au;
    if (k == 3) {
      /* Player has quest 0x0b bit 0 AND holds Viper Amulet ('vip ') -> sound 0x13 & ret 0 */
      uint32_t pQBuf = U32(U32(STAGE_UDATA0 + 0x10u));
      set_qbit(pQBuf, 0x0Bu, 0u);
      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_vip, 7890u, 7u, 20u, 100u, 0xD2220301u);
      U32(STAGE_UNIT2 + 0x10u) = 0u;
      fn_PlaceInGridCell((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT2, 0, 0, 16, 0, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
    }

    U32(STAGE_SCRATCH + 0x300u) = 0xD2220401u + (uint32_t)k * 31u;
    U32(STAGE_SCRATCH + 0x304u) = 0x0000029Au;
    stage_op_args(STAGE_SCRATCH, STAGE_GAME, STAGE_UNIT1, STAGE_UNIT0, STAGE_SCRATCH + 0x300u, 149u);

    c = make_call();
    c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "tainted_sun_altar_d%d", k);
    run_and_emit(0x6FCE76B0u, "ACT2Q3_OperateTaintedSunAltar_6FCE76B0_113c", k, lbl, &c, ts, 1, 0xFFFFFFFFu, 0);
  }

  /* [C3] 0x6FC864F0 ACT1Q4_Callback02_OnCairnStoneActivate (1,136B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 4u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5004u, 5004u, 0xD2230001u + (uint32_t)k);
    stage_quest_records_for_player(STAGE_UDATA0);
    uint32_t pInv = stage_player_inv(STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    uint16_t stoneCls = (k == 1) ? 0x12u : (k == 3 ? 0x13u : (k == 4 ? 0x15u : 0x11u));
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 2u, stoneCls, 7901u + (uint32_t)k, 0u, 5006u, 5004u, 0xD2230101u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    stage_quest_node(4u, 1u, (k == 2 ? 0u : 5u));
    U32(STAGE_QUESTCTRL + 0x18u) = 0xD2230099u + (uint32_t)k * 37u;
    U32(STAGE_QUESTCTRL + 0x1Cu) = 0x0000029Au;
    U16(STAGE_QUESTEX0 + 0x00u) = 0x11u;
    U16(STAGE_QUESTEX0 + 0x02u) = 0x12u;
    U16(STAGE_QUESTEX0 + 0x04u) = 0x13u;
    U16(STAGE_QUESTEX0 + 0x06u) = 0x14u;
    U16(STAGE_QUESTEX0 + 0x08u) = 0x15u;
    U8(STAGE_QUESTEX0 + 0x4Au)  = (k == 0) ? 0u : 1u; /* k=0 triggers RandomizeCairnStonesOrder */
    if (k >= 1) {
      /* Give player Scroll of Inifuss ('bkd ') in inventory */
      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_bkd, 7950u + (uint32_t)k, 2u, 5u, 100u, 0xD2230201u + (uint32_t)k);
      U32(STAGE_UNIT2 + 0x10u) = 0u;
      fn_PlaceInGridCell((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT2, 0, 0, 16, 0, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
    }
    if (k == 2) {
      U16(STAGE_QUESTEX0 + 0x0Cu) = 0u; /* step 0 -> 1, stage 0 -> 5 */
    } else if (k == 3) {
      U16(STAGE_QUESTEX0 + 0x0Cu) = 2u; /* step 2 -> 3 */
    } else if (k == 4) {
      U16(STAGE_QUESTEX0 + 0x0Cu) = 4u; /* step 4 -> 5 final stone! */
      U32(STAGE_QUESTEX0 + 0x7Cu) = 1u;
      U32(STAGE_UNIT1 + 0xE8u) = 0u;
      U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT1;
    }

    U32(STAGE_SCRATCH + 0x00u) = STAGE_GAME;
    U32(STAGE_SCRATCH + 0x04u) = STAGE_UNIT1;
    U32(STAGE_SCRATCH + 0x08u) = STAGE_UNIT0;
    U16(STAGE_SCRATCH + 0x10u) = stoneCls;

    c = make_call();
    c.ecx = STAGE_SCRATCH; c.calleePop = 0u;
    ts[0] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "cairn_stone_act_d%d", k);
    run_and_emit(0x6FC864F0u, "ACT1Q4_Callback02_OnCairnStoneActivate_6FC864F0_113c", k, lbl, &c, ts, 1, 0u, 0);
  }
}

/* =========================================================================
 * GROUP D — 6 Large Skills / Clients / Trade / Items / NPCs (>= 1,000B)
 * ========================================================================= */
static void emit_group_d_skills_items_clients(void) {
  X86CallSpec c;
  int64_t ts[10];
  char lbl[64];

  /* [D1] 0x6FCB4370 SKILLS_SpawnNovaRingOfGuidedProjectiles (1,531B) */
  static const struct { uint32_t mis; uint32_t sk; uint32_t lvl; uint32_t step; uint32_t seed; int hasMon; } kNova[4] = {
    { 39u, 48u, 10u, 16u, 0xD2310001u, 1 },
    { 57u, 36u,  3u, 32u, 0xD2310019u, 1 },
    { 39u, 48u,  1u, 64u, 0xD2310037u, 0 },
    { 39u, 48u, 12u,  8u, 0xD231005Bu, 1 },
  };
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5006u, 5006u, 0xD2311001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    if (kNova[k].hasMon) {
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 1u, 8001u + (uint32_t)k, 1u, 5010u, 5006u, 0xD2312001u + (uint32_t)k);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 200 << 8, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT1;
    }

    c = make_call();
    c.edx = kNova[k].seed;
    c.nargs = 8;
    c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = kNova[k].mis;
    c.args[3] = 5006u + (uint32_t)k; c.args[4] = 5006u;
    c.args[5] = kNova[k].sk; c.args[6] = kNova[k].lvl; c.args[7] = kNova[k].step;
    c.calleePop = 0x20u;
    ts[0] = (int64_t)kNova[k].seed;
    for (int i = 0; i < 8; i++) ts[i + 1] = (int64_t)c.args[i];
    snprintf(lbl, sizeof(lbl), "nova_ring_guided_d%d", k);
    run_and_emit(0x6FCB4370u, "SKILLS_SpawnNovaRingOfGuidedProjectiles_6FCB4370_113c", k, lbl, &c, ts, 9, 0u, 0);
  }

  /* [D2] 0x6FC6B7F0 CLIENTS_RemoveClientFromGameAndFree (1,228B) */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x1107B8u), 0, 0x400u);
    memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x1103B8u), 0, 0x400u);
    U32(game_global_live(D2GAME_PREF_BASE + 0x111C18u)) = 1u;
    U32(game_global_live(D2GAME_PREF_BASE + 0x111C3Cu)) = 0u; /* no server leave callback */
    add_extra_cap(D2GAME_PREF_BASE + 0x111C18u, 4u);
    add_extra_cap(D2GAME_PREF_BASE + 0x1107B8u, 0x40u);

    uint32_t targetId = 10u;
    if (k == 0) {
      /* 2 clients sharing ID bucket 10 (id=10 -> id=266); remove non-head id=266 */
      U32(STAGE_CLIENT + 0x00u)   = 10u;
      U32(STAGE_CLIENT + 0x1A8u)  = STAGE_GAME;
      U32(STAGE_CLIENT + 0x4A8u)  = STAGE_CLIENT1;
      U32(STAGE_CLIENT + 0x4ACu)  = STAGE_CLIENT1;
      U32(STAGE_CLIENT1 + 0x00u)  = 266u;
      U32(STAGE_CLIENT1 + 0x1A8u) = STAGE_GAME;
      U32(STAGE_GAME + 0x88u)     = STAGE_CLIENT;
      U32(STAGE_GAME + 0x8Cu)     = 2u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x1107B8u + 10u * 4u)) = STAGE_CLIENT;
      targetId = 266u;
    } else if (k == 1) {
      /* Client linked to living player unit in room -> exercises pPlayer != 0 teardown */
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 5u, 1u, 5004u, 5004u, 0xD2320001u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 18, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 13, 45000, 0);
      stage_player_inv(STAGE_UNIT0);
      stage_quest_records_for_player(STAGE_UDATA0);
      for (uint32_t d = 0u; d < 3u; d++) {
        uint32_t pWp = (uint32_t)(uintptr_t)bump_alloc(0x18u);
        U16(pWp) = 0x0102u;
        U32(STAGE_UDATA0 + 0x1Cu + d * 4u) = pWp;
        U32(STAGE_UDATA0 + 0x60u + d * 4u) = (uint32_t)(uintptr_t)bump_alloc(0x10u);
      }
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 5u);
      U32(STAGE_GAME + 0x1D24u) = (uint32_t)(uintptr_t)bump_alloc(0x20u);
      U32(STAGE_GAME + 0x10F4u) = STAGE_QUESTCTRL;
      insert_server_unit(STAGE_GAME, STAGE_UNIT0);
      U32(STAGE_GAME + 0x8Cu) = 1u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x1107B8u + 5u * 4u)) = STAGE_CLIENT;
      targetId = 5u;
    } else if (k == 2) {
      /* Remove head of 2-client list (id=3 -> id=4) so pGame+0x88 advances to STAGE_CLIENT1 */
      U32(STAGE_CLIENT + 0x00u)   = 3u;
      U32(STAGE_CLIENT + 0x1A8u)  = STAGE_GAME;
      U32(STAGE_CLIENT + 0x4A8u)  = STAGE_CLIENT1;
      U32(STAGE_CLIENT1 + 0x00u)  = 4u;
      U32(STAGE_CLIENT1 + 0x1A8u) = STAGE_GAME;
      U32(STAGE_GAME + 0x88u)     = STAGE_CLIENT;
      U32(STAGE_GAME + 0x8Cu)     = 2u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x1107B8u + 3u * 4u)) = STAGE_CLIENT;
      U32(game_global_live(D2GAME_PREF_BASE + 0x1107B8u + 4u * 4u)) = STAGE_CLIENT1;
      targetId = 3u;
    } else {
      /* Client with character name string -> populates portrait desc & unlinks cleanly */
      U32(STAGE_CLIENT + 0x00u)  = 7u;
      U32(STAGE_CLIENT + 0x1A8u) = STAGE_GAME;
      memcpy((void *)(uintptr_t)(STAGE_CLIENT + 0x0Du), "Hero", 5);
      U32(STAGE_GAME + 0x88u) = STAGE_CLIENT;
      U32(STAGE_GAME + 0x8Cu) = 1u;
      U32(game_global_live(D2GAME_PREF_BASE + 0x1107B8u + 7u * 4u)) = STAGE_CLIENT;
      targetId = 7u;
    }

    c = make_call();
    c.eax = targetId;
    c.nargs = 2; c.args[0] = STAGE_GAME; c.args[1] = 0u; c.calleePop = 8u;
    ts[0] = (int64_t)targetId; ts[1] = STAGE_GAME; ts[2] = 0;
    snprintf(lbl, sizeof(lbl), "remove_client_d%d", k);
    run_and_emit(0x6FC6B7F0u, "CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [D3] 0x6FC93D90 PLRTRADE_ExecutePlayerTradeSwap (1,126B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 1u, 1u, 5006u, 5006u, 0xD2330001u + (uint32_t)k);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 2u, 2u, 1u, 5007u, 5006u, 0xD2330101u + (uint32_t)k);
    stage_player_inv(STAGE_UNIT0);
    stage_player_inv(STAGE_UNIT1);
    int32_t lvl1 = (k == 2) ? 1 : 30;
    int32_t lvl2 = (k == 0) ? 1 : 30;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, lvl1, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, lvl2, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 14, (k == 2 ? 9900 : 5000), 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 14, (k == 0 ? 9800 : (k == 1 ? 100 : 5000)), 0);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 1u);
    stage_client_pkt_pool(STAGE_CLIENT1);
    link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT1, 2u);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    uint32_t pSnap1 = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    uint32_t pSnap2 = (uint32_t)(uintptr_t)bump_alloc(0x20u);
    uint32_t pJm    = (uint32_t)(uintptr_t)bump_alloc(0x10u);
    U16(pJm + 0x00u) = 0x4D4Au; U16(pJm + 0x02u) = 0u;
    U32(pSnap1 + 0x00u) = 4u; U32(pSnap1 + 0x04u) = pJm; U32(pSnap1 + 0x08u) = 0u;
    U32(pSnap2 + 0x00u) = 4u; U32(pSnap2 + 0x04u) = pJm; U32(pSnap2 + 0x08u) = 0u;
    if (k == 0) {
      U32(pSnap1 + 0x0Cu) = 500u; U32(pSnap2 + 0x0Cu) = 0u; /* p2 gold bank overflow -> pkt 77 0a/09 */
    } else if (k == 1) {
      U32(pSnap1 + 0x0Cu) = 0u; U32(pSnap2 + 0x0Cu) = 5000u; /* p2 not enough gold -> cancel */
    } else if (k == 2) {
      U32(pSnap1 + 0x0Cu) = 0u; U32(pSnap2 + 0x0Cu) = 500u; /* p1 gold bank overflow -> pkt 77 09/0a */
    } else if (k == 3) {
      U32(pSnap1 + 0x0Cu) = 1200u; U32(pSnap2 + 0x0Cu) = 400u; /* two-way gold swap */
    } else {
      U32(pSnap1 + 0x0Cu) = 0u; U32(pSnap2 + 0x0Cu) = 750u; /* one-way gold swap p2->p1 */
    }
    U32(STAGE_UDATA0 + 0x5Cu) = pSnap1;
    U32(STAGE_UDATA1 + 0x5Cu) = pSnap2;

    c = make_call();
    c.eax = STAGE_UDATA0; c.ecx = STAGE_UNIT1;
    c.nargs = 3; c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = STAGE_UDATA1;
    c.calleePop = 0x0Cu;
    ts[0] = STAGE_UDATA0; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT1; ts[3] = STAGE_GAME; ts[4] = STAGE_UDATA1;
    snprintf(lbl, sizeof(lbl), "exec_trade_swap_d%d", k);
    run_and_emit(0x6FC93D90u, "PLRTRADE_ExecutePlayerTradeSwap_6FC93D90_113c", k, lbl, &c, ts, 5, 0u, 0);
  }

  /* [D4] 0x6FCF6760 ITEMS_TransferCorpseItemsToPlayer (1,116B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 10u, 1u, 5004u, 5004u, 0xD2340001u + (uint32_t)k);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, 0u, 1u, 11u, 17u, 5004u, 5004u, 0xD2340101u + (uint32_t)k);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0, (k == 0 ? 5 : 100), 0); /* STR */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 2, 100, 0);                /* DEX */
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 30, 0);                /* LVL */
    attach_skill(STAGE_UNIT0, 0, 1, 0);
    uint32_t pPlrInv = stage_player_inv(STAGE_UNIT0);
    uint32_t pCrpInv = (k == 4) ? 0u : stage_player_inv(STAGE_UNIT1);

    if (k == 0) {
      /* Plate armor on corpse loc=3; player STR=5 fails requirements -> returns 0 */
      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_plate, 8201u, 2u, 10u, 100u, 0xD2340201u);
      U32(STAGE_UNIT2 + 0x10u) = 1u; U8(STAGE_UDATA2 + 0x44u) = 3u; U8(STAGE_UDATA2 + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pCrpInv, (void *)(uintptr_t)STAGE_UNIT2, 3);
    } else if (k == 1) {
      /* Ring on corpse loc=6, player already wearing ring on loc=6 -> equips to opposite loc=7! */
      uint32_t pRingPlr = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pRingDat = (uint32_t)(uintptr_t)bump_alloc(0x80u);
      uint32_t pRingPth = (uint32_t)(uintptr_t)bump_alloc(0x40u);
      stage_item_unit(pRingPlr, pRingDat, pRingPth, STAGE_ROOM0, g_item_ring, 8210u, 2u, 10u, 100u, 0xD2340210u);
      U32(pRingPlr + 0x10u) = 1u; U8(pRingDat + 0x44u) = 6u; U8(pRingDat + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pPlrInv, (void *)(uintptr_t)pRingPlr, 6);

      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_ring, 8211u, 2u, 10u, 100u, 0xD2340211u);
      U32(STAGE_UNIT2 + 0x10u) = 1u; U8(STAGE_UDATA2 + 0x44u) = 6u; U8(STAGE_UDATA2 + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pCrpInv, (void *)(uintptr_t)STAGE_UNIT2, 6);
    } else if (k == 2) {
      /* Light armor loc=3 + ring loc=7 on corpse -> transfers both, returns 1 */
      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_armor, 8220u, 2u, 10u, 100u, 0xD2340220u);
      U32(STAGE_UNIT2 + 0x10u) = 1u; U8(STAGE_UDATA2 + 0x44u) = 3u; U8(STAGE_UDATA2 + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pCrpInv, (void *)(uintptr_t)STAGE_UNIT2, 3);

      uint32_t pRing2 = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pRing2D = (uint32_t)(uintptr_t)bump_alloc(0x80u);
      uint32_t pRing2P = (uint32_t)(uintptr_t)bump_alloc(0x40u);
      stage_item_unit(pRing2, pRing2D, pRing2P, STAGE_ROOM0, g_item_ring, 8221u, 2u, 10u, 100u, 0xD2340221u);
      U32(pRing2 + 0x10u) = 1u; U8(pRing2D + 0x44u) = 7u; U8(pRing2D + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pCrpInv, (void *)(uintptr_t)pRing2, 7);
    } else if (k == 3) {
      /* Secondary weapon swap slot loc=0x0B -> nSocketType=4 */
      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, g_item_sword, 8230u, 2u, 10u, 100u, 0xD2340230u);
      U32(STAGE_UNIT2 + 0x10u) = 1u; U8(STAGE_UDATA2 + 0x44u) = 0x0Bu; U8(STAGE_UDATA2 + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pCrpInv, (void *)(uintptr_t)STAGE_UNIT2, 0x0B);
    }

    c = make_call();
    c.eax = STAGE_UNIT1; c.nargs = 2; c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.calleePop = 8u;
    ts[0] = STAGE_UNIT1; ts[1] = STAGE_GAME; ts[2] = STAGE_UNIT0;
    snprintf(lbl, sizeof(lbl), "transfer_corpse_d%d", k);
    run_and_emit(0x6FCF6760u, "ITEMS_TransferCorpseItemsToPlayer_6FCF6760_113c", k, lbl, &c, ts, 3, 0xFFFFFFFFu, 0);
  }

  /* [D5] 0x6FCAFBE0 NPCS_InitGameNpcControl (1,104B) */
  for (int k = 0; k < 4; k++) {
    reset_case();
    memset((void *)(uintptr_t)game_global_live(D2GAME_PREF_BASE + 0x110200u), 0, 0x140u);
    U32(game_global_live(D2GAME_PREF_BASE + 0x111C0Cu)) = (k == 1) ? g_item_aqv : 0u;
    U32(game_global_live(D2GAME_PREF_BASE + 0x111C10u)) = (k == 1) ? g_item_aqv : 0u;
    add_extra_cap(D2GAME_PREF_BASE + 0x111C0Cu, 8u);
    U8(STAGE_GAME + 0x6Du)  = (uint8_t)(k % 3);
    U32(STAGE_GAME + 0x70u) = (k == 2) ? 0u : 1u; /* k=2 Classic */
    U32(STAGE_GAME + 0xD0u) = 0xD2350001u + (uint32_t)k * 0x24681u;

    c = make_call();
    c.nargs = 1; c.args[0] = STAGE_GAME; c.calleePop = 4u;
    ts[0] = STAGE_GAME;
    snprintf(lbl, sizeof(lbl), "npc_init_ctrl_d%d", k);
    run_and_emit(0x6FCAFBE0u, "NPCS_InitGameNpcControl_6FCAFBE0_113c", k, lbl, &c, ts, 1, 0u, 0);
  }

  /* [D6] 0x6FCF3CB0 ITEMS_AutoStackGroundItemIntoBeltOrInventory (1,082B) */
  for (int k = 0; k < 5; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, 10u, 1u, 5004u, 5004u, 0xD2360001u + (uint32_t)k);
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 10u);
    uint32_t pInv = stage_player_inv(STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    uint32_t cls = (k == 3) ? g_item_key : g_item_jav;
    /* Ground item STAGE_UNIT1 */
    stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0, cls, 8301u + (uint32_t)k, (k == 4 ? 4u : 2u), 10u, 100u, 0xD2360101u + (uint32_t)k);
    U32(STAGE_UNIT1 + 0x10u) = 3u; /* ITEMMODE_ON_GROUND */
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    /* Existing compatible stack STAGE_UNIT2 on player (equipped weapon loc=4 for jav, or inv grid0 for key/jav) */
    stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0, cls, 8351u + (uint32_t)k, 2u, 10u, 100u, 0xD2360201u + (uint32_t)k);
    if (cls == g_item_jav) {
      U32(STAGE_UNIT2 + 0x10u) = 1u; /* equipped */
      U8(STAGE_UDATA2 + 0x44u) = 4u; /* bodyLoc=4 (RARM) */
      U8(STAGE_UDATA2 + 0x45u) = 0xFFu;
      fn_PlaceItemInBodyLoc((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT2, 4);
    } else {
      U32(STAGE_UNIT2 + 0x10u) = 0u; /* stored */
      U8(STAGE_UDATA2 + 0x45u) = 0u;
      fn_PlaceInGridCell((void *)(uintptr_t)pInv, (void *)(uintptr_t)STAGE_UNIT2, 0, 0, 16, 0, 0);
    }
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);

    if (k == 0) {
      /* Full merge: 5 + 10 = 15 <= maxStack -> destroys ground item, returns 1 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x46, 5, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x46, 10, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x48, 6, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x48, 6, 0);
    } else if (k == 1) {
      /* Partial overflow: 20 + 55 > 60 (jav maxStack=60) -> caps dst to 60, leaves 15 on ground, returns 0 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x46, 20, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x46, 55, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x48, 6, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x48, 6, 0);
    } else if (k == 2) {
      /* Full merge with lower src durability (2 < 6) -> syncs stat 0x48 + stat 0x46, returns 1 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x46, 4, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x46, 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x48, 2, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x48, 6, 0);
    } else if (k == 3) {
      /* Keys in inventory grid0: 2 + 3 = 5 <= 12 -> merges, returns 1 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x46, 2, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x46, 3, 0);
    } else {
      /* Incompatible quality (magic=4 vs normal=2) -> returns 0 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 0x46, 3, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT2, 0x46, 5, 0);
    }

    c = make_call();
    c.nargs = 3; c.args[0] = STAGE_GAME; c.args[1] = STAGE_UNIT0; c.args[2] = STAGE_UNIT1; c.calleePop = 12u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT1;
    snprintf(lbl, sizeof(lbl), "autostack_ground_d%d", k);
    run_and_emit(0x6FCF3CB0u, "ITEMS_AutoStackGroundItemIntoBeltOrInventory_6FCF3CB0_113c", k, lbl, &c, ts, 3, 0xFFFFFFFFu, 0);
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
    fprintf(stderr, "[k6-depth2] VirtualAlloc failed (%p %p %p)\n", pTbls, pStage, pHeap);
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
    fprintf(stderr, "[k6-depth2] LoadLibraryA failed\n");
    fflush(stderr);
    return 2;
  }

  g_com_rebase  = (uintptr_t)g_hCom - D2COM_PREF_BASE;
  g_game_rebase = (uintptr_t)g_hGame - D2GAME_PREF_BASE;
  if (g_com_rebase != 0) {
    fprintf(stderr, "[k6-depth2] unexpected D2Common rebase: %p\n", (void *)g_hCom);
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
    fprintf(stderr, "[k6-depth2] missing D2Common export\n");
    return 4;
  }

  discover_table_ids();

  g_out_fp = fopen(outPath, "wb");
  if (!g_out_fp) {
    fprintf(stderr, "[k6-depth2] failed to open %s for writing\n", outPath);
    return 5;
  }

  emit_group_a_monai();
  emit_group_b_room_objs();
  emit_group_c_obj_quests();
  emit_group_d_skills_items_clients();

  fclose(g_out_fp);
  fprintf(stderr, "[k6-depth2] emitted %u vectors\n", g_total_emitted);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
