import { defineConfig } from 'drizzle-kit';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Base-schema-only Drizzle config.
 *
 * The default `drizzle.config.ts` uses the glob `./src/models/*.ts`, which is
 * non-recursive and therefore never sees `src/routeguard/models/routeguard.ts`.
 * That separation is intentional here: the RouteGuard tables are owned by
 * `scripts/migration-phase3.ts`, and the base tables need their own
 * reproducible migration so an empty database can be brought to a working
 * schema (previously impossible — no migration created any base table).
 *
 * This config deliberately targets ONLY the eight base model files, so
 * generating from it cannot emit routeguard DDL and duplicate phase 3.
 *
 * WHY COMPILED OUTPUT RATHER THAN .ts SOURCES
 * The models use ESM `.js` import specifiers (`./user.js`) under
 * moduleResolution "bundler". drizzle-kit loads schema files through CJS
 * `require`, which cannot follow `./user.js` to `./user.ts`, so pointing it
 * at the source fails with "Cannot find module './user.js'". Compiling first
 * with `tsc --outDir .drizzle-build` produces JS whose specifiers CJS can
 * resolve, without altering a single source import.
 *
 * REQUIRED STEP before `db:generate:base`:
 *   npm run db:build:base
 */
export default defineConfig({
  schema: [
    './.drizzle-build/models/user.js',
    './.drizzle-build/models/location.js',
    './.drizzle-build/models/weather.js',
    './.drizzle-build/models/alert.js',
    './.drizzle-build/models/group.js',
    './.drizzle-build/models/activity.js',
    './.drizzle-build/models/apiUsage.js',
    './.drizzle-build/models/activityLog.js',
  ],
  out: './drizzle',
  dialect: 'mysql',
  dbCredentials: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306'),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'weather_alert_db',
  },
});
