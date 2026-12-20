import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Post,
  ForbiddenException,
} from "@nestjs/common";
import { digest } from "./auth-crypto";
import { CompanyRegistry } from "./company-registry";
import { loadAppConfig } from "./config";

const operations = ["module", "feature", "draft", "publish", "retire"];
const terms = ["ONE_TIME", "MONTHLY", "YEARLY"];
const kinds = [
  "LICENSE",
  "SUBSCRIPTION",
  "INSTALLATION",
  "HOSTING",
  "MAINTENANCE",
  "ADD_ON",
];
const categories = ["CORE", "COMMON", "VERTICAL", "OPTIONAL", "PLATFORM"];
const identifier = /^[a-z][a-z0-9_.-]{0,59}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const decimal = /^\d{1,16}(?:\.\d{1,2})?$/;
function invalid(): never {
  throw new BadRequestException("Check the catalog or plan fields.");
}
function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}
function text(input: unknown, max: number, pattern?: RegExp) {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input.trim().length > max ||
    (pattern && !pattern.test(input.trim()))
  )
    invalid();
  return input.trim();
}
function enumeration(input: unknown, values: string[]) {
  if (typeof input !== "string" || !values.includes(input)) invalid();
  return input;
}
function list(
  input: unknown,
  limit: number,
  parse: (value: unknown) => string,
) {
  if (!Array.isArray(input) || input.length > limit) invalid();
  const result = input.map(parse);
  if (new Set(result).size !== result.length) invalid();
  return result;
}
function integer(input: unknown, min: number, max: number) {
  if (
    typeof input !== "number" ||
    !Number.isInteger(input) ||
    input < min ||
    input > max
  )
    invalid();
  return input;
}
function flag(input: unknown) {
  if (typeof input !== "boolean") invalid();
  return input;
}
function validDate(input: unknown) {
  const value = text(input, 10, date);
  const parsed = new Date(value + "T00:00:00Z");
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    invalid();
  return value;
}
function validate(operation: string, data: Record<string, unknown>) {
  if (operation === "module" || operation === "feature") {
    const common = {
      code: text(data.code, operation === "module" ? 30 : 60, identifier),
      name: text(data.name, operation === "module" ? 100 : 120),
      dependencies: list(data.dependencies ?? [], 50, (value) =>
        text(value, 60, identifier),
      ),
      mandatory: flag(data.mandatory ?? false),
      active: flag(data.active ?? true),
    };
    return operation === "module"
      ? { ...common, category: enumeration(data.category, categories) }
      : {
          ...common,
          module: text(data.module, 30, identifier),
          actions: list(data.actions, 16, (value) => text(value, 20)),
        };
  }
  if (operation !== "draft") return { id: text(data.id, 36, uuid) };
  const defaults = loadAppConfig();
  const term = enumeration(data.term, terms);
  const effectiveFrom = validDate(data.effectiveFrom),
    effectiveTo = validDate(data.effectiveTo);
  if (
    effectiveFrom > effectiveTo ||
    !Array.isArray(data.fees) ||
    data.fees.length > 30
  )
    invalid();
  const grants = Object.entries(object(data.grants));
  if (grants.length > 200) invalid();
  const currency = text(
    data.currency ?? defaults.baseCurrency,
    3,
    /^[A-Z]{3}$/,
  );
  if (!Intl.supportedValuesOf("currency").includes(currency)) invalid();
  return {
    ...(data.planId
      ? { planId: text(data.planId, 36, uuid) }
      : { name: text(data.name, 100) }),
    term,
    currency,
    effectiveFrom,
    effectiveTo,
    userLimit: integer(data.userLimit ?? 5, 1, 2147483647),
    branchLimit: integer(data.branchLimit ?? 1, 1, 2147483647),
    storageMb: integer(data.storageMb ?? 1024, 100, 2147483647),
    trialDays: integer(data.trialDays ?? defaults.defaultTrialDays, 0, 90),
    graceDays: integer(data.graceDays ?? defaults.defaultGraceDays, 0, 30),
    maintenanceIncluded: flag(data.maintenanceIncluded ?? term !== "ONE_TIME"),
    ...(data.portalSeats !== undefined && data.portalSeats !== null
      ? { portalSeats: integer(data.portalSeats, 0, 2147483647) }
      : {}),
    modules: list(data.modules, 100, (value) => text(value, 30, identifier)),
    grants: Object.fromEntries(
      grants.map(([code, actions]) => [
        text(code, 60, identifier),
        list(actions, 16, (value) => text(value, 20)),
      ]),
    ),
    fees: data.fees.map((input) => {
      const fee = object(input),
        kind = enumeration(fee.kind, kinds),
        taxRate = text(fee.taxRate, 6, decimal);
      if (Number(taxRate) > 100) invalid();
      return {
        kind,
        frequency: enumeration(fee.frequency, terms),
        amount: text(fee.amount, 19, decimal),
        taxRate,
        taxTreatment: enumeration(fee.taxTreatment, ["INCLUSIVE", "EXCLUSIVE"]),
        ...(kind === "ADD_ON"
          ? {
              addOnCode: text(fee.addOnCode, 30, identifier),
              addOnLimit: integer(fee.addOnLimit, 0, 2147483647),
              addOnFrom: validDate(fee.addOnFrom),
              addOnTo: validDate(fee.addOnTo),
            }
          : {}),
      };
    }),
  };
}
const planValidationMessages: ReadonlyMap<string, string> = new Map(
  Object.entries({
    plan_modules_duplicate: "Modules: select each module only once.",
    plan_modules_requires_service:
      "Modules: select at least one Vertical or Common module. If none are listed, register one under Modules first.",
    plan_modules_inactive: "Modules: select only active modules.",
    plan_modules_mandatory: "Modules: include every mandatory module.",
    plan_modules_dependencies:
      "Modules: include the dependencies of every selected module.",
    plan_grants_required:
      "Feature actions: select at least one action. If no features are listed, register a feature for a selected module first.",
    plan_grants_invalid:
      "Feature actions: choose permitted actions for active features in selected modules and include their feature dependencies.",
    plan_grants_mandatory:
      "Feature actions: include an action for every mandatory feature.",
    plan_fee_term_required:
      "Fees: a One-time plan requires a License fee; a Monthly or Yearly plan requires a Subscription fee at the matching frequency.",
    plan_fee_frequency:
      "Fee frequency: Subscription fees must match a Monthly or Yearly plan; do not use Subscription for a One-time plan.",
    plan_fee_addon_module:
      "Add-on module: select an active optional module and include its dependencies.",
    plan_fee_addon_period:
      "Add-on dates: enter dates within the plan?s effective period.",
  }),
);

@Controller("api/v1/auth/catalog")
export class CatalogController {
  constructor(
    @Inject(CompanyRegistry) private readonly registry: CompanyRegistry,
  ) {}
  private token(cookie?: string) {
    const token = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!token) throw new ForbiddenException();
    return digest(token);
  }
  @Get()
  async read(@Headers("cookie") cookie: string | undefined) {
    const result = await this.registry.query(
      "SELECT authority.catalog_snapshot($1) AS value",
      [this.token(cookie)],
    );
    const config = loadAppConfig();
    return {
      ...result.rows[0].value,
      defaults: {
        currency: config.baseCurrency,
        trialDays: config.defaultTrialDays,
        graceDays: config.defaultGraceDays,
      },
    };
  }
  @Post()
  async write(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() raw: unknown,
  ) {
    if (
      !origin ||
      origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000")
    )
      throw new ForbiddenException();
    const body = object(raw),
      operation = enumeration(body.operation, operations);
    const result = await this.registry.query(
      "SELECT authority.catalog_command($1,$2,$3) AS id",
      [this.token(cookie), operation, validate(operation, object(body.data))],
      {
        duplicate: "Catalog code, plan name or effective period conflicts.",
        invalid: "A catalog, dependency, fee or plan constraint was not met.",
        validation: planValidationMessages,
      },
    );
    return result.rows[0];
  }
}
