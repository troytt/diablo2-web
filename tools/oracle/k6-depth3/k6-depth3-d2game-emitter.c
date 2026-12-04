/*
 * k6-depth3-d2game-emitter.c — [K6] Depth Batch 3 Real-DLL Vector Deepening Emitter (41 VAs)
 *
 * Loads real Diablo II: Lord of Destruction v1.13c DLLs (Storm.dll, Fog.dll,
 * D2Lang.dll, D2CMP.dll, D2Common.dll, D2Net.dll, D2Game.dll) under headless Wine,
 * hydrates canonical sgptDataTables + D2Common .data/.bss + Items linker table
 * from d2game-datatbls-113c.img, hooks Fog.#10024 (assert), Fog.#10042..10047 &
 * Storm.#401/#403/#405 (deterministic bump allocator), and KERNEL32!GetTickCount
 * + KERNEL32!QueryPerformanceCounter, and emits strictly new, non-asserting,
 * multi-branch real-DLL differential vectors for 41 un-deepened D2Game.dll VAs:
 *   - Group A: 27 MonAI thinkers
 *   - Group B: 8 Items / Cube / Trade functions
 *   - Group C: 6 Skills functions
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
typedef int32_t(__stdcall *Com_SerializeItemToBuf_t)(void *pItem, void *pBuf, int32_t nMax, int32_t bSrv, int32_t bSock, int32_t bUnk);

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
static Com_SerializeItemToBuf_t fn_SerializeItemToBuf = NULL;

/* Discovered PAGEIMG item class IDs */
static uint32_t g_item_wnd = 0u;
static uint32_t g_item_scp = 0u;
static uint32_t g_item_ssd = 0u;
static uint32_t g_item_jav = 0u;
static uint32_t g_item_sst = 0u;
static uint32_t g_item_sbw = 0u;
static uint32_t g_item_cap = 0u;
static uint32_t g_item_qui = 0u;
static uint32_t g_item_yps = 0u;
static uint32_t g_item_rvl = 0u;
static uint32_t g_item_wms = 0u;
static uint32_t g_item_rin = 0u;
static uint32_t g_item_key = 0u;
static uint32_t g_item_mp4 = 0u;
static uint32_t g_item_r01 = 0u;
static uint32_t g_item_jew = 0u;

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
    fprintf(stderr, "[k6-depth3] allocator overflow (setup=%d size=%u)\n", g_in_setup_phase, sz);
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
      fprintf(stderr, "[k6-depth3] missing Fog.#%u\n", fogHooks[i].ord);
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
    fprintf(stderr, "[k6-depth3] failed to open %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 10);
  }
  uint32_t hdr[8];
  if (fread(hdr, 4, 8, fp) != 8 || hdr[4] != 4100u) {
    fprintf(stderr, "[k6-depth3] invalid PAGEIMG header in %s\n", imgPath);
    TerminateProcess(GetCurrentProcess(), 11);
  }
  uint32_t recCount = hdr[5];

  DWORD oldProt = 0;
  VirtualProtect((void *)(D2COM_PREF_BASE + 0x99000u + g_com_rebase), 0xA000u, PAGE_READWRITE, &oldProt);

  uint8_t pageBuf[4100];
  for (uint32_t i = 0; i < recCount; i++) {
    if (fread(pageBuf, 1, 4100, fp) != 4100) {
      fprintf(stderr, "[k6-depth3] short read at page %u\n", i);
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
        fprintf(stderr, "[k6-depth3] stage json overflow\n");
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

static uint32_t find_seed_mod100(uint32_t startLo, uint32_t hi, uint32_t minRoll, uint32_t maxRoll) {
  for (uint32_t lo = startLo; lo < startLo + 100000u; lo++) {
    uint64_t p = (uint64_t)lo * 0x6AC690C5ULL + (uint64_t)hi;
    uint32_t r = (uint32_t)p % 100u;
    if (r >= minRoll && r <= maxRoll) return lo;
  }
  return startLo;
}

static uint32_t find_seed_2rolls(
    uint32_t startLo, uint32_t hi,
    uint32_t min1, uint32_t max1,
    uint32_t min2, uint32_t max2) {
  for (uint32_t lo = startLo; lo < startLo + 200000u; lo++) {
    uint64_t p1 = (uint64_t)lo * 0x6AC690C5ULL + (uint64_t)hi;
    uint32_t r1 = (uint32_t)p1 % 100u;
    if (r1 < min1 || r1 > max1) continue;
    uint32_t lo1 = (uint32_t)p1;
    uint32_t hi1 = (uint32_t)(p1 >> 32);
    uint64_t p2 = (uint64_t)lo1 * 0x6AC690C5ULL + (uint64_t)hi1;
    uint32_t r2 = (uint32_t)p2 % 100u;
    if (r2 >= min2 && r2 <= max2) return lo;
  }
  return startLo;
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

  /* Keep STAGE_GAME + 0x1C == 0 (required by STATLIST_AllocStatList parity in 0x6FCCEA40). */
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

static uint32_t get_monstats_rec(uint32_t classId) {
  uint32_t pTables  = U32(D2COM_PREF_BASE + 0x99E1Cu + g_com_rebase);
  uint32_t pMonBase = U32(pTables + 0xA78u);
  uint32_t nMonCnt  = U32(pTables + 0xA80u);
  return (classId < nMonCnt) ? (pMonBase + classId * 0x1A8u) : 0u;
}

static uint32_t get_monstats2_rec(uint32_t classId) {
  uint32_t pTables   = U32(D2COM_PREF_BASE + 0x99E1Cu + g_com_rebase);
  uint32_t pMon2Base = U32(pTables + 0xA90u);
  int32_t  nMon2Cnt  = S32(pTables + 0xA98u);
  uint32_t pMonRec   = get_monstats_rec(classId);
  int32_t  ex = (pMonRec != 0u) ? (int32_t)S16(pMonRec + 0x18u) : (int32_t)classId;
  return (ex >= 0 && ex < nMon2Cnt) ? (pMon2Base + (uint32_t)ex * 0x134u) : 0u;
}

static uint32_t clone_monstats_rec(uint32_t classId) {
  uint32_t dst = (uint32_t)(uintptr_t)bump_alloc(0x1A8u);
  uint32_t src = get_monstats_rec(classId);
  if (src != 0u) memcpy((void *)(uintptr_t)dst, (const void *)(uintptr_t)src, 0x1A8u);
  return dst;
}

static void set_aip(uint32_t pMonTxt, int idx1Based, int16_t val) {
  static const uint32_t kOff[8] = { 0x56u, 0x5Cu, 0x62u, 0x68u, 0x6Eu, 0x74u, 0x7Au, 0x80u };
  if (idx1Based >= 1 && idx1Based <= 8) {
    S16(pMonTxt + kOff[idx1Based - 1]) = val;
  }
}

static void set_monskill(uint32_t pMonTxt, int slot0Based, int16_t skId, uint8_t mode) {
  if (slot0Based >= 0 && slot0Based < 5) {
    S16(pMonTxt + 0x170u + (uint32_t)slot0Based * 2u) = skId;
    U8(pMonTxt + 0x180u + (uint32_t)slot0Based) = mode;
  }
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
    uint32_t pMonRec = get_monstats_rec(classId);
    if (pMonRec != 0u) U32(pUData + 0x00u) = pMonRec;
    uint32_t pAiGen  = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    uint32_t pAiCtrl = (uint32_t)(uintptr_t)bump_alloc(0x40u);
    U32(pAiGen + 0x14u) = 0xFFFFFFFFu;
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
    uint32_t pAiArg, uint32_t pAiParam, uint32_t pTarget, uint32_t nDist,
    uint32_t bInMelee, uint32_t pMonStatsTxt, uint32_t pMonStats2Txt) {
  U32(pAiArg + 0x00u) = pAiParam;
  U32(pAiArg + 0x08u) = pTarget;
  U32(pAiArg + 0x10u) = 1u;
  U32(pAiArg + 0x14u) = nDist;
  U32(pAiArg + 0x18u) = bInMelee;
  U32(pAiArg + 0x1Cu) = pMonStatsTxt;
  U32(pAiArg + 0x20u) = pMonStats2Txt;
}

static uint32_t attach_skill(uint32_t pUnit, int32_t skillId, int32_t level, int setUsed) {
  uint32_t pList = U32(pUnit + 0xA8u);
  if (pList == 0u) {
    pList = (uint32_t)(uintptr_t)fn_AllocSkillList(NULL);
    U32(pUnit + 0xA8u) = pList;
  }
  fn_SetSkillLevel((void *)(uintptr_t)pUnit, skillId, level, 1, 0, 0);
  uint32_t pSk = U32(pList + 0x04u);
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

static uint32_t stage_used_skill(
    uint32_t pUnit, uint32_t skillId, uint32_t level,
    uint32_t flags0C, uint32_t p1, uint32_t p2, uint32_t p3, uint32_t p4) {
  uint32_t pInfo  = (uint32_t)(uintptr_t)bump_alloc(0x20u);
  uint32_t pSkill = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  uint32_t pDT    = U32(D2COM_PREF_BASE + 0x99E1Cu + g_com_rebase);
  uint32_t pSTxt  = U32(pDT + 0xB98u) + skillId * 0x23Cu;
  U32(pSkill + 0x00u) = pSTxt;
  U32(pSkill + 0x0Cu) = flags0C;
  U32(pSkill + 0x18u) = p1;
  U32(pSkill + 0x1Cu) = p2;
  U32(pSkill + 0x20u) = p3;
  U32(pSkill + 0x24u) = p4;
  U32(pSkill + 0x28u) = level;
  U32(pInfo + 0x00u)  = pSkill;
  U32(pInfo + 0x10u)  = pSkill;
  U32(pUnit + 0xA8u)  = pInfo;
  return pSkill;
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

static void stage_dmg_struct(
    uint32_t addr, uint32_t hitFlags, uint16_t resFlags,
    int32_t phys, int32_t fire, int32_t ltng, int32_t cold) {
  memset((void *)(uintptr_t)addr, 0, 0x70u);
  U32(addr + 0x00u) = hitFlags;
  U16(addr + 0x04u) = resFlags;
  S32(addr + 0x08u) = phys;
  S32(addr + 0x10u) = fire;
  S32(addr + 0x1Cu) = ltng;
  S32(addr + 0x24u) = cold;
}

static uint32_t stage_player_inv(uint32_t pUnit) {
  uint32_t pInv = (uint32_t)(uintptr_t)fn_AllocInventory(NULL, (void *)(uintptr_t)pUnit);
  U32(pUnit + 0x60u) = pInv;
  return pInv;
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

static void link_pack_minion(uint32_t pLeader, uint32_t pLeaderData, uint32_t pMinion, uint32_t pMinionData) {
  uint32_t pLGen = U32(pLeaderData + 0x28u);
  uint32_t pMGen = U32(pMinionData + 0x28u);
  uint32_t pNode = (uint32_t)(uintptr_t)bump_alloc(0x10u);
  U32(pNode + 0x00u) = pMinion;
  U32(pNode + 0x04u) = U32(pLGen + 0x3Cu);
  U32(pLGen + 0x3Cu) = pNode;
  U32(pLGen + 0x28u) = STAGE_GAME;
  U32(pLGen + 0x2Cu) = U32(pLeader + 0x0Cu);
  U32(pLGen + 0x30u) = U32(pLeader + 0x00u);
  U32(pMGen + 0x28u) = STAGE_GAME;
  U32(pMGen + 0x2Cu) = U32(pLeader + 0x0Cu);
  U32(pMGen + 0x30u) = U32(pLeader + 0x00u);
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
            "[k6-depth3] HW FAULT at %s (0x%08X) case %d (%s): code=0x%08X eip=0x%08X (gameVA=0x%08lX) addr=0x%08X\n",
            fnName, canonVa, caseIdx, label, g_fault_code, g_fault_eip, (unsigned long)gameOff, g_fault_addr);
    TerminateProcess(GetCurrentProcess(), 30);
  }

  if (expectAssert && g_thunk_faulted != 2) {
    fprintf(stderr, "[k6-depth3] EXPECTED ASSERT did not fire at %s (0x%08X) case %d (%s)\n",
            fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 31);
  }
  if (!expectAssert && g_thunk_faulted == 2) {
    fprintf(stderr, "[k6-depth3] UNEXPECTED Fog.#10024 assert line %u at %s (0x%08X) case %d (%s)\n",
            g_assert_line, fnName, canonVa, caseIdx, label);
    TerminateProcess(GetCurrentProcess(), 32);
  }

  if (g_thunk_faulted == 0) {
    uint32_t actualPop = g_thunk_esp_after - g_thunk_esp_before;
    if (actualPop != spec->calleePop) {
      fprintf(stderr,
              "[k6-depth3] ESP MISMATCH at %s (0x%08X) case %d (%s): actualPop=0x%X expected=0x%X\n",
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

/* ------------------------------- Table Discovery & Items Linker Table */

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
    if (!g_item_wnd && code == 0x20646E77u) g_item_wnd = id; /* 'wnd ' */
    if (!g_item_scp && code == 0x20706373u) g_item_scp = id; /* 'scp ' */
    if (!g_item_ssd && code == 0x20647373u) g_item_ssd = id; /* 'ssd ' */
    if (!g_item_jav && code == 0x2076616Au) g_item_jav = id; /* 'jav ' */
    if (!g_item_sst && code == 0x20747373u) g_item_sst = id; /* 'sst ' */
    if (!g_item_sbw && code == 0x20776273u) g_item_sbw = id; /* 'sbw ' */
    if (!g_item_cap && code == 0x20706163u) g_item_cap = id; /* 'cap ' */
    if (!g_item_qui && code == 0x20697571u) g_item_qui = id; /* 'qui ' */
    if (!g_item_yps && code == 0x20737079u) g_item_yps = id; /* 'yps ' */
    if (!g_item_rvl && code == 0x206C7672u) g_item_rvl = id; /* 'rvl ' */
    if (!g_item_wms && code == 0x20736D77u) g_item_wms = id; /* 'wms ' */
    if (!g_item_rin && code == 0x206E6972u) g_item_rin = id; /* 'rin ' */
    if (!g_item_key && code == 0x2079656Bu) g_item_key = id; /* 'key ' */
    if (!g_item_mp4 && code == 0x2034706Du) g_item_mp4 = id; /* 'mp4 ' */
    if (!g_item_r01 && code == 0x20313072u) g_item_r01 = id; /* 'r01 ' */
    if (!g_item_jew && code == 0x2077656Au) g_item_jew = id; /* 'jew ' */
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

/* ------------------------------- MonAI Shared World Stager */

static void stage_monai_d3_base(
    uint32_t levelId, uint32_t monClassId, uint32_t monGuid,
    uint16_t monX, uint16_t monY, uint32_t monSeedLo,
    uint16_t tgtX, uint16_t tgtY, uint32_t tgtGuid, uint32_t tgtSeedLo,
    uint32_t *outAiParam, uint32_t *outMonTxt) {
  reset_case();
  stage_timer_queue();
  stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, levelId);
  stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                     monClassId, monGuid, 1u, monX, monY, monSeedLo);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 24, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 180 << 8, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);

  stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                    0u, 1u, tgtGuid, 1u, tgtX, tgtY, tgtSeedLo);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 24, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 300 << 8, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 300 << 8, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 8, 120 << 8, 0);
  fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 9, 120 << 8, 0);

  insert_server_unit(STAGE_GAME, STAGE_UNIT0);
  insert_server_unit(STAGE_GAME, STAGE_UNIT1);
  U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
  U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;

  *outAiParam = (uint32_t)(uintptr_t)bump_alloc(0x40u);
  *outMonTxt  = clone_monstats_rec(monClassId);
}

static void emit_monai_call(
    uint32_t va, const char *name, int k, const char *prefix,
    uint32_t pAiParam, uint32_t pTarget, uint32_t nDist, uint32_t bMelee,
    uint32_t pMonTxt, uint32_t monClassId) {
  X86CallSpec c = make_call();
  int64_t ts[4];
  char lbl[64];
  stage_ai_param(STAGE_SCRATCH, pAiParam, pTarget, nDist, bMelee, pMonTxt, get_monstats2_rec(monClassId));
  U32(STAGE_SCRATCH + 0x04u) = va;
  c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
  c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
  ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_SCRATCH;
  snprintf(lbl, sizeof(lbl), "%s_d%d", prefix, k);
  run_and_emit(va, name, k, lbl, &c, ts, 3, 0u, 0);
}

/* =========================================================================
 * GROUP A — 27 Un-Deepened MonAI Thinkers
 * ========================================================================= */
static void emit_group_a_monai_27(void) {
  uint32_t pAiParam, pMonTxt;

  /* [A01] 0x6FC366D0 AI_ThinkImpregnatedMonster_6FC366D0_113c (669B) */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = (k == 2)
        ? find_seed_mod100(0xD3010200u, 0x29Au, 0u, 9u)
        : (k == 3)
            ? find_seed_2rolls(0xD3010300u, 0x29Au, 80u, 99u, 0u, 40u)
            : (0xD3010001u + (uint32_t)k * 37u);
    stage_monai_d3_base(109u, 492u, 9101u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5010u, 5004u, 9151u + (uint32_t)k, 0xD3011000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    /* Attach real skills referenced by MonStats[492] (skills 0..2) */
    uint32_t p492 = get_monstats_rec(492u);
    for (int s = 0; s < 3; s++) {
      int16_t sk = S16(p492 + 0x170u + (uint32_t)s * 2u);
      if (sk >= 0) attach_skill(STAGE_UNIT0, sk, 4, 0);
    }
    /* Stage host unit STAGE_UNIT2 in game hash and bind on STAGE_UNIT0 (+0x94/+0x98, flagsEx bit 10) */
    stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                       493u, 9180u + (uint32_t)k, 1u, 5006u, 5006u, 0xD3012000u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);
    U32(STAGE_UNIT0 + 0xC8u) |= (1u << 10);
    U32(STAGE_UNIT0 + 0x94u) = 1u;
    U32(STAGE_UNIT0 + 0x98u) = 9180u + (uint32_t)k;

    uint32_t nDist = 6u;
    if (k == 0) {
      /* Missing state 0x8F -> reverts special AI state & stalls 1 */
    } else if (k == 1) {
      /* State 0x8F active + nDist > 0x18 -> scatter release & clear host guid (-1) */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x8F, 500u, 0u, 0u);
      U32(pAiParam + 0x18u) = 1u;
      nDist = 30u;
    } else if (k == 2) {
      /* State 0x8F active + nDist < aip2(493) + roll < aip3(493) + bScatter=1 -> cast skill */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x8F, 500u, 0u, 0u);
      U32(pAiParam + 0x18u) = 0u; /* check real slot 1 if valid else 0; ensure non-zero */
      int16_t sk1 = S16(p492 + 0x172u);
      U32(pAiParam + 0x18u) = (sk1 >= 0) ? 1u : 2u;
      U32(pAiParam + 0x1Cu) = 1u; /* bScatter = 1 */
      nDist = 2u;
    } else {
      /* State 0x8F active + skill roll fails + roll2 < 50 -> attack mode 8 */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x8F, 500u, 0u, 0u);
      U32(pAiParam + 0x18u) = 1u;
      nDist = 2u;
    }
    emit_monai_call(0x6FC366D0u, "AI_ThinkImpregnatedMonster_6FC366D0_113c", k,
                    "impreg_mon", pAiParam, STAGE_UNIT1, nDist, 0u, pMonTxt, 492u);
  }

  /* [A02] 0x6FC38730 AI_Thinker_PutridDefiler_6FC38730_113c (683B) [BUG-1 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(109u, 547u, 9201u + (uint32_t)k, 5004u, 5004u, 0xD3020001u + (uint32_t)k * 23u,
                        5010u, 5004u, 9251u + (uint32_t)k, 0xD3021000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 323, 5, 0);
    set_monskill(pMonTxt, 0, 323, 7u);
    uint32_t nDist = 8u, bMelee = 0u;
    if (k == 0) {
      /* Unbound Putrid Defiler finds unbound 0x1EC (492) host in room via 0x6FC35B00 & binds via 0x6FC358F0! */
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         492u, 9280u, 1u, 5006u, 5005u, 0xD3022000u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      U32(STAGE_UNIT1 + 0xE8u) = STAGE_UNIT2;
      set_aip(pMonTxt, 1, 20);  /* maxDistSq = 400 */
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 6, 100);
      set_aip(pMonTxt, 7, 30);
    } else if (k == 1) {
      /* Melee range + aip3=100 -> cast skill0 in mode 7 */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 100);
    } else if (k == 2) {
      /* Melee range + aip3=0 + aip2=100 -> melee attack mode 4 */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 2, 100);
    } else {
      /* Melee range + aip3=0 + aip2=0 -> stall aip4 (19) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 2, 0);
      set_aip(pMonTxt, 4, 19);
    }
    emit_monai_call(0x6FC38730u, "AI_Thinker_PutridDefiler_6FC38730_113c", k,
                    "putrid_defiler", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 547u);
  }

  /* [A03] 0x6FC38A90 AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c (590B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 9301u + (uint32_t)k, 5004u, 5004u, 0xD3030001u + (uint32_t)k * 29u,
                        5012u, 5004u, 9351u + (uint32_t)k, 0xD3031000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    set_monskill(pMonTxt, 1, 223, 7u);
    uint32_t nDist = 8u, bMelee = 0u;
    if (k == 0) {
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 100); /* melee mode 4 with MonStats2 bit4=0x65 */
    } else if (k == 1) {
      bMelee = 0u; nDist = 8u;
      set_aip(pMonTxt, 3, 20);  /* nDist < 20 && > 5 */
      set_aip(pMonTxt, 4, 100); /* cast skill1 */
    } else if (k == 2) {
      bMelee = 0u; nDist = 8u;
      set_monskill(pMonTxt, 1, -1, 0u);
      set_aip(pMonTxt, 5, 100); /* approach mode 2 */
    } else {
      bMelee = 0u; nDist = 8u;
      set_monskill(pMonTxt, 1, -1, 0u);
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 6, 0);
      set_aip(pMonTxt, 7, 23);  /* stall 23 */
    }
    emit_monai_call(0x6FC38A90u, "AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c", k,
                    "melee_ranged_stall", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A04] 0x6FC3AF80 AI_ThinkCurseCaster_6FC3AF80_113c (865B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(108u, 0u, 9401u + (uint32_t)k, 5004u, 5004u, 0xD3040001u + (uint32_t)k * 31u,
                        5010u, 5004u, 9451u + (uint32_t)k, 0xD3041000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 66, 3, 0);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    for (int s = 0; s < 5; s++) set_monskill(pMonTxt, s, -1, 0u);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0) {
      /* Curse cast wSkill0 (Amplify Damage 66) when target HP% >= aip7 (50) */
      set_monskill(pMonTxt, 0, 66, 7u);
      set_aip(pMonTxt, 3, 100);
      set_aip(pMonTxt, 4, 20);
      set_aip(pMonTxt, 7, 50);
    } else if (k == 1) {
      /* Melee attack mode 4 with skeleton1 (mA1=1 -> bPathType=0x65, exercises BUG-2!) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 1, 100);
    } else if (k == 2) {
      /* Ranged wSkill4 via 0x6FCD1BC0 */
      set_monskill(pMonTxt, 4, 223, 7u);
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 8, 100);
      U32(STAGE_UNIT0 + 0xE8u) = STAGE_UNIT1;
      U32(STAGE_ROOM0 + 0x74u) = STAGE_UNIT0;
    } else {
      /* Approach target mode 2 */
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 2, 100);
    }
    emit_monai_call(0x6FC3AF80u, "AI_ThinkCurseCaster_6FC3AF80_113c", k,
                    "curse_caster", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A05] 0x6FC9C910 AI_CardinalBeamTurret_6FC9C910_113c (503B) */
  for (int k = 0; k < 4; k++) {
    uint16_t tgtX = (k == 0) ? 5012u : (k == 1) ? 5005u : (k == 2) ? 5022u : 5004u;
    uint16_t tgtY = (k == 0) ? 5005u : (k == 1) ? 4996u : (k == 2) ? 5022u : 5010u;
    stage_monai_d3_base(74u, 348u, 9501u + (uint32_t)k, 5004u, 5004u, 0xD3050001u + (uint32_t)k * 17u,
                        tgtX, tgtY, 9551u + (uint32_t)k, 0xD3051000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    set_monskill(pMonTxt, 0, (k == 3 ? -1 : 223), 7u);
    set_aip(pMonTxt, 1, 20);
    set_aip(pMonTxt, 2, 100);
    set_aip(pMonTxt, 3, 14);
    set_aip(pMonTxt, 4, 21);
    if (k == 3) {
      /* Pending stall in pAiControl+0x14 > 0 -> immediate AI_Stall & clear +0x14 */
      U32(pAiParam + 0x14u) = 17u;
    }
    emit_monai_call(0x6FC9C910u, "AI_CardinalBeamTurret_6FC9C910_113c", k,
                    "beam_turret", pAiParam, STAGE_UNIT1, (k == 2 ? 25u : 8u), 0u, pMonTxt, 348u);
  }

  /* [A06] 0x6FC9D910 AI_PackBroadcastOrMeleeApproach_6FC9D910_113c (595B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 9601u + (uint32_t)k, 5004u, 5004u, 0xD3060001u + (uint32_t)k * 19u,
                        5008u, 5004u, 9651u + (uint32_t)k, 0xD3061000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                       0u, 9680u + (uint32_t)k, 1u, 5002u, 5004u, 0xD3062000u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT2);
    link_pack_minion(STAGE_UNIT0, STAGE_UDATA0, STAGE_UNIT2, STAGE_UDATA2);
    uint32_t bMelee = (k == 0 || k == 2 || k == 3) ? 1u : 0u;
    if (k == 0 || k == 1) {
      U32(STAGE_UDATA0 + 0x54u) = 3u; /* isAlwaysChase -> broadcasts cmd 1 to minion + melee/approach! */
    } else if (k == 2) {
      set_aip(pMonTxt, 1, 100); /* post-broadcast melee mode 4 (BUG-2 L2088) */
    } else {
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 18);  /* stall 18 */
    }
    emit_monai_call(0x6FC9D910u, "AI_PackBroadcastOrMeleeApproach_6FC9D910_113c", k,
                    "pack_bcast", pAiParam, STAGE_UNIT1, (bMelee ? 1u : 8u), bMelee, pMonTxt, 0u);
  }

  /* [A07] 0x6FC9DB70 AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c (909B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 9701u + (uint32_t)k, 5004u, 5004u, 0xD3070001u + (uint32_t)k * 23u,
                        5010u, 5004u, 9751u + (uint32_t)k, 0xD3071000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 40, 4, 0);  /* Frozen Armor (auraState=10) */
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    set_monskill(pMonTxt, 0, -1, 0u);
    set_monskill(pMonTxt, 1, -1, 0u);
    uint32_t bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Self-buff wSkill1 (40) when lifePct < aip1 (100) and roll < aip2 (100) */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 80 << 8, 0);
      set_monskill(pMonTxt, 1, 40, 7u);
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 100);
    } else if (k == 1) {
      /* Melee mode 4 (exercises BUG-2) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 3, 100);
    } else if (k == 2) {
      /* Ranged wSkill0 cast when pAiControl+0x14 == 0, sets cooldown aip6=9 */
      set_monskill(pMonTxt, 0, 223, 7u);
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 6, 9);
    } else {
      /* Ranged strafe (aip7=0, nDist < aip8=20) -> pathType 5|6, dist 3 */
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 7, 0);
      set_aip(pMonTxt, 8, 20);
    }
    emit_monai_call(0x6FC9DB70u, "AI_SelfBuffOrSkillAndStrafe_6FC9DB70_113c", k,
                    "selfbuff_strafe", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A08] 0x6FC9F370 AI_MeleeStrafeOrStepApproach_6FC9F370_113c (548B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 9801u + (uint32_t)k, 5004u, 5004u, 0xD3080001u + (uint32_t)k * 29u,
                        5010u, 5004u, 9851u + (uint32_t)k, 0xD3081000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    uint32_t bMelee = (k < 2) ? 1u : 0u;
    if (k == 0) {
      set_aip(pMonTxt, 2, 100); /* melee mode 4 (BUG-2) */
    } else if (k == 1) {
      set_aip(pMonTxt, 2, 0);
      set_aip(pMonTxt, 4, 100); /* melee circle strafe */
    } else if (k == 2) {
      set_aip(pMonTxt, 1, 100); /* ranged StepRelativeToTargetUnit */
    } else {
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 21);  /* ranged stall 21 */
    }
    emit_monai_call(0x6FC9F370u, "AI_MeleeStrafeOrStepApproach_6FC9F370_113c", k,
                    "melee_strafe_step", pAiParam, STAGE_UNIT1, (bMelee ? 1u : 8u), bMelee, pMonTxt, 0u);
  }

  /* [A09] 0x6FC9F760 AI_ComboMeleeAndDualSkill_6FC9F760_113c (566B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 9901u + (uint32_t)k, 5004u, 5004u, 0xD3090001u + (uint32_t)k * 31u,
                        5010u, 5004u, 9951u + (uint32_t)k, 0xD3091000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 4, 0);
    attach_skill(STAGE_UNIT0, 36, 4, 0);
    set_monskill(pMonTxt, 0, 223, 7u);
    set_monskill(pMonTxt, 1, 36, 7u);
    uint32_t bMelee = (k < 3) ? 1u : 0u;
    if (k == 0) {
      set_aip(pMonTxt, 5, 100); /* cast wSkill0 */
    } else if (k == 1) {
      U32(pAiParam + 0x14u) = 1u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 6, 100); /* cast wSkill1 */
    } else if (k == 2) {
      set_aip(pMonTxt, 5, 0);
      set_aip(pMonTxt, 6, 0);   /* fallback melee mode 4 (BUG-2) */
    } else {
      U32(pAiParam + 0x14u) = 1u;
      set_aip(pMonTxt, 3, 100); /* ranged approach & reset +0x14=0 */
    }
    emit_monai_call(0x6FC9F760u, "AI_ComboMeleeAndDualSkill_6FC9F760_113c", k,
                    "combo_dual_skill", pAiParam, STAGE_UNIT1, (bMelee ? 1u : 9u), bMelee, pMonTxt, 0u);
  }

  /* [A10] 0x6FC9FB30 AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c (806B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 10001u + (uint32_t)k, 5004u, 5004u, 0xD30A0001u + (uint32_t)k * 17u,
                        5012u, 5004u, 10051u + (uint32_t)k, 0xD30A1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    attach_skill(STAGE_UNIT0, 36, 3, 0);
    attach_skill(STAGE_UNIT0, 39, 3, 0);
    set_monskill(pMonTxt, 0, 223, 7u);
    set_monskill(pMonTxt, 1, 36, 7u);
    set_monskill(pMonTxt, 2, 39, 7u);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0) {
      /* nDist > aip5 (5) -> charge sprint mode 0x0F & set pAiControl+0x14=1 */
      set_aip(pMonTxt, 5, 5);
      nDist = 14u;
    } else if (k == 1) {
      /* Melee + wSkill0 cast */
      set_aip(pMonTxt, 5, 20);
      set_aip(pMonTxt, 2, 100);
      set_aip(pMonTxt, 6, 100);
      bMelee = 1u; nDist = 1u;
    } else if (k == 2) {
      /* Melee + wSkill0/1 skipped + wSkill2 cast */
      set_aip(pMonTxt, 5, 20);
      set_aip(pMonTxt, 2, 100);
      set_aip(pMonTxt, 6, 0);
      set_aip(pMonTxt, 7, 0);
      set_aip(pMonTxt, 8, 100);
      bMelee = 1u; nDist = 1u;
    } else {
      /* Ranged nDist <= aip5 + aip1=100 + aip4=100 -> AI_RunTowardTarget */
      set_aip(pMonTxt, 5, 20);
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 4, 100);
      bMelee = 0u; nDist = 8u;
    }
    emit_monai_call(0x6FC9FB30u, "AI_ChargeRunOrTripleSkillMelee_6FC9FB30_113c", k,
                    "charge_triple_skill", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A11] 0x6FCA00C0 AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c (909B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 10101u + (uint32_t)k, 5004u, 5004u, 0xD30B0001u + (uint32_t)k * 19u,
                        5008u, 5004u, 10151u + (uint32_t)k, 0xD30B1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0) {
      /* Phase 0 melee -> sets phase=1, attack mode 4 */
      U32(pAiParam + 0x14u) = 0u;
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 100);
    } else if (k == 1) {
      /* Phase 1 cnt > aip3 (1) && targetLifePct (100) > aip4 (50) -> phase=2 & flee */
      U32(pAiParam + 0x14u) = 1u;
      U32(pAiParam + 0x18u) = 2u;
      set_aip(pMonTxt, 3, 1);
      set_aip(pMonTxt, 4, 50);
    } else if (k == 2) {
      /* Phase 2 nDist > 12 -> increments cnt > 1, resets phase=0, circle strafe or stall */
      U32(pAiParam + 0x14u) = 2u;
      U32(pAiParam + 0x18u) = 1u;
      nDist = 16u;
      U32(STAGE_UNIT0 + 0x20u) = find_seed_mod100(0xD30B0200u, 0x29Au, 0u, 15u);
    } else {
      /* Phase 0 ranged -> approach mode 2 with vel 0x32, pathType 0x0D */
      U32(pAiParam + 0x14u) = 0u;
      bMelee = 0u; nDist = 8u;
    }
    emit_monai_call(0x6FCA00C0u, "AI_ThinkThreePhaseMeleeRetreat_6FCA00C0_113c", k,
                    "three_phase_retreat", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A12] 0x6FCA08A0 AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c (598B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 10201u + (uint32_t)k, 5004u, 5004u, 0xD30C0001u + (uint32_t)k * 23u,
                        5008u, 5004u, 10251u + (uint32_t)k, 0xD30C1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    set_monskill(pMonTxt, 0, 223, 5u);
    uint32_t bMelee = 1u, nDist = 1u;
    if (k == 0) {
      /* Active combo counter > 0 -> casts wSkill0 in mode 5, decrements to 0 & sets +0x18=3 */
      U32(pAiParam + 0x14u) = 1u;
      set_aip(pMonTxt, 5, 8);
    } else if (k == 1) {
      /* Start combo: +0x14=0, +0x18=0, aip1=100, aip4=100 -> casts wSkill0 & sets +0x14=aip6(3) */
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 4, 100);
      set_aip(pMonTxt, 5, 8);
      set_aip(pMonTxt, 6, 3);
    } else if (k == 2) {
      /* Out of melee range -> resets +0x14=0, approaches mode 2 */
      bMelee = 0u; nDist = 9u;
      U32(pAiParam + 0x14u) = 2u;
    } else {
      /* Melee roll fails + strafe roll passes (aip3=100) -> circle strafe */
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 100);
    }
    emit_monai_call(0x6FCA08A0u, "AI_ThinkMultiStrikeComboMelee_6FCA08A0_113c", k,
                    "multistrike_combo", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A13] 0x6FCA1C80 MONAI_SandMaggotThink_6FCA1C80_113c (718B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(41u, 68u, 10301u + (uint32_t)k, 5004u, 5004u, 0xD30D0001u + (uint32_t)k * 29u,
                        5008u, 5004u, 10351u + (uint32_t)k, 0xD30D1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    uint32_t bMelee = 0u, nDist = 6u;
    if (k == 0) {
      /* Melee basic attack mode 4 (BUG-2) */
      bMelee = 1u; nDist = 1u;
      set_monskill(pMonTxt, 0, -1, 0u);
      set_aip(pMonTxt, 3, 100);
    } else if (k == 1) {
      /* Melee cast wSkill0 */
      bMelee = 1u; nDist = 1u;
      set_monskill(pMonTxt, 0, 223, 7u);
      set_aip(pMonTxt, 3, 100);
      set_aip(pMonTxt, 4, 100);
    } else if (k == 2) {
      /* State 2 -> AI_FleeFrom & transition state 2 -> 1 */
      U32(pAiParam + 0x14u) = 2u;
    } else {
      /* State 1 -> AI_IdleWander(4) & increment cnt past aip5 -> reset state 1 -> 0 */
      U32(pAiParam + 0x14u) = 1u;
      U32(pAiParam + 0x18u) = 5u;
      set_aip(pMonTxt, 5, 4);
    }
    emit_monai_call(0x6FCA1C80u, "MONAI_SandMaggotThink_6FCA1C80_113c", k,
                    "sandmaggot_a13", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 68u);
  }

  /* [A14] 0x6FCA20D0 AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c (858B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 10401u + (uint32_t)k, 5004u, 5004u, 0xD30E0001u + (uint32_t)k * 31u,
                        5010u, 5004u, 10451u + (uint32_t)k, 0xD30E1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    set_monskill(pMonTxt, 0, 223, 7u);
    uint32_t bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Pack leader with linked minion, nDist < 20, aip5=100 -> allocates cmd1, broadcasts to minion, approaches! */
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         0u, 10480u, 1u, 5002u, 5004u, 0xD30E2000u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      link_pack_minion(STAGE_UNIT0, STAGE_UDATA0, STAGE_UNIT2, STAGE_UDATA2);
      set_aip(pMonTxt, 5, 100);
    } else if (k == 1) {
      /* Melee attack mode 5 (aip1=100, aip4=0, aip2=0) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 0);
      set_aip(pMonTxt, 4, 0);
    } else if (k == 2) {
      /* Ranged state 0 -> circle strafe & set +0x14=1 */
      U32(pAiParam + 0x14u) = 0u;
      nDist = 25u;
    } else {
      /* Ranged state 1 -> approach mode 2 & roll > 10 resets +0x14=0 */
      U32(pAiParam + 0x14u) = 1u;
      nDist = 25u;
      U32(STAGE_UNIT0 + 0x20u) = find_seed_mod100(0xD30E0300u, 0x29Au, 50u, 99u);
    }
    emit_monai_call(0x6FCA20D0u, "AI_ThinkPackLeaderCommand1Melee_6FCA20D0_113c", k,
                    "pack_leader_cmd1", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A15] 0x6FCA2EC0 AI_ThinkChargerRunOrAttack_6FCA2EC0_113c (623B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 10501u + (uint32_t)k, 5004u, 5004u, 0xD30F0001u + (uint32_t)k * 17u,
                        5012u, 5004u, 10551u + (uint32_t)k, 0xD30F1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    uint32_t bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Far dist > 20 -> charge sprint mode 0x0F with velBonus aip4=45 */
      nDist = 26u;
      set_aip(pMonTxt, 4, 45);
    } else if (k == 1) {
      /* Close dist + aip1=100 + aip5=100 -> chance charge mode 0x0F with velBonus aip4=65 */
      nDist = 8u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 4, 65);
      set_aip(pMonTxt, 5, 100);
    } else if (k == 2) {
      /* Melee attack mode 4 (aip3=100) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 3, 100);
    } else {
      /* Walk approach mode 2 (aip1=100, aip5=0) */
      nDist = 8u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 5, 0);
    }
    emit_monai_call(0x6FCA2EC0u, "AI_ThinkChargerRunOrAttack_6FCA2EC0_113c", k,
                    "charger_run_atk", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A16] 0x6FCA3550 AI_Skeleton113c (856B) */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = (k == 1)
        ? find_seed_mod100(0xD3100100u, 0x29Au, 80u, 99u)
        : (k == 2)
            ? find_seed_mod100(0xD3100200u, 0x29Au, 0u, 20u)
            : (k == 3)
                ? find_seed_2rolls(0xD3100300u, 0x29Au, 80u, 99u, 0u, 15u)
                : 0xD3100001u;
    stage_monai_d3_base(2u, 0u, 10601u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5010u, 5004u, 10651u + (uint32_t)k, 0xD3101000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    U32(STAGE_GAME + 0xA8u) = 420u + (uint32_t)k * 10u; /* distinct gameFrame vs k6-p2/k6-w15 */
    uint32_t bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Pending approach-followup flag (+0x14=1) + melee -> immediate mode 4 & clear +0x14 */
      U32(pAiParam + 0x14u) = 1u;
      bMelee = 1u; nDist = 1u;
    } else if (k == 1) {
      /* Melee roll >= aip3 -> flee with aip4 velocity override (25) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 3, 50);
      set_aip(pMonTxt, 4, 25);
    } else if (k == 2) {
      /* Ranged approach roll < aip1 (80) -> sets overrides +0x1C=aip5(35), +0x14=1, mode 2 */
      set_aip(pMonTxt, 1, 80);
      set_aip(pMonTxt, 5, 35);
    } else {
      /* Ranged approach fails + nDist > 3 + wander roll < aip2 (50) -> idle wander 4 with vel -50 */
      set_aip(pMonTxt, 1, 50);
      set_aip(pMonTxt, 2, 50);
      nDist = 8u;
    }
    emit_monai_call(0x6FCA3550u, "AI_Skeleton113c", k,
                    "skeleton_ai", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A17] 0x6FCA4800 AI_ThinkPackFollowerMelee_6FCA4800_113c (655B) */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = (k == 3)
        ? find_seed_2rolls(0xD3110300u, 0x29Au, 50u, 99u, 0u, 15u)
        : (0xD3110001u + (uint32_t)k * 23u);
    stage_monai_d3_base(2u, 0u, 10701u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5010u, 5004u, 10751u + (uint32_t)k, 0xD3111000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    uint32_t bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Melee attack mode 4 (aip2=100) */
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 2, 100);
    } else if (k == 1) {
      /* Ranged approach pathType 13 (aip1=100) */
      set_aip(pMonTxt, 1, 100);
    } else if (k == 2) {
      /* Ranged aip1=0, same-base ally in room > aip3 (2) -> regroup toward ally with vel 0x4B! */
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         0u, 10780u, 1u, 5016u, 5004u, 0xD3112000u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      U32(STAGE_UNIT1 + 0xE8u) = STAGE_UNIT2;
      U32(STAGE_ROOM0 + 0x78u) = 1u; /* non-town room with player client count > 0 for 0x6FCD0CE0 */
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 3, 2);
    } else {
      /* Ranged aip1=0, no ally, circle roll < 25 -> pathType 5|6, dist 3 */
      set_aip(pMonTxt, 1, 0);
      set_aip(pMonTxt, 4, 15);
    }
    emit_monai_call(0x6FCA4800u, "AI_ThinkPackFollowerMelee_6FCA4800_113c", k,
                    "pack_follower", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A18] 0x6FCA77B0 AI_ThinkBurrowerSpawner_6FCA77B0_113c (674B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(41u, 68u, 10801u + (uint32_t)k, 5004u, 5004u, 0xD3120001u + (uint32_t)k * 19u,
                        5010u, 5004u, 10851u + (uint32_t)k, 0xD3121000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    set_aip(pMonTxt, 1, 3);
    set_aip(pMonTxt, 2, 20);
    uint32_t nDist = 3u;
    if (k == 0) {
      /* Mode 1, nDist <= 5 -> initializes timer/count, enters mode 0x0A & schedules 20 */
      U32(STAGE_UNIT0 + 0x10u) = 1u;
      nDist = 3u;
    } else if (k == 1) {
      /* Mode 0x0A -> transitions to mode 0x0B & schedules 20 */
      U32(STAGE_UNIT0 + 0x10u) = 0x0Au;
      U32(pAiParam + 0x14u) = 300u;
      U32(pAiParam + 0x18u) = 2u;
    } else if (k == 2) {
      /* Mode 0x0B with remaining count > 0, cooldown not yet elapsed -> schedules aip2 (20) */
      U32(STAGE_UNIT0 + 0x10u) = 0x0Bu;
      U32(pAiParam + 0x14u) = 400u;
      U32(pAiParam + 0x18u) = 2u;
    } else {
      /* Mode 0x0B with count == 0 -> dies (MONSTER_StartMode mode 0) */
      U32(STAGE_UNIT0 + 0x10u) = 0x0Bu;
      U32(pAiParam + 0x14u) = 400u;
      U32(pAiParam + 0x18u) = 0u;
    }
    emit_monai_call(0x6FCA77B0u, "AI_ThinkBurrowerSpawner_6FCA77B0_113c", k,
                    "burrower_spawner", pAiParam, STAGE_UNIT1, nDist, 0u, pMonTxt, 68u);
  }

  /* [A19] 0x6FCA7BB0 AI_ThinkFetishShaman_6FCA7BB0_113c (680B) [BUG-3 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(76u, 278u, 10901u + (uint32_t)k, 5004u, 5004u, 0xD3130001u + (uint32_t)k * 29u,
                        5010u, 5004u, 10951u + (uint32_t)k, 0xD3131000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 6, 0);
    attach_skill(STAGE_UNIT0, 372, 4, 0);
    set_monskill(pMonTxt, 0, 223, 7u);
    set_monskill(pMonTxt, 2, 372, 7u);
    uint32_t nDist = 10u;
    if (k == 0) {
      /* Close nDist=3 < slvl=6, state 0x0C absent, linked minion -> broadcasts cmd 1 & casts wSkill0 */
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         0x8Du, 10980u, 1u, 5002u, 5004u, 0xD3132000u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      link_pack_minion(STAGE_UNIT0, STAGE_UDATA0, STAGE_UNIT2, STAGE_UDATA2);
      nDist = 3u;
    } else if (k == 1 || k == 2) {
      /* Dead Fetish corpse (baseId=0x8D=141, flag bit 1 set) in room -> clear state 0x0C, find corpse,
       * broadcast cmd 0x0E, k=1 casts mode 14 revive, k=2 walks toward corpse (dist > aip3)! */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x0C, 500u, 0u, 0u);
      uint16_t corpseX = (k == 1) ? 5006u : 5016u;
      stage_monster_full(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                         0x8Du, 10980u + (uint32_t)k, 12u, corpseX, 5004u, 0xD3132100u + (uint32_t)k);
      U32(STAGE_UNIT2 + 0xC4u) |= 0x00000002u; /* corpse flag bit 1 */
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      link_pack_minion(STAGE_UNIT0, STAGE_UDATA0, STAGE_UNIT2, STAGE_UDATA2);
      U32(STAGE_UNIT1 + 0xE8u) = STAGE_UNIT2;
      set_aip(pMonTxt, 1, 100); /* reviveChance */
      set_aip(pMonTxt, 2, 2);   /* ctx+0x18 = 2 (any fetish corpse) */
      set_aip(pMonTxt, 3, (k == 1 ? 10 : 4)); /* maxCastDist */
      set_aip(pMonTxt, 5, 25);  /* scan radius */
    } else {
      /* No corpse, aip4=100 -> strafe approach (pathType 5|6, dist 4, mode 2) */
      set_aip(pMonTxt, 4, 100);
    }
    emit_monai_call(0x6FCA7BB0u, "AI_ThinkFetishShaman_6FCA7BB0_113c", k,
                    "fetish_shaman", pAiParam, STAGE_UNIT1, nDist, 0u, pMonTxt, 278u);
  }

  /* [A20] 0x6FCA8810 AI_ThinkBloodLord_6FCA8810_113c (602B) [BUG-3 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(109u, 0u, 11001u + (uint32_t)k, 5004u, 5004u, 0xD3140001u + (uint32_t)k * 31u,
                        5012u, 5004u, 11051u + (uint32_t)k, 0xD3141000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 164, 4, 0);
    uint32_t nDist = 3u, bMelee = 0u;
    if (k == 0) {
      /* Close nDist=3 < 5, wSkill0=164, aip1=100 -> SKILLS_CanMonsterCastAtTarget + cast */
      set_monskill(pMonTxt, 0, 164, 7u);
      set_aip(pMonTxt, 1, 100);
    } else if (k == 1) {
      /* Melee attack mode 5 (aip2=100) */
      set_monskill(pMonTxt, 0, -1, 0u);
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 2, 100);
    } else if (k == 2) {
      /* Far nDist=15 > 10 -> sets vel 0x4B & WalkWanderAroundUnit(5) */
      set_monskill(pMonTxt, 0, -1, 0u);
      nDist = 15u;
    } else {
      /* Mid dist=8 <= 10, aip3=0, aip4=100 -> CircleStrafeTarget(4) */
      set_monskill(pMonTxt, 0, -1, 0u);
      nDist = 8u;
      set_aip(pMonTxt, 3, 0);
      set_aip(pMonTxt, 4, 100);
    }
    emit_monai_call(0x6FCA8810u, "AI_ThinkBloodLord_6FCA8810_113c", k,
                    "blood_lord", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A21] 0x6FCA8A70 MONAI_SuccubusThink_6FCA8A70_113c (772B) [BUG-2 + BUG-3 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(109u, 0u, 11101u + (uint32_t)k, 5004u, 5004u, 0xD3150001u + (uint32_t)k * 17u,
                        5010u, 5004u, 11151u + (uint32_t)k, 0xD3151000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 66, 3, 0);
    set_monskill(pMonTxt, 0, 66, 7u);
    uint32_t nDist = 6u, bMelee = 0u;
    if (k == 0) {
      /* Clear state 0x5B (+0x14=1, aip6=2) & melee attack mode 5 (BUG-2) */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x5B, 500u, 0u, 0u);
      U32(pAiParam + 0x14u) = 1u;
      set_aip(pMonTxt, 6, 2);
      set_aip(pMonTxt, 3, 100);
      bMelee = 1u; nDist = 1u;
    } else if (k == 1) {
      /* Ranged bolt mode 4 + set cooldown +0x18 = gameFrame(250) + aip8(30) */
      U32(pAiParam + 0x18u) = 100u;
      set_aip(pMonTxt, 7, 15);
      set_aip(pMonTxt, 4, 100);
      set_aip(pMonTxt, 8, 30);
    } else if (k == 2) {
      /* Cast curse wSkill0 + set state 0x5A + set +0x14=1 */
      nDist = 10u;
      set_aip(pMonTxt, 7, 5);
      set_aip(pMonTxt, 2, 20);
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 6, 1);
    } else {
      /* Ranged cooldown active -> stall aip5 (22) */
      U32(pAiParam + 0x18u) = 500u;
      set_aip(pMonTxt, 7, 15);
      set_aip(pMonTxt, 4, 100);
      set_aip(pMonTxt, 5, 22);
    }
    emit_monai_call(0x6FCA8A70u, "MONAI_SuccubusThink_6FCA8A70_113c", k,
                    "succubus_ai", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A22] 0x6FCA8D80 MONAI_FetishShamanOrCasterThink_6FCA8D80_113c (794B) [BUG-2 + BUG-3 TARGET] */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = (k == 3)
        ? find_seed_mod100(0xD3160300u, 0x29Au, 0u, 40u)
        : (0xD3160001u + (uint32_t)k * 19u);
    stage_monai_d3_base(76u, 0u, 11201u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5010u, 5004u, 11251u + (uint32_t)k, 0xD3161000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    set_monskill(pMonTxt, 0, (k == 3 ? -1 : 223), 7u);
    uint32_t nDist = 8u, bMelee = 0u;
    if (k == 0) {
      /* Clear state 0x5A (+0x14=1, aip6=1) & melee mode 4 (BUG-2) */
      stage_statlist_state(STAGE_UNIT0, 2u, 0x5A, 500u, 0u, 0u);
      U32(pAiParam + 0x14u) = 1u;
      set_aip(pMonTxt, 6, 1);
      set_aip(pMonTxt, 3, 100);
      set_aip(pMonTxt, 4, 100);
      bMelee = 1u; nDist = 1u;
    } else if (k == 1) {
      /* Melee mode 5 (aip3=100, aip4=0, BUG-2) */
      set_aip(pMonTxt, 3, 100);
      set_aip(pMonTxt, 4, 0);
      bMelee = 1u; nDist = 1u;
    } else if (k == 2) {
      /* Ranged wSkill0 cast + set state 0x5B + set +0x14=1 */
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 20);
      set_aip(pMonTxt, 6, 2);
    } else {
      /* Ranged chase roll < 50 -> approach mode 2 */
    }
    emit_monai_call(0x6FCA8D80u, "MONAI_FetishShamanOrCasterThink_6FCA8D80_113c", k,
                    "shaman_caster", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A23] 0x6FCA9870 AI_Think_SandMaggot_6FCA9870_113c (958B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(41u, 68u, 11301u + (uint32_t)k, 5004u, 5004u, 0xD3170001u + (uint32_t)k * 23u,
                        5012u, 5004u, 11351u + (uint32_t)k, 0xD3171000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 223, 3, 0);
    set_monskill(pMonTxt, 0, 223, 7u);
    set_monskill(pMonTxt, 1, -1, 0u);
    uint32_t nDist = 16u, bMelee = 0u;
    if (k == 0) {
      /* State 0, wSkill1 >= 0, nDist=16 > 12 -> cast wSkill1, timer 8, state -> 1, unburrow think */
      U32(pAiParam + 0x1Cu) = 0u;
    } else if (k == 1) {
      /* State 1, wSkill2=-1 -> unburrow think, timer 0x18, increment +0x18 (10 -> 11) */
      U32(pAiParam + 0x1Cu) = 1u;
      U32(pAiParam + 0x18u) = 10u;
    } else if (k == 2) {
      /* State 2, melee, aip2=100 -> attack mode 5 */
      U32(pAiParam + 0x1Cu) = 2u;
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 2, 100);
    } else {
      /* State 2, ranged nDist=20 >= aip6(10), aip4=0 -> approach mode 2 step 4 */
      U32(pAiParam + 0x1Cu) = 2u;
      nDist = 20u;
      set_aip(pMonTxt, 6, 10);
      set_aip(pMonTxt, 4, 0);
    }
    emit_monai_call(0x6FCA9870u, "AI_Think_SandMaggot_6FCA9870_113c", k,
                    "sandmaggot_burrow", pAiParam, STAGE_UNIT1, nDist, bMelee, pMonTxt, 68u);
  }

  /* [A24] 0x6FCC4FD0 AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c (598B) */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = find_seed_mod100(0xD3180000u + (uint32_t)k * 0x100u, 0x29Au, 10u, 90u);
    stage_monai_d3_base(110u, 524u, 11401u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5010u, 5004u, 11451u + (uint32_t)k, 0xD3181000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    U32(STAGE_GAME + 0xA8u) = 500u;
    static const int32_t kCatSkills[5] = { 287, 288, 303, 304, 305 };
    for (int s = 0; s < 5; s++) attach_skill(STAGE_UNIT0, kCatSkills[s], 4, 0);
    if (k == 0) {
      /* Pick new catapult skill index (0..4), reload count aip5=4, cast at free pos, update +0x1C=500 */
      U32(pAiParam + 0x1Cu) = 1u;
      U32(pAiParam + 0x18u) = 0u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 10);
      set_aip(pMonTxt, 4, 2);
      set_aip(pMonTxt, 5, 4);
    } else if (k == 1) {
      /* Reuse skill index 2 (skill 303), decrement +0x18 (3 -> 2), cast exact pos */
      U32(pAiParam + 0x1Cu) = 1u;
      U32(pAiParam + 0x14u) = 2u;
      U32(pAiParam + 0x18u) = 3u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 10);
      set_aip(pMonTxt, 4, 0);
    } else if (k == 2) {
      /* Cooldown active (500 - 495 < 20) -> AI_Stall(20) */
      U32(pAiParam + 0x1Cu) = 495u;
      set_aip(pMonTxt, 2, 20);
    } else {
      /* Blocked room collision grid -> COLLISION_FindFreePositionWithStep fails -> AI_Stall(15) */
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 110u, 4980u, 4980u, 64u, 64u, 0x0805u);
      U32(pAiParam + 0x1Cu) = 1u;
      U32(pAiParam + 0x14u) = 0u;
      U32(pAiParam + 0x18u) = 2u;
      set_aip(pMonTxt, 1, 100);
      set_aip(pMonTxt, 2, 10);
      set_aip(pMonTxt, 4, 0);
    }
    emit_monai_call(0x6FCC4FD0u, "AI_ReverseCheckAndCastRandomPosSkill_6FCC4FD0_113c", k,
                    "catapult_cast", pAiParam, STAGE_UNIT1, 10u, 0u, pMonTxt, 524u);
  }

  /* [A25] 0x6FCC5350 AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c (549B) */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(2u, 0u, 11501u + (uint32_t)k, 5004u, 5004u, 0xD3190001u + (uint32_t)k * 29u,
                        5010u, 5004u, 11551u + (uint32_t)k, 0xD3191000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    attach_skill(STAGE_UNIT0, 292, 4, 0); /* 0x124 */
    /* Link pOwner = STAGE_UNIT1 on pAiGeneral (+0x28/+0x2C/+0x30) */
    uint32_t pAiGen = U32(STAGE_UDATA0 + 0x28u);
    U32(pAiGen + 0x28u) = STAGE_GAME;
    U32(pAiGen + 0x2Cu) = 11551u + (uint32_t)k;
    U32(pAiGen + 0x30u) = 0u;
    U32(STAGE_GAME + 0xA8u) = 200u;
    set_aip(pMonTxt, 1, (k == 1 ? 6 : 8));
    set_aip(pMonTxt, 2, (k == 3 ? 25 : 40));
    if (k == 0) {
      /* Cooldown expired (50 < 200), nSpan=16 power-of-2 -> cast skill 292 mode 9, +0x14=240 */
      U32(pAiParam + 0x14u) = 50u;
    } else if (k == 1) {
      /* Owner running (mode=3) bypasses cooldown (500 >= 200) & halves radius (6 -> 3, nSpan=6 div path) */
      U32(STAGE_UNIT1 + 0x10u) = 3u;
      U32(pAiParam + 0x14u) = 500u;
    } else if (k == 2) {
      /* Force follow order 0x13 bypasses cooldown -> cast skill 292 mode 9 */
      U32(STAGE_UDATA0 + 0x54u) = 0x13u;
      U32(pAiParam + 0x14u) = 500u;
    } else {
      /* Cooldown active, standing owner, no force follow -> AI_Stall(25) */
      U32(pAiParam + 0x14u) = 500u;
    }
    emit_monai_call(0x6FCC5350u, "AI_TickSummonedFollowTeleportSkill292_6FCC5350_113c", k,
                    "summon_tp292", pAiParam, STAGE_UNIT1, 6u, 0u, pMonTxt, 0u);
  }

  /* [A26] 0x6FCC66E0 MONAI_SiegeRunnerThink_6FCC66E0_113c (967B) [BUG-2 TARGET] */
  for (int k = 0; k < 4; k++) {
    stage_monai_d3_base(110u, 0u, 11601u + (uint32_t)k, 5020u, 5020u, 0xD31A0001u + (uint32_t)k * 31u,
                        5026u, 5020u, 11651u + (uint32_t)k, 0xD31A1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    uint32_t pTgt = STAGE_UNIT1, bMelee = 0u, nDist = 8u;
    if (k == 0) {
      /* Subparty prepend (+0xD0=0x0B -> heap alloc 16B & +0xD0=8) + melee mode 4 (BUG-2) + timer aip1 */
      U32(STAGE_UNIT0 + 0xD0u) = 0x0Bu;
      bMelee = 1u; nDist = 1u;
      set_aip(pMonTxt, 1, 12);
    } else if (k == 1) {
      /* Close target sprint mode 0x0F (vel 0x64) */
      set_aip(pMonTxt, 2, 100);
      set_aip(pMonTxt, 3, 20);
    } else if (k == 2) {
      /* No target, walkable wide room covering ux-40 -> west fallback walk */
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 110u, 4960u, 4960u, 96u, 96u, 0u);
      pTgt = 0u;
    } else {
      /* No target, blocked room -> all 3 fallback approaches fail -> 6 RNG steps + AI_Stall(15) */
      stage_room_with_coll_rect(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 110u, 4980u, 4980u, 64u, 64u, 0x0C01u);
      pTgt = 0u;
    }
    emit_monai_call(0x6FCC66E0u, "MONAI_SiegeRunnerThink_6FCC66E0_113c", k,
                    "siege_runner", pAiParam, pTgt, nDist, bMelee, pMonTxt, 0u);
  }

  /* [A27] 0x6FCC7A10 MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c (517B) */
  for (int k = 0; k < 4; k++) {
    uint32_t seedLo = (k == 0)
        ? find_seed_mod100(0xD31B0000u, 0x29Au, 0u, 60u)
        : (k == 1)
            ? find_seed_2rolls(0xD31B0100u, 0x29Au, 70u, 99u, 0u, 8u)
            : (k == 2)
                ? find_seed_2rolls(0xD31B0200u, 0x29Au, 70u, 99u, 15u, 99u)
                : 0xD31B0301u;
    stage_monai_d3_base(111u, 434u, 11701u + (uint32_t)k, 5004u, 5004u, seedLo,
                        5014u, 5004u, 11751u + (uint32_t)k, 0xD31B1000u + (uint32_t)k,
                        &pAiParam, &pMonTxt);
    stage_quest_node(0x20u, 1u, 1u);
    /* Register barbarian soldier guid in Act5Q2 prison group 0 (+0xB0) */
    U32(STAGE_QUESTEX0 + 0xB0u) = 11701u + (uint32_t)k;
    if (k < 3) {
      /* Stage spawned prison portal object at (5014, 5004) (dist=10 >= 4) */
      stage_unit_common(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                        2u, 60u, 11790u + (uint32_t)k, 0u, 5014u, 5004u, 0xD31B2000u + (uint32_t)k);
      insert_server_unit(STAGE_GAME, STAGE_UNIT2);
      U8(STAGE_QUESTEX0 + 0xF8u)  = 1u;
      U32(STAGE_QUESTEX0 + 0xECu) = 11790u + (uint32_t)k;
    } else {
      /* No prison spawned -> finds nearby player via AI_FindNearestPlayerTarget + promotes state 5 + sends 0x5D & 0x8A + stall 25 */
      U8(STAGE_QUESTEX0 + 0xF8u) = 0u;
      U32(STAGE_QUESTEX0 + 0x80u) = 1u;
      link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT, 11754u);
      stage_client_pkt_pool(STAGE_CLIENT);
      uint32_t pQBuf = (uint32_t)(uintptr_t)bump_alloc(0x100u);
      uint32_t pQRec = (uint32_t)(uintptr_t)bump_alloc(0x10u);
      U32(pQRec + 0x00u) = pQBuf;
      U32(pQRec + 0x04u) = 0x60u;
      U32(STAGE_UDATA1 + 0x10u) = pQRec;
      uint32_t ppClients = (uint32_t)(uintptr_t)bump_alloc(8u);
      U32(ppClients) = STAGE_CLIENT;
      U32(STAGE_ROOM0 + 0x48u) = ppClients;
      U32(STAGE_ROOM0 + 0x78u) = 1u;
    }
    emit_monai_call(0x6FCC7A10u, "MONAI_RescuedBarbarianSoldierThink_6FCC7A10_113c", k,
                    "rescued_barb", pAiParam, STAGE_UNIT1, 10u, 0u, pMonTxt, 434u);
  }
}

/* =========================================================================
 * GROUP B — 8 Un-Deepened Items / Cube / Trade Functions
 * ========================================================================= */
static void emit_group_b_items_8(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  /* [B01] 0x6FC335E0 ITEMS_AddStaffModSkillsByTier_6FC335E0_113c (517B)
   * eax=nItemLevel, ebx=pItem, stack=[nBaseSkillId], ret 4, void */
  for (int k = 0; k < 4; k++) {
    static const uint32_t kSeeds[4] = { 0x1005u, 0x1006u, 0x10C3u, 0x100Du };
    static const uint32_t kIlvls[4] = { 30u, 15u, 19u, 8u };
    static const int32_t  kBaseSk[4] = { 66, 36, 96, 66 };
    uint32_t itemCls = (k == 1) ? g_item_sst : (k == 2) ? g_item_scp : g_item_wnd;
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                    itemCls, 12101u + (uint32_t)k, 2u, kIlvls[k], 100u, kSeeds[k]);
    if (k == 3) {
      /* Pre-attach 0x40 statlist so 0x6FC335E0 reuses it without allocating on heap! */
      void *pSl = fn_AllocStatList(NULL, 0x40u, 0u, 4, (int32_t)(12101u + (uint32_t)k));
      fn_MergeStatLists((void *)(uintptr_t)STAGE_UNIT0, pSl, 1);
    }
    c = make_call();
    c.eax = kIlvls[k]; c.ebx = STAGE_UNIT0;
    c.nargs = 1; c.args[0] = (uint32_t)kBaseSk[k]; c.calleePop = 4u;
    ts[0] = (int64_t)kIlvls[k]; ts[1] = STAGE_UNIT0; ts[2] = kBaseSk[k];
    snprintf(lbl, sizeof(lbl), "staffmod_tier_d%d", k);
    run_and_emit(0x6FC335E0u, "ITEMS_AddStaffModSkillsByTier_6FC335E0_113c", k, lbl, &c, ts, 3, 0u, 0);
  }

  /* [B02] 0x6FC337F0 ITEMS_ApplyLowQualityItemMods_6FC337F0_113c (569B)
   * edi=pItem, 0 stack args, ret, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t cls = (k == 0) ? g_item_jav : (k == 1) ? g_item_ssd : (k == 2) ? g_item_sbw : g_item_cap;
    stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                    cls, 12201u + (uint32_t)k, 1u, 15u, 100u, 0xD3220001u + (uint32_t)k);
    if (k == 0) {
      /* Throwing javelin: low dur=2->1 clamp, throw min/max 0x9f/0xa0 + weapon stats */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x48, 2, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x49, 2, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x15, 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x16, 16, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x17, 6, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x18, 14, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x9F, 16, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0xA0, 8, 0);
    } else if (k == 1) {
      /* Weapon damage floor clamps */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x48, 18, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x49, 18, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x15, 1, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x16, 2, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x17, 0, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x18, 1, 0);
    } else if (k == 2) {
      /* Non-durability bow ('sbw ', nodur=1) */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x15, 6, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x16, 12, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x17, 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x18, 20, 0);
    } else {
      /* Armor AC=1 floor clamp + durability /3 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x48, 12, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x49, 12, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x1F, 1, 0);
    }
    c = make_call();
    c.edi = STAGE_UNIT0; c.calleePop = 0u;
    ts[0] = STAGE_UNIT0;
    snprintf(lbl, sizeof(lbl), "lowqual_mod_d%d", k);
    run_and_emit(0x6FC337F0u, "ITEMS_ApplyLowQualityItemMods_6FC337F0_113c", k, lbl, &c, ts, 1, 0xFFFFFFFFu, 0);
  }

  /* [B03] 0x6FC348A0 ITEMS_RollAutoMagicAffixId_6FC348A0_113c (585B)
   * stdcall [pItem, bAllowMagicOnly, bForceRoll, bApplyProps, bIsPrefix, nForcedIndex], ret 0x18, u16 */
  {
    uint32_t d1AffixRet = 0u;
    uint32_t pMagicTbls = U32(D2COM_PREF_BASE + 0x99E1Cu + g_com_rebase);
    /* DATATBLS_GetMagicAffixDataTables returns pDataTables + 0xD24 (pBase=+0x04, pSuf=+0x08, pPre=+0x0C) */
    uint32_t pMBase = U32(pMagicTbls + 0xD28u);
    uint32_t pMPre  = U32(pMagicTbls + 0xD30u);
    uint32_t preStartIdx = (pMPre >= pMBase) ? ((pMPre - pMBase) / 0x90u) : 0u;
    for (int k = 0; k < 4; k++) {
      reset_case();
      stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
      uint32_t cls = (k == 1 || k == 3) ? g_item_ssd : g_item_rin;
      uint32_t ilvl = (k == 0) ? 30u : (k == 1) ? 99u : (k == 2) ? 40u : 85u;
      uint32_t seedLo = (k == 0) ? 0x1000u : (0xD3230001u + (uint32_t)k * 0x1357u);
      stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                      cls, 12301u + (uint32_t)k, 4u, ilvl, 100u, seedLo);
      uint32_t bAllowMagicOnly = (k == 1 || k == 3) ? 0u : 1u;
      uint32_t bForceRoll      = (k == 0) ? 0u : 1u;
      uint32_t bApplyProps     = (k == 1 || k == 3) ? 1u : 0u;
      uint32_t bIsPrefix       = (k == 2) ? 0u : 1u;
      uint32_t nForcedIdx      = (k == 2) ? 9999u : (k == 3 && d1AffixRet > preStartIdx ? (d1AffixRet - preStartIdx) : 0u);
      c = make_call();
      c.nargs = 6;
      c.args[0] = STAGE_UNIT0; c.args[1] = bAllowMagicOnly; c.args[2] = bForceRoll;
      c.args[3] = bApplyProps; c.args[4] = bIsPrefix; c.args[5] = nForcedIdx;
      c.calleePop = 0x18u;
      ts[0] = STAGE_UNIT0; ts[1] = bAllowMagicOnly; ts[2] = bForceRoll;
      ts[3] = bApplyProps; ts[4] = bIsPrefix; ts[5] = nForcedIdx;
      snprintf(lbl, sizeof(lbl), "roll_automagic_d%d", k);
      run_and_emit(0x6FC348A0u, "ITEMS_RollAutoMagicAffixId_6FC348A0_113c", k, lbl, &c, ts, 6, 0xFFFFu, 0);
      if (k == 1) d1AffixRet = g_thunk_out_eax & 0xFFFFu;
    }
  }

  /* [B04] 0x6FC34BF0 ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c (810B)
   * esi=pItem, stack=[pItemDrop], ret 4, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t cls  = (k == 0) ? g_item_key : (k == 1) ? g_item_rin : (k == 2) ? g_item_wnd : g_item_qui;
    uint32_t ilvl = (k == 0) ? 30u : (k == 1) ? 40u : (k == 2) ? 75u : 35u;
    uint16_t fmt  = (k == 1) ? 0u : 100u; /* k=1 Classic wFormat=0 branch */
    stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                    cls, 12401u + (uint32_t)k, 8u, ilvl, fmt, 0xD3240001u + (uint32_t)k * 0x2469u);
    U32(STAGE_SCRATCH + 0x0Cu) = ilvl;
    c = make_call();
    c.esi = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "crafted_affix_d%d", k);
    run_and_emit(0x6FC34BF0u, "ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c", k, lbl, &c, ts, 2, 0xFFFFFFFFu, 0);
  }

  /* [B05] 0x6FC34F20 ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c (798B)
   * esi=pItem, stack=[pItemDrop], ret 4, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t cls  = (k == 0) ? g_item_jew : (k == 1) ? g_item_rin : (k == 2) ? g_item_key : g_item_wnd;
    uint32_t ilvl = (k == 0) ? 60u : (k == 1) ? 45u : (k == 2) ? 30u : 70u;
    uint16_t fmt  = (k == 1) ? 0u : 100u; /* k=0 Jewel 0x3A, k=1 Classic, k=2 ret 0, k=3 staffmod wand */
    stage_item_unit(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                    cls, 12501u + (uint32_t)k, 6u, ilvl, fmt, 0xD3250001u + (uint32_t)k * 0x357Bu);
    U32(STAGE_SCRATCH + 0x0Cu) = ilvl;
    c = make_call();
    c.esi = STAGE_UNIT0; c.nargs = 1; c.args[0] = STAGE_SCRATCH; c.calleePop = 4u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_SCRATCH;
    snprintf(lbl, sizeof(lbl), "rare_affix_d%d", k);
    run_and_emit(0x6FC34F20u, "ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c", k, lbl, &c, ts, 2, 0xFFFFFFFFu, 0);
  }

  /* [B06] 0x6FC74810 ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c (514B)
   * eax=pBitstream, ecx=pGame, stack=[pOwnerUnit, nSaveVersion, nMaxBufferSize, bIsMercOrDirect, pOutBytesRead], ret 0x14, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 1u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                      0u, 1u, 12601u + (uint32_t)k, 1u, 5006u, 5006u, 0xD3260001u + (uint32_t)k);
    if (k != 2) {
      stage_player_inv(STAGE_UNIT0);
    }
    if (k == 0) {
      link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 12601u);
    }
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);

    uint32_t pStream   = STAGE_SCRATCH;
    uint32_t pOutBytes = (k == 3) ? 0u : (STAGE_SCRATCH + 0x380u);
    if (pOutBytes != 0u) U32(pOutBytes) = 0xCCCCCCCCu;
    uint32_t maxBufSz = 0u;
    uint32_t bMerc    = (k == 0) ? 0u : 1u;

    if (k == 0 || k == 2) {
      /* 1 real ring in grid (0,0): k=0 tests bIsMercOrDirect=0 client sync; k=2 tests no-inv placement error -> SUNIT_FreeUnit */
      stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      g_item_rin, 12650u + (uint32_t)k, 2u, 10u, 100u, 0xD3261001u + (uint32_t)k);
      U32(STAGE_UNIT1 + 0x10u) = 0u; /* ITEMMODE_STORED */
      U8(STAGE_UDATA1 + 0x45u) = 0u; /* nInvPage = 0 (grid) */
      U16(pStream + 0x00u) = 0x4D4Au;
      U16(pStream + 0x02u) = 1u;
      int32_t nSer = fn_SerializeItemToBuf((void *)(uintptr_t)STAGE_UNIT1, (void *)(uintptr_t)(pStream + 4u), 0x200, 1, 1, 0);
      maxBufSz = 4u + (uint32_t)nSer;
      /* Clear STAGE_UNIT1 scratch item after serializing so it is not left dangling */
      memset((void *)(uintptr_t)STAGE_UNIT1, 0, 0x400u);
    } else if (k == 1) {
      /* 2-item JM stream (ring at (0,0) + key at (1,0)) -> 2x outer loop */
      stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      g_item_rin, 12661u, 2u, 10u, 100u, 0xD3261101u);
      U32(STAGE_UNIT1 + 0x10u) = 0u; U8(STAGE_UDATA1 + 0x45u) = 0u;
      S32(STAGE_PATH1 + 0x0Cu) = 0; S32(STAGE_PATH1 + 0x10u) = 0;
      int32_t n1 = fn_SerializeItemToBuf((void *)(uintptr_t)STAGE_UNIT1, (void *)(uintptr_t)(pStream + 4u), 0x180, 1, 1, 0);

      stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                      g_item_key, 12662u, 2u, 10u, 100u, 0xD3261102u);
      U32(STAGE_UNIT2 + 0x10u) = 0u; U8(STAGE_UDATA2 + 0x45u) = 0u;
      S32(STAGE_PATH2 + 0x0Cu) = 1; S32(STAGE_PATH2 + 0x10u) = 0;
      int32_t n2 = fn_SerializeItemToBuf((void *)(uintptr_t)STAGE_UNIT2, (void *)(uintptr_t)(pStream + 4u + (uint32_t)n1), 0x180, 1, 1, 0);

      U16(pStream + 0x00u) = 0x4D4Au;
      U16(pStream + 0x02u) = 2u;
      maxBufSz = 4u + (uint32_t)n1 + (uint32_t)n2;
      memset((void *)(uintptr_t)STAGE_UNIT1, 0, 0x400u);
      memset((void *)(uintptr_t)STAGE_UNIT2, 0, 0x400u);
    } else {
      /* Equipped sword (mode=1, bodyLoc=4) with pOutBytesRead = NULL (0) */
      stage_item_unit(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                      g_item_ssd, 12671u, 2u, 12u, 100u, 0xD3261301u);
      U32(STAGE_UNIT1 + 0x10u) = 1u; /* ITEMMODE_EQUIPPED */
      U8(STAGE_UDATA1 + 0x44u) = 4u; /* bodyLoc = 4 */
      U8(STAGE_UDATA1 + 0x45u) = 0xFFu;
      U16(pStream + 0x00u) = 0x4D4Au;
      U16(pStream + 0x02u) = 1u;
      int32_t nSer = fn_SerializeItemToBuf((void *)(uintptr_t)STAGE_UNIT1, (void *)(uintptr_t)(pStream + 4u), 0x200, 1, 1, 0);
      maxBufSz = 4u + (uint32_t)nSer;
      memset((void *)(uintptr_t)STAGE_UNIT1, 0, 0x400u);
    }

    c = make_call();
    c.eax = pStream; c.ecx = STAGE_GAME;
    c.nargs = 5;
    c.args[0] = STAGE_UNIT0; c.args[1] = 0x60u; c.args[2] = maxBufSz;
    c.args[3] = bMerc; c.args[4] = pOutBytes;
    c.calleePop = 0x14u;
    ts[0] = pStream; ts[1] = STAGE_GAME; ts[2] = STAGE_UNIT0;
    ts[3] = 0x60; ts[4] = (int64_t)maxBufSz; ts[5] = (int64_t)bMerc; ts[6] = (int64_t)pOutBytes;
    snprintf(lbl, sizeof(lbl), "deserialize_jm_d%d", k);
    run_and_emit(0x6FC74810u, "ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c", k, lbl, &c, ts, 7, 0xFFFFFFFFu, 0);
  }

  /* [B07] 0x6FC90D90 PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c (530B)
   * eax=pPlayer1, edi=pPlayer2, stack=[pGame], ret 4, void; uses GetTickCount */
  for (int k = 0; k < 4; k++) {
    reset_case();
    uint32_t lvl0 = (k == 3) ? 40u : 1u; /* Act 2 town (40) on k=3 */
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, lvl0);
    uint32_t p2Room = STAGE_ROOM0;
    if (k == 2) {
      /* Non-town room (level 2 Blood Moor) for p2 -> resets both players (-1, 6, 0) */
      stage_room_with_coll(STAGE_ROOM1, STAGE_ROOMEX1, STAGE_LEVEL1, 2u);
      p2Room = STAGE_ROOM1;
    }
    uint32_t id1 = (k == 3) ? 11u : 1u;
    uint32_t id2 = (k == 3) ? 12u : 2u;
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0, 0u, 1u, id1, 1u, 5006u, 5006u, 0xD3270001u + (uint32_t)k);
    stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, p2Room, 0u, 2u, id2, 1u, 5007u, 5006u, 0xD3271001u + (uint32_t)k);
    stage_player_inv(STAGE_UNIT0);
    stage_player_inv(STAGE_UNIT1);
    strcpy((char *)(uintptr_t)STAGE_UDATA0, "HeroAlpha");
    strcpy((char *)(uintptr_t)STAGE_UDATA1, "HeroBeta");
    link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, id1);
    stage_client_pkt_pool(STAGE_CLIENT1);
    link_player_client(STAGE_UNIT1, STAGE_UDATA1, STAGE_CLIENT1, id2);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    insert_server_unit(STAGE_GAME, STAGE_UNIT1);

    uint32_t tick = (k == 3) ? 12000u : 6000u;
    g_fake_tick_count = tick;
    if (k == 0) {
      /* p2 trade cooldown active (6000 - 3000 < 5000) -> 0x5A type 9 with p2 name */
      U32(STAGE_UDATA1 + 0x58u) = 3000u;
    } else if (k == 1) {
      /* p1 trade cooldown active (6000 - 4000 < 5000) -> 0x5A type 9 with NULL name */
      U32(STAGE_UDATA0 + 0x58u) = 4000u;
    } else if (k == 2) {
      /* Non-town p2 -> resets [+0x64]=-1, [+0x68]=6, [+0x6c]=0 on both players */
      U32(STAGE_UNIT0 + 0x64u) = 99u; U32(STAGE_UNIT0 + 0x68u) = 2u;
      U32(STAGE_UNIT1 + 0x64u) = 99u; U32(STAGE_UNIT1 + 0x68u) = 2u;
    }
    c = make_call();
    c.eax = STAGE_UNIT0; c.edi = STAGE_UNIT1;
    c.nargs = 1; c.args[0] = STAGE_GAME; c.calleePop = 4u;
    ts[0] = STAGE_UNIT0; ts[1] = STAGE_UNIT1; ts[2] = STAGE_GAME; ts[3] = (int64_t)tick;
    snprintf(lbl, sizeof(lbl), "try_init_trade_d%d", k);
    run_and_emit(0x6FC90D90u, "PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c", k, lbl, &c, ts, 4, 0u, 0);
  }

  /* [B08] 0x6FCCEA40 ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c (891B)
   * ecx=pGame, edx=pUnit, stack=[pItem, 0, 0, 0, 0], ret 0x14, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    U32(STAGE_GAME + 0xA8u) = 100u;
    if (k == 2) {
      /* Monster/Mercenary (type=1) drinking mp4 (stat 0x1A << 8) with pre-staged type=3 regen event */
      stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                         0u, 12802u, 1u, 5000u, 5000u, 0xD3280002u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, 80 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 9, 100 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 8, 20 << 8, 0);
      /* Link a type=3 event node from timer pool onto STAGE_UNIT0 + 0xDC */
      uint32_t pEv = (uint32_t)(uintptr_t)bump_alloc(0x30u);
      U8(pEv + 0x00u)  = 3u; /* EVENT_REGEN */
      U32(pEv + 0x04u) = 105u;
      U32(pEv + 0x08u) = STAGE_UNIT0;
      U32(STAGE_UNIT0 + 0xDCu) = pEv;
    } else {
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 1u, 12801u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3280001u + (uint32_t)k);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 200 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, (k == 3 ? (10 << 8) : (100 << 8)), 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 9, 100 << 8, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 8, (k == 3 ? (5 << 8) : (50 << 8)), 0);
      if (k == 1) {
        /* Pre-stage active Thawing state 179 statlist (expireFrame=200 > 100) for rate-blend stacking! */
        uint32_t pSl = stage_statlist_state(STAGE_UNIT0, 2u, 179, 200u, 0u, 0u);
        fn_SetStatIfValid((void *)(uintptr_t)pSl, 43, 50, 0u);
        fn_SetStatIfValid((void *)(uintptr_t)pSl, 44, 10, 0u);
      } else if (k == 3) {
        link_player_client(STAGE_UNIT0, STAGE_UDATA0, STAGE_CLIENT, 12804u);
        fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 0x160, 0, 0);
      }
    }
    uint32_t potCls = (k == 0) ? g_item_yps : (k == 1) ? g_item_wms : (k == 2) ? g_item_mp4 : g_item_rvl;
    stage_item_unit(STAGE_UNIT2, STAGE_UDATA2, STAGE_PATH2, STAGE_ROOM0,
                    potCls, 12851u + (uint32_t)k, 2u, 10u, 100u, 0xD3281001u + (uint32_t)k);
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 5; c.args[0] = STAGE_UNIT2; c.args[1] = 0u; c.args[2] = 0u; c.args[3] = 0u; c.args[4] = 0u;
    c.calleePop = 0x14u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = STAGE_UNIT2; ts[3] = 0; ts[4] = 0; ts[5] = 0; ts[6] = 0;
    snprintf(lbl, sizeof(lbl), "use_potion_d%d", k);
    run_and_emit(0x6FCCEA40u, "ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c", k, lbl, &c, ts, 7, 0xFFFFFFFFu, 0);
  }
}

/* =========================================================================
 * GROUP C — 6 Un-Deepened Skills Functions
 * ========================================================================= */
static void emit_group_c_skills_6(void) {
  X86CallSpec c;
  int64_t ts[8];
  char lbl[64];

  /* [C01] 0x6FC61FB0 SKILLS_AbsorbDamageByManaShield_6FC61FB0_113c (625B)
   * stdcall [pDefender, pAttacker, pDmg, nSkillId, nSkillLevel], ret 0x14, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                      0u, 1u, 13101u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3310001u + (uint32_t)k);
    uint32_t atkArg = 0u;
    if (k != 3) {
      uint32_t atkType = (k == 2) ? 0u : 1u; /* k=1 monster (bAllowElem=1), k=2 player (bAllowElem=0) */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        atkType, 1u, 13151u + (uint32_t)k, 1u, 5002u, 5000u, 0xD3311001u + (uint32_t)k);
      atkArg = STAGE_UNIT1;
    }
    uint32_t skLvl = (k == 3) ? 15u : 5u;
    int32_t curMana = (k == 0) ? 0x400 : 0x20000;
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 9, 0x20000, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 8, curMana, 0);
    stage_statlist_state(STAGE_UNIT0, 2u, 30, 500u, 58u, skLvl);
    if (k == 3) {
      /* Attach Telekinesis (43) level 20 synergy for 0.75 ratio, with NULL attacker */
      attach_skill(STAGE_UNIT0, 43, 20, 0);
    }
    uint32_t pDmg = STAGE_SCRATCH + 0x200u;
    if (k == 0) {
      /* Low mana + large phys -> mana depletion shatters Energy Shield */
      stage_dmg_struct(pDmg, 1u, 1u, 0x10000, 0, 0, 0);
    } else if (k == 1 || k == 2) {
      /* Multi-elemental + isElem=1 slots (+0x38/+0x3C/+0x40) */
      stage_dmg_struct(pDmg, 1u, 1u, 0x1000, 0x1000, 0x1000, 0x1000);
      S32(pDmg + 0x20u) = 0x1000;
      S32(pDmg + 0x38u) = 0x800;
      S32(pDmg + 0x3Cu) = 0x800;
      S32(pDmg + 0x40u) = 0x800;
    } else {
      stage_dmg_struct(pDmg, 1u, 1u, 0x4000, 0x2000, 0, 0);
    }
    c = make_call();
    c.nargs = 5;
    c.args[0] = STAGE_UNIT0; c.args[1] = atkArg; c.args[2] = pDmg; c.args[3] = 58u; c.args[4] = skLvl;
    c.calleePop = 0x14u;
    ts[0] = STAGE_UNIT0; ts[1] = atkArg; ts[2] = pDmg; ts[3] = 58; ts[4] = (int64_t)skLvl;
    snprintf(lbl, sizeof(lbl), "mana_shield_d%d", k);
    run_and_emit(0x6FC61FB0u, "SKILLS_AbsorbDamageByManaShield_6FC61FB0_113c", k, lbl, &c, ts, 5, 0xFFFFFFFFu, 0);
  }

  /* [C02] 0x6FC6D040 SKILLS_SrvDo_ChargedStrikeBolts_6FC6D040_113c (545B)
   * ecx=pGame, edx=pUnit, stack=[nSkillId, nSkillLevel], ret 8, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                      0u, 0u, 13201u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3320001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    if (k == 0 || k == 3) {
      uint16_t tx = (k == 0) ? 5003u : 5001u;
      uint16_t ty = (k == 0) ? 5002u : 5000u;
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                         0u, 13251u + (uint32_t)k, 1u, tx, ty, 0xD3321001u + (uint32_t)k);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    } else if (k == 1) {
      /* Static object target (type=2) -> hits both static-unit coordinate branches */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        2u, 5u, 13252u, 0u, 5002u, 5003u, 0xD3321002u);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
    } else {
      /* Self-target (pTarget == pUnit) -> returns 0 with flag 0x40 set */
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT0);
    }
    int32_t skId  = (k == 3) ? 0 : 24;
    int32_t skLvl = (k == 0) ? 10 : 3;
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl; c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "charged_strike_d%d", k);
    run_and_emit(0x6FC6D040u, "SKILLS_SrvDo_ChargedStrikeBolts_6FC6D040_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [C03] 0x6FC6F090 SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c (732B)
   * ecx=pGame, edx=_nEvent, stack=[pUnit, pTarget, pDmg, nSkillId, nLevel], ret 0x14, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t u0Type = (k == 1) ? 0u : 1u;
    uint32_t u1Type = (k == 2) ? 1u : 0u;
    uint32_t u1Cls  = (k == 2) ? 0x122u : 0u; /* k=2 Blood Golem 0x122 (290) life-share + icon 0x97! */
    if (u0Type == 1u) {
      stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                         1u, 13301u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3330001u + (uint32_t)k);
    } else {
      stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                        0u, 0u, 13301u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3330001u + (uint32_t)k);
    }
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 7, 0x10000, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 6, (k == 2 ? 0x4000 : 0x10000), 0);

    if (u1Type == 1u) {
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                         u1Cls, 13351u + (uint32_t)k, 1u, 5002u, 5000u, 0xD3331001u + (uint32_t)k);
    } else {
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 0u, 13351u + (uint32_t)k, 1u, 5002u, 5000u, 0xD3331001u + (uint32_t)k);
    }
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 7, 0x10000, 0);
    fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 6, 0x10000, 0);

    int32_t skLvl = (k == 0) ? 5 : (k == 1) ? 4 : (k == 2) ? 3 : -3; /* k=3 negative level clamp to 1 */
    stage_statlist_state(STAGE_UNIT0, 2u, 55, 500u, 76u, (uint32_t)(skLvl > 0 ? skLvl : 1));
    uint32_t pDmg = STAGE_SCRATCH + 0x200u;
    stage_dmg_struct(pDmg, 1u, 1u, (k == 0 ? 0x1000 : 0x2000), 0, 0, 0);

    c = make_call();
    c.ecx = STAGE_GAME; c.edx = 0u;
    c.nargs = 5;
    c.args[0] = STAGE_UNIT0; c.args[1] = STAGE_UNIT1; c.args[2] = pDmg;
    c.args[3] = 76u; c.args[4] = (uint32_t)skLvl;
    c.calleePop = 0x14u;
    ts[0] = STAGE_GAME; ts[1] = 0; ts[2] = STAGE_UNIT0; ts[3] = STAGE_UNIT1;
    ts[4] = pDmg; ts[5] = 76; ts[6] = skLvl;
    snprintf(lbl, sizeof(lbl), "iron_maiden_d%d", k);
    run_and_emit(0x6FC6F090u, "SKILLS_IronMaidenThornsReflectDamage_6FC6F090_113c", k, lbl, &c, ts, 7, 0xFFFFFFFFu, 0);
  }

  /* [C04] 0x6FCD4DE0 SKILLS_DoTeethOrMultipleShotFan_6FCD4DE0_113c (519B)
   * ecx=pGame, edx=pUnit, stack=[nSkillId, nSkillLevel], ret 8, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_unit_common(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                      0u, 2u, 13401u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3340001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    int32_t skId = 67, skLvl = 1;
    if (k == 0) {
      /* dx==0 && dy==0 -> sets flag 0x40, returns 0 */
      U16(STAGE_PATH0 + 0x10u) = 5000u;
      U16(STAGE_PATH0 + 0x12u) = 5000u;
    } else if (k == 1) {
      /* Multiple Shot (12) lvl 5 aiming NW (-8, -6) */
      skId = 12; skLvl = 5;
      U16(STAGE_PATH0 + 0x10u) = 4992u;
      U16(STAGE_PATH0 + 0x12u) = 4994u;
    } else if (k == 2) {
      /* Teeth (67) lvl 6 aiming SE (+12, +9) */
      skId = 67; skLvl = 6;
      U16(STAGE_PATH0 + 0x10u) = 5012u;
      U16(STAGE_PATH0 + 0x12u) = 5009u;
    } else {
      /* Teeth (67) lvl 4 aiming SW (-9, +6) via target unit on path */
      skId = 67; skLvl = 4;
      stage_monster_full(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                         0u, 13453u, 1u, 4991u, 5006u, 0xD3341003u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
    }
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl; c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "teeth_multishot_d%d", k);
    run_and_emit(0x6FCD4DE0u, "SKILLS_DoTeethOrMultipleShotFan_6FCD4DE0_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [C05] 0x6FCD60C0 SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c (703B)
   * ecx=pGame, edx=pUnit, stack=[nSkillId, nLevel], ret 8, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    uint32_t cls = (k == 1 || k == 2) ? 78u : 1u; /* 78 = 0x4E Sand Leaper */
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       cls, 13501u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3350001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    if (k == 0) {
      /* Airborne launch (flags & 0x80) -> param0C=0x101, clears coll, pathType=9, velocity + PATH_Compute */
      stage_used_skill(STAGE_UNIT0, 0u, 1u, 0x80u, 5006u, 5004u, 0u, 0u);
    } else if (k == 1) {
      /* Sand Leaper (0x4E) arrived + valid pTarget -> rebound leap (4996, 4998), pathType 8, dist 5 */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 1u, 501u, 1u, 5002u, 5001u, 0xD3351001u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      stage_used_skill(STAGE_UNIT0, 0u, 1u, 0x100u, 5000u, 5000u, 0u, 501u);
    } else if (k == 2) {
      /* Sand Leaper (0x4E) NOT arrived -> sets seqFrame=8, bumps +0x48 by 0x100 */
      stage_used_skill(STAGE_UNIT0, 0u, 1u, 0x100u, 5006u, 5006u, 0u, 0u);
    } else {
      /* byte[+0x4E]==2 + valid pTarget + queued EVENT_ANIMEND (type=1) node -> frees event & ExecuteEvents */
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 1u, 502u, 1u, 5001u, 5000u, 0xD3351003u);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      stage_used_skill(STAGE_UNIT0, 0u, 1u, 0u, 0u, 0u, 0u, 502u);
      U8(STAGE_UNIT0 + 0x4Eu) = 2u;
      uint32_t pEv = (uint32_t)(uintptr_t)bump_alloc(0x30u);
      U8(pEv + 0x00u)  = 1u; /* EVENT_ANIMEND */
      U32(pEv + 0x04u) = 260u;
      U32(pEv + 0x08u) = STAGE_UNIT0;
      U32(STAGE_UNIT0 + 0xDCu) = pEv;
    }
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = 0u; c.args[1] = 1u; c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = 0; ts[3] = 1;
    snprintf(lbl, sizeof(lbl), "mon_leap_d%d", k);
    run_and_emit(0x6FCD60C0u, "SKILLS_SrvDo_MonsterLeapStep_6FCD60C0_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
  }

  /* [C06] 0x6FCD6380 SKILLS_DoChargeOrSmiteKnockbackStart_6FCD6380_113c (594B)
   * ecx=pGame, edx=pUnit, stack=[nSkillId, nSkillLevel], ret 8, u32 */
  for (int k = 0; k < 4; k++) {
    reset_case();
    stage_timer_queue();
    stage_room_with_coll(STAGE_ROOM0, STAGE_ROOMEX0, STAGE_LEVEL0, 2u);
    stage_monster_full(STAGE_UNIT0, STAGE_UDATA0, STAGE_PATH0, STAGE_ROOM0,
                       1u, 13601u + (uint32_t)k, 1u, 5000u, 5000u, 0xD3360001u + (uint32_t)k);
    insert_server_unit(STAGE_GAME, STAGE_UNIT0);
    int32_t skId = 107, skLvl = 5;
    if (k == 0) {
      /* pTarget != 0 melee HIT + SUNITDMG_AllocCombat + param1..4/0x80 */
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 20, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 19, 5000, 0);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 1u, 601u, 1u, 5002u, 5001u, 0xD3361000u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 1, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 31, 1, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      stage_used_skill(STAGE_UNIT0, 107u, 5u, 0u, 0u, 0u, 0u, 0u);
    } else if (k == 1) {
      /* pTarget != 0 high-DEF target MISS contrast with elemental skill 38 */
      skId = 38; skLvl = 3;
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 12, 1, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT0, 19, 1, 0);
      stage_unit_common(STAGE_UNIT1, STAGE_UDATA1, STAGE_PATH1, STAGE_ROOM0,
                        0u, 1u, 602u, 1u, 5001u, 5002u, 0xD3361001u);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 12, 99, 0);
      fn_SetUnitStat((void *)(uintptr_t)STAGE_UNIT1, 31, 50000, 0);
      insert_server_unit(STAGE_GAME, STAGE_UNIT1);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT1);
      stage_used_skill(STAGE_UNIT0, 38u, 3u, 0u, 0u, 0u, 0u, 0u);
    } else if (k == 2) {
      /* STATE_FREEZE (1) active -> returns 0 immediately */
      skId = 294; skLvl = 2;
      stage_used_skill(STAGE_UNIT0, 294u, 2u, 0u, 0u, 0u, 0u, 0u);
      fn_ToggleGfxState((void *)(uintptr_t)STAGE_UNIT0, 1, 1);
    } else {
      /* Self-target (pTarget == pUnit) -> clears pTarget, sets param4=-1, falls back to path dest (5003,5005) */
      skId = 38; skLvl = 2;
      stage_used_skill(STAGE_UNIT0, 38u, 2u, 0u, 0u, 0u, 0u, 0u);
      fn_PathSetTargetUnit((void *)(uintptr_t)STAGE_PATH0, (void *)(uintptr_t)STAGE_UNIT0);
      U16(STAGE_PATH0 + 0x10u) = 5003u;
      U16(STAGE_PATH0 + 0x12u) = 5005u;
    }
    c = make_call();
    c.ecx = STAGE_GAME; c.edx = STAGE_UNIT0;
    c.nargs = 2; c.args[0] = (uint32_t)skId; c.args[1] = (uint32_t)skLvl; c.calleePop = 8u;
    ts[0] = STAGE_GAME; ts[1] = STAGE_UNIT0; ts[2] = skId; ts[3] = skLvl;
    snprintf(lbl, sizeof(lbl), "charge_kb_d%d", k);
    run_and_emit(0x6FCD6380u, "SKILLS_DoChargeOrSmiteKnockbackStart_6FCD6380_113c", k, lbl, &c, ts, 4, 0xFFFFFFFFu, 0);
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
    fprintf(stderr, "[k6-depth3] VirtualAlloc failed (%p %p %p)\n", pTbls, pStage, pHeap);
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
    fprintf(stderr, "[k6-depth3] LoadLibraryA failed\n");
    fflush(stderr);
    return 2;
  }

  g_com_rebase  = (uintptr_t)g_hCom - D2COM_PREF_BASE;
  g_game_rebase = (uintptr_t)g_hGame - D2GAME_PREF_BASE;
  if (g_com_rebase != 0) {
    fprintf(stderr, "[k6-depth3] unexpected D2Common rebase: %p\n", (void *)g_hCom);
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
  fn_SerializeItemToBuf = (Com_SerializeItemToBuf_t)(uintptr_t)GetProcAddress(g_hCom, MAKEINTRESOURCEA(10987));

  if (!fn_CreateStatListEx || !fn_SetUnitStat || !fn_AllocStatList || !fn_SetStatIfValid ||
      !fn_SetStatListState || !fn_MergeStatLists || !fn_ToggleGfxState || !fn_AllocSkillList ||
      !fn_SetSkillLevel || !fn_AllocInventory || !fn_PlaceItemInBodyLoc || !fn_PlaceInGridCell ||
      !fn_SetCursorItem || !fn_PathSetTargetUnit || !fn_GetLevelsTxt || !fn_SerializeItemToBuf) {
    fprintf(stderr, "[k6-depth3] missing D2Common export\n");
    return 4;
  }

  discover_table_ids();

  g_out_fp = fopen(outPath, "wb");
  if (!g_out_fp) {
    fprintf(stderr, "[k6-depth3] failed to open %s for writing\n", outPath);
    return 5;
  }

  emit_group_a_monai_27();
  emit_group_b_items_8();
  emit_group_c_skills_6();

  fclose(g_out_fp);
  fprintf(stderr, "[k6-depth3] emitted %u vectors\n", g_total_emitted);
  fflush(stderr);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
