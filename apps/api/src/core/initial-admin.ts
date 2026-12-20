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
import { digest, opaqueToken } from "./auth-crypto";
import { CompanyRegistry } from "./company-registry";

function key(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
  )
    throw new BadRequestException("Choose a valid record.");
  return value;
}

@Controller("api/v1/auth/initial-admin")
export class InitialAdminController {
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
  async overview(
    @Headers("cookie") cookie: string | undefined,
    @Query("company") company: unknown,
  ) {
    const result = await this.registry.query(
      "SELECT authority.initial_admin_overview($1,$2) AS value",
      [this.token(cookie), key(company)],
    );
    return result.rows[0].value;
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
    const { operation, mobile } = body;
    if (
      operation !== "RESERVE" &&
      operation !== "APPROVE" &&
      operation !== "CANCEL"
    )
      throw new BadRequestException("Choose an invitation action.");
    if (
      operation === "RESERVE" &&
      (typeof mobile !== "string" || !/^\+?[0-9]{7,19}$/.test(mobile))
    )
      throw new BadRequestException("Enter a valid contact phone number.");
    const code =
      operation === "APPROVE" || operation === "RESERVE" ? opaqueToken() : null;
    const result = await this.registry.query(
      "SELECT authority.initial_admin_command($1,$2,$3,$4,$5,$6) AS id",
      [
        this.token(cookie),
        key(body.company),
        operation,
        operation === "RESERVE" ? null : key(body.id),
        operation === "RESERVE" ? mobile : null,
        code ? digest(code) : null,
      ],
      {
        duplicate:
          "No seat is available, or the first administrator or invitation already exists.",
        invalid:
          "An active license and registered company are required, and the invitation must still be pending.",
      },
    );
    return code ? { ...result.rows[0], code } : result.rows[0];
  }
}
