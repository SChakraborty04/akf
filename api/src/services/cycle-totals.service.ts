import { and, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { cycles, loans, memberCycle, members, repayments } from '../db/schema';
import { notFound } from '../lib/errors';

export type MemberCycleDelta = {
  memberId: string;
  deposit?: number;
  stamps?: number;
  numberOfLoans?: number;
  loan?: number;
  /** Principal outstanding delta applied to both `cycles.total_outstanding` and `member_cycle.total_outstanding`. */
  outstanding?: number;
  /** Accrued interest outstanding delta applied to `member_cycle.interest_outstanding` and `member_cycle.total_outstanding` (not `cycles.total_outstanding`). */
  interestOutstanding?: number;
  repaymentsPrincipal?: number;
  repaymentsInterest?: number;
  /** Change to `member_cycle.current_balance`. */
  memberBalance?: number;
  /** Change to `cycles.current_balance`. */
  cycleBalance?: number;
};

export async function resolveTargetCycleId(tx: Db, groupId: string, cycleId?: string | null) {
  if (cycleId) return cycleId;
  const [current] = await tx
    .select({ id: cycles.id })
    .from(cycles)
    .where(and(eq(cycles.groupId, groupId), eq(cycles.isCurrent, true)))
    .limit(1);
  if (current?.id) return current.id;
  const [latest] = await tx
    .select({ id: cycles.id })
    .from(cycles)
    .where(eq(cycles.groupId, groupId))
    .orderBy(desc(cycles.cycleNo))
    .limit(1);
  return latest?.id ?? null;
}

/**
 * Ensures every active member in `groupId` has a row in `member_cycle` for the
 * target cycle(s), inserting 0-initialized rows on conflict do nothing so
 * existing historical baselines and accumulated totals are preserved.
 */
export async function ensureMemberCycleRows(tx: Db, groupId: string, cycleId?: string | null) {
  const targetCycleIds = cycleId
    ? [cycleId]
    : (await tx.select({ id: cycles.id }).from(cycles).where(eq(cycles.groupId, groupId))).map((c) => c.id);

  if (targetCycleIds.length === 0) return;

  const groupMembers = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.groupId, groupId), eq(members.isActive, true)));

  if (groupMembers.length === 0) return;

  const now = new Date();
  const rows = targetCycleIds.flatMap((cid) =>
    groupMembers.map((m) => ({
      groupId,
      cycleId: cid,
      memberId: m.id,
      totalDeposit: 0,
      totalStamps: 0,
      totalNumberOfLoans: 0,
      totalLoan: 0,
      totalOutstanding: 0,
      interestOutstanding: 0,
      totalRepaymentsPrincipal: 0,
      totalRepaymentsInterest: 0,
      currentBalance: 0,
      updatedAt: now,
    })),
  );

  await tx
    .insert(memberCycle)
    .values(rows)
    .onConflictDoNothing({ target: [memberCycle.cycleId, memberCycle.memberId] });
}

/**
 * Atomically applies incremental deltas to both `cycles` and `member_cycle` inside
 * the active DB transaction, preserving any imported historical baselines.
 */
export async function applyCycleDelta(
  tx: Db,
  groupId: string,
  cycleId: string | null | undefined,
  deltas: MemberCycleDelta[],
) {
  if (deltas.length === 0) return null;
  const targetCycleId = await resolveTargetCycleId(tx, groupId, cycleId);
  if (!targetCycleId) {
    throw notFound('Cycle');
  }

  // Coalesce multiple entries for the same member
  const byMember = new Map<string, Required<MemberCycleDelta>>();
  let sumDeposit = 0;
  let sumStamps = 0;
  let sumNumLoans = 0;
  let sumLoan = 0;
  let sumOutstanding = 0;
  let sumRepPrincipal = 0;
  let sumRepInterest = 0;
  let sumCycleBalance = 0;

  for (const d of deltas) {
    const dep = d.deposit ?? 0;
    const st = d.stamps ?? 0;
    const nl = d.numberOfLoans ?? 0;
    const ln = d.loan ?? 0;
    const out = d.outstanding ?? 0;
    const intOut = d.interestOutstanding ?? 0;
    const rp = d.repaymentsPrincipal ?? 0;
    const ri = d.repaymentsInterest ?? 0;
    const mb = d.memberBalance ?? 0;
    const cb = d.cycleBalance ?? 0;

    sumDeposit += dep;
    sumStamps += st;
    sumNumLoans += nl;
    sumLoan += ln;
    sumOutstanding += out;
    sumRepPrincipal += rp;
    sumRepInterest += ri;
    sumCycleBalance += cb;

    const prev = byMember.get(d.memberId);
    if (prev) {
      prev.deposit += dep;
      prev.stamps += st;
      prev.numberOfLoans += nl;
      prev.loan += ln;
      prev.outstanding += out;
      prev.interestOutstanding += intOut;
      prev.repaymentsPrincipal += rp;
      prev.repaymentsInterest += ri;
      prev.memberBalance += mb;
      prev.cycleBalance += cb;
    } else {
      byMember.set(d.memberId, {
        memberId: d.memberId,
        deposit: dep,
        stamps: st,
        numberOfLoans: nl,
        loan: ln,
        outstanding: out,
        interestOutstanding: intOut,
        repaymentsPrincipal: rp,
        repaymentsInterest: ri,
        memberBalance: mb,
        cycleBalance: cb,
      });
    }
  }

  const hasCycleChange =
    sumDeposit !== 0 ||
    sumStamps !== 0 ||
    sumNumLoans !== 0 ||
    sumLoan !== 0 ||
    sumOutstanding !== 0 ||
    sumRepPrincipal !== 0 ||
    sumRepInterest !== 0 ||
    sumCycleBalance !== 0;

  let updatedCycle: typeof cycles.$inferSelect | undefined;
  if (hasCycleChange) {
    const [row] = await tx
      .update(cycles)
      .set({
        totalDeposit: sql`${cycles.totalDeposit} + ${sumDeposit}`,
        totalStamps: sql`${cycles.totalStamps} + ${sumStamps}`,
        totalNumberOfLoans: sql`${cycles.totalNumberOfLoans} + ${sumNumLoans}`,
        totalLoan: sql`${cycles.totalLoan} + ${sumLoan}`,
        totalOutstanding: sql`greatest(0, ${cycles.totalOutstanding} + ${sumOutstanding})`,
        totalRepaymentsPrincipal: sql`${cycles.totalRepaymentsPrincipal} + ${sumRepPrincipal}`,
        totalRepaymentsInterest: sql`${cycles.totalRepaymentsInterest} + ${sumRepInterest}`,
        currentBalance: sql`${cycles.currentBalance} + ${sumCycleBalance}`,
      })
      .where(eq(cycles.id, targetCycleId))
      .returning();
    if (!row) throw notFound('Cycle');
    updatedCycle = row;
  }

  const now = new Date();
  const memberValues = Array.from(byMember.values())
    .filter(
      (m) =>
        m.deposit !== 0 ||
        m.stamps !== 0 ||
        m.numberOfLoans !== 0 ||
        m.loan !== 0 ||
        m.outstanding !== 0 ||
        m.interestOutstanding !== 0 ||
        m.repaymentsPrincipal !== 0 ||
        m.repaymentsInterest !== 0 ||
        m.memberBalance !== 0,
    )
    .map((m) => ({
      groupId,
      cycleId: targetCycleId,
      memberId: m.memberId,
      totalDeposit: m.deposit,
      totalStamps: m.stamps,
      totalNumberOfLoans: m.numberOfLoans,
      totalLoan: m.loan,
      totalOutstanding: m.outstanding + m.interestOutstanding,
      interestOutstanding: m.interestOutstanding,
      totalRepaymentsPrincipal: m.repaymentsPrincipal,
      totalRepaymentsInterest: m.repaymentsInterest,
      currentBalance: m.memberBalance,
      updatedAt: now,
    }));

  if (memberValues.length > 0) {
    await tx
      .insert(memberCycle)
      .values(memberValues)
      .onConflictDoUpdate({
        target: [memberCycle.cycleId, memberCycle.memberId],
        set: {
          totalDeposit: sql`${memberCycle.totalDeposit} + excluded.total_deposit`,
          totalStamps: sql`${memberCycle.totalStamps} + excluded.total_stamps`,
          totalNumberOfLoans: sql`${memberCycle.totalNumberOfLoans} + excluded.total_number_of_loans`,
          totalLoan: sql`${memberCycle.totalLoan} + excluded.total_loan`,
          totalOutstanding: sql`greatest(0, ${memberCycle.totalOutstanding} + excluded.total_outstanding)`,
          interestOutstanding: sql`greatest(0, coalesce(${memberCycle.interestOutstanding}, 0) + excluded.interest_outstanding)`,
          totalRepaymentsPrincipal: sql`${memberCycle.totalRepaymentsPrincipal} + excluded.total_repayments_principal`,
          totalRepaymentsInterest: sql`${memberCycle.totalRepaymentsInterest} + excluded.total_repayments_interest`,
          currentBalance: sql`${memberCycle.currentBalance} + excluded.current_balance`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  }

  return updatedCycle ?? null;
}

/**
 * Helper to compute the current remaining principal on a set of loans so
 * rejecting/un-rejecting a loan adjusts `totalOutstanding` accurately.
 */
export async function getLoanRemainingPrincipals(
  tx: Db,
  loanRows: { id: string; principalAmount: number; status: string }[],
) {
  const outMap = new Map<string, number>();
  const activeIds = loanRows.filter((l) => l.status === 'active').map((l) => l.id);
  const paidByLoan = new Map<string, number>();

  if (activeIds.length > 0) {
    const paidRows = await tx
      .select({
        loanId: repayments.loanId,
        principalPaid: sql<number>`coalesce(sum(${repayments.principalDeducted}), 0)::int`,
      })
      .from(repayments)
      .where(and(isNotNull(repayments.loanId), inArray(repayments.loanId, activeIds), ne(repayments.approvalStatus, 'rejected')))
      .groupBy(repayments.loanId);
    for (const r of paidRows) {
      if (r.loanId) paidByLoan.set(r.loanId, Number(r.principalPaid));
    }
  }

  for (const l of loanRows) {
    outMap.set(l.id, l.status === 'active' ? Math.max(0, l.principalAmount - (paidByLoan.get(l.id) ?? 0)) : 0);
  }
  return outMap;
}
