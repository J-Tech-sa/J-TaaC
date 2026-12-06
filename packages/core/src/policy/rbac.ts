// SPDX-License-Identifier: Apache-2.0
/**
 * Sovereign NCA ECC-2:2024 4-Tier RBAC Policy Engine
 *
 * Enforces integer role hierarchy:
 * admin (40) > team (30) > user (20) > auditor (15)
 *
 * Implements the Auditor Read-Only Invariant:
 * Callers with role 'auditor' are strictly restricted to read-only queries.
 * Any attempt to invoke mutating tools (mutates: true) fails closed with HTTP 403.
 *
 * 100% browser-bundler-safe. Zero node:* imports.
 */

import type { Role, ToolDefinition } from '../types.ts';
import { ROLE_RANKS } from '../types.ts';
import { TaacError, TAAC_ERROR_CODES } from '../errors.ts';

export type { Role };
export { ROLE_RANKS };
/** Alias for `ROLE_RANKS` mapping each RBAC role to its numeric hierarchy level. */
export const ROLE_HIERARCHY = ROLE_RANKS;

/**
 * Checks whether a given role is authorized to execute a tool with the given requirements.
 *
 * @param role Caller's authenticated role.
 * @param requiredRole Minimum required role for the operation.
 * @param mutates Whether the operation performs state mutations.
 * @returns boolean True if authorized, false otherwise.
 */
export function isRoleAuthorized(role: Role, requiredRole: Role, mutates: boolean): boolean {
  // Auditor Read-Only Invariant: auditors can never execute mutating tools
  if (role === 'auditor' && mutates) {
    return false;
  }

  const callerRank =
    typeof role === 'string' && Object.hasOwn(ROLE_RANKS, role) ? ROLE_RANKS[role] : 0;
  const requiredRank =
    typeof requiredRole === 'string' && Object.hasOwn(ROLE_RANKS, requiredRole)
      ? ROLE_RANKS[requiredRole]
      : 0;

  return callerRank > 0 && requiredRank > 0 && callerRank >= requiredRank;
}

/**
 * Resolves the required minimum role from a tool definition.
 * Prefers canonical `tool.policy.minRole` before legacy `tool.requiredRole`,
 * defaulting to `'team'` for mutating tools and `'user'` for read-only tools.
 */
function getToolRequiredRole(
  tool:
    | ToolDefinition
    | {
        requiredRole?: Role | undefined;
        policy?: { minRole?: Role | undefined } | undefined;
        mutates?: boolean | undefined;
      }
): Role {
  if ('policy' in tool && tool.policy && tool.policy.minRole) {
    return tool.policy.minRole;
  }
  if ('requiredRole' in tool && tool.requiredRole) {
    return tool.requiredRole;
  }
  return tool.mutates ? 'team' : 'user';
}

/**
 * Enforces RBAC permissions for a tool invocation.
 * Throws TaacError (HTTP 403) if authorization fails.
 *
 * @param role Caller's authenticated role.
 * @param tool Target tool definition or tool descriptor.
 * @throws TaacError ERR_FORBIDDEN (403) if auditor attempts to execute a mutating tool.
 * @throws TaacError ERR_RBAC_DENIED (403) if caller's role rank is below requiredRole rank.
 */
export function checkRbac(
  role: Role,
  tool:
    | ToolDefinition
    | {
        requiredRole?: Role | undefined;
        policy?: { minRole?: Role | undefined } | undefined;
        mutates?: boolean | undefined;
      }
): void {
  // Auditor Read-Only Invariant check
  if (role === 'auditor' && tool.mutates) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_FORBIDDEN,
      'Auditors are strictly read-only and cannot invoke mutating tools',
      403
    );
  }

  const requiredRole = getToolRequiredRole(tool);
  const callerRank =
    typeof role === 'string' && Object.hasOwn(ROLE_RANKS, role) ? ROLE_RANKS[role] : 0;
  const requiredRank =
    typeof requiredRole === 'string' && Object.hasOwn(ROLE_RANKS, requiredRole)
      ? ROLE_RANKS[requiredRole]
      : 0;

  if (!(callerRank > 0 && requiredRank > 0 && callerRank >= requiredRank)) {
    throw new TaacError(
      TAAC_ERROR_CODES.ERR_RBAC_DENIED,
      'Insufficient role privileges',
      403
    );
  }
}
