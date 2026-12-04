import { getWeekInfoForDate } from './dates';

/**
 * Builds MIS-parity weekly SHG accounting and per-member weekly distributions
 * from `DataContext` (`groupProfile.cycle`, `members`, `deposits`, `loans`, `repayments`),
 * anchored to `cycles` and `member_cycle` so imported historical baselines match MIS exactly
 * while continuing to work 100% offline-first.
 */
export function buildShgWeeklyLedger({
  groupProfile = {},
  members = [],
  deposits = [],
  loans = [],
  repayments = [],
} = {}) {
  const cycle = groupProfile?.cycle || null;
  const cycleStart = cycle?.startDate || groupProfile?.cycleStart || null;
  const stampValue = Number(groupProfile?.stampValue ?? 50);

  const sortedMembers = [...(members || [])]
    .filter((m) => m.isActive !== false)
    .sort((a, b) =>
      String(a.hhNo || '').localeCompare(String(b.hhNo || ''), undefined, { numeric: true }),
    );

  const activeDeposits = (deposits || []).filter((d) => d && d.approvalStatus !== 'rejected');
  const activeLoans = (loans || []).filter((l) => l && l.approvalStatus !== 'rejected');
  const activeReps = (repayments || []).filter((r) => r && r.approvalStatus !== 'rejected');

  const loanById = new Map(activeLoans.map((l) => [l.id, l]));

  const allDates = [
    ...activeDeposits.map((d) => d.date),
    ...activeLoans.map((l) => l.date),
    ...activeReps.map((r) => r.date),
  ]
    .filter(Boolean)
    .sort();

  const weekBucketMap = new Map();
  const ensureBucket = (dateStr) => {
    const info = getWeekInfoForDate(dateStr, cycleStart, allDates);
    let bucket = weekBucketMap.get(info.weekKey);
    if (!bucket) {
      bucket = {
        weekInfo: info,
        deposits: [],
        loans: [],
        repayments: [],
      };
      weekBucketMap.set(info.weekKey, bucket);
    }
    return bucket;
  };

  for (const d of activeDeposits) {
    if (d.date) ensureBucket(d.date).deposits.push(d);
  }
  for (const l of activeLoans) {
    if (l.date) ensureBucket(l.date).loans.push(l);
  }
  for (const r of activeReps) {
    if (r.date) ensureBucket(r.date).repayments.push(r);
  }

  const sortedBuckets = Array.from(weekBucketMap.values()).sort((a, b) =>
    a.weekInfo.weekStartYMD.localeCompare(b.weekInfo.weekStartYMD),
  );

  // Sum all live non-rejected transactions to derive pre-live baseline from cycles & member_cycle
  let txGroupDeposit = 0;
  let txGroupLoan = 0;
  let txGroupRepaidTotal = 0;
  let txGroupRepaidPrincipal = 0;
  const txDepByMember = new Map();
  const txLoanByMember = new Map();
  const txRepaidByMember = new Map();

  for (const d of activeDeposits) {
    if (Array.isArray(d.memberDeposits) && d.memberDeposits.length > 0) {
      for (const it of d.memberDeposits) {
        if (it?.approvalStatus === 'rejected') continue;
        const amt = Number(it.amount ?? Number(it.stamps || 0) * stampValue);
        txGroupDeposit += amt;
        if (it.memberId) {
          txDepByMember.set(it.memberId, (txDepByMember.get(it.memberId) ?? 0) + amt);
        }
      }
    } else {
      txGroupDeposit += Number(d.amount ?? d.totalAmount ?? 0);
    }
  }

  for (const l of activeLoans) {
    const amt = Number(l.principalAmount ?? 0);
    txGroupLoan += amt;
    if (l.memberId) {
      txLoanByMember.set(l.memberId, (txLoanByMember.get(l.memberId) ?? 0) + amt);
    }
  }

  for (const r of activeReps) {
    const paid = Number(r.amountPaid ?? 0);
    const prin = Number(r.principalDeducted ?? 0);
    const resolvedMemberId = r.memberId || loanById.get(r.loanId)?.memberId;
    txGroupRepaidTotal += paid;
    txGroupRepaidPrincipal += prin;
    if (resolvedMemberId) {
      txRepaidByMember.set(
        resolvedMemberId,
        (txRepaidByMember.get(resolvedMemberId) ?? 0) + paid,
      );
    }
  }

  let runningBoxAmount = cycle
    ? Number(cycle.currentBalance ?? 0) - (txGroupDeposit + txGroupRepaidTotal - txGroupLoan)
    : 0;
  let runningOutstandingLoan = cycle
    ? Math.max(0, Number(cycle.totalOutstanding ?? 0) - (txGroupLoan - txGroupRepaidPrincipal))
    : 0;

  const memberSavingsBalance = new Map();
  const memberLoanBalance = new Map();

  const memberBaselines = sortedMembers.map((m) => {
    const cs = m.cycleStats;
    const baseSavings = cs ? Number(cs.totalDeposit ?? 0) - (txDepByMember.get(m.id) ?? 0) : 0;
    const baseLoanOut = cs
      ? Number(cs.totalOutstanding ?? 0) -
        ((txLoanByMember.get(m.id) ?? 0) - (txRepaidByMember.get(m.id) ?? 0))
      : 0;
    memberSavingsBalance.set(m.id, Math.max(0, baseSavings));
    memberLoanBalance.set(m.id, Math.max(0, baseLoanOut));
    return {
      memberId: m.id,
      memberName: m.name,
      hhNo: m.hhNo,
      totalDeposit: Number(cs?.totalDeposit ?? 0),
      totalStamps: Number(cs?.totalStamps ?? 0),
      totalLoan: Number(cs?.totalLoan ?? 0),
      totalOutstanding: Number(cs?.totalOutstanding ?? 0),
      interestOutstanding: Number(cs?.interestOutstanding ?? 0),
      repaidTotal:
        Number(cs?.totalRepaymentsPrincipal ?? 0) + Number(cs?.totalRepaymentsInterest ?? 0),
    };
  });

  const weeksChronological = sortedBuckets.map((bucket, idx) => {
    const { weekInfo } = bucket;
    const weekDates = [
      ...bucket.deposits.map((d) => d.date),
      ...bucket.loans.map((l) => l.date),
      ...bucket.repayments.map((r) => r.date),
    ]
      .filter(Boolean)
      .sort();
    const dateStr = bucket.deposits[0]?.date || weekDates[0] || weekInfo.weekStartYMD;
    const weekNumber = Math.max(1, weekInfo.weekNumber ?? 1);
    const weekNo = String(weekNumber).padStart(3, '0');

    const itemByMemberId = new Map();
    for (const d of bucket.deposits) {
      for (const it of d.memberDeposits || []) {
        if (it?.approvalStatus === 'rejected' || !it?.memberId) continue;
        const prev = itemByMemberId.get(it.memberId);
        const st = Number(it.stamps ?? 0);
        const amt = Number(it.amount ?? st * stampValue);
        if (prev) {
          itemByMemberId.set(it.memberId, {
            ...prev,
            stamps: prev.stamps + st,
            amount: prev.amount + amt,
          });
        } else {
          itemByMemberId.set(it.memberId, { ...it, stamps: st, amount: amt });
        }
      }
    }

    const loansByMember = new Map();
    for (const l of bucket.loans) {
      if (!l.memberId) continue;
      const arr = loansByMember.get(l.memberId) ?? [];
      arr.push(l);
      loansByMember.set(l.memberId, arr);
    }

    const repsByMember = new Map();
    for (const r of bucket.repayments) {
      const mId = r.memberId || loanById.get(r.loanId)?.memberId;
      if (!mId) continue;
      const arr = repsByMember.get(mId) ?? [];
      arr.push(r);
      repsByMember.set(mId, arr);
    }

    let weekTotalDeposit = 0;
    let weekTotalStamps = 0;
    let weekLoanDisbursed = 0;
    let weekRepayment = 0;
    let weekPrincipalRepaid = 0;
    let weekInterestRepaid = 0;
    let pendingMembersCount = 0;
    let activeMembersCount = 0;

    const memberDetails = sortedMembers.map((m) => {
      const it = itemByMemberId.get(m.id);
      const memberStamps = it ? Number(it.stamps ?? 0) : 0;
      const memberDeposit = it ? Number(it.amount ?? memberStamps * stampValue) : 0;

      const mLoans = loansByMember.get(m.id) ?? [];
      const mLoanDisbursed = mLoans.reduce((s, l) => s + Number(l.principalAmount ?? 0), 0);

      const mReps = repsByMember.get(m.id) ?? [];
      const mRepayment = mReps.reduce((s, r) => s + Number(r.amountPaid ?? 0), 0);
      const mPrincipalRepaid = mReps.reduce((s, r) => s + Number(r.principalDeducted ?? 0), 0);
      const mInterestRepaid = mReps.reduce((s, r) => s + Number(r.interestDeducted ?? 0), 0);

      const newSavings = (memberSavingsBalance.get(m.id) ?? 0) + memberDeposit;
      memberSavingsBalance.set(m.id, newSavings);

      const newOutstanding = Math.max(
        0,
        (memberLoanBalance.get(m.id) ?? 0) + mLoanDisbursed - mRepayment,
      );
      memberLoanBalance.set(m.id, newOutstanding);

      const hasPending =
        mLoans.some((l) => l.approvalStatus === 'pending') ||
        mReps.some((r) => r.approvalStatus === 'pending');
      if (hasPending) pendingMembersCount += 1;
      if (memberDeposit > 0 || mLoanDisbursed > 0 || mRepayment > 0) {
        activeMembersCount += 1;
      }

      weekTotalDeposit += memberDeposit;
      weekTotalStamps += memberStamps;
      weekLoanDisbursed += mLoanDisbursed;
      weekRepayment += mRepayment;
      weekPrincipalRepaid += mPrincipalRepaid;
      weekInterestRepaid += mInterestRepaid;

      return {
        memberId: m.id,
        memberName: m.name,
        hhNo: m.hhNo,
        weekNo,
        isPreCycle: weekInfo.isPreCycle,
        weekStartYMD: weekInfo.weekStartYMD,
        weekEndYMD: weekInfo.weekEndYMD,
        date: dateStr,
        totalDeposit: memberDeposit,
        noOfStamps: memberStamps,
        loanDisbursed: mLoanDisbursed,
        repayment: mRepayment,
        principalRepaid: mPrincipalRepaid,
        interestRepaid: mInterestRepaid,
        balanceAmount: newSavings,
        outstandingAmount: newOutstanding,
        approvalStatus: hasPending ? 'pending' : 'approved',
      };
    });

    runningBoxAmount += weekTotalDeposit + weekRepayment - weekLoanDisbursed;
    runningOutstandingLoan = Math.max(
      0,
      runningOutstandingLoan + weekLoanDisbursed - weekPrincipalRepaid,
    );

    return {
      weekKey: weekInfo.weekKey,
      weekNo,
      weekNumber: weekInfo.weekNumber,
      isPreCycle: weekInfo.isPreCycle,
      weekStartYMD: weekInfo.weekStartYMD,
      weekEndYMD: weekInfo.weekEndYMD,
      date: dateStr,
      totalDeposit: weekTotalDeposit,
      noOfStamps: weekTotalStamps,
      loanDisbursed: weekLoanDisbursed,
      repayment: weekRepayment,
      principalRepaid: weekPrincipalRepaid,
      interestRepaid: weekInterestRepaid,
      boxAmount: runningBoxAmount,
      outstandingAmount: runningOutstandingLoan,
      activeMembersCount,
      pendingMembersCount,
      totalMembersCount: sortedMembers.length,
      approvalStatus: pendingMembersCount > 0 ? 'pending' : 'approved',
      isCurrentWeek: idx === sortedBuckets.length - 1,
      members: memberDetails,
    };
  });

  const lastWeek = weeksChronological[weeksChronological.length - 1] || null;

  return {
    weeks: [...weeksChronological].reverse(),
    weeksChronological,
    memberBaselines,
    currentBoxAmount: cycle ? Number(cycle.currentBalance ?? 0) : (lastWeek?.boxAmount ?? 0),
    currentOutstandingAmount: cycle
      ? Number(cycle.totalOutstanding ?? 0)
      : (lastWeek?.outstandingAmount ?? 0),
    totalSaving: cycle
      ? Number(cycle.totalDeposit ?? 0)
      : memberBaselines.reduce((s, m) => s + m.totalDeposit, 0),
    totalLoanDisbursed: cycle
      ? Number(cycle.totalLoan ?? 0)
      : memberBaselines.reduce((s, m) => s + m.totalLoan, 0),
    totalRepaid: cycle
      ? Number(cycle.totalRepaymentsPrincipal ?? 0) + Number(cycle.totalRepaymentsInterest ?? 0)
      : memberBaselines.reduce((s, m) => s + m.repaidTotal, 0),
    totalMembers: sortedMembers.length,
  };
}

