/**
 * `#2106` sharded bot play-recording suite: Hell Pandemonium Event (`L133..L136`, 6 Uber Bosses,
 * Hellfire Torch + Standard of Heroes, 11 summons) & Diablo Clone (`333`, Annihilus) (`K9-UBERS`).
 *
 * Directory integrity and shard exhaustiveness/disjointness are enforced by
 * `tests/oracle/play/play-recordings-113c.test.ts`.
 */

import { describe, it } from 'vitest'

import { resolvePlayRecordingDir } from '../../../tools/oracle/play-recording-manifest.ts'
import { BOT_SHARD_GROUPS, registerPlayRecordingSuite } from './play-recording-suite-helper.ts'

registerPlayRecordingSuite({ describe, it }, {
  title: '[#2106] bot play-recording shard (Hell Pandemonium L133..L136 & DClone: K9-UBERS) vs TS kernel and real 1.13c DLL',
  dir: resolvePlayRecordingDir('bot'),
  mode: 'bot',
  groupFilter: BOT_SHARD_GROUPS['k9-ubers'],
})
