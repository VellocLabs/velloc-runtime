// In-memory per-row open state, surviving the live → persisted remount but not a page
// reload. The card-level open state lives in `PlanCard`.
export const toolPlanRowOpenState = new Map<string, boolean>();
