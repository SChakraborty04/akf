import { describe, expect, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { cycles, ledgerEntries, memberCycle, repayments } from '../src/db/schema';
import { createTestApp } from './helpers';

describe('User API Business Routes', () => {
  test('GET /v1/group and GET /v1/group/shapes return SHG profile and shape stamps', async () => {
    const { request, token } = await createTestApp();
    const t = await token();

    // Group profile
    const groupRes = await request('/v1/group', { token: t });
    expect(groupRes.status).toBe(200);
    expect(groupRes.json.data.name).toBe('Lakshi Group');
    expect(groupRes.json.data.stampValue).toBe(50);
    expect(groupRes.json.data.monthlyInterestRate).toBe(0.02);
    expect(groupRes.json.data.memberCount).toBe(12);
    expect(groupRes.json.data.cycleNo).toBe(3);

    // Shape stamps
    const shapesRes = await request('/v1/group/shapes', { token: t });
    expect(shapesRes.status).toBe(200);
    expect(shapesRes.json.data.length).toBe(5);
    const sun = shapesRes.json.data.find((s: any) => s.code === 'sun');
    expect(sun).toBeDefined();
    expect(sun.value).toBe(10000);
    expect(sun.repaymentValue).toBe(200); // 2% of 10000
  });

  test('GET /v1/members lists all active members and GET /v1/members/:id returns detailed overview', async () => {
    const { request, token } = await createTestApp();
    const t = await token();

    const listRes = await request('/v1/members', { token: t });
    expect(listRes.status).toBe(200);
    expect(listRes.json.data.length).toBe(12);
    const m1 = listRes.json.data[0];
    expect(m1.hhNo).toBe('HH-101');
    expect(m1.name).toBe('Sunita Devi');
    expect(m1.idNo).toBeUndefined(); // Sensitive ID number hidden in summary list

    // Detail route returns ID number and 3-number financial overview
    const detailRes = await request(`/v1/members/${m1.id}`, { token: t });
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.idNo).toBe('AADH-8821-4091');
    expect(detailRes.json.data.overview).toEqual({
      totalSavings: 0,
      totalStamps: 0,
      activeLoanPrincipal: 0,
      activeLoanCount: 0,
      totalLoanCount: 0,
      totalLoan: 0,
      totalRepaymentsPrincipal: 0,
      totalRepaymentsInterest: 0,
      totalRepaid: 0,
      currentBalance: 0,
    });
  });

  test('POST /v1/deposits records meeting savings and computes member breakdown', async () => {
    const { request, token } = await createTestApp();
    const t = await token();

    const membersRes = await request('/v1/members', { token: t });
    const members = membersRes.json.data;

    const clientId = crypto.randomUUID();
    const depositPayload = {
      date: '2026-02-10',
      note: 'Monthly Member Savings Test',
      clientId,
      items: [
        { memberId: members[0].id, stamps: 5 }, // 5 stamps * 50 = 250
        { memberId: members[1].id, stamps: 4 }, // 4 stamps * 50 = 200
        { memberId: members[2].id, stamps: 0 }, // 0 stamps skipped
      ],
    };

    const createRes = await request('/v1/deposits', {
      method: 'POST',
      token: t,
      json: depositPayload,
    });
    expect(createRes.status).toBe(201);
    expect(createRes.json.success).toBe(true);
    expect(createRes.json.data.totalStamps).toBe(9);
    expect(createRes.json.data.amount).toBe(450);
    expect(createRes.json.data.memberDeposits.length).toBe(2);

    // Idempotency: replaying same clientId returns 200 with idempotentReplay flag
    const replayRes = await request('/v1/deposits', {
      method: 'POST',
      token: t,
      json: depositPayload,
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.json.idempotentReplay).toBe(true);
    expect(replayRes.json.data.id).toBe(createRes.json.data.id);

    // Check member 1 detail now shows savings
    const m1Detail = await request(`/v1/members/${members[0].id}`, { token: t });
    expect(m1Detail.json.data.overview.totalSavings).toBe(250);
  });

  test('POST /v1/loans disburses loan using shape stamps and computes monthly interest schedule', async () => {
    const { request, token } = await createTestApp();
    const t = await token();

    const membersRes = await request('/v1/members', { token: t });
    const m1 = membersRes.json.data[0];

    const clientId = crypto.randomUUID();
    const loanPayload = {
      memberId: m1.id,
      date: '2026-01-15',
      clientId,
      stamps: [{ shape: 'sun' }, { shape: 'sun' }], // 10000 + 10000 = 20000
    };

    const createRes = await request('/v1/loans', {
      method: 'POST',
      token: t,
      json: loanPayload,
    });
    expect(createRes.status).toBe(201);
    expect(createRes.json.data.principalAmount).toBe(20000);
    expect(createRes.json.data.loanNo).toBe(1);
    expect(createRes.json.data.loanRef).toBe('L-0001');
    expect(createRes.json.data.status).toBe('active');
    expect(createRes.json.data.stamps.length).toBe(2);

    // Fetch loan detail with monthly breakdown
    const loanId = createRes.json.data.id;
    const getRes = await request(`/v1/loans/${loanId}?asOf=2026-03-15`, { token: t });
    expect(getRes.status).toBe(200);
    expect(getRes.json.data.details.elapsedMonths).toBe(2); // Jan 15 -> Mar 15 = 2 months
    expect(getRes.json.data.details.totalAccruedInterest).toBe(800); // 20000 * 2% * 2 = 800
    expect(getRes.json.data.monthlyBreakdown.length).toBe(2);
    expect(getRes.json.data.monthlyBreakdown[0].monthlyAccrued).toBe(400);
  });

  test('POST /v1/repayments/preview and POST /v1/repayments fetch from member_cycle, execute waterfall, and update Cash in Box', async () => {
    const { db, request, base, token } = await createTestApp();
    const t = await token();

    const membersRes = await request('/v1/members', { token: t });
    const m1 = membersRes.json.data[0];

    // Create loan of 10000 -> sets mc.total_loan = 10000, mc.total_outstanding = 10000, cycles.current_balance = -10000
    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: t,
      json: {
        memberId: m1.id,
        date: '2026-01-01',
        stamps: [{ shape: 'sun' }], // 10000
      },
    });
    expect(loanRes.status).toBe(201);
    const loanId = loanRes.json.data.id;

    const grpInit = await request('/v1/group', { token: t });
    const cycleId = grpInit.json.data.cycle.id;
    expect(grpInit.json.data.cycle.totalLoan).toBe(10000);
    expect(grpInit.json.data.cycle.totalOutstanding).toBe(10000);
    expect(grpInit.json.data.cycle.currentBalance).toBe(-10000);

    // Simulate DB admin interest calculation: interest_outstanding = 200 added to member_cycle.total_outstanding (10200)
    await db
      .update(memberCycle)
      .set({ interestOutstanding: 200, totalOutstanding: 10200 })
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1.id)));

    // Preview repayment with two 2% shape stamps (circle = 20, 2 circles = 40)
    // Interest = 200, Principal = 10200 - 200 = 10000 -> 40 goes entirely to interest.
    const previewRes = await request('/v1/repayments/preview', {
      method: 'POST',
      token: t,
      json: {
        memberId: m1.id,
        date: '2026-02-01',
        stamps: [{ shape: 'circle' }, { shape: 'circle' }], // 20 + 20 = 40
      },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.data.amountPaid).toBe(40);
    expect(previewRes.json.data.details.interestOutstanding).toBe(200);
    expect(previewRes.json.data.details.principalOutstanding).toBe(10000);
    expect(previewRes.json.data.waterfall.interestDeducted).toBe(40);
    expect(previewRes.json.data.waterfall.principalDeducted).toBe(0);

    // Execute repayment with 2x sun (repayment stamp value: 200 each = 400 total)
    // 200 clears interest_outstanding (200 -> 0), remaining 200 reduces principal (10000 -> 9800)
    const repayRes = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        loanId,
        date: '2026-02-01',
        stamps: [{ shape: 'sun' }, { shape: 'sun' }],
      },
    });
    expect(repayRes.status).toBe(201);
    expect(repayRes.json.data.amountPaid).toBe(400);
    expect(repayRes.json.data.interestDeducted).toBe(200);
    expect(repayRes.json.data.principalDeducted).toBe(200);
    expect(repayRes.json.data.loanRemainingPrincipal).toBe(9800);

    // Verify member_cycle + cycles Cash in Box updated atomically (both interest 200 and principal 200 add to box = -9600)
    const [mcAfter] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1.id)));
    expect(mcAfter.interestOutstanding).toBe(0);
    expect(mcAfter.totalOutstanding).toBe(9800);
    expect(mcAfter.totalRepaymentsInterest).toBe(200);
    expect(mcAfter.totalRepaymentsPrincipal).toBe(200);

    const [cycleAfter] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycleAfter.totalOutstanding).toBe(9800);
    expect(cycleAfter.totalRepaymentsInterest).toBe(200);
    expect(cycleAfter.totalRepaymentsPrincipal).toBe(200);
    expect(cycleAfter.currentBalance).toBe(-9600); // -10000 loan + 400 repayment (int + prin)

    // Verify ledger has records for both loan and repayment
    const ledgerRes = await request('/v1/ledger', { token: t });
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.json.data.length).toBeGreaterThanOrEqual(2);
    expect(ledgerRes.json.totals.credit).toBe(400); // repayment is credit
    expect(ledgerRes.json.totals.debit).toBe(10000); // loan is debit

    // Repayment for a historical/imported member with NO row in loans table (uses memberId directly)
    const m2 = membersRes.json.data[1];
    await db.insert(memberCycle).values({
      groupId: base.groupId,
      cycleId,
      memberId: m2.id,
      totalDeposit: 1000,
      totalStamps: 20,
      totalNumberOfLoans: 1,
      totalLoan: 2000,
      totalOutstanding: 2040,
      interestOutstanding: 40,
      currentBalance: 1000,
    });
    await db
      .update(cycles)
      .set({ totalOutstanding: 9800 + 2000, currentBalance: 5000 })
      .where(eq(cycles.id, cycleId));

    // Attempting overpayment (> 2040) must roll back atomically without inserting any row or altering totals
    const overpayRes = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m2.id,
        date: '2026-02-05',
        stamps: Array.from({ length: 11 }, () => ({ shape: 'sun' })), // 11 * 200 = 2200 > 2040
      },
    });
    expect(overpayRes.status).toBe(422);
    expect(overpayRes.json.error.code).toBe('OVERPAYMENT');
    const repsM2Before = await db.select().from(repayments).where(eq(repayments.memberId, m2.id));
    expect(repsM2Before.length).toBe(0);

    // Valid member-only repayment (1x sun = 200 => 40 interest + 160 principal)
    const m2RepRes = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m2.id,
        date: '2026-02-05',
        stamps: [{ shape: 'sun' }], // 200
      },
    });
    expect(m2RepRes.status).toBe(201);
    expect(m2RepRes.json.data.loanId).toBeNull();
    expect(m2RepRes.json.data.interestDeducted).toBe(40);
    expect(m2RepRes.json.data.principalDeducted).toBe(160);
    expect(m2RepRes.json.data.loanRemainingPrincipal).toBe(1840);

    const [mcM2After] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m2.id)));
    expect(mcM2After.interestOutstanding).toBe(0);
    expect(mcM2After.totalOutstanding).toBe(1840);

    const [cycleFinal] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycleFinal.totalOutstanding).toBe(11800 - 160);
    expect(cycleFinal.currentBalance).toBe(5200); // 5000 + 200 (both 40 interest + 160 principal)

    // Verify mid-transaction DB failure rolls back everything atomically
    await expect(
      db.transaction(async (tx) => {
        const { createRepayment } = await import('../src/services/repayments.service');
        await createRepayment(tx as any, { groupId: base.groupId, userId: base.userId, today: '2026-02-10' }, {
          memberId: m2.id,
          date: '2026-02-06',
          stamps: [{ shape: 'circle' }], // 20
        });
        throw new Error('SIMULATED_TX_FAILURE');
      }),
    ).rejects.toThrow('SIMULATED_TX_FAILURE');

    const [mcM2Unchanged] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m2.id)));
    expect(mcM2Unchanged.totalOutstanding).toBe(1840);
    const ledgerM2 = await db.select().from(ledgerEntries).where(eq(ledgerEntries.memberId, m2.id));
    expect(ledgerM2.length).toBe(1);
  });

  test('Split loan repayment uses shapes for interest and dropdown denominations for principal consistently across cycles and member_cycle', async () => {
    const { db, request, base, token } = await createTestApp();
    const t = await token();

    const membersRes = await request('/v1/members', { token: t });
    const m3 = membersRes.json.data[2];

    const grpInit = await request('/v1/group', { token: t });
    const cycleId = grpInit.json.data.cycle.id;

    // Seed m3 in member_cycle with ₹2,000 principal + ₹40 accrued interest = ₹2,040 total_outstanding
    await db.insert(memberCycle).values({
      groupId: base.groupId,
      cycleId,
      memberId: m3.id,
      totalDeposit: 1500,
      totalStamps: 30,
      totalNumberOfLoans: 1,
      totalLoan: 2000,
      totalOutstanding: 2040,
      interestOutstanding: 40,
      currentBalance: 1500,
    });
    await db
      .update(cycles)
      .set({ totalLoan: 2000, totalOutstanding: 2000, currentBalance: 5000 })
      .where(eq(cycles.id, cycleId));

    // Reject invalid principal denomination (not in 100, 200, 500, 1000, 5000, 10000)
    const badDenom = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-05',
        stamps: [],
        principalAmounts: [300],
      },
    });
    expect(badDenom.status).toBe(422);

    // Reject interest shapes exceeding interest_outstanding (star = 100 > 40)
    const overInt = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-05',
        stamps: [{ shape: 'star' }], // 100 > 40
        principalAmounts: [500],
      },
    });
    expect(overInt.status).toBe(422);
    expect(overInt.json.error.code).toBe('OVERPAYMENT_INTEREST');

    // Reject principal dropdowns exceeding principal_outstanding (5000 > 2000)
    const overPrin = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-05',
        stamps: [{ shape: 'circle' }, { shape: 'circle' }], // 40
        principalAmounts: [5000],
      },
    });
    expect(overPrin.status).toBe(422);
    expect(overPrin.json.error.code).toBe('OVERPAYMENT_PRINCIPAL');

    // Preview valid split repayment: 2x circle (₹40 interest) + [100, 500] (₹600 principal) = ₹640
    const splitPreview = await request('/v1/repayments/preview', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-05',
        stamps: [{ shape: 'circle' }, { shape: 'circle' }],
        principalAmounts: [100, 500],
      },
    });
    expect(splitPreview.status).toBe(200);
    expect(splitPreview.json.data.amountPaid).toBe(640);
    expect(splitPreview.json.data.waterfall.interestDeducted).toBe(40);
    expect(splitPreview.json.data.waterfall.principalDeducted).toBe(600);
    expect(splitPreview.json.data.waterfall.newInterestOutstanding).toBe(0);
    expect(splitPreview.json.data.waterfall.newRemainingPrincipal).toBe(1400);
    expect(splitPreview.json.data.valid).toBe(true);

    // Execute split repayment
    const splitRep = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-05',
        stamps: [{ shape: 'circle' }, { shape: 'circle' }],
        principalAmounts: [100, 500],
      },
    });
    expect(splitRep.status).toBe(201);
    expect(splitRep.json.data.amountPaid).toBe(640);
    expect(splitRep.json.data.interestDeducted).toBe(40);
    expect(splitRep.json.data.principalDeducted).toBe(600);
    expect(splitRep.json.data.stamps.length).toBe(2);
    expect(splitRep.json.data.loanRemainingPrincipal).toBe(1400);

    let [mcAfter] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m3.id)));
    expect(mcAfter.interestOutstanding).toBe(0);
    expect(mcAfter.totalOutstanding).toBe(1400);
    expect(mcAfter.totalRepaymentsInterest).toBe(40);
    expect(mcAfter.totalRepaymentsPrincipal).toBe(600);

    let [cycleAfter] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycleAfter.totalOutstanding).toBe(1400); // 2000 - 600
    expect(cycleAfter.totalRepaymentsInterest).toBe(40);
    expect(cycleAfter.totalRepaymentsPrincipal).toBe(600);
    expect(cycleAfter.currentBalance).toBe(5640); // 5000 + 640

    // Principal-only repayment (0 stamps, [500] principal) when interest_outstanding = 0
    const prinOnlyRep = await request('/v1/repayments', {
      method: 'POST',
      token: t,
      json: {
        memberId: m3.id,
        date: '2026-02-06',
        stamps: [],
        principalAmounts: [500],
      },
    });
    expect(prinOnlyRep.status).toBe(201);
    expect(prinOnlyRep.json.data.amountPaid).toBe(500);
    expect(prinOnlyRep.json.data.interestDeducted).toBe(0);
    expect(prinOnlyRep.json.data.principalDeducted).toBe(500);
    expect(prinOnlyRep.json.data.stamps).toEqual([]);
    expect(prinOnlyRep.json.data.loanRemainingPrincipal).toBe(900);

    [mcAfter] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m3.id)));
    expect(mcAfter.interestOutstanding).toBe(0);
    expect(mcAfter.totalOutstanding).toBe(900);
    expect(mcAfter.totalRepaymentsPrincipal).toBe(1100);

    [cycleAfter] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycleAfter.totalOutstanding).toBe(900);
    expect(cycleAfter.totalRepaymentsPrincipal).toBe(1100);
    expect(cycleAfter.currentBalance).toBe(6140); // 5640 + 500
  });

  test('GET /v1/dashboard and GET /v1/snapshot return summary and full offline dataset', async () => {
    const { request, token } = await createTestApp();
    const t = await token();

    // Dashboard
    const dashRes = await request('/v1/dashboard', { token: t });
    expect(dashRes.status).toBe(200);
    expect(dashRes.json.data.summary).toBeDefined();
    expect(typeof dashRes.json.data.summary.totalSaving).toBe('number');
    expect(typeof dashRes.json.data.summary.avlBalance).toBe('number');
    expect(Array.isArray(dashRes.json.data.recentLedger)).toBe(true);

    // Offline Snapshot
    const snapRes = await request('/v1/snapshot', { token: t });
    expect(snapRes.status).toBe(200);
    const snap = snapRes.json.data;
    expect(snap.groupProfile).toBeDefined();
    expect(snap.loanShapes.length).toBe(5);
    expect(snap.members.length).toBe(12);
    expect(Array.isArray(snap.deposits)).toBe(true);
    expect(Array.isArray(snap.loans)).toBe(true);
    expect(Array.isArray(snap.repayments)).toBe(true);
    expect(Array.isArray(snap.ledger)).toBe(true);
    expect(snap.summary).toBeDefined();
  });

  test('GET /admin/health returns admin api status scaffold', async () => {
    const { request, token } = await createTestApp();
    const t = await token();
    const res = await request('/admin/health', { token: t });
    expect(res.status).toBe(200);
    expect(res.json.data.module).toBe('admin-api');
  });
});
