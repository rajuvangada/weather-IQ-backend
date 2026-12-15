import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';

dotenv.config();

interface DbTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

function resolveTarget(dbOverride?: string): DbTarget {
  return {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbOverride || process.env.DB_NAME || 'weather_alert_db',
  };
}

export async function backupWave1Tables(
  backupDir: string,
  dbOverride?: string
): Promise<string> {
  const target = resolveTarget(dbOverride);
  const connection = await mysql.createConnection(target);

  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const [createRows] = await connection.query<mysql.RowDataPacket[]>(
      'SHOW CREATE TABLE routeguard_trips'
    );
    const [tripRows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT * FROM routeguard_trips'
    );
    const [checkpointCountRows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM routeguard_trip_checkpoints'
    );
    const [assessmentCountRows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM routeguard_trip_risk_assessments'
    );

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outFile = path.join(backupDir, `db-backup-wave1-${target.database}-${stamp}.json`);

    fs.writeFileSync(
      outFile,
      JSON.stringify(
        {
          backedUpAt: new Date().toISOString(),
          database: target.database,
          host: target.host,
          port: target.port,
          createTable: createRows[0]?.['Create Table'] || null,
          counts: {
            routeguard_trips: tripRows.length,
            routeguard_trip_checkpoints: Number(checkpointCountRows[0]?.total || 0),
            routeguard_trip_risk_assessments: Number(assessmentCountRows[0]?.total || 0),
          },
          routeguard_trips: tripRows,
        },
        null,
        2
      ),
      'utf8'
    );

    console.log(`✅ Backup created for ${target.database}: ${outFile} (${tripRows.length} trips)`);
    return outFile;
  } finally {
    await connection.end();
  }
}

export async function runWave1Migration(dbOverride?: string): Promise<void> {
  const target = resolveTarget(dbOverride);
  console.log(`🔄 Running Wave 1 additive migration on ${target.database}...`);
  const connection = await mysql.createConnection(target);

  try {
    const [colRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'routeguard_trips' AND COLUMN_NAME = 'idempotency_key'`,
      [target.database]
    );

    if (colRows.length === 0) {
      await connection.execute(
        `ALTER TABLE routeguard_trips ADD COLUMN idempotency_key VARCHAR(128) NULL AFTER selected_route_id`
      );
      console.log(`✅ Added idempotency_key column to ${target.database}.routeguard_trips`);
    } else {
      console.log(`ℹ️ idempotency_key column already exists in ${target.database}.routeguard_trips`);
    }

    const [idxRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'routeguard_trips' AND INDEX_NAME = 'uniq_trips_user_idem'`,
      [target.database]
    );

    if (idxRows.length === 0) {
      await connection.execute(
        `ALTER TABLE routeguard_trips ADD UNIQUE INDEX uniq_trips_user_idem (user_id, idempotency_key)`
      );
      console.log(`✅ Created uniq_trips_user_idem unique index on ${target.database}.routeguard_trips`);
    } else {
      console.log(`ℹ️ uniq_trips_user_idem index already exists in ${target.database}.routeguard_trips`);
    }
  } finally {
    await connection.end();
  }
}

export async function rollbackWave1Migration(dbOverride?: string): Promise<void> {
  const target = resolveTarget(dbOverride);
  console.log(`⚠️ Rolling back Wave 1 migration on ${target.database}...`);
  const connection = await mysql.createConnection(target);

  try {
    const [idxRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'routeguard_trips' AND INDEX_NAME = 'uniq_trips_user_idem'`,
      [target.database]
    );

    if (idxRows.length > 0) {
      await connection.execute(`DROP INDEX uniq_trips_user_idem ON routeguard_trips`);
      console.log(`✅ Dropped index uniq_trips_user_idem from ${target.database}.routeguard_trips`);
    }

    const [colRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'routeguard_trips' AND COLUMN_NAME = 'idempotency_key'`,
      [target.database]
    );

    if (colRows.length > 0) {
      await connection.execute(`ALTER TABLE routeguard_trips DROP COLUMN idempotency_key`);
      console.log(`✅ Dropped column idempotency_key from ${target.database}.routeguard_trips`);
    }
  } finally {
    await connection.end();
  }
}

const isMain = process.argv[1]?.includes('migration-wave1');
if (isMain) {
  const dbArg = process.argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  const backupArg = process.argv.find((a) => a.startsWith('--backup-dir='))?.slice('--backup-dir='.length);

  (async () => {
    if (process.argv.includes('--backup-only')) {
      const dir = backupArg || path.resolve(process.cwd(), 'backups');
      await backupWave1Tables(dir, dbArg);
      return;
    }

    if (process.argv.includes('--rollback')) {
      await rollbackWave1Migration(dbArg);
      return;
    }

    if (backupArg) {
      await backupWave1Tables(backupArg, dbArg);
    }
    await runWave1Migration(dbArg);
  })().catch((err) => {
    console.error('❌ Wave 1 DB script failed:', err);
    process.exit(1);
  });
}
