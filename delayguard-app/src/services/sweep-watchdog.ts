/**
 * Sweep watchdog.
 *
 * GitHub's scheduler silently stopped every delay check from 2026-11-23 to
 * 2026-12-12 and nobody noticed for three weeks. Each ten-minute sweep now
 * records when it last succeeded (`cron_heartbeats`), and an hourly cron calls
 * `processSweepWatchdog`, which emails support when a sweep has not succeeded
 * in an hour — at most once every six hours per sweep.
 *
 * Limit: the watchdog runs on the same Vercel Cron as the sweeps, so it sees a
 * sweep that fails or stops, but not Vercel Cron itself stopping. Its route
 * pings healthchecks.io after each run (healthcheck-ping.ts) to cover that.
 */
import { query } from "../database/connection";

export const WATCHED_SWEEPS = [
  "tracking-refresh",
  "delay-check",
  "notification-dispatch",
  "customer-sync",
] as const;

const STALE_AFTER_MS = 60 * 60 * 1000;
const REALERT_AFTER_MS = 6 * 60 * 60 * 1000;

export type OpsAlertSender = (subject: string, text: string) => Promise<void>;

export interface SweepWatchdogResult {
  stale: string[];
  alerted: string[];
}

interface HeartbeatRow {
  name: string;
  last_success_at: Date | string | null;
  last_alert_at: Date | string | null;
}

function toMs(value: Date | string | null): number | null {
  return value === null ? null : new Date(value).getTime();
}

export async function recordSweepSuccess(
  name: string,
  now: Date = new Date(),
): Promise<void> {
  await query(
    `INSERT INTO cron_heartbeats (name, last_success_at)
     VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET last_success_at = EXCLUDED.last_success_at`,
    [name, now.toISOString()],
  );
}

async function readHeartbeats(): Promise<Map<string, HeartbeatRow>> {
  const rows = await query<HeartbeatRow>(
    "SELECT name, last_success_at, last_alert_at FROM cron_heartbeats",
  );
  return new Map(rows.map(row => [row.name, row]));
}

function staleNames(beats: Map<string, HeartbeatRow>, nowMs: number): string[] {
  return WATCHED_SWEEPS.filter(name => {
    const last = toMs(beats.get(name)?.last_success_at ?? null);
    return last === null || nowMs - last > STALE_AFTER_MS;
  });
}

export async function findStaleSweeps(now: Date = new Date()): Promise<string[]> {
  return staleNames(await readHeartbeats(), now.getTime());
}

export async function processSweepWatchdog(
  send: OpsAlertSender,
  now: Date = new Date(),
): Promise<SweepWatchdogResult> {
  const nowMs = now.getTime();
  const beats = await readHeartbeats();
  const stale = staleNames(beats, nowMs);
  const due = stale.filter(name => {
    const lastAlert = toMs(beats.get(name)?.last_alert_at ?? null);
    return lastAlert === null || nowMs - lastAlert > REALERT_AFTER_MS;
  });
  if (due.length === 0) {
    return { stale, alerted: [] };
  }

  const lines = due.map(name => {
    const last = beats.get(name)?.last_success_at ?? null;
    const when = last === null ? "never" : new Date(last).toISOString();
    return `- ${name}: last succeeded ${when}`;
  });
  const text = [
    "These DelayGuard background jobs have not succeeded in the last hour:",
    "",
    ...lines,
    "",
    "Delay checks or emails may not be going out. Check Vercel → Logs → Request Logs, filtered to /api/cron.",
    "This email repeats every six hours while a job stays stalled.",
  ].join("\n");

  // Send first, then mark: a failed send leaves the alert due, so the next
  // hourly run retries it.
  await send(`DelayGuard: ${due.join(", ")} stalled`, text);
  for (const name of due) {
    await query(
      `INSERT INTO cron_heartbeats (name, last_alert_at)
       VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET last_alert_at = EXCLUDED.last_alert_at`,
      [name, now.toISOString()],
    );
  }
  return { stale, alerted: due };
}
