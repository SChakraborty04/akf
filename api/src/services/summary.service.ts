import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { cycles, groups, loanShapes, loans, memberCycle, members } from '../db/schema';
import { getWeekRangeYMD } from '../lib/dates';
import { notFound } from '../lib/errors';
import { calculateLoanDetails, repaymentStampValue } from '../lib/interest';
import { listDeposits } from './deposits.service';
import { serializeCycle, serializeShape } from './group.service';
import { listLedger } from './ledger.service';
import { paidTotalsByLoan, totalsOf } from './loan-queries';
import { listLoans } from './loans.service';
import { serializeMember } from './members.service';
import { listRepayments } from './repayments.service';

function buildSummaryFromCycle(
  cycle: typeof cycles.$inferSelect | undefined,
  interestReceivable: number,
  activeLoanCount: number,
  today: string,
) {
  const totalSaving = cycle?.totalDeposit ?? 0;
  const totalStamps = cycle?.totalStamps ?? 0;
  const totalLoansDisbursed = cycle?.totalLoan ?? 0;
  const outstandingPrincipal = cycle?.totalOutstanding ?? 0;
  const totalRepaymentsPrincipal = cycle?.totalRepaymentsPrincipal ?? 0;
  const totalRepaymentsInterest = cycle?.totalRepaymentsInterest ?? 0;
  const totalRepayments = totalRepaymentsPrincipal + totalRepaymentsInterest;
  const avlBalance = cycle?.currentBalance ?? 0;
  const totalNumberOfLoans = cycle?.totalNumberOfLoans ?? 0;

  return {
    asOf: today,
    totalSaving,
    totalStamps,
    totalLoan: outstandingPrincipal,
    avlBalance,
    interestReceivable,
    totalRepayments,
    totalRepaymentsPrincipal,
    totalRepaymentsInterest,
    totalLoansDisbursed,
    outstandingPrincipal,
    totalNumberOfLoans,
    activeLoanCount: activeLoanCount || totalNumberOfLoans,
  };
}

/**
 * Dashboard 4-quadrant summary (PWA: calculateDashboardSummary),
 * sourced directly from the active `cycles` row plus live accrued interest.
 */
export async function getDashboardSummary(db: Db, groupId: string, today: string) {
  const [[cycle], activeLoans] = await Promise.all([
    db
      .select()
      .from(cycles)
      .where(and(eq(cycles.groupId, groupId), eq(cycles.isCurrent, true)))
      .limit(1),
    db
      .select({
        id: loans.id,
        principalAmount: loans.principalAmount,
        monthlyInterestRate: loans.monthlyInterestRate,
        date: loans.date,
      })
      .from(loans)
      .where(and(eq(loans.groupId, groupId), eq(loans.status, 'active'))),
  ]);

  const totals = await paidTotalsByLoan(db, activeLoans.map((l) => l.id));
  let interestReceivable = 0;
  for (const loan of activeLoans) {
    const d = calculateLoanDetails(loan, totalsOf(totals, loan.id), today);
    interestReceivable += d.unpaidAccruedInterest;
  }

  return buildSummaryFromCycle(cycle, interestReceivable, activeLoans.length, today);
}

/**
 * Everything the PWA keeps in its local DataContext, in one response, for
 * first load / full resync of the offline store. Optimized to avoid redundant
 * queries for `groups`, `cycles`, and `loans`.
 */
export async function getSnapshot(db: Db, groupId: string, today: string) {
  const [groupRows, cycleRows, shapeRows, memberRows, depositData, loanData, repaymentData, ledgerData] =
    await Promise.all([
      db.select().from(groups).where(eq(groups.id, groupId)).limit(1),
      db.select().from(cycles).where(eq(cycles.groupId, groupId)).orderBy(desc(cycles.cycleNo)),
      db
        .select()
        .from(loanShapes)
        .where(and(eq(loanShapes.groupId, groupId), eq(loanShapes.isActive, true)))
        .orderBy(asc(loanShapes.sortOrder), asc(loanShapes.value)),
      db
        .select()
        .from(members)
        .where(and(eq(members.groupId, groupId), eq(members.isActive, true)))
        .orderBy(asc(members.hhNo)),
      listDeposits(db, groupId, {}),
      listLoans(db, groupId, {}, today),
      listRepayments(db, groupId, {}),
      listLedger(db, groupId, {}),
    ]);

  const group = groupRows[0];
  if (!group) throw notFound('Group');

  const currentCycle = cycleRows.find((c) => c.isCurrent) ?? cycleRows[0] ?? null;

  const mcRows = currentCycle
    ? await db.select().from(memberCycle).where(eq(memberCycle.cycleId, currentCycle.id))
    : [];
  const mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));

  const rate = Number(group.repaymentStampRate);
  const serializedShapes = shapeRows.map((s) => serializeShape(s, repaymentStampValue(s.value, rate)));
  const serializedMembers = memberRows.map((m) => serializeMember(m, { cycleRow: mcByMember.get(m.id) ?? null }));

  const activeLoans = loanData.items.filter((l) => l.status === 'active');
  const interestReceivable = activeLoans.reduce(
    (sum, l) => sum + (l.details?.unpaidAccruedInterest ?? 0),
    0,
  );

  return {
    serverTime: new Date().toISOString(),
    today,
    groupProfile: {
      id: group.id,
      name: group.name,
      hindiName: group.hindiName,
      address: group.address,
      state: group.state,
      district: group.district,
      block: group.block,
      panchayat: group.panchayat,
      village: group.village,
      tola: group.tola,
      memberCount: memberRows.length,
      stampValue: group.stampValue,
      maxStampsPerMember: group.maxStampsPerMember,
      monthlyInterestRate: Number(group.monthlyInterestRate),
      repaymentStampRate: Number(group.repaymentStampRate),
      meetingDay: group.meetingDay,
      cycleNo: currentCycle?.cycleNo ?? null,
      cycleStart: currentCycle?.startDate ?? null,
      cycleEnd: currentCycle?.endDate ?? null,
      cycleWeek: currentCycle?.durationWeeks ?? null,
      cycle: serializeCycle(
        currentCycle,
        today,
        (() => {
          const endWeek = currentCycle?.endDate ? getWeekRangeYMD(currentCycle.endDate) : null;
          return Boolean(
            endWeek &&
              depositData.items.some(
                (d) =>
                  d.approvalStatus !== 'rejected' &&
                  d.date >= endWeek.weekStartYMD &&
                  d.date <= endWeek.weekEndYMD,
              ),
          );
        })(),
      ),
    },
    loanShapes: serializedShapes,
    members: serializedMembers,
    deposits: depositData.items,
    loans: loanData.items,
    repayments: repaymentData.items,
    ledger: ledgerData.items,
    summary: buildSummaryFromCycle(currentCycle ?? undefined, interestReceivable, activeLoans.length, today),
  };
}
