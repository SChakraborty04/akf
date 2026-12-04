import { describe, expect, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { cycles, loans, memberCycle } from '../src/db/schema';
import { addDays, getMondayOfWeekYMD, todayInTimezone } from '../src/lib/dates';
import { createTestApp, PASSWORD } from './helpers';

describe('Admin MIS API Routes', () => {
  test('POST /admin/auth/login authenticates admin and returns token', async () => {
    const { request } = await createTestApp();
    const res = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });

    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.data.user.username).toBe('admin');
    expect(res.json.data.user.role).toBe('super_admin');
    expect(typeof res.json.data.accessToken).toBe('string');
  });

  test('GET /admin/dashboard returns high-level KPI aggregations', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const res = await request('/admin/dashboard', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.data.kpis).toBeDefined();
    expect(res.json.data.kpis.totalGroups).toBeGreaterThanOrEqual(1);
    expect(res.json.data.kpis.totalMembers).toBeGreaterThanOrEqual(12);
    expect(res.json.data.districtDistribution).toBeDefined();
  });

  test('GET /admin/locations returns cascading location hierarchy', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const res = await request('/admin/locations', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.data.states).toContain('Bihar');
    expect(res.json.data.districts).toContain('Patna');
    expect(res.json.data.blocks).toContain('Phulwari Sharif');
    expect(res.json.data.panchayats).toContain('Rampur');
    expect(res.json.data.hierarchy.Bihar.Patna['Phulwari Sharif']).toContain('Rampur');
  });

  test('GET /admin/groups filters SHGs by State / District / Block / Panchayat', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // Filter by district Patna
    const resPatna = await request('/admin/groups?state=Bihar&district=Patna', { token: adminToken });
    expect(resPatna.status).toBe(200);
    expect(resPatna.json.data.length).toBeGreaterThanOrEqual(1);
    expect(resPatna.json.data[0].district).toBe('Patna');

    // Filter by Block Danapur
    const resDanapur = await request('/admin/groups?block=Danapur', { token: adminToken });
    expect(resDanapur.status).toBe(200);
    expect(resDanapur.json.data.length).toBe(1);
    expect(resDanapur.json.data[0].name).toBe('Pragati Mahila Mandal');
  });

  test('POST /admin/master/shg creates a new SHG with username and password', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const newShgPayload = {
      name: 'Kalyani SHG',
      hindiName: 'कल्याणी समूह',
      address: 'Ward 2, Maner, Patna',
      state: 'Bihar',
      district: 'Patna',
      block: 'Maner',
      panchayat: 'Haldichhapra',
      village: 'Haldichhapra',
      stampValue: 50,
      maxStampsPerMember: 5,
      maxLoanAmount: 60000,
      approvalRequired: true,
      operatorUsername: 'kalyanioperator',
      operatorPassword: 'kalyanipassword123',
      operatorFullName: 'Kalyani Operator',
    };

    const res = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: newShgPayload,
    });

    expect(res.status).toBe(201);
    expect(res.json.data.group.name).toBe('Kalyani SHG');
    expect(res.json.data.group.block).toBe('Maner');
    expect(res.json.data.operator.username).toBe('kalyanioperator');

    // Verify the newly created operator can immediately log in to the PWA API
    const opLoginRes = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'kalyanioperator', password: 'kalyanipassword123' },
    });
    expect(opLoginRes.status).toBe(200);
    expect(opLoginRes.json.data.user.groupName).toBe('Kalyani SHG');
  });

  test('POST /admin/master/shg creates an SHG using nested { group, operator, cycle } MIS client structure', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const nestedPayload = {
      group: {
        name: 'Jyoti Mahila SHG',
        hindiName: 'ज्योति महिला समूह',
        state: 'Bihar',
        district: 'Patna',
        block: 'Danapur',
        panchayat: 'Saguna',
        village: 'Saguna More',
        stampValue: 100,
        maxStampsPerMember: 5,
        maxLoanAmount: 50000,
        meetingDay: 'Wednesday',
      },
      cycle: {
        cycleNo: 1,
        durationWeeks: 50,
      },
      operator: {
        username: 'jyotioperator',
        password: 'jyotipassword123',
        fullName: 'Jyoti Operator',
      },
    };

    const res = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: nestedPayload,
    });

    expect(res.status).toBe(201);
    expect(res.json.data.group.name).toBe('Jyoti Mahila SHG');
    expect(res.json.data.group.block).toBe('Danapur');
    expect(res.json.data.operator.username).toBe('jyotioperator');
  });

  test('POST /admin/master/upload bulk imports members via Excel/CSV structure', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // Get an SHG id
    const groupRes = await request('/admin/groups', { token: adminToken });
    const targetGroup = groupRes.json.data[0];

    const bulkPayload = {
      groupId: targetGroup.id,
      members: [
        { hhNo: 'HH-901', name: 'Bulk Member One', mobileNo: '9999900001', husbandName: 'Husband 1' },
        { hhNo: 'HH-902', name: 'Bulk Member Two', mobileNo: '9999900002', husbandName: 'Husband 2' },
      ],
    };

    const res = await request('/admin/master/upload', {
      method: 'POST',
      token: adminToken,
      json: bulkPayload,
    });

    expect(res.status).toBe(200);
    expect(res.json.data.imported).toBe(2);
    expect(res.json.data.errors.length).toBe(0);
  });

  test('PATCH /admin/master/shg/:id updates rules and configured loan shapes', async () => {
    const { request, base } = await createTestApp();

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const detailRes = await request(`/admin/groups/${base.groupId}`, { token: adminToken });
    expect(detailRes.status).toBe(200);
    const existingShapes = detailRes.json.data.shapes;
    expect(existingShapes.length).toBeGreaterThanOrEqual(5);

    const updatedShapesPayload = existingShapes.map((s: any, idx: number) => ({
      id: s.id,
      code: s.code,
      name: idx === 0 ? 'Pentagon Plus' : s.name,
      value: idx === 0 ? 750 : s.value,
      color: s.color,
      sortOrder: idx + 1,
      isActive: true,
    }));
    updatedShapesPayload.push({
      name: 'Diamond',
      value: 15000,
      color: '#db2777',
      sortOrder: updatedShapesPayload.length + 1,
      isActive: true,
    });

    const patchRes = await request(`/admin/master/shg/${base.groupId}`, {
      method: 'PATCH',
      token: adminToken,
      json: {
        stampValue: 100,
        maxStampsPerMember: 6,
        maxLoanAmount: 75000,
        monthlyInterestRate: '0.0150',
        repaymentStampRate: '0.0150',
        approvalRequired: false,
        shapes: updatedShapesPayload,
      },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.json.data.stampValue).toBe(100);
    expect(patchRes.json.data.maxStampsPerMember).toBe(6);
    expect(patchRes.json.data.maxLoanAmount).toBe(75000);
    expect(Number(patchRes.json.data.monthlyInterestRate)).toBeCloseTo(0.015, 4);
    expect(patchRes.json.data.approvalRequired).toBe(false);
    expect(patchRes.json.data.shapes.length).toBe(existingShapes.length + 1);
    expect(patchRes.json.data.shapes.find((s: any) => s.code === 'pentagon')?.value).toBe(750);
    expect(patchRes.json.data.shapes.some((s: any) => s.name === 'Diamond' && s.value === 15000)).toBe(true);
  });

  test('DELETE /admin/master/shg/:id validates confirmation name and deletes SHG with all associated records', async () => {
    const { request, token, base } = await createTestApp();
    const opToken = await token();

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const membersRes = await request('/v1/members', { token: opToken });
    const m1 = membersRes.json.data[0];

    // Create deposit, loan, and repayment so all FK tables are populated
    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: { date: '2026-04-03', items: [{ memberId: m1.id, stamps: 2 }] },
    });
    expect(depRes.status).toBe(201);

    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: { memberId: m1.id, date: '2026-04-03', stamps: [{ shape: 'circle' }] },
    });
    expect(loanRes.status).toBe(201);

    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: { loanId: loanRes.json.data.id, date: '2026-04-03', stamps: [{ shape: 'circle' }] },
    });
    expect(repRes.status).toBe(201);

    // Non-matching confirmation name must fail
    const badDel = await request(`/admin/master/shg/${base.groupId}`, {
      method: 'DELETE',
      token: adminToken,
      json: { confirmName: 'wrong_name' },
    });
    expect(badDel.status).toBe(422);

    // Operator cannot delete SHG
    const forbiddenDel = await request(`/admin/master/shg/${base.groupId}`, {
      method: 'DELETE',
      token: opToken,
      json: { confirmName: 'Lakshi Group' },
    });
    expect(forbiddenDel.status).toBe(403);

    // Valid admin deletion removes SHG and all associated records
    const delRes = await request(`/admin/master/shg/${base.groupId}`, {
      method: 'DELETE',
      token: adminToken,
      json: { confirmName: 'Lakshi Group' },
    });
    expect(delRes.status).toBe(200);
    expect(delRes.json.data.deleted).toBe(true);

    const checkRes = await request(`/admin/groups/${base.groupId}`, { token: adminToken });
    expect(checkRes.status).toBe(404);
  });

  test('Finance transactions auto-approve deposits and require admin approval for loans and repayments', async () => {
    const { request, token, base } = await createTestApp();
    const opToken = await token();

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const membersRes = await request('/v1/members', { token: opToken });
    const m1 = membersRes.json.data[0];
    const m2 = membersRes.json.data[1];

    // 1. Operator deposits savings -> auto-approved immediately without admin approval
    const depositRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-01',
        items: [
          { memberId: m1.id, stamps: 3 },
          { memberId: m2.id, stamps: 4 },
        ],
      },
    });
    expect(depositRes.status).toBe(201);
    expect(depositRes.json.data.approvalStatus).toBe('approved');
    const depositId = depositRes.json.data.id;

    // 2. Operator creates a loan and a repayment -> both require admin approval (pending)
    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1.id,
        date: '2026-04-01',
        stamps: [{ shape: 'circle' }],
      },
    });
    expect(loanRes.status).toBe(201);
    expect(loanRes.json.data.approvalStatus).toBe('pending');
    const loanId = loanRes.json.data.id;

    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: {
        loanId,
        date: '2026-04-01',
        stamps: [{ shape: 'circle' }],
      },
    });
    expect(repRes.status).toBe(201);
    expect(repRes.json.data.approvalStatus).toBe('pending');
    const repaymentId = repRes.json.data.id;

    // 3. Dashboard pendingApprovals counts loans + repayments only (depositsCount === 0)
    const dashRes = await request('/admin/dashboard', { token: adminToken });
    expect(dashRes.status).toBe(200);
    expect(dashRes.json.data.kpis.pendingApprovals.depositsCount).toBe(0);
    expect(dashRes.json.data.kpis.pendingApprovals.loansCount).toBe(1);
    expect(dashRes.json.data.kpis.pendingApprovals.repaymentsCount).toBe(1);
    expect(dashRes.json.data.kpis.pendingApprovals.totalCount).toBe(2);

    // 4. Query Admin transactions & approve both loan and repayment
    const txRes = await request('/admin/finance/transactions?state=Bihar&district=Patna', {
      token: adminToken,
    });
    expect(txRes.status).toBe(200);
    const shg = txRes.json.data.shgs.find((s: any) => s.groupId === base.groupId);
    expect(shg).toBeDefined();
    expect(shg.pendingCount).toBe(2);
    expect(shg.deposits.some((d: any) => d.id === depositId)).toBe(true);
    expect(shg.loans.some((l: any) => l.id === loanId)).toBe(true);
    expect(shg.repayments.some((r: any) => r.id === repaymentId)).toBe(true);

    // Admin edits pending loan principal before approving
    const editLoanRes = await request(`/admin/finance/transactions/loan/${loanId}`, {
      method: 'PATCH',
      token: adminToken,
      json: { principalAmount: 1500 },
    });
    expect(editLoanRes.status).toBe(200);
    expect(editLoanRes.json.data.loan.principalAmount).toBe(1500);

    const approveLoanRes = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'loan', id: loanId, action: 'approve' },
    });
    expect(approveLoanRes.status).toBe(200);
    expect(approveLoanRes.json.data.status).toBe('approved');

    const approveRepRes = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'repayment', id: repaymentId, action: 'approve' },
    });
    expect(approveRepRes.status).toBe(200);
    expect(approveRepRes.json.data.status).toBe('approved');

    const dashAfter = await request('/admin/dashboard', { token: adminToken });
    expect(dashAfter.json.data.kpis.pendingApprovals.totalCount).toBe(0);
  });

  test('GET /admin/finance/ledger returns chronological credit/debit feed', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const res = await request('/admin/finance/ledger', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.data.summary).toBeDefined();
    expect(Array.isArray(res.json.data.entries)).toBe(true);
  });

  test('Settings get and patch controls system-wide validation and interest rates', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const getRes = await request('/admin/settings', { token: adminToken });
    expect(getRes.status).toBe(200);
    expect(getRes.json.data.rateOfInterest.monthlyRate).toBe('0.0200');
    expect(getRes.json.data.validationRules.maxLoanAmount).toBe(50000);

    // Patch max loan amount
    const patchRes = await request('/admin/settings', {
      method: 'PATCH',
      token: adminToken,
      json: {
        default_max_loan_amount: '75000',
        global_interest_rate: '0.0250',
      },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.json.data.validationRules.maxLoanAmount).toBe(75000);
    expect(patchRes.json.data.rateOfInterest.monthlyRate).toBe('0.0250');
  });

  test('User module lists platform users and resets passwords', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const listRes = await request('/admin/master/users', { token: adminToken });
    expect(listRes.status).toBe(200);
    expect(listRes.json.data.length).toBeGreaterThanOrEqual(2);

    const operatorUser = listRes.json.data.find((u: any) => u.username === 'lakshigroup');
    expect(operatorUser).toBeDefined();

    // Reset password
    const resetRes = await request(`/admin/master/users/${operatorUser.id}/reset-password`, {
      method: 'POST',
      token: adminToken,
      json: { newPassword: 'new-secret-password-999' },
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.json.data.ok).toBe(true);

    // Verify login with new password
    const loginNewRes = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'lakshigroup', password: 'new-secret-password-999' },
    });
    expect(loginNewRes.status).toBe(200);

    // Super_admin logs in with Admin123 and creates another admin user
    const superLoginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'super_admin', password: 'Admin123' },
    });
    expect(superLoginRes.status).toBe(200);
    const superToken = superLoginRes.json.data.accessToken;

    const createAdminRes = await request('/admin/master/users', {
      method: 'POST',
      token: superToken,
      json: {
        username: 'regional_admin_patna',
        password: 'Password123!',
        fullName: 'Patna Regional Officer',
        role: 'admin',
      },
    });
    expect(createAdminRes.status).toBe(201);
    expect(createAdminRes.json.data.role).toBe('admin');

    // Verify regional admin can log in
    const regAdminLogin = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'regional_admin_patna', password: 'Password123!' },
    });
    expect(regAdminLogin.status).toBe(200);
    expect(regAdminLogin.json.data.user.role).toBe('admin');
  });

  test('Master Location CRUD: Add, list, edit, cascade hierarchy, and delete location', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // 1. List initial master locations
    const listRes = await request('/admin/master/locations', { token: adminToken });
    expect(listRes.status).toBe(200);
    expect(listRes.json.data.length).toBeGreaterThanOrEqual(1);

    // 2. Create new location
    const createRes = await request('/admin/master/locations', {
      method: 'POST',
      token: adminToken,
      json: {
        state: 'Bihar',
        district: 'Gaya',
        block: 'Tekari',
        panchayat: 'Makhdumpur',
        village: 'Alipur',
        pincode: '824236',
      },
    });
    expect(createRes.status).toBe(201);
    const newLocId = createRes.json.data.id;
    expect(createRes.json.data.village).toBe('Alipur');

    // 3. Edit location
    const editRes = await request(`/admin/master/locations/${newLocId}`, {
      method: 'PATCH',
      token: adminToken,
      json: {
        village: 'Alipur Kalan',
        pincode: '824237',
      },
    });
    expect(editRes.status).toBe(200);
    expect(editRes.json.data.village).toBe('Alipur Kalan');
    expect(editRes.json.data.pincode).toBe('824237');

    // 4. Verify GET /admin/locations reflects Gaya and Tekari
    const locTreeRes = await request('/admin/locations', { token: adminToken });
    expect(locTreeRes.status).toBe(200);
    expect(locTreeRes.json.data.districts).toContain('Gaya');
    expect(locTreeRes.json.data.blocks).toContain('Tekari');
    expect(locTreeRes.json.data.panchayats).toContain('Makhdumpur');
    expect(locTreeRes.json.data.villages).toContain('Alipur Kalan');

    // 5. Delete location
    const delRes = await request(`/admin/master/locations/${newLocId}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(delRes.status).toBe(200);
  });

  test('Finance Weekly Ledger: lists weekly payment details, allows member-level edit and approval (x++)', async () => {
    const { request, token, base } = await createTestApp();
    const opToken = await token();

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const membersRes = await request('/v1/members', { token: opToken });
    const m1 = membersRes.json.data[0];
    const m2 = membersRes.json.data[1];

    // Record meeting savings
    const depositRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-03',
        items: [
          { memberId: m1.id, stamps: 5 },
          { memberId: m2.id, stamps: 5 },
        ],
      },
    });
    expect(depositRes.status).toBe(201);

    // 1. Fetch weekly ledger for this SHG
    const weeklyRes = await request(`/admin/finance/weekly/${base.groupId}`, {
      token: adminToken,
    });
    expect(weeklyRes.status).toBe(200);
    expect(weeklyRes.json.data.shg.name).toBe('Lakshi Group');
    expect(weeklyRes.json.data.weeks.length).toBeGreaterThanOrEqual(1);

    const week1 = weeklyRes.json.data.weeks[0];
    expect(week1.weekNo).toBe('013');
    expect(week1.weekStartDate).toBe('2026-03-30');
    expect(week1.weekEndDate).toBe('2026-04-05');
    expect(week1.date).toBe('2026-04-03');
    expect(week1.displayDate).toBe('03-04-2026');
    expect(week1.totalDeposit).toBe(500);
    expect(week1.noOfStamps).toBe(10);
    expect(week1.boxAmount).toBe(500);
    expect(week1.members.length).toBe(weeklyRes.json.data.totalMembers);

    // 2. Approve single member -> x++
    const approveM1 = await request('/admin/finance/approve-member', {
      method: 'POST',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-03',
        memberId: m1.id,
        action: 'approve',
      },
    });
    expect(approveM1.status).toBe(200);

    // 3. Edit member weekly figures
    const editM2 = await request('/admin/finance/edit-member-weekly', {
      method: 'PATCH',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-03',
        memberId: m2.id,
        stamps: 6,
        depositAmount: 300,
      },
    });
    expect(editM2.status).toBe(200);

    // 4. Approve entire week
    const approveWeekRes = await request('/admin/finance/approve-week', {
      method: 'POST',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-03',
        action: 'approve',
      },
    });
    expect(approveWeekRes.status).toBe(200);

    // 5. Verify weekly data reflects approval
    const updatedWeeklyRes = await request(`/admin/finance/weekly/${base.groupId}`, {
      token: adminToken,
    });
    const updatedWeek1 = updatedWeeklyRes.json.data.weeks[0];
    expect(updatedWeek1.approvalStatus).toBe('approved');
    expect(updatedWeek1.approvedCount).toBe(updatedWeeklyRes.json.data.totalMembers);
  });

  test('GET /admin/locations returns strict 5-level villageHierarchy and POST /admin/master/shg works without maxLoanAmount while storing tola', async () => {
    const { request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // 1. Add a location in another state/district with the same panchayat name to verify strict scoping
    const addLocRes = await request('/admin/master/locations', {
      method: 'POST',
      token: adminToken,
      json: {
        state: 'Jharkhand',
        district: 'Ranchi',
        block: 'Kanke',
        panchayat: 'Rampur',
        village: 'Kanke Village',
        pincode: '834006',
      },
    });
    expect(addLocRes.status).toBe(201);

    const locRes = await request('/admin/locations', { token: adminToken });
    expect(locRes.status).toBe(200);
    expect(locRes.json.data.villageHierarchy.Bihar.Patna['Phulwari Sharif'].Rampur).toContain('Rampur');
    expect(locRes.json.data.villageHierarchy.Jharkhand.Ranchi.Kanke.Rampur).toEqual(['Kanke Village']);

    // 2. Create SHG without maxLoanAmount and with village + tola
    const createRes = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        group: {
          name: 'Tola Test SHG',
          state: 'Jharkhand',
          district: 'Ranchi',
          block: 'Kanke',
          panchayat: 'Rampur',
          village: 'Kanke Village',
          tola: 'Purab Tola',
          meetingDay: 'Tuesday',
        },
        cycle: { cycleNo: 1, durationWeeks: 52 },
      },
    });
    expect(createRes.status).toBe(201);
    expect(createRes.json.data.group.village).toBe('Kanke Village');
    expect(createRes.json.data.group.tola).toBe('Purab Tola');
    expect(createRes.json.data.group.maxLoanAmount).toBe(50000);

    // 3. Patch SHG location with updated tola
    const patchRes = await request(`/admin/master/shg/${createRes.json.data.group.id}`, {
      method: 'PATCH',
      token: adminToken,
      json: { tola: 'Paschim Tola' },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.json.data.tola).toBe('Paschim Tola');

    // 4. Create SHG with startDate (2026-11-02 was Monday) and cycleNo 3 without meetingDay -> derives Monday & computes week
    const startCycleRes = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        group: {
          name: 'Monday Cycle SHG',
          state: 'Jharkhand',
          district: 'Ranchi',
          block: 'Kanke',
          panchayat: 'Rampur',
          village: 'Kanke Village',
          address: 'Ward No. 10',
        },
        cycle: {
          cycleNo: 3,
          startDate: '2026-11-02',
        },
      },
    });
    expect(startCycleRes.status).toBe(201);
    expect(startCycleRes.json.data.group.meetingDay).toBe('Monday');
    expect(startCycleRes.json.data.cycle.cycleNo).toBe(3);
    expect(startCycleRes.json.data.cycle.startDate).toBe('2026-11-02');
    expect(startCycleRes.json.data.cycle.currentWeek).toBeGreaterThanOrEqual(1);
  });

  test('cycles totals (total_deposit, total_stamps, total_number_of_loans, total_loan, total_outstanding, total_repayments_principal, total_repayments_interest) stay synced on every transaction', async () => {
    const { db, request, base, token } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;
    const opToken = await token();

    const m1 = base.memberIdByHh['HH-101'];
    const m2 = base.memberIdByHh['HH-102'];

    // 1. Initial cycle totals are 0
    let grpRes = await request('/v1/group', { token: opToken });
    expect(grpRes.status).toBe(200);
    expect(grpRes.json.data.cycle.totalDeposit).toBe(0);
    expect(grpRes.json.data.cycle.totalStamps).toBe(0);
    expect(grpRes.json.data.cycle.totalNumberOfLoans).toBe(0);
    expect(grpRes.json.data.cycle.totalLoan).toBe(0);
    expect(grpRes.json.data.cycle.totalOutstanding).toBe(0);
    expect(grpRes.json.data.cycle.totalRepaymentsPrincipal).toBe(0);
    expect(grpRes.json.data.cycle.totalRepaymentsInterest).toBe(0);
    expect(grpRes.json.data.cycle.currentBalance).toBe(0);

    // 2. Deposit: 5 stamps (m1 = ₹250) + 3 stamps (m2 = ₹150) = 8 stamps * ₹50 = ₹400
    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-06',
        items: [
          { memberId: m1, stamps: 5 },
          { memberId: m2, stamps: 3 },
        ],
      },
    });
    expect(depRes.status).toBe(201);

    grpRes = await request('/v1/group', { token: opToken });
    expect(grpRes.json.data.cycle.totalDeposit).toBe(400);
    expect(grpRes.json.data.cycle.totalStamps).toBe(8);
    expect(grpRes.json.data.cycle.currentBalance).toBe(400);

    const cycleId = grpRes.json.data.cycle.id;
    let mcRows = await db.select().from(memberCycle).where(eq(memberCycle.cycleId, cycleId));
    let mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));
    expect(mcByMember.get(m1)?.totalDeposit).toBe(250);
    expect(mcByMember.get(m1)?.totalStamps).toBe(5);
    expect(mcByMember.get(m1)?.currentBalance).toBe(250);
    expect(mcByMember.get(m2)?.totalDeposit).toBe(150);
    expect(mcByMember.get(m2)?.totalStamps).toBe(3);
    expect(mcByMember.get(m2)?.currentBalance).toBe(150);

    // 3. Loan: pentagon (500) + circle (1000) = ₹1500
    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1,
        date: '2026-04-06',
        stamps: [{ shape: 'pentagon' }, { shape: 'circle' }],
      },
    });
    expect(loanRes.status).toBe(201);
    const loanId = loanRes.json.data.id;

    grpRes = await request('/v1/group', { token: opToken });
    expect(grpRes.json.data.cycle.totalNumberOfLoans).toBe(1);
    expect(grpRes.json.data.cycle.totalLoan).toBe(1500);
    expect(grpRes.json.data.cycle.totalOutstanding).toBe(1500);
    expect(grpRes.json.data.cycle.currentBalance).toBe(-1100);

    // 4. Simulate DB interest accrual in member_cycle (interest_outstanding = 30 => total_outstanding = 1530)
    // Repayment: 2 circle (40) + 1 pentagon (10) = ₹50 paid => ₹30 interest + ₹20 principal => outstanding 1480
    await db
      .update(memberCycle)
      .set({ interestOutstanding: 30, totalOutstanding: 1530 })
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));

    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: {
        loanId,
        date: '2026-04-13',
        stamps: [{ shape: 'circle' }, { shape: 'circle' }, { shape: 'pentagon' }],
      },
    });
    expect(repRes.status).toBe(201);

    grpRes = await request('/v1/group', { token: opToken });
    expect(grpRes.json.data.cycle.totalRepaymentsPrincipal).toBe(20);
    expect(grpRes.json.data.cycle.totalRepaymentsInterest).toBe(30);
    expect(grpRes.json.data.cycle.totalOutstanding).toBe(1480);
    expect(grpRes.json.data.cycle.currentBalance).toBe(-1050);

    mcRows = await db.select().from(memberCycle).where(eq(memberCycle.cycleId, cycleId));
    mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));
    expect(mcByMember.get(m1)?.totalNumberOfLoans).toBe(1);
    expect(mcByMember.get(m1)?.totalLoan).toBe(1500);
    expect(mcByMember.get(m1)?.totalRepaymentsPrincipal).toBe(20);
    expect(mcByMember.get(m1)?.totalRepaymentsInterest).toBe(30);
    expect(mcByMember.get(m1)?.interestOutstanding).toBe(0);
    expect(mcByMember.get(m1)?.totalOutstanding).toBe(1480);
    expect(mcByMember.get(m1)?.currentBalance).toBe(250);

    // 5. Admin edits deposit weekly stamps for m2 from 3 -> 4 (totalStamps: 9, totalDeposit: ₹450)
    const editRes = await request('/admin/finance/edit-member-weekly', {
      method: 'PATCH',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-06',
        memberId: m2,
        stamps: 4,
        depositAmount: 200,
      },
    });
    expect(editRes.status).toBe(200);

    const detailRes = await request(`/admin/groups/${base.groupId}`, { token: adminToken });
    expect(detailRes.status).toBe(200);
    expect(detailRes.json.data.currentCycle.totalStamps).toBe(9);
    expect(detailRes.json.data.currentCycle.totalDeposit).toBe(450);
    expect(detailRes.json.data.currentCycle.currentBalance).toBe(-1000);

    mcRows = await db.select().from(memberCycle).where(eq(memberCycle.cycleId, cycleId));
    mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));
    expect(mcByMember.get(m2)?.totalStamps).toBe(4);
    expect(mcByMember.get(m2)?.totalDeposit).toBe(200);
    expect(mcByMember.get(m2)?.currentBalance).toBe(200);

    // 6. Admin rejects the deposit -> deposit totals drop back to 0 while loan/repayment stay intact
    const rejectRes = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: {
        type: 'deposit',
        id: depRes.json.data.id,
        action: 'reject',
      },
    });
    expect(rejectRes.status).toBe(200);

    grpRes = await request('/v1/group', { token: opToken });
    expect(grpRes.json.data.cycle.totalDeposit).toBe(0);
    expect(grpRes.json.data.cycle.totalStamps).toBe(0);
    expect(grpRes.json.data.cycle.totalNumberOfLoans).toBe(1);
    expect(grpRes.json.data.cycle.totalLoan).toBe(1500);
    expect(grpRes.json.data.cycle.totalOutstanding).toBe(1480);
    expect(grpRes.json.data.cycle.totalRepaymentsPrincipal).toBe(20);
    expect(grpRes.json.data.cycle.totalRepaymentsInterest).toBe(30);
    expect(grpRes.json.data.cycle.currentBalance).toBe(-1450);

    mcRows = await db.select().from(memberCycle).where(eq(memberCycle.cycleId, cycleId));
    mcByMember = new Map(mcRows.map((r) => [r.memberId, r]));
    expect(mcByMember.get(m1)?.totalDeposit).toBe(0);
    expect(mcByMember.get(m1)?.currentBalance).toBe(0);
    expect(mcByMember.get(m1)?.totalOutstanding).toBe(1480);
  });

  test('incremental transactions preserve imported baseline totals on cycles and member_cycle', async () => {
    const { db, request, base, token } = await createTestApp();
    const opToken = await token();
    const m1 = base.memberIdByHh['HH-101'];

    const grpInit = await request('/v1/group', { token: opToken });
    const cycleId = grpInit.json.data.cycle.id;

    // Seed pre-existing imported historical baseline
    const { cycles } = await import('../src/db/schema');
    await db
      .update(cycles)
      .set({
        totalDeposit: 10000,
        totalStamps: 200,
        totalNumberOfLoans: 2,
        totalLoan: 5000,
        totalOutstanding: 3000,
        totalRepaymentsPrincipal: 2000,
        totalRepaymentsInterest: 400,
        currentBalance: 7400,
      })
      .where(eq(cycles.id, cycleId));

    await db.insert(memberCycle).values({
      groupId: base.groupId,
      cycleId,
      memberId: m1,
      totalDeposit: 4000,
      totalStamps: 80,
      totalNumberOfLoans: 1,
      totalLoan: 2000,
      totalOutstanding: 1200,
      totalRepaymentsPrincipal: 800,
      totalRepaymentsInterest: 150,
      currentBalance: 7400,
    });

    // Live deposit (+2 stamps = ₹100)
    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-06',
        items: [{ memberId: m1, stamps: 2 }],
      },
    });
    expect(depRes.status).toBe(201);

    // Live loan (pentagon ₹500)
    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1,
        date: '2026-04-06',
        stamps: [{ shape: 'pentagon' }],
      },
    });
    expect(loanRes.status).toBe(201);

    const grpAfter = await request('/v1/group', { token: opToken });
    expect(grpAfter.json.data.cycle.totalDeposit).toBe(10100);
    expect(grpAfter.json.data.cycle.totalStamps).toBe(202);
    expect(grpAfter.json.data.cycle.totalNumberOfLoans).toBe(3);
    expect(grpAfter.json.data.cycle.totalLoan).toBe(5500);
    expect(grpAfter.json.data.cycle.totalOutstanding).toBe(3500);
    expect(grpAfter.json.data.cycle.totalRepaymentsPrincipal).toBe(2000);
    expect(grpAfter.json.data.cycle.totalRepaymentsInterest).toBe(400);
    expect(grpAfter.json.data.cycle.currentBalance).toBe(7000);

    const [mc] = await db.select().from(memberCycle).where(eq(memberCycle.memberId, m1));
    expect(mc.totalDeposit).toBe(4100);
    expect(mc.totalStamps).toBe(82);
    expect(mc.totalNumberOfLoans).toBe(2);
    expect(mc.totalLoan).toBe(2500);
    expect(mc.totalOutstanding).toBe(1700);
    expect(mc.currentBalance).toBe(7500);

    // Verify PWA endpoints (/v1/dashboard, /v1/snapshot, /v1/members/:id) read from cycles & member_cycle
    const pwaDash = await request('/v1/dashboard', { token: opToken });
    expect(pwaDash.status).toBe(200);
    expect(pwaDash.json.data.summary.totalSaving).toBe(10100);
    expect(pwaDash.json.data.summary.totalLoan).toBe(3500);
    expect(pwaDash.json.data.summary.avlBalance).toBe(7000);
    expect(pwaDash.json.data.summary.totalStamps).toBe(202);
    expect(pwaDash.json.data.summary.totalNumberOfLoans).toBe(3);

    const pwaSnap = await request('/v1/snapshot', { token: opToken });
    expect(pwaSnap.status).toBe(200);
    const m1Snap = pwaSnap.json.data.members.find((m: any) => m.id === m1);
    expect(m1Snap.cycleStats.totalDeposit).toBe(4100);
    expect(m1Snap.cycleStats.totalOutstanding).toBe(1700);
    expect(m1Snap.cycleStats.totalRepaymentsPrincipal).toBe(800);
    expect(m1Snap.cycleStats.totalRepaymentsInterest).toBe(150);

    const m1Detail = await request(`/v1/members/${m1}`, { token: opToken });
    expect(m1Detail.status).toBe(200);
    expect(m1Detail.json.data.overview.totalSavings).toBe(4100);
    expect(m1Detail.json.data.overview.activeLoanPrincipal).toBe(1700);
    expect(m1Detail.json.data.overview.totalRepaid).toBe(950);

    // Verify MIS endpoints (/admin/dashboard, /admin/groups, /admin/groups/:id) read from cycles & member_cycle
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const misDash = await request('/admin/dashboard', { token: adminToken });
    expect(misDash.status).toBe(200);
    expect(misDash.json.data.kpis.totalSavingsCollected).toBeGreaterThanOrEqual(10100);
    expect(misDash.json.data.kpis.totalActivePortfolio).toBeGreaterThanOrEqual(3500);
    expect(misDash.json.data.kpis.totalCashInBox).toBeGreaterThanOrEqual(7000);

    const misGroups = await request('/admin/groups', { token: adminToken });
    const baseGrp = misGroups.json.data.find((g: any) => g.id === base.groupId);
    expect(baseGrp.totalDeposits).toBe(10100);
    expect(baseGrp.activeLoanAmount).toBe(3500);
    expect(baseGrp.activeLoanCount).toBe(3);

    const misDetail = await request(`/admin/groups/${base.groupId}`, { token: adminToken });
    const m1Mis = misDetail.json.data.members.find((m: any) => m.id === m1);
    expect(m1Mis.cycleStats.totalDeposit).toBe(4100);
    expect(m1Mis.cycleStats.totalOutstanding).toBe(1700);
    expect(misGroups.json.data.find((g: any) => g.id === base.groupId)?.currentCycle?.currentBalance).toBe(7000);

    // Verify GET /admin/finance/weekly/:id also reflects imported Cash in Box (7000) & Outstanding (3500)
    const weeklyBeforeRep = await request(`/admin/finance/weekly/${base.groupId}`, { token: adminToken });
    expect(weeklyBeforeRep.status).toBe(200);
    expect(weeklyBeforeRep.json.data.currentBoxAmount).toBe(7000);
    expect(weeklyBeforeRep.json.data.currentOutstandingAmount).toBe(3500);

    // Repayment (₹200 => 0 interest, 200 principal) reduces both member_cycle & cycles outstanding and increases Cash in Box
    const liveRep = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1,
        date: '2026-04-06',
        stamps: [{ shape: 'sun' }], // 200
      },
    });
    expect(liveRep.status).toBe(201);

    const weeklyAfterRep = await request(`/admin/finance/weekly/${base.groupId}`, { token: adminToken });
    expect(weeklyAfterRep.status).toBe(200);
    expect(weeklyAfterRep.json.data.currentBoxAmount).toBe(7200);
    expect(weeklyAfterRep.json.data.currentOutstandingAmount).toBe(3300);

    const [mcAfterLiveRep] = await db.select().from(memberCycle).where(eq(memberCycle.memberId, m1));
    expect(mcAfterLiveRep.totalOutstanding).toBe(1500);
    const misGroupsAfter = await request('/admin/groups', { token: adminToken });
    expect(misGroupsAfter.json.data.find((g: any) => g.id === base.groupId)?.currentCycle?.currentBalance).toBe(7200);

    // Verify GET /admin/bootstrap combines dashboard, groups, and locations in one call
    const bootstrapRes = await request('/admin/bootstrap', { token: adminToken });
    expect(bootstrapRes.status).toBe(200);
    expect(bootstrapRes.json.data.dashboard.kpis.totalSavingsCollected).toBeGreaterThanOrEqual(10100);
    expect(Array.isArray(bootstrapRes.json.data.groups)).toBe(true);
    expect(bootstrapRes.json.data.locations.states).toContain('Bihar');

    // Verify POST /admin/auth/refresh rotates admin refresh token
    const adminRefresh = await request('/admin/auth/refresh', {
      method: 'POST',
      json: { refreshToken: loginRes.json.data.refreshToken },
    });
    expect(adminRefresh.status).toBe(200);
    expect(typeof adminRefresh.json.data.accessToken).toBe('string');
    expect(adminRefresh.json.data.refreshToken).not.toBe(loginRes.json.data.refreshToken);
  });

  test('Admin can edit user role (DO -> SHG only when 1 SHG assigned) and multi-SHG DO selects SHG on PWA login', async () => {
    const { request, base } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const grpListRes = await request('/admin/groups', { token: adminToken });
    const g1 = grpListRes.json.data[0].id;
    const g2 = grpListRes.json.data[1].id;
    expect(g1).not.toBe(g2);

    // 1. Create a DO assigned to 2 SHGs
    const createDoRes = await request('/admin/master/users', {
      method: 'POST',
      token: adminToken,
      json: {
        username: 'multi_do',
        password: 'DoPassword123',
        fullName: 'Multi SHG DO',
        role: 'do',
        assignedGroupIds: [g1, g2],
      },
    });
    expect(createDoRes.status).toBe(201);
    const doUserId = createDoRes.json.data.id;

    // 2. DO logs in to PWA -> receives both assignedGroups
    const doLogin = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'multi_do', password: 'DoPassword123' },
    });
    expect(doLogin.status).toBe(200);
    expect(doLogin.json.data.user.role).toBe('do');
    expect(doLogin.json.data.user.assignedGroups.length).toBe(2);
    const doToken = doLogin.json.data.accessToken;

    // Without X-Group-Id, multi-SHG DO must select an SHG first
    const noGroupSnap = await request('/v1/snapshot', { token: doToken });
    expect(noGroupSnap.status).toBe(422);
    expect(noGroupSnap.json.error.code).toBe('GROUP_SELECTION_REQUIRED');

    // With X-Group-Id for assigned SHG -> 200 for g1 & g2
    const snapG1 = await request('/v1/snapshot', {
      token: doToken,
      headers: { 'X-Group-Id': g1 },
    });
    expect(snapG1.status).toBe(200);
    expect(snapG1.json.data.groupProfile.id).toBe(g1);

    const snapG2 = await request('/v1/snapshot', {
      token: doToken,
      headers: { 'X-Group-Id': g2 },
    });
    expect(snapG2.status).toBe(200);
    expect(snapG2.json.data.groupProfile.id).toBe(g2);

    // Unassigned random UUID -> 403 GROUP_ACCESS_DENIED
    const deniedSnap = await request('/v1/snapshot', {
      token: doToken,
      headers: { 'X-Group-Id': crypto.randomUUID() },
    });
    expect(deniedSnap.status).toBe(403);

    // 3. Changing DO -> SHG Operator while 2 SHGs are assigned is rejected
    const badConvert = await request(`/admin/master/users/${doUserId}`, {
      method: 'PATCH',
      token: adminToken,
      json: { role: 'shg', assignedGroupIds: [g1, g2] },
    });
    expect(badConvert.status).toBe(422);
    expect(badConvert.json.error.code).toBe('SINGLE_SHG_REQUIRED');

    // 4. Reducing to exactly 1 SHG -> changing DO -> SHG Operator succeeds
    const okConvert = await request(`/admin/master/users/${doUserId}`, {
      method: 'PATCH',
      token: adminToken,
      json: { role: 'shg', groupId: base.groupId, assignedGroupIds: [base.groupId] },
    });
    expect(okConvert.status).toBe(200);
    expect(okConvert.json.data.role).toBe('shg');
    expect(okConvert.json.data.groupId).toBe(base.groupId);
  });

  test('Flexible weekly meeting allows once-per-week deposit on alternate weekday, groups weekly rows in MIS, and pauses deposits after cycle-end week deposit', async () => {
    const { db, request, base, token } = await createTestApp();
    const opToken = await token();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const m1 = base.memberIdByHh['HH-101'];
    const m2 = base.memberIdByHh['HH-102'];

    // 1. Monday SHG holds postponed meeting on Wednesday 2026-04-08 -> allowed once per week
    const wedDep = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-08',
        items: [{ memberId: m1, stamps: 2 }],
      },
    });
    expect(wedDep.status).toBe(201);

    // 2. Second deposit in the same Mon-Sun calendar week (Friday 2026-04-10) -> rejected
    const dupWeekDep = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-10',
        items: [{ memberId: m2, stamps: 1 }],
      },
    });
    expect(dupWeekDep.status).toBe(422);
    expect(dupWeekDep.json.error.code).toBe('WEEKLY_DEPOSIT_EXISTS');

    // 3. Loan on Thursday 2026-04-09 in the same week -> MIS weekly view groups deposit + loan into ONE week row
    const thuLoan = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1,
        date: '2026-04-09',
        stamps: [{ shape: 'circle' }],
      },
    });
    expect(thuLoan.status).toBe(201);

    const weeklyRes = await request(`/admin/finance/weekly/${base.groupId}`, { token: adminToken });
    expect(weeklyRes.status).toBe(200);
    expect(weeklyRes.json.data.weeks.length).toBe(1);
    expect(weeklyRes.json.data.weeks[0].totalDeposit).toBe(100);
    expect(weeklyRes.json.data.weeks[0].loanDisbursed).toBe(1000);
    expect(weeklyRes.json.data.weeks[0].approvalStatus).toBe('pending'); // due to pending loan, not deposit

    // 4. Set current cycle endDate to today's date -> submitting today's deposit pauses further deposits
    const today = todayInTimezone('Asia/Kolkata');
    await db
      .update(cycles)
      .set({ endDate: today })
      .where(eq(cycles.groupId, base.groupId));

    const endDep = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: today,
        items: [{ memberId: m1, stamps: 1 }],
      },
    });
    expect(endDep.status).toBe(201);

    const grpAfter = await request('/v1/group', { token: opToken });
    expect(grpAfter.status).toBe(200);
    expect(grpAfter.json.data.cycle.isCycleEndWeek).toBe(true);
    expect(grpAfter.json.data.cycle.hasCycleEndDeposit).toBe(true);
    expect(grpAfter.json.data.cycle.depositsPaused).toBe(true);

    // Any subsequent deposit attempt is blocked with DEPOSITS_PAUSED_CYCLE_END
    const blockedDep = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-20',
        items: [{ memberId: m2, stamps: 1 }],
      },
    });
    expect(blockedDep.status).toBe(422);
    expect(blockedDep.json.error.code).toBe('DEPOSITS_PAUSED_CYCLE_END');
  });

  test('MIS SHG creation provisions shg role + cycle endDate and SHG deletion preserves DO users and handles split repayments', async () => {
    const { db, request, base } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // 1. Create SHG using aligned MIS structure (durationWeeks, endDate, canonical shg role)
    const createRes = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        name: '  Naya Savera SHG  ',
        hindiName: 'नया सवेरा समूह',
        state: 'Bihar',
        district: 'Vaishali',
        block: 'Rajapakar',
        panchayat: 'Berai',
        village: 'Damodarpur',
        tola: 'Paswan Tola',
        address: 'Ward No. 5',
        stampValue: 50,
        maxStampsPerMember: 5,
        meetingDay: 'Wednesday',
        cycleNo: 2,
        startDate: '2026-04-01',
        endDate: '2027-03-30',
        durationWeeks: 52,
        operator: {
          username: 'nayasavera_shg',
          password: 'password123',
          fullName: 'Naya Savera Secretary',
          role: 'shg',
        },
      },
    });
    expect(createRes.status).toBe(201);
    const createdGroup = createRes.json.data.group;
    expect(createdGroup.name).toBe('Naya Savera SHG');
    expect(createdGroup.tola).toBe('Paswan Tola');
    expect(createdGroup.address).toBe('Ward No. 5');
    expect(createRes.json.data.cycle.cycleNo).toBe(2);
    expect(createRes.json.data.cycle.endDate).toBe('2027-03-30');
    expect(createRes.json.data.cycle.durationWeeks).toBe(52);
    expect(createRes.json.data.operator.role).toBe('shg');

    // 2. Enroll a member and assign DOs (one single-SHG DO and one multi-SHG DO)
    const memRes = await request(`/admin/master/shg/${createdGroup.id}/members`, {
      method: 'POST',
      token: adminToken,
      json: { hhNo: 'HH-501', name: 'Meera Devi' },
    });
    expect(memRes.status).toBe(201);
    const memberId = memRes.json.data.id;

    const singleDoRes = await request('/admin/master/users', {
      method: 'POST',
      token: adminToken,
      json: {
        username: 'single_do_del_test',
        password: 'password123',
        fullName: 'Single Group DO',
        role: 'do',
        groupId: createdGroup.id,
        assignedGroupIds: [createdGroup.id],
      },
    });
    expect(singleDoRes.status).toBe(201);
    const singleDoId = singleDoRes.json.data.id;

    const multiDoRes = await request('/admin/master/users', {
      method: 'POST',
      token: adminToken,
      json: {
        username: 'multi_do_del_test',
        password: 'password123',
        fullName: 'Multi Group DO',
        role: 'do',
        assignedGroupIds: [base.groupId, createdGroup.id],
      },
    });
    expect(multiDoRes.status).toBe(201);
    const multiDoId = multiDoRes.json.data.id;

    // 3. Log in as new `shg` user and record deposit, loan, and principal-only (loanId = null) split repayment
    const shgLoginRes = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'nayasavera_shg', password: 'password123' },
    });
    expect(shgLoginRes.status).toBe(200);
    expect(shgLoginRes.json.data.user.role).toBe('shg');
    const shgToken = shgLoginRes.json.data.accessToken;

    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: shgToken,
      json: { date: '2026-04-08', items: [{ memberId, stamps: 4 }] },
    });
    expect(depRes.status).toBe(201);

    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: shgToken,
      json: { memberId, date: '2026-04-08', stamps: [{ shape: 'circle' }] },
    });
    expect(loanRes.status).toBe(201);

    // Seed accrued interest_outstanding on member_cycle and perform split repayment with principalAmounts
    await db
      .update(memberCycle)
      .set({ interestOutstanding: 40, totalOutstanding: 1040 })
      .where(and(eq(memberCycle.groupId, createdGroup.id), eq(memberCycle.memberId, memberId)));

    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: shgToken,
      json: {
        memberId,
        date: '2026-04-15',
        stamps: [{ shape: 'circle' }],
        principalAmounts: [500],
      },
    });
    expect(repRes.status).toBe(201);

    // 4. Delete SHG cleanly (with trimmed confirmName)
    const delRes = await request(`/admin/master/shg/${createdGroup.id}`, {
      method: 'DELETE',
      token: adminToken,
      json: { confirmName: '  Naya Savera SHG  ' },
    });
    expect(delRes.status).toBe(200);
    expect(delRes.json.data.deleted).toBe(true);

    // Group and its `shg` user must be removed
    const grpCheck = await request(`/admin/groups/${createdGroup.id}`, { token: adminToken });
    expect(grpCheck.status).toBe(404);

    const usersRes = await request('/admin/master/users', { token: adminToken });
    const allUsers = usersRes.json.data as any[];
    expect(allUsers.some((u) => u.username === 'nayasavera_shg')).toBe(false);

    // Both DO accounts MUST remain intact with scrubbed group assignments
    const singleDoAfter = allUsers.find((u) => u.id === singleDoId);
    expect(singleDoAfter).toBeDefined();
    expect(singleDoAfter.groupId).toBeNull();
    expect(singleDoAfter.assignedGroupIds).toEqual([]);

    const multiDoAfter = allUsers.find((u) => u.id === multiDoId);
    expect(multiDoAfter).toBeDefined();
    expect(multiDoAfter.assignedGroupIds).toEqual([base.groupId]);
    expect(multiDoAfter.groupId).toBe(base.groupId);
  });

  test('rejecting pending loan or split repayment reverts cycles, member_cycle, loan status, ledger, and is idempotent', async () => {
    const { db, request, base, token } = await createTestApp();
    const opToken = await token();
    const m1 = base.memberIdByHh['HH-101'];

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // 1. Auto-approved deposit (+₹200)
    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: { date: '2026-04-06', items: [{ memberId: m1, stamps: 4 }] },
    });
    expect(depRes.status).toBe(201);

    // 2. Pending loan (circle = ₹1000) -> updates cycles & member_cycle immediately
    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: { memberId: m1, date: '2026-04-06', stamps: [{ shape: 'circle' }] },
    });
    expect(loanRes.status).toBe(201);
    const loanId = loanRes.json.data.id;

    const grpInit = await request('/v1/group', { token: opToken });
    const cycleId = grpInit.json.data.cycle.id;
    expect(grpInit.json.data.cycle.totalLoan).toBe(1000);
    expect(grpInit.json.data.cycle.totalOutstanding).toBe(1000);
    expect(grpInit.json.data.cycle.currentBalance).toBe(-800);

    // 3. Seed accrued interest (30) + member_cycle split full-payoff repayment (loanId = null, Int: 30, Prin: 1000)
    await db
      .update(memberCycle)
      .set({ interestOutstanding: 30, totalOutstanding: 1030 })
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));

    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: {
        memberId: m1,
        date: '2026-04-13',
        stamps: [{ shape: 'circle' }, { shape: 'pentagon' }], // 20 + 10 = 30
        principalAmounts: [1000],
      },
    });
    expect(repRes.status).toBe(201);
    const repId = repRes.json.data.id;

    // Loan should be marked 'paid' and cycle/member_cycle outstanding reduced to 0
    const [paidLoanRow] = await db.select().from(loans).where(eq(loans.id, loanId));
    expect(paidLoanRow.status).toBe('paid');

    const [cycAfterRep] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycAfterRep.totalOutstanding).toBe(0);
    expect(cycAfterRep.totalRepaymentsPrincipal).toBe(1000);
    expect(cycAfterRep.totalRepaymentsInterest).toBe(30);
    expect(cycAfterRep.currentBalance).toBe(230);

    const [mcAfterRep] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));
    expect(mcAfterRep.interestOutstanding).toBe(0);
    expect(mcAfterRep.totalOutstanding).toBe(0);

    // 4. Reject repayment -> reverts cycles, member_cycle, reopens loan to 'active', hides from ledger/PWA
    const rejectRep = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'repayment', id: repId, action: 'reject' },
    });
    expect(rejectRep.status).toBe(200);
    expect(rejectRep.json.data.status).toBe('rejected');

    // Re-rejecting the same repayment is idempotent (no double reversal)
    const rejectRepAgain = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'repayment', id: repId, action: 'reject' },
    });
    expect(rejectRepAgain.status).toBe(200);

    const [cycAfterRejectRep] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycAfterRejectRep.totalRepaymentsPrincipal).toBe(0);
    expect(cycAfterRejectRep.totalRepaymentsInterest).toBe(0);
    expect(cycAfterRejectRep.totalOutstanding).toBe(1000);
    expect(cycAfterRejectRep.currentBalance).toBe(-800);

    const [mcAfterRejectRep] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));
    expect(mcAfterRejectRep.totalRepaymentsPrincipal).toBe(0);
    expect(mcAfterRejectRep.totalRepaymentsInterest).toBe(0);
    expect(mcAfterRejectRep.interestOutstanding).toBe(30);
    expect(mcAfterRejectRep.totalOutstanding).toBe(1030);

    const [reopenedLoanRow] = await db.select().from(loans).where(eq(loans.id, loanId));
    expect(reopenedLoanRow.status).toBe('active');
    expect(reopenedLoanRow.closedOn).toBeNull();

    const pwaRepsAfterReject = await request('/v1/repayments', { token: opToken });
    expect((pwaRepsAfterReject.json.data as any[]).some((r: any) => r.id === repId)).toBe(false);

    // Clear accrued DB interest back to 0 before rejecting the principal-only loan baseline check
    await db
      .update(memberCycle)
      .set({ interestOutstanding: 0, totalOutstanding: 1000 })
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));

    // 5. Reject loan -> reverts cycles & member_cycle back to deposit-only baseline (200)
    const rejectLoan = await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'loan', id: loanId, action: 'reject' },
    });
    expect(rejectLoan.status).toBe(200);
    expect(rejectLoan.json.data.status).toBe('rejected');

    // Idempotent second call
    await request('/admin/finance/approve', {
      method: 'POST',
      token: adminToken,
      json: { type: 'loan', id: loanId, action: 'reject' },
    });

    const [cycAfterRejectLoan] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycAfterRejectLoan.totalDeposit).toBe(200);
    expect(cycAfterRejectLoan.totalNumberOfLoans).toBe(0);
    expect(cycAfterRejectLoan.totalLoan).toBe(0);
    expect(cycAfterRejectLoan.totalOutstanding).toBe(0);
    expect(cycAfterRejectLoan.currentBalance).toBe(200);

    const [mcAfterRejectLoan] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));
    expect(mcAfterRejectLoan.totalDeposit).toBe(200);
    expect(mcAfterRejectLoan.totalNumberOfLoans).toBe(0);
    expect(mcAfterRejectLoan.totalLoan).toBe(0);
    expect(mcAfterRejectLoan.totalOutstanding).toBe(0);

    // Rejected loan & repayment must be excluded from PWA /v1/loans, /v1/ledger and MIS /admin/finance/ledger
    const pwaLoansAfter = await request('/v1/loans', { token: opToken });
    expect((pwaLoansAfter.json.data as any[]).some((l: any) => l.id === loanId)).toBe(false);

    const pwaLedger = await request('/v1/ledger', { token: opToken });
    expect((pwaLedger.json.data as any[]).some((e: any) => e.loanId === loanId || e.repaymentId === repId)).toBe(false);
    expect(pwaLedger.json.totals.credit).toBe(200);
    expect(pwaLedger.json.totals.debit).toBe(0);

    const misLedger = await request(`/admin/finance/ledger?groupId=${base.groupId}`, { token: adminToken });
    expect(misLedger.status).toBe(200);
    expect(misLedger.json.data.summary.totalCredit).toBe(200);
    expect(misLedger.json.data.summary.totalDebit).toBe(0);
    expect(misLedger.json.data.summary.totalEntries).toBe(1);
  });

  test('approve-member and approve-week reject revert same-week loans & repayments cleanly while keeping auto-approved deposits intact', async () => {
    const { db, request, base, token } = await createTestApp();
    const opToken = await token();
    const m1 = base.memberIdByHh['HH-101'];
    const m2 = base.memberIdByHh['HH-102'];

    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    const grpInit = await request('/v1/group', { token: opToken });
    const cycleId = grpInit.json.data.cycle.id;

    // Week 1: auto-approved deposits + pending loan & full linked repayment for m1 in the same week
    const depRes = await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: {
        date: '2026-04-06',
        items: [
          { memberId: m1, stamps: 4 },
          { memberId: m2, stamps: 2 },
        ],
      },
    });
    expect(depRes.status).toBe(201);

    const loanRes = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: { memberId: m1, date: '2026-04-07', stamps: [{ shape: 'circle' }] },
    });
    expect(loanRes.status).toBe(201);
    const loanId = loanRes.json.data.id;

    // Linked full repayment of ₹1000 in the SAME week -> closes loan 'paid' & reduces outstanding to 0
    const repRes = await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: {
        loanId,
        date: '2026-04-08',
        stamps: [],
        principalAmounts: [1000],
      },
    });
    expect(repRes.status).toBe(201);

    // Reject m1 via approve-member -> must preserve m1's auto-approved deposit (200) and revert BOTH loan & repayment to 0
    const rejectMember = await request('/admin/finance/approve-member', {
      method: 'POST',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-06',
        memberId: m1,
        action: 'reject',
      },
    });
    expect(rejectMember.status).toBe(200);

    const [cycAfterMemberReject] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycAfterMemberReject.totalDeposit).toBe(300);
    expect(cycAfterMemberReject.totalStamps).toBe(6);
    expect(cycAfterMemberReject.totalNumberOfLoans).toBe(0);
    expect(cycAfterMemberReject.totalLoan).toBe(0);
    expect(cycAfterMemberReject.totalOutstanding).toBe(0);
    expect(cycAfterMemberReject.totalRepaymentsPrincipal).toBe(0);
    expect(cycAfterMemberReject.currentBalance).toBe(300);

    const [mcAfterMemberReject] = await db
      .select()
      .from(memberCycle)
      .where(and(eq(memberCycle.cycleId, cycleId), eq(memberCycle.memberId, m1)));
    expect(mcAfterMemberReject.totalDeposit).toBe(200);
    expect(mcAfterMemberReject.totalNumberOfLoans).toBe(0);
    expect(mcAfterMemberReject.totalLoan).toBe(0);
    expect(mcAfterMemberReject.totalOutstanding).toBe(0);
    expect(mcAfterMemberReject.totalRepaymentsPrincipal).toBe(0);

    // Week 2: pending loan & partial repayment for m2 + auto-approved deposit -> approve-week reject
    await request('/v1/deposits', {
      method: 'POST',
      token: opToken,
      json: { date: '2026-04-13', items: [{ memberId: m2, stamps: 2 }] },
    });
    const w2Loan = await request('/v1/loans', {
      method: 'POST',
      token: opToken,
      json: { memberId: m2, date: '2026-04-14', stamps: [{ shape: 'pentagon' }] }, // 500
    });
    await request('/v1/repayments', {
      method: 'POST',
      token: opToken,
      json: { loanId: w2Loan.json.data.id, date: '2026-04-15', stamps: [], principalAmounts: [200] },
    });

    const rejectWeek = await request('/admin/finance/approve-week', {
      method: 'POST',
      token: adminToken,
      json: {
        groupId: base.groupId,
        weekDate: '2026-04-13',
        action: 'reject',
      },
    });
    expect(rejectWeek.status).toBe(200);

    const [cycAfterWeekReject] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
    expect(cycAfterWeekReject.totalDeposit).toBe(400);
    expect(cycAfterWeekReject.totalStamps).toBe(8);
    expect(cycAfterWeekReject.totalNumberOfLoans).toBe(0);
    expect(cycAfterWeekReject.totalLoan).toBe(0);
    expect(cycAfterWeekReject.totalOutstanding).toBe(0);
    expect(cycAfterWeekReject.totalRepaymentsPrincipal).toBe(0);
    expect(cycAfterWeekReject.currentBalance).toBe(400);

    const weeklyRes = await request(`/admin/finance/weekly/${base.groupId}`, { token: adminToken });
    expect(weeklyRes.status).toBe(200);
    expect(weeklyRes.json.data.currentBoxAmount).toBe(400);
    expect(weeklyRes.json.data.currentOutstandingAmount).toBe(0);
    const w1Row = weeklyRes.json.data.weeks.find((w: any) => w.date === '2026-04-06');
    const w1M1 = w1Row.members.find((m: any) => m.memberId === m1);
    expect(w1M1.approvalStatus).toBe('approved');
    expect(w1M1.rejectedLoanAmount).toBe(1000);
    expect(w1M1.rejectedRepaymentAmount).toBe(1000);
  });

  test('50-week cycle default: keeps Week 50 open (Mon-Sun) and disables all PWA entries in Week 51+', async () => {
    const { db, request } = await createTestApp();
    const loginRes = await request('/admin/auth/login', {
      method: 'POST',
      json: { username: 'admin', password: PASSWORD },
    });
    const adminToken = loginRes.json.data.accessToken;

    // 1. Default SHG creation omits durationWeeks/endDate -> defaults to 50 weeks, Sunday-aligned
    const defaultCreate = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        name: 'Default 50W SHG',
        state: 'Bihar',
        district: 'Vaishali',
        block: 'Rajapakar',
        panchayat: 'Berai',
        village: 'Damodarpur',
        meetingDay: 'Wednesday',
        startDate: '2026-04-08',
      },
    });
    expect(defaultCreate.status).toBe(201);
    expect(defaultCreate.json.data.cycle.durationWeeks).toBe(50);
    expect(defaultCreate.json.data.cycle.endDate).toBe('2027-03-21');

    // 2. Monday-meeting SHG currently in Week 50 (Mon..Sun of current week)
    const todayIST = todayInTimezone('Asia/Kolkata');
    const thisMonday = getMondayOfWeekYMD(todayIST);
    const week50StartDate = addDays(thisMonday, -49 * 7);
    const week50EndDate = addDays(thisMonday, 6);

    const w50Shg = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        name: 'Week 50 Active SHG',
        state: 'Bihar',
        district: 'Vaishali',
        block: 'Rajapakar',
        panchayat: 'Berai',
        village: 'Damodarpur',
        meetingDay: 'Monday',
        startDate: week50StartDate,
        operator: {
          username: 'w50_shg_op',
          password: 'password123',
          fullName: 'W50 Operator',
          role: 'shg',
        },
      },
    });
    expect(w50Shg.status).toBe(201);
    expect(w50Shg.json.data.cycle.durationWeeks).toBe(50);
    expect(w50Shg.json.data.cycle.endDate).toBe(week50EndDate);

    const w50GroupId = w50Shg.json.data.group.id;
    const w50MemberRes = await request(`/admin/master/shg/${w50GroupId}/members`, {
      method: 'POST',
      token: adminToken,
      json: { hhNo: 'HH-W50-1', name: 'Asha Devi' },
    });
    const w50MemberId = w50MemberRes.json.data.id;

    const w50Login = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'w50_shg_op', password: 'password123' },
    });
    const w50Token = w50Login.json.data.accessToken;

    const w50Profile = await request('/v1/group', { token: w50Token });
    expect(w50Profile.status).toBe(200);
    expect(w50Profile.json.data.cycle.isCycleEndWeek).toBe(true);
    expect(w50Profile.json.data.cycle.isPastCycleEnd).toBe(false);
    expect(w50Profile.json.data.cycle.pwaEntryDisabled).toBe(false);

    // Current Week 50 allows Loan, Repayment, and Deposit on todayIST (even if today != Monday)
    const w50Loan = await request('/v1/loans', {
      method: 'POST',
      token: w50Token,
      json: {
        memberId: w50MemberId,
        date: todayIST,
        stamps: [{ shape: 'circle' }], // 1000
      },
    });
    expect(w50Loan.status).toBe(201);

    const w50Rep = await request('/v1/repayments', {
      method: 'POST',
      token: w50Token,
      json: {
        loanId: w50Loan.json.data.id,
        date: todayIST,
        stamps: [],
        principalAmounts: [200],
      },
    });
    expect(w50Rep.status).toBe(201);

    const w50Dep = await request('/v1/deposits', {
      method: 'POST',
      token: w50Token,
      json: {
        date: todayIST,
        items: [{ memberId: w50MemberId, stamps: 2 }],
      },
    });
    expect(w50Dep.status).toBe(201);

    const w50ProfileAfter = await request('/v1/group', { token: w50Token });
    expect(w50ProfileAfter.json.data.cycle.depositsPaused).toBe(true);
    expect(w50ProfileAfter.json.data.cycle.pwaEntryDisabled).toBe(false);

    // 3. SHG in Week 51+ (even if DB cycle row says durationWeeks = 52!) locks ALL PWA entries
    const week51StartDate = addDays(thisMonday, -50 * 7);
    const week52LegacyEndDate = addDays(thisMonday, 13);

    const w51Shg = await request('/admin/master/shg', {
      method: 'POST',
      token: adminToken,
      json: {
        name: 'Week 51 Locked SHG',
        state: 'Bihar',
        district: 'Vaishali',
        block: 'Rajapakar',
        panchayat: 'Berai',
        village: 'Damodarpur',
        meetingDay: 'Monday',
        startDate: week51StartDate,
        endDate: week52LegacyEndDate,
        durationWeeks: 52,
        operator: {
          username: 'w51_shg_op',
          password: 'password123',
          fullName: 'W51 Operator',
          role: 'shg',
        },
      },
    });
    expect(w51Shg.status).toBe(201);
    const w51GroupId = w51Shg.json.data.group.id;

    const w51MemberRes = await request(`/admin/master/shg/${w51GroupId}/members`, {
      method: 'POST',
      token: adminToken,
      json: { hhNo: 'HH-W51-1', name: 'Sita Devi' },
    });
    const w51MemberId = w51MemberRes.json.data.id;

    // Seed an active loan directly so repayment can also be attempted after Week 50
    const [w51Cycle] = await db
      .select()
      .from(cycles)
      .where(and(eq(cycles.groupId, w51GroupId), eq(cycles.isCurrent, true)));
    await db
      .update(cycles)
      .set({ totalLoan: 1000, totalOutstanding: 1000, totalNumberOfLoans: 1 })
      .where(eq(cycles.id, w51Cycle.id));
    await db
      .update(memberCycle)
      .set({ totalLoan: 1000, totalOutstanding: 1000, totalNumberOfLoans: 1 })
      .where(and(eq(memberCycle.cycleId, w51Cycle.id), eq(memberCycle.memberId, w51MemberId)));
    const [seededLoan] = await db
      .insert(loans)
      .values({
        groupId: w51GroupId,
        memberId: w51MemberId,
        cycleId: w51Cycle.id,
        loanNo: 1,
        principalAmount: 1000,
        date: addDays(thisMonday, -14),
        monthlyInterestRate: '0.0200',
        status: 'active',
        approvalStatus: 'approved',
      })
      .returning();

    const w51Login = await request('/v1/auth/login', {
      method: 'POST',
      json: { username: 'w51_shg_op', password: 'password123' },
    });
    const w51Token = w51Login.json.data.accessToken;

    const w51Group = await request('/v1/group', { token: w51Token });
    expect(w51Group.status).toBe(200);
    expect(w51Group.json.data.cycle.effectiveMaxWeeks).toBe(50);
    expect(w51Group.json.data.cycle.isPastCycleEnd).toBe(true);
    expect(w51Group.json.data.cycle.pwaEntryDisabled).toBe(true);
    expect(w51Group.json.data.cycle.depositsPaused).toBe(true);

    const w51Snapshot = await request('/v1/snapshot', { token: w51Token });
    expect(w51Snapshot.status).toBe(200);
    expect(w51Snapshot.json.data.groupProfile.cycle.pwaEntryDisabled).toBe(true);

    const pastDateInW50 = addDays(thisMonday, -3);
    // All 3 PWA entry endpoints must fail with 422 CYCLE_LIMIT_REACHED once cycle has passed Week 50
    const depBlocked = await request('/v1/deposits', {
      method: 'POST',
      token: w51Token,
      json: { date: todayIST, items: [{ memberId: w51MemberId, stamps: 1 }] },
    });
    expect(depBlocked.status).toBe(422);
    expect(depBlocked.json.error.code).toBe('CYCLE_LIMIT_REACHED');

    const depBackdatedBlocked = await request('/v1/deposits', {
      method: 'POST',
      token: w51Token,
      json: { date: pastDateInW50, items: [{ memberId: w51MemberId, stamps: 1 }] },
    });
    expect(depBackdatedBlocked.status).toBe(422);
    expect(depBackdatedBlocked.json.error.code).toBe('CYCLE_LIMIT_REACHED');

    const loanBlocked = await request('/v1/loans', {
      method: 'POST',
      token: w51Token,
      json: { memberId: w51MemberId, date: todayIST, stamps: [{ shape: 'pentagon' }] },
    });
    expect(loanBlocked.status).toBe(422);
    expect(loanBlocked.json.error.code).toBe('CYCLE_LIMIT_REACHED');

    const repBlocked = await request('/v1/repayments', {
      method: 'POST',
      token: w51Token,
      json: { loanId: seededLoan.id, date: todayIST, stamps: [], principalAmounts: [200] },
    });
    expect(repBlocked.status).toBe(422);
    expect(repBlocked.json.error.code).toBe('CYCLE_LIMIT_REACHED');
  });
});

