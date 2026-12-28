import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Inject,
  NotFoundException,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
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
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasValidMagicBytes(buf: Buffer, mime: string): boolean {
  if (mime === "image/jpeg") {
    return (
      buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
    );
  }
  if (mime === "image/png") {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mime === "image/webp") {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function containsUnsafeSignature(buf: Buffer): boolean {
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true;
  if (
    buf.length >= 4 &&
    buf[0] === 0x7f &&
    buf[1] === 0x45 &&
    buf[2] === 0x4c &&
    buf[3] === 0x46
  ) {
    return true;
  }
  const lower = buf
    .subarray(0, Math.min(buf.length, 65536))
    .toString("latin1")
    .toLowerCase();
  return (
    lower.includes("<script") ||
    lower.includes("<?php") ||
    lower.includes("javascript:")
  );
}

function parseImage(raw: Record<string, unknown>, allowKeep: boolean) {
  const action = typeof raw.imageAction === "string" ? raw.imageAction : "NONE";
  if (action === "NONE" || action === "REMOVE") {
    return { imageAction: action };
  }
  if (action === "KEEP") {
    if (!allowKeep) throw new BadRequestException("Invalid image action.");
    return { imageAction: "KEEP" };
  }
  if (action !== "UPLOAD") {
    throw new BadRequestException("Invalid image action.");
  }
  if (typeof raw.imageId === "string" && uuid.test(raw.imageId)) {
    return { imageAction: "UPLOAD", imageId: raw.imageId };
  }
  const dataUrl = raw.imageDataUrl;
  if (typeof dataUrl !== "string") {
    throw new BadRequestException("Upload a valid JPG, PNG, or WebP image.");
  }
  const match = dataUrl.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/,
  );
  if (!match) {
    throw new BadRequestException(
      "Only JPG, PNG, and WebP images are allowed.",
    );
  }
  const mime = match[1] ?? "";
  const base64 = match[2] ?? "";
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new BadRequestException(
      "Only JPG, PNG, and WebP images are allowed.",
    );
  }
  const buf = Buffer.from(base64, "base64");
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    throw new BadRequestException("Package image must be 5 MB or smaller.");
  }
  if (!hasValidMagicBytes(buf, mime)) {
    throw new BadRequestException(
      "Image file signature does not match its type.",
    );
  }
  if (containsUnsafeSignature(buf)) {
    throw new BadRequestException("Image failed security scan.");
  }
  return {
    imageAction: "UPLOAD",
    imageMime: mime,
    imageBase64: base64,
    imageScanStatus: "APPROVED",
  };
}

function draft(raw: Record<string, unknown>, allowKeep = false) {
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
    meals: Array.isArray(raw.meals)
      ? raw.meals
          .filter((m): m is string => typeof m === "string")
          .map((m) => text(m, 16, /^(breakfast|lunch|dinner|snacks)$/))
      : [],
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
    ...parseImage(raw, allowKeep),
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
  async list(
    @Headers("cookie") cookie: string | undefined,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true })
    res: {
      setHeader(name: string, value: string): void;
      send(body: Buffer): void;
    },
  ) {
    if (query.image) {
      const result = (await this.command(cookie, "IMAGE", {
        id: text(query.image, 36, uuid),
        ...(query.v ? { version: text(query.v, 6, count) } : {}),
      })) as { mime?: string; data?: string } | null;
      if (!result?.mime || !result?.data) {
        throw new NotFoundException("Package image not found.");
      }
      const buf = Buffer.from(result.data, "base64");
      res.setHeader("Content-Type", result.mime);
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(buf);
      return;
    }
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

  @Post("image")
  @Header("Cache-Control", "private, no-store")
  @UseInterceptors(
    FileInterceptor("file", { limits: { fileSize: MAX_IMAGE_BYTES } }),
  )
  uploadImage(
    @Headers("cookie") cookie: string | undefined,
    @Headers("origin") origin: string | undefined,
    @UploadedFile()
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
  ) {
    if (origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000"))
      throw new ForbiddenException();
    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException("Upload a valid JPG, PNG, or WebP image.");
    }
    if (!ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      throw new BadRequestException(
        "Only JPG, PNG, and WebP images are allowed.",
      );
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException("Package image must be 5 MB or smaller.");
    }
    if (!hasValidMagicBytes(file.buffer, file.mimetype)) {
      throw new BadRequestException(
        "Image file signature does not match its type.",
      );
    }
    if (containsUnsafeSignature(file.buffer)) {
      throw new BadRequestException("Image failed security scan.");
    }
    return this.command(cookie, "STAGE_IMAGE", {
      imageMime: file.mimetype,
      imageBase64: file.buffer.toString("base64"),
      imageScanStatus: "APPROVED",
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
        ...draft(raw, true),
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
