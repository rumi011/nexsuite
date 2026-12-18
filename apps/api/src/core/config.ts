export interface AppConfig {
  baseCurrency: string;
  timezone: string;
  dateFormat: "DD-MM-YYYY" | "YYYY-MM-DD" | "MM-DD-YYYY";
  monetaryPrecision: number;
  roundingMode: "HALF_UP";
  defaultTrialDays: number;
  defaultGraceDays: number;
}

export function loadAppConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const trialDays = Number(env.NEX_DEFAULT_TRIAL_DAYS ?? "14");
  const graceDays = Number(env.NEX_DEFAULT_GRACE_DAYS ?? "7");
  if (!Number.isInteger(trialDays) || trialDays < 1) {
    throw new Error("Invalid NEX_DEFAULT_TRIAL_DAYS");
  }
  if (!Number.isInteger(graceDays) || graceDays < 0) {
    throw new Error("Invalid NEX_DEFAULT_GRACE_DAYS");
  }
  const dateFormat = env.NEX_DATE_FORMAT ?? "DD-MM-YYYY";
  if (
    dateFormat !== "DD-MM-YYYY" &&
    dateFormat !== "YYYY-MM-DD" &&
    dateFormat !== "MM-DD-YYYY"
  )
    throw new Error("Invalid NEX_DATE_FORMAT");
  const baseCurrency = env.NEX_BASE_CURRENCY ?? "USD";
  if (!/^[A-Z]{3}$/.test(baseCurrency))
    throw new Error("Invalid NEX_BASE_CURRENCY");
  const timezone = env.NEX_TIMEZONE ?? "Asia/Dhaka";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    throw new Error("Invalid NEX_TIMEZONE");
  }
  return {
    baseCurrency,
    timezone,
    dateFormat,
    monetaryPrecision: 2,
    roundingMode: "HALF_UP",
    defaultTrialDays: trialDays,
    defaultGraceDays: graceDays,
  };
}
