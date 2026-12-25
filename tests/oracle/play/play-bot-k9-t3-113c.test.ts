/**
 * `#2126` sharded bot play-recording suite: Tier 3 Real-DLL INT3 Single-Player Coverage (`K9-T3`).
 *
 * Directory integrity and shard exhaustiveness/disjointness are enforced by
 * `tests/oracle/play/play-recordings-113c.test.ts`.
 */

import { describe, it } from 'vitest'

import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import { BOT_SHARD_GROUPS, registerPlayRecordingSuite } from './play-recording-suite-helper.ts'

registerPlayRecordingSuite({ describe, it }, {
  title: '[#2126] bot play-recording shard (Tier 3 Real-DLL INT3 Coverage: K9-T3) vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('bot'),
  mode: 'bot',
  groupFilter: BOT_SHARD_GROUPS['k9-t3'],
})
