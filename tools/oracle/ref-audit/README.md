# Offline Static Semantic Audit Toolchain (`tools/oracle/ref-audit`)

Pure Python 3 standard-library CLI toolchain (zero third-party dependencies, no dependency on `extract-callgraph.py`) for indexing a pinned external read-only reference checkout (`jaenster/redivivus`, v1.14d, commit pinned in `PINNED_REF.json`), matching local Diablo II v1.13c `D2Game.dll`/`D2Common.dll` functions and `D2Client.dll`/`D2Net.dll` S2C packet handlers, exporting isolated audit workpacks under gitignored `.cache/ref-audit/`, and validating final findings with ROI metrics and offline issue drafts.

## Authoritative Ground-Truth Rule

The external reference targets **v1.14d** (which includes v1.13d–v1.14d fixes, single-binary compilation, VC8 COMDAT folding, and changed VAs). It is strictly a **secondary offline semantic aid**—never an authority.

- **Local v1.13c native DLLs (`$D2_DATA_DIR/*.dll`, default `~/d2-data`) are the sole authoritative ground truth.**
- Every non-equivalent finding (`confirmed_113c_bug`, `confirmed_113c_gap`) **and** every `version_delta_113d_114d` verdict must include verified local v1.13c DLL `objdump` disassembly proof (and Wine v1.13c oracle verification for reachable server paths).
- All committed code fixes, `kb/` documentation, commit messages, and issue tracker entries may cite **only** v1.13c native DLL VAs, disassembly, MPQ tables, and Wine oracle evidence.

## Setup: Reproducible Shallow Fetch

Keep the external reference **outside** the repository tree (never commit it to git). The pinned commit is verified on startup via `git rev-parse HEAD` (fail-closed exit code `2` unless `--allow-unpinned` is passed):

```bash
mkdir -p ~/redivivus-ref && \
  git -C ~/redivivus-ref init && \
  git -C ~/redivivus-ref remote add origin https://github.com/jaenster/redivivus.git && \
  git -C ~/redivivus-ref fetch --depth=1 origin 7accf8325fa12892f5bbf6a3b180884cfc39ab0b && \
  git -C ~/redivivus-ref checkout FETCH_HEAD
```

Verify the checkout matches `PINNED_REF.json`:

```bash
git -C ~/redivivus-ref rev-parse HEAD
# Expected: 7accf8325fa12892f5bbf6a3b180884cfc39ab0b
```

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `REDIVIVUS_DIR` | `~/redivivus-ref` | Read-only external pinned reference checkout |
| `D2_DATA_DIR` | `~/d2-data` | Read-only local v1.13c native DLLs and MPQs (lookup is case-insensitive on Linux, e.g. `D2sound.dll`, `D2gfx.dll`) |
| `REF_AUDIT_PII_DENYLIST` | *(unset)* | Optional path to a private external newline-delimited identifier denylist file (never stored in the repo) |

## Files & CLI Usage

All generated intermediate indexes, mappings, workpacks, reports, and issue drafts are stored in `.cache/ref-audit/` (gitignored and 100% rebuildable).

### `PINNED_REF.json`
Pinned reference metadata (`schema: "d2w-ref-audit-pin-v1"`): `repoUrl`, `pinnedCommit`, `targetRevision`, `originalBinarySha1`, `ghidraDbVersion`, indexed `modules`, and expected `dllFilenames`.

### `pe_util.py` (internal library)
Pure-stdlib PE32 parser (`struct`), PE32 export directory reader (`PeImage.read_exports()`), VA-to-file-offset translation, `.rdata`/`.data` C-string reader, dispatch-table reader, single-byte `0xC3` (`ret`) detection, case-insensitive DLL resolver, source-assertion path normalizer, single-pass `/usr/bin/objdump -d -M intel` disassembler/slicer, heuristic function-boundary recovery (`find_function_boundaries`), single-pass assertion/string index (`find_string_and_assertion_hits`), and x86 feature extractor (reversed-push `[-4, +2]` assertion windows for `push imm32` and `mov reg, imm32`).

### `build_ref_index.py` (L0 indexer)
Parses `*.cpp.map` metadata, source function bounds (handling case-folded `definedIn`, intra-file namespace switches, and functions without calling-convention keywords), de-looped call graphs, bare-casted callback references (`referencedFunctions`), normalized source assertions, 32 verified `D2Game`/`D2Common` S1 dispatch tables (`dispatchTables`), 6 verified `D2Client` S1 dispatch tables (`clientDispatchTables`), the 181-slot `SCmd` S2C table (`0x00..0xAE` 3-field entries + `0xAF..0xB4` connection-state handlers), `docs/packet-ids.tsv`, and struct size assertions.

```bash
python3 tools/oracle/ref-audit/build_ref_index.py \
  [--ref-dir "$REDIVIVUS_DIR"] \
  [--out .cache/ref-audit/ref-index-114d.json] \
  [--pin-file tools/oracle/ref-audit/PINNED_REF.json] \
  [--modules D2Game,D2Common,D2Client] \
  [--allow-unpinned]
```
- **Output**: `.cache/ref-audit/ref-index-114d.json` (`d2w-ref-index-v1`)
- **Exit codes**: `0` = success, `2` = missing directory or pinned commit mismatch

### `match_113c_to_ref.py` (L1 cross-version matcher & S2C 2-hop scanner)
Runs 5-signal matching (S1 dispatch tables with fail-closed null-mask and zero-tail validation, S2 source assertions/strings, S3 full 4,810-function bidirectional call+callback propagation, S4 constants/switches/structure, S5 name tokens) across `D2Game` and `D2Common` (isolated by module), and maps all 181 `D2Net`/`D2Client` S2C opcodes (`0x00..0xB4`, 12-byte `<IiI` dual-handler table + jump table) with a 2-hop TypeScript pipeline scan (`src/netproto/d2gs/` including `decodeRare113cS2cPacket` -> `src/client/{session,world}/`).

```bash
python3 tools/oracle/ref-audit/match_113c_to_ref.py \
  [--index .cache/ref-audit/ref-index-114d.json] \
  [--d2-data "$D2_DATA_DIR"] \
  [--repo-root .] \
  [--out-dir .cache/ref-audit] \
  [--pin-file tools/oracle/ref-audit/PINNED_REF.json] \
  [--scope {pilot,all}] \
  [--s3-rounds 5] \
  [--match-client-anchors] \
  [--skip-server] [--skip-client] \
  [--no-disasm-cache] [--client-layout <path>]
```
- **Outputs**: `.cache/ref-audit/match-113c-114d.json` (`d2w-ref-match-v1`), `.cache/ref-audit/scmd-0x00-0xb4.json` (`d2w-scmd-map-v1`), and optionally `.cache/ref-audit/phase2/client-anchors-113c.json` (`d2w-client-anchors-v1` with PE exports, client S1 tables, assertion/string matches, and `kb/` `.text` VA index)
- **Exit codes**: `0` = success, `2` = missing input or fail-closed dispatch-table validation error

### `query_ref.py` (on-demand query & isolated workpack exporter)
Prints side-by-side v1.13c metadata, `objdump` slice, matched reference context, flags, and repository pointers for a single VA or S2C opcode, or exports batched Markdown workpacks for manual audit. Refuses to write outside `<repo_root>/.cache/` by default.

```bash
python3 tools/oracle/ref-audit/query_ref.py \
  [--match .cache/ref-audit/match-113c-114d.json] \
  [--scmd .cache/ref-audit/scmd-0x00-0xb4.json] \
  [--index .cache/ref-audit/ref-index-114d.json] \
  [--ref-dir "$REDIVIVUS_DIR"] \
  [--d2-data "$D2_DATA_DIR"] \
  [--repo-root .] \
  [--pin-file tools/oracle/ref-audit/PINNED_REF.json] \
  (--va 0x6FCC80C0 | --s2c 0x62 | --client-va D2Client:0x6FADA750 | --export-pilot-server .cache/ref-audit/workpacks/server | --export-pilot-client .cache/ref-audit/workpacks/client | --export-server-stage .cache/ref-audit/phase2/workpacks/server-s1 --stage-manifest <json> [--stage 1] [--batch-size 15] | --export-client-stage .cache/ref-audit/phase2/workpacks/client-s1 --targets-file <json> [--client-anchors <json>]) \
  [--include-callees] [--max-insns 200] [--no-disasm-cache] [--allow-outside-cache]
```
- **Exit codes**: `0` = success, `2` = missing target or output path outside `.cache/`

### `audit_report_schema.py` (arbitration validator, ROI report & offline issue drafts)
Enforces 100% unique target coverage, mandatory v1.13c `objdumpProof` on both `confirmed_113c_*` and `version_delta_113d_114d` findings, clean-room leak detection, and generic + external-denylist privacy scanning. Computes the 5 Go/No-Go ROI metrics and generates a Markdown report plus offline issue drafts.

```bash
python3 tools/oracle/ref-audit/audit_report_schema.py \
  [--server-findings .cache/ref-audit/pilot-server-findings.json] \
  [--client-findings .cache/ref-audit/pilot-client-findings.json] \
  [--match .cache/ref-audit/match-113c-114d.json] \
  [--scmd .cache/ref-audit/scmd-0x00-0xb4.json] \
  [--repo-root .] \
  [--out-report .cache/ref-audit/reports/pilot-roi-report.md] \
  [--out-issues .cache/ref-audit/reports/gitea-issue-drafts.json] \
  [--mode {pilot,phase2}] \
  [--expected-server-targets <json>] [--expected-client-targets <json>] \
  [--stage <1..4>] [--stage-tag srv-s1] [--emit-comment-2126] \
  [--pii-denylist-file /path/to/external-denylist.txt] \
  [--elapsed "1h 20m"] \
  [--check-only]
```
- **Outputs**: `.cache/ref-audit/reports/pilot-roi-report.md` (or Phase 2 stage reconciliation report with `<!-- phase2-summary: {...} -->` under `--mode phase2`), `.cache/ref-audit/reports/gitea-issue-drafts.json` (`d2w-gitea-drafts-v1`; Pilot `#2126` comment is suppressed by default in `phase2` mode)
- **Exit codes**: `0` = all checks passed, `1` = validation failure

## Tests

Unit tests use self-contained synthetic fixtures and require neither `~/redivivus-ref` nor `~/d2-data`:

```bash
npx vitest run tests/oracle/ref-audit/ref-audit.test.ts
```

## Clean-Room & Hygiene Rules

1. **No external source in git**: Never commit reference `.cpp`, `.h`, `.map` files, or anything under `.cache/ref-audit/`.
2. **No code copy-paste**: Never copy external C++ snippets into `src/`, `kb/`, commit messages, or issue descriptions; always re-derive fixes cleanly from local v1.13c DLL disassembly.
3. **Cache-only exports**: Keep all `query_ref.py` workpacks under `.cache/ref-audit/`; never export them to tracked directories such as `docs/` or `kb/`.
4. **Portable, identifier-free repo files**: Use `REDIVIVUS_DIR`, `D2_DATA_DIR`, and `os.path.expanduser("~")`—never hardcode user-specific absolute paths, personal/corporate identifiers, emails, or tokens in scripts, tests, docs, or commits. Supply any private denylist solely through an external file via `--pii-denylist-file` or `REF_AUDIT_PII_DENYLIST`.
5. **Preserve sealed kernel contracts**: Do not modify `src/server/va-trace-113c.ts`, `tools/oracle/callgraph/dispatch-tables-113c.json`, or existing `tsSymbol` identifiers during audits or fixes.
