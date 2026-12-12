/**
 * The merchant's live plan tier from GET /api/plan (v1.97). null means not
 * known yet — still loading, or the lookup failed — so callers can hide
 * plan-dependent UI instead of guessing.
 */
import { useEffect, useState } from "react";
import { apiClient } from "../utils/api-client";

export function usePlan(): string | null {
  const [plan, setPlan] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getPlan()
      .then(response => {
        if (!cancelled && response.success && response.data?.plan) {
          setPlan(response.data.plan);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return plan;
}
