/**
 * Sharded bot play-recording suite: Multiplayer Golden Core (`MP-CORE`).
 *
 * Directory integrity and shard exhaustiveness/disjointness are enforced by
 * `tests/oracle/play/play-recordings-113c.test.ts`.
 */

import { describe, it } from 'vitest'

import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import { BOT_SHARD_GROUPS, registerPlayRecordingSuite } from './play-recording-suite-helper.ts'

registerPlayRecordingSuite({ describe, it }, {
  title: 'bot play-recording shard (Multiplayer Golden Core: MP-CORE) vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('bot'),
  mode: 'bot',
  groupFilter: BOT_SHARD_GROUPS['mp-core'],
})
