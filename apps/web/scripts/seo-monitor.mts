/**
 * NFRGuide — SEO monitoring pass runner (SEO-INT-09 §06).
 *
 * The second of the two execution entry points, for a host that would rather
 * run a command than POST to the app (Contabo). It is the SAME code path as
 * `POST /api/internal/seo-monitor`: both call `runDueMonitorJobs`, and both
 * rely on the database claim in `lib/seo-monitor/coordination.ts` for
 * exclusion, so running BOTH on BOTH hosts still executes each occurrence
 * exactly once (§06 "no duplicate execution across Contabo and Render").
 *
 * Usage:
 *   npx tsx scripts/seo-monitor.mts            # run one due pass
 *   npx tsx scripts/seo-monitor.mts --status    # print schedule state, run nothing
 *   npx tsx scripts/seo-monitor.mts --job <key> # run one job now, bypassing its schedule
 *
 * THIS SCRIPT INSTALLS NO TIMER AND NO CRON ENTRY. It does one pass and exits.
 * Nothing in this stage invokes it on a schedule; wiring a scheduler is a
 * deliberate, separate operational act (§05/§17).
 *
 * It targets whatever DATABASE_URL names — i.e. the local development database
 * during this stage. It is read-mostly: it writes monitor occurrence/snapshot/
 * alert rows and, for the audit and link jobs, the rows those engines already
 * write. It deletes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

// Neutralize `server-only` so the real server modules import cleanly under tsx.
// Must run before the dynamic imports below.
register('./server-only-hook.mjs', import.meta.url);

const here = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(here, '..', '.env');
if (!process.env.DATABASE_URL && fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!process.env[m[1]]) process.env[m[1]] = v;
  }
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set, and apps/web/.env did not supply one.');
  process.exit(3);
}

const argv = process.argv.slice(2);
const statusOnly = argv.includes('--status');
const jobIndex = argv.indexOf('--job');
const singleJob = jobIndex >= 0 ? argv[jobIndex + 1] : undefined;

async function main(): Promise<number> {
  const { runDueMonitorJobs, executeJob, loadConfig, jobReadiness } = await import('../lib/seo-monitor/runner');
  const { MONITOR_JOBS, JOB_BY_KEY } = await import('../lib/seo-monitor/jobs');
  const { nextDueAt, describeSchedule } = await import('../lib/seo-monitor/schedule');
  const { prisma } = await import('../lib/db');

  if (statusOnly) {
    const config = await loadConfig();
    console.log(`automation: ${config.automationEnabled ? 'ENABLED' : 'disabled'}   timezone: ${config.timezone}   lease: ${config.leaseMinutes}m`);
    for (const job of MONITOR_JOBS) {
      const schedule = config.jobs[job.key];
      const readiness = await jobReadiness(job, prisma);
      const next = schedule.enabled ? nextDueAt(schedule, config.timezone, new Date()) : null;
      console.log(
        `  ${job.key.padEnd(28)} ${(schedule.enabled ? 'on ' : 'off')} ${describeSchedule(schedule, config.timezone).padEnd(34)} ${readiness.code.padEnd(16)} next=${next ? next.toISOString() : '-'}`,
      );
    }
    await prisma.$disconnect();
    return 0;
  }

  if (singleJob) {
    if (!JOB_BY_KEY[singleJob]) {
      console.error(`Unknown job "${singleJob}". Known: ${MONITOR_JOBS.map((j) => j.key).join(', ')}`);
      await prisma.$disconnect();
      return 3;
    }
    const outcome = await executeJob(singleJob, { trigger: 'manual', actorId: 'system:seo-monitor-cli' });
    console.log(JSON.stringify(outcome, null, 2));
    await prisma.$disconnect();
    return outcome.status === 'failed' ? 1 : 0;
  }

  const result = await runDueMonitorJobs({ actorId: 'system:seo-monitor-cli' });
  console.log(JSON.stringify(result, null, 2));
  await prisma.$disconnect();
  return result.outcomes.some((o) => o.status === 'failed') ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error('seo-monitor runner error:', error instanceof Error ? error.message : error);
    process.exit(3);
  },
);
