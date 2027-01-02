/**
 * `#2067` sharded bot play-recording suite: Secret Cow Level Normal (`COW`).
 *
 * Directory integrity and shard exhaustiveness/disjointness are enforced by
 * `tests/oracle/play/play-recordings-113c.test.ts`.
 */

import { describe, it } from 'vitest'

import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import { BOT_SHARD_GROUPS, registerPlayRecordingSuite } from './play-recording-suite-helper.ts'

registerPlayRecordingSuite({ describe, it }, {
  title: '[#2067] bot play-recording shard (Cow Level Normal: COW) vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('bot'),
  mode: 'bot',
  groupFilter: BOT_SHARD_GROUPS.cow,
})
