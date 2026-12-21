import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Inject,
  Post,
  Query,
} from "@nestjs/common";
import { IdentityService } from "./identity";

const areas = new Set(["branches", "customers", "hajj", "umrah", "travel"]);
const crmAreas = new Set(["leads", "travellers"]);
const crmCommands = new Set(["CREATE", "EDIT", "STATUS"]);
const commands = new Set(["BRANCH", "CUSTOMER", "SEASON", "CASE", "REGISTER"]);
const key = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const fields: Readonly<Record<string, readonly [number, RegExp?]>> = {
  name: [150],
  lead: [36, key],
  contactTravels: [5, /^(true|false)$/],
  service: [7, /^(Hajj|Umrah|Tour|Student)$/],
  requirement: [500],
  notes: [500],
  reason: [250],
  source: [10],
  travellers: [9, /^[1-9][0-9]*$/],
  status: [10, /^(New|Contacted|Qualified|Lost)$/],
  nationality: [2, /^[A-Z]{2}$/],
  code: [20],
  address: [300],
  email: [254],
  mobile: [20],
  kind: [10, /^(Individual|Corporate)$/],
  id: [36, key],
  person: [36, key],
  customer: [36, key],
  branch: [36, key],
  owner: [36, key],
  start: [10, date],
  end: [10, date],
  dob: [10, date],
  date: [10, date],
  departure: [10, date],
  arrival: [10, date],
  year: [4, /^\d{4}$/],
};

@Controller("api/v1/auth/operations")
export class OperationsController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  private async execute(
    cookie: string | undefined,
    operation: string,
    body: object,
    crm = false,
  ) {
    const token = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!token) throw new ForbiddenException();
    const { value } = await this.identity.operationsQuery(
      token,
      operation,
      body,
      crm,
    );
    return value;
  }

  @Get()
  @Header("Cache-Control", "private, no-store")
  list(
    @Headers("cookie") cookie: string | undefined,
    @Query("area") area: string,
    @Query("q") q: string = "",
    @Query("page") page: string = "0",
  ) {
    if (area === "capabilities")
      return this.execute(cookie, "CAPABILITIES", {});
    if (
      (!areas.has(area) && !crmAreas.has(area)) ||
      typeof q !== "string" ||
      q.length > 80 ||
      !/^\d{1,3}$/.test(page)
    )
      throw new BadRequestException("Check the search fields.");
    return this.execute(
      cookie,
      "LIST",
      {
        area,
        q: q.trim(),
        offset: Number(page) * 25,
      },
      crmAreas.has(area),
    );
  }

  @Post()
  @Header("Cache-Control", "private, no-store")
  create(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() input: unknown,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    if (typeof input !== "object" || input === null || Array.isArray(input))
      throw new BadRequestException("Check the operations fields.");
    const raw = input as Record<string, unknown>;
    if (
      typeof raw.area !== "string" ||
      (!areas.has(raw.area) && !crmAreas.has(raw.area)) ||
      typeof raw.operation !== "string" ||
      !(crmAreas.has(raw.area) ? crmCommands : commands).has(raw.operation)
    )
      throw new BadRequestException("Unrecognized operations request.");
    const body: Record<string, string> = { area: raw.area };
    for (const [field, [maximum, pattern]] of Object.entries(fields)) {
      const value = raw[field];
      if (value === undefined || value === "") continue;
      if (
        typeof value !== "string" ||
        value.length > maximum ||
        /[\u0000-\u001f]/.test(value) ||
        (pattern && !pattern.test(value))
      )
        throw new BadRequestException("Check the " + field + " field.");
      body[field] = value.trim();
    }
    return this.execute(cookie, raw.operation, body, crmAreas.has(raw.area));
  }
}
