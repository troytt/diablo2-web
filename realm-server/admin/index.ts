/**
 * Public barrel for the closed-realm Admin Management System v1 (`realm-server/admin/index.ts`,
 * SPEC.md §7).
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

export {
  AdminAuditLog,
  DEFAULT_AUDIT_READ_LIMIT,
  MAX_AUDIT_READ_LIMIT,
  sanitizeAuditParams,
  sanitizeAuditText,
  type AdminAuditAppendInput,
  type AdminAuditEntry,
} from './audit-log.ts'
export {
  ADMIN_SECURITY_HEADERS,
  createAdminRequestHandler,
  hashAdminTokenSha256,
  type AdminRouterDeps,
} from './admin-routes.ts'
export {
  DEFAULT_ADMIN_ACTOR_HEADER,
  DEFAULT_ADMIN_HOST,
  DEFAULT_ADMIN_MAX_FAILED_AUTH_PER_MINUTE,
  DEFAULT_ADMIN_MAX_JSON_BODY_BYTES,
  DEFAULT_ADMIN_MAX_SAVE_IMPORT_BYTES,
  DEFAULT_ADMIN_PORT,
  isLoopbackAdminHost,
  resolveAdminServerConfig,
  startAdminServer,
  type AdminServerConfig,
  type AdminServerConfigInput,
  type AdminServerHandle,
} from './admin-server.ts'
