import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Post,
  Query,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Pool } from "pg";
import { digest } from "./auth-crypto";
import { loadAppConfig } from "./config";

const statuses = [
  "PENDING",
  "TRIAL",
  "ACTIVE",
  "GRACE",
  "EXPIRED",
  "SUSPENDED",
  "CLOSED",
];
const verticals = ["HAJJ", "UMRAH", "TOUR", "EDUCATION", "STANDALONE"];
function textField(value: unknown, max: number, optional = false) {
  if (optional && (value === undefined || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    throw new BadRequestException("Check the required fields and lengths.");
  return value.trim();
}
function email(value: unknown) {
  const address = textField(value, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))
    throw new BadRequestException("Use a valid email address.");
  return address;
}
function configuration(body: Record<string, unknown>) {
  const fiscalMonth = Number(body.fiscalMonth ?? 1);
  if (!Number.isInteger(fiscalMonth) || fiscalMonth < 1 || fiscalMonth > 12)
    throw new BadRequestException("Choose a fiscal year start month.");
  try {
    const parsed = loadAppConfig({
      NEX_BASE_CURRENCY: textField(body.currency ?? "USD", 3),
      NEX_TIMEZONE: textField(body.timezone ?? "Asia/Dhaka", 80),
      NEX_DATE_FORMAT: textField(body.dateFormat ?? "DD-MM-YYYY", 10),
    });
    if (!Intl.supportedValuesOf("currency").includes(parsed.baseCurrency))
      throw new Error();
    return {
      fiscalMonth,
      currency: parsed.baseCurrency,
      timezone: parsed.timezone,
      dateFormat: parsed.dateFormat,
    };
  } catch {
    throw new BadRequestException(
      "Use a valid currency, timezone and date format.",
    );
  }
}
function registration(body: Record<string, unknown>) {
  const code = textField(body.code, 20).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(code) || code.length < 3)
    throw new BadRequestException(
      "Use a company code of 3-20 letters, digits or hyphens.",
    );
  const selected = body.verticals;
  if (
    !Array.isArray(selected) ||
    selected.length < 1 ||
    selected.length > 5 ||
    new Set(selected).size !== selected.length ||
    selected.some((value) => !verticals.includes(value))
  )
    throw new BadRequestException(
      "Select at least one supported business vertical.",
    );
  const phone = textField(body.phone, 20);
  if (!/^[+0-9][0-9 ()-]+$/.test(phone) || phone.replace(/\D/g, "").length < 7)
    throw new BadRequestException("Use a valid phone number.");
  const country = textField(body.country ?? "BD", 2).toUpperCase();
  if (
    !/^[A-Z]{2}$/.test(country) ||
    !new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(
      country,
    )
  )
    throw new BadRequestException(
      "Use a valid two-letter billing country code.",
    );
  return {
    code,
    slug: code,
    name: textField(body.name, 120),
    legal: textField(body.legal, 150),
    owner: textField(body.owner, 150),
    phone,
    email: email(body.email),
    address: textField(body.address, 300),
    country,
    adminEmail: email(body.adminEmail),
    tradeLicense: textField(body.tradeLicense, 60, true),
    verticals: selected,
    ...configuration(body),
  };
}
export class CompanyRegistry {
  private readonly pool: Pool | undefined;
  constructor() {
    const connectionString = process.env.NEX_PLATFORM_DATABASE_URL;
    if (
      connectionString &&
      new URL(connectionString).username === "platform_service"
    ) {
      this.pool = new Pool({
        connectionString,
        max: 3,
        connectionTimeoutMillis: 1500,
        statement_timeout: 3000,
      });
      this.pool.on("error", () =>
        console.error("Platform database connection lost"),
      );
    }
  }
  async onModuleDestroy() {
    await this.pool?.end();
  }
  async query(
    sql: string,
    values: unknown[],
    messages?: {
      duplicate: string;
      invalid: string;
      validation?: ReadonlyMap<string, string>;
    },
  ) {
    if (!this.pool) throw new ServiceUnavailableException();
    try {
      return await this.pool.query(sql, values);
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? error.code : null;
      if (code === "42501") throw new ForbiddenException();
      if (code === "23505")
        throw new ConflictException(
          messages?.duplicate ?? "The company code is already registered.",
        );
      if (
        messages &&
        (code === "23514" ||
          code === "23503" ||
          code === "22007" ||
          code === "22008" ||
          code === "P0002")
      ) {
        const constraint =
          error instanceof Error && "constraint" in error
            ? error.constraint
            : undefined;
        throw new BadRequestException(
          (code === "23514" && typeof constraint === "string"
            ? messages.validation?.get(constraint)
            : undefined) ?? messages.invalid,
        );
      }
      throw new ServiceUnavailableException();
    }
  }
}

@Controller("api/v1/auth/companies")
export class CompanyController {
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
  async list(
    @Headers("cookie") cookie: string | undefined,
    @Query("q") phrase = "",
    @Query("status") status = "",
    @Query("page") page = "0",
  ) {
    const key = this.token(cookie);
    const index = Number(page);
    if (
      typeof phrase !== "string" ||
      phrase.length > 120 ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > 1000 ||
      (status !== "" && !statuses.includes(status))
    )
      throw new BadRequestException("Invalid registry filters.");
    const result = await this.registry.query(
      "SELECT * FROM authority.company_registry($1,$2,$3,$4)",
      [key, phrase.trim(), status, index],
    );
    return { items: result.rows.slice(0, 20), more: result.rows.length > 20 };
  }
  @Post()
  async save(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    if (
      !origin ||
      origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000")
    )
      throw new ForbiddenException();
    const key = this.token(cookie);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new BadRequestException();
    const id = body.id ?? null;
    if (
      id !== null &&
      (typeof id !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    )
      throw new BadRequestException("Invalid company.");
    const details = id === null ? registration(body) : configuration(body);
    const result = await this.registry.query(
      "SELECT authority.save_pending_company($1,$2,$3) AS id",
      [key, id, details],
    );
    return result.rows[0];
  }
}
