/**
 * The four sweeps run on Vercel Cron (Pro plan), not GitHub Actions.
 *
 * GitHub turns a scheduled workflow off after 60 days without a commit to
 * main; that silently stopped every delay check from 2026-11-23 to
 * 2026-12-12. Vercel Cron has no such rule. These tests pin the schedule so a
 * later edit to vercel.json cannot drop a sweep without failing CI.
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
  it.each(SWEEPS)("schedules %s at least every 10 minutes", name => {
    const minutes = minutesOf(cronFor(name).schedule);
    const sorted = [...minutes].sort((a, b) => a - b);
    const gaps = sorted.map((m, i) =>
      i === 0 ? m + 60 - sorted[sorted.length - 1] : m - sorted[i - 1],
    );
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10);
  });

  it("runs each sweep after the one it depends on, within the same window", () => {
    // tracking refresh feeds the delay check, which feeds notification
    // dispatch; staggering keeps one window from reading stale state.
    const first = SWEEPS.map(name => minutesOf(cronFor(name).schedule)[0]);
    expect(first).toEqual([...first].sort((a, b) => a - b));
    expect(new Set(first).size).toBe(first.length);
  });

  it("runs the sweep watchdog every hour, after the sweeps' first window", () => {
    expect(cronFor("sweep-watchdog").schedule).toBe("30 * * * *");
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
