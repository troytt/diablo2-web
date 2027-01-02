/**
 * `#2103` sharded bot play-recording suite: K9 Multi-Difficulty & `/players 2..8` (`K9-DIFF`).
 *
 * Directory integrity and shard exhaustiveness/disjointness are enforced by
 * `tests/oracle/play/play-recordings-113c.test.ts`.
 */

import { describe, it } from 'vitest'

import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import { BOT_SHARD_GROUPS, registerPlayRecordingSuite } from './play-recording-suite-helper.ts'

registerPlayRecordingSuite({ describe, it }, {
  title: '[#2103] bot play-recording shard (K9 Multi-Difficulty & /players: K9-DIFF) vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('bot'),
  mode: 'bot',
  groupFilter: BOT_SHARD_GROUPS['k9-diff'],
})
