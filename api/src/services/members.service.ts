import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { cycles, loans, memberCycle, members } from '../db/schema';
import { notFound } from '../lib/errors';

export type MemberRow = typeof members.$inferSelect;
export type MemberCycleRow = typeof memberCycle.$inferSelect;

const formatAcres = (value: string | null): string | null => {
  if (value === null) return null;
  const n = Number(value);
  return `${n.toFixed(1)} ${n === 1 ? 'Acre' : 'Acres'}`;
};

export function serializeMemberCycle(mc?: MemberCycleRow | null) {
  if (!mc) return null;
  const totalOutstanding = Number(mc.totalOutstanding ?? 0);
  const interestOutstanding = Number(mc.interestOutstanding ?? 0);
  return {
    cycleId: mc.cycleId,
    totalDeposit: mc.totalDeposit,
    totalStamps: mc.totalStamps,
    totalNumberOfLoans: mc.totalNumberOfLoans,
    totalLoan: mc.totalLoan,
    totalOutstanding,
    interestOutstanding,
    principalOutstanding: Math.max(0, totalOutstanding - interestOutstanding),
    totalRepaymentsPrincipal: mc.totalRepaymentsPrincipal,
    totalRepaymentsInterest: mc.totalRepaymentsInterest,
    totalRepaid: mc.totalRepaymentsPrincipal + mc.totalRepaymentsInterest,
    currentBalance: mc.currentBalance,
  };
}

/**
 * Member shape. Field names match the PWA's member objects. `agriLand` /
 * `irrigatedLand` keep the PWA's display strings ("1.5 Acres"); the numeric
 * values are exposed as `*Acres`. `idNo` (government ID) is only included on the
 * detail route. `cycleStats` carries the authoritative `member_cycle` totals.
 */
export function serializeMember(
  m: MemberRow,
  opts: { includeIdNo?: boolean; cycleRow?: MemberCycleRow | null } = {},
) {
  return {
    id: m.id,
    hhNo: m.hhNo,
    name: m.name,
    husbandName: m.husbandName,
    ...(opts.includeIdNo ? { idNo: m.idNo } : {}),
    age: m.age,
    caste: m.caste,
    mobileNo: m.mobileNo,
    education: m.education,
    agriLand: formatAcres(m.agriLandAcres),
    irrigatedLand: formatAcres(m.irrigatedLandAcres),
    agriLandAcres: m.agriLandAcres === null ? null : Number(m.agriLandAcres),
    irrigatedLandAcres: m.irrigatedLandAcres === null ? null : Number(m.irrigatedLandAcres),
    goatCount: m.goatCount,
    animalCount: m.animalCount,
    familySize: m.familySize,
    incomeSource: m.incomeSource,
    isActive: m.isActive,
    joinedOn: m.joinedOn,
    cycleStats: serializeMemberCycle(opts.cycleRow),
  };
}

export async function listMembers(db: Db, groupId: string, opts: { includeInactive?: boolean } = {}) {
  const [[currentCycle], rows] = await Promise.all([
    db
      .select({ id: cycles.id })
      .from(cycles)
      .where(and(eq(cycles.groupId, groupId), eq(cycles.isCurrent, true)))
      .limit(1),
    db
      .select()
      .from(members)
      .where(opts.includeInactive ? eq(members.groupId, groupId) : and(eq(members.groupId, groupId), eq(members.isActive, true)))
      .orderBy(asc(members.hhNo)),
  ]);

  const mcRows = currentCycle
    ? await db.select().from(memberCycle).where(eq(memberCycle.cycleId, currentCycle.id))
    : [];
  const mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));

  return rows.map((m) => serializeMember(m, { cycleRow: mcByMember.get(m.id) ?? null }));
}

/** Member profile + `member_cycle` financial overview for the PWA's MemberDetailModal. */
export async function getMemberDetail(db: Db, groupId: string, memberId: string) {
  const [member] = await db
    .select()
    .from(members)
    .where(and(eq(members.groupId, groupId), eq(members.id, memberId)))
    .limit(1);
  if (!member) throw notFound('Member');

  const [[currentCycle], [loanCount]] = await Promise.all([
    db
      .select({ id: cycles.id })
      .from(cycles)
      .where(and(eq(cycles.groupId, groupId), eq(cycles.isCurrent, true)))
      .limit(1),
    db
      .select({
        activeCount: sql<number>`count(*) filter (where ${loans.status} = 'active')::int`,
      })
      .from(loans)
      .where(and(eq(loans.groupId, groupId), eq(loans.memberId, memberId), ne(loans.approvalStatus, 'rejected'))),
  ]);

  let mcRow: MemberCycleRow | null = null;
  if (currentCycle) {
    const [row] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, currentCycle.id), eq(memberCycle.memberId, memberId)))
      .limit(1);
    mcRow = row ?? null;
  }

  return {
    ...serializeMember(member, { includeIdNo: true, cycleRow: mcRow }),
    overview: {
      totalSavings: mcRow?.totalDeposit ?? 0,
      totalStamps: mcRow?.totalStamps ?? 0,
      activeLoanPrincipal: Math.max(0, (mcRow?.totalOutstanding ?? 0) - (mcRow?.interestOutstanding ?? 0)),
      activeLoanCount: loanCount.activeCount,
      totalLoanCount: mcRow?.totalNumberOfLoans ?? 0,
      totalLoan: mcRow?.totalLoan ?? 0,
      totalRepaymentsPrincipal: mcRow?.totalRepaymentsPrincipal ?? 0,
      totalRepaymentsInterest: mcRow?.totalRepaymentsInterest ?? 0,
      totalRepaid: (mcRow?.totalRepaymentsPrincipal ?? 0) + (mcRow?.totalRepaymentsInterest ?? 0),
      currentBalance: mcRow?.currentBalance ?? 0,
    },
  };
}
