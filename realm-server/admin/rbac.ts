/**
 * Fine-grained Role-Based Access Control (RBAC) model and fail-closed route policy
 * resolver for the closed-realm Admin Management API (`realm-server/admin/rbac.ts`,
 * Issue #2209).
 *
 * Security invariants:
 * - Default-deny route resolution: every authenticated `/admin/api/**` and `/admin/metrics`
 *   request MUST pass `resolveAdminRoutePolicy(method, pathname)` before reading request
 *   bodies or invoking business handlers. Unknown paths and trailing-slash variants return
 *   `{ kind: 'not_found' }`.
 * - Raw segment matching on `pathname.split('/')` with non-empty single segments: performs
 *   NO `decodeURIComponent` and NO `\d+`/charset pre-filtering so authorized malformed
 *   params preserve existing `400 BAD_REQUEST` handling while unauthorized callers still
 *   fail closed with `403`.
 * - Per-account `allowPermissions` / `denyPermissions` overrides validate every permission
 *   string fail-closed (`RangeError` on unknown values) and apply `deny` last so `deny`
 *   always wins over `allow` and role defaults.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { getRoomControlSpec, type RoomControlSnapshot } from '../../src/server-host/index.ts'

export const ADMIN_ROLES = ['viewer', 'moderator', 'superadmin'] as const
export type AdminRole = (typeof ADMIN_ROLES)[number]

export const ADMIN_PERMISSIONS = [
  'overview:read',
  'metrics:read',
  'audit:read',
  'rooms:read',
  'rooms:close',
  'rooms:control',
  'rooms:control_sandbox',
  'players:read',
  'players:kick',
  'accounts:read',
  'players:ban',
  'players:password_reset',
  'saves:read',
  'saves:write',
  'broadcast:send',
  'motd:read',
  'motd:write',
  'world_events:read',
  'world_events:write',
  'server:drain',
] as const

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number]

const ADMIN_ROLE_SET: ReadonlySet<string> = new Set<string>(ADMIN_ROLES)
export const ADMIN_PERMISSION_SET: ReadonlySet<string> = new Set<string>(ADMIN_PERMISSIONS)

export const ADMIN_ROLE_PERMISSIONS: Readonly<Record<AdminRole, readonly AdminPermission[]>> = {
  viewer: [
    'overview:read',
    'metrics:read',
    'audit:read',
    'rooms:read',
    'players:read',
    'accounts:read',
    'saves:read',
    'motd:read',
    'world_events:read',
  ],
  moderator: [
    'overview:read',
    'metrics:read',
    'audit:read',
    'rooms:read',
    'rooms:close',
    'rooms:control',
    'players:read',
    'players:kick',
    'accounts:read',
    'players:ban',
    'saves:read',
    'broadcast:send',
    'motd:read',
    'motd:write',
    'world_events:read',
  ],
  superadmin: [...ADMIN_PERMISSIONS],
}

export interface ResolvedEffectivePermissions {
  readonly permissions: ReadonlySet<AdminPermission>
  readonly permissionsList: readonly AdminPermission[]
}

export interface AdminPermissionSubject {
  readonly permissions: ReadonlySet<AdminPermission>
}

export type AdminRoutePolicy =
  | { readonly kind: 'authenticated_self' }
  | { readonly kind: 'require'; readonly permission: AdminPermission }
  | {
      readonly kind: 'method_not_allowed'
      readonly allow: string
      readonly permission: AdminPermission
    }
  | { readonly kind: 'not_found' }

const NOT_FOUND_POLICY: AdminRoutePolicy = { kind: 'not_found' }
const AUTHENTICATED_SELF_POLICY: AdminRoutePolicy = { kind: 'authenticated_self' }

function requirePolicy(permission: AdminPermission): AdminRoutePolicy {
  return { kind: 'require', permission }
}

/** Type guard verifying that `value` is a recognized `AdminRole`. */
export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === 'string' && ADMIN_ROLE_SET.has(value)
}

/** Type guard verifying that `value` is a recognized atomic `AdminPermission`. */
export function isAdminPermission(value: unknown): value is AdminPermission {
  return typeof value === 'string' && ADMIN_PERMISSION_SET.has(value)
}

/**
 * Resolves effective permissions for a role plus optional per-account `allowPermissions`
 * and `denyPermissions` overrides (`deny` always wins over `allow`).
 * Throws `RangeError` fail-closed if `role` or any override entry is invalid.
 */
export function resolveEffectivePermissions(
  role: AdminRole,
  allowPermissions?: readonly unknown[] | undefined,
  denyPermissions?: readonly unknown[] | undefined,
): ResolvedEffectivePermissions {
  if (!isAdminRole(role)) {
    throw new RangeError(`Invalid admin role: "${String(role)}"`)
  }
  const effective = new Set<AdminPermission>(ADMIN_ROLE_PERMISSIONS[role])

  if (allowPermissions !== undefined) {
    if (!Array.isArray(allowPermissions)) {
      throw new RangeError('allowPermissions must be an array of valid AdminPermission strings')
    }
    for (let i = 0; i < allowPermissions.length; i++) {
      const entry = allowPermissions[i]
      if (!isAdminPermission(entry)) {
        throw new RangeError(
          `Unknown permission in allowPermissions[${i}]: "${String(entry)}"`,
        )
      }
      effective.add(entry)
    }
  }

  if (denyPermissions !== undefined) {
    if (!Array.isArray(denyPermissions)) {
      throw new RangeError('denyPermissions must be an array of valid AdminPermission strings')
    }
    for (let i = 0; i < denyPermissions.length; i++) {
      const entry = denyPermissions[i]
      if (!isAdminPermission(entry)) {
        throw new RangeError(
          `Unknown permission in denyPermissions[${i}]: "${String(entry)}"`,
        )
      }
      effective.delete(entry)
    }
  }

  const permissionsList: AdminPermission[] = []
  for (let i = 0; i < ADMIN_PERMISSIONS.length; i++) {
    const perm = ADMIN_PERMISSIONS[i]!
    if (effective.has(perm)) {
      permissionsList.push(perm)
    }
  }

  return {
    permissions: effective,
    permissionsList,
  }
}

/** Checks whether a principal (or permission set) holds the requested atomic permission. */
export function hasPermission(
  subject: AdminPermissionSubject | ReadonlySet<AdminPermission>,
  permission: AdminPermission,
): boolean {
  if ('permissions' in subject) {
    return subject.permissions.has(permission)
  }
  return subject.has(permission)
}

/** Alias for `hasPermission` matching route-gate naming in `SPEC_2209.md`. */
export const hasAdminPermission = hasPermission

/** Returns `true` when the catalogued room control requires irreversible sandbox mode. */
export function doesRoomControlRequireSandbox(controlId: string): boolean {
  return getRoomControlSpec(controlId)?.requiresSandbox === true
}

/**
 * Returns `true` when resetting a room's active controls affects sandbox state
 * (either `snapshot.sandbox === true` or any active modifier requires sandbox).
 */
export function doesRoomSnapshotRequireSandboxReset(
  snapshot: Pick<RoomControlSnapshot, 'sandbox' | 'active'>,
): boolean {
  if (snapshot.sandbox === true) return true
  const entries = Object.entries(snapshot.active)
  for (let i = 0; i < entries.length; i++) {
    const [key, mod] = entries[i]!
    if (doesRoomControlRequireSandbox(key)) return true
    if (mod !== undefined && doesRoomControlRequireSandbox(mod.controlId)) return true
  }
  return false
}

/**
 * Resolves the required permission for `POST /admin/api/rooms/:gameId/controls/execute`
 * after parsing `controlId` and `enableSandbox` (and optional snapshot for `ctrl_reset_all`).
 */
export function getRequiredRoomControlExecutePermission(
  controlId: string,
  enableSandbox?: boolean | undefined,
  snapshot?: Pick<RoomControlSnapshot, 'sandbox' | 'active'> | undefined,
): AdminPermission {
  if (enableSandbox === true || doesRoomControlRequireSandbox(controlId)) {
    return 'rooms:control_sandbox'
  }
  if (
    controlId === 'ctrl_reset_all' &&
    snapshot !== undefined &&
    doesRoomSnapshotRequireSandboxReset(snapshot)
  ) {
    return 'rooms:control_sandbox'
  }
  return 'rooms:control'
}

/**
 * Resolves the required permission for `POST /admin/api/rooms/:gameId/controls/cancel`
 * after parsing `controlId`.
 */
export function getRequiredRoomControlCancelPermission(controlId: string): AdminPermission {
  return doesRoomControlRequireSandbox(controlId) ? 'rooms:control_sandbox' : 'rooms:control'
}

/**
 * Resolves the required permission for `POST /admin/api/rooms/:gameId/controls/reset`
 * based on the target room's current `RoomControlSnapshot`.
 */
export function getRequiredRoomControlResetPermission(
  snapshot: Pick<RoomControlSnapshot, 'sandbox' | 'active'>,
): AdminPermission {
  return doesRoomSnapshotRequireSandboxReset(snapshot) ? 'rooms:control_sandbox' : 'rooms:control'
}

/**
 * Declarative fail-closed route-to-permission policy resolver covering all 34 authenticated
 * `/admin/api/**` and `/admin/metrics` routes.
 *
 * Matches strictly on raw `pathname.split('/')` non-empty segments (no `decodeURIComponent`,
 * no `\d+` or charset pre-filtering on path parameters; trailing slashes and empty segments
 * yield `{ kind: 'not_found' }`).
 */
export function resolveAdminRoutePolicy(method: string, pathname: string): AdminRoutePolicy {
  if (!pathname.startsWith('/')) return NOT_FOUND_POLICY
  const parts = pathname.split('/')
  // Leading '/' yields parts[0] === ''. Every subsequent segment must be non-empty.
  if (parts.length < 3 || parts[0] !== '') return NOT_FOUND_POLICY
  for (let i = 1; i < parts.length; i++) {
    if (parts[i]!.length === 0) return NOT_FOUND_POLICY
  }
  if (parts[1] !== 'admin') return NOT_FOUND_POLICY

  const m = method.toUpperCase()

  // `/admin/metrics`
  if (parts.length === 3 && parts[2] === 'metrics') {
    if (m === 'GET' || m === 'HEAD') {
      return requirePolicy('metrics:read')
    }
    return {
      kind: 'method_not_allowed',
      allow: 'GET, HEAD',
      permission: 'metrics:read',
    }
  }

  // `/admin/api/...`
  if (parts[2] !== 'api' || parts.length < 4) return NOT_FOUND_POLICY

  const resource = parts[3]!

  if (parts.length === 4) {
    if (resource === 'me' && m === 'GET') return AUTHENTICATED_SELF_POLICY
    if (resource === 'status' && m === 'GET') return requirePolicy('overview:read')
    if (resource === 'nodes' && m === 'GET') return requirePolicy('overview:read')
    if (resource === 'audit' && m === 'GET') return requirePolicy('audit:read')
    if (resource === 'drain' && m === 'POST') return requirePolicy('server:drain')
    if (resource === 'broadcast' && m === 'POST') return requirePolicy('broadcast:send')
    if (resource === 'motd') {
      if (m === 'GET') return requirePolicy('motd:read')
      if (m === 'PUT') return requirePolicy('motd:write')
      return NOT_FOUND_POLICY
    }
    if (resource === 'world-events' && m === 'GET') return requirePolicy('world_events:read')
    if (resource === 'rooms' && m === 'GET') return requirePolicy('rooms:read')
    if (resource === 'players' && m === 'GET') return requirePolicy('players:read')
    if (resource === 'saves' && m === 'GET') return requirePolicy('saves:read')
    if (resource === 'accounts' && m === 'GET') return requirePolicy('accounts:read')
    return NOT_FOUND_POLICY
  }

  if (parts.length === 5) {
    const seg4 = parts[4]!
    if (resource === 'world-events' && m === 'POST') {
      if (seg4 === 'soj' || seg4 === 'trigger-dclone') {
        return requirePolicy('world_events:write')
      }
      return NOT_FOUND_POLICY
    }
    if (resource === 'rooms' && m === 'GET') return requirePolicy('rooms:read')
    if (resource === 'saves' && m === 'GET') return requirePolicy('saves:read')
    if (resource === 'accounts' && m === 'GET') return requirePolicy('accounts:read')
    return NOT_FOUND_POLICY
  }

  if (parts.length === 6) {
    const action = parts[5]!
    if (resource === 'nodes') {
      if (action === 'drain' && m === 'POST') return requirePolicy('server:drain')
      return NOT_FOUND_POLICY
    }
    if (resource === 'rooms') {
      if (action === 'close' && m === 'POST') return requirePolicy('rooms:close')
      if (action === 'controls' && m === 'GET') return requirePolicy('rooms:read')
      return NOT_FOUND_POLICY
    }
    if (resource === 'players') {
      if (action === 'kick' && m === 'POST') return requirePolicy('players:kick')
      return NOT_FOUND_POLICY
    }
    if (resource === 'saves') {
      if ((action === 'export' || action === 'backups') && m === 'GET') {
        return requirePolicy('saves:read')
      }
      if ((action === 'import' || action === 'rollback') && m === 'POST') {
        return requirePolicy('saves:write')
      }
      return NOT_FOUND_POLICY
    }
    if (resource === 'accounts' && m === 'POST') {
      if (action === 'ban' || action === 'unban') return requirePolicy('players:ban')
      if (action === 'reset-password') return requirePolicy('players:password_reset')
      return NOT_FOUND_POLICY
    }
    return NOT_FOUND_POLICY
  }

  if (parts.length === 7) {
    if (resource === 'rooms' && parts[5] === 'controls' && m === 'POST') {
      const subAction = parts[6]!
      if (subAction === 'sandbox') return requirePolicy('rooms:control_sandbox')
      if (subAction === 'execute' || subAction === 'cancel' || subAction === 'reset') {
        return requirePolicy('rooms:control')
      }
    }
    return NOT_FOUND_POLICY
  }

  return NOT_FOUND_POLICY
}
