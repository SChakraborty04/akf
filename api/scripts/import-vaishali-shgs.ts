#!/usr/bin/env bun
/**
 * Idempotent script to upsert Vaishali (Rajapakar, Bihar) master locations and
 * import all 43 SHG rows with Ward No. address, cycle number, start date,
 * and calendar-derived weekly meeting day.
 *
 * Usage:
 *   bun run scripts/import-vaishali-shgs.ts
 */
import { Pool } from '@neondatabase/serverless';
import { config } from 'dotenv';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { createAdminGroup } from '../src/admin/services/shg.service';
import type { Db } from '../src/db/client';
import { schema } from '../src/db/client';
import { cycles, groups, locations } from '../src/db/schema';
import { currentCycleWeek, getWeekdayNameYMD, todayInTimezone } from '../src/lib/dates';

config({ path: '.dev.vars' });

const CSV_DATA = `Group Name,District,Block,Panchayat,Village,Tola,Ward No.,Date of 1st Saving,Cycle
Jay Hanuman SHG,Vaishali,Rajapakar,Bishunpur Balbhadra,Bariyarpur Buzurg,Paswan Tola,10,2026-02-25,3
Sona SHG,Vaishali,Rajapakar,Bishunpur Balbhadra,Bariyarpur Buzurg,Paswan Tola,10,2026-04-14,3
Ram Janki SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Suratpur Bidya,Ravidas Tola,14,2026-02-13,3
Radha Krishna SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Suratpur Bidya,Ravidas Tola,14,2025-11-29,2
Payal SHG,Vaishali,Rajapakar,Bishanpur Balbhadra,Ahiyai,Sharma Tola,1,2026-06-11,2
Kasturi SHG,Vaishali,Rajapakar,Bishanpur Balbhadra,Ahiyai,Kushwaha Tola,2,2026-04-17,3
Shani SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Narayanpur Buzurg,Kumhar Tola,8,2026-03-12,3
Anushka SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Narayanpur Buzurg,Kushwaha Tola,7,2025-12-02,2
Radha SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Baidhnathpur,Kumhar Tola ,3,2026-04-03,3
Maharaja SHG,Vaishali,Rajapakar,Rajapakar North,Bhatha Dasi,Kurmi Tola,2,2026-04-13,2
Mala SHG,Vaishali,Rajapakar,Rajapakar North,Bhatha Dasi,Kurmi Tola,2,2026-06-08,2
Bhuiya Baba SHG,Vaishali,Rajapakar,Mirpur Patarnh,Mirpur Patarnh,Yadav Tola,6,2026-06-11,1
Bhuiya Baba SHG,Vaishali,Rajapakar,Mirpur Patarnh,Mirpur Patarnh,Yadav Tola,6,2026-06-11,2
Gulab SHG,Vaishali,Rajapakar,Mirpur Patarnh,Mirpur Patarnh,Yadav Tola,6,2026-05-21,1
Maa Saraswati SHG,Vaishali,Rajapakar,Jafarpatti,Alipur Manjhepur,Kurmi Tola ,14,2026-06-02,2
Raja Sailesh SHG,Vaishali,Rajapakar,Jafarpatti,Jafarpatti,Sahani Tola ,4,2026-01-09,3
Hariyali SHG,Vaishali,Rajapakar,Jafarpatti,Jafarpatti,Paswan Tola,4,2026-06-28,4
Bindiya SHG,Vaishali,Rajapakar,Mirpur Patarnh,Karanpura,Paswan Tola,12,2026-06-10,1
Durga SHG,Vaishali,Rajapakar,Mirpur Patarnh,Karanpura,Paswan Tola,12,2026-04-06,1
Laxmi SHG,Vaishali,Rajapakar,Mirpur Patarnh,Karanpura,Paswan Tola,12,2026-05-06,1
Rakhi SHG,Vaishali,Rajapakar,Berai,Damodarpur,Paswan Tola,2,2026-02-10,2
Bajrangwali SHG,Vaishali,Rajapakar,Berai,Damodarpur,Lohar Tola,1,2025-11-19,2
Radha SHG,Vaishali,Rajapakar,Baikunthpur,Baikunthpur,Hajam Tola,9,2026-01-21,1
Anchal SHG,Vaishali,Rajapakar,Baikunthpur,Baikunthpur,Sah Tola,1,2026-03-13,1
Surya Mukhi SHG,Vaishali,Rajapakar,Bakhari Barai,Bakhari Barai,Majhid Tola,9,2025-11-22,2
Sadhna SHG,Vaishali,Rajapakar,Bakarpur,Bakarpur,Kushwaha Tola,9,2026-10-08,3
Gauri Shankar SHG,Vaishali,Rajapakar,Berai,Matiyara,Ravidas Tola,7,2026-08-13,3
Maa Laxmi SHG,Vaishali,Rajapakar,Jafarpatti,Rampur Brahmadas,Kurmi Tola,15,2026-01-21,2
Gauri SHG,Vaishali,Rajapakar,Rampur Ratnakar,Fatehpur Fulwariya,Ravidas Tola,10,2026-06-09,2
Ankit SHG,Vaishali,Rajapakar,Rampur Ratnakar,Fatehpur Fulwariya,Paswan Tola,10,2026-06-26,3
Vikash SHG,Vaishali,Rajapakar,Rampur Ratnakar,Rampur Ratnakar,Sahani Tola ,2,2026-08-12,3
Ganga SHG,Vaishali,Rajapakar,Rampur Ratnakar,Rampur Ratnakar,Paswan Tola,7,2026-08-07,3
Ram Janki SHG,Vaishali,Rajapakar,Rampur Ratnakar,Rampur Ratnakar,Yadav Tola,1,2026-05-19,3
Ganesh SHG,Vaishali,Rajapakar,Rampur Ratnakar,Rampur Ratnakar,Paswan Tola,1,2026-04-28,2
Yamuna SHG,Vaishali,Rajapakar,Baikunthpur,Baikunthpur,Kushwaha Tola,2,2025-11-22,1
Aradhna SHG,Vaishali,Rajapakar,Bakarpur,Sheikhpura,Yadav Tola,1,2026-03-28,3
Seeta SHG,Vaishali,Rajapakar,Bakarpur,Sheikhpura,Yadav Tola,1,2026-07-15,3
Anmol SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Narayanpur Buzurg,Kushwaha Tola,7,2026-04-29,3
Vishnu SHG,Vaishali,Rajapakar,Narayanpur Buzurg,Narayanpur Buzurg,Kumhar Tola,8,2026-03-05,3
Surya SHG,Vaishali,Rajapakar,Berai,Damodarpur,Paswan Tola,2,2026-04-10,2
Radha SHG,Vaishali,Rajapakar,Berai,Damodarpur,Paswan Tola,2,2025-12-02,1
Anshu Raj SHG ,Vaishali,Rajapakar,Rajapakar South,Rajapakar South,Kushwaha,10,2025-12-02,2
Ansh SHG ,Vaishali,Rajapakar,Rajapakar South,Rajapakar South,Rajputal,13,2025-12-02,1`;

type CsvShgRow = {
  name: string;
  state: string;
  district: string;
  block: string;
  panchayat: string;
  village: string;
  tola: string;
  address: string;
  startDate: string;
  cycleNo: number;
};

function parseCsvRows(raw: string): CsvShgRow[] {
  const lines = raw.trim().split('\n').slice(1);
  return lines.map((line) => {
    const [name, district, block, panchayat, village, tola, wardNo, startDate, cycleStr] = line.split(',');
    return {
      name: name.trim(),
      state: 'Bihar',
      district: district.trim(),
      block: block.trim(),
      panchayat: panchayat.trim(),
      village: village.trim(),
      tola: tola.trim(),
      address: `Ward No. ${wardNo.trim()}`,
      startDate: startDate.trim(),
      cycleNo: Number(cycleStr.trim()),
    };
  });
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not configured in .dev.vars or environment');
    process.exit(1);
  }

  const rows = parseCsvRows(CSV_DATA);
  const today = todayInTimezone('Asia/Kolkata');
  const pool = new Pool({ connectionString: databaseUrl });

  try {
    const db = drizzle(pool, { schema }) as unknown as Db & { transaction: Db['transaction'] };

    // 1. Upsert all unique Master Locations
    const locSeen = new Set<string>();
    let locsInserted = 0;
    for (const r of rows) {
      const key = `${r.state}|${r.district}|${r.block}|${r.panchayat}|${r.village}`;
      if (locSeen.has(key)) continue;
      locSeen.add(key);

      const inserted = await db
        .insert(locations)
        .values({
          state: r.state,
          district: r.district,
          block: r.block,
          panchayat: r.panchayat,
          village: r.village,
          isActive: true,
        })
        .onConflictDoNothing()
        .returning({ id: locations.id });
      if (inserted.length > 0) locsInserted++;
    }

    // 2. Import each SHG atomically (idempotent by SHG details + cycleNo + startDate)
    let shgsCreated = 0;
    let shgsSkipped = 0;

    for (const r of rows) {
      const existing = await db
        .select({ id: groups.id })
        .from(groups)
        .innerJoin(cycles, eq(cycles.groupId, groups.id))
        .where(
          and(
            eq(groups.name, r.name),
            eq(groups.district, r.district),
            eq(groups.block, r.block),
            eq(groups.panchayat, r.panchayat),
            eq(groups.village, r.village),
            eq(groups.tola, r.tola),
            eq(groups.address, r.address),
            eq(cycles.cycleNo, r.cycleNo),
            eq(cycles.startDate, r.startDate),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        shgsSkipped++;
        continue;
      }

      const meetingDay = getWeekdayNameYMD(r.startDate);
      const created = await db.transaction((tx) =>
        createAdminGroup(tx as unknown as Db, {
          name: r.name,
          state: r.state,
          district: r.district,
          block: r.block,
          panchayat: r.panchayat,
          village: r.village,
          tola: r.tola,
          address: r.address,
          cycleNo: r.cycleNo,
          startDate: r.startDate,
          durationWeeks: 52,
          meetingDay,
        }),
      );

      shgsCreated++;
      const wk = currentCycleWeek(r.startDate, 52, today);
      console.log(
        `✓ ${created.group.name} | ${r.panchayat} / ${r.village} / ${r.tola} | ${r.address} | Cycle ${r.cycleNo} | Start ${r.startDate} (${meetingDay}) -> Wk ${wk}`,
      );
    }

    console.log('\nSummary:');
    console.log(`  Master locations ensured: ${locSeen.size} unique (${locsInserted} newly inserted)`);
    console.log(`  SHGs processed: ${rows.length} (${shgsCreated} created, ${shgsSkipped} already present)`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Import failed:', err);
  process.exit(1);
});

