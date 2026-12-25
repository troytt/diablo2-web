/**
 * Issue #1637: attack rating is `D2Common.dll` #10621 @ `0x6FD81EA0`; `0x6FD82B10` lies inside
 * `UNITS_GetDefense` (#10672 @ `0x6FD82890`) and must not be cited as an attack-rate function.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../..')

describe('issue #1637: attack-rating address citations', () => {
  it('no source cites 0x6FD82B10 as attack-rate; d2kern unit.ts and combat-stats cite #10621 @ 0x6FD81EA0', () => {
    for (const rel of ['src/server/common/unit.ts', 'src/client/ui-model/combat-stats.ts']) {
      const src = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(src, rel).not.toMatch(/(?:GetAttackRate|GetPlayerBaseToHit)[^\n]*0x6FD82B10/i)
    }
    const unitKernel = readFileSync(resolve(ROOT, 'src/server/common/unit.ts'), 'utf8')
    expect(unitKernel).toContain('`@va D2Common:0x6FD81EA0` (`D2Common.#10621` `UNITS_GetPlayerBaseToHit`')
    expect(unitKernel).toContain('hitD2CommonVa113c(0x6FD81EA0)')
    const combatStats = readFileSync(resolve(ROOT, 'src/client/ui-model/combat-stats.ts'), 'utf8')
    expect(combatStats).toContain('#10621 @ `0x6FD81EA0`')
  })
})
