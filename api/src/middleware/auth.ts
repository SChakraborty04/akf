import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../env';
import { forbidden, unauthorized, unprocessable } from '../lib/errors';
import { verifyAccessToken } from '../lib/tokens';
import { findActiveUser } from '../services/auth.service';

/**
 * Verifies the Bearer access token, then re-checks the account in the DB so a
 * disabled user / group loses access immediately (not only when the token expires).
 * Supports `X-Group-Id` header (or `?groupId=`) for multi-SHG DO and Admin users.
 */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization') ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized();

  let payload;
  try {
    const secret = c.env.JWT_SECRET || 'lakshi-shg-super-secure-dev-jwt-secret-key-32chars';
    payload = await verifyAccessToken(secret, token);
  } catch (err) {
    const expired = err instanceof Error && err.name === 'JwtTokenExpired';
    throw unauthorized(
      expired ? 'Access token expired' : 'Invalid access token',
      expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
    );
  }

  const user = await findActiveUser(c.var.db, payload.sub);
  if (!user || (user.role !== 'do' && user.groupId && payload.gid && user.groupId !== payload.gid)) {
    throw unauthorized('Account is disabled or no longer exists', 'ACCOUNT_DISABLED');
  }

  const requestedGroupId = c.req.header('X-Group-Id')?.trim() || c.req.query('groupId')?.trim() || null;
  const doGroupCount = user.role === 'do' ? (user.assignedGroupIds?.length ?? 0) : 0;
  // Multi-SHG DOs must explicitly pick an SHG via X-Group-Id rather than defaulting to a stale groupId
  let effectiveGroupId: string | null = user.role === 'do' && doGroupCount > 1 ? null : user.groupId;

  if (requestedGroupId) {
    if (user.role === 'admin' || user.role === 'super_admin') {
      effectiveGroupId = requestedGroupId;
    } else if (user.role === 'do') {
      const allowed = new Set([
        ...(Array.isArray(user.assignedGroupIds) ? user.assignedGroupIds : []),
        ...(user.groupId ? [user.groupId] : []),
      ]);
      if (!allowed.has(requestedGroupId)) {
        throw forbidden('You are not assigned to this SHG', 'GROUP_ACCESS_DENIED');
      }
      effectiveGroupId = requestedGroupId;
    } else if (user.groupId !== requestedGroupId) {
      throw forbidden('You do not have access to this SHG', 'GROUP_ACCESS_DENIED');
    }
  } else if (!effectiveGroupId && user.role === 'do' && doGroupCount === 1) {
    effectiveGroupId = user.assignedGroupIds![0];
  }

  // Non-auth PWA routes require an active selected SHG context
  if (c.req.path.startsWith('/v1/') && !c.req.path.startsWith('/v1/auth') && !effectiveGroupId) {
    throw unprocessable('Please select an SHG to continue', 'GROUP_SELECTION_REQUIRED');
  }

  c.set('auth', {
    userId: user.id,
    groupId: effectiveGroupId,
    role: user.role,
    username: user.username,
    fullName: user.fullName,
    language: user.language,
    assignedGroupIds: user.assignedGroupIds ?? null,
  });
  await next();
});

/** Blocks viewers from recording deposits / loans / repayments. */
export const requireOperator = createMiddleware<AppEnv>(async (c, next) => {
  if (
    c.var.auth.role !== 'operator' &&
    c.var.auth.role !== 'shg' &&
    c.var.auth.role !== 'do' &&
    c.var.auth.role !== 'admin' &&
    c.var.auth.role !== 'super_admin'
  ) {
    throw forbidden('This account is read-only', 'READ_ONLY_ACCOUNT');
  }
  await next();
});

/** Requires admin or super_admin role for administrative actions. */
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.auth.role !== 'admin' && c.var.auth.role !== 'super_admin') {
    throw forbidden('Admin privileges required', 'ADMIN_PRIVILEGES_REQUIRED');
  }
  await next();
});
