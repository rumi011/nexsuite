import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Post,
  Query,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Pool } from "pg";
import { digest } from "./auth-crypto";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const money = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/;
const iso = /^\d{4}-\d{2}-\d{2}$/;
const billingRuleErrors = new Set([
  "Unknown company",
  "Ineligible invoice period",
  "Select a published plan effective on the start date",
  "Renewal must retain the contracted plan",
  "Renew from the current paid term end",
  "Separate service and add-on fees are not supported by this base invoice",
  "Subscription fee frequency must match the contracted term",
  "Missing fee for the contracted billing period",
  "Ineligible funding",
  "Invoice already activated",
  "Verified funding must cover the invoice",
  "Invoice funding or authority changed",
  "Approved term overlaps or would be backdated",
]);

function required(value: unknown, limit: number, pattern?: RegExp) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > limit ||
    (pattern && !pattern.test(value))
  )
    throw new BadRequestException("Check the billing fields and try again.");
  return value.trim();
}

function validDate(value: unknown) {
  const day = required(value, 10, iso);
  const instant = new Date(day + "T00:00:00Z");
  if (
    day.startsWith("0000") ||
    !Number.isFinite(instant.valueOf()) ||
    instant.toISOString().slice(0, 10) !== day
  )
    throw new BadRequestException("Enter a valid billing date.");
  return day;
}

@Controller("api/v1/auth/billing")
export class SubscriptionBillingController {
  private readonly pool?: Pool;

  constructor() {
    if (!process.env.NEX_BILLING_DATABASE_URL) return;
    this.pool = new Pool({
      connectionString: process.env.NEX_BILLING_DATABASE_URL,
      max: 3,
      connectionTimeoutMillis: 1500,
      statement_timeout: 3000,
    });
    this.pool.on("error", () =>
      console.error("Billing database connection lost"),
    );
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }

  private token(cookie?: string) {
    const value = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!value) throw new ForbiddenException();
    return digest(value);
  }

  private async execute(sql: string, values: unknown[]) {
    if (!this.pool)
      throw new ServiceUnavailableException(
        "Billing authority is unavailable.",
      );
    try {
      return (await this.pool.query(sql, values)).rows[0];
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? error.code : null;
      if (code === "42501")
        throw new ForbiddenException(
          "This billing action requires an authorized independent actor.",
        );
      if (code === "23505")
        throw new ConflictException(
          "Duplicate evidence, open invoice, or overlapping term.",
        );
      if (
        code === "23514" ||
        code === "23502" ||
        code === "22001" ||
        code === "22003"
      )
        throw new BadRequestException(
          error instanceof Error && billingRuleErrors.has(error.message)
            ? error.message
            : "Billing terms are not eligible.",
        );
      throw new ServiceUnavailableException(
        "Billing authority is unavailable.",
      );
    }
  }

  @Get()
  async overview(
    @Headers("cookie") cookie: string | undefined,
    @Query("company") company: unknown,
  ) {
    const result = await this.execute(
      "SELECT authority.subscription_billing_overview($1,$2) AS value",
      [this.token(cookie), required(company, 36, uuid)],
    );
    return result.value;
  }

  @Post()
  async command(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() input: unknown,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    if (typeof input !== "object" || input === null || Array.isArray(input))
      throw new BadRequestException();
    const body = input as Record<string, unknown>;
    const operation = body.operation;
    if (
      operation !== "ISSUE" &&
      operation !== "RECORD" &&
      operation !== "VERIFY" &&
      operation !== "REQUEST" &&
      operation !== "APPROVE"
    )
      throw new BadRequestException("Choose a supported billing action.");
    const id = required(body.id, 36, uuid);
    const data: Record<string, string> = { id };
    if (operation === "ISSUE") {
      data.start = validDate(body.start);
      if (body.plan) data.plan = required(body.plan, 36, uuid);
    } else {
      data.invoice = required(body.invoice, 36, uuid);
    }
    if (operation === "RECORD") {
      if (body.kind !== "RECEIPT" && body.kind !== "CREDIT")
        throw new BadRequestException("Choose receipt or credit.");
      data.kind = body.kind;
      data.channel =
        body.kind === "CREDIT"
          ? "APPROVED_CREDIT"
          : required(body.channel, 7, /^(CASH|BANK|MFS|CHEQUE|GATEWAY)$/);
      data.reference = required(body.reference, 100).toUpperCase();
      data.payer = required(body.payer, 150);
      data.amount = required(body.amount, 19, money);
      data.date = validDate(body.date);
      if (!/[1-9]/.test(data.amount))
        throw new BadRequestException("Funding must be positive.");
    }
    return this.execute(
      "SELECT authority.subscription_billing_command($1,$2,$3,$4) AS id",
      [this.token(cookie), required(body.company, 36, uuid), operation, data],
    );
  }
}
