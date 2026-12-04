import { and, count, desc, eq, gte, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client';
import { loanShapes, loans, memberCycle, members, repaymentStamps, repayments } from '../db/schema';
import { assertDateAllowed } from '../lib/dates';
import { notFound, unprocessable } from '../lib/errors';
import { repaymentStampValue } from '../lib/interest';
import { offsetOf, pageMeta, type PageQuery } from '../lib/pagination';
import type { WriteCtx } from './deposits.service';
import { assertCycleOpenForPwaEntry, getCurrentCycle, getGroupRow, type CycleRow } from './group.service';
import { insertLedgerEntries } from './ledger.service';
import { applyCycleDelta } from './cycle-totals.service';
import { paidTotalsByLoan, totalsOf } from './loan-queries';

export type RepaymentFilters = { from?: string; to?: string; memberId?: string; loanId?: string };

export const ALLOWED_PRINCIPAL_AMOUNTS = new Set([100, 200, 500, 1000, 5000, 10000]);

export type RepaymentInput = {
  /** Optional audit link to a loan row; debt balances are fetched from `member_cycle`. */
  loanId?: string;
  /** Target borrower; required if `loanId` is omitted. */
  memberId?: string;
  date?: string;
  clientId?: string;
  /** Shape stamps (when `principalAmounts` is provided, stamps are strictly for interest). */
  stamps: { shape: string }[];
  /** Selected principal repayment dropdown amounts (100, 200, 500, 1000, 5000, 10000). */
  principalAmounts?: number[];
};

type StampView = { shape: string; shapeName: string; value: number };

function where(groupId: string, f: RepaymentFilters): SQL {
  const conds: (SQL | undefined)[] = [eq(repayments.groupId, groupId), ne(repayments.approvalStatus, 'rejected')];
  if (f.from) conds.push(gte(repayments.date, f.from));
  if (f.to) conds.push(lte(repayments.date, f.to));
  if (f.memberId) conds.push(eq(repayments.memberId, f.memberId));
  if (f.loanId) conds.push(eq(repayments.loanId, f.loanId));
  return and(...conds)!;
}

export async function loadRepaymentStamps(db: Db, repaymentIds: string[]) {
  const map = new Map<string, StampView[]>();
  if (repaymentIds.length === 0) return map;
  const rows = await db
    .select({
      repaymentId: repaymentStamps.repaymentId,
      shape: loanShapes.code,
      shapeName: loanShapes.name,
      value: repaymentStamps.value,
    })
    .from(repaymentStamps)
    .innerJoin(loanShapes, eq(loanShapes.id, repaymentStamps.shapeId))
    .where(inArray(repaymentStamps.repaymentId, repaymentIds))
    .orderBy(repaymentStamps.position);
  for (const { repaymentId, ...s } of rows) {
    const list = map.get(repaymentId) ?? [];
    list.push(s);
    map.set(repaymentId, list);
  }
  return map;
}

const selectCols = {
  id: repayments.id,
  clientId: repayments.clientId,
  loanId: repayments.loanId,
  loanNo: loans.loanNo,
  loanPrincipal: loans.principalAmount,
  cycleId: repayments.cycleId,
  memberId: repayments.memberId,
  memberName: members.name,
  hhNo: members.hhNo,
  date: repayments.date,
  amountPaid: repayments.amountPaid,
  interestDeducted: repayments.interestDeducted,
  principalDeducted: repayments.principalDeducted,
  approvalStatus: repayments.approvalStatus,
  approvedAt: repayments.approvedAt,
  createdAt: repayments.createdAt,
};

async function hydrate(
  db: Db,
  rows: ({ id: string; loanId: string | null; loanPrincipal: number | null; cycleId: string | null; memberId: string } & Record<string, any>)[],
) {
  const cycleIds = [...new Set(rows.map((r) => r.cycleId).filter((id): id is string => Boolean(id)))];
  const memberIds = [...new Set(rows.map((r) => r.memberId))];
  const [stamps, totals, mcRows] = await Promise.all([
    loadRepaymentStamps(db, rows.map((r) => r.id)),
    paidTotalsByLoan(db, [...new Set(rows.map((r) => r.loanId).filter((id): id is string => Boolean(id)))]),
    cycleIds.length > 0 && memberIds.length > 0
      ? db
          .select({
            cycleId: memberCycle.cycleId,
            memberId: memberCycle.memberId,
            totalOutstanding: memberCycle.totalOutstanding,
            interestOutstanding: memberCycle.interestOutstanding,
          })
          .from(memberCycle)
          .where(and(inArray(memberCycle.cycleId, cycleIds), inArray(memberCycle.memberId, memberIds)))
      : Promise.resolve([]),
  ]);

  const mcMap = new Map(mcRows.map((mc) => [`${mc.cycleId}:${mc.memberId}`, mc]));

  return rows.map(({ loanPrincipal, ...r }) => {
    const mc = r.cycleId ? mcMap.get(`${r.cycleId}:${r.memberId}`) : undefined;
    const mcRemainingPrincipal = mc
      ? Math.max(0, Number(mc.totalOutstanding ?? 0) - Number(mc.interestOutstanding ?? 0))
      : null;
    const fallbackLoanRem =
      r.loanId && loanPrincipal !== null ? Math.max(0, loanPrincipal - totalsOf(totals, r.loanId).principal) : 0;

    return {
      ...r,
      loanRef: r.loanNo ? `L-${String(r.loanNo).padStart(4, '0')}` : undefined,
      stamps: stamps.get(r.id) ?? [],
      // Authoritative remaining principal from member_cycle (fallback to loan if mc row unavailable).
      loanRemainingPrincipal: mcRemainingPrincipal ?? fallbackLoanRem,
    };
  });
}

/** Pass `page` = undefined to return every repayment (offline snapshot). */
export async function listRepayments(db: Db, groupId: string, filters: RepaymentFilters, page?: PageQuery) {
  const w = where(groupId, filters);
  const base = db
    .select(selectCols)
    .from(repayments)
    .leftJoin(loans, eq(loans.id, repayments.loanId))
    .innerJoin(members, eq(members.id, repayments.memberId))
    .where(w)
    .orderBy(desc(repayments.date), desc(repayments.createdAt));

  const [rows, [{ value: total }], [sum]] = await Promise.all([
    page ? base.limit(page.limit).offset(offsetOf(page)) : base,
    db.select({ value: count() }).from(repayments).where(w),
    db
      .select({
        amount: sql<number>`coalesce(sum(${repayments.amountPaid}), 0)::int`,
        interest: sql<number>`coalesce(sum(${repayments.interestDeducted}), 0)::int`,
        principal: sql<number>`coalesce(sum(${repayments.principalDeducted}), 0)::int`,
      })
      .from(repayments)
      .where(w),
  ]);

  return {
    items: await hydrate(db, rows),
    summary: { totalAmount: sum.amount, totalInterest: sum.interest, totalPrincipal: sum.principal },
    meta: page ? pageMeta(page.page, page.limit, total) : { total },
  };
}

export async function getRepayment(db: Db, groupId: string, id: string) {
  const rows = await db
    .select(selectCols)
    .from(repayments)
    .leftJoin(loans, eq(loans.id, repayments.loanId))
    .innerJoin(members, eq(members.id, repayments.memberId))
    .where(and(eq(repayments.groupId, groupId), eq(repayments.id, id)))
    .limit(1);
  if (rows.length === 0) throw notFound('Repayment');
  return (await hydrate(db, rows))[0];
}

export async function findRepaymentByClientId(db: Db, groupId: string, clientId: string) {
  const [row] = await db
    .select({ id: repayments.id })
    .from(repayments)
    .where(and(eq(repayments.groupId, groupId), eq(repayments.clientId, clientId)))
    .limit(1);
  return row ? getRepayment(db, groupId, row.id) : null;
}

type CycleDebtDetails = {
  totalOutstanding: number;
  interestOutstanding: number;
  principalOutstanding: number;
  unpaidAccruedInterest: number;
  remainingPrincipal: number;
  totalDue: number;
  isPaid: boolean;
};

type CycleWaterfall = {
  amountPaid: number;
  interestDeducted: number;
  principalDeducted: number;
  newInterestOutstanding: number;
  newRemainingPrincipal: number;
  newTotalOutstanding: number;
  willBeFullyPaid: boolean;
  interestExcess: number;
  principalExcess: number;
  excess: number;
};

type Prepared = {
  loan: typeof loans.$inferSelect | null;
  cycle: CycleRow;
  group: Awaited<ReturnType<typeof getGroupRow>>;
  memberId: string;
  memberName: string;
  date: string;
  stamps: { shapeId: string; code: string; name: string; value: number }[];
  principalAmounts: number[];
  amount: number;
  details: CycleDebtDetails;
  waterfall: CycleWaterfall;
};

/**
 * Validates a repayment against the member's `member_cycle` balance (using
 * `interest_outstanding` and `total_outstanding - interest_outstanding` for principal)
 * and computes the interest-first waterfall. `loans` is only used optionally as an
 * audit reference when `loanId` is provided.
 * In `commit` mode, locks the `member_cycle` row with `FOR UPDATE`.
 */
async function prepare(db: Db, ctx: WriteCtx, input: RepaymentInput, mode: 'preview' | 'commit'): Promise<Prepared> {
  let loan: typeof loans.$inferSelect | null = null;
  if (input.loanId) {
    const [loanRow] = await db
      .select()
      .from(loans)
      .where(and(eq(loans.groupId, ctx.groupId), eq(loans.id, input.loanId)))
      .limit(1);
    if (!loanRow) throw notFound('Loan');
    if (input.memberId && input.memberId !== loanRow.memberId) {
      throw unprocessable('This loan does not belong to the selected member', 'MEMBER_LOAN_MISMATCH');
    }
    loan = loanRow;
  }

  const resolvedMemberId = input.memberId ?? loan?.memberId;
  if (!resolvedMemberId) {
    throw unprocessable('Select a member for repayment', 'MEMBER_REQUIRED');
  }

  const [member] = await db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(and(eq(members.groupId, ctx.groupId), eq(members.id, resolvedMemberId), eq(members.isActive, true)))
    .limit(1);
  if (!member) {
    throw unprocessable('Unknown or inactive member', 'INVALID_MEMBER', { memberId: resolvedMemberId });
  }

  const cycle = await getCurrentCycle(db, ctx.groupId);
  if (!cycle) {
    throw unprocessable('No active cycle found for this group', 'NO_ACTIVE_CYCLE');
  }

  // Fetch authoritative outstanding balances from `member_cycle` (locked for concurrent writes in commit mode).
  const mcQuery = db
    .select()
    .from(memberCycle)
    .where(and(eq(memberCycle.cycleId, cycle.id), eq(memberCycle.memberId, member.id)))
    .limit(1);
  const [mc] = await (mode === 'commit' ? mcQuery.for('update') : mcQuery);

  const totalOutstanding = Math.max(0, Number(mc?.totalOutstanding ?? 0));
  const interestOutstanding = Math.max(0, Number(mc?.interestOutstanding ?? 0));
  const principalOutstanding = Math.max(0, totalOutstanding - interestOutstanding);
  const totalDue = interestOutstanding + principalOutstanding;

  if (!mc || totalDue <= 0) {
    throw unprocessable('This member has no outstanding loan balance', 'LOAN_ALREADY_PAID');
  }

  const date = input.date ?? ctx.today;
  assertDateAllowed(date, ctx.today);
  if (mode === 'commit') {
    assertCycleOpenForPwaEntry(cycle, ctx.today, date);
  }
  if (loan && date < loan.date) {
    throw unprocessable('Repayment date cannot be before the loan date', 'DATE_BEFORE_LOAN', { loanDate: loan.date });
  }

  const group = await getGroupRow(db, ctx.groupId);
  const codes = [...new Set(input.stamps.map((s) => s.shape))];
  const shapeRows = codes.length
    ? await db
        .select()
        .from(loanShapes)
        .where(and(eq(loanShapes.groupId, ctx.groupId), eq(loanShapes.isActive, true), inArray(loanShapes.code, codes)))
    : [];
  const byCode = new Map(shapeRows.map((s) => [s.code, s]));
  const missing = codes.filter((c) => !byCode.has(c));
  if (missing.length > 0) throw unprocessable('Unknown shape', 'INVALID_SHAPE', { shapes: missing });

  const stamps = input.stamps.map((s) => {
    const shape = byCode.get(s.shape)!;
    return {
      shapeId: shape.id,
      code: shape.code,
      name: shape.name,
      value: repaymentStampValue(shape.value, group.repaymentStampRate),
    };
  });
  const stampAmount = stamps.reduce((sum, s) => sum + s.value, 0);

  const hasExplicitPrincipal = input.principalAmounts !== undefined;
  const principalAmounts = (input.principalAmounts ?? []).map((v) => Number(v));
  const invalidPrincipal = principalAmounts.filter((v) => !ALLOWED_PRINCIPAL_AMOUNTS.has(v));
  if (invalidPrincipal.length > 0) {
    throw unprocessable('Invalid principal repayment denomination', 'INVALID_PRINCIPAL_DENOMINATION', {
      invalidValues: invalidPrincipal,
      allowedValues: [...ALLOWED_PRINCIPAL_AMOUNTS],
    });
  }
  const explicitPrincipalAmount = principalAmounts.reduce((sum, v) => sum + v, 0);

  let amount = 0;
  let interestDeducted = 0;
  let principalDeducted = 0;
  let interestExcess = 0;
  let principalExcess = 0;
  let excess = 0;

  if (hasExplicitPrincipal) {
    // Split mode: shape stamps pay `interest_outstanding`, dropdown amounts pay `principal_outstanding`.
    amount = stampAmount + explicitPrincipalAmount;
    interestDeducted = Math.min(stampAmount, interestOutstanding);
    principalDeducted = Math.min(principalOutstanding, explicitPrincipalAmount);
    interestExcess = Math.max(0, stampAmount - interestOutstanding);
    principalExcess = Math.max(0, explicitPrincipalAmount - principalOutstanding);
    excess = interestExcess + principalExcess;
  } else {
    // Legacy shape-only mode: interest first, remainder to principal.
    amount = stampAmount;
    interestDeducted = Math.min(amount, interestOutstanding);
    const remainingAfterInterest = Math.max(0, amount - interestDeducted);
    principalDeducted = Math.min(principalOutstanding, remainingAfterInterest);
    excess = Math.max(0, amount - totalDue);
  }

  const newInterestOutstanding = Math.max(0, interestOutstanding - interestDeducted);
  const newRemainingPrincipal = Math.max(0, principalOutstanding - principalDeducted);
  const newTotalOutstanding = newInterestOutstanding + newRemainingPrincipal;

  return {
    loan,
    cycle,
    group,
    memberId: member.id,
    memberName: member.name,
    date,
    stamps,
    principalAmounts,
    amount,
    details: {
      totalOutstanding,
      interestOutstanding,
      principalOutstanding,
      unpaidAccruedInterest: interestOutstanding,
      remainingPrincipal: principalOutstanding,
      totalDue,
      isPaid: totalDue <= 0,
    },
    waterfall: {
      amountPaid: amount,
      interestDeducted,
      principalDeducted,
      newInterestOutstanding,
      newRemainingPrincipal,
      newTotalOutstanding,
      willBeFullyPaid: excess === 0 && newTotalOutstanding <= 0,
      interestExcess,
      principalExcess,
      excess,
    },
  };
}

/** Read-only "what would happen" for the repayment modal (interest_outstanding, remaining principal, split). */
export async function previewRepayment(db: Db, ctx: WriteCtx, input: RepaymentInput) {
  const p = await prepare(db, ctx, input, 'preview');
  return {
    loanId: p.loan?.id ?? null,
    loanNo: p.loan?.loanNo ?? null,
    memberId: p.memberId,
    memberName: p.memberName,
    date: p.date,
    stamps: p.stamps.map((s) => ({ shape: s.code, shapeName: s.name, value: s.value })),
    principalAmounts: p.principalAmounts,
    amountPaid: p.amount,
    details: p.details,
    waterfall: p.waterfall,
    /** Highest amount accepted right now; anything above is rejected with OVERPAYMENT. */
    maxPayable: p.details.totalDue,
    valid: p.amount > 0 && p.waterfall.excess === 0,
  };
}

/**
 * Record a repayment atomically: fetches balances from `member_cycle`, clears
 * `interest_outstanding` (via shape stamps) and `principal_outstanding` (`total_outstanding - interest_outstanding`),
 * writes audit rows (`repayments`, `repayment_stamps`, `ledger_entries`), and updates
 * `member_cycle` and `cycles` (adding both interest and principal to Cash in Box).
 * Idempotent per `clientId`. Run inside a single database transaction.
 */
export async function createRepayment(tx: Db, ctx: WriteCtx, input: RepaymentInput) {
  if (input.clientId) {
    const existing = await findRepaymentByClientId(tx, ctx.groupId, input.clientId);
    if (existing) return { repayment: existing, created: false };
  }

  const p = await prepare(tx, ctx, input, 'commit');
  if (p.amount <= 0 || (p.stamps.length === 0 && p.principalAmounts.length === 0)) {
    throw unprocessable('Add at least one interest stamp or principal repayment entry', 'NO_STAMPS');
  }
  if (p.waterfall.interestExcess > 0) {
    throw unprocessable('Interest payment exceeds interest outstanding for this member', 'OVERPAYMENT_INTEREST', {
      interestPaid: p.stamps.reduce((s, st) => s + st.value, 0),
      interestOutstanding: p.details.interestOutstanding,
      excess: p.waterfall.interestExcess,
    });
  }
  if (p.waterfall.principalExcess > 0) {
    throw unprocessable('Principal payment exceeds principal outstanding for this member', 'OVERPAYMENT_PRINCIPAL', {
      principalPaid: p.principalAmounts.reduce((s, v) => s + v, 0),
      principalOutstanding: p.details.principalOutstanding,
      excess: p.waterfall.principalExcess,
    });
  }
  if (p.waterfall.excess > 0) {
    throw unprocessable('Payment exceeds the outstanding balance for this member', 'OVERPAYMENT', {
      amountPaid: p.amount,
      maxPayable: p.details.totalDue,
      unpaidInterest: p.details.unpaidAccruedInterest,
      remainingPrincipal: p.details.remainingPrincipal,
    });
  }

  const [repayment] = await tx
    .insert(repayments)
    .values({
      groupId: ctx.groupId,
      loanId: p.loan?.id ?? null,
      memberId: p.memberId,
      cycleId: p.cycle.id,
      clientId: input.clientId ?? null,
      date: p.date,
      amountPaid: p.amount,
      interestDeducted: p.waterfall.interestDeducted,
      principalDeducted: p.waterfall.principalDeducted,
      approvalStatus: p.group.approvalRequired ? 'pending' : 'approved',
      createdBy: ctx.userId,
    })
    .returning();

  if (p.stamps.length > 0) {
    await tx
      .insert(repaymentStamps)
      .values(p.stamps.map((s, i) => ({ repaymentId: repayment.id, shapeId: s.shapeId, value: s.value, position: i })));
  }

  // Audit status update on `loans` table when member's balance is cleared or linked loan reaches 0
  if (p.waterfall.willBeFullyPaid) {
    await tx
      .update(loans)
      .set({ status: 'paid', closedOn: p.date })
      .where(
        and(
          eq(loans.groupId, ctx.groupId),
          eq(loans.memberId, p.memberId),
          eq(loans.cycleId, p.cycle.id),
          eq(loans.status, 'active'),
        ),
      );
  } else if (p.loan && p.loan.status === 'active') {
    const totals = totalsOf(await paidTotalsByLoan(tx, [p.loan.id]), p.loan.id);
    if (p.loan.principalAmount - totals.principal <= 0) {
      await tx.update(loans).set({ status: 'paid', closedOn: p.date }).where(eq(loans.id, p.loan.id));
    }
  }

  await insertLedgerEntries(tx, [
    {
      groupId: ctx.groupId,
      type: 'repayment',
      amount: p.amount,
      date: p.date,
      memberId: p.memberId,
      loanId: p.loan?.id ?? null,
      repaymentId: repayment.id,
      description: `Loan Repayment - ${p.memberName} (Int: ₹${p.waterfall.interestDeducted}, Prin: ₹${p.waterfall.principalDeducted})`,
    },
  ]);

  // Atomically update `member_cycle` and `cycles`:
  // - `member_cycle.interest_outstanding` reduced by interestDeducted
  // - `member_cycle.total_outstanding` reduced by (interestDeducted + principalDeducted) = amountPaid
  // - `cycles.total_outstanding` (group principal outstanding) reduced by principalDeducted
  // - `cycles.current_balance` (Cash in Box) increased by amountPaid (both interest + principal paid)
  await applyCycleDelta(tx, ctx.groupId, p.cycle.id, [
    {
      memberId: p.memberId,
      repaymentsPrincipal: p.waterfall.principalDeducted,
      repaymentsInterest: p.waterfall.interestDeducted,
      outstanding: -p.waterfall.principalDeducted,
      interestOutstanding: -p.waterfall.interestDeducted,
      cycleBalance: p.amount,
    },
  ]);

  return { repayment: await getRepayment(tx, ctx.groupId, repayment.id), created: true };
}
