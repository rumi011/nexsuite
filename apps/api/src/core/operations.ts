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
const crmCommands = new Set(["CREATE", "EDIT", "STATUS", "DELETE"]);
const commands = new Set(["BRANCH", "CUSTOMER", "SEASON", "CASE", "REGISTER"]);
const key = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const intakeOnly = new Set([
  "identityType",
  "identityNumber",
  "passportNumber",
  "passportIssue",
  "passportExpiry",
  "leadContact",
]);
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
  status: [10, /^(New|Contacted|Qualified|Lost|Converted)$/],
  leadContact: [5, /^(true|false)$/],
  identityType: [5, /^(NID|BIRTH)$/],
  identityNumber: [30, /^[A-Za-z0-9]{1,30}$/],
  passportNumber: [20, /^[A-Za-z0-9]{1,20}$/],
  passportIssue: [10, date],
  passportExpiry: [10, date],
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
    body: Record<string, unknown>,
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
  async list(
    @Headers("cookie") cookie: string | undefined,
    @Query("area") area: string,
    @Query("q") q: string = "",
    @Query("page") page: string = "0",
    @Query() filters: Record<string, unknown> = {},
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
    const options: Record<string, string> = {};
    if (crmAreas.has(area)) {
      for (const [name, pattern] of Object.entries({
        status: /^(New|Contacted|Qualified|Lost|Converted)$/,
        service: /^(Hajj|Umrah|Tour|Student)$/,
        owner: key,
        contact: /^(email|mobile)$/,
        linked: /^(yes|no)$/,
        sort: /^(recent|oldest|name|name-desc)$/,
      })) {
        const value = filters[name];
        if (value === undefined || value === "") continue;
        if (typeof value !== "string" || !pattern.test(value))
          throw new BadRequestException("Check the " + name + " filter.");
        options[name] = value;
      }
    }
    const limit = 10;
    const result = await this.execute(
      cookie,
      "LIST",
      {
        ...options,
        area,
        q: q.trim(),
        offset: Number(page) * limit,
      },
      crmAreas.has(area),
    );
    return {
      ...result,
      items: result.items.slice(0, limit),
      hasNext: result.items.length > limit,
    };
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
      if (
        intakeOnly.has(field) &&
        (raw.area !== "travellers" ||
          !["CREATE", "EDIT"].includes(raw.operation))
      )
        continue;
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
