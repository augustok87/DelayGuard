/**
 * Outside check on the scheduler itself.
 *
 * The sweep watchdog runs on the same Vercel Cron as the sweeps, so it cannot
 * notice Vercel Cron stopping. After each hourly run it pings an outside
 * service (healthchecks.io): the plain URL when every sweep is fresh, `/fail`
 * when one is stale. When the pings stop arriving, that service emails us.
 *
 * `HEALTHCHECK_PING_URL` unset means no ping. A failed ping is logged and
 * swallowed: it must never fail the watchdog run that triggered it.
 */
import { logger } from "../utils/logger";

const PING_TIMEOUT_MS = 5_000;

type PingFetch = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number }>;

export interface HealthcheckPingOptions {
  url?: string;
  fetchImpl?: PingFetch;
}

export async function pingHealthcheck(
  ok: boolean,
  options: HealthcheckPingOptions = {},
): Promise<void> {
  const url = "url" in options ? options.url : process.env.HEALTHCHECK_PING_URL;
  if (!url) {
    return;
  }
  const target = ok ? url : `${url.replace(/\/+$/, "")}/fail`;
  const fetchImpl: PingFetch = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  try {
    const response = await fetchImpl(target, { signal: controller.signal });
    if (!response.ok) {
      logger.warn("Healthcheck ping answered with an error status", {
        status: response.status,
      });
    }
  } catch (error) {
    logger.warn("Healthcheck ping failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    clearTimeout(timeout);
  }
}
