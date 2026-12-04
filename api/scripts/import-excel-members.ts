/**
 * Idempotent Excel/CSV SHG + Member + member_cycle + cycles importer.
 *
 * Reads exported CSVs from Rajapakar (Vaishali) and Sakra/Bandra (Muzaffarpur):
 *   bun run scripts/import-excel-members.ts [--apply]
 *
 * Defaults to dry-run mode (prints full verification summary without DB writes).
 */
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import dotenv from 'dotenv';
import { drizzle } from 'drizzle-orm/neon-http';
import { neon } from '@neondatabase/serverless';
import * as schema from '../src/db/schema';
import { DEFAULT_SHAPES } from '../src/db/seed';
import { addDays } from '../src/lib/dates';

dotenv.config({ path: '.dev.vars' });

const DEFAULT_RAJ_CSV =
  '/Users/sandipanchakraborty/.gemini/antigravity/brain/f2fc38b1-c132-429f-aee4-6fce947cb425/scratch/shg_data_Rajapakar.csv';
const DEFAULT_SAK_CSV =
  '/Users/sandipanchakraborty/.gemini/antigravity/brain/f2fc38b1-c132-429f-aee4-6fce947cb425/scratch/shg_data_Sakra.csv';

type CsvRow = Record<string, string>;

function parseCsv(content: string): CsvRow[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const out: CsvRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.every((c) => c.trim() === '')) continue;
    const obj: CsvRow = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = (r[j] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

function norm(s: string | undefined): string {
  return (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function titleCase(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => {
      if (!w) return w;
      if (w.toLowerCase() === 'shg') return 'SHG';
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');
}

function cleanGroupKey(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*\+\s*$/, '')
    .trim()
    .toLowerCase();
}

function formatGroupName(raw: string): string {
  const noPlus = raw.trim().replace(/\s+/g, ' ').replace(/\s*\+\s*$/, '').trim();
  return titleCase(noPlus);
}

function parseIntSafe(raw: string | undefined): number {
  const s = (raw ?? '').trim().replace(/¹/g, '1');
  if (!s) return 0;
  const upper = s.toUpperCase();
  if (upper === 'O' || upper === 'OO' || upper === 'NO' || upper === 'P' || upper === 'NIL' || upper === 'NA' || upper === '-') {
    return 0;
  }
  if (/^0+[A-Za-z]+$/.test(s)) return 0; // e.g. '00j'
  const stripped = s.replace(/,/g, '').replace(/\s+/g, '');
  if (/^\d+(?:\.\d+)?$/.test(stripped)) {
    return Math.round(Number(stripped));
  }
  // Mixed text like '3 cow 2buffalow' or '1 Buffalow'
  const nums = s.match(/\d+/g);
  if (nums) {
    return nums.reduce((sum, n) => sum + Number(n), 0);
  }
  return 0;
}

function parseAge(raw: string | undefined): number | null {
  const n = parseIntSafe(raw);
  if (n >= 15 && n <= 100) return n;
  return null;
}

function cleanMobile(raw: string | undefined): string | null {
  const s = (raw ?? '').trim().replace(/¹/g, '1').replace(/\D/g, '');
  if (!s || s === '0') return null;
  return s;
}

function parseCycleNo(raw: string | undefined): number {
  const m = (raw ?? '').match(/\d+/);
  return m ? Math.max(1, Number(m[0])) : 1;
}

function excelSerialToYmd(raw: string | undefined): string | null {
  const n = Number((raw ?? '').trim());
  if (!Number.isFinite(n) || n < 30000) return null;
  const epoch = new Date(Date.UTC(1899, 11, 30));
  epoch.setUTCDate(epoch.getUTCDate() + Math.round(n));
  return epoch.toISOString().slice(0, 10);
}

const RAJ_EDU_MAP: Record<string, string> = {
  '1': 'Illiterate',
  '2': 'Literate',
  '3': 'Class 5th',
  '4': 'Matric',
  '5': 'Intermediate',
  '6': 'Graduation & above',
};

function cleanEducation(raw: string | undefined, isRaj: boolean): string | null {
  const s = (raw ?? '').trim();
  if (!s || s === '0' || s.toUpperCase() === 'O') return isRaj ? null : 'Illiterate';
  if (isRaj && RAJ_EDU_MAP[s]) return RAJ_EDU_MAP[s];
  return s;
}

function cleanDecimalStr(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  if (!s || s.toUpperCase() === 'O') return '0';
  const cleaned = s.replace(/,/g, '');
  return /^\d+(?:\.\d+)?$/.test(cleaned) ? cleaned : '0';
}

function getField(row: CsvRow, prefix: string): string {
  if (row[prefix] !== undefined) return row[prefix];
  const found = Object.keys(row).find((k) => k.toLowerCase().startsWith(prefix.toLowerCase()));
  return found ? row[found] : '';
}

function pickModeCashInBox(rows: CsvRow[]): number {
  const counts = new Map<number, number>();
  for (const r of rows) {
    const val = parseIntSafe(r['Loan fund: Cash in Box (Rs)']);
    if (val > 0) counts.set(val, (counts.get(val) ?? 0) + 1);
  }
  let best = 0;
  let bestCnt = -1;
  for (const [val, cnt] of counts.entries()) {
    if (cnt > bestCnt) {
      best = val;
      bestCnt = cnt;
    }
  }
  return best;
}

type PreparedMember = {
  hhNo: string;
  name: string;
  husbandName: string | null;
  age: number | null;
  education: string | null;
  caste: string | null;
  mobileNo: string | null;
  agriLandAcres: string;
  irrigatedLandAcres: string;
  goatCount: number;
  animalCount: number;
  totalStamps: number;
  totalDeposit: number;
  totalNumberOfLoans: number;
  totalLoan: number;
  totalRepaymentsPrincipal: number;
  totalRepaymentsInterest: number;
  totalOutstanding: number;
  currentBalance: number;
};

type PreparedGroupBatch = {
  source: 'Rajapakar' | 'Sakra';
  groupName: string;
  state: string;
  district: string;
  block: string;
  panchayat: string;
  village: string;
  tola: string;
  ward: string;
  cycleNo: number;
  isCurrentCycle: boolean;
  startDate: string;
  stampValue: number;
  cashInBox: number;
  matchedGroupId?: string;
  matchedCycleId?: string;
  members: PreparedMember[];
};

function prepareRajapakarBatches(
  rows: CsvRow[],
  existingGroups: {
    id: string;
    name: string;
    district: string;
    block: string;
    panchayat: string;
    village: string;
    tola: string | null;
    cycles: { id: string; cycleNo: number; startDate: string }[];
  }[],
): PreparedGroupBatch[] {
  const byKey = new Map<string, { rows: CsvRow[]; dbGroup: (typeof existingGroups)[number]; cycleNo: number }>();

  for (const r of rows) {
    const gKey = cleanGroupKey(r['Group Name']);
    const pan = norm(r['Panchayat']);
    const vil = norm(r['Village']);
    const cyc = parseCycleNo(r['Cycle']);

    const nameMatches = existingGroups.filter((g) => cleanGroupKey(g.name) === gKey);
    let chosen = nameMatches[0];
    if (nameMatches.length > 1) {
      const locMatches = nameMatches.filter((g) => norm(g.panchayat) === pan && norm(g.village) === vil);
      if (locMatches.length === 1) {
        chosen = locMatches[0];
      } else if (locMatches.length > 1) {
        chosen = locMatches.find((g) => g.cycles.some((c) => c.cycleNo === cyc)) ?? locMatches[0];
      }
    }

    if (!chosen) {
      throw new Error(`Rajapakar DB group not found for: ${r['Group Name']} (${r['Panchayat']} / ${r['Village']})`);
    }

    const cycle = chosen.cycles.find((c) => c.cycleNo === cyc) ?? chosen.cycles[0];
    const bucketKey = `${chosen.id}:${cycle?.id ?? cyc}`;
    const existing = byKey.get(bucketKey);
    if (existing) {
      existing.rows.push(r);
    } else {
      byKey.set(bucketKey, { rows: [r], dbGroup: chosen, cycleNo: cycle?.cycleNo ?? cyc });
    }
  }

  const out: PreparedGroupBatch[] = [];
  for (const { rows: grpRows, dbGroup, cycleNo } of byKey.values()) {
    const r0 = grpRows[0];
    const stampValue = parseIntSafe(r0['Value of Stamp']) || 50;
    const cashInBox = pickModeCashInBox(grpRows);
    const cycle = dbGroup.cycles.find((c) => c.cycleNo === cycleNo) ?? dbGroup.cycles[0];
    const startDate = excelSerialToYmd(r0['Date of 1st Saving']) ?? cycle?.startDate ?? '2026-04-01';

    const members: PreparedMember[] = grpRows.map((r, idx) => {
      const eduRaw = getField(r, 'Education');
      return {
        hhNo: `HH-${String(idx + 1).padStart(3, '0')}`,
        name: r['SHG+ Member Name'].trim().replace(/\s+/g, ' '),
        husbandName: r['Husband/Father Name'].trim() || null,
        age: parseAge(r['Age']),
        education: cleanEducation(eduRaw, true),
        caste: r['Caste'].trim() || null,
        mobileNo: cleanMobile(r['Mobile No.']),
        agriLandAcres: cleanDecimalStr(getField(r, 'Total  Land')),
        irrigatedLandAcres: cleanDecimalStr(r['Total Irrigated Land']),
        goatCount: parseIntSafe(r['Goat']),
        animalCount: parseIntSafe(r['Cow / Buffalo']),
        totalStamps: parseIntSafe(getField(r, 'Cumulative  no of Stamp')),
        totalDeposit: parseIntSafe(getField(r, 'Cumulative  savings')),
        totalNumberOfLoans: parseIntSafe(r['Total No. of Loan till this Month']),
        totalLoan: parseIntSafe(r['Value of Loan till this Month']),
        totalRepaymentsPrincipal: parseIntSafe(r['Value of Loan Reapid (Principal amt.)']),
        totalRepaymentsInterest: parseIntSafe(r['Value of Loan Repaid (Interest)']),
        totalOutstanding: parseIntSafe(r['Value of loans outstanding Rs']),
        currentBalance: cashInBox,
      };
    });

    out.push({
      source: 'Rajapakar',
      groupName: dbGroup.name,
      state: 'Bihar',
      district: dbGroup.district,
      block: dbGroup.block,
      panchayat: dbGroup.panchayat,
      village: dbGroup.village,
      tola: dbGroup.tola ?? '',
      ward: r0['Ward No.'].trim(),
      cycleNo,
      isCurrentCycle: true,
      startDate,
      stampValue,
      cashInBox,
      matchedGroupId: dbGroup.id,
      matchedCycleId: cycle?.id,
      members,
    });
  }

  return out;
}

function normalizeSakraRow(r: CsvRow) {
  const sno = parseIntSafe(r['S. No.']);
  let rawGroup = r['Group Name'].trim();
  if (norm(rawGroup) === 'usha devi') rawGroup = 'Laxmi shg';
  if (sno === 331 && norm(rawGroup) === 'pari') rawGroup = 'Rani';

  let block = r['Block'].trim();
  const blockLower = norm(block);
  if (['bandra', 'bandara', 'badra', 'badhte karam'].includes(blockLower)) block = 'Bandra';
  else if (['sakra', 'mora harlochan 2'].includes(blockLower)) block = 'Sakra';
  else block = titleCase(block);

  let panchayat = r['Panchayat'].trim();
  let village = r['Village'].trim();
  if (norm(panchayat) === 'harlochanpur' && cleanGroupKey(rawGroup) === 'raja ji') {
    panchayat = 'Mura Harlochanpur';
    village = 'Mura Harlochanpur';
  }

  const groupName = formatGroupName(rawGroup);
  return {
    row: r,
    sno,
    groupName,
    groupKey: cleanGroupKey(groupName),
    district: 'Muzaffarpur',
    block,
    panchayat: titleCase(panchayat),
    village: titleCase(village),
    tola: titleCase(r['Tola'].trim()),
    ward: r['Ward No.'].trim(),
  };
}

function prepareSakraBatches(rows: CsvRow[]): PreparedGroupBatch[] {
  const normalized = rows.map(normalizeSakraRow);

  // Merge by (groupKey, block, panchayat) — note Jeevan Jyoti has two cycles (Cash 75900 vs 1700)
  const buckets = new Map<string, { meta: (typeof normalized)[number]; rows: CsvRow[]; cycleNo: number }>();

  for (const item of normalized) {
    // Distinguish Jeevan Jyoti Cycle 1 (SNo <= 390 / Cash 75900) vs Cycle 2 (SNo >= 426 / Cash 1700)
    const isJeevanCycle2 = item.groupKey === 'jeevan jyoti' && item.sno >= 420;
    const cycleNo = isJeevanCycle2 ? 2 : 1;
    const bKey = `${item.groupKey}|${norm(item.block)}|${norm(item.panchayat)}|${cycleNo}`;
    const existing = buckets.get(bKey);
    if (existing) {
      existing.rows.push(item.row);
    } else {
      buckets.set(bKey, { meta: item, rows: [item.row], cycleNo });
    }
  }

  const hasCycle2 = new Set(
    Array.from(buckets.values())
      .filter((b) => b.cycleNo === 2)
      .map((b) => `${b.meta.groupKey}|${norm(b.meta.block)}|${norm(b.meta.panchayat)}`),
  );

  const out: PreparedGroupBatch[] = [];
  for (const { meta, rows: grpRows, cycleNo } of buckets.values()) {
    const stampValue = parseIntSafe(meta.row['Value of Stamp']) || 20;
    const cashInBox = pickModeCashInBox(grpRows);
    const groupIdKey = `${meta.groupKey}|${norm(meta.block)}|${norm(meta.panchayat)}`;
    const isCurrentCycle = !(hasCycle2.has(groupIdKey) && cycleNo === 1);

    const members: PreparedMember[] = grpRows.map((r, idx) => {
      const repP = parseIntSafe(r['Value of Loan Reapid (Principal amt.)']);
      const repI = parseIntSafe(r['Value of Loan Repaid (Interest)']);
      const outL = parseIntSafe(r['Value of loans outstanding Rs']);
      const rawName = r['SHG+ Member Name'].trim().replace(/\s+/g, ' ');
      return {
        hhNo: `HH-${String(idx + 1).padStart(3, '0')}`,
        name: rawName,
        husbandName: r['Husband/Father Name'].trim() || null,
        age: parseAge(r['Age']),
        education: cleanEducation(getField(r, 'Education'), false),
        caste: r['Caste'].trim() || null,
        mobileNo: cleanMobile(r['Mobile No.']),
        agriLandAcres: cleanDecimalStr(getField(r, 'Total  Land')),
        irrigatedLandAcres: cleanDecimalStr(r['Total Irrigated Land']),
        goatCount: parseIntSafe(r['Goat']),
        animalCount: parseIntSafe(r['Cow / Buffalo']),
        totalStamps: parseIntSafe(getField(r, 'Cumulative  no of Stamp')),
        totalDeposit: parseIntSafe(getField(r, 'Cumulative  savings')),
        totalNumberOfLoans: parseIntSafe(r['Total No. of Loan till this Month']),
        // Sakra Excel omitted the `Value of Loan till this Month` column; derive principal loaned = repaid principal + outstanding
        totalLoan: repP + outL,
        totalRepaymentsPrincipal: repP,
        totalRepaymentsInterest: repI,
        totalOutstanding: outL,
        currentBalance: cashInBox,
      };
    });

    out.push({
      source: 'Sakra',
      groupName: meta.groupName,
      state: 'Bihar',
      district: meta.district,
      block: meta.block,
      panchayat: meta.panchayat,
      village: meta.village,
      tola: meta.tola,
      ward: meta.ward.replace(/[^\d,&\s]/g, '').trim() || '1',
      cycleNo,
      isCurrentCycle,
      startDate: cycleNo === 1 && hasCycle2.has(groupIdKey) ? '2025-04-01' : '2026-04-01',
      stampValue,
      cashInBox,
      members,
    });
  }

  return out;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const includeSakra = process.argv.includes('--include-sakra');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL missing');

  const sqlClient = neon(databaseUrl);
  const db = drizzle(sqlClient, { schema });

  const rajRows = parseCsv(readFileSync(DEFAULT_RAJ_CSV, 'utf8'));
  const sakRows = includeSakra ? parseCsv(readFileSync(DEFAULT_SAK_CSV, 'utf8')) : [];

  const dbGroups = await db.select().from(schema.groups);
  const dbCycles = await db.select().from(schema.cycles);
  const cyclesByGroup = new Map<string, typeof dbCycles>();
  for (const c of dbCycles) {
    const arr = cyclesByGroup.get(c.groupId) ?? [];
    arr.push(c);
    cyclesByGroup.set(c.groupId, arr);
  }

  const enrichedGroups = dbGroups.map((g) => ({
    ...g,
    cycles: cyclesByGroup.get(g.id) ?? [],
  }));

  const rajBatches = prepareRajapakarBatches(rajRows, enrichedGroups);
  const sakBatches = includeSakra ? prepareSakraBatches(sakRows) : [];
  const allBatches = [...rajBatches, ...sakBatches];

  const sumRajMembers = rajBatches.reduce((s, b) => s + b.members.length, 0);
  const sumSakMembers = sakBatches.reduce((s, b) => s + b.members.length, 0);
  console.log(`Prepared Rajapakar: ${rajBatches.length} group-cycles, ${sumRajMembers} members`);
  if (includeSakra) {
    console.log(`Prepared Sakra/Bandra: ${sakBatches.length} group-cycles, ${sumSakMembers} members`);
  }
  console.log(`Total batches: ${allBatches.length}, total member_cycle rows: ${sumRajMembers + sumSakMembers}`);

  for (const b of allBatches) {
    const sumDep = b.members.reduce((s, m) => s + m.totalDeposit, 0);
    const sumSt = b.members.reduce((s, m) => s + m.totalStamps, 0);
    const sumNL = b.members.reduce((s, m) => s + m.totalNumberOfLoans, 0);
    const sumLn = b.members.reduce((s, m) => s + m.totalLoan, 0);
    const sumRP = b.members.reduce((s, m) => s + m.totalRepaymentsPrincipal, 0);
    const sumRI = b.members.reduce((s, m) => s + m.totalRepaymentsInterest, 0);
    const sumOut = b.members.reduce((s, m) => s + m.totalOutstanding, 0);
    console.log(
      `  [${b.source}] ${b.groupName} (Cyc ${b.cycleNo}${b.isCurrentCycle ? '*' : ''}) | ${b.district}/${b.block}/${b.panchayat} | stamp=${b.stampValue} | mem=${b.members.length} | dep=${sumDep} st=${sumSt} nLoans=${sumNL} loan=${sumLn} repP=${sumRP} repI=${sumRI} out=${sumOut} cash=${b.cashInBox}`,
    );
  }

  if (!apply) {
    console.log('\nDRY-RUN complete. Re-run with --apply to persist changes.');
    return;
  }

  // Upsert Muzaffarpur locations
  const uniqueLocs = new Map<string, { state: string; district: string; block: string; panchayat: string; village: string }>();
  for (const b of sakBatches) {
    const k = `${norm(b.state)}|${norm(b.district)}|${norm(b.block)}|${norm(b.panchayat)}|${norm(b.village)}`;
    if (!uniqueLocs.has(k)) {
      uniqueLocs.set(k, {
        state: b.state,
        district: b.district,
        block: b.block,
        panchayat: b.panchayat,
        village: b.village,
      });
    }
  }

  for (const loc of uniqueLocs.values()) {
    const [existing] = await db
      .select({ id: schema.locations.id })
      .from(schema.locations)
      .where(
        and(
          eq(schema.locations.state, loc.state),
          eq(schema.locations.district, loc.district),
          eq(schema.locations.block, loc.block),
          eq(schema.locations.panchayat, loc.panchayat),
          eq(schema.locations.village, loc.village),
        ),
      )
      .limit(1);
    if (!existing) {
      await db.insert(schema.locations).values(loc);
    }
  }

  // Track created Sakra groups by (groupName, block, panchayat) so multi-cycle groups like Jeevan Jyoti share one group_id
  const sakraGroupIdMap = new Map<string, string>();
  const now = new Date();

  for (const b of allBatches) {
    let groupId = b.matchedGroupId;
    let cycleId = b.matchedCycleId;

    if (b.source === 'Rajapakar' && groupId) {
      await db
        .update(schema.groups)
        .set({ stampValue: b.stampValue, updatedAt: now })
        .where(eq(schema.groups.id, groupId));
    } else if (b.source === 'Sakra') {
      const gKey = `${norm(b.groupName)}|${norm(b.block)}|${norm(b.panchayat)}`;
      groupId = sakraGroupIdMap.get(gKey);
      if (!groupId) {
        const [existingGrp] = await db
          .select({ id: schema.groups.id })
          .from(schema.groups)
          .where(
            and(
              eq(schema.groups.name, b.groupName),
              eq(schema.groups.district, b.district),
              eq(schema.groups.block, b.block),
              eq(schema.groups.panchayat, b.panchayat),
            ),
          )
          .limit(1);

        if (existingGrp) {
          groupId = existingGrp.id;
          await db
            .update(schema.groups)
            .set({ stampValue: b.stampValue, updatedAt: now })
            .where(eq(schema.groups.id, groupId));
        } else {
          const [createdGrp] = await db
            .insert(schema.groups)
            .values({
              name: b.groupName,
              address: `Ward No. ${b.ward}`,
              state: b.state,
              district: b.district,
              block: b.block,
              panchayat: b.panchayat,
              village: b.village,
              tola: b.tola || null,
              stampValue: b.stampValue,
              maxStampsPerMember: 5,
              monthlyInterestRate: '0.0200',
              repaymentStampRate: '0.0200',
              maxLoanAmount: 50000,
              approvalRequired: true,
              meetingDay: 'Monday',
            })
            .returning({ id: schema.groups.id });
          groupId = createdGrp.id;

          await db.insert(schema.loanShapes).values(
            DEFAULT_SHAPES.map((s) => ({
              groupId: groupId!,
              code: s.code,
              name: s.name,
              value: s.value,
              color: s.color,
              sortOrder: s.sortOrder,
              isActive: true,
            })),
          );
        }
        sakraGroupIdMap.set(gKey, groupId);
      }

      const [existingCyc] = await db
        .select({ id: schema.cycles.id })
        .from(schema.cycles)
        .where(and(eq(schema.cycles.groupId, groupId), eq(schema.cycles.cycleNo, b.cycleNo)))
        .limit(1);

      if (existingCyc) {
        cycleId = existingCyc.id;
      } else {
        const [createdCyc] = await db
          .insert(schema.cycles)
          .values({
            groupId,
            cycleNo: b.cycleNo,
            startDate: b.startDate,
            endDate: addDays(b.startDate, 50 * 7 - 1),
            durationWeeks: 50,
            isCurrent: b.isCurrentCycle,
          })
          .returning({ id: schema.cycles.id });
        cycleId = createdCyc.id;
      }
    }

    if (!groupId || !cycleId) {
      throw new Error(`Missing groupId or cycleId for ${b.groupName}`);
    }

    // Insert or match members in groupId
    const existingMembers = await db
      .select()
      .from(schema.members)
      .where(eq(schema.members.groupId, groupId));
    const byHhNo = new Map(existingMembers.map((m) => [m.hhNo, m.id]));
    const byNameCount = new Map<string, string[]>();
    for (const m of existingMembers) {
      const k = norm(m.name);
      const arr = byNameCount.get(k) ?? [];
      arr.push(m.id);
      byNameCount.set(k, arr);
    }

    let nextHhIdx = existingMembers.length + 1;
    const mcRows: (typeof schema.memberCycle.$inferInsert)[] = [];

    for (const m of b.members) {
      let memberId = byHhNo.get(m.hhNo);
      if (!memberId && b.cycleNo > 1 && b.source === 'Sakra') {
        const nameIds = byNameCount.get(norm(m.name));
        if (nameIds && nameIds.length === 1) {
          memberId = nameIds[0];
        }
      }

      if (!memberId) {
        let hhNoToUse = m.hhNo;
        while (byHhNo.has(hhNoToUse)) {
          hhNoToUse = `HH-${String(nextHhIdx++).padStart(3, '0')}`;
        }
        const [insertedMember] = await db
          .insert(schema.members)
          .values({
            groupId,
            hhNo: hhNoToUse,
            name: m.name,
            husbandName: m.husbandName,
            age: m.age,
            education: m.education,
            caste: m.caste,
            mobileNo: m.mobileNo,
            agriLandAcres: m.agriLandAcres,
            irrigatedLandAcres: m.irrigatedLandAcres,
            goatCount: m.goatCount,
            animalCount: m.animalCount,
            joinedOn: b.startDate,
            isActive: true,
          })
          .returning({ id: schema.members.id });
        memberId = insertedMember.id;
        byHhNo.set(hhNoToUse, memberId);
      }

      mcRows.push({
        groupId,
        cycleId,
        memberId,
        totalDeposit: m.totalDeposit,
        totalStamps: m.totalStamps,
        totalNumberOfLoans: m.totalNumberOfLoans,
        totalLoan: m.totalLoan,
        totalOutstanding: m.totalOutstanding,
        totalRepaymentsPrincipal: m.totalRepaymentsPrincipal,
        totalRepaymentsInterest: m.totalRepaymentsInterest,
        currentBalance: m.currentBalance,
        updatedAt: now,
      });
    }

    // Upsert member_cycle rows idempotently in a single batch per group-cycle
    if (mcRows.length > 0) {
      const { sql: rawSql } = await import('drizzle-orm');
      await db
        .insert(schema.memberCycle)
        .values(mcRows)
        .onConflictDoUpdate({
          target: [schema.memberCycle.cycleId, schema.memberCycle.memberId],
          set: {
            totalDeposit: rawSql`excluded.total_deposit`,
            totalStamps: rawSql`excluded.total_stamps`,
            totalNumberOfLoans: rawSql`excluded.total_number_of_loans`,
            totalLoan: rawSql`excluded.total_loan`,
            totalOutstanding: rawSql`excluded.total_outstanding`,
            totalRepaymentsPrincipal: rawSql`excluded.total_repayments_principal`,
            totalRepaymentsInterest: rawSql`excluded.total_repayments_interest`,
            currentBalance: rawSql`excluded.current_balance`,
            updatedAt: rawSql`excluded.updated_at`,
          },
        });
    }

    // Save aggregated sums + cashInBox on cycles table
    const sumDeposit = b.members.reduce((s, m) => s + m.totalDeposit, 0);
    const sumStamps = b.members.reduce((s, m) => s + m.totalStamps, 0);
    const sumNumLoans = b.members.reduce((s, m) => s + m.totalNumberOfLoans, 0);
    const sumLoan = b.members.reduce((s, m) => s + m.totalLoan, 0);
    const sumOutstanding = b.members.reduce((s, m) => s + m.totalOutstanding, 0);
    const sumRepPrincipal = b.members.reduce((s, m) => s + m.totalRepaymentsPrincipal, 0);
    const sumRepInterest = b.members.reduce((s, m) => s + m.totalRepaymentsInterest, 0);

    await db
      .update(schema.cycles)
      .set({
        totalDeposit: sumDeposit,
        totalStamps: sumStamps,
        totalNumberOfLoans: sumNumLoans,
        totalLoan: sumLoan,
        totalOutstanding: sumOutstanding,
        totalRepaymentsPrincipal: sumRepPrincipal,
        totalRepaymentsInterest: sumRepInterest,
        currentBalance: b.cashInBox,
      })
      .where(eq(schema.cycles.id, cycleId));
  }

  console.log('\nAPPLY complete!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
