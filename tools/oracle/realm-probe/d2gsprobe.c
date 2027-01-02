/*
 * d2gsprobe.exe - minimal stand-in for the original D2GS.exe shell (reverse-engineering oracle).
 *
 * Hosts the unmodified 1.13c game DLLs through the closed-realm host library (d2server.dll) using
 * its documented QueryInterface() / D2GSStart() ABI, so the realm-only paths of D2Game.dll (token
 * check, host-supplied character save, save/leave/close callbacks, C2S/S2C wire streams) can be
 * observed directly with server-side dwGameFrame tagging.
 *
 *   d2gsprobe.exe patch [0] [gameFlags] [opts...]
 *       Snapshot the game DLL images, start the host library, diff the images (what the host
 *       library patched), create one empty realm game and dump the head of its D2GameStrc.
 *   d2gsprobe.exe serve <seconds> [gameFlags] [opts...]
 *       Same, then keep serving TCP 4000. Clients are accepted via FindPlayerToken (unless
 *       rejectToken matches) and probe\<CharName>.d2s is delivered via D2GSSendDatabaseCharacter.
 *       Every callback is logged twice in probe\probe.log ("ENG" = raw D2Game.dll arguments,
 *       "CB" = adapted shell arguments), and structured frame-tagged JSONL records are written to
 *       probe\trace.ndjson (game_created, eng_cb, save_dump, c2s_recv, s2c_send, net_disconnect,
 *       shell_action).
 *
 * Options (space-separated tokens starting at argv[4], or comma-separated inside argv[4]):
 *   seed=<u32>                                  set stock D2Game forced seed [0x6FD2E354]
 *   season=<hi>:<lo>                            override callback +0x54 ladder season FILETIME
 *   playerInfo=<hi>:<lo>                        PLAYERINFO FILETIME passed to #10035
 *   rejectToken=<u32>                           FindPlayerToken returns FALSE for this token
 *   acct=<name>                                 default account name (default: TestAcct)
 *   acctmap=<char1>:<acct1>[;<char2>:<acct2>]   per-character account mapping
 *   kick=<charName|clientId|last>[@<sec>]       call D2GSRemoveClientFromGame
 *   endall[@<sec>]                              call D2GSEndAllGames
 *   chat=<target>:<type>:<color>:<name>:<msg>[@<sec>]  call D2GSSendClientChatMessage
 *
 * gameFlags: 0x00000004 base | 0x00100000 expansion | 0x00200000 ladder | 0x00000800 hardcore |
 *            difficulty << 12. Output: probe\probe.log and probe\trace.ndjson next to the exe.
 *
 * Must be linked against d2server.dll (static import): Storm.dll, a static import of
 * d2server.dll, has to be mapped at process start. When Storm is brought in by LoadLibrary its
 * DllMain poisons the MPQ crypt table and every MPQ lookup fails.
 */
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <ctype.h>

#undef FASTCALL
#define FASTCALL __attribute__((fastcall))

/* ---------------------------------------------------------------- compact SHA-256 */
typedef struct {
  DWORD state[8];
  unsigned long long bitlen;
  BYTE data[64];
  DWORD datalen;
} Sha256Ctx;

static const DWORD K256[64] = {
  0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
  0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
  0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
  0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
  0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
  0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
  0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
  0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

#define ROTR32(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

static void sha256_transform(Sha256Ctx *ctx, const BYTE data[64]) {
  DWORD m[64], a, b, c, d, e, f, g, h, t1, t2;
  int i;
  for (i = 0; i < 16; i++) {
    m[i] = ((DWORD)data[i * 4] << 24) | ((DWORD)data[i * 4 + 1] << 16) |
           ((DWORD)data[i * 4 + 2] << 8) | ((DWORD)data[i * 4 + 3]);
  }
  for (i = 16; i < 64; i++) {
    DWORD s0 = ROTR32(m[i - 15], 7) ^ ROTR32(m[i - 15], 18) ^ (m[i - 15] >> 3);
    DWORD s1 = ROTR32(m[i - 2], 17) ^ ROTR32(m[i - 2], 19) ^ (m[i - 2] >> 10);
    m[i] = m[i - 16] + s0 + m[i - 7] + s1;
  }
  a = ctx->state[0]; b = ctx->state[1]; c = ctx->state[2]; d = ctx->state[3];
  e = ctx->state[4]; f = ctx->state[5]; g = ctx->state[6]; h = ctx->state[7];
  for (i = 0; i < 64; i++) {
    DWORD S1 = ROTR32(e, 6) ^ ROTR32(e, 11) ^ ROTR32(e, 25);
    DWORD ch = (e & f) ^ ((~e) & g);
    DWORD S0 = ROTR32(a, 2) ^ ROTR32(a, 13) ^ ROTR32(a, 22);
    DWORD maj = (a & b) ^ (a & c) ^ (b & c);
    t1 = h + S1 + ch + K256[i] + m[i];
    t2 = S0 + maj;
    h = g; g = f; f = e; e = d + t1;
    d = c; c = b; b = a; a = t1 + t2;
  }
  ctx->state[0] += a; ctx->state[1] += b; ctx->state[2] += c; ctx->state[3] += d;
  ctx->state[4] += e; ctx->state[5] += f; ctx->state[6] += g; ctx->state[7] += h;
}

static void sha256_hex(const BYTE *buf, DWORD len, char out[65]) {
  Sha256Ctx ctx;
  DWORD i;
  BYTE hash[32];
  ctx.datalen = 0;
  ctx.bitlen = 0;
  ctx.state[0] = 0x6a09e667u; ctx.state[1] = 0xbb67ae85u;
  ctx.state[2] = 0x3c6ef372u; ctx.state[3] = 0xa54ff53au;
  ctx.state[4] = 0x510e527fu; ctx.state[5] = 0x9b05688cu;
  ctx.state[6] = 0x1f83d9abu; ctx.state[7] = 0x5be0cd19u;
  for (i = 0; i < len; i++) {
    ctx.data[ctx.datalen++] = buf[i];
    if (ctx.datalen == 64) {
      sha256_transform(&ctx, ctx.data);
      ctx.bitlen += 512;
      ctx.datalen = 0;
    }
  }
  ctx.bitlen += (unsigned long long)ctx.datalen * 8ULL;
  i = ctx.datalen;
  if (ctx.datalen < 56) {
    ctx.data[i++] = 0x80;
    while (i < 56) ctx.data[i++] = 0x00;
  } else {
    ctx.data[i++] = 0x80;
    while (i < 64) ctx.data[i++] = 0x00;
    sha256_transform(&ctx, ctx.data);
    memset(ctx.data, 0, 56);
  }
  for (i = 0; i < 8; i++) {
    ctx.data[63 - i] = (BYTE)((ctx.bitlen >> (i * 8)) & 0xff);
  }
  sha256_transform(&ctx, ctx.data);
  for (i = 0; i < 8; i++) {
    hash[i * 4 + 0] = (BYTE)((ctx.state[i] >> 24) & 0xff);
    hash[i * 4 + 1] = (BYTE)((ctx.state[i] >> 16) & 0xff);
    hash[i * 4 + 2] = (BYTE)((ctx.state[i] >> 8) & 0xff);
    hash[i * 4 + 3] = (BYTE)(ctx.state[i] & 0xff);
  }
  for (i = 0; i < 32; i++) sprintf(out + i * 2, "%02x", hash[i]);
  out[64] = 0;
}

/* ---------------------------------------------------------------- logging & frame state */
static FILE *g_log;
static FILE *g_trace;
static CRITICAL_SECTION g_logcs;
static DWORD g_t0;
static DWORD g_tServe;

static BYTE *volatile g_pGame = NULL;
static volatile LONG g_gameClosed = 0;
static volatile DWORD g_lastGameFrame = 0;
static volatile LONG g_saveSeq = 0;

static DWORD current_game_frame(void) {
  BYTE *pg = g_pGame;
  if (!pg || g_gameClosed) return g_lastGameFrame;
  {
    DWORD f = *(volatile DWORD *)(pg + 0xa8);
    g_lastGameFrame = f;
    return f;
  }
}

static void plog(const char *fmt, ...) {
  va_list ap;
  DWORD frame = current_game_frame();
  EnterCriticalSection(&g_logcs);
  fprintf(g_log, "[%7lu t%04lx F=%lu] ", GetTickCount() - g_t0, GetCurrentThreadId(), frame);
  va_start(ap, fmt);
  vfprintf(g_log, fmt, ap);
  va_end(ap);
  fputc('\n', g_log);
  fflush(g_log);
  LeaveCriticalSection(&g_logcs);
}

static void tlog_raw(const char *jsonLine) {
  if (!g_trace) return;
  EnterCriticalSection(&g_logcs);
  fputs(jsonLine, g_trace);
  fputc('\n', g_trace);
  fflush(g_trace);
  LeaveCriticalSection(&g_logcs);
}

static void json_escape(char *dst, size_t dstSz, const char *src) {
  size_t o = 0;
  if (!dstSz) return;
  if (!src) {
    dst[0] = 0;
    return;
  }
  while (*src && o + 6 < dstSz) {
    unsigned char ch = (unsigned char)*src++;
    if (ch == '"' || ch == '\\') {
      dst[o++] = '\\';
      dst[o++] = (char)ch;
    } else if (ch == '\n') {
      dst[o++] = '\\';
      dst[o++] = 'n';
    } else if (ch == '\r') {
      dst[o++] = '\\';
      dst[o++] = 'r';
    } else if (ch == '\t') {
      dst[o++] = '\\';
      dst[o++] = 't';
    } else if (ch < 0x20 || ch > 0x7e) {
      o += (size_t)sprintf(dst + o, "\\u%04x", (unsigned)ch);
    } else {
      dst[o++] = (char)ch;
    }
  }
  dst[o] = 0;
}

static void hexrun_limit(char *out, const BYTE *p, DWORD n, DWORD maxBytes) {
  DWORD i;
  if (n > maxBytes) n = maxBytes;
  for (i = 0; i < n; i++) sprintf(out + i * 2, "%02x", p[i]);
  out[n * 2] = 0;
}

static void hexrun(char *out, const BYTE *p, DWORD n) {
  hexrun_limit(out, p, n, 48);
}

/* ---------------------------------------------------------------- CLI configuration */
static int g_hasSeed = 0;
static DWORD g_forcedSeed = 0;

static DWORD g_seasonHi = 0;
static DWORD g_seasonLo = 0;

static DWORD g_playerInfoHi = 0x01d00000u;
static DWORD g_playerInfoLo = 0x4d41524bu; /* 'MARK' */

static int g_hasRejectToken = 0;
static DWORD g_rejectToken = 0;
static int g_persistSaves = 0;

static char g_defaultAcct[32] = "TestAcct";

typedef struct {
  char charName[32];
  char acctName[32];
} AcctMapping;
static AcctMapping g_acctMap[16];
static int g_acctMapCount = 0;

typedef enum {
  ACT_KICK = 1,
  ACT_ENDALL = 2,
  ACT_CHAT = 3,
  ACT_NLPROBE = 4,
} SchedKind;

typedef struct {
  SchedKind kind;
  int hasTime;
  DWORD atMs;
  int fired;
  char target[32];
  DWORD chatType;
  DWORD chatColor;
  char chatName[32];
  char chatMsg[256];
} SchedAction;

static SchedAction g_sched[16];
static int g_schedCount = 0;

typedef struct {
  DWORD clientId;
  char charName[32];
  char acctName[32];
} TrackedClient;

static TrackedClient g_clients[64];
static int g_clientCount = 0;

static int parse_u32_pair(const char *s, DWORD *hiOut, DWORD *loOut) {
  const char *colon = strchr(s, ':');
  char tmp[64];
  size_t n;
  if (!colon) return 0;
  n = (size_t)(colon - s);
  if (n >= sizeof(tmp)) return 0;
  memcpy(tmp, s, n);
  tmp[n] = 0;
  *hiOut = strtoul(tmp, NULL, 0);
  *loOut = strtoul(colon + 1, NULL, 0);
  return 1;
}

static void parse_acctmap(const char *spec) {
  char buf[512];
  char *p, *tok;
  lstrcpynA(buf, spec, sizeof(buf));
  p = buf;
  while (p && *p && g_acctMapCount < 16) {
    char *sep = strchr(p, ';');
    char *colon;
    if (sep) *sep = 0;
    tok = p;
    colon = strchr(tok, ':');
    if (!colon) colon = strchr(tok, '=');
    if (colon) {
      *colon = 0;
      lstrcpynA(g_acctMap[g_acctMapCount].charName, tok, 32);
      lstrcpynA(g_acctMap[g_acctMapCount].acctName, colon + 1, 32);
      g_acctMapCount++;
    }
    p = sep ? (sep + 1) : NULL;
  }
}

static const char *lookup_account_for_char(const char *charName) {
  int i;
  for (i = 0; i < g_acctMapCount; i++) {
    if (lstrcmpiA(g_acctMap[i].charName, charName) == 0) {
      return g_acctMap[i].acctName;
    }
  }
  return g_defaultAcct;
}

static void parse_one_option(const char *opt) {
  if (!opt || !*opt) return;
  if (!strncmp(opt, "seed=", 5)) {
    g_hasSeed = 1;
    g_forcedSeed = strtoul(opt + 5, NULL, 0);
  } else if (!strncmp(opt, "season=", 7)) {
    parse_u32_pair(opt + 7, &g_seasonHi, &g_seasonLo);
  } else if (!strncmp(opt, "playerInfo=", 11)) {
    parse_u32_pair(opt + 11, &g_playerInfoHi, &g_playerInfoLo);
  } else if (!strncmp(opt, "rejectToken=", 12)) {
    g_hasRejectToken = 1;
    g_rejectToken = strtoul(opt + 12, NULL, 0);
  } else if (!strcmp(opt, "persistSaves")) {
    g_persistSaves = 1;
  } else if (!strncmp(opt, "acct=", 5)) {
    lstrcpynA(g_defaultAcct, opt + 5, sizeof(g_defaultAcct));
  } else if (!strncmp(opt, "acctmap=", 8)) {
    parse_acctmap(opt + 8);
  } else if (!strcmp(opt, "kick") || !strncmp(opt, "kick=", 5)) {
    if (g_schedCount < 16) {
      SchedAction *a = &g_sched[g_schedCount++];
      const char *val = (!strcmp(opt, "kick")) ? "last" : (opt + 5);
      const char *at = strchr(val, '@');
      memset(a, 0, sizeof(*a));
      a->kind = ACT_KICK;
      if (at) {
        size_t n = (size_t)(at - val);
        if (n >= sizeof(a->target)) n = sizeof(a->target) - 1;
        memcpy(a->target, val, n);
        a->target[n] = 0;
        a->hasTime = 1;
        a->atMs = (DWORD)(atof(at + 1) * 1000.0);
      } else {
        lstrcpynA(a->target, val, sizeof(a->target));
      }
    }
  } else if (!strcmp(opt, "endall") || !strncmp(opt, "endall@", 7)) {
    if (g_schedCount < 16) {
      SchedAction *a = &g_sched[g_schedCount++];
      memset(a, 0, sizeof(*a));
      a->kind = ACT_ENDALL;
      if (!strncmp(opt, "endall@", 7)) {
        a->hasTime = 1;
        a->atMs = (DWORD)(atof(opt + 7) * 1000.0);
      }
    }
  } else if (!strncmp(opt, "chat=", 5)) {
    if (g_schedCount < 16) {
      SchedAction *a = &g_sched[g_schedCount++];
      char tmp[384];
      char *c1, *c2, *c3, *c4, *at;
      memset(a, 0, sizeof(*a));
      a->kind = ACT_CHAT;
      lstrcpynA(tmp, opt + 5, sizeof(tmp));
      at = strrchr(tmp, '@');
      if (at && isdigit((unsigned char)at[1])) {
        *at = 0;
        a->hasTime = 1;
        a->atMs = (DWORD)(atof(at + 1) * 1000.0);
      }
      c1 = strchr(tmp, ':');
      c2 = c1 ? strchr(c1 + 1, ':') : NULL;
      c3 = c2 ? strchr(c2 + 1, ':') : NULL;
      c4 = c3 ? strchr(c3 + 1, ':') : NULL;
      if (c1 && c2 && c3 && c4) {
        *c1 = *c2 = *c3 = *c4 = 0;
        lstrcpynA(a->target, tmp, sizeof(a->target));
        a->chatType = strtoul(c1 + 1, NULL, 0);
        a->chatColor = strtoul(c2 + 1, NULL, 0);
        lstrcpynA(a->chatName, c3 + 1, sizeof(a->chatName));
        lstrcpynA(a->chatMsg, c4 + 1, sizeof(a->chatMsg));
      } else {
        g_schedCount--;
      }
    }
  } else if (!strncmp(opt, "nlprobe", 7) && (opt[7] == 0 || opt[7] == '@')) {
    if (g_schedCount < 16) {
      SchedAction *a = &g_sched[g_schedCount++];
      memset(a, 0, sizeof(*a));
      a->kind = ACT_NLPROBE;
      if (opt[7] == '@' && isdigit((unsigned char)opt[8])) {
        a->hasTime = 1;
        a->atMs = (DWORD)(atof(opt + 8) * 1000.0);
      }
    }
  }
}

static void parse_options(int argc, char **argv) {
  int i;
  for (i = 4; i < argc; i++) {
    /* Allow legacy comma-separated argv[4] (e.g. "kick,endall") unless option is chat=... */
    if (!strncmp(argv[i], "chat=", 5) || !strncmp(argv[i], "acctmap=", 8)) {
      parse_one_option(argv[i]);
    } else if (strchr(argv[i], ',')) {
      char buf[512];
      char *p = buf;
      lstrcpynA(buf, argv[i], sizeof(buf));
      while (p && *p) {
        char *comma = strchr(p, ',');
        if (comma) *comma = 0;
        parse_one_option(p);
        p = comma ? (comma + 1) : NULL;
      }
    } else {
      parse_one_option(argv[i]);
    }
  }
}

static DWORD resolve_client_target(const char *target) {
  int i;
  DWORD res = 0;
  EnterCriticalSection(&g_logcs);
  if (!target || !*target || !lstrcmpiA(target, "last")) {
    if (g_clientCount > 0) res = g_clients[g_clientCount - 1].clientId;
  } else if (isdigit((unsigned char)target[0])) {
    res = strtoul(target, NULL, 0);
  } else {
    for (i = g_clientCount - 1; i >= 0; i--) {
      if (!lstrcmpiA(g_clients[i].charName, target)) {
        res = g_clients[i].clientId;
        break;
      }
    }
  }
  LeaveCriticalSection(&g_logcs);
  return res;
}

/* ---------------------------------------------------------------- module snapshots */
typedef struct {
  char name[16];
  DWORD rva, size, chars;
  BYTE *copy;
} SecSnap;
typedef struct {
  const char *dll;
  HMODULE h;
  DWORD prefBase;
  int nsec;
  SecSnap sec[12];
} ModSnap;

static ModSnap g_mods[] = {
  {"Fog.dll"}, {"Storm.dll"}, {"D2Lang.dll"}, {"D2CMP.dll"}, {"D2Common.dll"}, {"D2Net.dll"},
  {"D2gfx.dll"}, {"D2Win.dll"}, {"D2sound.dll"}, {"D2Game.dll"}, {"D2Client.dll"},
};
#define NMODS (sizeof(g_mods) / sizeof(g_mods[0]))

static HMODULE g_hServer;
static DWORD g_serverSize;

static DWORD file_pref_base(const char *dll) {
  FILE *f = fopen(dll, "rb");
  DWORD pe = 0, base = 0;
  if (!f) return 0;
  fseek(f, 0x3c, SEEK_SET);
  fread(&pe, 4, 1, f);
  fseek(f, pe + 24 + 28, SEEK_SET);
  fread(&base, 4, 1, f);
  fclose(f);
  return base;
}

static void snapshot_all(void) {
  unsigned i;
  for (i = 0; i < NMODS; i++) {
    ModSnap *m = &g_mods[i];
    IMAGE_DOS_HEADER *dos;
    IMAGE_NT_HEADERS *nt;
    IMAGE_SECTION_HEADER *sh;
    int s;
    m->h = GetModuleHandleA(m->dll);
    if (!m->h) continue;
    m->prefBase = file_pref_base(m->dll);
    dos = (IMAGE_DOS_HEADER *)m->h;
    nt = (IMAGE_NT_HEADERS *)((BYTE *)m->h + dos->e_lfanew);
    sh = IMAGE_FIRST_SECTION(nt);
    m->nsec = nt->FileHeader.NumberOfSections;
    if (m->nsec > 12) m->nsec = 12;
    for (s = 0; s < m->nsec; s++) {
      SecSnap *ss = &m->sec[s];
      memcpy(ss->name, sh[s].Name, 8);
      ss->name[8] = 0;
      ss->rva = sh[s].VirtualAddress;
      ss->size = sh[s].Misc.VirtualSize;
      ss->chars = sh[s].Characteristics;
      ss->copy = (BYTE *)malloc(ss->size);
      memcpy(ss->copy, (BYTE *)m->h + ss->rva, ss->size);
    }
    plog("SNAP %s loaded=%p preferred=%08lx sections=%d", m->dll, m->h, m->prefBase, m->nsec);
  }
}

static void diff_all(void) {
  unsigned i;
  DWORD sLo = (DWORD)g_hServer, sHi = sLo + g_serverSize;
  for (i = 0; i < NMODS; i++) {
    ModSnap *m = &g_mods[i];
    int s;
    if (!m->h) continue;
    for (s = 0; s < m->nsec; s++) {
      SecSnap *ss = &m->sec[s];
      BYTE *live = (BYTE *)m->h + ss->rva;
      int writable = (ss->chars & IMAGE_SCN_MEM_WRITE) != 0;
      DWORD k = 0, nd = 0;
      if (!writable) {
        while (k < ss->size) {
          if (live[k] != ss->copy[k]) {
            DWORD e = k, last = k;
            char a[100], b[100];
            while (e < ss->size && e - last <= 3) {
              if (live[e] != ss->copy[e]) last = e;
              e++;
            }
            hexrun(a, ss->copy + k, last - k + 1);
            hexrun(b, live + k, last - k + 1);
            plog("PATCH %s %s va=%08lx len=%lu old=%s new=%s", m->dll, ss->name,
                 m->prefBase + ss->rva + k, last - k + 1, a, b);
            k = last + 1;
            nd++;
          } else {
            k++;
          }
        }
        plog("SECTION %s %s read-only runs=%lu", m->dll, ss->name, nd);
      } else {
        DWORD changed = 0;
        for (k = 0; k + 4 <= ss->size; k += 4) {
          DWORD nv = *(DWORD *)(live + k), ov = *(DWORD *)(ss->copy + k);
          if (nv != ov) {
            changed++;
            if (nv >= sLo && nv < sHi) {
              plog("PTR   %s %s va=%08lx old=%08lx new=%08lx (-> d2server+%05lx)", m->dll, ss->name,
                   m->prefBase + ss->rva + k, ov, nv, nv - sLo);
              nd++;
            }
          }
        }
        plog("SECTION %s %s writable changedDwords=%lu ptrsIntoServer=%lu", m->dll, ss->name,
             changed, nd);
      }
    }
  }
}

/* ---------------------------------------------------------------- d2server ABI */
typedef struct {
  void *fpCloseGame, *fpLeaveGame, *fpGetDatabaseCharacter, *fpSaveDatabaseCharacter;
  void *fpServerLogMessage, *fpEnterGame, *fpFindPlayerToken, *fpSaveDatabaseGuild;
  void *fpUnlockDatabaseCharacter, *fpReserved1, *fpUpdateCharacterLadder;
  void *fpUpdateGameInformation, *fpReserved2, *fpSetGameData, *fpRelockDatabaseCharacter;
  void *fpLoadComplete;
  void *fpReservedDebug[10];
} EVENTCALLBACKTABLE;

typedef void(__cdecl *EventLogFunc)(LPCSTR lpModule, LPCSTR lpFormat, ...);

typedef struct {
  LPCSTR szVersion;
  DWORD dwLibVersion;
  BOOL bStop;
  BOOL bIsNT;
  BOOL bEnablePatch;
  HANDLE hEventInited;
  EventLogFunc fpEventLog;
  FARPROC fpErrorHandle;
  EVENTCALLBACKTABLE *fpCallback;
  BOOL bPreCache;
  DWORD dwIdleSleep, dwBusySleep, dwMaxGame, dwMaxPacketPerSecond;
  DWORD dwGSId, dwACVersion, dwCheckSum0, dwRealCheckSumCount;
  DWORD dwCheckSumArray[16];
  DWORD dwGameDifficultyCount[3][2];
} D2GSINFO;

typedef struct {
  DWORD PlayerMark, dwReserved;
  char CharName[16];
  char AcctName[16];
} PLAYERINFO;

typedef struct {
  DWORD Reserved;
  LPCSTR D2GSLibVer;
  DWORD(__stdcall *D2GSStart)(LPVOID);
  BOOL(__stdcall *D2GSSendDatabaseCharacter)(DWORD dwClientId, LPVOID lpSaveData, DWORD dwSize,
                                             DWORD dwTotalSize, BOOL bLock, DWORD dwReserved1,
                                             PLAYERINFO *lpPlayerInfo, DWORD dwReserved2);
  VOID(__stdcall *D2GSRemoveClientFromGame)(DWORD dwClientId);
  BOOL(__stdcall *D2GSNewEmptyGame)(LPCSTR, LPCSTR, LPCSTR, DWORD, BYTE, BYTE, BYTE, LPWORD);
  VOID(__stdcall *D2GSEndAllGames)(VOID);
  DWORD(__stdcall *D2GSSendClientChatMessage)(DWORD, DWORD, DWORD, LPCSTR, LPCSTR);
  BOOL(__stdcall *D2GSSetTickCount)(int);
  BOOL(__stdcall *D2GSSetACData)(LPCSTR);
  DWORD D2GSUnknown1;
  BOOL(__stdcall *D2GSLoadConfig)(LPCSTR);
  DWORD(__stdcall *D2GSAfterEnd)(void);
  void *(__stdcall *D2GSInitConfig)(void);
  DWORD D2GSDebugGetGameInfo;
  DWORD(__stdcall *D2GSCheckTickCount)(DWORD);
} D2GSINTERFACE;

static D2GSINTERFACE *g_if;
extern __declspec(dllimport) D2GSINTERFACE *__cdecl QueryInterface(void);
static D2GSINFO g_info;
static EVENTCALLBACKTABLE g_cb;
static int g_serve;

typedef struct {
  volatile LONG used;
  DWORD clientId;
  char charName[32], acct[32];
} Pending;
static Pending g_pending[16];

#define RET() ((unsigned long)__builtin_return_address(0))
static const char *S(const char *p) { return (p && !IsBadStringPtrA(p, 64)) ? p : "(null)"; }
static int readable_ptr(const void *p, DWORD sz) { return p && (DWORD)p > 0x10000u && !IsBadReadPtr(p, sz); }

/* ---------------------------------------------------------------- shell callbacks */
static void FASTCALL cbCloseGame(DWORD wGameId, DWORD a2, DWORD dwTotalEnter, DWORD dwGameLife) {
  plog("CB CloseGame gameId=%lu a2=%lu totalEnter=%lu gameLife=%lu ret=%08lx", wGameId & 0xffff, a2,
       dwTotalEnter, dwGameLife, RET());
}

static void FASTCALL cbLeaveGame(DWORD *lpGameData, DWORD wGameId, DWORD wCharClass, DWORD dwCharLevel,
                                 DWORD dwExpLow, DWORD dwExpHigh, DWORD wCharStatus, LPCSTR lpCharName,
                                 LPCSTR lpCharPortrait, BOOL bUnlock, DWORD dwZero1, DWORD dwZero2,
                                 LPCSTR lpAccountName, DWORD PlayerData, DWORD PlayerMark) {
  char hx[80] = "";
  if (lpCharPortrait && !IsBadReadPtr(lpCharPortrait, 34)) hexrun(hx, (const BYTE *)lpCharPortrait, 34);
  plog("CB LeaveGame gameData=%p gameId=%lu class=%lu level=%lu expLow=%lu expHigh=%lu status=%04lx "
       "char=%s portrait=%s unlock=%d z1=%lu z2=%lu acct=%s playerData=%08lx mark=%08lx ret=%08lx",
       lpGameData, wGameId & 0xffff, wCharClass & 0xffff, dwCharLevel, dwExpLow, dwExpHigh,
       wCharStatus & 0xffff, S(lpCharName), hx, bUnlock, dwZero1, dwZero2, S(lpAccountName), PlayerData,
       PlayerMark, RET());
}

static void FASTCALL cbGetDatabaseCharacter(DWORD *lpGameData, LPCSTR lpCharName, DWORD dwClientId,
                                            LPCSTR lpAccountName) {
  int i;
  const char *cn = S(lpCharName);
  const char *ac = S(lpAccountName);
  plog("CB GetDatabaseCharacter gameData=%p char=%s clientId=%lu acct=%s ret=%08lx", lpGameData,
       cn, dwClientId, ac, RET());
  EnterCriticalSection(&g_logcs);
  if (g_clientCount < 64) {
    g_clients[g_clientCount].clientId = dwClientId;
    lstrcpynA(g_clients[g_clientCount].charName, cn, 32);
    lstrcpynA(g_clients[g_clientCount].acctName, ac, 32);
    g_clientCount++;
  }
  LeaveCriticalSection(&g_logcs);
  for (i = 0; i < 16; i++) {
    if (InterlockedCompareExchange(&g_pending[i].used, 1, 0) == 0) {
      g_pending[i].clientId = dwClientId;
      lstrcpynA(g_pending[i].charName, cn, 32);
      lstrcpynA(g_pending[i].acct, ac, 32);
      InterlockedExchange(&g_pending[i].used, 2);
      break;
    }
  }
}

static void FASTCALL cbSaveDatabaseCharacter(DWORD *lpGameData, LPCSTR lpCharName, LPCSTR lpAccountName,
                                             LPVOID lpSaveData, DWORD dwSize, DWORD PlayerData) {
  char hx[80] = "", path[260], fname[128], sha[65] = "";
  char ec[64], ea[64], ef[160], jbuf[640];
  DWORD frame = current_game_frame();
  LONG seq = InterlockedIncrement(&g_saveSeq);
  FILE *f;
  const char *cn = S(lpCharName);
  const char *ac = S(lpAccountName);
  if (lpSaveData && !IsBadReadPtr(lpSaveData, 24)) hexrun(hx, (const BYTE *)lpSaveData, 24);
  plog("CB SaveDatabaseCharacter gameData=%p char=%s acct=%s data=%p size=%lu head=%s playerData=%08lx "
       "seq=%ld ret=%08lx",
       lpGameData, cn, ac, lpSaveData, dwSize, hx, PlayerData, seq, RET());
  fname[0] = 0;
  if (lpSaveData && dwSize && dwSize < 0x10000 && !IsBadReadPtr(lpSaveData, dwSize)) {
    sha256_hex((const BYTE *)lpSaveData, dwSize, sha);
    sprintf(fname, "out-%s-%ld.save.bin", cn, seq);
    sprintf(path, "probe\\%s", fname);
    f = fopen(path, "wb");
    if (f) {
      fwrite(lpSaveData, 1, dwSize, f);
      fclose(f);
    }
    if (g_persistSaves && dwSize > 2) {
      char d2sPath[260];
      FILE *df;
      sprintf(d2sPath, "probe\\%s.d2s", cn);
      df = fopen(d2sPath, "wb");
      if (df) {
        fwrite(((const BYTE *)lpSaveData) + 2, 1, dwSize - 2, df);
        fclose(df);
      }
    }
  }
  json_escape(ec, sizeof(ec), cn);
  json_escape(ea, sizeof(ea), ac);
  json_escape(ef, sizeof(ef), fname);
  sprintf(jbuf,
          "{\"kind\":\"save_dump\",\"frame\":%lu,\"seq\":%ld,\"char\":\"%s\",\"acct\":\"%s\","
          "\"size\":%lu,\"file\":\"%s\",\"sha256\":\"%s\",\"playerData\":\"0x%08lx\"}",
          frame, seq, ec, ea, dwSize, ef, sha, PlayerData);
  tlog_raw(jbuf);
}

static void __cdecl cbServerLogMessage(DWORD dwCount, LPCSTR lpFormat, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, lpFormat);
  _vsnprintf(buf, sizeof(buf) - 1, S(lpFormat), ap);
  va_end(ap);
  buf[sizeof(buf) - 1] = 0;
  plog("CB ServerLogMessage count=%lu msg=%s", dwCount, buf);
}

static void FASTCALL cbEnterGame(DWORD wGameId, LPCSTR lpCharName, DWORD wCharClass, DWORD dwCharLevel,
                                 DWORD dwZero) {
  plog("CB EnterGame gameId=%lu char=%s class=%lu level=%lu zero=%lu ret=%08lx", wGameId & 0xffff,
       S(lpCharName), wCharClass & 0xffff, dwCharLevel, dwZero, RET());
}

static BOOL FASTCALL cbFindPlayerToken(LPCSTR lpCharName, DWORD dwToken, DWORD wGameId,
                                       LPSTR lpAccountName, DWORD *lpPlayerData, void *u1, void *u2) {
  const char *cn = S(lpCharName);
  const char *acct = lookup_account_for_char(cn);
  plog("CB FindPlayerToken char=%s token=%08lx gameId=%lu acctBuf=%p playerDataPtr=%p u1=%p u2=%p "
       "ret=%08lx",
       cn, dwToken, wGameId & 0xffff, lpAccountName, lpPlayerData, u1, u2, RET());
  if (!g_serve) return FALSE;
  if (g_hasRejectToken && dwToken == g_rejectToken) {
    plog("CB FindPlayerToken REJECTED token=%08lx", dwToken);
    return FALSE;
  }
  if (lpAccountName) lstrcpyA(lpAccountName, acct);
  if (lpPlayerData) *lpPlayerData = 0x50524f42u; /* 'PROB' marker */
  return TRUE;
}

static void FASTCALL cbSaveDatabaseGuild(DWORD a, DWORD b, DWORD c) {
  plog("CB SaveDatabaseGuild %08lx %08lx %08lx ret=%08lx", a, b, c, RET());
}

static void FASTCALL cbUnlockDatabaseCharacter(DWORD *lpGameData, LPCSTR lpCharName, LPCSTR lpAccountName) {
  plog("CB UnlockDatabaseCharacter gameData=%p char=%s acct=%s ret=%08lx", lpGameData, S(lpCharName),
       S(lpAccountName), RET());
}

static void FASTCALL cbReserved1(DWORD a, DWORD b) { plog("CB Reserved1 %08lx %08lx ret=%08lx", a, b, RET()); }

static void FASTCALL cbUpdateCharacterLadder(LPCSTR lpCharName, DWORD wCharClass, DWORD dwCharLevel,
                                             DWORD dwCharExpLow, DWORD dwCharExpHigh, DWORD wCharStatus,
                                             DWORD PlayerMark) {
  plog("CB UpdateCharacterLadder char=%s class=%lu level=%lu expLow=%lu expHigh=%lu status=%04lx "
       "mark=%08lx ret=%08lx",
       S(lpCharName), wCharClass & 0xffff, dwCharLevel, dwCharExpLow, dwCharExpHigh, wCharStatus & 0xffff,
       PlayerMark, RET());
}

static void FASTCALL cbUpdateGameInformation(DWORD wGameId, LPCSTR lpCharName, DWORD wCharClass,
                                             DWORD dwCharLevel) {
  plog("CB UpdateGameInformation gameId=%lu char=%s class=%lu level=%lu ret=%08lx", wGameId & 0xffff,
       S(lpCharName), wCharClass & 0xffff, dwCharLevel, RET());
}

static void FASTCALL cbReserved2(DWORD a, DWORD b, DWORD c) {
  plog("CB Reserved2 %08lx %08lx %08lx ret=%08lx", a, b, c, RET());
}

static DWORD FASTCALL cbSetGameData(void) {
  plog("CB SetGameData ret=%08lx (returning 0x47444154)", RET());
  return 0x47444154u; /* 'GDAT' marker */
}

static void FASTCALL cbRelockDatabaseCharacter(DWORD *lpGameData, LPCSTR lpCharName, LPCSTR lpAccountName) {
  plog("CB RelockDatabaseCharacter gameData=%p char=%s acct=%s ret=%08lx", lpGameData, S(lpCharName),
       S(lpAccountName), RET());
}

static void FASTCALL cbLoadComplete(DWORD wGameId, LPCSTR lpCharName, BOOL bExpansion) {
  plog("CB LoadComplete gameId=%lu char=%s expansion=%d ret=%08lx", wGameId & 0xffff, S(lpCharName),
       bExpansion, RET());
}

static void __cdecl geEventLog(LPCSTR lpModule, LPCSTR lpFormat, ...) {
  char buf[1024];
  va_list ap;
  va_start(ap, lpFormat);
  _vsnprintf(buf, sizeof(buf) - 1, lpFormat ? lpFormat : "", ap);
  va_end(ap);
  buf[sizeof(buf) - 1] = 0;
  plog("GE %s: %s", lpModule ? lpModule : "?", buf);
}

static int WINAPI geErrorHandle(void) {
  plog("GE ErrorHandle called");
  return 0;
}

/* ---------------------------------------------------------------- helpers on the stock D2Game image */
static BYTE *g_game; /* D2Game.dll load base */
#define GVA(va) (g_game + ((va) - 0x6fc20000u))

static void dump_bytes(const char *tag, const BYTE *p, DWORD n) {
  DWORD i;
  for (i = 0; i < n; i += 16) {
    char line[80];
    DWORD j;
    for (j = 0; j < 16 && i + j < n; j++) sprintf(line + j * 3, "%02x ", p[i + j]);
    plog("%s +%04lx: %s", tag, i, line);
  }
}

static void dump_game(WORD gameId, const char *tag, int cacheAndEmitCreated, DWORD flags) {
  DWORD key = *(DWORD *)GVA(0x6fd30c04 + (DWORD)gameId * 4);
  BYTE *pGame;
  plog("%s gameId=%u hashKey=%08lx", tag, gameId, key);
  if (!key || key == 0xffffffffu) return;
  pGame = ((BYTE * (__stdcall *)(DWORD)) GVA(0x6fc4aae0))(key); /* GAME_LockGameByKey */
  plog("%s pGame=%p", tag, pGame);
  if (!pGame) return;
  if (cacheAndEmitCreated) {
    DWORD arenaFlags = 0;
    BYTE *pArena = *(BYTE **)(pGame + 0x1d28);
    char en[64], ep[64], ed[128], jbuf[1024];
    if (readable_ptr(pArena, 0x10)) arenaFlags = *(DWORD *)(pArena + 0x08);
    g_pGame = pGame;
    g_gameClosed = 0;
    g_lastGameFrame = *(DWORD *)(pGame + 0xa8);
    json_escape(en, sizeof(en), (const char *)(pGame + 0x2a));
    json_escape(ep, sizeof(ep), (const char *)(pGame + 0x3a));
    json_escape(ed, sizeof(ed), (const char *)(pGame + 0x4a));
    sprintf(jbuf,
            "{\"kind\":\"game_created\",\"frame\":%lu,\"gameId\":%u,\"flags\":%lu,"
            "\"flagsHex\":\"0x%08lx\",\"arenaFlags\":%lu,\"arenaFlagsHex\":\"0x%08lx\","
            "\"initSeed\":%lu,\"initSeedHex\":\"0x%08lx\",\"objectSeed\":%lu,"
            "\"objectSeedHex\":\"0x%08lx\",\"seedFixed\":%lu,\"gameSeedLo\":%lu,"
            "\"gameSeedHi\":%lu,\"monRegSeed\":%lu,\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\","
            "\"gameType\":%u,\"templateBytes\":[%u,%u,%u],\"difficulty\":%u,\"expansion\":%lu,"
            "\"ladder\":%lu,\"itemFormat\":%u,\"gameName\":\"%s\",\"gamePass\":\"%s\","
            "\"gameDesc\":\"%s\"}",
            *(DWORD *)(pGame + 0xa8), (unsigned)*(WORD *)(pGame + 0x28), flags, flags,
            arenaFlags, arenaFlags,
            *(DWORD *)(pGame + 0x7c), *(DWORD *)(pGame + 0x7c),
            *(DWORD *)(pGame + 0x80), *(DWORD *)(pGame + 0x80),
            *(DWORD *)(pGame + 0x84),
            *(DWORD *)(pGame + 0xd0), *(DWORD *)(pGame + 0xd4),
            *(DWORD *)(pGame + 0xec),
            *(DWORD *)(pGame + 0x20), *(DWORD *)(pGame + 0x20),
            (unsigned)pGame[0x6a],
            (unsigned)pGame[0x6b], (unsigned)pGame[0x6c], (unsigned)pGame[0x6e],
            (unsigned)pGame[0x6d], *(DWORD *)(pGame + 0x70), *(DWORD *)(pGame + 0x74),
            (unsigned)*(WORD *)(pGame + 0x78), en, ep, ed);
    tlog_raw(jbuf);
  }
  plog("%s wGameId[+28]=%u dwGameData[+20]=%08lx name[+2a]='%.16s' pass[+3a]='%.16s' desc[+4a]='%.32s'",
       tag, *(WORD *)(pGame + 0x28), *(DWORD *)(pGame + 0x20), pGame + 0x2a, pGame + 0x3a, pGame + 0x4a);
  plog("%s bGameType[+6a]=%u b6b=%02x b6c=%02x difficulty[+6d]=%u b6e=%02x expansion[+70]=%lu "
       "ladder[+74]=%lu w78=%04x initSeed[+7c]=%08lx objSeed[+80]=%08lx seedFixed[+84]=%lu "
       "nClients[+8c]=%lu frame[+a8]=%lu",
       tag, pGame[0x6a], pGame[0x6b], pGame[0x6c], pGame[0x6d], pGame[0x6e], *(DWORD *)(pGame + 0x70),
       *(DWORD *)(pGame + 0x74), *(WORD *)(pGame + 0x78), *(DWORD *)(pGame + 0x7c),
       *(DWORD *)(pGame + 0x80), *(DWORD *)(pGame + 0x84), *(DWORD *)(pGame + 0x8c),
       *(DWORD *)(pGame + 0xa8));
  dump_bytes(tag, pGame, 0xb0);
  LeaveCriticalSection(*(CRITICAL_SECTION **)(pGame + 0x18)); /* GAME_UnlockGame */
}

/* ---------------------------------------------------------------- D2Net IAT hooks (C2S & S2C) */
typedef DWORD(WINAPI *FnD2NetRecv)(BYTE *buf, DWORD maxLen);
typedef DWORD(WINAPI *FnD2NetSend)(DWORD queue, DWORD clientId, const BYTE *data, DWORD len);
typedef DWORD(WINAPI *FnD2NetDisc)(DWORD clientId);
typedef DWORD(WINAPI *FnD2GameFlush)(DWORD bForce, DWORD bFinal);

static FnD2NetRecv g_origRecvQ0;
static FnD2NetRecv g_origRecvQ1;
static FnD2NetRecv g_origRecvQ2;
static FnD2NetSend g_origSendS2C;
static FnD2NetDisc g_origDisconnect;
static FnD2GameFlush g_origFlush10024;

static DWORD WINAPI hook_flush_10024(DWORD bForce, DWORD bFinal) {
  /* Force 1:1 per-frame flush (same as d2host-113c.c `D2Game.#10024(1, 0)`),
   * eliminating the 39ms-vs-40ms GetTickCount() vs timeGetTime() race inside 0x6FC4DF10. */
  return g_origFlush10024(1, bFinal);
}

static DWORD log_c2s_recv(DWORD queue, BYTE *buf, DWORD maxLen, DWORD len) {
  if (len != 0xffffffffu && buf && maxLen >= 4) {
    DWORD frame = current_game_frame();
    DWORD clientId = *(DWORD *)buf;
    DWORD pktLen = len;
    char hex[1100], jbuf[1280];
    if (pktLen > maxLen - 4) pktLen = maxLen - 4;
    if (pktLen > 512) pktLen = 512;
    hexrun_limit(hex, buf + 4, pktLen, 512);
    plog("NET C2S q=%lu clientId=%lu len=%lu hex=%s", queue, clientId, pktLen, hex);
    sprintf(jbuf,
            "{\"kind\":\"c2s_recv\",\"frame\":%lu,\"queue\":%lu,\"clientId\":%lu,"
            "\"len\":%lu,\"hex\":\"%s\"}",
            frame, queue, clientId, pktLen, hex);
    tlog_raw(jbuf);
  }
  return len;
}

static DWORD WINAPI hook_recv_q0(BYTE *buf, DWORD maxLen) {
  return log_c2s_recv(0, buf, maxLen, g_origRecvQ0(buf, maxLen));
}
static DWORD WINAPI hook_recv_q1(BYTE *buf, DWORD maxLen) {
  return log_c2s_recv(1, buf, maxLen, g_origRecvQ1(buf, maxLen));
}
static DWORD WINAPI hook_recv_q2(BYTE *buf, DWORD maxLen) {
  return log_c2s_recv(2, buf, maxLen, g_origRecvQ2(buf, maxLen));
}

static DWORD WINAPI hook_send_s2c(DWORD queue, DWORD clientId, const BYTE *data, DWORD len) {
  DWORD frame = current_game_frame();
  DWORD ret = g_origSendS2C(queue, clientId, data, len);
  if (data && len > 0 && len <= 0x204) {
    char hex[1100], jbuf[1280];
    hexrun_limit(hex, data, len, 516);
    sprintf(jbuf,
            "{\"kind\":\"s2c_send\",\"frame\":%lu,\"queue\":%lu,\"clientId\":%lu,"
            "\"len\":%lu,\"ret\":%lu,\"hex\":\"%s\"}",
            frame, queue, clientId, len, ret, hex);
    tlog_raw(jbuf);
  }
  return ret;
}

static DWORD WINAPI hook_disconnect(DWORD clientId) {
  DWORD frame = current_game_frame();
  char jbuf[160];
  plog("NET DISCONNECT clientId=%lu", clientId);
  sprintf(jbuf, "{\"kind\":\"net_disconnect\",\"frame\":%lu,\"clientId\":%lu}", frame, clientId);
  tlog_raw(jbuf);
  return g_origDisconnect(clientId);
}

static void install_d2net_iat_hooks(void) {
  DWORD *iatBase = (DWORD *)GVA(0x6fd18b50u);
  DWORD oldProt = 0;
  if (!VirtualProtect(iatBase, 0x24, PAGE_READWRITE, &oldProt)) {
    plog("WARN VirtualProtect D2Net IAT failed err=%lu", GetLastError());
    return;
  }
  g_origDisconnect = (FnD2NetDisc)(*(DWORD *)GVA(0x6fd18b50u));
  g_origRecvQ1 = (FnD2NetRecv)(*(DWORD *)GVA(0x6fd18b54u));
  g_origRecvQ0 = (FnD2NetRecv)(*(DWORD *)GVA(0x6fd18b58u));
  g_origRecvQ2 = (FnD2NetRecv)(*(DWORD *)GVA(0x6fd18b5cu));
  g_origSendS2C = (FnD2NetSend)(*(DWORD *)GVA(0x6fd18b64u));

  *(DWORD *)GVA(0x6fd18b50u) = (DWORD)hook_disconnect;
  *(DWORD *)GVA(0x6fd18b54u) = (DWORD)hook_recv_q1;
  *(DWORD *)GVA(0x6fd18b58u) = (DWORD)hook_recv_q0;
  *(DWORD *)GVA(0x6fd18b5cu) = (DWORD)hook_recv_q2;
  *(DWORD *)GVA(0x6fd18b64u) = (DWORD)hook_send_s2c;

  VirtualProtect(iatBase, 0x24, oldProt, &oldProt);
  plog("D2Net IAT hooks installed (q0=%p q1=%p q2=%p send=%p disc=%p)",
       g_origRecvQ0, g_origRecvQ1, g_origRecvQ2, g_origSendS2C, g_origDisconnect);

  /* Redirect d2server.dll's D2Game.#10024 function-pointer slot (+0x1472C) to pass bForce=1 */
  {
    DWORD *flushSlot = (DWORD *)((BYTE *)g_hServer + 0x1472cu);
    FARPROC exp10024 = GetProcAddress((HMODULE)g_game, (LPCSTR)10024);
    if (exp10024 && *flushSlot == (DWORD)exp10024) {
      g_origFlush10024 = (FnD2GameFlush)exp10024;
      *flushSlot = (DWORD)hook_flush_10024;
      plog("d2server #10024 flush slot hooked (orig=%p -> bForce=1)", exp10024);
    } else {
      plog("WARN d2server #10024 flush slot mismatch (slot=%08lx exp=%p)", *flushSlot, exp10024);
    }
  }
}

/* ---------------------------------------------------------------- engine-level callback taps */
DWORD g_engOrig[26];
static const char *g_slotName[26] = {
  "CloseGame", "LeaveGame", "GetDatabaseCharacter", "SaveDatabaseCharacter",
  "ServerLogMessage", "EnterGame", "FindPlayerToken", "SaveDatabaseGuild",
  "UnlockDatabaseCharacter", "Reserved1", "UpdateCharacterLadder", "UpdateGameInformation",
  "Reserved2", "SetGameData", "SaveUnchanged", "LoadComplete",
  "dbg0", "dbg1", "dbg2", "dbg3", "dbg4", "slot54", "dbg6", "dbg7", "dbg8", "dbg9"
};

/* Deterministic stock 1.13c ladder season start callback (+0x54): writes FILETIME into [ecx]. */
static void FASTCALL eng_slot54_override(FILETIME *ft) {
  if (ft) {
    ft->dwLowDateTime = g_seasonLo;
    ft->dwHighDateTime = g_seasonHi;
  }
}

static void describe(char *out, DWORD v) {
  const char *p = (const char *)v;
  out[0] = 0;
  if (v > 0x10000u && !IsBadReadPtr(p, 16)) {
    int i, ok = 1, n = 0;
    for (i = 0; i < 16 && p[i]; i++, n++)
      if ((unsigned char)p[i] < 32 || (unsigned char)p[i] > 126) { ok = 0; break; }
    if (ok && n >= 2) sprintf(out, "(\"%.16s\")", p);
    else sprintf(out, "(->%08lx %08lx)", ((DWORD *)p)[0], ((DWORD *)p)[1]);
  }
}

void __cdecl eng_log(DWORD slot, DWORD *regs /* pushad: edi esi ebp esp ebx edx ecx eax */,
                     DWORD *stk /* [0] = return address */) {
  char line[900], d[64], argsJson[1024], jbuf[1400];
  char e1[96], e2[96], hx[80];
  int i, n;
  DWORD frame = current_game_frame();
  DWORD retVa = stk[0] - (DWORD)g_game + 0x6fc20000u;
  DWORD ecx = regs[6];
  DWORD edx = regs[5];

  if (slot == 0) {
    /* CloseGame is about to free pGame; freeze frame counter first. */
    g_lastGameFrame = frame;
    g_gameClosed = 1;
  }

  describe(d, ecx);
  n = sprintf(line, "ENG %s(+%02lx) ret=%08lx ecx=%08lx%s", g_slotName[slot], slot * 4, retVa, ecx, d);
  describe(d, edx);
  n += sprintf(line + n, " edx=%08lx%s stack:", edx, d);
  for (i = 1; i <= 20; i++) {
    describe(d, stk[i]);
    n += sprintf(line + n, " %08lx%s", stk[i], d);
  }
  plog("%s", line);

  if (slot == 21 && regs[1] > 0x10000u && !IsBadReadPtr((void *)regs[1], 0x80)) {
    BYTE *g = (BYTE *)regs[1];
    plog("ENG   at +54: ebx(status word)=%08lx edi=%08lx esi(pGame)=%p exp[+70]=%lu ladder[+74]=%lu type[+6a]=%u season=%08lx:%08lx",
         regs[4], regs[0], g, *(DWORD *)(g + 0x70), *(DWORD *)(g + 0x74), g[0x6a], g_seasonHi, g_seasonLo);
  }

  argsJson[0] = 0;
  switch (slot) {
    case 0: /* CloseGame(wGameId, dwTag, dwTotalEnter, dwLifeSeconds) */
      sprintf(argsJson,
              "{\"gameId\":%lu,\"gameTag\":%lu,\"gameTagHex\":\"0x%08lx\","
              "\"totalEnter\":%lu,\"lifeSeconds\":%lu}",
              ecx & 0xffffu, edx, edx, stk[1], stk[2]);
      break;
    case 1: { /* LeaveGame(20 args) */
      DWORD gd = readable_ptr((void *)ecx, 4) ? *(DWORD *)ecx : 0;
      DWORD piLo = 0, piHi = 0;
      hx[0] = 0;
      if (readable_ptr((void *)stk[7], 34)) hexrun(hx, (const BYTE *)stk[7], 34);
      if (readable_ptr((void *)stk[18], 8)) {
        piLo = ((DWORD *)stk[18])[0];
        piHi = ((DWORD *)stk[18])[1];
      }
      json_escape(e1, sizeof(e1), S((const char *)stk[6]));
      json_escape(e2, sizeof(e2), S((const char *)stk[11]));
      sprintf(argsJson,
              "{\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\",\"gameId\":%lu,\"charClass\":%lu,"
              "\"level\":%lu,\"expLow\":%lu,\"expHigh\":%lu,\"status\":%lu,\"statusHex\":\"0x%04lx\","
              "\"char\":\"%s\",\"portraitHex\":\"%s\",\"locked\":%lu,\"acct\":\"%s\","
              "\"playerData\":%lu,\"playerDataHex\":\"0x%08lx\","
              "\"playerInfoLo\":%lu,\"playerInfoHi\":%lu}",
              gd, gd, edx & 0xffffu, stk[1] & 0xffffu, stk[2], stk[3], stk[4],
              stk[5] & 0xffffu, stk[5] & 0xffffu, e1, hx, stk[8], e2,
              stk[12], stk[12], piLo, piHi);
      break;
    }
    case 2: { /* GetDatabaseCharacter(&pClient[+0x68], szChar, dwClientId, szAccount) */
      DWORD gd = readable_ptr((void *)ecx, 4) ? *(DWORD *)ecx : 0;
      json_escape(e1, sizeof(e1), S((const char *)edx));
      json_escape(e2, sizeof(e2), S((const char *)stk[2]));
      sprintf(argsJson,
              "{\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\",\"char\":\"%s\","
              "\"clientId\":%lu,\"acct\":\"%s\"}",
              gd, gd, e1, stk[1], e2);
      break;
    }
    case 3: { /* SaveDatabaseCharacter(&dwGameData, szChar, szAccount, pBuf, dwSize, dwPlayerData) */
      DWORD gd = readable_ptr((void *)ecx, 4) ? *(DWORD *)ecx : 0;
      DWORD sz = stk[3];
      WORD prefixLen = (readable_ptr((void *)stk[2], 2)) ? *(WORD *)stk[2] : 0;
      json_escape(e1, sizeof(e1), S((const char *)edx));
      json_escape(e2, sizeof(e2), S((const char *)stk[1]));
      sprintf(argsJson,
              "{\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\",\"char\":\"%s\",\"acct\":\"%s\","
              "\"size\":%lu,\"prefixLen\":%u,\"playerData\":%lu,\"playerDataHex\":\"0x%08lx\"}",
              gd, gd, e1, e2, sz, (unsigned)prefixLen, stk[4], stk[4]);
      break;
    }
    case 5: /* EnterGame(wGameId, szChar, nClass, nLevel, wStatus) */
      json_escape(e1, sizeof(e1), S((const char *)edx));
      sprintf(argsJson,
              "{\"gameId\":%lu,\"char\":\"%s\",\"charClass\":%lu,\"level\":%lu,"
              "\"status\":%lu,\"statusHex\":\"0x%04lx\"}",
              ecx & 0xffffu, e1, stk[1] & 0xffffu, stk[2], stk[3] & 0xffffu, stk[3] & 0xffffu);
      break;
    case 6: { /* FindPlayerToken(szChar, dwToken, wGameId, ...) */
      const char *cn = S((const char *)ecx);
      int willAccept = g_serve && !(g_hasRejectToken && edx == g_rejectToken);
      json_escape(e1, sizeof(e1), cn);
      json_escape(e2, sizeof(e2), willAccept ? lookup_account_for_char(cn) : "");
      sprintf(argsJson,
              "{\"char\":\"%s\",\"token\":%lu,\"tokenHex\":\"0x%08lx\",\"gameId\":%lu,"
              "\"accepted\":%s,\"acct\":\"%s\"}",
              e1, edx, edx, stk[1] & 0xffffu, willAccept ? "true" : "false", e2);
      break;
    }
    case 8: { /* UnlockDatabaseCharacter(&pGame[+0x20], szChar, szAccount) */
      DWORD gd = readable_ptr((void *)ecx, 4) ? *(DWORD *)ecx : 0;
      json_escape(e1, sizeof(e1), S((const char *)edx));
      json_escape(e2, sizeof(e2), S((const char *)stk[1]));
      sprintf(argsJson,
              "{\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\",\"char\":\"%s\",\"acct\":\"%s\"}",
              gd, gd, e1, e2);
      break;
    }
    case 10: { /* UpdateCharacterLadder(szChar, nClass, nLevel, dwExp, nZero, wStatus, &pClient[+0x190]) */
      DWORD piLo = 0, piHi = 0;
      if (readable_ptr((void *)stk[5], 8)) {
        piLo = ((DWORD *)stk[5])[0];
        piHi = ((DWORD *)stk[5])[1];
      }
      json_escape(e1, sizeof(e1), S((const char *)ecx));
      sprintf(argsJson,
              "{\"char\":\"%s\",\"charClass\":%lu,\"level\":%lu,\"exp\":%lu,\"zero\":%lu,"
              "\"status\":%lu,\"statusHex\":\"0x%04lx\",\"playerInfoLo\":%lu,\"playerInfoHi\":%lu}",
              e1, edx & 0xffffu, stk[1], stk[2], stk[3], stk[4] & 0xffffu, stk[4] & 0xffffu,
              piLo, piHi);
      break;
    }
    case 11: /* UpdateGameInformation(wGameId, szChar, nClass, nLevel) */
      json_escape(e1, sizeof(e1), S((const char *)edx));
      sprintf(argsJson,
              "{\"gameId\":%lu,\"char\":\"%s\",\"charClass\":%lu,\"level\":%lu}",
              ecx & 0xffffu, e1, stk[1] & 0xffffu, stk[2]);
      break;
    case 13: /* SetGameData() */
      sprintf(argsJson, "{\"returnedGameData\":%lu,\"returnedGameDataHex\":\"0x%08lx\"}",
              0x47444154ul, 0x47444154ul);
      break;
    case 14: { /* SaveUnchanged(&dwGameData, szChar, szAccount) */
      DWORD gd = readable_ptr((void *)ecx, 4) ? *(DWORD *)ecx : 0;
      json_escape(e1, sizeof(e1), S((const char *)edx));
      json_escape(e2, sizeof(e2), S((const char *)stk[1]));
      sprintf(argsJson,
              "{\"gameData\":%lu,\"gameDataHex\":\"0x%08lx\",\"char\":\"%s\",\"acct\":\"%s\"}",
              gd, gd, e1, e2);
      break;
    }
    case 15: /* LoadComplete(wGameId, szChar, bExpansion) */
      json_escape(e1, sizeof(e1), S((const char *)edx));
      sprintf(argsJson, "{\"gameId\":%lu,\"char\":\"%s\",\"expansion\":%lu}",
              ecx & 0xffffu, e1, stk[1]);
      break;
    case 21: /* slot54(FILETIME *pOut) */
      sprintf(argsJson,
              "{\"seasonLo\":%lu,\"seasonHi\":%lu,\"seasonHex\":\"0x%08lx:0x%08lx\","
              "\"statusWord\":%lu,\"statusWordHex\":\"0x%04lx\"}",
              g_seasonLo, g_seasonHi, g_seasonHi, g_seasonLo,
              regs[4] & 0xffffu, regs[4] & 0xffffu);
      break;
    default:
      sprintf(argsJson, "{\"ecx\":\"0x%08lx\",\"edx\":\"0x%08lx\",\"s1\":\"0x%08lx\",\"s2\":\"0x%08lx\"}",
              ecx, edx, stk[1], stk[2]);
      break;
  }

  sprintf(jbuf,
          "{\"kind\":\"eng_cb\",\"frame\":%lu,\"slot\":\"0x%02lx\",\"slotIndex\":%lu,"
          "\"name\":\"%s\",\"ret\":\"0x%08lx\",\"args\":%s}",
          frame, slot * 4, slot, g_slotName[slot], retVa, argsJson);
  tlog_raw(jbuf);
}

#define ENG_STUB(N)                                                                                  \
  __attribute__((naked)) static void eng_stub_##N(void) {                                           \
    __asm__("pushal\n"                                                                              \
            "leal 32(%esp), %eax\n"                                                                 \
            "pushl %eax\n"                                                                          \
            "leal 4(%esp), %eax\n"                                                                  \
            "pushl %eax\n"                                                                          \
            "pushl $" #N "\n"                                                                       \
            "call _eng_log\n"                                                                       \
            "addl $12, %esp\n"                                                                      \
            "popal\n"                                                                               \
            "jmp *(_g_engOrig + 4*" #N ")\n");                                                      \
  }
ENG_STUB(0) ENG_STUB(1) ENG_STUB(2) ENG_STUB(3) ENG_STUB(5) ENG_STUB(6) ENG_STUB(7) ENG_STUB(8)
ENG_STUB(9) ENG_STUB(10) ENG_STUB(11) ENG_STUB(12) ENG_STUB(13) ENG_STUB(14) ENG_STUB(15) ENG_STUB(21)
static void (*const g_engStub[26])(void) = {
  eng_stub_0, eng_stub_1, eng_stub_2, eng_stub_3, 0, eng_stub_5,
  eng_stub_6, eng_stub_7, eng_stub_8, eng_stub_9, eng_stub_10, eng_stub_11, eng_stub_12, eng_stub_13,
  eng_stub_14, eng_stub_15, 0, 0, 0, 0, 0, eng_stub_21, 0, 0, 0, 0
};

static void install_engine_taps(void) {
  DWORD *tbl = *(DWORD **)GVA(0x6fd31c3cu);
  int i;
  if (!tbl) return;
  for (i = 0; i < 26; i++) {
    g_engOrig[i] = tbl[i];
    if (i == 21) {
      /* Always provide deterministic FILETIME from eng_slot54_override (avoids uninitialized stack) */
      g_engOrig[21] = (DWORD)eng_slot54_override;
      tbl[21] = (DWORD)eng_stub_21;
    } else if (g_engStub[i] && tbl[i]) {
      tbl[i] = (DWORD)g_engStub[i];
    }
  }
  plog("engine taps installed on table %p (slot54 override season=%08lx:%08lx)", tbl, g_seasonHi, g_seasonLo);
}

/* ---------------------------------------------------------------- shell actions */
static void deliver_pending(void) {
  int i;
  for (i = 0; i < 16; i++) {
    if (g_pending[i].used == 2) {
      char path[260], ec[64], ea[64], jbuf[640];
      FILE *f;
      static BYTE buf[0x4000];
      DWORD n = 0, fBefore, fAfter;
      PLAYERINFO pi;
      BOOL ok;
      sprintf(path, "probe\\%s.d2s", g_pending[i].charName);
      f = fopen(path, "rb");
      if (f) {
        n = (DWORD)fread(buf, 1, sizeof(buf), f);
        fclose(f);
      }
      memset(&pi, 0, sizeof(pi));
      pi.PlayerMark = g_playerInfoLo;
      pi.dwReserved = g_playerInfoHi;
      lstrcpynA(pi.CharName, g_pending[i].charName, 16);
      lstrcpynA(pi.AcctName, g_pending[i].acct, 16);
      fBefore = current_game_frame();
      if (n) {
        ok = g_if->D2GSSendDatabaseCharacter(g_pending[i].clientId, buf, n, n, FALSE, 0, &pi, 0x50524f42u);
        fAfter = current_game_frame();
        plog("SHELL SendDatabaseCharacter client=%lu file=%s size=%lu pi=%08lx:%08lx -> %d",
             g_pending[i].clientId, path, n, g_playerInfoHi, g_playerInfoLo, ok);
      } else {
        ok = g_if->D2GSSendDatabaseCharacter(g_pending[i].clientId, NULL, 0, 0, TRUE, 0, NULL, 1);
        fAfter = current_game_frame();
        plog("SHELL SendDatabaseCharacter client=%lu NO FILE %s -> reject -> %d",
             g_pending[i].clientId, path, ok);
      }
      json_escape(ec, sizeof(ec), g_pending[i].charName);
      json_escape(ea, sizeof(ea), g_pending[i].acct);
      sprintf(jbuf,
              "{\"kind\":\"shell_action\",\"frame\":%lu,\"frameBefore\":%lu,\"frameAfter\":%lu,"
              "\"action\":\"deliver_char\",\"clientId\":%lu,\"char\":\"%s\",\"acct\":\"%s\","
              "\"size\":%lu,\"rejected\":%s,\"playerInfoLo\":%lu,\"playerInfoHi\":%lu,"
              "\"playerData\":\"0x%08lx\",\"ok\":%d}",
              fBefore, fBefore, fAfter, g_pending[i].clientId, ec, ea, n,
              n ? "false" : "true", g_playerInfoLo, g_playerInfoHi,
              n ? 0x50524f42ul : 1ul, ok);
      tlog_raw(jbuf);
      InterlockedExchange(&g_pending[i].used, 0);
    }
  }
}

#include "nonladder_probe.inc.c"

static void run_sched_action(SchedAction *a, WORD gid) {
  char et[64], en[64], em[320], jbuf[768];
  DWORD fBefore, fAfter;
  a->fired = 1;
  if (a->kind == ACT_KICK) {
    DWORD cid = resolve_client_target(a->target);
    fBefore = current_game_frame();
    plog("SHELL D2GSRemoveClientFromGame(target=%s -> clientId=%lu)", a->target, cid);
    if (cid) g_if->D2GSRemoveClientFromGame(cid);
    fAfter = current_game_frame();
    json_escape(et, sizeof(et), a->target);
    sprintf(jbuf,
            "{\"kind\":\"shell_action\",\"frame\":%lu,\"frameBefore\":%lu,\"frameAfter\":%lu,"
            "\"action\":\"kick\",\"target\":\"%s\",\"clientId\":%lu}",
            fBefore, fBefore, fAfter, et, cid);
    tlog_raw(jbuf);
  } else if (a->kind == ACT_ENDALL) {
    fBefore = current_game_frame();
    plog("SHELL D2GSEndAllGames()");
    g_if->D2GSEndAllGames();
    fAfter = current_game_frame();
    sprintf(jbuf,
            "{\"kind\":\"shell_action\",\"frame\":%lu,\"frameBefore\":%lu,\"frameAfter\":%lu,"
            "\"action\":\"endall\"}",
            fBefore, fBefore, fAfter);
    tlog_raw(jbuf);
    Sleep(2000);
    dump_game(gid, "GAME-AFTER-ENDALL", 0, 0);
  } else if (a->kind == ACT_CHAT) {
    DWORD cid = resolve_client_target(a->target);
    DWORD ret = 0;
    fBefore = current_game_frame();
    plog("SHELL D2GSSendClientChatMessage(target=%s -> cid=%lu type=%lu color=%lu name=%s msg=%s)",
         a->target, cid, a->chatType, a->chatColor, a->chatName, a->chatMsg);
    if (cid && g_if->D2GSSendClientChatMessage) {
      ret = g_if->D2GSSendClientChatMessage(cid, a->chatType, a->chatColor, a->chatName, a->chatMsg);
    }
    fAfter = current_game_frame();
    json_escape(et, sizeof(et), a->target);
    json_escape(en, sizeof(en), a->chatName);
    json_escape(em, sizeof(em), a->chatMsg);
    sprintf(jbuf,
            "{\"kind\":\"shell_action\",\"frame\":%lu,\"frameBefore\":%lu,\"frameAfter\":%lu,"
            "\"action\":\"chat_msg\",\"target\":\"%s\",\"clientId\":%lu,\"chatType\":%lu,"
            "\"color\":%lu,\"name\":\"%s\",\"msg\":\"%s\",\"ret\":%lu}",
            fBefore, fBefore, fAfter, et, cid, a->chatType, a->chatColor, en, em, ret);
    tlog_raw(jbuf);
  } else if (a->kind == ACT_NLPROBE) {
    run_nonladder_probe();
  }
}

int main(int argc, char **argv) {
  static const char *preload[] = {"Fog.dll",    "D2Win.dll",    "D2sound.dll", "D2gfx.dll",
                                  "D2Game.dll", "D2Common.dll", "D2Net.dll",   "D2Lang.dll"};
  unsigned i;
  int j;
  HANDLE hThread;
  DWORD tid, wr;
  WORD gid = 0;
  BOOL ok;
  int seconds = 0;
  DWORD flags = 0x00100004u; /* expansion, normal, softcore, non-ladder */
  IMAGE_NT_HEADERS *nt;

  g_serve = argc > 1 && !strcmp(argv[1], "serve");
  if (argc > 2) seconds = atoi(argv[2]);
  if (argc > 3) flags = strtoul(argv[3], NULL, 0);
  parse_options(argc, argv);

  InitializeCriticalSection(&g_logcs);
  g_t0 = GetTickCount();
  g_log = fopen("probe\\probe.log", "wb");
  if (!g_log) g_log = stdout;
  g_trace = fopen("probe\\trace.ndjson", "wb");

  plog("d2gsprobe mode=%s seconds=%d flags=%08lx hasSeed=%d seed=%08lx season=%08lx:%08lx pi=%08lx:%08lx",
       g_serve ? "serve" : "patch", seconds, flags, g_hasSeed, g_forcedSeed,
       g_seasonHi, g_seasonLo, g_playerInfoHi, g_playerInfoLo);

  for (i = 0; i < sizeof(preload) / sizeof(preload[0]); i++) {
    HMODULE h = LoadLibraryA(preload[i]);
    plog("PRELOAD %s -> %p (err %lu)", preload[i], h, h ? 0 : GetLastError());
  }
  g_game = (BYTE *)GetModuleHandleA("D2Game.dll");
  snapshot_all();

  g_hServer = GetModuleHandleA("d2server.dll");
  plog("LOAD d2server.dll -> %p (err %lu)", g_hServer, g_hServer ? 0 : GetLastError());
  if (!g_hServer) return 2;
  nt = (IMAGE_NT_HEADERS *)((BYTE *)g_hServer + ((IMAGE_DOS_HEADER *)g_hServer)->e_lfanew);
  g_serverSize = nt->OptionalHeader.SizeOfImage;
  g_if = QueryInterface();
  plog("QueryInterface -> %p libver='%s' Start=%p SendDB=%p Remove=%p NewGame=%p EndAll=%p Chat=%p", g_if,
       S(g_if->D2GSLibVer), g_if->D2GSStart, g_if->D2GSSendDatabaseCharacter,
       g_if->D2GSRemoveClientFromGame, g_if->D2GSNewEmptyGame, g_if->D2GSEndAllGames,
       g_if->D2GSSendClientChatMessage);

  g_cb.fpCloseGame = cbCloseGame;
  g_cb.fpLeaveGame = cbLeaveGame;
  g_cb.fpGetDatabaseCharacter = cbGetDatabaseCharacter;
  g_cb.fpSaveDatabaseCharacter = cbSaveDatabaseCharacter;
  g_cb.fpServerLogMessage = cbServerLogMessage;
  g_cb.fpEnterGame = cbEnterGame;
  g_cb.fpFindPlayerToken = cbFindPlayerToken;
  g_cb.fpSaveDatabaseGuild = cbSaveDatabaseGuild;
  g_cb.fpUnlockDatabaseCharacter = cbUnlockDatabaseCharacter;
  g_cb.fpReserved1 = cbReserved1;
  g_cb.fpUpdateCharacterLadder = cbUpdateCharacterLadder;
  g_cb.fpUpdateGameInformation = cbUpdateGameInformation;
  g_cb.fpReserved2 = cbReserved2;
  g_cb.fpSetGameData = cbSetGameData;
  g_cb.fpRelockDatabaseCharacter = cbRelockDatabaseCharacter;
  g_cb.fpLoadComplete = cbLoadComplete;

  memset(&g_info, 0, sizeof(g_info));
  g_info.szVersion = "d2gsprobe";
  g_info.dwLibVersion = 0x010A0304u;
  g_info.bIsNT = TRUE;
  g_info.bEnablePatch = TRUE;
  g_info.hEventInited = CreateEventA(NULL, FALSE, FALSE, NULL);
  g_info.fpEventLog = geEventLog;
  g_info.fpErrorHandle = (FARPROC)geErrorHandle;
  g_info.fpCallback = &g_cb;
  g_info.bPreCache = FALSE;
  g_info.dwIdleSleep = 1;
  g_info.dwBusySleep = 1;
  g_info.dwMaxGame = 8;
  g_info.dwMaxPacketPerSecond = 1200;

  hThread = CreateThread(NULL, 0, (LPTHREAD_START_ROUTINE)g_if->D2GSStart, &g_info, 0, &tid);
  plog("D2GSStart thread=%p tid=%04lx", hThread, tid);
  {
    HANDLE hs[2] = {g_info.hEventInited, hThread};
    wr = WaitForMultipleObjects(2, hs, FALSE, 120000);
  }
  plog("init wait -> %lu (0 = inited, 1 = thread exited, 258 = timeout)", wr);
  if (wr != WAIT_OBJECT_0) {
    diff_all();
    fflush(g_log);
    if (g_trace) fflush(g_trace);
    TerminateProcess(GetCurrentProcess(), 3);
  }
  if (g_if->D2GSLoadConfig) {
    char ini[260];
    GetCurrentDirectoryA(200, ini);
    lstrcatA(ini, "\\d2server.ini");
    ok = g_if->D2GSLoadConfig(ini);
    plog("D2GSLoadConfig(%s) -> %d", ini, ok);
  }
  Sleep(500);
  diff_all();

  plog("callback table global [6fd31c3c]=%08lx flag [6fd31c40]=%08lx hashTable [6fd31c24]=%08lx",
       *(DWORD *)GVA(0x6fd31c3cu), *(DWORD *)GVA(0x6fd31c40u), *(DWORD *)GVA(0x6fd31c24u));
  {
    DWORD *tbl = *(DWORD **)GVA(0x6fd31c3cu);
    if (tbl && !IsBadReadPtr(tbl, 0x68)) {
      for (i = 0; i < 26; i++) plog("  engine callback[+%02x] = %08lx", i * 4, tbl[i]);
    }
  }

  install_engine_taps();
  install_d2net_iat_hooks();

  if (g_hasSeed) {
    *(DWORD *)GVA(0x6fd2e354u) = g_forcedSeed;
    plog("forced initSeed [6fd2e354] = 0x%08lx", g_forcedSeed);
  }

  ok = g_if->D2GSNewEmptyGame("probegame", "pw", "probe description", flags, 0x11, 0x22, 0x33, &gid);
  plog("D2GSNewEmptyGame(flags=%08lx) -> %d gameId=%u", flags, ok, gid);
  if (ok) dump_game(gid, "GAME", 1, flags);

  {
    FILE *rf = fopen("probe\\ready.txt", "w");
    if (rf) {
      fprintf(rf, "READY %u\n", gid);
      fclose(rf);
    }
  }

  if (g_serve) {
    DWORD end;
    g_tServe = GetTickCount();
    end = g_tServe + (DWORD)seconds * 1000u;
    plog("serving for %d seconds (schedActions=%d)", seconds, g_schedCount);
    while ((LONG)(end - GetTickCount()) > 0) {
      DWORD elapsed = GetTickCount() - g_tServe;
      deliver_pending();
      for (j = 0; j < g_schedCount; j++) {
        if (g_sched[j].hasTime && !g_sched[j].fired && elapsed >= g_sched[j].atMs) {
          run_sched_action(&g_sched[j], gid);
        }
      }
      Sleep(5);
    }
    if (ok && !g_gameClosed) dump_game(gid, "GAME-END", 0, flags);
    for (j = 0; j < g_schedCount; j++) {
      if (!g_sched[j].hasTime && !g_sched[j].fired) {
        run_sched_action(&g_sched[j], gid);
        if (g_sched[j].kind == ACT_KICK || g_sched[j].kind == ACT_CHAT) {
          Sleep(1500);
        }
      }
    }
  }
  plog("done");
  fflush(g_log);
  if (g_trace) fflush(g_trace);
  TerminateProcess(GetCurrentProcess(), 0);
  return 0;
}
