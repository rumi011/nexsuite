export type LocalService = "web" | "api" | "worker";

export const WORKSPACE_DEFAULTS = {
  baseCurrency: "USD",
  timezone: "Asia/Dhaka",
  dateFormat: "DD-MM-YYYY",
  monetaryPrecision: 2,
  roundingMode: "HALF_UP" as const,
  trialDays: 14,
  graceDays: 7,
  fiscalYearStartMonth: 1,
} as const;

export type RoundingMode = "HALF_UP";
