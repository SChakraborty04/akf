import { Hono } from 'hono';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { cycles, deposits, groups, loans, members, repayments } from '../db/schema';
import type { AppEnv } from '../env';
import { created, ok } from '../lib/http';
import { AppError, unauthorized, unprocessable } from '../lib/errors';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { changePassword, login, logout, refresh } from '../services/auth.service';
import {
  addMemberToGroup,
  bulkImportMembers,
  createAdminGroup,
  deleteAdminGroup,
  getAdminGroupDetail,
  listAdminGroups,
  listLocations,
  updateAdminGroup,
} from './services/shg.service';
import {
  approveMemberWeekly,
  approveTransaction,
  approveWeekAll,
  editMemberWeekly,
  editPendingTransaction,
  getAdminLedger,
  getShgWeeklyFinance,
  listAdminTransactions,
} from './services/finance.service';
import {
  createAdminLocation,
  deleteAdminLocation,
  listAdminLocations,
  updateAdminLocation,
} from './services/location.service';
import {
  createAdminUser,
  getAdminSettings,
  listAdminUsers,
  resetAdminUserPassword,
  updateAdminSettings,
  updateAdminUser,
} from './services/settings.service';

export const adminRoutes = new Hono<AppEnv>();

/* -------------------------------------------------------------------------- */
/* Public Admin Routes                                                        */
/* -------------------------------------------------------------------------- */

adminRoutes.get('/health', (c) =>
  ok(c, {
    status: 'ready',
    module: 'admin-api',
    version: 'v1',
    description: 'Admin MIS API for SHG hierarchy, approval workflows, finance and settings',
  }),
);

/**
 * Admin login endpoint.
 */
adminRoutes.post('/auth/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.username !== 'string' || typeof body.password !== 'string') {
    throw unprocessable('Username and password are required', 'INVALID_CREDENTIALS');
  }

  const secret = c.env.JWT_SECRET || 'lakshi-shg-super-secure-dev-jwt-secret-key-32chars';
  const result = await c.var.tx((tx) =>
    login(tx, secret, { username: body.username, password: body.password }, c.req.header('User-Agent') ?? null),
  );

  if (!result.ok) {
    if (result.reason === 'ACCOUNT_LOCKED') {
      return c.json(
        {
          success: false,
          error: {
            code: 'ACCOUNT_LOCKED',
            message: `Account is temporarily locked. Try again in ${result.retryAfterSeconds}s`,
          },
        },
        423,
      );
    }
    if (result.reason === 'ACCOUNT_DISABLED') {
      throw unauthorized('Account or associated SHG is deactivated', 'ACCOUNT_DISABLED');
    }
    throw unauthorized('Invalid username or password', 'INVALID_CREDENTIALS');
  }

  return ok(c, result.session);
});

/**
 * Admin refresh token rotation endpoint.
 */
adminRoutes.post('/auth/refresh', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.refreshToken !== 'string' || body.refreshToken.length < 20) {
    throw unprocessable('Valid refreshToken is required', 'INVALID_REFRESH_TOKEN');
  }

  const secret = c.env.JWT_SECRET || 'lakshi-shg-super-secure-dev-jwt-secret-key-32chars';
  const result = await c.var.tx((tx) =>
    refresh(tx, secret, body.refreshToken, c.req.header('User-Agent') ?? null),
  );

  if (!result.ok) {
    throw unauthorized('Refresh token is invalid or expired. Please sign in again', 'INVALID_REFRESH_TOKEN');
  }

  return ok(c, result.session);
});

/**
 * Admin logout endpoint (idempotent refresh-token revocation).
 */
adminRoutes.post('/auth/logout', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (body && typeof body.refreshToken === 'string' && body.refreshToken.length > 0) {
    await logout(c.var.db, body.refreshToken);
  }
  return ok(c, { loggedOut: true });
});

/* -------------------------------------------------------------------------- */
/* Authenticated Admin Routes                                                 */
/* -------------------------------------------------------------------------- */

adminRoutes.use('*', requireAuth);

adminRoutes.get('/auth/me', (c) => ok(c, c.var.auth));

/**
 * Change current logged-in admin's password.
 */
adminRoutes.post('/auth/change-password', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.currentPassword || !body.newPassword) {
    throw unprocessable('Current password and new password are required', 'MISSING_FIELDS');
  }

  const result = await c.var.tx((tx) =>
    changePassword(tx, c.var.auth.userId, body.currentPassword, body.newPassword),
  );

  if (!result.ok) {
    throw new AppError(
      result.reason === 'WRONG_PASSWORD' ? 400 : 404,
      result.reason,
      result.reason === 'WRONG_PASSWORD' ? 'Current password is incorrect' : 'User not found',
    );
  }

  return ok(c, { passwordChanged: true });
});

async function buildAdminDashboard(db: AppEnv['Variables']['db']) {
  const [[groupStats], [memberStats], [cycleStats], [loanStats], [repaymentStats], districtDistribution] =
    await Promise.all([
      db
        .select({ totalGroups: count() })
        .from(groups)
        .where(eq(groups.isActive, true)),
      db
        .select({ totalMembers: count() })
        .from(members)
        .where(eq(members.isActive, true)),
      db
        .select({
          totalSavingsCollected: sql<number>`coalesce(sum(${cycles.totalDeposit}), 0)::int`,
          totalStamps: sql<number>`coalesce(sum(${cycles.totalStamps}), 0)::int`,
          totalActivePortfolio: sql<number>`coalesce(sum(${cycles.totalOutstanding}), 0)::int`,
          activeLoansCount: sql<number>`coalesce(sum(${cycles.totalNumberOfLoans}), 0)::int`,
          totalLoansDisbursed: sql<number>`coalesce(sum(${cycles.totalLoan}), 0)::int`,
          totalRepaymentsPrincipal: sql<number>`coalesce(sum(${cycles.totalRepaymentsPrincipal}), 0)::int`,
          totalRepaymentsInterest: sql<number>`coalesce(sum(${cycles.totalRepaymentsInterest}), 0)::int`,
          totalCashInBox: sql<number>`coalesce(sum(${cycles.currentBalance}), 0)::int`,
        })
        .from(cycles)
        .innerJoin(groups, eq(groups.id, cycles.groupId))
        .where(and(eq(groups.isActive, true), eq(cycles.isCurrent, true))),
      db
        .select({
          pendingCount: sql<number>`coalesce(sum(case when ${loans.approvalStatus} = 'pending' then 1 else 0 end), 0)::int`,
          pendingAmount: sql<number>`coalesce(sum(case when ${loans.approvalStatus} = 'pending' then ${loans.principalAmount} else 0 end), 0)::int`,
        })
        .from(loans),
      db
        .select({
          pendingCount: sql<number>`coalesce(sum(case when ${repayments.approvalStatus} = 'pending' then 1 else 0 end), 0)::int`,
          pendingAmount: sql<number>`coalesce(sum(case when ${repayments.approvalStatus} = 'pending' then ${repayments.amountPaid} else 0 end), 0)::int`,
        })
        .from(repayments),
      db
        .select({
          district: groups.district,
          groupCount: count(),
        })
        .from(groups)
        .where(eq(groups.isActive, true))
        .groupBy(groups.district)
        .orderBy(desc(count())),
    ]);

  return {
    kpis: {
      totalGroups: groupStats.totalGroups,
      totalMembers: memberStats.totalMembers,
      totalActivePortfolio: cycleStats?.totalActivePortfolio ?? 0,
      activeLoansCount: cycleStats?.activeLoansCount ?? 0,
      totalSavingsCollected: cycleStats?.totalSavingsCollected ?? 0,
      totalStamps: cycleStats?.totalStamps ?? 0,
      totalLoansDisbursed: cycleStats?.totalLoansDisbursed ?? 0,
      totalRepaymentsPrincipal: cycleStats?.totalRepaymentsPrincipal ?? 0,
      totalRepaymentsInterest: cycleStats?.totalRepaymentsInterest ?? 0,
      totalCashInBox: cycleStats?.totalCashInBox ?? 0,
      pendingApprovals: {
        totalCount: loanStats.pendingCount + repaymentStats.pendingCount,
        totalAmount: loanStats.pendingAmount + repaymentStats.pendingAmount,
        depositsCount: 0,
        loansCount: loanStats.pendingCount,
        repaymentsCount: repaymentStats.pendingCount,
      },
    },
    districtDistribution,
  };
}

function resolveAccessibleGroupIds(auth: AppEnv['Variables']['auth']) {
  if (auth.role === 'shg' || auth.role === 'operator') {
    return auth.groupId ? [auth.groupId] : [];
  }
  if (auth.role === 'do' && auth.assignedGroupIds && auth.assignedGroupIds.length > 0) {
    return auth.assignedGroupIds;
  }
  return undefined;
}

/**
 * Combined initial MIS bootstrap endpoint: fetches dashboard KPIs, SHG list, and
 * cascading location hierarchy in one parallel batch over a single HTTP call.
 */
adminRoutes.get('/bootstrap', async (c) => {
  const db = c.var.db;
  const accessibleGroupIds = resolveAccessibleGroupIds(c.var.auth);

  const [dashboard, groupsList, locations] = await Promise.all([
    buildAdminDashboard(db),
    listAdminGroups(db, { accessibleGroupIds }),
    listLocations(db),
  ]);

  return ok(c, {
    dashboard,
    groups: groupsList,
    locations,
  });
});

/**
 * Home / Dashboard KPI Metrics
 */
adminRoutes.get('/dashboard', async (c) => {
  return ok(c, await buildAdminDashboard(c.var.db));
});

/**
 * Location Hierarchy for cascading dropdowns
 * State -> District -> Block -> Panchayat
 */
adminRoutes.get('/locations', async (c) => {
  const result = await listLocations(c.var.db);
  return ok(c, result);
});

/**
 * SHG List - Search by State / District / Block / Panchayat
 */
adminRoutes.get('/groups', async (c) => {
  const { state, district, block, panchayat, village, search, isActive } = c.req.query();
  const auth = c.var.auth;
  let accessibleGroupIds: string[] | undefined = undefined;
  if (auth.role === 'shg' || auth.role === 'operator') {
    accessibleGroupIds = auth.groupId ? [auth.groupId] : [];
  } else if (auth.role === 'do' && auth.assignedGroupIds && auth.assignedGroupIds.length > 0) {
    accessibleGroupIds = auth.assignedGroupIds;
  }

  const list = await listAdminGroups(c.var.db, {
    state,
    district,
    block,
    panchayat,
    village,
    search,
    isActive: isActive !== undefined ? isActive === 'true' : undefined,
    accessibleGroupIds,
  });
  return ok(c, list);
});

adminRoutes.get('/groups/:id', async (c) => {
  const detail = await getAdminGroupDetail(c.var.db, c.req.param('id'));
  return ok(c, detail);
});

/* -------------------------------------------------------------------------- */
/* Master: SHG Creation, Members & Excel Upload                               */
/* -------------------------------------------------------------------------- */

/**
 * Create a new SHG with username and password
 */
adminRoutes.post('/master/shg', async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== 'object') {
    throw unprocessable('Request body is required', 'MISSING_FIELDS');
  }

  // Support both nested structure ({ group, operator, cycle }) and flat structure
  const body = (rawBody.group || rawBody.operator || rawBody.cycle)
    ? {
        ...rawBody,
        ...(rawBody.group && typeof rawBody.group === 'object' ? rawBody.group : {}),
        operatorUsername: rawBody.operator?.username ?? rawBody.operatorUsername,
        operatorPassword: rawBody.operator?.password ?? rawBody.operatorPassword,
        operatorFullName: rawBody.operator?.fullName ?? rawBody.operatorFullName,
        operatorRole: rawBody.operator?.role ?? rawBody.operatorRole,
        cycleNo: rawBody.cycle?.cycleNo ?? rawBody.cycleNo,
        startDate: rawBody.cycle?.startDate ?? rawBody.startDate ?? rawBody.group?.startDate ?? rawBody.cycleStart,
        endDate: rawBody.cycle?.endDate ?? rawBody.endDate ?? rawBody.group?.endDate,
        durationWeeks: rawBody.cycle?.durationWeeks ?? rawBody.durationWeeks ?? rawBody.group?.durationWeeks,
      }
    : rawBody;

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const state = typeof body.state === 'string' && body.state.trim() ? body.state.trim() : 'Bihar';
  const district = typeof body.district === 'string' && body.district.trim() ? body.district.trim() : 'Patna';
  const block = typeof body.block === 'string' && body.block.trim() ? body.block.trim() : 'Phulwari Sharif';
  const panchayat = typeof body.panchayat === 'string' && body.panchayat.trim() ? body.panchayat.trim() : 'Rampur';
  const village = typeof body.village === 'string' && body.village.trim() ? body.village.trim() : undefined;
  const tola = typeof body.tola === 'string' && body.tola.trim() ? body.tola.trim() : undefined;
  const startDate =
    typeof body.startDate === 'string' && body.startDate.trim() ? body.startDate.trim() : undefined;
  if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    throw unprocessable('Cycle startDate must be in YYYY-MM-DD format', 'INVALID_DATE');
  }
  const endDate =
    typeof body.endDate === 'string' && body.endDate.trim() ? body.endDate.trim() : undefined;
  if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw unprocessable('Cycle endDate must be in YYYY-MM-DD format', 'INVALID_DATE');
  }
  const rawDuration = Number(body.durationWeeks);
  const durationWeeks = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : undefined;
  const rawMaxLoan = Number(body.maxLoanAmount);
  const maxLoanAmount = Number.isFinite(rawMaxLoan) && rawMaxLoan > 0 ? Math.round(rawMaxLoan) : undefined;
  const operatorUsername = typeof body.operatorUsername === 'string' ? body.operatorUsername.trim() : '';
  const operatorPassword = typeof body.operatorPassword === 'string' ? body.operatorPassword.trim() : '';
  const operatorRole =
    body.operatorRole === 'operator' || body.operatorRole === 'shg' ? body.operatorRole : undefined;

  if (!name) {
    throw unprocessable('SHG name is required', 'MISSING_FIELDS');
  }

  const payload = {
    ...body,
    name,
    state,
    district,
    block,
    panchayat,
    village,
    tola,
    startDate,
    endDate,
    durationWeeks,
    maxLoanAmount,
    operatorUsername: operatorUsername || undefined,
    operatorPassword: operatorPassword || undefined,
    operatorFullName: typeof body.operatorFullName === 'string' && body.operatorFullName.trim() ? body.operatorFullName.trim() : undefined,
    operatorRole,
  };

  const result = await c.var.tx((tx) => createAdminGroup(tx, payload));
  return created(c, result);
});

adminRoutes.patch('/master/shg/:id', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const updated = await c.var.tx((tx) => updateAdminGroup(tx, c.req.param('id'), body));
  return ok(c, updated);
});

adminRoutes.delete('/master/shg/:id', requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const confirmName =
    typeof body?.confirmName === 'string' ? body.confirmName : c.req.query('confirmName');
  const result = await c.var.tx((tx) => deleteAdminGroup(tx, c.req.param('id'), confirmName));
  return ok(c, result);
});

/**
 * Add a new member to an SHG
 */
adminRoutes.post('/master/shg/:id/members', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.hhNo || !body.name) {
    throw unprocessable('Household number (hhNo) and Member Name are required', 'MISSING_FIELDS');
  }

  const member = await c.var.tx((tx) => addMemberToGroup(tx, c.req.param('id'), body));
  return created(c, member);
});

/**
 * Excel / CSV Bulk upload of members
 */
adminRoutes.post('/master/upload', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.groupId || !Array.isArray(body.members)) {
    throw unprocessable('groupId and members array are required', 'INVALID_PAYLOAD');
  }

  const result = await c.var.tx((tx) => bulkImportMembers(tx, body.groupId, body.members));
  return ok(c, result);
});

/**
 * Master Data: Locations Hierarchy (State, District, Block, Panchayat, Village)
 */
adminRoutes.get('/master/locations', async (c) => {
  const { state, district, block, panchayat, search, isActive } = c.req.query();
  const list = await listAdminLocations(c.var.db, {
    state,
    district,
    block,
    panchayat,
    search,
    isActive: isActive !== undefined ? isActive === 'true' : undefined,
  });
  return ok(c, list);
});

adminRoutes.post('/master/locations', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) throw unprocessable('Request body is required', 'MISSING_FIELDS');
  const loc = await c.var.tx((tx) => createAdminLocation(tx, body));
  return created(c, loc);
});

adminRoutes.patch('/master/locations/:id', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const updated = await c.var.tx((tx) => updateAdminLocation(tx, c.req.param('id'), body));
  return ok(c, updated);
});

adminRoutes.delete('/master/locations/:id', async (c) => {
  const result = await c.var.tx((tx) => deleteAdminLocation(tx, c.req.param('id')));
  return ok(c, result);
});

/* -------------------------------------------------------------------------- */
/* Finance: Transactions with Member-level breakdown & Approvals              */
/* -------------------------------------------------------------------------- */

/**
 * Finance Transactions:
 * Filter by State / District / Block / Panchayat / From Date / To Date / Status (Pending Approval / Approved)
 * Returns list of SHGs. Clicking an SHG reveals member entries and Approve button.
 */
adminRoutes.get('/finance/transactions', async (c) => {
  const { state, district, block, panchayat, fromDate, toDate, status } = c.req.query();
  const auth = c.var.auth;
  let accessibleGroupIds: string[] | undefined = undefined;
  if (auth.role === 'shg' || auth.role === 'operator') {
    accessibleGroupIds = auth.groupId ? [auth.groupId] : [];
  } else if (auth.role === 'do' && auth.assignedGroupIds && auth.assignedGroupIds.length > 0) {
    accessibleGroupIds = auth.assignedGroupIds;
  }

  const data = await listAdminTransactions(c.var.db, {
    state,
    district,
    block,
    panchayat,
    fromDate,
    toDate,
    status: (status as any) || 'all',
    accessibleGroupIds,
  });
  return ok(c, data);
});

/**
 * Returns complete weekly financial ledger & member details for a specific SHG
 */
adminRoutes.get('/finance/weekly/:groupId', async (c) => {
  const groupId = c.req.param('groupId');
  const auth = c.var.auth;
  if (auth.role === 'shg' || auth.role === 'operator') {
    if (auth.groupId && auth.groupId !== groupId) {
      throw unprocessable('Access to this SHG is restricted', 'FORBIDDEN_SHG');
    }
  } else if (auth.role === 'do' && auth.assignedGroupIds && auth.assignedGroupIds.length > 0) {
    if (!auth.assignedGroupIds.includes(groupId)) {
      throw unprocessable('Access to this SHG is restricted for your role', 'FORBIDDEN_SHG');
    }
  }

  const data = await getShgWeeklyFinance(c.var.db, groupId);
  return ok(c, data);
});

/**
 * Approve or Reject an individual member's record in a specific week
 */
adminRoutes.post('/finance/approve-member', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.groupId || !body.weekDate || !body.memberId || !body.action) {
    throw unprocessable('groupId, weekDate, memberId, and action (approve|reject) are required', 'MISSING_FIELDS');
  }

  const result = await c.var.tx((tx) =>
    approveMemberWeekly(tx, c.var.auth.userId, {
      groupId: body.groupId,
      weekDate: body.weekDate,
      memberId: body.memberId,
      action: body.action,
    }),
  );
  return ok(c, result);
});

/**
 * Approve or Reject all member records for an entire week in an SHG
 */
adminRoutes.post('/finance/approve-week', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.groupId || !body.weekDate || !body.action) {
    throw unprocessable('groupId, weekDate, and action (approve|reject) are required', 'MISSING_FIELDS');
  }

  const result = await c.var.tx((tx) =>
    approveWeekAll(tx, c.var.auth.userId, {
      groupId: body.groupId,
      weekDate: body.weekDate,
      action: body.action,
    }),
  );
  return ok(c, result);
});

/**
 * Edit an individual member's weekly figures (deposit stamps, loan, repayment)
 */
adminRoutes.patch('/finance/edit-member-weekly', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.groupId || !body.weekDate || !body.memberId) {
    throw unprocessable('groupId, weekDate, and memberId are required', 'MISSING_FIELDS');
  }

  const result = await c.var.tx((tx) =>
    editMemberWeekly(tx, c.var.auth.userId, {
      groupId: body.groupId,
      weekDate: body.weekDate,
      memberId: body.memberId,
      stamps: body.stamps,
      depositAmount: body.depositAmount,
      loanDisbursed: body.loanDisbursed,
      repayment: body.repayment,
      autoApprove: body.autoApprove,
    }),
  );
  return ok(c, result);
});

/**
 * Approve or Reject a transaction
 */
adminRoutes.post('/finance/approve', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.type || !body.id || !body.action) {
    throw unprocessable('type (deposit|loan|repayment), id, and action (approve|reject) are required', 'MISSING_FIELDS');
  }

  const result = await c.var.tx((tx) =>
    approveTransaction(tx, c.var.auth.userId, {
      type: body.type,
      id: body.id,
      action: body.action,
    }),
  );
  return ok(c, result);
});

/**
 * Edit a pending transaction (deposit, loan, or repayment)
 */
adminRoutes.patch('/finance/transactions/:type/:id', async (c) => {
  const type = c.req.param('type') as 'deposit' | 'loan' | 'repayment';
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));

  const result = await c.var.tx((tx) =>
    editPendingTransaction(tx, c.var.auth.userId, {
      type,
      id,
      ...body,
    }),
  );
  return ok(c, result);
});

/**
 * Ledger View - By SHG / Date from Date To
 */
adminRoutes.get('/finance/ledger', async (c) => {
  const { groupId, fromDate, toDate, type } = c.req.query();
  const data = await getAdminLedger(c.var.db, {
    groupId,
    fromDate,
    toDate,
    type: type as any,
  });
  return ok(c, data);
});

/* -------------------------------------------------------------------------- */
/* Master: User Module                                                        */
/* -------------------------------------------------------------------------- */

adminRoutes.get('/master/users', async (c) => {
  const { role, groupId } = c.req.query();
  const usersList = await listAdminUsers(c.var.db, { role, groupId });
  return ok(c, usersList);
});

adminRoutes.post('/master/users', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.username || !body.password || !body.fullName || !body.role) {
    throw unprocessable('username, password, fullName, and role are required', 'MISSING_FIELDS');
  }

  const user = await c.var.tx((tx) => createAdminUser(tx, body));
  return created(c, user);
});

adminRoutes.patch('/master/users/:id', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const updated = await c.var.tx((tx) => updateAdminUser(tx, c.req.param('id'), body));
  return ok(c, updated);
});

adminRoutes.post('/master/users/:id/reset-password', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !body.newPassword) {
    throw unprocessable('newPassword is required', 'MISSING_NEW_PASSWORD');
  }

  const result = await c.var.tx((tx) => resetAdminUserPassword(tx, c.req.param('id'), body.newPassword));
  return ok(c, result);
});

/* -------------------------------------------------------------------------- */
/* Settings: Access Control, Rate of Interest, Validation Rules               */
/* -------------------------------------------------------------------------- */

adminRoutes.get('/settings', async (c) => {
  const settings = await getAdminSettings(c.var.db);
  return ok(c, settings);
});

adminRoutes.patch('/settings', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const updated = await c.var.tx((tx) => updateAdminSettings(tx, body));
  return ok(c, updated);
});
