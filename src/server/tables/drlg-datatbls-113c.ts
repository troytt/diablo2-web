/**
 * Official Diablo II: Lord of Destruction v1.13c compiled DRLG binary tables
 * (`LevelDefs`, `LvlPrest`, `LvlTypes`, `gPortalLevelIds`, `LvlWarp`, `LvlMaze`,
 * `LvlSub` + index table, `MonPreset`) and `D2Common.dll` `.rdata`/`.data` static
 * DRLG slices, plus browser-isomorphic DT1 hash loader and `drlg-bundle` parser.
 *
 * Pure browser-isomorphic TypeScript:
 * - Zero Node built-ins (`node:*`), zero external imports outside `src/server/`.
 * - Zero `Array.prototype.sort` / `toSorted` calls.
 * - Byte-for-byte identical to official 1.13c post-load DRLG tables in `D2Common.dll`.
 * - Every hydration slot uses zero-boundary-safe guards so invoking over real 1.13c
 *   snapshots, `d2game-datatbls-113c.img.gz`, or `drlg-datatbls-113c.img.gz` performs
 *   strictly `0` writes and `0` allocations.
 * - NEVER hydrates `0x6FDD908C` (`Fog!#10209`) or `0x6FDE3D00`.
 */

import { registerDrlgMemoryHooks113c } from '../common/drlg/drlg-hooks.ts'
import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../common/inline-helpers.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'
import { inflateBase64Bytes113c } from './item-datatbls-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_STATIC_VA_113C,
  getDecodedMonsterDataTables113c,
} from './monster-datatbls-113c.ts'
import {
  D2COMMON_TIME_IAT_1_VA_113C,
  D2COMMON_TIME_IAT_2_VA_113C,
  D2COMMON_TIME_IAT_SENTINEL_113C,
  OBJECTS_TXT_COUNT_113C,
  OBJECTS_TXT_COUNT_VA_113C,
  OBJECTS_TXT_PTR_VA_113C,
  ensureFullObjectsTxtTable113c,
} from './phase2d-datatbls-113c.ts'

export const LEVELS_TXT_PTR_VA_113C = 0x6fdf0b30
export const LEVELS_TXT_COUNT_VA_113C = 0x6fdf0b34
export const LEVELS_TXT_COUNT_113C = 137

export const LEVEL_DEFS_PTR_VA_113C = 0x6fdf0b38
export const LEVEL_DEFS_COUNT_113C = 137
export const LEVEL_DEFS_STRIDE_113C = 0x9c

export const LVL_PREST_PTR_VA_113C = 0x6fdf0b3c
export const LVL_PREST_COUNT_VA_113C = 0x6fdf0b40
export const LVL_PREST_COUNT_113C = 1091
export const LVL_PREST_STRIDE_113C = 0x1b0

export const LVL_TYPES_PTR_VA_113C = 0x6fdf141c
export const LVL_TYPES_COUNT_VA_113C = 0x6fdf1428
export const LVL_TYPES_COUNT_113C = 36
export const LVL_TYPES_STRIDE_113C = 0x788

export const PORTAL_LEVEL_IDS_PTR_VA_113C = 0x6fdf1420
export const PORTAL_LEVEL_IDS_COUNT_VA_113C = 0x6fdf1424
export const PORTAL_LEVEL_IDS_COUNT_113C = 16

export const LVL_WARP_PTR_VA_113C = 0x6fdf142c
export const LVL_WARP_COUNT_VA_113C = 0x6fdf1430
export const LVL_WARP_COUNT_113C = 88
export const LVL_WARP_STRIDE_113C = 0x30

export const LVL_MAZE_PTR_VA_113C = 0x6fdf1434
export const LVL_MAZE_COUNT_VA_113C = 0x6fdf1438
export const LVL_MAZE_COUNT_113C = 81
export const LVL_MAZE_STRIDE_113C = 0x1c

export const LVL_SUB_PTR_VA_113C = 0x6fdf143c
export const LVL_SUB_COUNT_VA_113C = 0x6fdf1440
export const LVL_SUB_INDEX_PTR_VA_113C = 0x6fdf1444
export const LVL_SUB_COUNT_113C = 34
export const LVL_SUB_STRIDE_113C = 0x15c
export const LVL_SUB_INDEX_COUNT_113C = 13

export const MON_PRESET_BASE_PTR_VA_113C = 0x6fdf0980
export const MON_PRESET_ACT_PTRS_VA_113C = 0x6fdf0984
export const MON_PRESET_ACT_COUNTS_VA_113C = 0x6fdf0998
export const MON_PRESET_ACT_COUNTS_113C = [47, 59, 39, 28, 56] as const

export const D2COMMON_INV_BIT_MASKS_PTR_VA_113C = 0x6fdd9078
export const D2COMMON_BIT_MASKS_PTR_VA_113C = 0x6fdd90b0
export const D2COMMON_SUPERUNIQUES_COUNT_VA_113C = 0x6fdf09b4
export const D2COMMON_SUPERUNIQUES_COUNT_113C = 66

const LEVEL_DEFS_BIN_B64_113C =
  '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'

const LVL_PREST_BIN_B64_113C =
  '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' +
  'vTwT/Obycf9st9jhIS7xiv851//+Pw=='

const LVL_TYPES_BIN_B64_113C =
  '7Z3bcts4EoZ39vA4u5Vk5gUsyXY8a1dclnZ9w6qpFglJGFMACwCtaJ9+SUqWFIcACDB0HOdXVWTn' +
  '4nPj/OPQaLz7S/znHViwYMGCBQu212dyNjtLLq8/jc6uk9nV9fk0OUvN+2QmNyK5yKVU/8rM+wj2' +
  '0/xPlhptpZ12mUhZuN1PpcmqBOvkjj8yW7p9rDZSsA3leQvvSrNRjGlHmt99+zo6pNlV1j52VqX7' +
  'UsmyaMF97EjxbGmpKPRFsGDBgnV/fhlYh2ceXRpADw+sS8eH1KU++u/SNB87Jq5EpN0+Gj7O+WLx' +
  'ITLNNfs+iL1U9Mi2pLJk2fymsoi2MZZK2CrJW78ltxWzl53W7VnH2a06VHS7uqi6EBNxdgspstj8' +
  'FmWW5axHfkdB7LhqELr5zlTo3P9g18g1i67fDa2LsDr6JmuOsTSGlu0tq886CVr6KnT42K4HWuOB' +
  'BQsWLFiw0GG7DqttYZIRadua1Mt6FtOoK7BgwYIFCx22a6kslVdLB9jT7rPHu0vzmUpXEXOHhq2s' +
  'O1AbeyMFaaO2yQWllEXuxQ11Lt1nHx79CSxYsGB/SB3+Xno4IqUofdDJwpFsp93bnITRHwLt7tm5' +
  '/Bye30Oa546tBz+rNDNB+n9g2WduMhHHSscZE/oiWLBgwfbS4R9aH6J1uKf+z6QypWIhPk+dNG2A' +
  'udLBrjbEVVlAS8GCBQsWOvwiOjzA/aHBdXjINEOHwYIFC/ZV6vCYzIplKk/OchN8TvvEjuViwVTY' +
  'Gu+JnVb6IFgWpWkx6+Enu6nMy3WY/vdZS/fa/39K84ViOpVBdxcOrCqX1uNl9CewYMGC/Z46TKlc' +
  'zw8u07q7/9CBrQd7bVSgDu/YyUbYUC/7n8KKetk4Dd+xJDJSnLVqMdomWLBgwYIN0OFecTwUr3SQ' +
  '1omp/kjsvfg+cTz6xNMYKjYV2iZYsGDBgu2swx92Olxrij2ijpu9t6yhu7CjkudZJDsmQXksW6p5' +
  'bJovybhCnrjZklRsfqcrWcTanVE1XxGx9buUIjzNt5RTyvY/guZoH47znYpex7I3TBP24cGCBfsa' +
  '2L+6x60p2zDlE1MnO17Reh7JXhm2jrV7RxmtmTAD+GmBBQsWLFiwL6TD+3XLR1JsHRav9Uv2Ig85' +
  '4/2SPRcmmq3dvFRnv6UDOy3n/6z4kD3t56wlx272SjxyfW9byKNdgwULFuzPqsNjludWWerAWmX4' +
  'pytv6DBYsGDBgg3Q4T7nw0d/KZk+6LC15YGdlCL0/HDEl80rPru3fO74cmU6vpn0nL1mC9PVP+w5' +
  'azmA9OX3I6Ms9sxzJAUb4rzUl99m00EH7Vkc36dZN3+juz/cid0Z5TO5nt8F7Dv0Of9/bvc6wO7R' +
  '/480D+wLR7uV0bFUIWVVPw0V23+P7Tn0bapvdIZ/q3j6kG9D8ntsV6kq52HlfEPLpTTJuTCKrI8f' +
  'udmPMmfx46TL18JVv2PHHcsudv/Lq1XWkkWVc90mbRuWfrsFC9xzrM01Xy5fmDepwx3y7WJ3bUSH' +
  '7mnv7K64WOoI/6GKrbTBlEyFjgE7u4qRtgXi8Nu1apKPnZS2207d6kgbVuiIdj1lqbLFWfHapVyR' +
  'XlFUWTFV2E/wMZ8GCxYs1sPHeZ775pKbnbAIf9pOc1PUM1iwYMGCfeM6fKZSEiyZVmJoSlJbxD0E' +
  'CxYsWLBgX0qHf00mMn0wzV1eSSZo7/GUVTxbhpy3nLCT0LPlE/ZjaXRsmm9IPQTFxD5hb7eK1jwg' +
  'FucJWx/42LzaurD3ITHAT9jpitKHsHL+vRTLnDVRSzT2lsGCBQs28vO34bR05x6STCpFu1SkdYi2' +
  'nLA3ZRamD0+s2tpRD3tZaYuw0n10yc9eqiIsv03YsPp7ROIhYt4xi6zffZpr9Q88W/41mRY8qxK9' +
  '+xHk53GwO6l+WK+0ucvqVsrgGC8Hu7fb5XqLeQdYsGBfSod/RC39d1mldH+mreNY10rax14JwxSX' +
  'KkjT9uydlItgDd+zUxaf5hmrn8ZgOibN7iAvr2zOMlP0yEVKuat5eFlH0DQv6yhqL+soaox5YMG+' +
  'WR3er1uuLdEwUN5gwYIFCxbsgDp8sgfIrHfbUN5gwYIFCxbsIDrcZ493F+fZjbpZT1xr1DNYsGDB' +
  'gn3TOvxbciGVSW5z+h+F+rXsWfdpqZs9/xzPVl/M9faRha3DSsW987hnr8TjHzafZR/riwGCdg0W' +
  'LFiwb4/9+8C6FBVfas+eqXT1h2NN7GJHdUw8B+xixyviIpKdcG1cQjyYhpdqEWu3YadGlanB/XCw' +
  'YMGCfV06fE2P0TrcsFHvD/9WyRnNY+02bB+7rjs8vvxWa/iNy7SLvRLxbFNWgm1iWFf8bx87LVjK' +
  'KTjNneYO6MdgwYL9uXX4/HNBQnMpkuYC8TynarRec7P6atT0skt7oHkv+8BYsWkfq72sNCum2qXN' +
  'y+qV4oLFpXkTsoY/spqzJasNWyLUe+2mMs95/d8u71o8t1tQS9V2s2tYwD3er/Ir5Ca2rIz13pOL' +
  '3V2YLnme1fHLv/4DLnba2F0wW7BVr90NbQsTnt+GXVOV4PbDFi+b5qUxrONbnM9YezF3KCtVzfLS' +
  '1rc8AtjF8yk5xniwb4n9R/Xvl059gnTKRNbmc+VnU1oXsf04bszbsfYJwPcaP7qxOjK/cRq+Zwv+' +
  'EFvO1UAt0lVcOdsHefRjsGDBQodPx8vLHprWR0vTgHfxvrIrleELzrIILY1bp017rNOe9LDZ6Q1c' +
  '8/TXw/l+gRi2ljY91ng7uwUXrC6vMLv7NJMx7S/NdWGV4ill7IXnWX3mpH3mhn3m0XFztFmPPZr+' +
  '88q4+ex91QkMWxc5a39kxsXeVAOkIS5mskgWLWdqXdk2w13ZtvftXOxVysb0yKw+sV3Ye1KFDhyv' +
  '6ih8OgnxwXnOXpRKcL2KGicLJqL3d1Ysz9s3pYbW4c2xbfI292fMe8CCBQsWLNjhdJinLK3nPdxy' +
  'BwnlDRYsWLBgwQ6nw3OiPCeubP5HndhFu/NzJ7YU2c7f6ku+O7vIQ/aIjvmVKs+0kaL73tSBNSsl' +
  'W/y80DbBggULFmw3Hca9Jdxb8rND3luysCcHNnbjGAPAggX7o+nw/wE='

const PORTAL_LEVEL_IDS_BIN_B64_113C = 'Y2RgYGAGYlYgZgdiaSCWBWJFIFYBYg0g1gZiXSDWA2JTIDYDYi8gbgNiAA=='

const LVL_WARP_BIN_B64_113C =
  'lVc5UBNhGF2WJCje933fFyreiiKoUcEjMJMmjYyTymEohIIGCyoKKNwiVQpsKKwooKGxobGhwIbG' +
  'hkIbCm1SiCR+3/j+mTff/CQsM9/ssnn75n33v0EQBBOVSqUolpP7PrFk8P+vTkweV/Qair3Fs9/y' +
  'bILwAd6px++M1+usYNWycp8nfsfNeOX4afCO36cnIbYoz0bEBuW+AI4kMEnDnwT/tFgG/PWEqzf4' +
  'FOITiamvo6TfXQPCN4jNUHwGDT40+HViJeBbTDyTnniuh7+M53xZfCP458Q0Nhny9688Cwx+g5hi' +
  'P4B/lHKrsS7jHYffCPwE4sl6Qk88NwHv4lmo4e9msQXBTorNm/hoLVj+LYhPhPoZrlGfW8W+w9+c' +
  '0dPgwW+LqX876n+t+ncgXyXEmbkDT73tRD1/EkvDX4ctE4fD78I7qqcN+V0GrtGT393g7xHTXpmi' +
  'vkp68rtH7Itgv6LenL/LpIXxe8W0d5eAH67RL/uQL+2xN4QPjc8Ovx/636E+p4g74dFzAPXWQ3iO' +
  'vZ0nB8VUu77zGfNEfVXcime+HUL96Dvjcp+l2Gg9rJj5dhj6i+jHIU9sGH8E+hlv5xTjj6JfFqE/' +
  'Z/Rb/mOYbwOIz7hn/nD8j8PfEeqvavgT0MP8zt+Upx5O4v8B1GfBkyfGn6rCn/DoOY14tkP/fI1+' +
  'PAN8k1iz3P/w7DvGn4Weopm33CuMP4d9NIB+Hzf8y6b+z2OeRODn+JRRb4y/gN9987DimScXwd8E' +
  'Pb/MbrT8l+DvmFin3H+sUc9NYt9QP1ngq9XzZeiZhf4c5Uv9tfgr6N8Z1EPW1I/Vc1VsDPNZY5+m' +
  '+baC+DO+OeY8v4Z9MYN45mrUw3XM7SLtX1vPrOcGzm+Ov89zlmH+m6iFEs0356+eH/6Y/N6Cv+48' +
  'WWv/3ka/LJn5GeB8Ys97dxCfBZz3ch79jL8rNo36z68yfxh/D/M28syTlAffEjO/92PiH9B5I2Pm' +
  'Q52n/lvp/OPw3F9W/8OYetqw33WfDpn96OuXduSL8dXOS49i8j+Oyf+E6qeA+ckz0+6LNObtHPp9' +
  '0MwqG5+n2I+T9H2RJG5XQ9qbvcC776k08BXs3xTlTPHvxZ5hXo1gflp+xque5/A3Qj/2G/28J3uB' +
  'L4E/D3/DVeKpejpi8ndAP+PDVc5jyt+J/EQ030LqR3v+fAGOCOfDPOF9++UlnmnORvF95LBlz/n8' +
  'FenP0/eO+9ax/K8x3yKzO7kfuX4yxL8WfBe0O3/7DTZh4t9F/BlP/G1+u2Pyd8fk/wc='

const LVL_MAZE_BIN_B64_113C =
  'fdbXSkNBEAbglYhEjccQWwRL0AjeGbH32MVre7nTK68sKChWFF/VB/AB3OHMwO+Q/IGfzcmXbGbL' +
  'ySYbQmiAFDW/8aI5to0QtJbYNkHQWsnncsRCnVrk0UYsIdZOLE+sENJa5bock9VInR3EunQ+zNG6' +
  'wTqd9YDlnRXBcs563Tqg9YV0nTCJWj/0hxEb0PdZ0Aa1PgvaEOlzmPRZJn2O6FoUYE3MxtzY0Sqk' +
  'lnFSy4Tbn1bTTyaESWJTxKaJzdQxqWXWjQ9tjti8GzPaAvm+RdLnErFlt0a218RW3FyjVWvsT7NV' +
  '9xqu0RqpZZ3YBrFNYlvEtontENsN6ZxabHyyJ/bIGu0TO3CWwP1+SOyI2DGxE2KnxM5iW4LY2Etx' +
  '7Od17mmxC90LtX4nLvV5Jfy/98WuyFl17fYZzuctsXs9WyxoN+5cqWrE7pzZHIg9EHt08zmqEXsi' +
  '9hzbDATH/kLsldhbSP8bWHDs78Q+iH0S+yLn7Tep8w8='

const LVL_SUB_BIN_B64_113C =
  '7dpBT9swFAfw1DSsC0gbUg/bZR9hEmGHHWnXsk0rarVUQqoioTQ2kJHGlZMMuO2bs4a6wrh247TK' +
  'xdjSnyAkivjp8fpegmVZVq8z7vjfB8NuZ+CPfw76nt8Js2N/mGcQY5L6XUwgIt/i6Ooq/QzTY4s7' +
  'De5qzrOHmu15BGGMRLaWsRUeoF63mCSImLpVP3vKtsuPIltgbIWnqWB7ETzMcZRksn7wuDgNDW2h' +
  'II+Cs/rd2VSw9WZBHBvbara2gq13Q6IEXUjfxoztrrY9Y1ub7Zmxrc32h7GtaLuvYpvhZNPS8PT6' +
  'p/rZfqKB9LqqxSJtel3NoEUOmXlU1XZMEEpLbPc0rFuXmrrU12VsWV8g8VWxHeVw06pLe0JTO9sJ' +
  'tW3TuIwn69vifFtVesJdMJu7ct6l7an2e9lE8DVbch+hkm1Zv9XQ1mU+b1Nbm3N1uB4LqKmq7XD6' +
  'B4VZSd029Ou3bUFsQYAgxXkjs3XN/YRdZ7CWgq3Zeeu2NbtDfbbnxrY2276xrWj7VsG2l29ceZ9+' +
  'XlND2zM6Y/Hh54RdbH/j8NYtmW+BhrYjmjLfJp27trUtq9vXbNtifNn5VsW2i8t7wj9NbVV6gmx3' +
  'ULEdBfGszNbS8F6Nw72PTZg9lw2gdctG2ZZE4W38sHFOKP4ydLR1qKnD2NpM/fK2oKKtF5J8WvJe' +
  'ZlnvtbadcP2A7Q9A4Lv6/nXb/v08SNIIJ74XoWvkewm+mwdZeBNfC4wL2yMN6/ajIKLe2pBEzTYr' +
  'njwECSSLiWH9CURhe9L8qp3tL0HeCWJLZt4tbNf+D2S5m3x4FXuZ6L7jviCFxYGSbfrcEy6j5C9X' +
  'ubr2BFeQKj3hYIu6XUC/0NW1J4jq1qG1ys5gsro9VLL9cn8yDchiFAsguiR5/PKxL+Cu5ixt/wM='

const LVL_SUB_INDEX_BIN_B64_113C = 'DcMxCsAgAASws4pDJx3cBPH/nzSBJEnxs9rs/g6ny+3x+gA='

const MON_PRESET_BIN_B64_113C =
  'XdLJTlRBFADQuvXe06YZpBVlHhoQwYUzApoYd/AdbtzhQjf6BbpUwODwD04r1xpnN/oL/oA4LJzw' +
  'MCQG0zmpW/feqltJv4ilFHGLZVZY5TZPuMdd7qdIDfZSbdeeijMbv7StkK/H1h2d1kZEapPv+Hc+' +
  '5uUX5Jv2o4wxniI7n92V3Zndk0vMyrvYTY0WujjEZMrxgIc84rHXpJ3iBS95wwde8Votb758q+dH' +
  'yrlu/chXucL6jOe85R3v5WvW8565R9zJPrq272h4+jwL6k25UcYYV7ssfyV2vCu30kY7HbgzuzM3' +
  'cG9cdeYan8Q/KVMR37zMLyaiiEl+iX/zh3VqUaQWHXVaaZeb17fAlNp+uSajjDGuvqi2Zr1gvclF' +
  'fQfUulOR9Wdx3oh76KWPfgYYZIjh5HWpNKs0qzSjNKM0ozSjjEvyN7jOCsEd+WT9kso8gjPZmexM' +
  'diYfZELPkp5lpvluvxplnkpVrEfl76vCF+KDqaLwpfSkKh9Wa7Gv2ff6Uvvpk1vT/zmqNCCu1Evq' +
  'eobVBxlKm2eiW25E3Cvuoz9X+Zj9sLjJDLPMMaJ2xMyjHOcEJznFNKeZYZY5znDWXeecXTGzEHea' +
  'l9L//gI='

const D2COMMON_DT1_GLOBAL_PREFIX_B64_113C = 'c3EMcYxx9/F3cvRhyM0sLgYA'

const D2COMMON_OUTPLACE_TABLES_B64_113C =
  '5ZPJSgNBFEWruzVxzKCg4MbZDA74Ee7EARH9BAeSVOY4LbISl/6QGmeXrgryNXoqlPAILl0kpuCE' +
  'd9Ld8G7VK+X5gfI8L/A9X/GjWH2QoZoOlIpR90MWn8Hj1CHI4bOBaq0waHwOH6MegDw+j49TD0IB' +
  'X8AnqIegiC+674ehhC85H4EynsAnqUehgifd8whU8ZTzKNTwNF6AOyjCPZTgAcrQgAo8QhWeoAbP' +
  'cAYvcA6vcAFvcAnvcAUf8HlotN2fL7fqB0a7Nlr/3e4Y7VN7znf3jN0a5Tu378fFcyW+ld4py+ZN' +
  'iP6sTwlvbBgdFnlsvlBbXjs/QRflTYr+1reNTome6/tGp2VefFnmxVdk3i2jV92d6sT8Nu/aL/10' +
  '6vn8Rd7rtnm++cf5bb4jmWfT6GM5z9zPk7b7eyrmudv2w+bN9Ng8Z9vmOScyN6JNrcX5xiJNne/i' +
  '81XkqfTQ+f6sbw=='

const D2COMMON_DT1_UNIVERSAL_FMT_B64_113C =
  'Uy2OCcnMSS2OcUwuMYxxSiwqSkzOLo4JTywq0EspMWRQxS7vmVeWWRyemINFjX9pSUp+flFxjFNO' +
  'Yl42WAEQMAIxMxADAA=='

const D2COMMON_OUTDOORS_VERTEX_D_B64_113C = 'Y2SAgP9AAGUyMCKJAQA='

const D2COMMON_TOWN_DT1_FMT_B64_113C =
  'Uy2OCcnMSS2OcXQOMY7xLi1KLC6JKU4tKdZLKTFkYGBQhcsnlxjFhOSX58W4F+WX5qVgkTeEyLvl' +
  '5OcXQaUZAA=='

const D2COMMON_ANIM_MODE_TBL_B64_113C = 'Y2BABVZAbANluwGxHRA7ALETELsgqfOA0oxo+gE='

const D2COMMON_OUTPLACE_RDATA_B64_113C =
  'jZJLDoAgDERb6gJ3eleVrTdXGqeJVhpoMlAeU36BiChVSRXTExN649Yb13wF15rsuGDsOUNLwy/g' +
  'if6RHU+Q5xL4JfCT3Xn6cg643VeT1nnOYF8t4tf7RtGb9z4eqOXA31tv9Bw8uP9emw0qL7PyAyp4' +
  'pxm6EPbHNL8B'

export interface DecodedDrlgDataTables113c {
  readonly levelDefs: Uint8Array
  readonly lvlPrest: Uint8Array
  readonly lvlTypes: Uint8Array
  readonly portalLevelIds: Uint8Array
  readonly lvlWarp: Uint8Array
  readonly lvlMaze: Uint8Array
  readonly lvlSub: Uint8Array
  readonly lvlSubIndex: Uint8Array
  readonly monPreset: Uint8Array
  readonly dt1GlobalPrefix: Uint8Array
  readonly outPlaceTables: Uint8Array
  readonly dt1UniversalFmt: Uint8Array
  readonly outdoorsVertexD: Uint8Array
  readonly townDt1Fmt: Uint8Array
  readonly animModeTbl: Uint8Array
  readonly outPlaceRdata: Uint8Array
}

let cachedDecodedDrlgTables: DecodedDrlgDataTables113c | null = null

export function getDecodedDrlgDataTables113c(): DecodedDrlgDataTables113c {
  if (cachedDecodedDrlgTables !== null) {
    return cachedDecodedDrlgTables
  }
  cachedDecodedDrlgTables = {
    levelDefs: inflateBase64Bytes113c(LEVEL_DEFS_BIN_B64_113C, LEVEL_DEFS_COUNT_113C * LEVEL_DEFS_STRIDE_113C),
    lvlPrest: inflateBase64Bytes113c(LVL_PREST_BIN_B64_113C, LVL_PREST_COUNT_113C * LVL_PREST_STRIDE_113C),
    lvlTypes: inflateBase64Bytes113c(LVL_TYPES_BIN_B64_113C, LVL_TYPES_COUNT_113C * LVL_TYPES_STRIDE_113C),
    portalLevelIds: inflateBase64Bytes113c(PORTAL_LEVEL_IDS_BIN_B64_113C, PORTAL_LEVEL_IDS_COUNT_113C * 4),
    lvlWarp: inflateBase64Bytes113c(LVL_WARP_BIN_B64_113C, LVL_WARP_COUNT_113C * LVL_WARP_STRIDE_113C),
    lvlMaze: inflateBase64Bytes113c(LVL_MAZE_BIN_B64_113C, LVL_MAZE_COUNT_113C * LVL_MAZE_STRIDE_113C),
    lvlSub: inflateBase64Bytes113c(LVL_SUB_BIN_B64_113C, LVL_SUB_COUNT_113C * LVL_SUB_STRIDE_113C),
    lvlSubIndex: inflateBase64Bytes113c(LVL_SUB_INDEX_BIN_B64_113C, LVL_SUB_INDEX_COUNT_113C * 4),
    monPreset: inflateBase64Bytes113c(MON_PRESET_BIN_B64_113C, (47 + 59 + 39 + 28 + 56) * 4),
    dt1GlobalPrefix: inflateBase64Bytes113c(D2COMMON_DT1_GLOBAL_PREFIX_B64_113C, 16),
    outPlaceTables: inflateBase64Bytes113c(D2COMMON_OUTPLACE_TABLES_B64_113C, 0x9a8),
    dt1UniversalFmt: inflateBase64Bytes113c(D2COMMON_DT1_UNIVERSAL_FMT_B64_113C, 0x70),
    outdoorsVertexD: inflateBase64Bytes113c(D2COMMON_OUTDOORS_VERTEX_D_B64_113C, 0x20),
    townDt1Fmt: inflateBase64Bytes113c(D2COMMON_TOWN_DT1_FMT_B64_113C, 0x60),
    animModeTbl: inflateBase64Bytes113c(D2COMMON_ANIM_MODE_TBL_B64_113C, 0x50),
    outPlaceRdata: inflateBase64Bytes113c(D2COMMON_OUTPLACE_RDATA_B64_113C, 0x2b0),
  }
  return cachedDecodedDrlgTables
}

function readU32IfLoaded113c(m: Memory113c, va: number): number {
  return hasLoadedU32_113c(m, va) ? (m.u32(va >>> 0) >>> 0) : 0
}

function writeBytes113c(m: Memory113c, destVa: number, bytes: Uint8Array): void {
  const base = destVa >>> 0
  const len = bytes.length
  const fullDwords = len >>> 2
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len)
  for (let i = 0; i < fullDwords; i++) {
    m.setU32((base + (i << 2)) >>> 0, dv.getUint32(i << 2, true))
  }
  for (let i = fullDwords << 2; i < len; i++) {
    m.setU8((base + i) >>> 0, bytes[i]!)
  }
}

function allocAndLoadBytes113c(m: Memory113c, bytes: Uint8Array): number {
  const ptr = m.alloc(bytes.length) >>> 0
  writeBytes113c(m, ptr, bytes)
  return ptr
}

/**
 * Hydrates all 9 compiled 1.13c DRLG binary tables, required `D2Common.dll` `.rdata`/`.data`
 * DRLG slices, `gdwBitMasks` / `gdwInvBitMasks`, and `Levels.bin` / `Objects.bin` pointers
 * into `m`.
 *
 * Strictly zero-boundary-safe: calling over any of the 42 real snapshots,
 * `d2game-datatbls-113c.img.gz`, or `drlg-datatbls-113c.img.gz` performs strictly `0` writes
 * and `0` allocations. NEVER touches `0x6FDD908C` or `0x6FDE3D00`.
 */
export function hydrateDrlgDataTablesIntoMemory113c(m: Memory113c): void {
  const t = getDecodedDrlgDataTables113c()

  // 0. Ensure `sgptDataTables` pointer, `Levels.bin`, `Objects.bin`, and `SuperUniques` count
  if (readU32IfLoaded113c(m, D2COMMON_SGPT_DATATABLES_VA_113C) === 0) {
    m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, D2COMMON_SGPT_DATATABLES_STATIC_VA_113C)
  }
  if (
    readU32IfLoaded113c(m, LEVELS_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LEVELS_TXT_COUNT_VA_113C) < LEVELS_TXT_COUNT_113C
  ) {
    const pLevels = allocAndLoadBytes113c(m, getDecodedMonsterDataTables113c().levels)
    m.setU32(LEVELS_TXT_PTR_VA_113C, pLevels)
    m.setU32(LEVELS_TXT_COUNT_VA_113C, LEVELS_TXT_COUNT_113C)
  }
  if (
    readU32IfLoaded113c(m, OBJECTS_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, OBJECTS_TXT_COUNT_VA_113C) < OBJECTS_TXT_COUNT_113C
  ) {
    ensureFullObjectsTxtTable113c(m)
  }
  if (readU32IfLoaded113c(m, D2COMMON_SUPERUNIQUES_COUNT_VA_113C) === 0) {
    m.setU32(D2COMMON_SUPERUNIQUES_COUNT_VA_113C, D2COMMON_SUPERUNIQUES_COUNT_113C)
  }

  // 1. `LevelDefs.bin` (`0x6FDF0B38`, 137 × 0x9C)
  if (readU32IfLoaded113c(m, LEVEL_DEFS_PTR_VA_113C) === 0) {
    const pLevelDefs = allocAndLoadBytes113c(m, t.levelDefs)
    m.setU32(LEVEL_DEFS_PTR_VA_113C, pLevelDefs)
  }

  // 2. `LvlPrest.bin` (`0x6FDF0B3C` ptr, `0x6FDF0B40` cnt = 1091, stride 0x1B0)
  if (
    readU32IfLoaded113c(m, LVL_PREST_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LVL_PREST_COUNT_VA_113C) < LVL_PREST_COUNT_113C
  ) {
    const pLvlPrest = allocAndLoadBytes113c(m, t.lvlPrest)
    m.setU32(LVL_PREST_PTR_VA_113C, pLvlPrest)
    m.setU32(LVL_PREST_COUNT_VA_113C, LVL_PREST_COUNT_113C)
  }

  // 3. `LvlTypes.bin` (`0x6FDF141C` ptr, `0x6FDF1428` cnt = 36, stride 0x788)
  if (
    readU32IfLoaded113c(m, LVL_TYPES_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LVL_TYPES_COUNT_VA_113C) < LVL_TYPES_COUNT_113C
  ) {
    const pLvlTypes = allocAndLoadBytes113c(m, t.lvlTypes)
    m.setU32(LVL_TYPES_PTR_VA_113C, pLvlTypes)
    m.setU32(LVL_TYPES_COUNT_VA_113C, LVL_TYPES_COUNT_113C)
  }

  // 4. `gPortalLevelIds` (`0x6FDF1420` ptr, `0x6FDF1424` cnt = 16)
  if (
    readU32IfLoaded113c(m, PORTAL_LEVEL_IDS_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, PORTAL_LEVEL_IDS_COUNT_VA_113C) < PORTAL_LEVEL_IDS_COUNT_113C
  ) {
    const pPortalIds = allocAndLoadBytes113c(m, t.portalLevelIds)
    m.setU32(PORTAL_LEVEL_IDS_PTR_VA_113C, pPortalIds)
    m.setU32(PORTAL_LEVEL_IDS_COUNT_VA_113C, PORTAL_LEVEL_IDS_COUNT_113C)
  }

  // 5. `LvlWarp.bin` (`0x6FDF142C` ptr, `0x6FDF1430` cnt = 88, stride 0x30)
  if (
    readU32IfLoaded113c(m, LVL_WARP_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LVL_WARP_COUNT_VA_113C) < LVL_WARP_COUNT_113C
  ) {
    const pLvlWarp = allocAndLoadBytes113c(m, t.lvlWarp)
    m.setU32(LVL_WARP_PTR_VA_113C, pLvlWarp)
    m.setU32(LVL_WARP_COUNT_VA_113C, LVL_WARP_COUNT_113C)
  }

  // 6. `LvlMaze.bin` (`0x6FDF1434` ptr, `0x6FDF1438` cnt = 81, stride 0x1C)
  if (
    readU32IfLoaded113c(m, LVL_MAZE_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LVL_MAZE_COUNT_VA_113C) < LVL_MAZE_COUNT_113C
  ) {
    const pLvlMaze = allocAndLoadBytes113c(m, t.lvlMaze)
    m.setU32(LVL_MAZE_PTR_VA_113C, pLvlMaze)
    m.setU32(LVL_MAZE_COUNT_VA_113C, LVL_MAZE_COUNT_113C)
  }

  // 7. `LvlSub.bin` (`0x6FDF143C` ptr, `0x6FDF1440` cnt = 34, stride 0x15C) + index (`0x6FDF1444`, 13 u32s)
  if (
    readU32IfLoaded113c(m, LVL_SUB_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, LVL_SUB_COUNT_VA_113C) < LVL_SUB_COUNT_113C
  ) {
    const pLvlSub = allocAndLoadBytes113c(m, t.lvlSub)
    m.setU32(LVL_SUB_PTR_VA_113C, pLvlSub)
    m.setU32(LVL_SUB_COUNT_VA_113C, LVL_SUB_COUNT_113C)
  }
  if (readU32IfLoaded113c(m, LVL_SUB_INDEX_PTR_VA_113C) === 0) {
    const pLvlSubIndex = allocAndLoadBytes113c(m, t.lvlSubIndex)
    m.setU32(LVL_SUB_INDEX_PTR_VA_113C, pLvlSubIndex)
  }

  // 8. `MonPreset.bin` (`0x6FDF0980` base, `0x6FDF0984..0x6FDF0994` per-act ptrs, `0x6FDF0998..0x6FDF09A8` counts)
  if (readU32IfLoaded113c(m, MON_PRESET_BASE_PTR_VA_113C) === 0) {
    const pMonPreset = allocAndLoadBytes113c(m, t.monPreset)
    m.setU32(MON_PRESET_BASE_PTR_VA_113C, pMonPreset)
    let actByteOff = 0
    for (let act = 0; act < MON_PRESET_ACT_COUNTS_113C.length; act++) {
      const cnt = MON_PRESET_ACT_COUNTS_113C[act]!
      m.setU32((MON_PRESET_ACT_PTRS_VA_113C + act * 4) >>> 0, (pMonPreset + actByteOff) >>> 0)
      m.setU32((MON_PRESET_ACT_COUNTS_VA_113C + act * 4) >>> 0, cnt >>> 0)
      actByteOff += cnt * 4
    }
  }

  // 9. `gdwBitMasks` (`0x6FDD90B0`) and `gdwInvBitMasks` (`0x6FDD9078`) — NEVER touch `0x6FDD908C`!
  if (readU32IfLoaded113c(m, D2COMMON_BIT_MASKS_PTR_VA_113C) === 0) {
    const pBitMasks = m.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) {
      m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
    }
    m.setU32(D2COMMON_BIT_MASKS_PTR_VA_113C, pBitMasks)
  }
  if (readU32IfLoaded113c(m, D2COMMON_INV_BIT_MASKS_PTR_VA_113C) === 0) {
    const pInvBitMasks = m.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) {
      m.setU32((pInvBitMasks + i * 4) >>> 0, (~(1 << i)) >>> 0)
    }
    m.setU32(D2COMMON_INV_BIT_MASKS_PTR_VA_113C, pInvBitMasks)
  }

  // 10. `D2Common.dll` time IATs (strictly `!hasLoadedU32_113c` ONLY)
  if (!hasLoadedU32_113c(m, D2COMMON_TIME_IAT_1_VA_113C)) {
    m.setU32(D2COMMON_TIME_IAT_1_VA_113C, D2COMMON_TIME_IAT_SENTINEL_113C)
  }
  if (!hasLoadedU32_113c(m, D2COMMON_TIME_IAT_2_VA_113C)) {
    m.setU32(D2COMMON_TIME_IAT_2_VA_113C, D2COMMON_TIME_IAT_SENTINEL_113C)
  }

  // 11. `D2Common.dll` `.rdata`/`.data` static slices needed by DRLG (NEVER touches `0x6FDE3D00`)
  // 11a. `DATA\GLOBAL\0` (`0x6FDDAD5C..0x6FDDAD6C`)
  if (!hasLoadedU32_113c(m, 0x6fddad5c) || m.u32(0x6fddad5c) === 0) {
    writeBytes113c(m, 0x6fddad5c, t.dt1GlobalPrefix)
  }
  // 11b. Outdoor placement tables + zero coords (`0x6FDDCAB8..0x6FDDD460`; last non-zero `0x6FDDD384`, zero tail `0x6FDDD45C`)
  if (
    !hasLoadedU32_113c(m, 0x6fddcab8) ||
    m.u32(0x6fddcab8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fddd384) ||
    m.u32(0x6fddd384) === 0 ||
    !hasLoadedU32_113c(m, 0x6fddd45c)
  ) {
    writeBytes113c(m, 0x6fddcab8, t.outPlaceTables)
  }
  // 11c. Universal DT1 format strings (`0x6FDDFF70..0x6FDDFFE0`: Warp/InvisWal/Blank.dt1)
  if (
    !hasLoadedU32_113c(m, 0x6fddff70) ||
    m.u32(0x6fddff70) === 0 ||
    !hasLoadedU32_113c(m, 0x6fddffdc) ||
    m.u32(0x6fddffdc) === 0
  ) {
    writeBytes113c(m, 0x6fddff70, t.dt1UniversalFmt)
  }
  // 11d. Outdoors vertex delta tables (`0x6FDE4020..0x6FDE4040`)
  if (
    !hasLoadedU32_113c(m, 0x6fde4020) ||
    m.u32(0x6fde4020) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde403c) ||
    m.u32(0x6fde403c) === 0
  ) {
    writeBytes113c(m, 0x6fde4020, t.outdoorsVertexD)
  }
  // 11e. Act 1/2/3 town DT1 format strings (`0x6FDE46A4..0x6FDE4704`; zero end `0x6FDE4700`)
  if (
    !hasLoadedU32_113c(m, 0x6fde46a4) ||
    m.u32(0x6fde46a4) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde46fc) ||
    m.u32(0x6fde46fc) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde4700)
  ) {
    writeBytes113c(m, 0x6fde46a4, t.townDt1Fmt)
  }
  // 11f. Anim mode table (`0x6FDE4F08..0x6FDE4F58`; zero start/end, first nz `0x6FDE4F18`, last nz `0x6FDE4F48`)
  if (
    !hasLoadedU32_113c(m, 0x6fde4f08) ||
    !hasLoadedU32_113c(m, 0x6fde4f18) ||
    m.u32(0x6fde4f18) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde4f48) ||
    m.u32(0x6fde4f48) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde4f54)
  ) {
    writeBytes113c(m, 0x6fde4f08, t.animModeTbl)
  }
  // 11g. Outdoor vertex compat table (`0x6FDE5350..0x6FDE5600`; zero start, first nz `0x6FDE5354`, last nz `0x6FDE55FC`)
  if (
    !hasLoadedU32_113c(m, 0x6fde5350) ||
    !hasLoadedU32_113c(m, 0x6fde5354) ||
    m.u32(0x6fde5354) === 0 ||
    !hasLoadedU32_113c(m, 0x6fde55fc) ||
    m.u32(0x6fde55fc) === 0
  ) {
    writeBytes113c(m, 0x6fde5350, t.outPlaceRdata)
  }

  // 12. DRLG `.bss` list heads & debug log flags (`0x6FDF146C`, `0x6FDF1470`, `0x6FDF1474`, `0x6FDF147C`) — guard strictly `!hasLoadedU32_113c` ONLY
  if (!hasLoadedU32_113c(m, 0x6fdf146c)) {
    m.setU32(0x6fdf146c, 0)
  }
  if (!hasLoadedU32_113c(m, 0x6fdf1470)) {
    m.setU32(0x6fdf1470, 0)
  }
  if (!hasLoadedU32_113c(m, 0x6fdf1474)) {
    m.setU32(0x6fdf1474, 0)
  }
  if (!hasLoadedU32_113c(m, 0x6fdf147c)) {
    m.setU32(0x6fdf147c, 0)
  }

  // 13. Monster / SuperUnique record counts read by `DRLGPRESET_SpawnPresetUnits113c` (`0x6FD5B320`)
  const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  const monStatsCountVa = (sgpt + 0xa80) >>> 0
  if (!hasLoadedU32_113c(m, monStatsCountVa) || m.u32(monStatsCountVa) === 0) {
    m.setU32(monStatsCountVa, 734)
  }
  const superUniqueCountVa = (sgpt + 0xadc) >>> 0
  if (!hasLoadedU32_113c(m, superUniqueCountVa) || m.u32(superUniqueCountVa) === 0) {
    m.setU32(superUniqueCountVa, 66)
  }
}

/**
 * Pure-data `drlg-bundle` payload (manifest JSON text + binary pack bytes) that can be
 * fetched in a browser or read from disk without passing any function-typed callbacks
 * across bridge option boundaries.
 */
export interface DrlgBundleData113c {
  readonly manifestJson: string
  readonly binData: Uint8Array
}

interface DrlgBundleSliceEntry {
  readonly offset: number
  readonly length: number
}

interface DrlgBundleManifestShape {
  readonly ds1Files?: Readonly<Record<string, DrlgBundleSliceEntry>>
  readonly dt1HeaderFiles?: Readonly<Record<string, DrlgBundleSliceEntry>>
}

export interface DrlgBundleLookup113c {
  readDs1(relPath: string): Uint8Array | null
  readDt1(relPath: string): Uint8Array | null
  readonly ds1Count: number
  readonly dt1Count: number
}

function normalizeDrlgAssetKey113c(relPath: string): string {
  return relPath.trim().replace(/[\\/]+/g, '\\').replace(/^\\+/, '').toLowerCase()
}

function buildBundleSliceMap113c(
  entries: Readonly<Record<string, DrlgBundleSliceEntry>> | undefined,
): Map<string, DrlgBundleSliceEntry> {
  const map = new Map<string, DrlgBundleSliceEntry>()
  if (entries === undefined) {
    return map
  }
  for (const [k, v] of Object.entries(entries)) {
    if (
      v !== null &&
      typeof v === 'object' &&
      Number.isInteger(v.offset) &&
      Number.isInteger(v.length) &&
      v.offset >= 0 &&
      v.length >= 0
    ) {
      map.set(normalizeDrlgAssetKey113c(k), v)
    }
  }
  return map
}

function readBundleSlice113c(
  map: ReadonlyMap<string, DrlgBundleSliceEntry>,
  binData: Uint8Array,
  relPath: string,
): Uint8Array | null {
  const key = normalizeDrlgAssetKey113c(relPath)
  if (key.length === 0) {
    return null
  }
  let entry = map.get(key)
  if (entry === undefined && !key.startsWith('data\\')) {
    entry = map.get(`data\\global\\tiles\\${key}`)
  }
  if (entry === undefined) {
    return null
  }
  const end = entry.offset + entry.length
  if (end > binData.byteLength) {
    throw new RangeError(
      `DrlgBundleData113c slice out of bounds for "${relPath}": [${entry.offset}, ${end}) > ${binData.byteLength}`,
    )
  }
  return binData.subarray(entry.offset, end)
}

export function createDrlgBundleLookup113c(bundle: DrlgBundleData113c): DrlgBundleLookup113c {
  const parsed = JSON.parse(bundle.manifestJson) as DrlgBundleManifestShape
  const ds1Map = buildBundleSliceMap113c(parsed.ds1Files)
  const dt1Map = buildBundleSliceMap113c(parsed.dt1HeaderFiles)
  return {
    ds1Count: ds1Map.size,
    dt1Count: dt1Map.size,
    readDs1(relPath: string): Uint8Array | null {
      return readBundleSlice113c(ds1Map, bundle.binData, relPath)
    },
    readDt1(relPath: string): Uint8Array | null {
      return readBundleSlice113c(dt1Map, bundle.binData, relPath)
    },
  }
}

/**
 * Builds a browser-isomorphic DT1 header + hash-bucket loader backed by `m.alloc(...)`
 * (zero fixed VA collisions, zero `globalThis` state).
 *
 * Matches `D2CMP_10059_FindTiles113c` bucket hash `(((seq << 1) - orient + style) & 0x7F)`
 * and node layout (`style, seq, orient, pBlockList, pNext`).
 */
export function createKernelDt1HashLoader113c(
  m: Memory113c,
  readFile: (relPath: string) => Uint8Array | null,
): (mem: Memory113c, pathStr: string) => number {
  const dt1HashByKey = new Map<string, number>()

  let baseMem: Memory113c & { readonly inner?: Memory113c } = m
  for (let depth = 0; baseMem.inner !== undefined && depth < 16; depth++) {
    baseMem = baseMem.inner
  }

  const dt1Alloc = (mem: Memory113c, size: number): number => {
    const p = mem.alloc(size) >>> 0
    mem.fill(p, size, 0)
    return p
  }

  return (_mem: Memory113c, pathStr: string): number => {
    const targetMem = baseMem
    const normKey = normalizeDrlgAssetKey113c(pathStr)
    if (normKey.length === 0 || normKey === '0' || normKey === 'none') {
      return 0
    }
    const key = normKey.startsWith('data\\') ? normKey : `data\\global\\tiles\\${normKey}`
    const cached = dt1HashByKey.get(key)
    if (cached !== undefined) {
      return cached
    }
    const bytes = readFile(key) ?? (key !== normKey ? readFile(normKey) : null)
    if (bytes === null || bytes.byteLength < 0x114) {
      dt1HashByKey.set(key, 0)
      return 0
    }
    const bdv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const nTiles = bdv.getInt32(0x10c, true)
    const hdrOff = bdv.getUint32(0x110, true)
    if (
      nTiles < 0 ||
      hdrOff < 0x114 ||
      !Number.isSafeInteger(nTiles) ||
      hdrOff + nTiles * 0x60 > bytes.byteLength
    ) {
      dt1HashByKey.set(key, 0)
      return 0
    }
    const hdrBytes = hdrOff + nTiles * 0x60
    const pLib = dt1Alloc(targetMem, hdrBytes)
    writeBytes113c(targetMem, pLib, bytes.subarray(0, hdrBytes))
    for (let i = 0; i < key.length && i < 259; i++) {
      targetMem.setU8((pLib + 0x08 + i) >>> 0, key.charCodeAt(i) & 0xff)
    }
    targetMem.setU8((pLib + 0x08 + Math.min(key.length, 259)) >>> 0, 0)
    const pTilesBase = (pLib + hdrOff) >>> 0
    targetMem.setU32((pLib + 0x110) >>> 0, pTilesBase)
    for (let i = 0; i < nTiles; i++) {
      const pTile = (pTilesBase + i * 0x60) >>> 0
      targetMem.setU32((pTile + 0x58) >>> 0, (pLib + 0x08) >>> 0)
    }
    const pHash = dt1Alloc(targetMem, 0x200)
    for (let i = 0; i < nTiles; i++) {
      const pTile = (pTilesBase + i * 0x60) >>> 0
      const orient = targetMem.u32((pTile + 0x14) >>> 0) | 0
      const style = targetMem.u32((pTile + 0x18) >>> 0) | 0
      const seq = targetMem.u32((pTile + 0x1c) >>> 0) | 0
      const bucket = ((((seq & 0xff) << 1) - (orient & 0xff) + (style & 0xff)) & 0x7f) >>> 0
      const bucketAddr = (pHash + bucket * 4) >>> 0
      let pNode = targetMem.u32(bucketAddr) >>> 0
      let foundNode = 0
      while (pNode !== 0) {
        if (
          (targetMem.u32(pNode) | 0) === style &&
          (targetMem.u32((pNode + 0x04) >>> 0) | 0) === seq &&
          (targetMem.u32((pNode + 0x08) >>> 0) | 0) === orient
        ) {
          foundNode = pNode
          break
        }
        pNode = targetMem.u32((pNode + 0x10) >>> 0) >>> 0
      }
      if (foundNode === 0) {
        const pNewNode = dt1Alloc(targetMem, 0x14)
        targetMem.setU32(pNewNode, style >>> 0)
        targetMem.setU32((pNewNode + 0x04) >>> 0, seq >>> 0)
        targetMem.setU32((pNewNode + 0x08) >>> 0, orient >>> 0)
        targetMem.setU32((pNewNode + 0x10) >>> 0, targetMem.u32(bucketAddr))
        targetMem.setU32(bucketAddr, pNewNode)
        const pBlock = dt1Alloc(targetMem, 0x08)
        targetMem.setU32(pBlock, pTile)
        targetMem.setU32((pBlock + 0x04) >>> 0, 0)
        targetMem.setU32((pNewNode + 0x0c) >>> 0, pBlock)
      } else {
        let pCurBlock = targetMem.u32((foundNode + 0x0c) >>> 0) >>> 0
        let dup = false
        while (pCurBlock !== 0) {
          if ((targetMem.u32(pCurBlock) >>> 0) === pTile) {
            dup = true
            break
          }
          pCurBlock = targetMem.u32((pCurBlock + 0x04) >>> 0) >>> 0
        }
        if (!dup) {
          const pBlock = dt1Alloc(targetMem, 0x08)
          targetMem.setU32(pBlock, pTile)
          targetMem.setU32((pBlock + 0x04) >>> 0, targetMem.u32((foundNode + 0x0c) >>> 0))
          targetMem.setU32((foundNode + 0x0c) >>> 0, pBlock)
        }
      }
    }
    dt1HashByKey.set(key, pHash)
    return pHash
  }
}

/**
 * Convenience helper that parses a pure-data `DrlgBundleData113c` and registers its DS1 and
 * DT1 hash loaders onto `m` via the per-`Memory113c` `WeakMap` hook registry.
 */
export function registerDrlgBundleHooks113c(
  m: Memory113c,
  bundle: DrlgBundleData113c,
): DrlgBundleLookup113c {
  const lookup = createDrlgBundleLookup113c(bundle)
  const loadMpqDt1Hash = createKernelDt1HashLoader113c(m, (relPath) => lookup.readDt1(relPath))
  registerDrlgMemoryHooks113c(m, {
    loadMpqDs1: (_mem, relPath) => lookup.readDs1(relPath),
    loadMpqDt1Hash,
  })
  return lookup
}
