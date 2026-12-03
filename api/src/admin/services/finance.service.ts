import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  depositItems,
  deposits,
  groups,
  ledgerEntries,
  loanShapes,
  loanStamps,
  loans,
  memberCycle,
  members,
  repayments,
} from '../../db/schema';
import { notFound, unprocessable } from '../../lib/errors';
import { getCycleWeekInfo, getWeekRangeYMD } from '../../lib/dates';
import { applyCycleDelta, getLoanRemainingPrincipals, type MemberCycleDelta } from '../../services/cycle-totals.service';
import { getCurrentCycle } from '../../services/group.service';
import { paidTotalsByLoan, totalsOf } from '../../services/loan-queries';

export type TransactionFilters = {
  state?: string;
  district?: string;
  block?: string;
  panchayat?: string;
  fromDate?: string;
  toDate?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'all';
  accessibleGroupIds?: string[];
};

export type ApproveInput = {
  type: 'deposit' | 'loan' | 'repayment';
  id: string;
  action: 'approve' | 'reject';
};

/**
 * Lists transactions structured by SHG, with expandable member-level items.
 * Supports filtering by State, District, Block, Panchayat, Date range, and Approval Status.
 */
export async function listAdminTransactions(db: Db, filters: TransactionFilters = {}) {
  // 1. Find matching groups based on location hierarchy
  const groupConds: (SQL | undefined)[] = [eq(groups.isActive, true)];
  if (filters.accessibleGroupIds) {
    if (filters.accessibleGroupIds.length === 0) {
      return {
        summary: { pendingCount: 0, approvedCount: 0, pendingAmount: 0, approvedAmount: 0 },
        shgs: [],
      };
    }
    groupConds.push(inArray(groups.id, filters.accessibleGroupIds));
  }
  if (filters.state) groupConds.push(eq(groups.state, filters.state));
  if (filters.district) groupConds.push(eq(groups.district, filters.district));
  if (filters.block) groupConds.push(eq(groups.block, filters.block));
  if (filters.panchayat) groupConds.push(eq(groups.panchayat, filters.panchayat));

  const matchedGroups = await db
    .select({
      id: groups.id,
      name: groups.name,
      hindiName: groups.hindiName,
      state: groups.state,
      district: groups.district,
      block: groups.block,
      panchayat: groups.panchayat,
      village: groups.village,
      tola: groups.tola,
    })
    .from(groups)
    .where(and(...groupConds))
    .orderBy(groups.state, groups.district, groups.block, groups.panchayat, groups.name);

  if (matchedGroups.length === 0) {
    return {
      summary: { pendingCount: 0, approvedCount: 0, pendingAmount: 0, approvedAmount: 0 },
      shgs: [],
    };
  }

  const groupIds = matchedGroups.map((g) => g.id);

  // 2. Query Deposits
  const depConds: (SQL | undefined)[] = [inArray(deposits.groupId, groupIds)];
  if (filters.fromDate) depConds.push(gte(deposits.date, filters.fromDate));
  if (filters.toDate) depConds.push(lte(deposits.date, filters.toDate));
  if (filters.status && filters.status !== 'all') {
    depConds.push(eq(deposits.approvalStatus, filters.status));
  }

  const depositRows = await db
    .select()
    .from(deposits)
    .where(and(...depConds))
    .orderBy(desc(deposits.date), desc(deposits.createdAt));

  // 3. Query Loans
  const loanConds: (SQL | undefined)[] = [inArray(loans.groupId, groupIds)];
  if (filters.fromDate) loanConds.push(gte(loans.date, filters.fromDate));
  if (filters.toDate) loanConds.push(lte(loans.date, filters.toDate));
  if (filters.status && filters.status !== 'all') {
    loanConds.push(eq(loans.approvalStatus, filters.status));
  }

  const loanRows = await db
    .select({
      id: loans.id,
      groupId: loans.groupId,
      memberId: loans.memberId,
      loanNo: loans.loanNo,
      principalAmount: loans.principalAmount,
      date: loans.date,
      monthlyInterestRate: loans.monthlyInterestRate,
      status: loans.status,
      approvalStatus: loans.approvalStatus,
      approvedAt: loans.approvedAt,
      createdAt: loans.createdAt,
      memberName: members.name,
      memberHhNo: members.hhNo,
    })
    .from(loans)
    .innerJoin(members, eq(members.id, loans.memberId))
    .where(and(...loanConds))
    .orderBy(desc(loans.date), desc(loans.createdAt));

  // 3b. Query Repayments
  const repConds: (SQL | undefined)[] = [inArray(repayments.groupId, groupIds)];
  if (filters.fromDate) repConds.push(gte(repayments.date, filters.fromDate));
  if (filters.toDate) repConds.push(lte(repayments.date, filters.toDate));
  if (filters.status && filters.status !== 'all') {
    repConds.push(eq(repayments.approvalStatus, filters.status));
  }

  const repaymentRows = await db
    .select({
      id: repayments.id,
      groupId: repayments.groupId,
      loanId: repayments.loanId,
      loanNo: loans.loanNo,
      memberId: repayments.memberId,
      date: repayments.date,
      amountPaid: repayments.amountPaid,
      interestDeducted: repayments.interestDeducted,
      principalDeducted: repayments.principalDeducted,
      approvalStatus: repayments.approvalStatus,
      approvedAt: repayments.approvedAt,
      createdAt: repayments.createdAt,
      memberName: members.name,
      memberHhNo: members.hhNo,
    })
    .from(repayments)
    .innerJoin(members, eq(members.id, repayments.memberId))
    .leftJoin(loans, eq(loans.id, repayments.loanId))
    .where(and(...repConds))
    .orderBy(desc(repayments.date), desc(repayments.createdAt));

  // 4. Preload member deposits breakdown
  const depIds = depositRows.map((d) => d.id);
  const itemsByDeposit = new Map<string, { memberId: string; memberName: string; hhNo: string; stamps: number; amount: number }[]>();
  if (depIds.length > 0) {
    const items = await db
      .select({
        depositId: depositItems.depositId,
        memberId: depositItems.memberId,
        memberName: members.name,
        hhNo: members.hhNo,
        stamps: depositItems.stamps,
        amount: depositItems.amount,
      })
      .from(depositItems)
      .innerJoin(members, eq(members.id, depositItems.memberId))
      .where(inArray(depositItems.depositId, depIds))
      .orderBy(members.hhNo);

    for (const it of items) {
      const list = itemsByDeposit.get(it.depositId) ?? [];
      list.push({
        memberId: it.memberId,
        memberName: it.memberName,
        hhNo: it.hhNo,
        stamps: it.stamps,
        amount: it.amount,
      });
      itemsByDeposit.set(it.depositId, list);
    }
  }

  // 5. Preload loan stamps
  const loanIdList = loanRows.map((l) => l.id);
  const stampsByLoan = new Map<string, { shape: string; name: string; value: number }[]>();
  if (loanIdList.length > 0) {
    const stampRows = await db
      .select({
        loanId: loanStamps.loanId,
        value: loanStamps.value,
        shape: loanShapes.code,
        name: loanShapes.name,
      })
      .from(loanStamps)
      .innerJoin(loanShapes, eq(loanShapes.id, loanStamps.shapeId))
      .where(inArray(loanStamps.loanId, loanIdList))
      .orderBy(loanStamps.position);

    for (const s of stampRows) {
      const list = stampsByLoan.get(s.loanId) ?? [];
      list.push({ shape: s.shape, name: s.name, value: s.value });
      stampsByLoan.set(s.loanId, list);
    }
  }

  // 6. Group by SHG
  const depositsByGroup = new Map<string, any[]>();
  for (const d of depositRows) {
    const list = depositsByGroup.get(d.groupId) ?? [];
    list.push({
      id: d.id,
      type: 'deposit' as const,
      date: d.date,
      note: d.note,
      totalStamps: d.totalStamps,
      stampValue: d.stampValue,
      totalAmount: d.totalAmount,
      approvalStatus: d.approvalStatus,
      approvedAt: d.approvedAt,
      memberDeposits: itemsByDeposit.get(d.id) ?? [],
      createdAt: d.createdAt,
    });
    depositsByGroup.set(d.groupId, list);
  }

  const loansByGroup = new Map<string, any[]>();
  for (const l of loanRows) {
    const list = loansByGroup.get(l.groupId) ?? [];
    list.push({
      id: l.id,
      type: 'loan' as const,
      loanNo: l.loanNo,
      loanRef: `L-${String(l.loanNo).padStart(4, '0')}`,
      memberId: l.memberId,
      memberName: l.memberName,
      memberHhNo: l.memberHhNo,
      principalAmount: l.principalAmount,
      date: l.date,
      monthlyInterestRate: l.monthlyInterestRate,
      status: l.status,
      approvalStatus: l.approvalStatus,
      approvedAt: l.approvedAt,
      stamps: stampsByLoan.get(l.id) ?? [],
      createdAt: l.createdAt,
    });
    loansByGroup.set(l.groupId, list);
  }

  const repaymentsByGroup = new Map<string, any[]>();
  for (const r of repaymentRows) {
    const list = repaymentsByGroup.get(r.groupId) ?? [];
    list.push({
      id: r.id,
      type: 'repayment' as const,
      loanId: r.loanId,
      loanNo: r.loanNo ?? null,
      loanRef: r.loanNo ? `L-${String(r.loanNo).padStart(4, '0')}` : undefined,
      memberId: r.memberId,
      memberName: r.memberName,
      memberHhNo: r.memberHhNo,
      date: r.date,
      amountPaid: r.amountPaid,
      interestDeducted: r.interestDeducted,
      principalDeducted: r.principalDeducted,
      approvalStatus: r.approvalStatus,
      approvedAt: r.approvedAt,
      createdAt: r.createdAt,
    });
    repaymentsByGroup.set(r.groupId, list);
  }

  let totalPendingCount = 0;
  let totalApprovedCount = 0;
  let totalPendingAmount = 0;
  let totalApprovedAmount = 0;

  const shgs = matchedGroups
    .map((g) => {
      const deps = depositsByGroup.get(g.id) ?? [];
      const lns = loansByGroup.get(g.id) ?? [];
      const reps = repaymentsByGroup.get(g.id) ?? [];
      // Approval is required only on loans and repayments (not deposits).
      const pendingLns = lns.filter((l) => l.approvalStatus === 'pending');
      const pendingReps = reps.filter((r) => r.approvalStatus === 'pending');
      const approvedDeps = deps.filter((d) => d.approvalStatus === 'approved');
      const approvedLns = lns.filter((l) => l.approvalStatus === 'approved');
      const approvedReps = reps.filter((r) => r.approvalStatus === 'approved');

      const groupPendingCount = pendingLns.length + pendingReps.length;
      const groupApprovedCount = approvedDeps.length + approvedLns.length + approvedReps.length;
      const groupPendingAmount =
        pendingLns.reduce((sum, l) => sum + l.principalAmount, 0) +
        pendingReps.reduce((sum, r) => sum + r.amountPaid, 0);
      const groupApprovedAmount =
        approvedDeps.reduce((sum, d) => sum + d.totalAmount, 0) +
        approvedLns.reduce((sum, l) => sum + l.principalAmount, 0) +
        approvedReps.reduce((sum, r) => sum + r.amountPaid, 0);

      totalPendingCount += groupPendingCount;
      totalApprovedCount += groupApprovedCount;
      totalPendingAmount += groupPendingAmount;
      totalApprovedAmount += groupApprovedAmount;

      return {
        groupId: g.id,
        groupName: g.name,
        hindiName: g.hindiName,
        state: g.state,
        district: g.district,
        block: g.block,
        panchayat: g.panchayat,
        village: g.village,
        tola: g.tola,
        pendingCount: groupPendingCount,
        approvedCount: groupApprovedCount,
        pendingAmount: groupPendingAmount,
        deposits: deps,
        loans: lns,
        repayments: reps,
      };
    })
    .filter((g) => {
      // If status filter is active, only include SHGs with transactions matching that status
      if (filters.status === 'pending') return g.pendingCount > 0;
      if (filters.status === 'approved') return g.approvedCount > 0;
      return true;
    });

  return {
    summary: {
      pendingCount: totalPendingCount,
      approvedCount: totalApprovedCount,
      pendingAmount: totalPendingAmount,
      approvedAmount: totalApprovedAmount,
    },
    shgs,
  };
}

/**
 * Approves or rejects a deposit or loan.
 */
type RepaymentSettlementTarget = {
  loanId: string | null;
  cycleId: string | null;
  memberId: string;
  date: string;
  nowActive: boolean;
};

/**
 * Reopens `'paid'` loans to `'active'` when a repayment is rejected, or closes
 * settled loans when a previously rejected repayment is re-approved.
 */
async function settleLoanStatusAfterRepayments(
  tx: Db,
  groupId: string,
  targets: RepaymentSettlementTarget[],
) {
  const checkedLoanIds = new Set<string>();
  const mcTargets = new Map<string, RepaymentSettlementTarget>();

  for (const t of targets) {
    if (t.loanId) {
      if (checkedLoanIds.has(t.loanId)) continue;
      checkedLoanIds.add(t.loanId);
      const [ln] = await tx
        .select({
          id: loans.id,
          principalAmount: loans.principalAmount,
          status: loans.status,
          approvalStatus: loans.approvalStatus,
        })
        .from(loans)
        .where(eq(loans.id, t.loanId))
        .limit(1);
      if (!ln) continue;

      const totals = totalsOf(await paidTotalsByLoan(tx, [ln.id]), ln.id);
      const remaining = Math.max(0, ln.principalAmount - totals.principal);
      if (remaining > 0 && ln.status === 'paid') {
        await tx.update(loans).set({ status: 'active', closedOn: null }).where(eq(loans.id, ln.id));
      } else if (remaining <= 0 && ln.status !== 'paid' && ln.approvalStatus !== 'rejected') {
        await tx.update(loans).set({ status: 'paid', closedOn: t.date }).where(eq(loans.id, ln.id));
      }
    } else if (t.cycleId) {
      mcTargets.set(`${t.cycleId}:${t.memberId}`, t);
    }
  }

  for (const t of mcTargets.values()) {
    if (!t.cycleId) continue;
    const [mc] = await tx
      .select({
        totalOutstanding: memberCycle.totalOutstanding,
        interestOutstanding: memberCycle.interestOutstanding,
      })
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, t.cycleId), eq(memberCycle.memberId, t.memberId)))
      .limit(1);

    const principalRemaining = Math.max(0, Number(mc?.totalOutstanding ?? 0) - Number(mc?.interestOutstanding ?? 0));
    if (!t.nowActive && principalRemaining > 0) {
      await tx
        .update(loans)
        .set({ status: 'active', closedOn: null })
        .where(
          and(
            eq(loans.groupId, groupId),
            eq(loans.memberId, t.memberId),
            eq(loans.cycleId, t.cycleId),
            eq(loans.status, 'paid'),
            eq(loans.closedOn, t.date),
            ne(loans.approvalStatus, 'rejected'),
          ),
        );
    } else if (t.nowActive && Number(mc?.totalOutstanding ?? 0) <= 0) {
      await tx
        .update(loans)
        .set({ status: 'paid', closedOn: t.date })
        .where(
          and(
            eq(loans.groupId, groupId),
            eq(loans.memberId, t.memberId),
            eq(loans.cycleId, t.cycleId),
            eq(loans.status, 'active'),
            ne(loans.approvalStatus, 'rejected'),
          ),
        );
    }
  }
}

async function applyRepaymentApprovalBatch(
  tx: Db,
  groupId: string,
  adminUserId: string,
  oldReps: (typeof repayments.$inferSelect)[],
  newStatus: 'approved' | 'rejected',
  now: Date,
) {
  if (oldReps.length === 0) return;
  const repIds = oldReps.map((r) => r.id);
  await tx
    .update(repayments)
    .set({ approvalStatus: newStatus, approvedBy: adminUserId, approvedAt: now })
    .where(inArray(repayments.id, repIds));

  const deltasByCycle = new Map<string | null, MemberCycleDelta[]>();
  const settlementTargets: RepaymentSettlementTarget[] = [];
  const nowActive = newStatus !== 'rejected';

  for (const rep of oldReps) {
    const wasActive = rep.approvalStatus !== 'rejected';
    if (wasActive === nowActive) continue;
    const sign = nowActive ? 1 : -1;
    const arr = deltasByCycle.get(rep.cycleId) ?? [];
    arr.push({
      memberId: rep.memberId,
      repaymentsPrincipal: sign * rep.principalDeducted,
      repaymentsInterest: sign * rep.interestDeducted,
      outstanding: -sign * rep.principalDeducted,
      interestOutstanding: -sign * rep.interestDeducted,
      cycleBalance: sign * rep.amountPaid,
    });
    deltasByCycle.set(rep.cycleId, arr);
    settlementTargets.push({
      loanId: rep.loanId,
      cycleId: rep.cycleId,
      memberId: rep.memberId,
      date: rep.date,
      nowActive,
    });
  }

  for (const [cid, list] of deltasByCycle.entries()) {
    await applyCycleDelta(tx, groupId, cid, list);
  }
  await settleLoanStatusAfterRepayments(tx, groupId, settlementTargets);
}

async function applyLoanApprovalBatch(
  tx: Db,
  groupId: string,
  adminUserId: string,
  oldLoans: (typeof loans.$inferSelect)[],
  newStatus: 'approved' | 'rejected',
  now: Date,
) {
  if (oldLoans.length === 0) return;
  const loanIds = oldLoans.map((l) => l.id);

  // Cascade-reject non-rejected repayments linked to these loans first so
  // `getLoanRemainingPrincipals` computes the exact principal without double-counting.
  if (newStatus === 'rejected') {
    const linkedReps = await tx
      .select()
      .from(repayments)
      .where(and(inArray(repayments.loanId, loanIds), ne(repayments.approvalStatus, 'rejected')));
    if (linkedReps.length > 0) {
      await applyRepaymentApprovalBatch(tx, groupId, adminUserId, linkedReps, 'rejected', now);
      oldLoans = await tx.select().from(loans).where(inArray(loans.id, loanIds));
    }
  }

  await tx
    .update(loans)
    .set({ approvalStatus: newStatus, approvedBy: adminUserId, approvedAt: now })
    .where(inArray(loans.id, loanIds));

  const nowActive = newStatus !== 'rejected';
  const changedLoans = oldLoans.filter((ln) => (ln.approvalStatus !== 'rejected') !== nowActive);
  if (changedLoans.length === 0) return;

  const sign = nowActive ? 1 : -1;
  const outMap = await getLoanRemainingPrincipals(tx, changedLoans);
  const deltasByCycle = new Map<string | null, MemberCycleDelta[]>();

  for (const ln of changedLoans) {
    const rem = outMap.get(ln.id) ?? 0;
    const arr = deltasByCycle.get(ln.cycleId) ?? [];
    arr.push({
      memberId: ln.memberId,
      numberOfLoans: sign,
      loan: sign * ln.principalAmount,
      outstanding: sign * rem,
      cycleBalance: -sign * ln.principalAmount,
    });
    deltasByCycle.set(ln.cycleId, arr);
  }

  for (const [cid, list] of deltasByCycle.entries()) {
    await applyCycleDelta(tx, groupId, cid, list);
  }
}

async function applyScopedLoansAndRepaymentsApproval(
  tx: Db,
  groupId: string,
  adminUserId: string,
  weekLoanCond: SQL,
  weekRepCond: SQL,
  newStatus: 'approved' | 'rejected',
  now: Date,
) {
  if (newStatus === 'rejected') {
    const oldReps = await tx.select().from(repayments).where(weekRepCond);
    await applyRepaymentApprovalBatch(tx, groupId, adminUserId, oldReps, 'rejected', now);
    // Query loans AFTER repayment rejection so any reopened 'paid' loans carry fresh 'active' status.
    const oldLoans = await tx.select().from(loans).where(weekLoanCond);
    await applyLoanApprovalBatch(tx, groupId, adminUserId, oldLoans, 'rejected', now);
  } else {
    const oldLoans = await tx.select().from(loans).where(weekLoanCond);
    await applyLoanApprovalBatch(tx, groupId, adminUserId, oldLoans, 'approved', now);
    const oldReps = await tx.select().from(repayments).where(weekRepCond);
    await applyRepaymentApprovalBatch(tx, groupId, adminUserId, oldReps, 'approved', now);
  }
}

export async function approveTransaction(tx: Db, adminUserId: string, input: ApproveInput) {
  const newStatus = input.action === 'approve' ? ('approved' as const) : ('rejected' as const);
  const now = new Date();

  if (input.type === 'deposit') {
    const [oldDep] = await tx.select().from(deposits).where(eq(deposits.id, input.id)).limit(1);
    if (!oldDep) throw notFound('Deposit');

    const [dep] = await tx
      .update(deposits)
      .set({
        approvalStatus: newStatus,
        approvedBy: adminUserId,
        approvedAt: now,
      })
      .where(eq(deposits.id, input.id))
      .returning();

    const wasActive = oldDep.approvalStatus !== 'rejected';
    const nowActive = newStatus !== 'rejected';
    if (wasActive !== nowActive) {
      const sign = nowActive ? 1 : -1;
      const items = await tx.select().from(depositItems).where(eq(depositItems.depositId, dep.id));
      const deltas: MemberCycleDelta[] = items
        .filter((it) => it.approvalStatus !== 'rejected')
        .map((it) => ({
          memberId: it.memberId,
          stamps: sign * it.stamps,
          deposit: sign * it.amount,
          memberBalance: sign * it.amount,
          cycleBalance: sign * it.amount,
        }));
      await applyCycleDelta(tx, dep.groupId, dep.cycleId, deltas);
    }

    return { ok: true, type: 'deposit', id: dep.id, status: dep.approvalStatus };
  } else if (input.type === 'loan') {
    const [oldLn] = await tx.select().from(loans).where(eq(loans.id, input.id)).limit(1);
    if (!oldLn) throw notFound('Loan');

    await applyLoanApprovalBatch(tx, oldLn.groupId, adminUserId, [oldLn], newStatus, now);
    return { ok: true, type: 'loan', id: oldLn.id, status: newStatus };
  } else if (input.type === 'repayment') {
    const [oldRep] = await tx.select().from(repayments).where(eq(repayments.id, input.id)).limit(1);
    if (!oldRep) throw notFound('Repayment');

    await applyRepaymentApprovalBatch(tx, oldRep.groupId, adminUserId, [oldRep], newStatus, now);
    return { ok: true, type: 'repayment', id: oldRep.id, status: newStatus };
  }

  throw unprocessable('Invalid transaction type', 'INVALID_TRANSACTION_TYPE');
}

export type EditTransactionInput = {
  type: 'deposit' | 'loan' | 'repayment';
  id: string;
  date?: string;
  note?: string;
  principalAmount?: number;
  amountPaid?: number;
  monthlyInterestRate?: string;
  memberDeposits?: { memberId: string; stamps: number }[];
};

/**
 * Edits a transaction that is still in 'pending' approval status.
 */
export async function editPendingTransaction(tx: Db, _adminUserId: string, input: EditTransactionInput) {
  if (input.type === 'deposit') {
    const [dep] = await tx.select().from(deposits).where(eq(deposits.id, input.id)).limit(1);
    if (!dep) throw notFound('Deposit');
    if (dep.approvalStatus !== 'pending') {
      throw unprocessable('Only transactions with pending approval status can be edited', 'TRANSACTION_NOT_PENDING');
    }

    const updates: Record<string, any> = { updatedAt: new Date() };
    if (input.date) updates.date = input.date;
    if (input.note !== undefined) updates.note = input.note;

    const deltas: MemberCycleDelta[] = [];
    if (input.memberDeposits && Array.isArray(input.memberDeposits)) {
      const oldItems = await tx.select().from(depositItems).where(eq(depositItems.depositId, dep.id));
      const oldByMember = new Map(oldItems.map((it) => [it.memberId, it]));

      let totalStamps = 0;
      for (const item of input.memberDeposits) {
        const stamps = Math.max(0, Number(item.stamps) || 0);
        const amount = stamps * dep.stampValue;
        totalStamps += stamps;
        await tx
          .update(depositItems)
          .set({ stamps, amount })
          .where(and(eq(depositItems.depositId, dep.id), eq(depositItems.memberId, item.memberId)));

        const prev = oldByMember.get(item.memberId);
        if (prev && prev.approvalStatus !== 'rejected') {
          const dStamps = stamps - prev.stamps;
          const dAmount = amount - prev.amount;
          if (dStamps !== 0 || dAmount !== 0) {
            deltas.push({
              memberId: item.memberId,
              stamps: dStamps,
              deposit: dAmount,
              memberBalance: dAmount,
              cycleBalance: dAmount,
            });
          }
        }
      }
      updates.totalStamps = totalStamps;
      updates.totalAmount = totalStamps * dep.stampValue;
    }

    const [updated] = await tx.update(deposits).set(updates).where(eq(deposits.id, dep.id)).returning();
    await applyCycleDelta(tx, updated.groupId, updated.cycleId, deltas);
    return { ok: true, type: 'deposit', deposit: updated };
  } else if (input.type === 'loan') {
    const [ln] = await tx.select().from(loans).where(eq(loans.id, input.id)).limit(1);
    if (!ln) throw notFound('Loan');
    if (ln.approvalStatus !== 'pending') {
      throw unprocessable('Only transactions with pending approval status can be edited', 'TRANSACTION_NOT_PENDING');
    }

    const updates: Record<string, any> = { updatedAt: new Date() };
    if (input.date) updates.date = input.date;
    if (input.principalAmount !== undefined) updates.principalAmount = Number(input.principalAmount);
    if (input.monthlyInterestRate !== undefined) updates.monthlyInterestRate = String(input.monthlyInterestRate);

    const [updated] = await tx.update(loans).set(updates).where(eq(loans.id, ln.id)).returning();
    const diffPrincipal = updated.principalAmount - ln.principalAmount;
    if (diffPrincipal !== 0) {
      await applyCycleDelta(tx, updated.groupId, updated.cycleId, [
        {
          memberId: updated.memberId,
          loan: diffPrincipal,
          outstanding: updated.status === 'active' ? diffPrincipal : 0,
          cycleBalance: -diffPrincipal,
        },
      ]);
    }
    return { ok: true, type: 'loan', loan: updated };
  } else if (input.type === 'repayment') {
    const [row] = await tx
      .select({ rep: repayments, loanCycleId: loans.cycleId })
      .from(repayments)
      .leftJoin(loans, eq(loans.id, repayments.loanId))
      .where(eq(repayments.id, input.id))
      .limit(1);
    if (!row) throw notFound('Repayment');
    const rep = row.rep;
    if (rep.approvalStatus !== 'pending') {
      throw unprocessable('Only transactions with pending approval status can be edited', 'TRANSACTION_NOT_PENDING');
    }

    const updates: Record<string, any> = {};
    if (input.date) updates.date = input.date;
    if (input.amountPaid !== undefined) {
      const nextPaid = Math.max(1, Number(input.amountPaid));
      const [mc] = rep.cycleId
        ? await tx
            .select({
              totalOutstanding: memberCycle.totalOutstanding,
              interestOutstanding: memberCycle.interestOutstanding,
            })
            .from(memberCycle)
            .where(and(eq(memberCycle.cycleId, rep.cycleId), eq(memberCycle.memberId, rep.memberId)))
            .limit(1)
            .for('update')
        : [];

      const availableInterest = rep.interestDeducted + Math.max(0, mc?.interestOutstanding ?? 0);
      const nextInt = Math.min(availableInterest, nextPaid);
      const nextPrin = nextPaid - nextInt;
      updates.amountPaid = nextPaid;
      updates.interestDeducted = nextInt;
      updates.principalDeducted = nextPrin;
    }

    const [updated] =
      Object.keys(updates).length > 0
        ? await tx.update(repayments).set(updates).where(eq(repayments.id, rep.id)).returning()
        : [rep];

    const dPrin = updated.principalDeducted - rep.principalDeducted;
    const dInt = updated.interestDeducted - rep.interestDeducted;
    const dPaid = updated.amountPaid - rep.amountPaid;
    if (dPrin !== 0 || dInt !== 0 || dPaid !== 0) {
      await applyCycleDelta(tx, updated.groupId, updated.cycleId, [
        {
          memberId: updated.memberId,
          repaymentsPrincipal: dPrin,
          repaymentsInterest: dInt,
          outstanding: -dPrin,
          interestOutstanding: -dInt,
          cycleBalance: dPaid,
        },
      ]);
    }

    return { ok: true, type: 'repayment', repayment: updated };
  }

  throw unprocessable('Invalid transaction type', 'INVALID_TRANSACTION_TYPE');
}

/**
 * Cross-group or group-specific financial ledger view with member breakdown.
 */
export async function getAdminLedger(
  db: Db,
  filters: { groupId?: string; fromDate?: string; toDate?: string; type?: 'deposit' | 'loan' | 'repayment' },
) {
  const conds: (SQL | undefined)[] = [
    or(isNull(ledgerEntries.depositId), ne(deposits.approvalStatus, 'rejected')),
    or(isNull(ledgerEntries.loanId), ne(loans.approvalStatus, 'rejected')),
    or(isNull(ledgerEntries.repaymentId), ne(repayments.approvalStatus, 'rejected')),
  ];
  if (filters.groupId) conds.push(eq(ledgerEntries.groupId, filters.groupId));
  if (filters.fromDate) conds.push(gte(ledgerEntries.date, filters.fromDate));
  if (filters.toDate) conds.push(lte(ledgerEntries.date, filters.toDate));
  if (filters.type) conds.push(eq(ledgerEntries.type, filters.type));

  const whereClause = and(...conds);

  const rows = await db
    .select({
      id: ledgerEntries.id,
      groupId: ledgerEntries.groupId,
      groupName: groups.name,
      type: ledgerEntries.type,
      amount: ledgerEntries.amount,
      date: ledgerEntries.date,
      memberId: ledgerEntries.memberId,
      memberName: members.name,
      hhNo: members.hhNo,
      stamps: ledgerEntries.stamps,
      description: ledgerEntries.description,
      createdAt: ledgerEntries.createdAt,
    })
    .from(ledgerEntries)
    .innerJoin(groups, eq(groups.id, ledgerEntries.groupId))
    .leftJoin(members, eq(members.id, ledgerEntries.memberId))
    .leftJoin(deposits, eq(deposits.id, ledgerEntries.depositId))
    .leftJoin(loans, eq(loans.id, ledgerEntries.loanId))
    .leftJoin(repayments, eq(repayments.id, ledgerEntries.repaymentId))
    .where(whereClause)
    .orderBy(desc(ledgerEntries.date), desc(ledgerEntries.createdAt));

  let totalCredit = 0;
  let totalDebit = 0;
  for (const r of rows) {
    if (r.type === 'deposit' || r.type === 'repayment') totalCredit += r.amount;
    else if (r.type === 'loan') totalDebit += r.amount;
  }

  return {
    summary: {
      totalCredit,
      totalDebit,
      netBalance: totalCredit - totalDebit,
      totalEntries: rows.length,
    },
    entries: rows,
  };
}

/**
 * Helper to format date strings YYYY-MM-DD into DD-MM-YYYY
 */
export function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return dateStr;
}

/**
 * Returns weekly financial ledger and member breakdown for a specific SHG:
 * - Weekly overview: Week No (001, 002...), Date (DD-MM-YYYY), Total Deposit, No of Stamps,
 *   Loan Disbursed, Re-Payment, Box Amount (cumulative cash), Outstanding Amount (cumulative loan balance),
 *   Approval column (x/12 approved transactions with x++ increment).
 * - Member-wise breakdown per week:
 *   Week No, Date, Member Name, Total Deposit, No of Stamps, Loan Disbursed, Re-Payment,
 *   Balance Amount (member cumulative savings), Outstanding Amount (member loan balance),
 *   Editable & Approvable status for current/pending week.
 * - Member history across all weeks.
 */
export async function getShgWeeklyFinance(db: Db, groupId: string) {
  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) throw notFound('SHG Group');

  const cycle = await getCurrentCycle(db, groupId);

  const groupMembers = await db
    .select({
      id: members.id,
      name: members.name,
      hhNo: members.hhNo,
      husbandName: members.husbandName,
      mobileNo: members.mobileNo,
      isActive: members.isActive,
      joinedOn: members.joinedOn,
    })
    .from(members)
    .where(and(eq(members.groupId, groupId), eq(members.isActive, true)))
    .orderBy(members.hhNo);

  const totalMembers = groupMembers.length;

  // 1. Query deposits and their member items
  const depositRows = await db
    .select()
    .from(deposits)
    .where(eq(deposits.groupId, groupId))
    .orderBy(asc(deposits.date), asc(deposits.createdAt));

  const depIds = depositRows.map((d) => d.id);
  const itemsByDepositId = new Map<string, { memberId: string; stamps: number; amount: number; approvalStatus: string }[]>();
  if (depIds.length > 0) {
    const dItems = await db
      .select({
        id: depositItems.id,
        depositId: depositItems.depositId,
        memberId: depositItems.memberId,
        stamps: depositItems.stamps,
        amount: depositItems.amount,
        approvalStatus: depositItems.approvalStatus,
      })
      .from(depositItems)
      .where(inArray(depositItems.depositId, depIds));

    for (const it of dItems) {
      const list = itemsByDepositId.get(it.depositId) ?? [];
      list.push(it);
      itemsByDepositId.set(it.depositId, list);
    }
  }

  // 2. Query loans
  const loanRows = await db
    .select({
      id: loans.id,
      memberId: loans.memberId,
      date: loans.date,
      loanNo: loans.loanNo,
      principalAmount: loans.principalAmount,
      monthlyInterestRate: loans.monthlyInterestRate,
      status: loans.status,
      approvalStatus: loans.approvalStatus,
      approvedAt: loans.approvedAt,
    })
    .from(loans)
    .where(eq(loans.groupId, groupId))
    .orderBy(asc(loans.date), asc(loans.createdAt));

  // 3. Query repayments
  const repaymentRows = await db
    .select({
      id: repayments.id,
      loanId: repayments.loanId,
      memberId: repayments.memberId,
      date: repayments.date,
      amountPaid: repayments.amountPaid,
      interestDeducted: repayments.interestDeducted,
      principalDeducted: repayments.principalDeducted,
      approvalStatus: repayments.approvalStatus,
      approvedAt: repayments.approvedAt,
    })
    .from(repayments)
    .where(eq(repayments.groupId, groupId))
    .orderBy(asc(repayments.date), asc(repayments.createdAt));

  // 3b. Query current member_cycle rows so weekly baselines reflect historical cycle totals
  const mcRows = cycle
    ? await db.select().from(memberCycle).where(eq(memberCycle.cycleId, cycle.id))
    : [];
  const mcByMemberId = new Map(mcRows.map((mc) => [mc.memberId, mc]));

  // 4. Group transactions into chronological cycle weeks (Mon–Sun)
  const nonRejectedDates = [
    ...depositRows.filter((d) => d.approvalStatus !== 'rejected').map((d) => d.date),
    ...loanRows.filter((l) => l.approvalStatus !== 'rejected').map((l) => l.date),
    ...repaymentRows.filter((r) => r.approvalStatus !== 'rejected').map((r) => r.date),
  ].sort();
  const allDates =
    nonRejectedDates.length > 0
      ? nonRejectedDates
      : [
          ...depositRows.map((d) => d.date),
          ...loanRows.map((l) => l.date),
          ...repaymentRows.map((r) => r.date),
        ].sort();

  const weekBucketMap = new Map<
    string,
    {
      weekInfo: ReturnType<typeof getCycleWeekInfo>;
      deposits: typeof depositRows;
      loans: typeof loanRows;
      repayments: typeof repaymentRows;
    }
  >();

  const ensureWeekBucket = (dateStr: string) => {
    const info = getCycleWeekInfo(dateStr, cycle?.startDate ?? null, allDates);
    let bucket = weekBucketMap.get(info.weekKey);
    if (!bucket) {
      bucket = { weekInfo: info, deposits: [], loans: [], repayments: [] };
      weekBucketMap.set(info.weekKey, bucket);
    }
    return bucket;
  };

  for (const d of depositRows) ensureWeekBucket(d.date).deposits.push(d);
  for (const l of loanRows) ensureWeekBucket(l.date).loans.push(l);
  for (const r of repaymentRows) ensureWeekBucket(r.date).repayments.push(r);

  const sortedWeekBuckets = Array.from(weekBucketMap.values()).sort((a, b) =>
    a.weekInfo.weekStartYMD.localeCompare(b.weekInfo.weekStartYMD),
  );

  // 5. Cumulative state tracking anchored to `cycles` and `member_cycle` baselines
  let txGroupDeposit = 0;
  let txGroupLoan = 0;
  let txGroupRepaidTotal = 0;
  let txGroupRepaidPrincipal = 0;
  const txDepByMember = new Map<string, number>();
  const txLoanByMember = new Map<string, number>();
  const txRepaidByMember = new Map<string, number>();

  for (const d of depositRows) {
    if (d.approvalStatus === 'rejected') continue;
    for (const it of itemsByDepositId.get(d.id) ?? []) {
      if (it.approvalStatus === 'rejected') continue;
      txGroupDeposit += it.amount;
      txDepByMember.set(it.memberId, (txDepByMember.get(it.memberId) ?? 0) + it.amount);
    }
  }
  for (const l of loanRows) {
    if (l.approvalStatus === 'rejected') continue;
    txGroupLoan += l.principalAmount;
    txLoanByMember.set(l.memberId, (txLoanByMember.get(l.memberId) ?? 0) + l.principalAmount);
  }
  for (const r of repaymentRows) {
    if (r.approvalStatus === 'rejected') continue;
    txGroupRepaidTotal += r.amountPaid;
    txGroupRepaidPrincipal += r.principalDeducted;
    txRepaidByMember.set(r.memberId, (txRepaidByMember.get(r.memberId) ?? 0) + r.amountPaid);
  }

  let runningBoxAmount = cycle
    ? cycle.currentBalance - (txGroupDeposit + txGroupRepaidTotal - txGroupLoan)
    : 0;
  let runningOutstandingLoan = cycle
    ? Math.max(0, cycle.totalOutstanding - (txGroupLoan - txGroupRepaidPrincipal))
    : 0;
  const memberSavingsBalance = new Map<string, number>();
  const memberLoanBalance = new Map<string, number>();
  const memberHistories: Record<string, any[]> = {};
  groupMembers.forEach((m) => {
    const mc = mcByMemberId.get(m.id);
    const baseSavings = mc ? mc.totalDeposit - (txDepByMember.get(m.id) ?? 0) : 0;
    const baseLoanOut = mc
      ? mc.totalOutstanding - ((txLoanByMember.get(m.id) ?? 0) - (txRepaidByMember.get(m.id) ?? 0))
      : 0;
    memberSavingsBalance.set(m.id, Math.max(0, baseSavings));
    memberLoanBalance.set(m.id, Math.max(0, baseLoanOut));
    memberHistories[m.id] = [];
  });

  const weeks = sortedWeekBuckets.map((bucket, idx) => {
    const weekInfo = bucket.weekInfo;
    // Prefer the week's deposit date (actual meeting date), else earliest transaction date in the week
    const nonRejectedDep = bucket.deposits.find((d) => d.approvalStatus !== 'rejected') ?? bucket.deposits[0];
    const allWeekDates = [
      ...bucket.deposits.map((d) => d.date),
      ...bucket.loans.map((l) => l.date),
      ...bucket.repayments.map((r) => r.date),
    ].sort();
    const dateStr = nonRejectedDep?.date ?? allWeekDates[0] ?? weekInfo.weekStartYMD;

    const weekNo =
      weekInfo.isPreCycle || weekInfo.weekNumber === null
        ? 'Pre'
        : String(weekInfo.weekNumber).padStart(3, '0');
    const weekIndex = weekInfo.isPreCycle || weekInfo.weekNumber === null ? 0 : weekInfo.weekNumber;
    const weekRangeDisplay = `${formatDisplayDate(weekInfo.weekStartYMD)} – ${formatDisplayDate(weekInfo.weekEndYMD)}`;
    const displayDate = formatDisplayDate(dateStr);

    const dep = nonRejectedDep;
    const activeDeposits = bucket.deposits.filter((d) => d.approvalStatus !== 'rejected');
    const itemByMemberId = new Map<string, { id?: string; memberId: string; stamps: number; amount: number; approvalStatus: string }>();
    for (const dRow of activeDeposits) {
      for (const it of itemsByDepositId.get(dRow.id) ?? []) {
        if (it.approvalStatus === 'rejected') continue;
        const existing = itemByMemberId.get(it.memberId);
        if (existing) {
          itemByMemberId.set(it.memberId, {
            ...existing,
            stamps: existing.stamps + it.stamps,
            amount: existing.amount + it.amount,
          });
        } else {
          itemByMemberId.set(it.memberId, it);
        }
      }
    }

    const loansByMember = new Map<string, typeof loanRows>();
    const rejectedLoansByMember = new Map<string, typeof loanRows>();
    for (const l of bucket.loans) {
      const target = l.approvalStatus === 'rejected' ? rejectedLoansByMember : loansByMember;
      const list = target.get(l.memberId) ?? [];
      list.push(l);
      target.set(l.memberId, list);
    }

    const repaymentsByMember = new Map<string, typeof repaymentRows>();
    const rejectedRepaymentsByMember = new Map<string, typeof repaymentRows>();
    for (const r of bucket.repayments) {
      const target = r.approvalStatus === 'rejected' ? rejectedRepaymentsByMember : repaymentsByMember;
      const list = target.get(r.memberId) ?? [];
      list.push(r);
      target.set(r.memberId, list);
    }

    let weekTotalDeposit = 0;
    let weekTotalStamps = 0;
    let weekLoanDisbursed = 0;
    let weekRepayment = 0;
    let weekPrincipalRepaid = 0;
    let weekApprovedMembers = 0;
    let weekRejectedMembers = 0;

    const memberDetails = groupMembers.map((m) => {
      const it = itemByMemberId.get(m.id);
      const memberStamps = it ? it.stamps : 0;
      const memberDeposit = it ? it.amount : memberStamps * group.stampValue;

      const mLoans = loansByMember.get(m.id) ?? [];
      const mRejectedLoans = rejectedLoansByMember.get(m.id) ?? [];
      const mLoanDisbursed = mLoans.reduce((sum, l) => sum + l.principalAmount, 0);
      const mRejectedLoanAmount = mRejectedLoans.reduce((sum, l) => sum + l.principalAmount, 0);

      const mRepayments = repaymentsByMember.get(m.id) ?? [];
      const mRejectedRepayments = rejectedRepaymentsByMember.get(m.id) ?? [];
      const mRepayment = mRepayments.reduce((sum, r) => sum + r.amountPaid, 0);
      const mPrincipalRepaid = mRepayments.reduce((sum, r) => sum + r.principalDeducted, 0);
      const mRejectedRepaymentAmount = mRejectedRepayments.reduce((sum, r) => sum + r.amountPaid, 0);

      // Running cumulative per member
      const prevSavings = memberSavingsBalance.get(m.id) ?? 0;
      const newSavings = prevSavings + memberDeposit;
      memberSavingsBalance.set(m.id, newSavings);

      const prevLoan = memberLoanBalance.get(m.id) ?? 0;
      const newLoan = Math.max(0, prevLoan + mLoanDisbursed - mRepayment);
      memberLoanBalance.set(m.id, newLoan);

      // Admin approval is required only on loans and repayments (deposits are auto-approved).
      const hasPendingDep = Boolean(
        (it && it.approvalStatus === 'pending') || (!it && dep && dep.approvalStatus === 'pending'),
      );
      const hasPending =
        hasPendingDep ||
        mLoans.some((l) => l.approvalStatus === 'pending') ||
        mRepayments.some((r) => r.approvalStatus === 'pending');
      const hasAnyActiveActivity = memberDeposit > 0 || mLoanDisbursed > 0 || mRepayment > 0;
      const hasRejectedItems = mRejectedLoans.length > 0 || mRejectedRepayments.length > 0;
      const memberStatus: 'approved' | 'pending' | 'rejected' = hasPending
        ? 'pending'
        : !hasAnyActiveActivity && hasRejectedItems
          ? 'rejected'
          : 'approved';

      if (memberStatus !== 'pending') {
        weekApprovedMembers += 1;
      }
      if (hasRejectedItems) {
        weekRejectedMembers += 1;
      }

      weekTotalDeposit += memberDeposit;
      weekTotalStamps += memberStamps;
      weekLoanDisbursed += mLoanDisbursed;
      weekRepayment += mRepayment;
      weekPrincipalRepaid += mPrincipalRepaid;

      const memberRecord = {
        weekNo,
        isPreCycle: weekInfo.isPreCycle,
        weekStartDate: weekInfo.weekStartYMD,
        weekEndDate: weekInfo.weekEndYMD,
        weekRangeDisplay,
        date: dateStr,
        displayDate,
        memberId: m.id,
        memberName: m.name,
        hhNo: m.hhNo,
        totalDeposit: memberDeposit,
        noOfStamps: memberStamps,
        loanDisbursed: mLoanDisbursed,
        repayment: mRepayment,
        balanceAmount: newSavings,
        outstandingAmount: newLoan,
        approvalStatus: memberStatus,
        rejectedLoanAmount: mRejectedLoanAmount,
        rejectedRepaymentAmount: mRejectedRepaymentAmount,
        depositId: dep?.id || null,
        depositItemId: (it as any)?.id || null,
        loanIds: mLoans.map((l) => l.id),
        repaymentIds: mRepayments.map((r) => r.id),
        loans: [...mLoans, ...mRejectedLoans].map((l) => ({
          id: l.id,
          loanNo: l.loanNo,
          principalAmount: l.principalAmount,
          status: l.status,
          approvalStatus: l.approvalStatus,
        })),
        repayments: [...mRepayments, ...mRejectedRepayments].map((r) => ({
          id: r.id,
          loanId: r.loanId,
          amountPaid: r.amountPaid,
          principalDeducted: r.principalDeducted,
          interestDeducted: r.interestDeducted,
          approvalStatus: r.approvalStatus,
        })),
      };

      memberHistories[m.id].push({
        weekNo,
        isPreCycle: weekInfo.isPreCycle,
        weekStartDate: weekInfo.weekStartYMD,
        weekEndDate: weekInfo.weekEndYMD,
        weekRangeDisplay,
        date: dateStr,
        displayDate,
        totalDeposit: memberDeposit,
        noOfStamps: memberStamps,
        loanDisbursed: mLoanDisbursed,
        repayment: mRepayment,
        balanceAmount: newSavings,
        outstandingAmount: newLoan,
        approvalStatus: memberStatus,
        rejectedLoanAmount: mRejectedLoanAmount,
        rejectedRepaymentAmount: mRejectedRepaymentAmount,
      });

      return memberRecord;
    });

    runningBoxAmount += weekTotalDeposit + weekRepayment - weekLoanDisbursed;
    runningOutstandingLoan = Math.max(0, runningOutstandingLoan + weekLoanDisbursed - weekPrincipalRepaid);

    const isCurrentWeek = idx === sortedWeekBuckets.length - 1;
    const isWeekFullyResolved = totalMembers > 0 && weekApprovedMembers === totalMembers;
    const weekHasActive = weekTotalDeposit > 0 || weekLoanDisbursed > 0 || weekRepayment > 0;
    const weekStatus: 'approved' | 'pending' | 'rejected' = !isWeekFullyResolved
      ? 'pending'
      : !weekHasActive && weekRejectedMembers > 0
        ? 'rejected'
        : 'approved';

    return {
      weekNo,
      weekIndex,
      isPreCycle: weekInfo.isPreCycle,
      weekStartDate: weekInfo.weekStartYMD,
      weekEndDate: weekInfo.weekEndYMD,
      weekRangeDisplay,
      date: dateStr,
      displayDate,
      totalDeposit: weekTotalDeposit,
      noOfStamps: weekTotalStamps,
      loanDisbursed: weekLoanDisbursed,
      repayment: weekRepayment,
      boxAmount: runningBoxAmount,
      outstandingAmount: runningOutstandingLoan,
      approvedCount: weekApprovedMembers,
      rejectedCount: weekRejectedMembers,
      totalCount: totalMembers,
      approvalRatio: `${weekApprovedMembers}/${totalMembers}`,
      approvalStatus: weekStatus,
      isCurrentWeek,
      depositId: dep?.id || null,
      members: memberDetails,
    };
  });

  return {
    shg: {
      id: group.id,
      name: group.name,
      hindiName: group.hindiName,
      state: group.state,
      district: group.district,
      block: group.block,
      panchayat: group.panchayat,
      village: group.village,
      tola: group.tola,
      stampValue: group.stampValue,
      meetingDay: group.meetingDay,
      maxStampsPerMember: group.maxStampsPerMember,
      maxLoanAmount: group.maxLoanAmount,
      approvalRequired: group.approvalRequired,
      cycleNo: cycle?.cycleNo ?? null,
      cycleStart: cycle?.startDate ?? null,
      cycleEnd: cycle?.endDate ?? null,
      durationWeeks: cycle?.durationWeeks ?? null,
    },
    totalMembers,
    currentBoxAmount: runningBoxAmount,
    currentOutstandingAmount: runningOutstandingLoan,
    weeks,
    memberHistories,
  };
}

/**
 * Approve or Reject an individual member's record in a specific week.
 */
export async function approveMemberWeekly(
  tx: Db,
  adminUserId: string,
  input: { groupId: string; weekDate: string; memberId: string; action: 'approve' | 'reject' },
) {
  const newStatus = input.action === 'approve' ? ('approved' as const) : ('rejected' as const);
  const now = new Date();
  const { weekStartYMD, weekEndYMD } = getWeekRangeYMD(input.weekDate);

  // 1. Deposits are auto-approved; on reject only revert legacy pending deposit items, keeping valid savings intact.
  const [dep] = await tx
    .select()
    .from(deposits)
    .where(and(eq(deposits.groupId, input.groupId), gte(deposits.date, weekStartYMD), lte(deposits.date, weekEndYMD)))
    .limit(1);

  if (dep) {
    const [oldItem] = await tx
      .select()
      .from(depositItems)
      .where(and(eq(depositItems.depositId, dep.id), eq(depositItems.memberId, input.memberId)))
      .limit(1);

    if (oldItem && (input.action === 'approve' || oldItem.approvalStatus === 'pending')) {
      await tx
        .update(depositItems)
        .set({
          approvalStatus: newStatus,
          approvedBy: adminUserId,
          approvedAt: now,
        })
        .where(eq(depositItems.id, oldItem.id));

      const allItems = await tx.select().from(depositItems).where(eq(depositItems.depositId, dep.id));
      const allApproved = allItems.length > 0 && allItems.every((it) => it.approvalStatus === 'approved');
      const allPendingOrRejected =
        input.action === 'reject' &&
        dep.approvalStatus === 'pending' &&
        allItems.every((it) => it.approvalStatus === 'rejected');
      const nextDepStatus = allApproved ? 'approved' : allPendingOrRejected ? 'rejected' : dep.approvalStatus;

      if (nextDepStatus !== dep.approvalStatus) {
        await tx
          .update(deposits)
          .set({ approvalStatus: nextDepStatus, approvedBy: adminUserId, approvedAt: now })
          .where(eq(deposits.id, dep.id));
      }

      const wasActive = dep.approvalStatus !== 'rejected' && oldItem.approvalStatus !== 'rejected';
      const nowActive = nextDepStatus !== 'rejected' && newStatus !== 'rejected';
      if (wasActive !== nowActive) {
        const sign = nowActive ? 1 : -1;
        await applyCycleDelta(tx, input.groupId, dep.cycleId, [
          {
            memberId: input.memberId,
            stamps: sign * oldItem.stamps,
            deposit: sign * oldItem.amount,
            memberBalance: sign * oldItem.amount,
            cycleBalance: sign * oldItem.amount,
          },
        ]);
      }
    }
  }

  // 2. Loans & Repayments for this member in that week.
  // Reject repayments BEFORE loans so paid loans reopen and getLoanRemainingPrincipals stays exact;
  // approve loans BEFORE repayments so closed status & principal totals settle in order.
  const weekLoanCond = and(
    eq(loans.groupId, input.groupId),
    eq(loans.memberId, input.memberId),
    gte(loans.date, weekStartYMD),
    lte(loans.date, weekEndYMD),
  )!;
  const weekRepCond = and(
    eq(repayments.groupId, input.groupId),
    eq(repayments.memberId, input.memberId),
    gte(repayments.date, weekStartYMD),
    lte(repayments.date, weekEndYMD),
  )!;

  await applyScopedLoansAndRepaymentsApproval(tx, input.groupId, adminUserId, weekLoanCond, weekRepCond, newStatus, now);

  return { ok: true, groupId: input.groupId, weekDate: input.weekDate, memberId: input.memberId, status: newStatus };
}

/**
 * Approves or rejects transactions for all members in a given week.
 */
export async function approveWeekAll(
  tx: Db,
  adminUserId: string,
  input: { groupId: string; weekDate: string; action: 'approve' | 'reject' },
) {
  const newStatus = input.action === 'approve' ? ('approved' as const) : ('rejected' as const);
  const now = new Date();
  const { weekStartYMD, weekEndYMD } = getWeekRangeYMD(input.weekDate);

  // 1. Deposits & deposit items (on reject, only revert pending deposits; keep auto-approved savings intact)
  const deps = await tx
    .select()
    .from(deposits)
    .where(and(eq(deposits.groupId, input.groupId), gte(deposits.date, weekStartYMD), lte(deposits.date, weekEndYMD)));

  for (const dep of deps) {
    if (input.action === 'reject' && dep.approvalStatus === 'approved') continue;
    const oldItems = await tx.select().from(depositItems).where(eq(depositItems.depositId, dep.id));
    await tx
      .update(deposits)
      .set({ approvalStatus: newStatus, approvedBy: adminUserId, approvedAt: now })
      .where(eq(deposits.id, dep.id));

    await tx
      .update(depositItems)
      .set({ approvalStatus: newStatus, approvedBy: adminUserId, approvedAt: now })
      .where(eq(depositItems.depositId, dep.id));

    const nowActive = newStatus !== 'rejected';
    const depDeltas: MemberCycleDelta[] = [];
    for (const it of oldItems) {
      const wasActive = dep.approvalStatus !== 'rejected' && it.approvalStatus !== 'rejected';
      if (wasActive !== nowActive) {
        const sign = nowActive ? 1 : -1;
        depDeltas.push({
          memberId: it.memberId,
          stamps: sign * it.stamps,
          deposit: sign * it.amount,
          memberBalance: sign * it.amount,
          cycleBalance: sign * it.amount,
        });
      }
    }
    if (depDeltas.length > 0) {
      await applyCycleDelta(tx, input.groupId, dep.cycleId, depDeltas);
    }
  }

  // 2. Loans & Repayments in that week (repayments first on reject, loans first on approve)
  const weekLoanCond = and(eq(loans.groupId, input.groupId), gte(loans.date, weekStartYMD), lte(loans.date, weekEndYMD))!;
  const weekRepCond = and(
    eq(repayments.groupId, input.groupId),
    gte(repayments.date, weekStartYMD),
    lte(repayments.date, weekEndYMD),
  )!;

  await applyScopedLoansAndRepaymentsApproval(tx, input.groupId, adminUserId, weekLoanCond, weekRepCond, newStatus, now);

  return { ok: true, groupId: input.groupId, weekDate: input.weekDate, status: newStatus };
}

/**
 * Edits an individual member's weekly figures (deposit stamps, loan, repayment).
 */
export async function editMemberWeekly(
  tx: Db,
  adminUserId: string,
  input: {
    groupId: string;
    weekDate: string;
    memberId: string;
    stamps?: number;
    depositAmount?: number;
    loanDisbursed?: number;
    repayment?: number;
    autoApprove?: boolean;
  },
) {
  const [group] = await tx.select().from(groups).where(eq(groups.id, input.groupId)).limit(1);
  if (!group) throw notFound('SHG Group');

  const now = new Date();
  const { weekStartYMD, weekEndYMD } = getWeekRangeYMD(input.weekDate);

  // 1. Find or create deposit in that week
  const [dep] = await tx
    .select()
    .from(deposits)
    .where(and(eq(deposits.groupId, input.groupId), gte(deposits.date, weekStartYMD), lte(deposits.date, weekEndYMD)))
    .limit(1);

  const deltasByCycle = new Map<string | null, MemberCycleDelta[]>();
  const pushDelta = (cycleId: string | null, d: MemberCycleDelta) => {
    const arr = deltasByCycle.get(cycleId) ?? [];
    arr.push(d);
    deltasByCycle.set(cycleId, arr);
  };

  if (input.stamps !== undefined) {
    const stamps = Math.max(0, Number(input.stamps));
    const amount = input.depositAmount !== undefined ? Number(input.depositAmount) : stamps * group.stampValue;

    if (dep) {
      const [existingItem] = await tx
        .select()
        .from(depositItems)
        .where(and(eq(depositItems.depositId, dep.id), eq(depositItems.memberId, input.memberId)))
        .limit(1);

      const oldStamps = existingItem && dep.approvalStatus !== 'rejected' && existingItem.approvalStatus !== 'rejected' ? existingItem.stamps : 0;
      const oldAmount = existingItem && dep.approvalStatus !== 'rejected' && existingItem.approvalStatus !== 'rejected' ? existingItem.amount : 0;
      let newStatus = existingItem ? (input.autoApprove ? 'approved' : existingItem.approvalStatus) : (input.autoApprove ? 'approved' : 'pending');

      if (existingItem) {
        await tx
          .update(depositItems)
          .set({
            stamps,
            amount,
            approvalStatus: input.autoApprove ? 'approved' : existingItem.approvalStatus,
            approvedBy: input.autoApprove ? adminUserId : existingItem.approvedBy,
            approvedAt: input.autoApprove ? now : existingItem.approvedAt,
          })
          .where(eq(depositItems.id, existingItem.id));
      } else if (stamps > 0) {
        await tx.insert(depositItems).values({
          depositId: dep.id,
          memberId: input.memberId,
          stamps,
          amount,
          approvalStatus: 'approved',
          approvedBy: adminUserId,
          approvedAt: now,
        });
      }

      // Recalculate deposit totals
      const allItems = await tx.select().from(depositItems).where(eq(depositItems.depositId, dep.id));
      const newTotalStamps = allItems.reduce((sum, it) => sum + it.stamps, 0);
      const newTotalAmount = allItems.reduce((sum, it) => sum + it.amount, 0);
      const allApproved = allItems.length > 0 && allItems.every((it) => it.approvalStatus === 'approved');
      const nextDepStatus = allApproved ? 'approved' : dep.approvalStatus;

      await tx
        .update(deposits)
        .set({
          totalStamps: newTotalStamps,
          totalAmount: newTotalAmount,
          approvalStatus: nextDepStatus,
        })
        .where(eq(deposits.id, dep.id));

      const hasNow = Boolean(existingItem || stamps > 0) && nextDepStatus !== 'rejected' && newStatus !== 'rejected';
      const nowStamps = hasNow ? stamps : 0;
      const nowAmount = hasNow ? amount : 0;
      if (nowStamps !== oldStamps || nowAmount !== oldAmount) {
        pushDelta(dep.cycleId, {
          memberId: input.memberId,
          stamps: nowStamps - oldStamps,
          deposit: nowAmount - oldAmount,
          memberBalance: nowAmount - oldAmount,
          cycleBalance: nowAmount - oldAmount,
        });
      }
    }
  }

  // 2. If loan amount is provided, update non-rejected loan in that week
  if (input.loanDisbursed !== undefined) {
    const [loan] = await tx
      .select()
      .from(loans)
      .where(
        and(
          eq(loans.groupId, input.groupId),
          eq(loans.memberId, input.memberId),
          gte(loans.date, weekStartYMD),
          lte(loans.date, weekEndYMD),
          ne(loans.approvalStatus, 'rejected'),
        ),
      )
      .limit(1);

    if (loan) {
      const nextPrincipal = Number(input.loanDisbursed);
      const nextStatus = input.autoApprove ? 'approved' : loan.approvalStatus;
      await tx
        .update(loans)
        .set({
          principalAmount: nextPrincipal,
          approvalStatus: nextStatus,
          updatedAt: now,
        })
        .where(eq(loans.id, loan.id));

      const wasActive = loan.approvalStatus !== 'rejected';
      const nowActive = nextStatus !== 'rejected';
      const oldPrincipal = wasActive ? loan.principalAmount : 0;
      const newPrincipal = nowActive ? nextPrincipal : 0;
      const dPrincipal = newPrincipal - oldPrincipal;
      const dCount = (nowActive ? 1 : 0) - (wasActive ? 1 : 0);
      if (dPrincipal !== 0 || dCount !== 0) {
        pushDelta(loan.cycleId, {
          memberId: loan.memberId,
          numberOfLoans: dCount,
          loan: dPrincipal,
          outstanding: loan.status === 'active' ? dPrincipal : 0,
          cycleBalance: -dPrincipal,
        });
      }
    }
  }

  // 3. If repayment is provided, update non-rejected repayment
  if (input.repayment !== undefined) {
    const [row] = await tx
      .select({ rep: repayments, loanCycleId: loans.cycleId })
      .from(repayments)
      .leftJoin(loans, eq(loans.id, repayments.loanId))
      .where(
        and(
          eq(repayments.groupId, input.groupId),
          eq(repayments.memberId, input.memberId),
          gte(repayments.date, weekStartYMD),
          lte(repayments.date, weekEndYMD),
          ne(repayments.approvalStatus, 'rejected'),
        ),
      )
      .limit(1);

    if (row) {
      const { rep } = row;
      const nextAmount = Math.max(1, Number(input.repayment));
      const [mc] = rep.cycleId
        ? await tx
            .select({ interestOutstanding: memberCycle.interestOutstanding })
            .from(memberCycle)
            .where(and(eq(memberCycle.cycleId, rep.cycleId), eq(memberCycle.memberId, rep.memberId)))
            .limit(1)
            .for('update')
        : [];

      const availableInterest = rep.interestDeducted + Math.max(0, mc?.interestOutstanding ?? 0);
      const nextInt = Math.min(availableInterest, nextAmount);
      const nextPrin = nextAmount - nextInt;
      const nextStatus = input.autoApprove ? 'approved' : rep.approvalStatus;
      await tx
        .update(repayments)
        .set({
          amountPaid: nextAmount,
          interestDeducted: nextInt,
          principalDeducted: nextPrin,
          approvalStatus: nextStatus,
        })
        .where(eq(repayments.id, rep.id));

      const wasActive = rep.approvalStatus !== 'rejected';
      const nowActive = nextStatus !== 'rejected';
      const dPrin = (nowActive ? nextPrin : 0) - (wasActive ? rep.principalDeducted : 0);
      const dInt = (nowActive ? nextInt : 0) - (wasActive ? rep.interestDeducted : 0);
      const dPaid = (nowActive ? nextAmount : 0) - (wasActive ? rep.amountPaid : 0);

      if (dPrin !== 0 || dInt !== 0 || dPaid !== 0) {
        pushDelta(rep.cycleId, {
          memberId: rep.memberId,
          repaymentsPrincipal: dPrin,
          repaymentsInterest: dInt,
          outstanding: -dPrin,
          interestOutstanding: -dInt,
          cycleBalance: dPaid,
        });
      }
    }
  }

  for (const [cid, list] of deltasByCycle.entries()) {
    await applyCycleDelta(tx, input.groupId, cid, list);
  }

  return { ok: true, groupId: input.groupId, weekDate: input.weekDate, memberId: input.memberId };
}
