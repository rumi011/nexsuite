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

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const money = /^\d{1,12}(?:\.\d{1,2})?$/;
const count = /^[1-9]\d{0,5}$/;

function text(value: unknown, max: number, pattern?: RegExp): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    (pattern && !pattern.test(value))
  )
    throw new BadRequestException(
      "Check the required package fields, amounts and dates.",
    );
  return value.trim();
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestException();
  return value as Record<string, unknown>;
}
function lines(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 30)
    throw new BadRequestException("Add between 1 and 30 lines.");
  return value.map(record);
}
function draft(raw: Record<string, unknown>) {
  if (typeof raw.shifting !== "boolean")
    throw new BadRequestException("Choose shifting or non-shifting.");
  return {
    name: text(raw.name, 120),
    tier: text(raw.tier, 8, /^(Economy|Standard|Premium|Custom)$/),
    shifting: raw.shifting,
    travelFrom: text(raw.travelFrom, 10, date),
    travelTo: text(raw.travelTo, 10, date),
    duration: text(raw.duration, 6, count),
    capacity: text(raw.capacity, 6, count),
    itinerary: text(raw.itinerary, 1500),
    makkah: text(raw.makkah, 500),
    madinah: text(raw.madinah, 500),
    ...(raw.aziziyah || raw.shifting
      ? { aziziyah: text(raw.aziziyah, 500) }
      : {}),
    inclusions: text(raw.inclusions, 1500),
    exclusions: text(raw.exclusions, 1500),
    terms: text(raw.terms, 1500),
    ...(raw.planned ? { planned: text(raw.planned, 6, count) } : {}),
    rooms: lines(raw.rooms).map((line) => ({
      label: text(line.label, 100),
      price: text(line.price, 15, money),
      ...(line.upgradeLabel || line.upgradePrice
        ? {
            upgradeLabel: text(line.upgradeLabel, 100),
            upgradePrice: text(line.upgradePrice, 15, money),
          }
        : {}),
    })),
    costs: lines(raw.costs).map((line) => ({
      label: text(line.label, 120),
      basis: text(line.basis, 6, /^(PERSON|GROUP)$/),
      quantity: text(line.quantity, 13, /^(?=.*[1-9])\d{1,9}(?:\.\d{1,3})?$/),
      unitCost: text(line.unitCost, 15, money),
    })),
  };
}

@Controller("api/v1/auth/hajj-packages")
export class HajjPackagesController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  private async command(
    cookie: string | undefined,
    operation: string,
    body: Record<string, unknown>,
  ) {
    const token = cookie?.match(
      /(?:^|; )nex_access=([A-Za-z0-9_-]{43})(?:;|$)/,
    )?.[1];
    if (!token) throw new ForbiddenException();
    return (
      await this.identity.operationsQuery(
        token,
        operation,
        body,
        "hajj-packages",
      )
    ).value;
  }

  @Get()
  @Header("Cache-Control", "private, no-store")
  list(
    @Headers("cookie") cookie: string | undefined,
    @Query() query: Record<string, unknown>,
  ) {
    if (query.id)
      return this.command(cookie, "DETAIL", {
        id: text(query.id, 36, uuid),
        ...(query.caseSearch ? { caseSearch: text(query.caseSearch, 80) } : {}),
      });
    return this.command(cookie, "LIST", {
      ...(query.q ? { q: text(query.q, 80) } : {}),
      ...(query.year ? { year: text(query.year, 4, /^\d{4}$/) } : {}),
      ...(query.status
        ? {
            status: text(
              query.status,
              14,
              /^(Draft|Active|Closed|Fully booked)$/,
            ),
          }
        : {}),
      ...(query.sort
        ? { sort: text(query.sort, 6, /^(recent|name|price)$/) }
        : {}),
      offset: query.page ? Number(text(query.page, 3, /^\d{1,3}$/)) * 12 : 0,
    });
  }

  @Post()
  @Header("Cache-Control", "private, no-store")
  save(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() body: unknown,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    const raw = record(body);
    const operation = text(
      raw.operation,
      8,
      /^(CREATE|REVISE|ACTIVATE|CLOSE|HOLD)$/,
    );
    if (operation === "CREATE")
      return this.command(cookie, operation, {
        year: text(raw.year, 4, /^\d{4}$/),
        ...draft(raw),
      });
    const id = text(raw.id, 36, uuid);
    if (operation === "REVISE")
      return this.command(cookie, operation, {
        id,
        version: text(raw.version, 6, count),
        ...draft(raw),
      });
    if (operation === "HOLD")
      return this.command(cookie, operation, {
        id,
        version: text(raw.version, 6, count),
        caseId: text(raw.caseId, 36, uuid),
        room: text(raw.room, 2, count),
        upgrade: raw.upgrade === true,
      });
    return this.command(cookie, operation, { id });
  }
}
