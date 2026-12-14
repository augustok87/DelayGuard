import Router from "koa-router";
import {
  MonitoringService,
  HealthCheck,
  SystemMetrics,
  Alert,
} from "../services/monitoring-service";
import { appConfig as config } from "../config/app-config";
import { requireCronSecret } from "../middleware/cron-auth";

// Type for system status response
interface SystemStatus {
  status: "healthy" | "degraded" | "unhealthy";
  checks: HealthCheck[];
  metrics: SystemMetrics | null;
  alerts: Alert[];
}

const router = new Router();
const monitoringService = new MonitoringService(config);

// Health check endpoint. Open: uptime probes depend on it. Every other
// route here needs the CRON_SECRET bearer (v1.109) — nothing in the app
// calls them, and /diagnostics describes the runtime.
router.get("/health", async(ctx) => {
  try {
    const checks = await monitoringService.performHealthChecks();
    const overallStatus = checks.some((c) => c.status === "unhealthy")
      ? "unhealthy"
      : checks.some((c) => c.status === "degraded")
        ? "degraded"
        : "healthy";

    // 503 has to keep meaning "unavailable". A degraded dependency — a
    // deliberately unconfigured carrier API, say — leaves the app serving
    // every request, and reporting that as 503 makes the endpoint
    // permanently red, which is the same bug as a check that cannot fail.
    ctx.status = overallStatus === "unhealthy" ? 503 : 200;
    ctx.body = {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      checks: checks.map((check) => ({
        name: check.name,
        status: check.status,
        responseTime: check.responseTime,
        lastChecked: check.lastChecked,
      })),
    };
  } catch (error) {
    ctx.status = 503;
    ctx.body = {
      status: "unhealthy",
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
});

// System metrics endpoint
router.get("/metrics", requireCronSecret, async(ctx) => {
  try {
    const metrics = await monitoringService.collectSystemMetrics();

    ctx.body = {
      success: true,
      data: metrics,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    ctx.status = 500;
    ctx.body = {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to collect metrics",
    };
  }
});

// System status endpoint
router.get("/status", requireCronSecret, async(ctx) => {
  try {
    const status = await monitoringService.getSystemStatus();

    ctx.status = 200;
    ctx.body = {
      success: true,
      data: status,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    ctx.status = 500;
    ctx.body = {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to get system status",
    };
  }
});

// Alerts endpoint
router.get("/alerts", requireCronSecret, async(ctx) => {
  try {
    const alerts = await monitoringService.checkAlerts();

    ctx.body = {
      success: true,
      data: alerts,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    ctx.status = 500;
    ctx.body = {
      success: false,
      error: error instanceof Error ? error.message : "Failed to check alerts",
    };
  }
});

// Performance summary endpoint
router.get("/performance", requireCronSecret, async(ctx) => {
  try {
    const status = await monitoringService.getSystemStatus();

    if (!status.metrics) {
      ctx.status = 404;
      ctx.body = { success: false, error: "No metrics available" };
      return;
    }

    const summary = {
      overall: {
        status: status.status,
        uptime: status.metrics.application.uptime,
        healthScore: calculateHealthScore(status),
      },
      resources: {
        memoryUsage: status.metrics.memory.percentage,
        cpuUsage: status.metrics.cpu.usage,
        databaseConnections: status.metrics.database.connections.active,
      },
      alerts: {
        active: status.alerts.length,
        critical: status.alerts.filter((a) => a.severity === "critical").length,
        high: status.alerts.filter((a) => a.severity === "high").length,
      },
    };

    ctx.body = {
      success: true,
      data: summary,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    ctx.status = 500;
    ctx.body = {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to get performance summary",
    };
  }
});

// System diagnostics endpoint
router.get("/diagnostics", requireCronSecret, async(ctx) => {
  try {
    const checks = await monitoringService.performHealthChecks();
    const status = await monitoringService.getSystemStatus();

    const diagnostics = {
      system: {
        platform: process.platform,
        nodeVersion: process.version,
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        cpu: process.cpuUsage(),
      },
      services: checks.map((check) => ({
        name: check.name,
        status: check.status,
        responseTime: check.responseTime,
        details: check.details,
        error: check.error,
      })),
      alerts: status.alerts.map((alert) => ({
        id: alert.id,
        severity: alert.severity,
        message: alert.message,
        timestamp: alert.timestamp,
        resolved: alert.resolved,
      })),
      recommendations: generateRecommendations(checks, status),
    };

    ctx.body = {
      success: true,
      data: diagnostics,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    ctx.status = 500;
    ctx.body = {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to get diagnostics",
    };
  }
});

// Helper methods
function calculateHealthScore(status: SystemStatus): number {
  let score = 100;

  // Deduct points for unhealthy checks
  const unhealthyChecks = status.checks.filter((c) => c.status === "unhealthy");
  score -= unhealthyChecks.length * 25;

  // Deduct points for degraded checks
  const degradedChecks = status.checks.filter((c) => c.status === "degraded");
  score -= degradedChecks.length * 10;

  // Deduct points for alerts
  score -= status.alerts.length * 5;

  // Deduct points for high resource usage
  if (status.metrics) {
    if (status.metrics.memory.percentage > 90) score -= 20;
    else if (status.metrics.memory.percentage > 80) score -= 10;
  }

  return Math.max(0, Math.min(100, score));
}

function generateRecommendations(
  checks: HealthCheck[],
  status: SystemStatus,
): string[] {
  const recommendations: string[] = [];

  // Check for unhealthy services
  const unhealthyChecks = checks.filter((c) => c.status === "unhealthy");
  if (unhealthyChecks.length > 0) {
    recommendations.push(
      `Critical: ${unhealthyChecks.map((c) => c.name).join(", ")} are unhealthy and need immediate attention`,
    );
  }

  // Check for degraded services
  const degradedChecks = checks.filter((c) => c.status === "degraded");
  if (degradedChecks.length > 0) {
    recommendations.push(
      `Warning: ${degradedChecks.map((c) => c.name).join(", ")} are degraded and should be monitored closely`,
    );
  }

  // Check for high memory usage
  if (status.metrics && status.metrics.memory.percentage > 80) {
    recommendations.push(
      `High memory usage detected (${status.metrics.memory.percentage}%). Consider scaling or optimizing memory usage`,
    );
  }


  // Check for active alerts
  if (status.alerts.length > 0) {
    const criticalAlerts = status.alerts.filter(
      (a) => a.severity === "critical",
    );
    if (criticalAlerts.length > 0) {
      recommendations.push(
        `Critical alerts active: ${criticalAlerts.map((a) => a.message).join(", ")}`,
      );
    }
  }

  if (recommendations.length === 0) {
    recommendations.push("System is running optimally");
  }

  return recommendations;
}

export { router as monitoringRoutes };
