/*
 * Real-DLL paired Non-Ladder (bGameType=0, bLadder=0) vs Ladder (bGameType=0, bLadder=1)
 * and Realm (bGameType=0) vs SP (bGameType=3) oracle probe for all 19 non-ladder realm
 * branches + 2 remaining realm-only bGameType sites in unmodified 1.13c D2Game.dll.
 *
 * Included by d2gsprobe.c and executed on a live closed-realm Hell Expansion game
 * (flags=0x00102004, no d2server.ini) after a real player joins so D2GameStrc, pAct[0],
 * pRoom, pPlayer, pClient, and sgptDataTables are all genuine engine allocations.
 *
 * Writes structured JSON to probe\nonladder-branches.json.
 */

typedef struct {
  int count;
  DWORD radius;
  DWORD x;
  DWORD y;
  DWORD findFlags;
  DWORD physRadSq;
  DWORD dmg[14]; /* D2DamageStrc +0x00..+0x37 */
} NlDmgCapture;

typedef struct {
  int count;
  BYTE *recipePtr;
  int recipeIdx;
} NlCubeCapture;

typedef struct {
  BYTE *addr;
  BYTE orig[8];
  DWORD len;
  BYTE *tramp;
} NlHook;

static NlDmgCapture g_nlSplashCap;
static NlDmgCapture g_nlAuraCap;
static NlCubeCapture g_nlCubeCap;
static int g_nlCubeCount = 0;

static void __stdcall nl_on_splash(DWORD *espAtEntry) {
  /* stdcall 0x6FCFE380(pGame[+1], pMissile[+2], x[+3], y[+4], radius[+5], pDmg[+6], ..., flags[+10]) */
  BYTE *pDmg = (BYTE *)espAtEntry[6];
  g_nlSplashCap.count++;
  g_nlSplashCap.x = espAtEntry[3];
  g_nlSplashCap.y = espAtEntry[4];
  g_nlSplashCap.radius = espAtEntry[5];
  g_nlSplashCap.findFlags = espAtEntry[10];
  if (pDmg && !IsBadReadPtr(pDmg, sizeof(g_nlSplashCap.dmg))) {
    memcpy(g_nlSplashCap.dmg, pDmg, sizeof(g_nlSplashCap.dmg));
  }
}

static void __stdcall nl_on_aura(DWORD *espAtEntry) {
  /* 0x6FCC0C70 eax=pGame; stack: pUnit[+1], cx[+2], cy[+3], fullRadius[+4], filter[+5], cb[+6], pSubCtx[+7] */
  DWORD *subCtx = (DWORD *)espAtEntry[7];
  g_nlAuraCap.count++;
  g_nlAuraCap.x = espAtEntry[2];
  g_nlAuraCap.y = espAtEntry[3];
  g_nlAuraCap.radius = espAtEntry[4];
  g_nlAuraCap.findFlags = espAtEntry[5];
  if (subCtx && !IsBadReadPtr(subCtx, 16)) {
    BYTE *pDmg = (BYTE *)subCtx[0];
    g_nlAuraCap.physRadSq = subCtx[3];
    if (pDmg && !IsBadReadPtr(pDmg, sizeof(g_nlAuraCap.dmg))) {
      memcpy(g_nlAuraCap.dmg, pDmg, sizeof(g_nlAuraCap.dmg));
    }
  }
}

static void __stdcall nl_on_cube(DWORD *espAtEntry) {
  /* stdcall 0x6FC92220(pGame[+1], pPlayer[+2], pRecipeTxt[+3], pMatchedInputs[+4]) */
  BYTE *pRec = (BYTE *)espAtEntry[3];
  g_nlCubeCap.count++;
  g_nlCubeCap.recipePtr = pRec;
  g_nlCubeCap.recipeIdx = -1;
  if (pRec && g_nlCubeCount > 0) {
    typedef BYTE *(WINAPI *FnGetCube)(int);
    FnGetCube getCube = (FnGetCube)GVA(0x6fc2b0d2u);
    int i;
    for (i = 0; i < g_nlCubeCount; i++) {
      if (getCube(i) == pRec) {
        g_nlCubeCap.recipeIdx = i;
        break;
      }
    }
  }
}

/* Install a clean non-mutating 6-byte detour trampoline:
 *   pushfd; pushad; lea eax,[esp+0x24]; push eax; call cb; popad; popfd; <orig bytes>; jmp addr+len
 * Preserves ALL registers (including custom-ABI eax/ecx/edx/ebx/esi/edi) and flags.
 */
static int nl_hook_install(NlHook *h, BYTE *addr, DWORD len, void (__stdcall *cb)(DWORD *)) {
  BYTE *t;
  DWORD oldProt = 0;
  DWORD pos = 0;
  LONG rel;
  memset(h, 0, sizeof(*h));
  if (len < 5 || len > 8) return 0;
  t = (BYTE *)VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
  if (!t) return 0;
  memcpy(h->orig, addr, len);
  h->addr = addr;
  h->len = len;
  h->tramp = t;

  t[pos++] = 0x9c; /* pushfd */
  t[pos++] = 0x60; /* pushad (32 bytes; total +36 = 0x24) */
  t[pos++] = 0x8d; t[pos++] = 0x44; t[pos++] = 0x24; t[pos++] = 0x24; /* lea eax,[esp+0x24] */
  t[pos++] = 0x50; /* push eax */
  t[pos++] = 0xe8; /* call rel32 cb */
  rel = (LONG)((BYTE *)cb - (t + pos + 4));
  memcpy(t + pos, &rel, 4); pos += 4;
  t[pos++] = 0x61; /* popad */
  t[pos++] = 0x9d; /* popfd */
  memcpy(t + pos, h->orig, len); pos += len;
  t[pos++] = 0xe9; /* jmp rel32 addr+len */
  rel = (LONG)((addr + len) - (t + pos + 4));
  memcpy(t + pos, &rel, 4); pos += 4;

  if (!VirtualProtect(addr, len, PAGE_EXECUTE_READWRITE, &oldProt)) {
    VirtualFree(t, 0, MEM_RELEASE);
    memset(h, 0, sizeof(*h));
    return 0;
  }
  addr[0] = 0xe9;
  rel = (LONG)(t - (addr + 5));
  memcpy(addr + 1, &rel, 4);
  {
    DWORD i;
    for (i = 5; i < len; i++) addr[i] = 0x90;
  }
  VirtualProtect(addr, len, oldProt, &oldProt);
  FlushInstructionCache(GetCurrentProcess(), t, 64);
  FlushInstructionCache(GetCurrentProcess(), addr, len);
  return 1;
}

static void nl_hook_remove(NlHook *h) {
  DWORD oldProt = 0;
  if (!h->addr || !h->tramp) return;
  if (VirtualProtect(h->addr, h->len, PAGE_EXECUTE_READWRITE, &oldProt)) {
    memcpy(h->addr, h->orig, h->len);
    VirtualProtect(h->addr, h->len, oldProt, &oldProt);
    FlushInstructionCache(GetCurrentProcess(), h->addr, h->len);
  }
  VirtualFree(h->tramp, 0, MEM_RELEASE);
  memset(h, 0, sizeof(*h));
}

/* Custom-ABI call wrappers (x86 MinGW GCC).
 * Always address arguments via a register base pointer (NOT "m" operands after pushl,
 * which breaks under -fomit-frame-pointer when ESP moves). */
static BYTE *nl_spawn_monster(DWORD dwArg14, int classId, int mode, BYTE *pGame, BYTE *pRoom,
                              int x, int y, int maxRad, WORD flags) {
  DWORD a[10];
  BYTE *ret = NULL;
  a[0] = dwArg14;
  a[1] = (DWORD)classId;
  a[2] = (DWORD)mode;
  a[3] = (DWORD)pGame;
  a[4] = (DWORD)pRoom;
  a[5] = (DWORD)x;
  a[6] = (DWORD)y;
  a[7] = (DWORD)maxRad;
  a[8] = (DWORD)flags;
  a[9] = (DWORD)GVA(0x6fd0f450u);
  /* eax=dwArg14, ecx=classId, edx=mode; stack: pGame, pRoom, x, y, maxRad, flags (ret 0x18) */
  __asm__ __volatile__(
      "pushl 32(%1)\n\t"
      "pushl 28(%1)\n\t"
      "pushl 24(%1)\n\t"
      "pushl 20(%1)\n\t"
      "pushl 16(%1)\n\t"
      "pushl 12(%1)\n\t"
      "movl 0(%1), %%eax\n\t"
      "movl 4(%1), %%ecx\n\t"
      "movl 8(%1), %%edx\n\t"
      "call *36(%1)\n\t"
      : "=a"(ret)
      : "S"(a)
      : "ecx", "edx", "cc", "memory");
  return ret;
}

static int nl_call_summon_ac_th(BYTE *pOwner, int nOverrideLvl, BYTE *pGame, BYTE *pPet, int nLvlBonus) {
  DWORD a[6];
  int ret = 0;
  a[0] = (DWORD)pOwner;
  a[1] = (DWORD)nOverrideLvl;
  a[2] = (DWORD)pGame;
  a[3] = (DWORD)pPet;
  a[4] = (DWORD)nLvlBonus;
  a[5] = (DWORD)GVA(0x6fc6e2a0u);
  /* eax=pOwner, ecx=nOverrideLvl; stack: pGame, pPet, nLvlBonus (ret 0xc) */
  __asm__ __volatile__(
      "pushl 16(%1)\n\t"
      "pushl 12(%1)\n\t"
      "pushl 8(%1)\n\t"
      "movl 0(%1), %%eax\n\t"
      "movl 4(%1), %%ecx\n\t"
      "call *20(%1)\n\t"
      : "=a"(ret)
      : "S"(a)
      : "ecx", "edx", "cc", "memory");
  return ret;
}

static void nl_call_monster_init_stats(BYTE *pMonster, BYTE *pGame, BYTE *pRoom, BYTE *pActOutfit) {
  DWORD a[5];
  a[0] = (DWORD)pMonster;
  a[1] = (DWORD)pGame;
  a[2] = (DWORD)pRoom;
  a[3] = (DWORD)pActOutfit;
  a[4] = (DWORD)GVA(0x6fccfdb0u);
  /* ebx=pMonster; stack: pGame, pRoom, pActOutfit (ret 0xc) */
  __asm__ __volatile__(
      "pushl %%ebx\n\t"
      "pushl 12(%0)\n\t"
      "pushl 8(%0)\n\t"
      "pushl 4(%0)\n\t"
      "movl 0(%0), %%ebx\n\t"
      "call *16(%0)\n\t"
      "popl %%ebx\n\t"
      :
      : "S"(a)
      : "eax", "ecx", "edx", "cc", "memory");
}

static int nl_call_teleport_ratelimit(BYTE *pGame, BYTE *pPlayer, int nX, int nY) {
  DWORD a[5];
  int ret = 0;
  a[0] = (DWORD)pGame;
  a[1] = (DWORD)pPlayer;
  a[2] = (DWORD)nX;
  a[3] = (DWORD)nY;
  a[4] = (DWORD)GVA(0x6fcefe40u);
  /* eax=nY, ecx=nX, ebx=pPlayer; stack: pGame (ret 0x4) */
  __asm__ __volatile__(
      "pushl %%ebx\n\t"
      "pushl 0(%1)\n\t"
      "movl 12(%1), %%eax\n\t"
      "movl 8(%1), %%ecx\n\t"
      "movl 4(%1), %%ebx\n\t"
      "call *16(%1)\n\t"
      "popl %%ebx\n\t"
      : "=a"(ret)
      : "S"(a)
      : "ecx", "edx", "cc", "memory");
  return ret;
}

static int nl_call_get_effective_player_count(BYTE *pGame) {
  BYTE *fn = GVA(0x6fc579a0u);
  int ret = 0;
  /* eax=pGame (plain ret) */
  __asm__ __volatile__(
      "call *%2\n\t"
      : "=a"(ret)
      : "a"(pGame), "S"(fn)
      : "ecx", "edx", "cc", "memory");
  return ret;
}

static int nl_call_is_corpse_usable_for_raise(BYTE *pMon) {
  BYTE *fn = GVA(0x6fc6ec30u);
  int ret = 0;
  /* esi=pMon (plain ret) */
  __asm__ __volatile__(
      "call *%2\n\t"
      : "=a"(ret)
      : "S"(pMon), "D"(fn)
      : "ecx", "edx", "cc", "memory");
  return ret;
}

static int nl_call_get_next_event_frame(BYTE *pUnit, BYTE evType) {
  BYTE *ev = *(BYTE **)(pUnit + 0xdc);
  int best = -1;
  int guard = 0;
  while (ev && !IsBadReadPtr(ev, 0x28) && guard++ < 128) {
    if (ev[0] == evType) {
      int f = (int)*(DWORD *)(ev + 0x04);
      if (best < 0 || f < best) best = f;
    }
    ev = *(BYTE **)(ev + 0x24);
  }
  return best;
}

static int nl_call_get_max_event_frame(BYTE *pUnit, BYTE evType) {
  BYTE *ev = *(BYTE **)(pUnit + 0xdc);
  int best = -1;
  int guard = 0;
  while (ev && !IsBadReadPtr(ev, 0x28) && guard++ < 128) {
    if (ev[0] == evType) {
      int f = (int)*(DWORD *)(ev + 0x04);
      if (f > best) best = f;
    }
    ev = *(BYTE **)(ev + 0x24);
  }
  return best;
}

static BYTE *nl_spawn_safe(int classId, BYTE *pGame, BYTE *pRoom, int x, int y) {
  BYTE *m = nl_spawn_monster(0xffffffffu, classId, 1, pGame, pRoom, x, y, 20, 0x40);
  if (!m) m = nl_spawn_monster(0xffffffffu, classId, 1, pGame, pRoom, x, y, 30, 0x01);
  if (!m) m = nl_spawn_monster(0xffffffffu, classId, 1, pGame, pRoom, x, y, 30, 0x00);
  if (!m) plog("NLPROBE WARN: spawn failed cid=%d room=%p pos=(%d,%d)", classId, pRoom, x, y);
  return m;
}

static int nl_find_item_id_by_code(DWORD code4) {
  typedef BYTE *(WINAPI *FnGetItemsTxt)(int);
  FnGetItemsTxt getItems = (FnGetItemsTxt)GVA(0x6fc2a53eu);
  int i;
  for (i = 0; i < 2000; i++) {
    BYTE *r = getItems(i);
    if (!r) break;
    if (*(DWORD *)(r + 0x80) == code4) return i;
  }
  return -1;
}

static void nl_code4_to_str(DWORD code4, char out[5]) {
  out[0] = (char)(code4 & 0xff);
  out[1] = (char)((code4 >> 8) & 0xff);
  out[2] = (char)((code4 >> 16) & 0xff);
  out[3] = (char)((code4 >> 24) & 0xff);
  out[4] = 0;
  {
    int k = 3;
    while (k >= 0 && out[k] == ' ') { out[k] = 0; k--; }
  }
}

static DWORD nl_str_to_code4(const char *s) {
  BYTE b[4] = {' ', ' ', ' ', ' '};
  int i;
  for (i = 0; i < 4 && s[i]; i++) b[i] = (BYTE)s[i];
  return (DWORD)b[0] | ((DWORD)b[1] << 8) | ((DWORD)b[2] << 16) | ((DWORD)b[3] << 24);
}

static void nl_set_seed(BYTE *pUnit, DWORD lo, DWORD hi) {
  *(DWORD *)(pUnit + 0x20) = lo;
  *(DWORD *)(pUnit + 0x24) = hi;
}

static void nl_write_dmg_json(FILE *fp, const NlDmgCapture *c) {
  fprintf(fp,
          "{\"calls\":%d,\"radius\":%lu,\"physRadSq\":%lu,\"findFlags\":%lu,"
          "\"wResultFlags\":%lu,\"dwHitFlags\":%lu,\"physDmg\":%ld,\"fireDmg\":%ld,"
          "\"ltngDmg\":%ld,\"magDmg\":%ld,\"coldDmg\":%ld,\"poisDmg\":%ld,"
          "\"coldLen\":%ld,\"poisLen\":%ld,\"rawDwords\":[",
          c->count, c->radius, c->physRadSq, c->findFlags,
          c->dmg[0], c->dmg[1], (long)c->dmg[2], (long)c->dmg[4],
          (long)c->dmg[6], (long)c->dmg[8], (long)c->dmg[9], (long)c->dmg[11],
          (long)c->dmg[12], (long)c->dmg[13]);
  {
    int i;
    for (i = 0; i < 14; i++) fprintf(fp, "%s%lu", i ? "," : "", c->dmg[i]);
  }
  fprintf(fp, "]}");
}

static void run_nonladder_probe(void) {
  typedef int (WINAPI *FnGetStat)(BYTE *pUnit, int stat, int layer);
  typedef int (WINAPI *FnGetBaseStat)(BYTE *pUnit, int stat, int layer);
  typedef void (WINAPI *FnSetStat)(BYTE *pUnit, int stat, int val, int layer);
  typedef BYTE *(WINAPI *FnGetStatListFlag)(BYTE *pUnit, DWORD flag);
  typedef int (WINAPI *FnGetStatListVal)(BYTE *pList, int stat, int layer);
  typedef void (WINAPI *FnClearBaseStats)(BYTE *pList);
  typedef BYTE *(WINAPI *FnGetRoom)(BYTE *pUnit);
  typedef void (WINAPI *FnChangeMode)(BYTE *pUnit, int mode);
  typedef void (WINAPI *FnToggleState)(BYTE *pUnit, int state, int on);
  typedef BYTE *(WINAPI *FnCreateItemEx)(BYTE *pGame, BYTE *pDrop, DWORD zero);
  typedef int (WINAPI *FnSelectUnique)(BYTE *pGame, BYTE *pItem, BYTE *pDrop);
  typedef void (WINAPI *FnCubeTransmute)(BYTE *pGame, BYTE *pPlayer);
  typedef void (WINAPI *FnApplyElem)(BYTE *pMon, int mode);
  typedef int (WINAPI *FnGetCubeCount)(void);
  typedef BYTE *(WINAPI *FnGetCubeRec)(int idx);
  typedef void (WINAPI *FnSetTargetUnit)(BYTE *pPath, BYTE *pTarget);
  typedef void (WINAPI *FnSetInvPage)(BYTE *pItem, int page);
  typedef void (WINAPI *FnSetItemLevel)(BYTE *pItem, int ilvl);
  typedef void (WINAPI *FnSetItemFormat)(BYTE *pItem, int fmt);
  typedef void (WINAPI *FnSetItemCell)(BYTE *pItem, int cell);
  typedef int (WINAPI *FnPlaceInGrid)(BYTE *pInv, BYTE *pItem, int x, int y, int recId, int u, int page);
  typedef int (WINAPI *FnGetPos)(BYTE *pPath);
  typedef int (WINAPI *FnIsSelCorpse)(BYTE *pUnit);
  typedef void (__fastcall *FnMonUModElem)(DWORD dummy, BYTE *pGame, BYTE *pUnit, int minS, int maxS, int lenS);
  typedef void (__fastcall *FnMonUMod)(BYTE *pUnit, int umodId, int bFlag);
  typedef void (__fastcall *FnOnDeath)(BYTE *pGame, BYTE *pUnit, DWORD a0, DWORD a1);
  typedef int (__fastcall *FnSkillDo)(BYTE *pGame, BYTE *pUnit, int skillId, int skillLvl);
  typedef int (__fastcall *FnStartNeutral)(BYTE *pGame, DWORD *pModeChange);
  typedef void (__fastcall *FnStunEnd)(BYTE *pUnit, int state, BYTE *pStatList);
  typedef int (WINAPI *FnGetLevelId)(BYTE *pRoom);

  HMODULE hCommon = GetModuleHandleA("D2Common.dll");
  FnGetStat getStat = (FnGetStat)GVA(0x6fc2a42au);
  FnGetBaseStat getBaseStat = (FnGetBaseStat)GVA(0x6fc2a3e2u);
  FnSetStat setStat = (FnSetStat)GVA(0x6fc2a472u);
  FnGetStatListFlag getStatListFlag = (FnGetStatListFlag)GVA(0x6fc2a7b4u);
  FnClearBaseStats clearBaseStats = (FnClearBaseStats)GVA(0x6fc2b060u);
  FnGetRoom getRoom = (FnGetRoom)GVA(0x6fc2a478u);
  FnChangeMode changeMode = (FnChangeMode)GVA(0x6fc2a4a2u);
  FnToggleState toggleState = (FnToggleState)GVA(0x6fc2a3cau);
  FnCreateItemEx createItemEx = (FnCreateItemEx)GVA(0x6fc31490u);
  FnSelectUnique selectUnique = (FnSelectUnique)GVA(0x6fc2f370u);
  FnCubeTransmute cubeTransmute = (FnCubeTransmute)GVA(0x6fc92fc0u);
  FnApplyElem applyElem = (FnApplyElem)GVA(0x6fc97240u);
  FnGetCubeCount getCubeCount = (FnGetCubeCount)GVA(0x6fc2b0d8u);
  FnSetItemCell setItemCell = (FnSetItemCell)GVA(0x6fc2b1aau);
  FnIsSelCorpse isSelCorpse = (FnIsSelCorpse)GVA(0x6fc2ae2cu);

  FnGetStatListVal getStatListVal = hCommon ? (FnGetStatListVal)GetProcAddress(hCommon, (LPCSTR)10680) : NULL;
  FnSetTargetUnit setTargetUnit = hCommon ? (FnSetTargetUnit)GetProcAddress(hCommon, (LPCSTR)10336) : NULL;
  FnSetInvPage setInvPage = hCommon ? (FnSetInvPage)GetProcAddress(hCommon, (LPCSTR)10012) : NULL;
  FnSetItemLevel setItemLevel = hCommon ? (FnSetItemLevel)GetProcAddress(hCommon, (LPCSTR)10377) : NULL;
  FnSetItemFormat setItemFormat = (FnSetItemFormat)GVA(0x6fc2b3e4u);
  FnPlaceInGrid placeInGrid = hCommon ? (FnPlaceInGrid)GetProcAddress(hCommon, (LPCSTR)11107) : NULL;
  FnGetPos getPosX = hCommon ? (FnGetPos)GetProcAddress(hCommon, (LPCSTR)10867) : NULL;
  FnGetPos getPosY = hCommon ? (FnGetPos)GetProcAddress(hCommon, (LPCSTR)10868) : NULL;
  FnGetLevelId getLevelId = hCommon ? (FnGetLevelId)GetProcAddress(hCommon, (LPCSTR)10826) : NULL;

  BYTE *pGame = g_pGame;
  CRITICAL_SECTION *cs;
  BYTE *pClient, *pPlayer, *pRoom, *pPath, *pTables;
  int px, py, roomLvlId = 1;
  BYTE origGameType, origDiff;
  DWORD origExp, origLadder;
  FILE *fp;
  const int TEST_LVL = 85;
  const DWORD SEED_LO = 0x12345678u;
  const DWORD SEED_HI = 0x0000029au;

  if (!pGame || g_gameClosed) {
    plog("NLPROBE ERROR: no active pGame");
    return;
  }
  if (!hCommon || !getStatListVal || !setTargetUnit || !setInvPage || !setItemLevel || !setItemFormat ||
      !placeInGrid || !getPosX) {
    plog("NLPROBE ERROR: missing D2Common=%p ordinal getStatListVal=%p setTarget=%p setInvPage=%p setIlvl=%p setFmt=%p place=%p posX=%p",
         hCommon, getStatListVal, setTargetUnit, setInvPage, setItemLevel, setItemFormat, placeInGrid, getPosX);
    return;
  }

  /* Read D2DynamicPath pos directly (+0x02 wPosX, +0x06 wPosY) to avoid any ordinal mismatch */
  (void)getPosY;
  (void)getLevelId;

  cs = *(CRITICAL_SECTION **)(pGame + 0x18);
  if (!cs) {
    plog("NLPROBE ERROR: pGame critical section is NULL");
    return;
  }
  EnterCriticalSection(cs);

  pClient = *(BYTE **)(pGame + 0x88);
  pPlayer = pClient ? *(BYTE **)(pClient + 0x174) : NULL;
  if (!pClient || !pPlayer) {
    plog("NLPROBE ERROR: no joined player (pClient=%p pPlayer=%p)", pClient, pPlayer);
    LeaveCriticalSection(cs);
    return;
  }
  pRoom = getRoom(pPlayer);
  pPath = *(BYTE **)(pPlayer + 0x2c);
  if (!pPath) {
    plog("NLPROBE ERROR: player pPath is NULL");
    LeaveCriticalSection(cs);
    return;
  }
  px = (int)*(WORD *)(pPath + 0x02);
  py = (int)*(WORD *)(pPath + 0x06);
  if (pRoom) {
    BYTE *pRoomEx = *(BYTE **)(pRoom + 0x10);
    BYTE *pLevel = pRoomEx ? *(BYTE **)(pRoomEx + 0x58) : NULL;
    if (pLevel) roomLvlId = (int)*(DWORD *)(pLevel + 0x1d0);
  }
  pTables = **(BYTE ***)GVA(0x6fd1829cu);
  origGameType = pGame[0x6a];
  origDiff = pGame[0x6d];
  origExp = *(DWORD *)(pGame + 0x70);
  origLadder = *(DWORD *)(pGame + 0x74);

  /* Force Hell Expansion closed-realm baseline (bGameType=0, diff=2, exp=1, ladder=0) */
  pGame[0x6a] = 0;
  pGame[0x6d] = 2;
  *(DWORD *)(pGame + 0x70) = 1;
  *(DWORD *)(pGame + 0x74) = 0;

  /* Ensure player is level 85 for Revive/CE without caster<corpse scaling clamping to 1 */
  setStat(pPlayer, 0x0c, TEST_LVL, 0);
  setStat(pPlayer, 0x07, 1000 << 8, 0);
  setStat(pPlayer, 0x06, 1000 << 8, 0);

  plog("NLPROBE START pGame=%p pClient=%p pPlayer=%p pRoom=%p(lvl=%d) pos=(%d,%d) frame=%lu orig=(gt=%u,d=%u,e=%lu,l=%lu) sgpt=%p",
       pGame, pClient, pPlayer, pRoom, roomLvlId, px, py, *(DWORD *)(pGame + 0xa8),
       origGameType, origDiff, origExp, origLadder, pTables);

  fp = fopen("probe\\nonladder-branches.json", "wb");
  if (!fp) {
    plog("NLPROBE ERROR: cannot open output json");
    pGame[0x6a] = origGameType;
    pGame[0x6d] = origDiff;
    *(DWORD *)(pGame + 0x70) = origExp;
    *(DWORD *)(pGame + 0x74) = origLadder;
    LeaveCriticalSection(cs);
    return;
  }

  /* Dump MonLvl[85] for sanity & transparency */
  fprintf(fp, "{\n");
  fprintf(fp, "  \"schemaVersion\": 1,\n");
  fprintf(fp, "  \"stock113c\": true,\n");
  fprintf(fp, "  \"d2serverIni\": false,\n");
  fprintf(fp, "  \"gameContext\": {\"origGameType\":%u,\"origDifficulty\":%u,\"origExpansion\":%lu,\"origLadder\":%lu,\"testDifficulty\":2,\"testExpansion\":1,\"testLevel\":%d,\"roomLevelId\":%d,\"playerPos\":[%d,%d],\"gameFrame\":%lu,\"seedLo\":%lu,\"seedHi\":%lu},\n",
          origGameType, origDiff, origExp, origLadder, TEST_LVL, roomLvlId, px, py,
          *(DWORD *)(pGame + 0xa8), SEED_LO, SEED_HI);

  {
    BYTE *monLvlBase = *(BYTE **)(pTables + 0xb70);
    int monLvlCnt = *(int *)(pTables + 0xb74);
    DWORD *row = (DWORD *)(monLvlBase + TEST_LVL * 0x78);
    int i, r;
    int diffCounts[5][3]; /* [group: AC,TH,HP,DM,XP][diff: 0,1,2] */
    memset(diffCounts, 0, sizeof(diffCounts));
    for (r = 0; r < monLvlCnt; r++) {
      DWORD *rr = (DWORD *)(monLvlBase + r * 0x78);
      int g, d;
      for (g = 0; g < 5; g++) {
        for (d = 0; d < 3; d++) {
          if (rr[g * 6 + d] != rr[g * 6 + 3 + d]) diffCounts[g][d]++;
        }
      }
    }
    fprintf(fp, "  \"monLvlRow85\": {\"count\":%d,\"dwords\":[", monLvlCnt);
    for (i = 0; i < 30; i++) fprintf(fp, "%s%lu", i ? "," : "", row[i]);
    fprintf(fp, "],\"stockDiffRowCounts\":{\"AC\":[%d,%d,%d],\"TH\":[%d,%d,%d],\"HP\":[%d,%d,%d],\"DM\":[%d,%d,%d],\"XP\":[%d,%d,%d]}},\n",
            diffCounts[0][0], diffCounts[0][1], diffCounts[0][2],
            diffCounts[1][0], diffCounts[1][1], diffCounts[1][2],
            diffCounts[2][0], diffCounts[2][1], diffCounts[2][2],
            diffCounts[3][0], diffCounts[3][1], diffCounts[3][2],
            diffCounts[4][0], diffCounts[4][1], diffCounts[4][2]);
  }

  /* Log flush helper for clean step tracing */
  #define NL_STEP(msg) do { plog("NLPROBE STEP %s", msg); fflush(g_log); fflush(fp); } while (0)
  fprintf(fp, "  \"branches\": {\n");

  /* ---- Scan MonStats for representative monsters ---- */
  {
    BYTE *monBase = *(BYTE **)(pTables + 0xa78);
    int monCnt = *(int *)(pTables + 0xa80);
    int cidBasic = 0;        /* Zombie (0) or first monster with noRatio=0, hp>0 */
    int cidAidel = -1;       /* Monster with aidel[0] != aidel[2] (both > 0) */
    int cidElemA1 = -1;      /* Monster with El1Mode == 4 && El1Pct[2] == 100 && noRatio == 0 */
    int cidSuicide = -1;     /* Act 5 Suicide Minion (403..407 or aip1!=0, radius>0, dm>0) */
    int cidRevive = -1;      /* Raiseable/Revivable monster passing 0x6FC6EC30 */
    int i;

    for (i = 0; i < monCnt; i++) {
      BYTE *r = monBase + i * 0x1a8;
      BYTE noRatio = r[0x4c];
      BYTE ad0 = r[0x4f], ad2 = r[0x51];
      WORD minHp2 = *(WORD *)(r + 0x12e); /* normal/nm/hell minHp */
      BYTE el1Mode = r[0xfe], el1Type = r[0x101], el1Pct2 = r[0x106];
      if (cidAidel < 0 && ad0 > 0 && ad2 > 0 && ad0 != ad2 && i < 100) {
        cidAidel = i;
      }
      if (cidElemA1 < 0 && noRatio == 0 && el1Mode == 4 && el1Type >= 1 && el1Type <= 5 && el1Pct2 == 100) {
        /* check a1 min/max damage non-zero and el1 min/max non-zero */
        if (*(WORD *)(r + 0x10d + 4) > 0 || *(WORD *)(r + 0x11f + 4) > 0 || *(WORD *)(r + 0x154) > 0) {
          cidElemA1 = i;
        }
      }
      (void)minHp2;
    }
    /* Suicide minion: scan Act 5 suicideminion1..8 (461..468) or any monster with valid radius & elemType & a1dmg */
    for (i = 455; i <= 540 && i < monCnt; i++) {
      BYTE *r = monBase + i * 0x1a8;
      short sRad2 = *(short *)(r + 0x68 + 4);
      short elem2 = *(short *)(r + 0x56 + 4);
      WORD a1Min2 = *(WORD *)(r + 0x142); /* rough non-zero check across a1dmg area */
      if (sRad2 > 0 && sRad2 < 30 && elem2 >= 0 && elem2 <= 5 && r[0x4c] == 0 && (a1Min2 > 0 || i <= 470)) {
        cidSuicide = i;
        break;
      }
    }
    if (cidSuicide < 0) cidSuicide = 461;
    if (cidAidel < 0) cidAidel = 0;
    if (cidElemA1 < 0) {
      /* Relax el1Pct2 check */
      for (i = 0; i < monCnt; i++) {
        BYTE *r = monBase + i * 0x1a8;
        if (r[0x4c] == 0 && r[0xfe] == 4 && r[0x101] >= 1 && r[0x101] <= 5 && r[0x106] > 0) {
          cidElemA1 = i; break;
        }
      }
    }
    if (cidElemA1 < 0) cidElemA1 = cidBasic;
    plog("NLPROBE picked monsters: basic=%d aidel=%d(ad0=%u,ad2=%u) elemA1=%d(elMode=%u,elType=%u,elPct2=%u) suicide=%d(elem2=%d,rad2=%d)",
         cidBasic, cidAidel,
         monBase[cidAidel * 0x1a8 + 0x4f], monBase[cidAidel * 0x1a8 + 0x51],
         cidElemA1,
         monBase[cidElemA1 * 0x1a8 + 0xfe], monBase[cidElemA1 * 0x1a8 + 0x101], monBase[cidElemA1 * 0x1a8 + 0x106],
         cidSuicide,
         *(short *)(monBase + cidSuicide * 0x1a8 + 0x56 + 4),
         *(short *)(monBase + cidSuicide * 0x1a8 + 0x68 + 4));

    /* Verify spawn works (and check if pGame->pAct[0] has non-town rooms too) */
    {
      BYTE *chk = nl_spawn_safe(cidBasic, pGame, pRoom, px, py);
      plog("NLPROBE test spawn basic(%d) -> %p (room=%p lvl=%d pos=%d,%d)", cidBasic, chk, pRoom, roomLvlId, px, py);
      fflush(g_log);
      if (!chk) {
        fprintf(fp, "  },\"error\":\"spawn_failed\"}\n");
        fclose(fp);
        pGame[0x6a] = origGameType; pGame[0x6d] = origDiff;
        *(DWORD *)(pGame + 0x70) = origExp; *(DWORD *)(pGame + 0x74) = origLadder;
        LeaveCriticalSection(cs);
        return;
      }
    }
    /* Find a monster classId suitable for Revive (0x6FC6EC30) */
    {
      int cands[] = {0, 1, 19, 20, 21, 25, 30, 39, 45};
      unsigned ci;
      for (ci = 0; ci < sizeof(cands)/sizeof(cands[0]); ci++) {
        BYTE *tm = nl_spawn_monster(0xffffffffu, cands[ci], 1, pGame, pRoom, px, py, 12, 0x40);
        if (tm) {
          changeMode(tm, 12);
          if (nl_call_is_corpse_usable_for_raise(tm) && isSelCorpse(tm)) {
            cidRevive = cands[ci];
            break;
          }
        }
      }
      if (cidRevive < 0) cidRevive = 1;
      plog("NLPROBE cidRevive=%d", cidRevive);
    }

    /* ==================================================================
     * Sites #1 (0x6FC2F4B0, wFormat=0) & #2 (0x6FC2F582, wFormat=0x65)
     * ITEMS_SelectAndApplyUniqueItemMods_6FC2F370
     * ================================================================== */
    {
      BYTE *uBase = *(BYTE **)(pTables + 0xc24);
      int uCnt = *(int *)(pTables + 0xc28);
      int stockV0LadderCnt = 0;
      int v0Idx = -1, v0ItemId = -1;
      DWORD v0Code4 = 0;
      int v100Idx = -1, v100ItemId = -1;
      DWORD v100Code4 = 0;
      char v0CodeStr[5], v100CodeStr[5];

      for (i = 0; i < uCnt; i++) {
        BYTE *u = uBase + i * 0x14c;
        WORD ver = *(WORD *)(u + 0x24);
        BYTE fl = u[0x2c];
        DWORD c4 = *(DWORD *)(u + 0x28);
        if (!(fl & 1)) continue;
        if (ver < 100 && (fl & 8)) stockV0LadderCnt++;
        if (ver < 100 && v0Idx < 0) {
          /* Pick first v<100 unique whose base code has ONLY this single v<100 enabled unique */
          int others = 0, j;
          for (j = 0; j < uCnt; j++) {
            BYTE *uj = uBase + j * 0x14c;
            if (j != i && *(WORD *)(uj + 0x24) < 100 && (uj[0x2c] & 1) && *(DWORD *)(uj + 0x28) == c4) others++;
          }
          if (others == 0) {
            int iid = nl_find_item_id_by_code(c4);
            if (iid >= 0) { v0Idx = i; v0Code4 = c4; v0ItemId = iid; }
          }
        }
        if (ver >= 100 && (fl & 8) && v100Idx < 0) {
          /* Pick ladder-only unique whose base code has NO non-ladder enabled unique */
          int nonLad = 0, j;
          for (j = 0; j < uCnt; j++) {
            BYTE *uj = uBase + j * 0x14c;
            if ((uj[0x2c] & 1) && !(uj[0x2c] & 8) && *(DWORD *)(uj + 0x28) == c4) nonLad++;
          }
          if (nonLad == 0) {
            int iid = nl_find_item_id_by_code(c4);
            if (iid >= 0) { v100Idx = i; v100Code4 = c4; v100ItemId = iid; }
          }
        }
      }
      nl_code4_to_str(v0Code4, v0CodeStr);
      nl_code4_to_str(v100Code4, v100CodeStr);
      plog("NLPROBE unique: stockV0Ladder=%d v0=(idx=%d code=%s id=%d) v100=(idx=%d code=%s id=%d)",
           stockV0LadderCnt, v0Idx, v0CodeStr, v0ItemId, v100Idx, v100CodeStr, v100ItemId);

      /* Site #1: wFormat=0 (transiently set bit 3 if stock has 0 v<100 ladder rows, restore right after) */
      {
        BYTE *uRec = (v0Idx >= 0) ? (uBase + v0Idx * 0x14c) : NULL;
        BYTE origFl = uRec ? uRec[0x2c] : 0;
        int syntheticBit = (stockV0LadderCnt == 0) ? 1 : 0;
        int retStockNl = -1, cellStockNl = -1;
        int retNl = -1, cellNl = -1, retLad = -1, cellLad = -1;
        BYTE dropBuf[0x84], selDrop[0x84];
        int pass;
        /* Stock unmodified first */
        NL_STEP("site1_unique_v0");
        memset(dropBuf, 0, sizeof(dropBuf));
        memset(selDrop, 0, sizeof(selDrop));
        if (!uRec || v0ItemId < 0) {
          plog("NLPROBE WARN: missing v<100 unique candidate (v0Idx=%d v0ItemId=%d)", v0Idx, v0ItemId);
        } else {
        *(BYTE **)(dropBuf + 0x00) = pPlayer;
        *(BYTE **)(dropBuf + 0x04) = pPlayer + 0x20;
        *(BYTE **)(dropBuf + 0x08) = pGame;
        *(DWORD *)(dropBuf + 0x0c) = 99;
        *(int *)(dropBuf + 0x14) = v0ItemId;
        *(DWORD *)(dropBuf + 0x18) = 4; /* cursor/temp */
        *(int *)(dropBuf + 0x1c) = px;
        *(int *)(dropBuf + 0x20) = py;
        *(BYTE **)(dropBuf + 0x24) = pRoom;
        *(WORD *)(dropBuf + 0x2a) = 101;
        *(DWORD *)(dropBuf + 0x30) = 2; /* normal */
        {
          BYTE *itm = createItemEx(pGame, dropBuf, 0);
          if (itm) {
            BYTE *idata = *(BYTE **)(itm + 0x14);
            setItemFormat(itm, 0);
            setItemLevel(itm, 99);
            setItemCell(itm, -1);
            *(DWORD *)(pGame + 0x1b24 + (v0Idx >> 5) * 4) &= ~(1u << (v0Idx & 31));
            pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = 0;
            nl_set_seed(itm, SEED_LO, SEED_HI);
            retStockNl = selectUnique(pGame, itm, selDrop);
            cellStockNl = *(int *)(idata + 0x28);
          }
        }
        /* Now with ladder bit 3 set (or native if present) */
        if (syntheticBit) uRec[0x2c] = (BYTE)(origFl | 0x08);
        for (pass = 0; pass < 2; pass++) {
          BYTE *itm = createItemEx(pGame, dropBuf, 0);
          if (itm) {
            BYTE *idata = *(BYTE **)(itm + 0x14);
            setItemFormat(itm, 0);
            setItemLevel(itm, 99);
            setItemCell(itm, -1);
            *(DWORD *)(pGame + 0x1b24 + (v0Idx >> 5) * 4) &= ~(1u << (v0Idx & 31));
            pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
            nl_set_seed(itm, SEED_LO, SEED_HI);
            memset(selDrop, 0, sizeof(selDrop));
            if (pass == 0) { retNl = selectUnique(pGame, itm, selDrop); cellNl = *(int *)(idata + 0x28); }
            else { retLad = selectUnique(pGame, itm, selDrop); cellLad = *(int *)(idata + 0x28); }
          }
        }
        uRec[0x2c] = origFl;
        *(DWORD *)(pGame + 0x1b24 + (v0Idx >> 5) * 4) &= ~(1u << (v0Idx & 31));
        }
        fprintf(fp,
                "    \"0x6FC2F4B0\": {\"fnVa\":\"0x6FC2F370\",\"fn\":\"ITEMS_SelectAndApplyUniqueItemMods\","
                "\"kind\":\"nonladder\",\"input\":{\"itemClassId\":%d,\"itemCode\":\"%s\",\"uniqueIdx\":%d,"
                "\"wFormat\":0,\"ilvl\":99,\"stockV0LadderCount\":%d,\"syntheticLadderBit\":%s},"
                "\"stockNl\":{\"ret\":%d,\"fileIndex\":%d},"
                "\"nl\":{\"ret\":%d,\"fileIndex\":%d},"
                "\"control\":{\"ret\":%d,\"fileIndex\":%d}},\n",
                v0ItemId, v0CodeStr, v0Idx, stockV0LadderCnt, syntheticBit ? "true" : "false",
                retStockNl, cellStockNl, retNl, cellNl, retLad, cellLad);
      }

      /* Site #2: wFormat=0x65 (100% stock ladder-only unique!) */
      NL_STEP("site2_unique_v100");
      {
        int retNl = -1, cellNl = -1, retLad = -1, cellLad = -1;
        BYTE dropBuf[0x84], selDrop[0x84];
        int pass;
        memset(dropBuf, 0, sizeof(dropBuf));
        memset(selDrop, 0, sizeof(selDrop));
        *(BYTE **)(dropBuf + 0x00) = pPlayer;
        *(BYTE **)(dropBuf + 0x04) = pPlayer + 0x20;
        *(BYTE **)(dropBuf + 0x08) = pGame;
        *(DWORD *)(dropBuf + 0x0c) = 99;
        *(int *)(dropBuf + 0x14) = v100ItemId;
        *(DWORD *)(dropBuf + 0x18) = 4;
        *(int *)(dropBuf + 0x1c) = px;
        *(int *)(dropBuf + 0x20) = py;
        *(BYTE **)(dropBuf + 0x24) = pRoom;
        *(WORD *)(dropBuf + 0x2a) = 101;
        *(DWORD *)(dropBuf + 0x30) = 2;
        for (pass = 0; pass < 2 && v100Idx >= 0 && v100ItemId >= 0; pass++) {
          BYTE *itm = createItemEx(pGame, dropBuf, 0);
          if (itm) {
            BYTE *idata = *(BYTE **)(itm + 0x14);
            setItemFormat(itm, 0x65);
            setItemLevel(itm, 99);
            setItemCell(itm, -1);
            *(DWORD *)(pGame + 0x1b24 + (v100Idx >> 5) * 4) &= ~(1u << (v100Idx & 31));
            pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
            nl_set_seed(itm, SEED_LO, SEED_HI);
            memset(selDrop, 0, sizeof(selDrop));
            if (pass == 0) { retNl = selectUnique(pGame, itm, selDrop); cellNl = *(int *)(idata + 0x28); }
            else { retLad = selectUnique(pGame, itm, selDrop); cellLad = *(int *)(idata + 0x28); }
          }
        }
        if (v100Idx >= 0) {
          *(DWORD *)(pGame + 0x1b24 + (v100Idx >> 5) * 4) &= ~(1u << (v100Idx & 31));
        } else {
          plog("NLPROBE WARN: missing v>=100 ladder unique candidate (v100Idx=%d v100ItemId=%d)", v100Idx, v100ItemId);
        }
        fprintf(fp,
                "    \"0x6FC2F582\": {\"fnVa\":\"0x6FC2F370\",\"fn\":\"ITEMS_SelectAndApplyUniqueItemMods\","
                "\"kind\":\"nonladder\",\"input\":{\"itemClassId\":%d,\"itemCode\":\"%s\",\"uniqueIdx\":%d,"
                "\"wFormat\":101,\"ilvl\":99},"
                "\"nl\":{\"ret\":%d,\"fileIndex\":%d},"
                "\"control\":{\"ret\":%d,\"fileIndex\":%d}},\n",
                v100ItemId, v100CodeStr, v100Idx, retNl, cellNl, retLad, cellLad);
      }
    }

    /* ==================================================================
     * Site #3 (0x6FC42054): MONUMOD_ApplyElementalDamageBonus_6FC41FE0
     * Also records column-sensitivity check (transient L-DM(H)=192 vs DM(H)=96)
     * because stock 1.13c MonLvl.txt has identical DM and L-DM columns.
     * ================================================================== */
    NL_STEP("site3_to_9_monumods");
    {
      FnMonUModElem fn = (FnMonUModElem)GVA(0x6fc41fe0u);
      DWORD *ml85 = (DWORD *)(*(BYTE **)(pTables + 0xb70) + TEST_LVL * 0x78);
      DWORD origLDmH = ml85[23]; /* col = 2 + (1+6)*3 = 23 = L-DM(H) */
      int out[2][3] = {{0}}, sout[2][3] = {{0}};
      int pass, mode;
      for (mode = 0; mode < 2; mode++) {
        ml85[23] = (mode == 0) ? origLDmH : 192u;
        for (pass = 0; pass < 2; pass++) {
          BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
          BYTE *sl = m ? getStatListFlag(m, 1) : NULL;
          int (*dst)[3] = (mode == 0) ? out : sout;
          if (!m || !sl) { plog("NLPROBE WARN: site3 spawn/sl NULL (m=%p sl=%p)", m, sl); continue; }
          clearBaseStats(sl);
          setStat(m, 0x0c, TEST_LVL, 0);
          setStat(m, 56, 0, 0);
          pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
          fn(0, pGame, m, 54, 55, 56);
          dst[pass][0] = getStatListVal(sl, 54, 0);
          dst[pass][1] = getStatListVal(sl, 55, 0);
          dst[pass][2] = getStatListVal(sl, 56, 0);
        }
      }
      ml85[23] = origLDmH;
      fprintf(fp,
              "    \"0x6FC42054\": {\"fnVa\":\"0x6FC41FE0\",\"fn\":\"MONUMOD_ApplyElementalDamageBonus\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"minStat\":54,\"maxStat\":55,\"lenStat\":56,\"sentinelLDmH\":192},"
              "\"nl\":{\"min\":%d,\"max\":%d,\"len\":%d},"
              "\"control\":{\"min\":%d,\"max\":%d,\"len\":%d},"
              "\"sentinelNl\":{\"min\":%d,\"max\":%d,\"len\":%d},"
              "\"sentinelControl\":{\"min\":%d,\"max\":%d,\"len\":%d}},\n",
              cidBasic, TEST_LVL,
              out[0][0], out[0][1], out[0][2], out[1][0], out[1][1], out[1][2],
              sout[0][0], sout[0][1], sout[0][2], sout[1][0], sout[1][1], sout[1][2]);
    }

    /* ==================================================================
     * Sites #4..#8: MONUMOD_Apply* (0x6FC421D0..0x6FC42740)
     * ================================================================== */
    {
      struct {
        const char *siteVa;
        const char *fnVaStr;
        DWORD fnVa;
        const char *name;
        int umodId;
        int s0, s1, s2;
      } umods[5] = {
        {"0x6FC4220F", "0x6FC421D0", 0x6fc421d0u, "MONUMOD_ApplyPoisonEnchantedStats",     0x19, 0x3e, 0x3f, -1},
        {"0x6FC42369", "0x6FC42320", 0x6fc42320u, "MONUMOD_ApplyColdEnchantedStats",       0x17, 0x39, 0x3a, 0x3b},
        {"0x6FC424D9", "0x6FC42490", 0x6fc42490u, "MONUMOD_ApplyColdDamageAndLengthStats", 0x12, 0x36, 0x37, 0x38},
        {"0x6FC4263F", "0x6FC42600", 0x6fc42600u, "MONUMOD_ApplyLightningEnchantedStats",  0x11, 0x32, 0x33, -1},
        {"0x6FC4277F", "0x6FC42740", 0x6fc42740u, "MONUMOD_ApplyFireEnchantedStats",       0x09, 0x30, 0x31, -1},
      };
      DWORD *ml85 = (DWORD *)(*(BYTE **)(pTables + 0xb70) + TEST_LVL * 0x78);
      DWORD origLDmH = ml85[23];
      int ui;
      for (ui = 0; ui < 5; ui++) {
        FnMonUMod fn = (FnMonUMod)GVA(umods[ui].fnVa);
        int out[2][3], sout[2][3];
        int pass, mode;
        for (mode = 0; mode < 2; mode++) {
          ml85[23] = (mode == 0) ? origLDmH : 192u;
          for (pass = 0; pass < 2; pass++) {
            BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
            int (*dst)[3] = (mode == 0) ? out : sout;
            if (!m) { plog("NLPROBE WARN: site4-8[%d] spawn NULL", ui); memset(dst[pass], 0, sizeof(dst[pass])); continue; }
            setStat(m, 0x0c, TEST_LVL, 0);
            setStat(m, umods[ui].s0, 0, 0);
            setStat(m, umods[ui].s1, 0, 0);
            if (umods[ui].s2 >= 0) setStat(m, umods[ui].s2, 0, 0);
            pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
            fn(m, umods[ui].umodId, 0);
            dst[pass][0] = getStat(m, umods[ui].s0, 0);
            dst[pass][1] = getStat(m, umods[ui].s1, 0);
            dst[pass][2] = umods[ui].s2 >= 0 ? getStat(m, umods[ui].s2, 0) : 0;
          }
        }
        ml85[23] = origLDmH;
        fprintf(fp,
                "    \"%s\": {\"fnVa\":\"%s\",\"fn\":\"%s\",\"kind\":\"nonladder\","
                "\"input\":{\"classId\":%d,\"mlvl\":%d,\"umodId\":%d,\"bChampion\":0,\"stats\":[%d,%d,%d],\"sentinelLDmH\":192},"
                "\"nl\":{\"s0\":%d,\"s1\":%d,\"s2\":%d},"
                "\"control\":{\"s0\":%d,\"s1\":%d,\"s2\":%d},"
                "\"sentinelNl\":{\"s0\":%d,\"s1\":%d,\"s2\":%d},"
                "\"sentinelControl\":{\"s0\":%d,\"s1\":%d,\"s2\":%d}},\n",
                umods[ui].siteVa, umods[ui].fnVaStr, umods[ui].name,
                cidBasic, TEST_LVL, umods[ui].umodId, umods[ui].s0, umods[ui].s1, umods[ui].s2,
                out[0][0], out[0][1], out[0][2], out[1][0], out[1][1], out[1][2],
                sout[0][0], sout[0][1], sout[0][2], sout[1][0], sout[1][1], sout[1][2]);
      }
    }

    /* ==================================================================
     * Site #9 (0x6FC438BE): MONUMOD_ApplyChampionGhostlyStats_6FC43850
     * Note: 0x6FC43850 calls 0x6FC42DA0 first, which decrements mlvl by 1
     * (86 -> 85), so starting at TEST_LVL + 1 reads MonLvl[85].
     * ================================================================== */
    {
      FnMonUMod fn = (FnMonUMod)GVA(0x6fc43850u);
      DWORD *ml85 = (DWORD *)(*(BYTE **)(pTables + 0xb70) + TEST_LVL * 0x78);
      DWORD origLDmH = ml85[23];
      int out[2][5] = {{0}}, sout[2][5] = {{0}}; /* physRes, coldMin, coldMax, coldLen, postMlvl */
      int pass, mode;
      for (mode = 0; mode < 2; mode++) {
        ml85[23] = (mode == 0) ? origLDmH : 192u;
        for (pass = 0; pass < 2; pass++) {
          BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
          int (*dst)[5] = (mode == 0) ? out : sout;
          if (!m) { plog("NLPROBE WARN: site9 spawn NULL"); continue; }
          setStat(m, 0x0c, TEST_LVL + 1, 0);
          setStat(m, 0x24, 0, 0); setStat(m, 0x36, 0, 0); setStat(m, 0x37, 0, 0); setStat(m, 0x38, 0, 0);
          pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
          fn(m, 0x25, 1);
          dst[pass][0] = getStat(m, 0x24, 0);
          dst[pass][1] = getStat(m, 0x36, 0);
          dst[pass][2] = getStat(m, 0x37, 0);
          dst[pass][3] = getStat(m, 0x38, 0);
          dst[pass][4] = getStat(m, 0x0c, 0);
        }
      }
      ml85[23] = origLDmH;
      fprintf(fp,
              "    \"0x6FC438BE\": {\"fnVa\":\"0x6FC43850\",\"fn\":\"MONUMOD_ApplyChampionGhostlyStats\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"effectiveMonLvlRow\":%d,\"umodId\":37,\"bBoss\":1,\"sentinelLDmH\":192},"
              "\"nl\":{\"physRes\":%d,\"coldMin\":%d,\"coldMax\":%d,\"coldLen\":%d,\"postMlvl\":%d},"
              "\"control\":{\"physRes\":%d,\"coldMin\":%d,\"coldMax\":%d,\"coldLen\":%d,\"postMlvl\":%d},"
              "\"sentinelNl\":{\"physRes\":%d,\"coldMin\":%d,\"coldMax\":%d,\"coldLen\":%d,\"postMlvl\":%d},"
              "\"sentinelControl\":{\"physRes\":%d,\"coldMin\":%d,\"coldMax\":%d,\"coldLen\":%d,\"postMlvl\":%d}},\n",
              cidBasic, TEST_LVL + 1, TEST_LVL,
              out[0][0], out[0][1], out[0][2], out[0][3], out[0][4],
              out[1][0], out[1][1], out[1][2], out[1][3], out[1][4],
              sout[0][0], sout[0][1], sout[0][2], sout[0][3], sout[0][4],
              sout[1][0], sout[1][1], sout[1][2], sout[1][3], sout[1][4]);
    }

    /* ==================================================================
     * Sites #10 (0x6FC45822) & #11 (0x6FC46755): Splash damage via 0x6FCFE380
     * ================================================================== */
    NL_STEP("site10_11_splash");
    {
      NlHook hkSplash;
      if (!nl_hook_install(&hkSplash, GVA(0x6fcfe380u), 6, nl_on_splash)) {
        plog("NLPROBE WARN: failed to install splash hook at 0x6fcfe380");
      }

      /* #10: MONSTER_OnDeathSuicideMinionExplosion_6FC457D0 */
      {
        FnOnDeath fn = (FnOnDeath)GVA(0x6fc457d0u);
        DWORD *ml85 = (DWORD *)(*(BYTE **)(pTables + 0xb70) + TEST_LVL * 0x78);
        DWORD origLDmH = ml85[23];
        NlDmgCapture cap[2], scap[2];
        DWORD postSeed[2][2] = {{0}}, spostSeed[2][2] = {{0}};
        int pass, mode;
        memset(cap, 0, sizeof(cap));
        memset(scap, 0, sizeof(scap));
        for (mode = 0; mode < 2; mode++) {
          ml85[23] = (mode == 0) ? origLDmH : 192u;
          for (pass = 0; pass < 2; pass++) {
            BYTE *m = nl_spawn_monster(0xffffffffu, cidSuicide, 1, pGame, pRoom, px, py, 12, 0x40);
            if (!m) { plog("NLPROBE WARN: site10 spawn NULL"); continue; }
            setStat(m, 0x0c, TEST_LVL, 0);
            nl_set_seed(m, SEED_LO, SEED_HI);
            memset(&g_nlSplashCap, 0, sizeof(g_nlSplashCap));
            pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
            fn(pGame, m, 0, 0);
            if (mode == 0) {
              cap[pass] = g_nlSplashCap;
              postSeed[pass][0] = *(DWORD *)(m + 0x20); postSeed[pass][1] = *(DWORD *)(m + 0x24);
            } else {
              scap[pass] = g_nlSplashCap;
              spostSeed[pass][0] = *(DWORD *)(m + 0x20); spostSeed[pass][1] = *(DWORD *)(m + 0x24);
            }
          }
        }
        ml85[23] = origLDmH;
        fprintf(fp,
                "    \"0x6FC45822\": {\"fnVa\":\"0x6FC457D0\",\"fn\":\"MONSTER_OnDeathSuicideMinionExplosion\","
                "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"seedLo\":%lu,\"seedHi\":%lu,\"sentinelLDmH\":192},"
                "\"nl\":{\"splash\":",
                cidSuicide, TEST_LVL, SEED_LO, SEED_HI);
        nl_write_dmg_json(fp, &cap[0]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]},\"control\":{\"splash\":", postSeed[0][0], postSeed[0][1]);
        nl_write_dmg_json(fp, &cap[1]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]},\"sentinelNl\":{\"splash\":", postSeed[1][0], postSeed[1][1]);
        nl_write_dmg_json(fp, &scap[0]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]},\"sentinelControl\":{\"splash\":", spostSeed[0][0], spostSeed[0][1]);
        nl_write_dmg_json(fp, &scap[1]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]}},\n", spostSeed[1][0], spostSeed[1][1]);
      }

      /* #11: MONSTER_OnDeathCorpseExplosionScaledByMonLvl_6FC466B0 */
      {
        FnOnDeath fn = (FnOnDeath)GVA(0x6fc466b0u);
        NlDmgCapture cap[2];
        DWORD postSeed[2][2] = {{0}};
        int pass;
        memset(cap, 0, sizeof(cap));
        for (pass = 0; pass < 2; pass++) {
          BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
          if (!m) { plog("NLPROBE WARN: site11 spawn NULL"); continue; }
          setStat(m, 0x0c, TEST_LVL, 0);
          nl_set_seed(m, SEED_LO, SEED_HI);
          memset(&g_nlSplashCap, 0, sizeof(g_nlSplashCap));
          pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
          fn(pGame, m, 0, 0);
          cap[pass] = g_nlSplashCap;
          postSeed[pass][0] = *(DWORD *)(m + 0x20);
          postSeed[pass][1] = *(DWORD *)(m + 0x24);
        }
        fprintf(fp,
                "    \"0x6FC46755\": {\"fnVa\":\"0x6FC466B0\",\"fn\":\"MONSTER_OnDeathCorpseExplosionScaledByMonLvl\","
                "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"seedLo\":%lu,\"seedHi\":%lu},"
                "\"nl\":{\"splash\":",
                cidBasic, TEST_LVL, SEED_LO, SEED_HI);
        nl_write_dmg_json(fp, &cap[0]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]},\"control\":{\"splash\":", postSeed[0][0], postSeed[0][1]);
        nl_write_dmg_json(fp, &cap[1]);
        fprintf(fp, ",\"postSeed\":[%lu,%lu]}},\n", postSeed[1][0], postSeed[1][1]);
      }

      nl_hook_remove(&hkSplash);
    }

    /* ==================================================================
     * Site #12 (0x6FC6E33B): SKILLS_ApplySummonLevelAcAndToHit_6FC6E2A0
     * ================================================================== */
    NL_STEP("site12_13_14_skills");
    {
      int out[2][6] = {{0}}; /* ret, lvl, baseAc, baseTh, fullAc, fullTh */
      int pass;
      for (pass = 0; pass < 2; pass++) {
        BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
        if (!m) { plog("NLPROBE WARN: site12 spawn NULL"); continue; }
        setStat(m, 0x0c, 1, 0);
        setStat(m, 0x1f, 0, 0);
        setStat(m, 0x13, 0, 0);
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        out[pass][0] = nl_call_summon_ac_th(pPlayer, TEST_LVL, pGame, m, 0);
        out[pass][1] = getBaseStat(m, 0x0c, 0);
        out[pass][2] = getBaseStat(m, 0x1f, 0);
        out[pass][3] = getBaseStat(m, 0x13, 0);
        out[pass][4] = getStat(m, 0x1f, 0);
        out[pass][5] = getStat(m, 0x13, 0);
      }
      fprintf(fp,
              "    \"0x6FC6E33B\": {\"fnVa\":\"0x6FC6E2A0\",\"fn\":\"SKILLS_ApplySummonLevelAcAndToHit\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"overrideLevel\":%d,\"levelBonus\":0},"
              "\"nl\":{\"ret\":%d,\"level\":%d,\"ac\":%d,\"toHit\":%d,\"fullAc\":%d,\"fullToHit\":%d},"
              "\"control\":{\"ret\":%d,\"level\":%d,\"ac\":%d,\"toHit\":%d,\"fullAc\":%d,\"fullToHit\":%d}},\n",
              cidBasic, TEST_LVL,
              out[0][0], out[0][1], out[0][2], out[0][3], out[0][4], out[0][5],
              out[1][0], out[1][1], out[1][2], out[1][3], out[1][4], out[1][5]);
    }

    /* ==================================================================
     * Site #13 (0x6FC6F584): SKILLS_SrvDo_CorpseExplosion_6FC6F4D0
     * ================================================================== */
    {
      NlHook hkAura;
      FnSkillDo fn = (FnSkillDo)GVA(0x6fc6f4d0u);
      NlDmgCapture cap[2];
      int rets[2] = {0, 0};
      DWORD postSeed[2][2];
      int pass;
      if (!nl_hook_install(&hkAura, GVA(0x6fcc0c70u), 6, nl_on_aura)) {
        plog("NLPROBE WARN: failed to install aura hook at 0x6fcc0c70");
      }
      memset(cap, 0, sizeof(cap));
      memset(postSeed, 0, sizeof(postSeed));
      for (pass = 0; pass < 2; pass++) {
        BYTE *corpse = nl_spawn_monster(0xffffffffu, cidRevive, 1, pGame, pRoom, px, py, 12, 0x40);
        if (!corpse) { plog("NLPROBE WARN: site13 spawn NULL"); continue; }
        setStat(corpse, 0x0c, TEST_LVL, 0);
        changeMode(corpse, 12);
        toggleState(corpse, 0x68, 0);
        nl_set_seed(corpse, SEED_LO, SEED_HI);
        setTargetUnit(pPath, corpse);
        memset(&g_nlAuraCap, 0, sizeof(g_nlAuraCap));
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        rets[pass] = fn(pGame, pPlayer, 74, 1); /* Necromancer Corpse Explosion slvl 1 */
        cap[pass] = g_nlAuraCap;
        postSeed[pass][0] = *(DWORD *)(corpse + 0x20);
        postSeed[pass][1] = *(DWORD *)(corpse + 0x24);
      }
      setTargetUnit(pPath, NULL);
      nl_hook_remove(&hkAura);
      fprintf(fp,
              "    \"0x6FC6F584\": {\"fnVa\":\"0x6FC6F4D0\",\"fn\":\"SKILLS_SrvDo_CorpseExplosion\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"casterLevel\":%d,"
              "\"skillId\":74,\"skillLevel\":1,\"seedLo\":%lu,\"seedHi\":%lu},"
              "\"nl\":{\"ret\":%d,\"aura\":",
              cidRevive, TEST_LVL, TEST_LVL, SEED_LO, SEED_HI, rets[0]);
      nl_write_dmg_json(fp, &cap[0]);
      fprintf(fp, ",\"postSeed\":[%lu,%lu]},\"control\":{\"ret\":%d,\"aura\":",
              postSeed[0][0], postSeed[0][1], rets[1]);
      nl_write_dmg_json(fp, &cap[1]);
      fprintf(fp, ",\"postSeed\":[%lu,%lu]}},\n", postSeed[1][0], postSeed[1][1]);
    }

    /* ==================================================================
     * Site #14 (0x6FC713F2): SKILLS_SrvDo_MonsterConvert_6FC71340 (Revive, skill 95)
     * ================================================================== */
    {
      FnSkillDo fn = (FnSkillDo)GVA(0x6fc71340u);
      int out[2][5] = {{0}}; /* ret, baseHp, baseMaxHp, fullHp, fullMaxHp */
      int pass;
      for (pass = 0; pass < 2; pass++) {
        BYTE *corpse = nl_spawn_monster(0xffffffffu, cidRevive, 1, pGame, pRoom, px, py, 12, 0x40);
        if (!corpse) { plog("NLPROBE WARN: site14 spawn NULL"); continue; }
        setStat(corpse, 0x0c, TEST_LVL, 0);
        changeMode(corpse, 12);
        toggleState(corpse, 0x68, 0);
        nl_set_seed(corpse, SEED_LO, SEED_HI);
        setStat(pPlayer, 0x06, 1000 << 8, 0);
        setTargetUnit(pPath, corpse);
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        out[pass][0] = fn(pGame, pPlayer, 95, 1); /* Revive slvl 1 */
        out[pass][1] = getBaseStat(corpse, 6, 0);
        out[pass][2] = getBaseStat(corpse, 7, 0);
        out[pass][3] = getStat(corpse, 6, 0);
        out[pass][4] = getStat(corpse, 7, 0);
      }
      setTargetUnit(pPath, NULL);
      fprintf(fp,
              "    \"0x6FC713F2\": {\"fnVa\":\"0x6FC71340\",\"fn\":\"SKILLS_SrvDo_MonsterConvert\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"casterLevel\":%d,"
              "\"skillId\":95,\"skillLevel\":1,\"seedLo\":%lu,\"seedHi\":%lu},"
              "\"nl\":{\"ret\":%d,\"baseHp\":%d,\"baseMaxHp\":%d,\"fullHp\":%d,\"fullMaxHp\":%d},"
              "\"control\":{\"ret\":%d,\"baseHp\":%d,\"baseMaxHp\":%d,\"fullHp\":%d,\"fullMaxHp\":%d}},\n",
              cidRevive, TEST_LVL, TEST_LVL, SEED_LO, SEED_HI,
              out[0][0], out[0][1], out[0][2], out[0][3], out[0][4],
              out[1][0], out[1][1], out[1][2], out[1][3], out[1][4]);
    }

    /* ==================================================================
     * Site #15 (0x6FC93059): CUBE_TransmuteHoradricCubeItems_6FC92FC0
     * 3x Dol (r14) + Chipped Emerald (gcg) -> Hel (r15) [ladder-only in 1.13c]
     * ================================================================== */
    NL_STEP("site15_cube");
    {
      NlHook hkCube;
      BYTE *pInv = *(BYTE **)(pPlayer + 0x60);
      int idDol = nl_find_item_id_by_code(nl_str_to_code4("r14"));
      int idGcg = nl_find_item_id_by_code(nl_str_to_code4("gcg"));
      int idItems[4];
      BYTE *created[4] = {0, 0, 0, 0};
      BYTE dropBuf[0x84];
      NlCubeCapture capNl, capLad;
      int k, ladderOutCount = 0;
      char ladderOutCode[5] = {0};
      int ladderOutId = -1;

      g_nlCubeCount = getCubeCount();
      idItems[0] = idDol; idItems[1] = idDol; idItems[2] = idDol; idItems[3] = idGcg;

      for (k = 0; k < 4; k++) {
        memset(dropBuf, 0, sizeof(dropBuf));
        *(BYTE **)(dropBuf + 0x00) = pPlayer;
        *(BYTE **)(dropBuf + 0x04) = pPlayer + 0x20;
        *(BYTE **)(dropBuf + 0x08) = pGame;
        *(DWORD *)(dropBuf + 0x0c) = 50;
        *(int *)(dropBuf + 0x14) = idItems[k];
        *(DWORD *)(dropBuf + 0x18) = 4;
        *(int *)(dropBuf + 0x1c) = px;
        *(int *)(dropBuf + 0x20) = py;
        *(BYTE **)(dropBuf + 0x24) = pRoom;
        *(WORD *)(dropBuf + 0x2a) = 101;
        *(DWORD *)(dropBuf + 0x30) = 2;
        created[k] = createItemEx(pGame, dropBuf, 0);
        if (created[k]) {
          changeMode(created[k], 0); /* stored */
          setInvPage(created[k], 3); /* cube page */
          placeInGrid(pInv, created[k], k % 3, k / 3, 9, 0, 3);
        }
      }

      if (!nl_hook_install(&hkCube, GVA(0x6fc92220u), 6, nl_on_cube)) {
        plog("NLPROBE WARN: failed to install cube hook at 0x6fc92220");
      }
      /* NL pass: must NOT match */
      memset(&g_nlCubeCap, 0, sizeof(g_nlCubeCap));
      g_nlCubeCap.recipeIdx = -1;
      pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = 0;
      cubeTransmute(pGame, pPlayer);
      capNl = g_nlCubeCap;

      /* Ladder pass: MUST match & transmute 3x r14 + gcg -> r15 */
      memset(&g_nlCubeCap, 0, sizeof(g_nlCubeCap));
      g_nlCubeCap.recipeIdx = -1;
      pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = 1;
      cubeTransmute(pGame, pPlayer);
      capLad = g_nlCubeCap;
      nl_hook_remove(&hkCube);

      /* Inspect remaining cube items */
      {
        typedef BYTE *(WINAPI *FnFirst)(BYTE *);
        typedef BYTE *(WINAPI *FnNext)(BYTE *);
        typedef BYTE *(WINAPI *FnFromNode)(BYTE *);
        typedef BYTE (WINAPI *FnGetPage)(BYTE *);
        typedef BYTE *(WINAPI *FnGetItemsTxt)(int);
        FnFirst firstNode = (FnFirst)GVA(0x6fc2a3dcu);
        FnFromNode fromNode = (FnFromNode)GVA(0x6fc2a46cu);
        FnNext nextNode = (FnNext)GVA(0x6fc2a4ccu);
        FnGetPage getPage = (FnGetPage)GVA(0x6fc2a6c4u);
        FnGetItemsTxt getItems = (FnGetItemsTxt)GVA(0x6fc2a53eu);
        BYTE *nd = firstNode(pInv);
        while (nd) {
          BYTE *it = fromNode(nd);
          nd = nextNode(nd);
          if (it && getPage(it) == 3) {
            int cid = *(int *)(it + 4);
            BYTE *itxt = getItems(cid);
            if (ladderOutCount == 0 && itxt) {
              ladderOutId = cid;
              nl_code4_to_str(*(DWORD *)(itxt + 0x80), ladderOutCode);
            }
            ladderOutCount++;
          }
        }
      }
      fprintf(fp,
              "    \"0x6FC93059\": {\"fnVa\":\"0x6FC92FC0\",\"fn\":\"CUBE_TransmuteHoradricCubeItems\","
              "\"kind\":\"nonladder\",\"input\":{\"itemCodes\":[\"r14\",\"r14\",\"r14\",\"gcg\"],"
              "\"itemClassIds\":[%d,%d,%d,%d]},"
              "\"nl\":{\"matchedCalls\":%d,\"recipeIdx\":%d},"
              "\"control\":{\"matchedCalls\":%d,\"recipeIdx\":%d,\"outputCubeCount\":%d,"
              "\"outputItemClassId\":%d,\"outputItemCode\":\"%s\"}},\n",
              idDol, idDol, idDol, idGcg,
              capNl.count, capNl.recipeIdx,
              capLad.count, capLad.recipeIdx, ladderOutCount, ladderOutId, ladderOutCode);
    }

    /* ==================================================================
     * Site #16 (0x6FC94ED3): MONSTER_StartNeutral_6FC94E60
     * ================================================================== */
    NL_STEP("site16_17_18_19_mon");
    {
      FnStartNeutral fn = (FnStartNeutral)GVA(0x6fc94e60u);
      int delay[2] = {-1, -1};
      DWORD baseFrame = *(DWORD *)(pGame + 0xa8);
      int pass;
      for (pass = 0; pass < 2; pass++) {
        BYTE *m = nl_spawn_monster(0xffffffffu, cidAidel, 1, pGame, pRoom, px, py, 12, 0x40);
        DWORD mc[8];
        int evFrame;
        if (!m) { plog("NLPROBE WARN: site16 spawn NULL"); continue; }
        memset(mc, 0, sizeof(mc));
        mc[0] = 1;
        mc[1] = (DWORD)m;
        /* Advance frame slightly per test? Better: inspect pUnit->pTimerList after clearing mode events (0x6fc94940? Wait: bump pGame+0xa8 by 1000 so new event is strictly max!) */
        *(DWORD *)(pGame + 0xa8) = baseFrame + 1000u + (DWORD)pass * 1000u;
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        fn(pGame, mc);
        evFrame = nl_call_get_max_event_frame(m, 2);
        delay[pass] = evFrame >= 0 ? (evFrame - (int)*(DWORD *)(pGame + 0xa8)) : -1;
      }
      *(DWORD *)(pGame + 0xa8) = baseFrame;
      fprintf(fp,
              "    \"0x6FC94ED3\": {\"fnVa\":\"0x6FC94E60\",\"fn\":\"MONSTER_StartNeutral\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"aidel\":[%u,%u,%u]},"
              "\"nl\":{\"aiDelay\":%d},\"control\":{\"aiDelay\":%d}},\n",
              cidAidel,
              monBase[cidAidel * 0x1a8 + 0x4f],
              monBase[cidAidel * 0x1a8 + 0x50],
              monBase[cidAidel * 0x1a8 + 0x51],
              delay[0], delay[1]);
    }

    /* ==================================================================
     * Site #17 (0x6FC972B7): MONSTER_ApplyElementalDamageAndResistStats_6FC97240
     * Also records sentinel L-TH(H)=5112, L-DM(H)=192 to prove bExpansion (+0x70)
     * is NOT ORed into the MonLvl ladder flag when bGameType=0, bLadder=0!
     * ================================================================== */
    {
      DWORD *ml85 = (DWORD *)(*(BYTE **)(pTables + 0xb70) + TEST_LVL * 0x78);
      DWORD origLThH = ml85[11]; /* col = 2 + (1+2)*3 = 11 = L-TH(H) */
      DWORD origLDmH = ml85[23]; /* col = 2 + (1+6)*3 = 23 = L-DM(H) */
      int out[2][15] = {{0}}, sout[2][15] = {{0}}; /* 0x13,0x15,0x16, 0x30..0x3b */
      int stats[15] = {0x13,0x15,0x16, 0x30,0x31,0x32,0x33,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x3b};
      int pass, si, mode;
      for (mode = 0; mode < 2; mode++) {
        ml85[11] = (mode == 0) ? origLThH : 5112u;
        ml85[23] = (mode == 0) ? origLDmH : 192u;
        for (pass = 0; pass < 2; pass++) {
          BYTE *m = nl_spawn_monster(0xffffffffu, cidElemA1, 1, pGame, pRoom, px, py, 12, 0x40);
          BYTE *sl = m ? getStatListFlag(m, 1) : NULL;
          int (*dst)[15] = (mode == 0) ? out : sout;
          if (!m || !sl) { plog("NLPROBE WARN: site17 spawn/sl NULL (m=%p sl=%p)", m, sl); continue; }
          setStat(m, 0x0c, TEST_LVL, 0);
          setStat(m, 0x64, 1, 0); /* playerCount = 1 */
          nl_set_seed(m, SEED_LO, SEED_HI);
          pGame[0x6a] = 0; *(DWORD *)(pGame + 0x70) = 1; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
          applyElem(m, 4); /* A1 mode */
          for (si = 0; si < 15; si++) dst[pass][si] = getStatListVal(sl, stats[si], 0);
        }
      }
      ml85[11] = origLThH;
      ml85[23] = origLDmH;
      fprintf(fp,
              "    \"0x6FC972B7\": {\"fnVa\":\"0x6FC97240\",\"fn\":\"MONSTER_ApplyElementalDamageAndResistStats\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"mlvl\":%d,\"mode\":4,\"playerCount\":1,"
              "\"bExpansion\":1,\"seedLo\":%lu,\"seedHi\":%lu,\"sentinelLThH\":5112,\"sentinelLDmH\":192,"
              "\"statIds\":[19,21,22,48,49,50,51,52,53,54,55,56,57,58,59]},"
              "\"nl\":{\"stats\":[",
              cidElemA1, TEST_LVL, SEED_LO, SEED_HI);
      for (si = 0; si < 15; si++) fprintf(fp, "%s%d", si ? "," : "", out[0][si]);
      fprintf(fp, "]},\"control\":{\"stats\":[");
      for (si = 0; si < 15; si++) fprintf(fp, "%s%d", si ? "," : "", out[1][si]);
      fprintf(fp, "]},\"sentinelNl\":{\"stats\":[");
      for (si = 0; si < 15; si++) fprintf(fp, "%s%d", si ? "," : "", sout[0][si]);
      fprintf(fp, "]},\"sentinelControl\":{\"stats\":[");
      for (si = 0; si < 15; si++) fprintf(fp, "%s%d", si ? "," : "", sout[1][si]);
      fprintf(fp, "]}},\n");
    }

    /* ==================================================================
     * Site #18 (0x6FCCFFFB): MONSTER_InitStats_6FCCFDB0
     * D2Game:0x6FCCFEE4..0x6FCCFF0B passes pRoom=NULL straight into
     * DUNGEON_GetLevelIdFromRoom(NULL)->0 -> GetLevelMonsterLevel(0,2,1)->1
     * (unlike town level 1 where MonLvl3Ex=0), giving full stock Hell HP & AC divergence!
     * ================================================================== */
    {
      int out[2][6] = {{0}}; /* level(0x0c), hp(6), maxhp(7), ac(0x1f), exp(0x0d), monStatsLvl2 */
      int pass;
      for (pass = 0; pass < 2; pass++) {
        BYTE *m = nl_spawn_monster(0xffffffffu, cidBasic, 1, pGame, pRoom, px, py, 12, 0x40);
        if (!m) { plog("NLPROBE WARN: site18 spawn NULL"); continue; }
        setStat(m, 0x0c, TEST_LVL, 0);
        setStat(m, 6, 0, 0); setStat(m, 7, 0, 0); setStat(m, 0x1f, 0, 0); setStat(m, 0x0d, 0, 0);
        nl_set_seed(m, SEED_LO, SEED_HI);
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x70) = 1; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        nl_call_monster_init_stats(m, pGame, NULL, NULL);
        out[pass][0] = getBaseStat(m, 0x0c, 0);
        out[pass][1] = getBaseStat(m, 6, 0);
        out[pass][2] = getBaseStat(m, 7, 0);
        out[pass][3] = getBaseStat(m, 0x1f, 0);
        out[pass][4] = getBaseStat(m, 0x0d, 0);
        out[pass][5] = (int)*(WORD *)(monBase + cidBasic * 0x1a8 + 0xaa + 4);
      }
      fprintf(fp,
              "    \"0x6FCCFFFB\": {\"fnVa\":\"0x6FCCFDB0\",\"fn\":\"MONSTER_InitStats\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"roomLevelId\":0,\"initialMlvl\":%d,"
              "\"bExpansion\":1,\"seedLo\":%lu,\"seedHi\":%lu,\"monStatsLvl2\":%d},"
              "\"nl\":{\"level\":%d,\"hp\":%d,\"maxHp\":%d,\"ac\":%d,\"exp\":%d},"
              "\"control\":{\"level\":%d,\"hp\":%d,\"maxHp\":%d,\"ac\":%d,\"exp\":%d}},\n",
              cidBasic, TEST_LVL, SEED_LO, SEED_HI, out[0][5],
              out[0][0], out[0][1], out[0][2], out[0][3], out[0][4],
              out[1][0], out[1][1], out[1][2], out[1][3], out[1][4]);
    }

    /* ==================================================================
     * Site #19 (0x6FCFBE41): SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90
     * ================================================================== */
    {
      FnStunEnd fn = (FnStunEnd)GVA(0x6fcfbd90u);
      int delay[2] = {-1, -1};
      DWORD baseFrame = *(DWORD *)(pGame + 0xa8);
      int pass;
      for (pass = 0; pass < 2; pass++) {
        BYTE *m = nl_spawn_monster(0xffffffffu, cidAidel, 1, pGame, pRoom, px, py, 12, 0x40);
        int evFrame;
        if (!m) { plog("NLPROBE WARN: site19 spawn NULL"); continue; }
        toggleState(m, 0x37, 1); /* STATE_STUNNED */
        *(DWORD *)(pGame + 0xa8) = baseFrame + 1000u + (DWORD)pass * 1000u;
        pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = (DWORD)pass;
        fn(m, 0x37, NULL);
        /* 0x6FCFBD90 frees all type=2 events first, then sets exactly one */
        evFrame = nl_call_get_next_event_frame(m, 2);
        delay[pass] = evFrame >= 0 ? (evFrame - (int)*(DWORD *)(pGame + 0xa8)) : -1;
      }
      *(DWORD *)(pGame + 0xa8) = baseFrame;
      fprintf(fp,
              "    \"0x6FCFBE41\": {\"fnVa\":\"0x6FCFBD90\",\"fn\":\"SUNITDMG_OnStunOrFreezeEndNeutralCallback\","
              "\"kind\":\"nonladder\",\"input\":{\"classId\":%d,\"state\":55,\"aidel\":[%u,%u,%u]},"
              "\"nl\":{\"aiDelay\":%d},\"control\":{\"aiDelay\":%d}},\n",
              cidAidel,
              monBase[cidAidel * 0x1a8 + 0x4f],
              monBase[cidAidel * 0x1a8 + 0x50],
              monBase[cidAidel * 0x1a8 + 0x51],
              delay[0], delay[1]);
    }

    /* ==================================================================
     * Realm-Only R1 (0x6FCEFE75): PLAYER_TeleportToCoordsWithRateLimitDelay_6FCEFE40
     * Realm (bGameType=0) vs SP (bGameType=3) when 5 recent actions within 0x8ca frames
     * ================================================================== */
    NL_STEP("realm_only_r1_r2");
    {
      DWORD baseFrame = *(DWORD *)(pGame + 0xa8);
      DWORD origRl[5];
      DWORD origSeedLo = *(DWORD *)(pPlayer + 0x20), origSeedHi = *(DWORD *)(pPlayer + 0x24);
      int retRealm = 0, retSp = 0, delayRealm = -1, delaySp = -1;
      DWORD postRealm[2] = {0, 0}, postSp[2] = {0, 0};
      int k;
      memcpy(origRl, pClient + 0x3c0, sizeof(origRl));

      /* Realm (bGameType=0) */
      *(DWORD *)(pGame + 0xa8) = baseFrame + 5000u;
      for (k = 0; k < 5; k++) *(DWORD *)(pClient + 0x3c0 + k * 4) = *(DWORD *)(pGame + 0xa8) - 10u;
      nl_set_seed(pPlayer, SEED_LO, SEED_HI);
      pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = 0;
      retRealm = nl_call_teleport_ratelimit(pGame, pPlayer, px, py);
      delayRealm = nl_call_get_max_event_frame(pPlayer, 0x0c) - (int)*(DWORD *)(pGame + 0xa8);
      postRealm[0] = *(DWORD *)(pPlayer + 0x20);
      postRealm[1] = *(DWORD *)(pPlayer + 0x24);

      /* SP (bGameType=3) */
      *(DWORD *)(pGame + 0xa8) = baseFrame + 20000u;
      for (k = 0; k < 5; k++) *(DWORD *)(pClient + 0x3c0 + k * 4) = *(DWORD *)(pGame + 0xa8) - 10u;
      nl_set_seed(pPlayer, SEED_LO, SEED_HI);
      pGame[0x6a] = 3; *(DWORD *)(pGame + 0x74) = 0;
      retSp = nl_call_teleport_ratelimit(pGame, pPlayer, px, py);
      delaySp = nl_call_get_max_event_frame(pPlayer, 0x0c) - (int)*(DWORD *)(pGame + 0xa8);
      postSp[0] = *(DWORD *)(pPlayer + 0x20);
      postSp[1] = *(DWORD *)(pPlayer + 0x24);

      memcpy(pClient + 0x3c0, origRl, sizeof(origRl));
      nl_set_seed(pPlayer, origSeedLo, origSeedHi);
      *(DWORD *)(pGame + 0xa8) = baseFrame;
      fprintf(fp,
              "    \"0x6FCEFE75\": {\"fnVa\":\"0x6FCEFE40\",\"fn\":\"PLAYER_TeleportToCoordsWithRateLimitDelay\","
              "\"kind\":\"realm_only\",\"input\":{\"seedLo\":%lu,\"seedHi\":%lu,\"rateLimitExceeded\":true,"
              "\"controlGameType\":3},"
              "\"nl\":{\"ret\":%d,\"delayFrames\":%d,\"postSeed\":[%lu,%lu]},"
              "\"control\":{\"ret\":%d,\"delayFrames\":%d,\"postSeed\":[%lu,%lu]}},\n",
              SEED_LO, SEED_HI,
              retRealm, delayRealm, postRealm[0], postRealm[1],
              retSp, delaySp, postSp[0], postSp[1]);
    }

    /* ==================================================================
     * Realm-Only R2 (0x6FC579BC): GAME_GetEffectivePlayerCount_6FC579A0
     * Realm (bGameType=0) ignores /players 8 ([0x6FD31C1C]=8) vs SP (bGameType=3)
     * ================================================================== */
    {
      DWORD *pPlayersX = (DWORD *)GVA(0x6fd31c1cu);
      DWORD origPx = *pPlayersX;
      int cntRealm, cntSp;
      *pPlayersX = 8;
      pGame[0x6a] = 0; *(DWORD *)(pGame + 0x74) = 0;
      cntRealm = nl_call_get_effective_player_count(pGame);
      pGame[0x6a] = 3; *(DWORD *)(pGame + 0x74) = 0;
      cntSp = nl_call_get_effective_player_count(pGame);
      *pPlayersX = origPx;
      fprintf(fp,
              "    \"0x6FC579BC\": {\"fnVa\":\"0x6FC579A0\",\"fn\":\"GAME_GetEffectivePlayerCount\","
              "\"kind\":\"realm_only\",\"input\":{\"livingPlayers\":1,\"playersXGlobal\":8,\"controlGameType\":3},"
              "\"nl\":{\"effectivePlayers\":%d},\"control\":{\"effectivePlayers\":%d}}\n",
              cntRealm, cntSp);
    }
  }

  fprintf(fp, "  }\n}\n");
  fclose(fp);

  /* Restore game header */
  pGame[0x6a] = origGameType;
  pGame[0x6d] = origDiff;
  *(DWORD *)(pGame + 0x70) = origExp;
  *(DWORD *)(pGame + 0x74) = origLadder;
  LeaveCriticalSection(cs);
  plog("NLPROBE DONE -> probe\\nonladder-branches.json");
}
