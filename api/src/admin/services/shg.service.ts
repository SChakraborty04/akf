import { and, asc, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  cycles,
  depositItems,
  deposits,
  groups,
  ledgerEntries,
  loanShapes,
  loanStamps,
  loans,
  locations,
  memberCycle,
  members,
  repaymentStamps,
  repayments,
  systemSettings,
  users,
} from '../../db/schema';
import { notFound, unprocessable } from '../../lib/errors';
import { DEFAULT_CYCLE_WEEKS, addDays, currentCycleWeek, getMondayOfWeekYMD, getWeekdayNameYMD, todayInTimezone } from '../../lib/dates';
import { hashPassword } from '../../lib/password';
import { DEFAULT_SHAPES } from '../../db/seed';
import { ensureMemberCycleRows } from '../../services/cycle-totals.service';

export type ShgFilters = {
  state?: string;
  district?: string;
  block?: string;
  panchayat?: string;
  village?: string;
  search?: string;
  isActive?: boolean;
  accessibleGroupIds?: string[];
};

export type CreateShgInput = {
  name: string;
  hindiName?: string;
  address?: string;
  state: string;
  district: string;
  block: string;
  panchayat: string;
  village?: string;
  tola?: string;
  stampValue?: number;
  maxStampsPerMember?: number;
  monthlyInterestRate?: string;
  repaymentStampRate?: string;
  maxLoanAmount?: number;
  approvalRequired?: boolean;
  meetingDay?: string;
  cycleNo?: number;
  startDate?: string;
  endDate?: string;
  durationWeeks?: number;
  // Operator / SHG Field User credentials (optional)
  operatorUsername?: string;
  operatorPassword?: string;
  operatorFullName?: string;
  operatorRole?: 'shg' | 'operator';
};

export type CreateMemberInput = {
  hhNo: string;
  name: string;
  husbandName?: string;
  idNo?: string;
  age?: number;
  caste?: string;
  mobileNo?: string;
  education?: string;
  agriLandAcres?: string;
  irrigatedLandAcres?: string;
  goatCount?: number;
  animalCount?: number;
  familySize?: number;
  incomeSource?: string;
  joinedOn?: string;
};

/**
 * Returns distinct location options for cascading filters:
 * State -> District -> Block -> Panchayat -> Village
 * Combines entries from master `locations` table and registered `groups`.
 */
export async function listLocations(db: Db) {
  const [groupRows, masterRows] = await Promise.all([
    db
      .select({
        state: groups.state,
        district: groups.district,
        block: groups.block,
        panchayat: groups.panchayat,
        village: groups.village,
      })
      .from(groups)
      .where(eq(groups.isActive, true)),
    db
      .select({
        state: locations.state,
        district: locations.district,
        block: locations.block,
        panchayat: locations.panchayat,
        village: locations.village,
      })
      .from(locations)
      .where(eq(locations.isActive, true)),
  ]);

  const allRows = [...groupRows, ...masterRows];

  const states = [...new Set(allRows.map((r) => r.state).filter(Boolean))].sort();
  const districts = [...new Set(allRows.map((r) => r.district).filter(Boolean))].sort();
  const blocks = [...new Set(allRows.map((r) => r.block).filter(Boolean))].sort();
  const panchayats = [...new Set(allRows.map((r) => r.panchayat).filter(Boolean))].sort();
  const villages = [...new Set(allRows.map((r) => r.village).filter(Boolean))].sort() as string[];

  // Build cascading tree:
  // - hierarchy: { [state]: { [district]: { [block]: string[] (panchayats) } } }
  // - villageHierarchy: { [state]: { [district]: { [block]: { [panchayat]: string[] (villages) } } } }
  const hierarchy: Record<string, Record<string, Record<string, string[]>>> = {};
  const villageHierarchy: Record<string, Record<string, Record<string, Record<string, string[]>>>> = {};
  const villageMap: Record<string, string[]> = {};

  for (const r of allRows) {
    if (!r.state || !r.district || !r.block || !r.panchayat) continue;
    if (!hierarchy[r.state]) hierarchy[r.state] = {};
    if (!hierarchy[r.state][r.district]) hierarchy[r.state][r.district] = {};
    if (!hierarchy[r.state][r.district][r.block]) hierarchy[r.state][r.district][r.block] = [];
    if (!hierarchy[r.state][r.district][r.block].includes(r.panchayat)) {
      hierarchy[r.state][r.district][r.block].push(r.panchayat);
    }

    if (!villageHierarchy[r.state]) villageHierarchy[r.state] = {};
    if (!villageHierarchy[r.state][r.district]) villageHierarchy[r.state][r.district] = {};
    if (!villageHierarchy[r.state][r.district][r.block]) villageHierarchy[r.state][r.district][r.block] = {};
    if (!villageHierarchy[r.state][r.district][r.block][r.panchayat]) {
      villageHierarchy[r.state][r.district][r.block][r.panchayat] = [];
    }

    if (r.village) {
      if (!villageHierarchy[r.state][r.district][r.block][r.panchayat].includes(r.village)) {
        villageHierarchy[r.state][r.district][r.block][r.panchayat].push(r.village);
      }
      if (!villageMap[r.panchayat]) villageMap[r.panchayat] = [];
      if (!villageMap[r.panchayat].includes(r.village)) {
        villageMap[r.panchayat].push(r.village);
      }
    }
  }

  for (const st of Object.keys(hierarchy)) {
    for (const dst of Object.keys(hierarchy[st])) {
      for (const blk of Object.keys(hierarchy[st][dst])) {
        hierarchy[st][dst][blk].sort();
        for (const pan of Object.keys(villageHierarchy[st][dst][blk] || {})) {
          villageHierarchy[st][dst][blk][pan].sort();
        }
      }
    }
  }
  for (const pan of Object.keys(villageMap)) {
    villageMap[pan].sort();
  }

  return { states, districts, blocks, panchayats, villages, hierarchy, villageHierarchy, villageMap };
}

/**
 * Lists SHGs with administrative location filters and live metrics.
 */
export async function listAdminGroups(db: Db, filters: ShgFilters = {}) {
  const conds: (SQL | undefined)[] = [];

  if (filters.state) conds.push(eq(groups.state, filters.state));
  if (filters.district) conds.push(eq(groups.district, filters.district));
  if (filters.block) conds.push(eq(groups.block, filters.block));
  if (filters.panchayat) conds.push(eq(groups.panchayat, filters.panchayat));
  if (filters.village) conds.push(eq(groups.village, filters.village));
  if (filters.isActive !== undefined) conds.push(eq(groups.isActive, filters.isActive));
  if (filters.accessibleGroupIds) {
    if (filters.accessibleGroupIds.length === 0) return [];
    conds.push(inArray(groups.id, filters.accessibleGroupIds));
  }
  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    conds.push(
      or(
        ilike(groups.name, q),
        ilike(groups.hindiName, q),
        ilike(groups.village, q),
        ilike(groups.tola, q),
        ilike(groups.address, q),
      ),
    );
  }

  const whereClause = conds.length > 0 ? and(...conds) : undefined;
  const groupRows = await db
    .select()
    .from(groups)
    .where(whereClause)
    .orderBy(desc(groups.createdAt));

  if (groupRows.length === 0) return [];

  const groupIds = groupRows.map((g) => g.id);

  // Run member counts and current cycles in parallel
  const today = todayInTimezone('Asia/Kolkata');
  const [memberCounts, cycleRows] = await Promise.all([
    db
      .select({ groupId: members.groupId, total: count() })
      .from(members)
      .where(and(inArray(members.groupId, groupIds), eq(members.isActive, true)))
      .groupBy(members.groupId),
    db
      .select()
      .from(cycles)
      .where(and(inArray(cycles.groupId, groupIds), eq(cycles.isCurrent, true))),
  ]);
  const memberCountMap = new Map(memberCounts.map((m) => [m.groupId, m.total]));
  const cycleMap = new Map(cycleRows.map((c) => [c.groupId, c]));

  return groupRows.map((g) => {
    const cycle = cycleMap.get(g.id);
    return {
      ...g,
      memberCount: memberCountMap.get(g.id) ?? 0,
      totalDeposits: cycle?.totalDeposit ?? 0,
      activeLoanAmount: cycle?.totalOutstanding ?? 0,
      activeLoanCount: cycle?.totalNumberOfLoans ?? 0,
      currentCycle: cycle
        ? { ...cycle, currentWeek: currentCycleWeek(cycle.startDate, cycle.durationWeeks, today) }
        : null,
    };
  });
}

/**
 * Single SHG detail with full members (+ `member_cycle` totals), current cycle, shapes, and users.
 */
export async function getAdminGroupDetail(db: Db, groupId: string) {
  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) throw notFound('Group');

  const today = todayInTimezone('Asia/Kolkata');
  const [memberList, shapeList, cycleList, userList] = await Promise.all([
    db.select().from(members).where(eq(members.groupId, groupId)).orderBy(members.hhNo),
    db
      .select()
      .from(loanShapes)
      .where(eq(loanShapes.groupId, groupId))
      .orderBy(asc(loanShapes.sortOrder), asc(loanShapes.value)),
    db.select().from(cycles).where(eq(cycles.groupId, groupId)).orderBy(desc(cycles.cycleNo)),
    db
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        lastLoginAt: users.lastLoginAt,
      })
      .from(users)
      .where(eq(users.groupId, groupId)),
  ]);

  const activeCycle = cycleList.find((c) => c.isCurrent) ?? null;
  const mcRows = activeCycle
    ? await db.select().from(memberCycle).where(eq(memberCycle.cycleId, activeCycle.id))
    : [];
  const mcByMemberId = new Map(mcRows.map((r) => [r.memberId, r]));

  const membersWithCycle = memberList.map((m) => {
    const mc = mcByMemberId.get(m.id);
    return {
      ...m,
      cycleStats: mc
        ? {
            cycleId: mc.cycleId,
            totalDeposit: mc.totalDeposit,
            totalStamps: mc.totalStamps,
            totalNumberOfLoans: mc.totalNumberOfLoans,
            totalLoan: mc.totalLoan,
            totalOutstanding: mc.totalOutstanding,
            interestOutstanding: mc.interestOutstanding ?? 0,
            principalOutstanding: Math.max(0, mc.totalOutstanding - (mc.interestOutstanding ?? 0)),
            totalRepaymentsPrincipal: mc.totalRepaymentsPrincipal,
            totalRepaymentsInterest: mc.totalRepaymentsInterest,
            currentBalance: mc.currentBalance,
          }
        : null,
    };
  });

  return {
    ...group,
    members: membersWithCycle,
    shapes: shapeList,
    cycles: cycleList,
    currentCycle: activeCycle
      ? { ...activeCycle, currentWeek: currentCycleWeek(activeCycle.startDate, activeCycle.durationWeeks, today) }
      : null,
    users: userList,
  };
}

/**
 * Creates a brand new SHG atomically:
 * 1. Inserts group row with location hierarchy & validation rules
 * 2. Creates Cycle 1 (50 weeks by default)
 * 3. Seeds loan shapes
 * 4. Creates operator login account with hashed password
 */
export async function createAdminGroup(tx: Db, input: CreateShgInput) {
  let operatorUser: { id: string; username: string; fullName: string } | null = null;

  if (input.operatorUsername?.trim() && input.operatorPassword) {
    const normalizedUsername = input.operatorUsername.trim().toLowerCase();
    const [existingUser] = await tx.select({ id: users.id }).from(users).where(eq(users.username, normalizedUsername)).limit(1);
    if (existingUser) {
      throw unprocessable('Username already in use', 'USERNAME_TAKEN', { username: normalizedUsername });
    }
  }

  const needsSystemDefaults =
    input.maxLoanAmount === undefined ||
    input.stampValue === undefined ||
    input.maxStampsPerMember === undefined ||
    input.monthlyInterestRate === undefined ||
    input.approvalRequired === undefined;

  let settingsMap = new Map<string, string>();
  if (needsSystemDefaults) {
    const settingRows = await tx.select().from(systemSettings);
    settingsMap = new Map(settingRows.map((s) => [s.key, s.value]));
  }

  const defaultMaxLoan = Number(settingsMap.get('default_max_loan_amount')) || 50000;
  const defaultStampVal = Number(settingsMap.get('default_stamp_value')) || 50;
  const defaultMaxStamps = Number(settingsMap.get('default_max_stamps_per_meeting')) || 5;
  const defaultInterest = settingsMap.get('global_interest_rate') || '0.0200';
  const defaultApproval = (settingsMap.get('require_transaction_approval') ?? 'true') === 'true';

  const resolvedMaxLoan =
    input.maxLoanAmount !== undefined && Number.isFinite(Number(input.maxLoanAmount)) && Number(input.maxLoanAmount) > 0
      ? Math.round(Number(input.maxLoanAmount))
      : defaultMaxLoan;

  const today = todayInTimezone('Asia/Kolkata');
  const cycleStartDate =
    input.startDate && /^\d{4}-\d{2}-\d{2}$/.test(input.startDate) ? input.startDate : today;
  const durationWeeks =
    input.durationWeeks !== undefined && Number(input.durationWeeks) > 0
      ? Math.round(Number(input.durationWeeks))
      : DEFAULT_CYCLE_WEEKS;
  const cycleNo =
    input.cycleNo !== undefined && Number(input.cycleNo) > 0 ? Math.round(Number(input.cycleNo)) : 1;
  const cycleEndDate =
    input.endDate && /^\d{4}-\d{2}-\d{2}$/.test(input.endDate)
      ? input.endDate
      : addDays(getMondayOfWeekYMD(cycleStartDate), durationWeeks * 7 - 1);
  if (cycleEndDate < cycleStartDate) {
    throw unprocessable('Cycle endDate must be on or after startDate', 'INVALID_DATE');
  }
  const resolvedMeetingDay = input.meetingDay?.trim() || getWeekdayNameYMD(cycleStartDate);

  const [group] = await tx
    .insert(groups)
    .values({
      name: input.name.trim(),
      hindiName: input.hindiName?.trim() || null,
      address: input.address?.trim() || null,
      state: input.state.trim(),
      district: input.district.trim(),
      block: input.block.trim(),
      panchayat: input.panchayat.trim(),
      village: input.village?.trim() || input.panchayat.trim(),
      tola: input.tola?.trim() || null,
      stampValue: input.stampValue ?? defaultStampVal,
      maxStampsPerMember: input.maxStampsPerMember ?? defaultMaxStamps,
      maxLoanAmount: resolvedMaxLoan,
      approvalRequired: input.approvalRequired ?? defaultApproval,
      monthlyInterestRate: input.monthlyInterestRate ?? defaultInterest,
      repaymentStampRate: input.repaymentStampRate ?? '0.0200',
      meetingDay: resolvedMeetingDay,
    })
    .returning();

  const [createdCycle] = await tx
    .insert(cycles)
    .values({
      groupId: group.id,
      cycleNo,
      startDate: cycleStartDate,
      endDate: cycleEndDate,
      durationWeeks,
      isCurrent: true,
    })
    .returning();

  // Seed standard loan / interest shapes
  await tx.insert(loanShapes).values(DEFAULT_SHAPES.map((s) => ({ ...s, groupId: group.id })));

  // Provision SHG PWA user if credentials provided (defaults to canonical `shg` role)
  let provisionedUser: { id: string; username: string; fullName: string; role: string } | null = null;
  if (input.operatorUsername?.trim() && input.operatorPassword) {
    const normalizedUsername = input.operatorUsername.trim().toLowerCase();
    const passwordHash = await hashPassword(input.operatorPassword);
    const resolvedRole = input.operatorRole === 'operator' ? 'operator' : 'shg';
    const [user] = await tx
      .insert(users)
      .values({
        groupId: group.id,
        assignedGroupIds: [group.id],
        username: normalizedUsername,
        passwordHash,
        fullName: input.operatorFullName?.trim() || `${group.name} User`,
        role: resolvedRole,
        language: 'en',
      })
      .returning();
    provisionedUser = {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
    };
    operatorUser = { id: user.id, username: user.username, fullName: user.fullName };
  }

  return {
    group,
    cycle: {
      ...createdCycle,
      currentWeek: currentCycleWeek(cycleStartDate, durationWeeks, today),
    },
    operator: provisionedUser ?? operatorUser,
  };
}

export type UpdateShgShapeInput = {
  id?: string;
  code?: string;
  name: string;
  value: number;
  color?: string | null;
  sortOrder?: number;
  isActive?: boolean;
};

/**
 * Updates an SHG profile, location, validation rules, and optional loan shapes.
 */
export async function updateAdminGroup(
  tx: Db,
  groupId: string,
  patch: Partial<{
    name: string;
    hindiName: string;
    address: string;
    state: string;
    district: string;
    block: string;
    panchayat: string;
    village: string;
    tola: string;
    stampValue: number;
    maxStampsPerMember: number;
    maxLoanAmount: number;
    approvalRequired: boolean;
    monthlyInterestRate: string;
    repaymentStampRate: string;
    meetingDay: string;
    isActive: boolean;
    shapes: UpdateShgShapeInput[];
  }>,
) {
  const [existingGroup] = await tx.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!existingGroup) throw notFound('Group');

  const now = new Date();
  const groupUpdates: Record<string, any> = { updatedAt: now };

  if (patch.name !== undefined) {
    const trimmed = String(patch.name).trim();
    if (!trimmed) throw unprocessable('SHG name cannot be empty', 'INVALID_NAME');
    groupUpdates.name = trimmed;
  }
  if (patch.hindiName !== undefined) groupUpdates.hindiName = patch.hindiName ? String(patch.hindiName).trim() : null;
  if (patch.address !== undefined) groupUpdates.address = patch.address ? String(patch.address).trim() : null;
  if (patch.state !== undefined) groupUpdates.state = String(patch.state).trim();
  if (patch.district !== undefined) groupUpdates.district = String(patch.district).trim();
  if (patch.block !== undefined) groupUpdates.block = String(patch.block).trim();
  if (patch.panchayat !== undefined) groupUpdates.panchayat = String(patch.panchayat).trim();
  if (patch.village !== undefined) groupUpdates.village = patch.village ? String(patch.village).trim() : null;
  if (patch.tola !== undefined) groupUpdates.tola = patch.tola ? String(patch.tola).trim() : null;

  if (patch.stampValue !== undefined) {
    const val = Math.round(Number(patch.stampValue));
    if (!Number.isFinite(val) || val <= 0) {
      throw unprocessable('Savings stamp value must be greater than 0', 'INVALID_STAMP_VALUE');
    }
    groupUpdates.stampValue = val;
  }

  if (patch.maxStampsPerMember !== undefined) {
    const val = Math.round(Number(patch.maxStampsPerMember));
    if (!Number.isFinite(val) || val <= 0) {
      throw unprocessable('Max stamps per member must be at least 1', 'INVALID_MAX_STAMPS');
    }
    groupUpdates.maxStampsPerMember = val;
  }

  if (patch.maxLoanAmount !== undefined) {
    const val = Math.round(Number(patch.maxLoanAmount));
    if (!Number.isFinite(val) || val <= 0) {
      throw unprocessable('Max loan limit must be greater than 0', 'INVALID_MAX_LOAN');
    }
    groupUpdates.maxLoanAmount = val;
  }

  if (patch.approvalRequired !== undefined) {
    groupUpdates.approvalRequired = Boolean(patch.approvalRequired);
  }

  if (patch.monthlyInterestRate !== undefined) {
    const num = Number(patch.monthlyInterestRate);
    if (!Number.isFinite(num) || num < 0) {
      throw unprocessable('Monthly interest rate must be 0 or greater', 'INVALID_INTEREST_RATE');
    }
    groupUpdates.monthlyInterestRate = num.toFixed(4);
  }

  if (patch.repaymentStampRate !== undefined) {
    const num = Number(patch.repaymentStampRate);
    if (!Number.isFinite(num) || num < 0) {
      throw unprocessable('Repayment stamp rate must be 0 or greater', 'INVALID_REPAYMENT_RATE');
    }
    groupUpdates.repaymentStampRate = num.toFixed(4);
  }

  if (patch.meetingDay !== undefined) {
    groupUpdates.meetingDay = patch.meetingDay ? String(patch.meetingDay).trim() : null;
  }

  if (patch.isActive !== undefined) {
    groupUpdates.isActive = Boolean(patch.isActive);
  }

  const [updated] = await tx.update(groups).set(groupUpdates).where(eq(groups.id, groupId)).returning();

  // Optional: update / add configured loan shapes atomically
  let updatedShapes;
  if (Array.isArray(patch.shapes)) {
    const activeCount = patch.shapes.filter((s) => s.isActive !== false).length;
    if (patch.shapes.length === 0 || activeCount === 0) {
      throw unprocessable('At least one active loan shape is required', 'INVALID_SHAPES');
    }

    const existingShapes = await tx
      .select()
      .from(loanShapes)
      .where(eq(loanShapes.groupId, groupId));

    const existingById = new Map(existingShapes.map((s) => [s.id, s]));
    const existingByCode = new Map(existingShapes.map((s) => [s.code.toLowerCase(), s]));
    const usedCodes = new Set(existingShapes.map((s) => s.code.toLowerCase()));

    for (let idx = 0; idx < patch.shapes.length; idx++) {
      const s = patch.shapes[idx];
      const name = String(s.name || '').trim();
      const value = Math.round(Number(s.value));
      if (!name) {
        throw unprocessable(`Shape #${idx + 1} name is required`, 'INVALID_SHAPE_NAME');
      }
      if (!Number.isFinite(value) || value <= 0) {
        throw unprocessable(`Shape "${name}" value must be greater than 0`, 'INVALID_SHAPE_VALUE');
      }

      const sortOrder = s.sortOrder !== undefined ? Number(s.sortOrder) : idx + 1;
      const color = s.color ? String(s.color).trim() : '#0d9488';
      const isActive = s.isActive !== false;

      const match =
        (s.id && existingById.get(s.id)) ||
        (s.code && existingByCode.get(String(s.code).trim().toLowerCase()));

      if (match) {
        await tx
          .update(loanShapes)
          .set({
            name,
            value,
            color,
            sortOrder,
            isActive,
            updatedAt: now,
          })
          .where(and(eq(loanShapes.id, match.id), eq(loanShapes.groupId, groupId)));
      } else {
        const baseSlug =
          (s.code ? String(s.code).trim().toLowerCase() : name.toLowerCase())
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || `shape-${idx + 1}`;
        let code = baseSlug;
        let suffix = 2;
        while (usedCodes.has(code)) {
          code = `${baseSlug}-${suffix++}`;
        }
        usedCodes.add(code);

        await tx.insert(loanShapes).values({
          groupId,
          code,
          name,
          value,
          color,
          sortOrder,
          isActive,
        });
      }
    }

    updatedShapes = await tx
      .select()
      .from(loanShapes)
      .where(eq(loanShapes.groupId, groupId))
      .orderBy(asc(loanShapes.sortOrder), asc(loanShapes.value));
  }

  return updatedShapes ? { ...updated, shapes: updatedShapes } : updated;
}

/**
 * Permanently deletes an SHG and all associated records (ledger, repayment stamps,
 * repayments, loan stamps, loans, deposit items, deposits, member_cycle, members,
 * shapes, cycles, SHG-scoped accounts, and DO assignments).
 */
export async function deleteAdminGroup(tx: Db, groupId: string, confirmName?: string) {
  const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) throw notFound('Group');

  if (confirmName !== undefined && confirmName.trim() !== group.name.trim()) {
    throw unprocessable(
      `Confirmation name does not match SHG name "${group.name}"`,
      'CONFIRMATION_MISMATCH',
    );
  }

  const [memberRows, shapeRows, loanRows, repaymentRows, depositRows] = await Promise.all([
    tx.select({ id: members.id }).from(members).where(eq(members.groupId, groupId)),
    tx.select({ id: loanShapes.id }).from(loanShapes).where(eq(loanShapes.groupId, groupId)),
    tx.select({ id: loans.id }).from(loans).where(eq(loans.groupId, groupId)),
    tx.select({ id: repayments.id }).from(repayments).where(eq(repayments.groupId, groupId)),
    tx.select({ id: deposits.id }).from(deposits).where(eq(deposits.groupId, groupId)),
  ]);

  const memberIds = memberRows.map((m) => m.id);
  const shapeIds = shapeRows.map((s) => s.id);
  const loanIds = loanRows.map((l) => l.id);
  const repaymentIds = repaymentRows.map((r) => r.id);
  const depositIds = depositRows.map((d) => d.id);

  // 1. Delete grandchild stamp/item rows first so `onDelete: 'restrict'` on shapeId / memberId never fails
  const repStampConds = [];
  if (repaymentIds.length > 0) repStampConds.push(inArray(repaymentStamps.repaymentId, repaymentIds));
  if (shapeIds.length > 0) repStampConds.push(inArray(repaymentStamps.shapeId, shapeIds));
  if (repStampConds.length > 0) {
    await tx.delete(repaymentStamps).where(or(...repStampConds));
  }

  const loanStampConds = [];
  if (loanIds.length > 0) loanStampConds.push(inArray(loanStamps.loanId, loanIds));
  if (shapeIds.length > 0) loanStampConds.push(inArray(loanStamps.shapeId, shapeIds));
  if (loanStampConds.length > 0) {
    await tx.delete(loanStamps).where(or(...loanStampConds));
  }

  const depItemConds = [];
  if (depositIds.length > 0) depItemConds.push(inArray(depositItems.depositId, depositIds));
  if (memberIds.length > 0) depItemConds.push(inArray(depositItems.memberId, memberIds));
  if (depItemConds.length > 0) {
    await tx.delete(depositItems).where(or(...depItemConds));
  }

  // 2. Delete ledger and primary financial rows in topological order
  const ledgerConds: SQL[] = [eq(ledgerEntries.groupId, groupId)];
  if (memberIds.length > 0) ledgerConds.push(inArray(ledgerEntries.memberId, memberIds));
  await tx.delete(ledgerEntries).where(or(...ledgerConds));

  const repaymentConds: SQL[] = [eq(repayments.groupId, groupId)];
  if (memberIds.length > 0) repaymentConds.push(inArray(repayments.memberId, memberIds));
  if (loanIds.length > 0) repaymentConds.push(inArray(repayments.loanId, loanIds));
  await tx.delete(repayments).where(or(...repaymentConds));

  const loanConds: SQL[] = [eq(loans.groupId, groupId)];
  if (memberIds.length > 0) loanConds.push(inArray(loans.memberId, memberIds));
  await tx.delete(loans).where(or(...loanConds));

  await tx.delete(deposits).where(eq(deposits.groupId, groupId));

  // 3. Delete cycle & member hierarchy rows
  const mcConds: SQL[] = [eq(memberCycle.groupId, groupId)];
  if (memberIds.length > 0) mcConds.push(inArray(memberCycle.memberId, memberIds));
  await tx.delete(memberCycle).where(or(...mcConds));

  await tx.delete(members).where(eq(members.groupId, groupId));
  await tx.delete(loanShapes).where(eq(loanShapes.groupId, groupId));
  await tx.delete(cycles).where(eq(cycles.groupId, groupId));

  // 4. Delete SHG-scoped accounts (shg/operator) while preserving DO / admin / viewer accounts
  await tx
    .delete(users)
    .where(and(eq(users.groupId, groupId), inArray(users.role, ['operator', 'shg'])));

  // 5. Scrub deleted groupId from DO & remaining users' `groupId` and `assignedGroupIds`
  const affectedUsers = await tx
    .select({
      id: users.id,
      role: users.role,
      groupId: users.groupId,
      assignedGroupIds: users.assignedGroupIds,
    })
    .from(users)
    .where(or(eq(users.groupId, groupId), sql`${groupId}::text = ANY(${users.assignedGroupIds})`));

  for (const u of affectedUsers) {
    const nextIds = (u.assignedGroupIds || []).filter((id) => id !== groupId);
    const nextGroupId = u.role === 'do' ? (nextIds.length === 1 ? nextIds[0] : null) : null;
    await tx
      .update(users)
      .set({
        assignedGroupIds: nextIds,
        groupId: nextGroupId,
      })
      .where(eq(users.id, u.id));
  }

  // 6. Delete the SHG itself
  await tx.delete(groups).where(eq(groups.id, groupId));

  return { deleted: true, id: groupId, name: group.name };
}

/**
 * Adds a new member to an SHG with household number uniqueness check.
 */
export async function addMemberToGroup(tx: Db, groupId: string, input: CreateMemberInput) {
  const [existingHh] = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.groupId, groupId), eq(members.hhNo, input.hhNo.trim())))
    .limit(1);
  if (existingHh) {
    throw unprocessable(`Member with Household No ${input.hhNo} already exists in this SHG`, 'DUPLICATE_HH_NO', {
      hhNo: input.hhNo,
    });
  }

  const [member] = await tx
    .insert(members)
    .values({
      groupId,
      hhNo: input.hhNo.trim(),
      name: input.name.trim(),
      husbandName: input.husbandName?.trim() || null,
      idNo: input.idNo?.trim() || null,
      age: input.age ?? null,
      caste: input.caste?.trim() || null,
      mobileNo: input.mobileNo?.trim() || null,
      education: input.education?.trim() || null,
      agriLandAcres: input.agriLandAcres ?? null,
      irrigatedLandAcres: input.irrigatedLandAcres ?? null,
      goatCount: input.goatCount ?? 0,
      animalCount: input.animalCount ?? 0,
      familySize: input.familySize ?? null,
      incomeSource: input.incomeSource?.trim() || null,
      joinedOn: input.joinedOn || new Date().toISOString().slice(0, 10),
    })
    .returning();

  await ensureMemberCycleRows(tx, groupId);

  return member;
}

/**
 * Bulk imports members from structured JSON or parsed Excel array.
 */
export async function bulkImportMembers(tx: Db, groupId: string, rows: Record<string, any>[]) {
  const results = {
    total: rows.length,
    imported: 0,
    errors: [] as { row: number; error: string; data?: any }[],
  };

  const [group] = await tx.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) throw notFound('Group');

  const existingHh = new Set(
    (await tx.select({ hhNo: members.hhNo }).from(members).where(eq(members.groupId, groupId))).map((m) => m.hhNo),
  );

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const hhNo = String(r.hhNo || r['Household No'] || r['HH No'] || `HH-${100 + i + 1}`).trim();
    const name = String(r.name || r['Member Name'] || r['Name'] || '').trim();

    if (!name) {
      results.errors.push({ row: i + 1, error: 'Member name is required', data: r });
      continue;
    }

    if (existingHh.has(hhNo)) {
      results.errors.push({ row: i + 1, error: `Household No ${hhNo} already exists in this SHG`, data: r });
      continue;
    }

    try {
      await tx.insert(members).values({
        groupId,
        hhNo,
        name,
        husbandName: String(r.husbandName || r['Husband Name'] || r['Spouse'] || '').trim() || null,
        idNo: String(r.idNo || r['Aadhaar'] || r['ID No'] || '').trim() || null,
        mobileNo: String(r.mobileNo || r['Mobile'] || r['Phone'] || '').trim() || null,
        age: Number(r.age || r['Age']) || null,
        caste: String(r.caste || r['Caste'] || '').trim() || null,
        education: String(r.education || r['Education'] || '').trim() || null,
        incomeSource: String(r.incomeSource || r['Occupation'] || r['Income Source'] || '').trim() || null,
        joinedOn: String(r.joinedOn || r['Join Date'] || new Date().toISOString().slice(0, 10)),
      });
      existingHh.add(hhNo);
      results.imported++;
    } catch (err: any) {
      results.errors.push({ row: i + 1, error: err.message || 'Insert error', data: r });
    }
  }

  if (results.imported > 0) {
    await ensureMemberCycleRows(tx, groupId);
  }

  return results;
}
