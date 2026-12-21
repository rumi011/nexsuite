import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Post,
  Query,
} from "@nestjs/common";
import { digest } from "./auth-crypto";
import { CompanyRegistry } from "./company-registry";

function uuid(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  )
    throw new BadRequestException("Choose a valid record.");
  return value;
}

function date(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value))
    throw new BadRequestException("Choose a valid trial start date.");
  const parsed = new Date(value + "T00:00:00Z");
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value ||
    value.startsWith("0000")
  )
    throw new BadRequestException("Choose a valid trial start date.");
  return value;
}

@Controller("api/v1/auth/licenses")
export class CompanyLicenseController {
  constructor(
    @Inject(CompanyRegistry) private readonly registry: CompanyRegistry,
  ) {}

  private token(cookie?: string) {
    const value = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!value) throw new ForbiddenException();
    return digest(value);
  }

  @Get()
  async read(
    @Headers("cookie") cookie: string | undefined,
    @Query("company") company: unknown,
  ) {
    const result = await this.registry.query(
      "SELECT authority.license_overview($1,$2) || jsonb_build_object('emergencies',authority.emergency_reviews($1,$2)) AS value",
      [this.token(cookie), uuid(company)],
    );
    return result.rows[0].value;
  }

  @Post("trial-entitlements")
  async expandTrial(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() raw: unknown,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new BadRequestException();
    const body = raw as Record<string, unknown>;
    const { version, reason } = body;
    if (
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1 ||
      version >= 2147483647 ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 500
    )
      throw new BadRequestException(
        "Provide the expected version and a reason.",
      );
    const result = await this.registry.query(
      "SELECT authority.expand_trial_entitlements($1,$2,$3,$4,$5,$6) AS version",
      [
        this.token(cookie),
        uuid(body.company),
        uuid(body.id),
        uuid(body.plan),
        version,
        reason.trim(),
      ],
      {
        duplicate:
          "The trial version or request conflicts with an existing change.",
        invalid:
          "Select a published, zero-priced plan that adds permissions without changing the trial period, quotas, or terms.",
      },
    );
    return result.rows[0];
  }

  @Post()
  async command(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() raw: unknown,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new BadRequestException();
    const body = raw as Record<string, unknown>;
    const { operation, version, reason } = body;
    if (
      operation !== "TRIAL" &&
      operation !== "SUSPEND" &&
      operation !== "LIFT" &&
      operation !== "APPROVE" &&
      operation !== "DISMISS" &&
      operation !== "EMERGENCY" &&
      operation !== "REVIEW_EMERGENCY"
    )
      throw new BadRequestException("Choose a license operation.");
    const proposing =
      operation !== "APPROVE" &&
      operation !== "DISMISS" &&
      operation !== "REVIEW_EMERGENCY";
    if (
      proposing &&
      (typeof version !== "number" ||
        !Number.isInteger(version) ||
        version < 0 ||
        version >= 2147483647 ||
        typeof reason !== "string" ||
        !reason.trim() ||
        reason.length > 500)
    )
      throw new BadRequestException(
        "Provide the expected version and a reason.",
      );
    if (operation === "EMERGENCY")
      throw new ForbiddenException(
        "Emergency suspension is disabled pending an approved step-up control.",
      );
    if (operation === "REVIEW_EMERGENCY") {
      if (typeof body.confirmed !== "boolean")
        throw new BadRequestException("Choose a review outcome.");
      await this.registry.query(
        "SELECT authority.review_emergency($1,$2,$3,$4)",
        [this.token(cookie), uuid(body.company), uuid(body.id), body.confirmed],
      );
      return { reviewed: true };
    }
    const result = await this.registry.query(
      "SELECT authority.license_command($1,$2,$3,$4,$5,$6,$7,$8) AS version",
      [
        this.token(cookie),
        uuid(body.id),
        uuid(body.company),
        proposing ? version : null,
        operation,
        operation === "TRIAL" ? uuid(body.plan) : null,
        operation === "TRIAL" ? date(body.startsOn) : null,
        typeof reason === "string" && proposing ? reason.trim() : null,
      ],
      {
        duplicate:
          "The license request conflicts with an existing term or version.",
        invalid: "This plan, date, or lifecycle transition is not eligible.",
      },
    );
    return result.rows[0];
  }
}
