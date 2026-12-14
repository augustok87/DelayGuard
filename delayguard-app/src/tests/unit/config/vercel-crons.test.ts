/**
 * The four sweeps run on Vercel Cron (Pro plan), not GitHub Actions.
 *
 * GitHub turns a scheduled workflow off after 60 days without a commit to
 * main; that silently stopped every delay check from 2026-11-23 to
 * 2026-12-12. Vercel Cron has no such rule. These tests pin the schedule so a
 * later edit to vercel.json cannot drop a sweep without failing CI.
 *
 * v1.110: every 30 minutes, all four in one short burst. Neon's Free plan
 * gives 100 compute hours a month and suspends the database after 5 idle
 * minutes; sweeps every few minutes kept it awake around the clock (about
 * 180 hours a month). One burst per half hour lets it sleep in between.
 */
import * as fs from "fs";
import * as path from "path";

interface CronEntry {
  path: string;
  schedule: string;
}

const appRoot = path.resolve(__dirname, "../../../..");
const vercelJson = JSON.parse(
  fs.readFileSync(path.join(appRoot, "vercel.json"), "utf8"),
) as { crons?: CronEntry[] };
const crons: CronEntry[] = vercelJson.crons ?? [];

const routeSource = [
  "src/routes/queue-sweep-cron.ts",
  "src/routes/tracking-refresh-cron.ts",
]
  .map(file => fs.readFileSync(path.join(appRoot, file), "utf8"))
  .join("\n");

/** Minutes of the hour a "<minutes> * * * *" schedule fires on. */
function minutesOf(schedule: string): number[] {
  const [minuteField, ...rest] = schedule.trim().split(/\s+/);
  expect(rest).toEqual(["*", "*", "*", "*"]);
  return minuteField.split(",").map(Number);
}

function cronFor(name: string): CronEntry {
  const entry = crons.find(c => c.path === `/api/cron/${name}`);
  if (!entry) {
    throw new Error(`vercel.json has no cron for /api/cron/${name}`);
  }
  return entry;
}

const SWEEPS = [
  "tracking-refresh",
  "delay-check",
  "notification-dispatch",
  "customer-sync",
];

describe("vercel.json crons", () => {
  it.each(SWEEPS)("schedules %s every 30 minutes, no more often", name => {
    const minutes = [...minutesOf(cronFor(name).schedule)].sort((a, b) => a - b);
    expect(minutes).toHaveLength(2);
    expect(minutes[1] - minutes[0]).toBe(30);
  });

  it("runs each sweep after the one it depends on, within the same window", () => {
    // tracking refresh feeds the delay check, which feeds notification
    // dispatch; staggering keeps one window from reading stale state.
    const first = SWEEPS.map(name => minutesOf(cronFor(name).schedule)[0]);
    expect(first).toEqual([...first].sort((a, b) => a - b));
    expect(new Set(first).size).toBe(first.length);
  });

  it("starts all four sweeps within 4 minutes, so the database can sleep between bursts", () => {
    const first = SWEEPS.map(name => minutesOf(cronFor(name).schedule)[0]);
    expect(Math.max(...first) - Math.min(...first)).toBeLessThanOrEqual(4);
  });

  it("runs the sweep watchdog hourly, inside the burst and after the last sweep", () => {
    // Inside the burst so it never wakes the database on its own. With a
    // one-hour stale limit it then alerts after two missed runs, not one.
    const [watchdogMinute] = minutesOf(cronFor("sweep-watchdog").schedule);
    expect(minutesOf(cronFor("sweep-watchdog").schedule)).toHaveLength(1);
    const first = SWEEPS.map(name => minutesOf(cronFor(name).schedule)[0]);
    expect(watchdogMinute).toBeGreaterThan(Math.max(...first));
    expect(watchdogMinute - Math.min(...first)).toBeLessThanOrEqual(4);
  });

  it("keeps the daily token keep-alive", () => {
    expect(cronFor("token-keepalive").schedule).toBe("0 9 * * *");
  });

  it.each(crons.map(c => c.path))(
    "%s is a GET route behind the cron secret",
    cronPath => {
      // Vercel Cron calls with GET and `Authorization: Bearer $CRON_SECRET`.
      const name = cronPath.replace("/api/cron/", "");
      expect(routeSource).toContain(
        `router.get("/${name}", requireCronSecret`,
      );
    },
  );
});
