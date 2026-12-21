import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  Query,
} from "@nestjs/common";
import { digest, opaqueToken } from "./auth-crypto";
import { IdentityService } from "./identity";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function field(value: unknown, pattern: RegExp, maximum: number) {
  if (
    typeof value !== "string" ||
    value.length > maximum ||
    !pattern.test(value)
  )
    throw new BadRequestException("Check the company user fields.");
  return value;
}
@Controller("api/v1/auth/team")
export class CompanyUsersController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}
  private token(cookie?: string) {
    const value = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!value) throw new ForbiddenException();
    return digest(value);
  }
  private origin(value?: string) {
    if (value !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
  }
  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(
    @Headers("cookie") cookie: string | undefined,
    @Query("company") company: unknown,
    @Query("q") q: unknown,
    @Query("page") page: unknown,
  ) {
    const limit = company === undefined ? 10 : 25;
    const offset =
      page === undefined ? 0 : Number(field(page, /^\d{1,3}$/, 3)) * limit;
    const search =
      q === undefined
        ? ""
        : field(q, /^[^\u0000-\u001f]*$/, 80)
            .trim()
            .toLowerCase();
    const result = await this.identity.teamQuery(
      "SELECT authority.team_overview($1,$2,$3,$4) AS value",
      [
        this.token(cookie),
        company === undefined ? null : field(company, uuid, 36),
        search,
        offset,
      ],
    );
    if (company !== undefined) return result.value;
    const { users } = result.value;
    return {
      ...result.value,
      users: users.slice(0, limit),
      hasNext: users.length > limit,
    };
  }
  @Post()
  @Header("Cache-Control", "private, no-store")
  async command(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() raw: unknown,
  ) {
    this.origin(origin);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new BadRequestException();
    const body = raw as Record<string, unknown>;
    const operation = field(
      body.operation,
      /^(INVITE|CANCEL|DISABLE|RESTORE|APPLY|APPROVE|DISMISS)$/,
      10,
    );
    const payload: Record<string, unknown> = {};
    let code: string | null = null;
    if (operation === "INVITE") {
      payload.email = field(
        body.email,
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
        254,
      ).toLowerCase();
      payload.mobile = field(body.mobile, /^\+?[0-9]{7,19}$/, 20);
      payload.login = field(body.login, /^[a-z0-9][a-z0-9._-]*$/, 100);
      code = opaqueToken();
      payload.digest = digest(code).toString("hex");
    } else {
      payload.id = field(body.id, uuid, 36);
    }
    if (operation === "APPLY") {
      payload.role = field(body.role, /^(USER|ADMIN)$/, 5);
      if (!Array.isArray(body.grants) || body.grants.length > 64)
        throw new BadRequestException("Choose valid grants.");
      payload.grants = body.grants.map((grant: unknown) => {
        if (typeof grant !== "object" || grant === null)
          throw new BadRequestException();
        const value = grant as Record<string, unknown>;
        return {
          feature: field(value.feature, /^[a-z0-9][a-z0-9_.-]*$/, 60),
          action: field(value.action, /^[a-zA-Z ]+$/, 24),
        };
      });
    }
    if (operation === "APPROVE" || operation === "DISMISS")
      payload.company = field(body.company, uuid, 36);
    const result = await this.identity.teamQuery(
      "SELECT authority.team_command($1,$2,$3) AS id",
      [this.token(cookie), operation, payload],
    );
    return code ? { ...result, code } : result;
  }
  @Post("activate")
  @HttpCode(204)
  activate(
    @Headers("origin") origin: string | undefined,
    @Body() body: { code?: unknown; password?: unknown },
  ) {
    this.origin(origin);
    return this.identity.acceptInitialAdmin(body?.code, body?.password, true);
  }
}
