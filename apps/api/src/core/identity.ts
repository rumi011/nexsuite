import { protectTravellerIdentifiers } from "./traveller-intake";
import { randomBytes, randomUUID } from "node:crypto";
import { runTenantTransaction } from "./tenant-transaction";
import {
  Body,
  Controller,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  Res,
  Sse,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Pool, type PoolClient } from "pg";
import {
  defer,
  exhaustMap,
  filter,
  finalize,
  map,
  takeUntil,
  takeWhile,
  timer,
} from "rxjs";
import {
  digest,
  hashPassword,
  opaqueToken,
  openMfa,
  sealMfa,
  base32,
  verifyPassword,
  verifyTotp,
} from "./auth-crypto";

type Reply = {
  cookie(name: string, value: string, options: object): void;
  clearCookie(name: string, options: object): void;
};
type Login = { email?: unknown; password?: unknown; membership?: unknown };
export class IdentityService {
  private readonly pool: Pool | undefined;
  private readonly key: Buffer | undefined;
  private readonly operationsPool: Pool | undefined;
  private dummy?: Promise<string>;
  private licenseStreams = 0;
  constructor() {
    const url = process.env.NEX_IDENTITY_DATABASE_URL;
    const key = process.env.NEX_MFA_KEY;
    const tenantUrl = process.env.NEX_TENANT_DATABASE_URL;
    if (tenantUrl && new URL(tenantUrl).username === "tenant_runtime") {
      this.operationsPool = new Pool({
        connectionString: tenantUrl,
        max: 4,
        connectionTimeoutMillis: 1500,
        statement_timeout: 3000,
      });
      this.operationsPool.on("error", () =>
        console.error("Tenant operations database connection lost"),
      );
    }
    if (url && key && /^[a-f0-9]{64}$/i.test(key)) {
      this.pool = new Pool({
        connectionString: url,
        max: 4,
        connectionTimeoutMillis: 1500,
        statement_timeout: 3000,
      });
      this.pool.on("error", () =>
        console.error("Identity database connection lost"),
      );
      this.key = Buffer.from(key, "hex");
    }
  }
  async onModuleDestroy() {
    await Promise.all([this.pool?.end(), this.operationsPool?.end()]);
  }
  private db() {
    if (!this.pool) throw new ServiceUnavailableException();
    return this.pool;
  }
  private async transaction<T>(run: (db: PoolClient) => Promise<T>) {
    const db = await this.db().connect();
    let discard = false;
    try {
      await db.query("BEGIN");
      const result = await run(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await db.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      db.release(discard);
    }
  }
  private async event(
    db: PoolClient,
    id: string | null,
    membership: string | null,
    action: string,
    ok: boolean,
  ) {
    await db.query(
      "INSERT INTO identity.auth_event(credential_id,membership_id,action,succeeded) VALUES($1,$2,$3,$4)",
      [id, membership, action, ok],
    );
  }
  private async rateLimit(bucket: Buffer, limit: number) {
    const result = await this.db().query(
      `
      INSERT INTO identity.login_attempt VALUES($1,clock_timestamp(),1)
      ON CONFLICT(digest) DO UPDATE SET
       attempts=CASE WHEN identity.login_attempt.started_at<=clock_timestamp()-interval '15 minutes' THEN 1 ELSE identity.login_attempt.attempts+1 END,
       started_at=CASE WHEN identity.login_attempt.started_at<=clock_timestamp()-interval '15 minutes' THEN clock_timestamp() ELSE identity.login_attempt.started_at END
      RETURNING attempts`,
      [bucket],
    );
    if (result.rows[0].attempts > limit) throw new UnauthorizedException();
  }

  async login(input: Login, source: string) {
    const { email, password, membership } = input;
    if (
      typeof email !== "string" ||
      !email.trim() ||
      email.length > 254 ||
      typeof password !== "string" ||
      password.length > 1024 ||
      (membership !== undefined &&
        (typeof membership !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(membership)))
    )
      throw new UnauthorizedException();
    const name = email.trim().toLowerCase();
    await this.rateLimit(digest(JSON.stringify(["source", source])), 30);
    await this.rateLimit(digest(JSON.stringify(["email", name])), 5);
    const { rows: candidates } = await this.db().query(
      `SELECT c.id,c.password_hash,c.realm FROM identity.credential c
       LEFT JOIN authority.platform_user p ON p.id=c.platform_user_id
       LEFT JOIN identity.company_user u ON u.id=c.company_user_id
       WHERE (lower(p.email)=$1 AND p.status='ACTIVE') OR (lower(u.email)=$1 AND u.status='ACTIVE')
       LIMIT 3`,
      [name],
    );
    this.dummy ??= hashPassword(opaqueToken());
    const verified = await Promise.all(
      candidates.length === 0
        ? [verifyPassword(await this.dummy, password)]
        : candidates.map((candidate) =>
            verifyPassword(candidate.password_hash, password),
          ),
    );
    const matching = candidates.filter((_, index) => verified[index]);
    const user =
      matching.length === 1 && candidates.length < 3 ? matching[0] : undefined;
    const result = await this.transaction(async (db) => {
      if (!user) {
        await this.event(db, null, null, "login", false);
        return null;
      }
      const locked = await db.query(
        "SELECT id FROM identity.credential WHERE id=$1 AND password_hash=$2 FOR UPDATE",
        [user.id, user.password_hash],
      );
      if (!locked.rowCount) return null;
      let memberId: string | null = null;
      if (user.realm === "company") {
        const { rows } = await db.query<{ id: string; name: string }>(
          `SELECT m.id,t.name FROM identity.credential c
            JOIN identity.membership m ON m.user_id=c.company_user_id AND m.status='ACTIVE'
            JOIN authority.company t ON t.id=m.tenant_id AND t.status IN ('ACTIVE','TRIAL')
            WHERE c.id=$1 ORDER BY t.name,m.id LIMIT 101`,
          [user.id],
        );
        if (!rows.length || rows.length > 100) return null;
        if (membership === undefined && rows.length > 1)
          return { companies: rows };
        memberId =
          (membership === undefined
            ? rows[0]
            : rows.find((row) => row.id === membership)
          )?.id ?? null;
        if (!memberId) return null;
      } else if (membership !== undefined) return null;
      const access = opaqueToken(),
        refresh = opaqueToken();
      const session = (
        await db.query(
          `
        INSERT INTO identity.session(credential_id,company_user_id,membership_id,digest,idle_expires_at,absolute_expires_at)
        SELECT c.id,c.company_user_id,m.id,$3,clock_timestamp()+interval '15 minutes',clock_timestamp()+interval '8 hours'
        FROM identity.credential c
        LEFT JOIN authority.platform_user p ON p.id=c.platform_user_id
        LEFT JOIN identity.company_user u ON u.id=c.company_user_id
        LEFT JOIN identity.membership m ON m.user_id=u.id AND m.id=$2
        LEFT JOIN authority.company t ON t.id=m.tenant_id
        WHERE c.id=$1 AND c.password_hash=$4 AND
          (p.status='ACTIVE' OR (u.status='ACTIVE' AND m.status='ACTIVE' AND t.status IN ('ACTIVE','TRIAL')))
        RETURNING id`,
          [user.id, memberId, digest(access), user.password_hash],
        )
      ).rows[0];
      if (!session) return null;
      await db.query(
        "INSERT INTO identity.refresh_token(digest,session_id) VALUES($1,$2)",
        [digest(refresh), session.id],
      );
      await this.event(db, user.id, memberId, "login", true);
      await this.event(db, user.id, memberId, "session_issue", true);
      return { access, refresh };
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }
  private sessionQuery = `SELECT s.id,s.realm,s.credential_id,s.membership_id,m.tenant_id,t.slug,coalesce(m.role,p.role) AS role
    FROM identity.session s JOIN identity.credential c ON c.id=s.credential_id
    LEFT JOIN authority.platform_user p ON p.id=c.platform_user_id
    LEFT JOIN identity.company_user u ON u.id=s.company_user_id
    LEFT JOIN identity.membership m ON m.id=s.membership_id
    LEFT JOIN authority.company t ON t.id=m.tenant_id
    WHERE s.revoked_at IS NULL AND least(s.idle_expires_at,s.absolute_expires_at)>clock_timestamp()

    AND (p.status='ACTIVE' OR (u.status='ACTIVE' AND m.status='ACTIVE' AND t.status IN ('ACTIVE','TRIAL')))`;
  private async session(access: string) {
    const row = (
      await this.db().query(this.sessionQuery + " AND s.digest=$1", [
        digest(access),
      ])
    ).rows[0];
    if (!row) throw new UnauthorizedException();
    return row;
  }

  async context(access: string) {
    try {
      const session = await this.session(access);
      const context = {
        realm: session.realm,
        company: session.slug,
        role: session.role,
      };
      if (session.realm !== "company") return context;
      const result = await this.db().query(
        "SELECT authority.session_license_facts($1) AS license",
        [digest(access)],
      );
      const license = result.rows[0]?.license;
      if (!license) throw new UnauthorizedException();
      const [decision, operations, crm, hajjPackages] = await Promise.all([
        this.licenseSummaryDecision(access),
        session.role === "ADMIN" && this.operationsPool
          ? this.operationsQuery(access, "CAPABILITIES", {})
          : undefined,
        session.role === "ADMIN" && this.operationsPool
          ? this.operationsQuery(access, "CAPABILITIES", {}, true)
          : undefined,
        session.role === "ADMIN" && this.operationsPool
          ? this.operationsQuery(access, "CAPABILITIES", {}, "hajj-packages")
          : undefined,
      ]);
      return {
        ...context,
        license,
        ...(decision?.denial === null ? { licenseSummary: true } : {}),
        ...(hajjPackages?.value === true ? { hajjPackages: true } : {}),
        ...(crm?.value?.length ? { crmAreas: crm.value } : {}),
        ...(operations?.value?.length
          ? { operations: true, operationAreas: operations.value }
          : {}),
        ...(session.role === "ADMIN" &&
        process.env.NEX_COMPANY_MENU_PREVIEW &&
        session.slug === process.env.NEX_COMPANY_MENU_PREVIEW
          ? { erpMenuPreview: true }
          : {}),
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException(
        "License authority is unavailable.",
      );
    }
  }

  private async licenseSummaryDecision(access: string) {
    try {
      const result = await this.db().query(
        "SELECT authority.session_license_action($1,'core-administration','core-administration.license-summary','View') AS decision",
        [digest(access)],
      );
      return result.rows[0]?.decision;
    } catch {
      throw new ServiceUnavailableException(
        "License authority is unavailable.",
      );
    }
  }

  async licensedSummary(access: string) {
    const decision = await this.licenseSummaryDecision(access);
    if (!decision) throw new UnauthorizedException();
    if (decision.denial !== null)
      throw new ForbiddenException({ code: decision.denial });
    return decision.facts;
  }

  async licenseEvents(access: string) {
    const token = digest(access);
    const readVersion = async () => {
      const result = await this.db().query<{ version: number | null }>(
        "SELECT authority.session_license_event($1) AS version",
        [token],
      );
      return result.rows[0]?.version ?? null;
    };
    if (this.licenseStreams >= 128) throw new ServiceUnavailableException();
    let initial: number | null;
    try {
      initial = await readVersion();
    } catch {
      throw new ServiceUnavailableException(
        "License authority is unavailable.",
      );
    }
    if (initial === null) throw new UnauthorizedException();
    return defer(() => {
      if (this.licenseStreams >= 128) throw new ServiceUnavailableException();
      this.licenseStreams++;
      let lastVersion: number | null = null;
      return timer(0, 3000).pipe(
        exhaustMap(() => readVersion().catch(() => null)),
        takeWhile((version) => version !== null),
        map((version, index) => {
          if (version !== lastVersion) {
            lastVersion = version;
            return { type: "license-refresh", data: { version } };
          }
          return index % 5 === 0 ? { type: "heartbeat", data: {} } : null;
        }),
        filter((event) => event !== null),
        takeUntil(timer(300_000)),
        finalize(() => {
          this.licenseStreams--;
        }),
      );
    });
  }

  async inTenant<T>(
    access: string,
    pool: Pool,
    work: (client: PoolClient) => Promise<T>,
  ) {
    const session = await this.session(access);
    if (session.realm !== "company" || !session.tenant_id)
      throw new UnauthorizedException();
    return runTenantTransaction(
      pool,
      { tenantId: session.tenant_id, sessionToken: access },
      work,
    );
  }

  async emergencySuspend(
    token: Buffer,
    company: string,
    request: string,
    version: number,
    reason: string,
    code: unknown,
  ) {
    if (typeof code !== "string" || !/^\d{6}$/.test(code))
      throw new UnauthorizedException();
    await this.rateLimit(digest("emergency:" + token.toString("hex")), 5);
    try {
      return await this.transaction(async (db) => {
        const factor = (
          await db.query(
            `SELECT m.credential_id,m.encrypted_secret,m.last_counter,
            extract(epoch FROM clock_timestamp()) AS seconds
          FROM identity.session s JOIN identity.mfa m ON m.credential_id=s.credential_id
          WHERE s.digest=$1 AND authority.verify_onboarding_admin($1) IS NOT NULL
          FOR UPDATE OF m`,
            [token],
          )
        ).rows[0];
        const counter =
          factor && this.key
            ? verifyTotp(
                openMfa(
                  factor.encrypted_secret,
                  this.key,
                  factor.credential_id,
                ),
                code,
                Number(factor.seconds),
                Number(factor.last_counter),
              )
            : null;
        if (counter === null) throw new UnauthorizedException();
        await db.query(
          "UPDATE identity.mfa SET last_counter=$2 WHERE credential_id=$1",
          [factor.credential_id, counter],
        );
        return (
          await db.query(
            "SELECT authority.emergency_suspend($1,$2,$3,$4,$5) AS version",
            [token, company, request, version, reason],
          )
        ).rows[0];
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      const state =
        error instanceof Error && "code" in error ? error.code : null;
      if (state === "42501") throw new ForbiddenException();
      if (state === "23505")
        throw new ConflictException(
          "The license version or request conflicts.",
        );
      if (state === "23514")
        throw new BadRequestException(
          "This company cannot be emergency suspended.",
        );
      throw new ServiceUnavailableException(
        "License authority is unavailable.",
      );
    }
  }

  private checkedPassword(value: unknown) {
    if (typeof value !== "string" || value.length < 12 || value.length > 1024)
      throw new UnauthorizedException();
    return value;
  }

  private checkedToken(value: unknown) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value))
      throw new UnauthorizedException();
    return digest(value);
  }

  private async replacePassword(
    db: PoolClient,
    id: string,
    encoded: string,
    action: string,
  ) {
    await db.query(
      "UPDATE identity.credential SET password_hash=$2 WHERE id=$1",
      [id, encoded],
    );
    await db.query(
      "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE credential_id=$1 AND revoked_at IS NULL",
      [id],
    );
    await db.query(
      "UPDATE identity.password_reset SET used_at=clock_timestamp() WHERE credential_id=$1 AND used_at IS NULL",
      [id],
    );
    await this.event(db, id, null, action, true);
  }

  async changePassword(access: string, current: unknown, next: unknown) {
    const session = await this.session(access);
    if (typeof current !== "string" || current.length > 1024)
      throw new UnauthorizedException();
    await this.rateLimit(digest("password-change:" + session.credential_id), 5);
    const replacement = this.checkedPassword(next);
    const row = (
      await this.db().query(
        "SELECT password_hash FROM identity.credential WHERE id=$1",
        [session.credential_id],
      )
    ).rows[0];
    if (!row || !(await verifyPassword(row.password_hash, current)))
      throw new UnauthorizedException();
    const encoded = await hashPassword(replacement);
    await this.transaction(async (db) => {
      const credential = await db.query(
        "SELECT id FROM identity.credential WHERE id=$1 AND password_hash=$2 FOR UPDATE",
        [session.credential_id, row.password_hash],
      );
      const active = await db.query(
        this.sessionQuery + " AND s.digest=$1 FOR UPDATE OF s",
        [digest(access)],
      );
      if (!credential.rowCount || !active.rowCount)
        throw new UnauthorizedException();
      await this.replacePassword(
        db,
        session.credential_id,
        encoded,
        "password_change",
      );
    });
  }

  async resetPassword(token: unknown, next: unknown) {
    const key = this.checkedToken(token),
      replacement = this.checkedPassword(next);
    const candidate = (
      await this.db().query(
        "SELECT credential_id FROM identity.password_reset WHERE digest=$1 AND used_at IS NULL AND expires_at>clock_timestamp()",
        [key],
      )
    ).rows[0];
    if (!candidate) throw new UnauthorizedException();
    const encoded = await hashPassword(replacement);
    await this.transaction(async (db) => {
      await db.query(
        "SELECT id FROM identity.credential WHERE id=$1 FOR UPDATE",
        [candidate.credential_id],
      );
      const claimed = await db.query(
        "UPDATE identity.password_reset SET used_at=clock_timestamp() WHERE digest=$1 AND used_at IS NULL AND expires_at>clock_timestamp()",
        [key],
      );
      if (!claimed.rowCount) throw new UnauthorizedException();
      await this.replacePassword(
        db,
        candidate.credential_id,
        encoded,
        "password_reset",
      );
    });
  }

  async enrollment(token: unknown, code?: unknown) {
    const key = this.checkedToken(token),
      encryptionKey = this.key;
    if (!encryptionKey) throw new ServiceUnavailableException();
    await this.rateLimit(digest("enrollment:" + key.toString("hex")), 8);
    return this.transaction(async (db) => {
      const candidate = (
        await db.query(
          "SELECT credential_id FROM identity.mfa_enrollment WHERE digest=$1",
          [key],
        )
      ).rows[0];
      if (!candidate) throw new UnauthorizedException();
      await db.query(
        "SELECT id FROM identity.credential WHERE id=$1 FOR UPDATE",
        [candidate.credential_id],
      );
      const enrollment = (
        await db.query(
          "SELECT credential_id,pending_secret,extract(epoch FROM clock_timestamp()) AS seconds FROM identity.mfa_enrollment WHERE digest=$1 AND expires_at>clock_timestamp() AND used_at IS NULL FOR UPDATE",
          [key],
        )
      ).rows[0];
      if (!enrollment) throw new UnauthorizedException();
      const id = enrollment.credential_id as string;
      if (code === undefined) {
        const secret = enrollment.pending_secret
          ? openMfa(enrollment.pending_secret, encryptionKey, id)
          : randomBytes(20);
        if (!enrollment.pending_secret)
          await db.query(
            "UPDATE identity.mfa_enrollment SET pending_secret=$2 WHERE digest=$1",
            [key, sealMfa(secret, encryptionKey, id)],
          );
        return { secret: base32(secret) };
      }
      if (!enrollment.pending_secret || typeof code !== "string")
        throw new UnauthorizedException();
      const counter = verifyTotp(
        openMfa(enrollment.pending_secret, encryptionKey, id),
        code,
        Number(enrollment.seconds),
        -1,
      );
      if (counter === null) throw new UnauthorizedException();
      await db.query(
        "INSERT INTO identity.mfa VALUES($1,$2,$3) ON CONFLICT(credential_id) DO UPDATE SET encrypted_secret=excluded.encrypted_secret,last_counter=excluded.last_counter",
        [id, enrollment.pending_secret, counter],
      );
      await db.query(
        "UPDATE identity.mfa_enrollment SET used_at=clock_timestamp(),pending_secret=NULL WHERE credential_id=$1 AND used_at IS NULL",
        [id],
      );
      await db.query(
        "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE credential_id=$1 AND revoked_at IS NULL",
        [id],
      );
      await db.query(
        "DELETE FROM identity.mfa_recovery WHERE credential_id=$1",
        [id],
      );
      const recoveryCodes = Array.from({ length: 8 }, opaqueToken);
      await db.query(
        "INSERT INTO identity.mfa_recovery(digest,credential_id) SELECT unnest($1::bytea[]),$2",
        [recoveryCodes.map(digest), id],
      );
      await this.event(db, id, null, "mfa_enroll", true);
      return { recoveryCodes };
    });
  }

  async acceptInitialAdmin(code: unknown, rawPassword: unknown, team = false) {
    const token = this.checkedToken(code);
    const password = this.checkedPassword(rawPassword);
    await this.rateLimit(digest("initial-admin-activation"), 30);
    const encoded = await hashPassword(password);
    try {
      await this.db().query(
        team
          ? "SELECT authority.team_accept($1,$2)"
          : "SELECT authority.initial_admin_accept($1,$2)",
        [token, encoded],
      );
    } catch (error) {
      const state =
        error instanceof Error && "code" in error ? error.code : null;
      if (state === "42501" || state === "23514" || state === "23505")
        throw new ForbiddenException(
          "This invitation is no longer eligible. Contact the administrator.",
        );
      throw new ServiceUnavailableException(
        "Activation is temporarily unavailable.",
      );
    }
  }

  async operationsQuery(
    token: string,
    operation: string,
    body: Record<string, unknown>,
    crm: boolean | "hajj-packages" = false,
  ) {
    if (!this.operationsPool)
      throw new ServiceUnavailableException(
        "Company operations are unavailable.",
      );
    try {
      let payload = body;
      if (
        crm === true &&
        body.area === "travellers" &&
        (operation === "CREATE" || operation === "EDIT")
      ) {
        const { identityType, identityNumber, passportNumber, ...other } = body;
        const entries: { kind: string; value: string }[] = [];
        if (typeof identityNumber === "string") {
          if (identityType !== "NID" && identityType !== "BIRTH")
            throw new BadRequestException("Choose the identity type.");
          entries.push({ kind: identityType, value: identityNumber });
        }
        if (typeof passportNumber === "string")
          entries.push({ kind: "PASSPORT", value: passportNumber });
        payload = other;
        if (entries.length) {
          const { rows } = await this.operationsPool.query<{
            tenant: string | null;
          }>("SELECT authority.traveller_intake_scope($1,$2) AS tenant", [
            token,
            operation,
          ]);
          const tenant = rows[0]?.tenant;
          if (!tenant) throw new ForbiddenException();
          const person = operation === "CREATE" ? randomUUID() : body.id;
          if (typeof person !== "string")
            throw new BadRequestException("Choose a Traveller to edit.");
          payload = {
            ...other,
            documentTenant: tenant,
            proposedPerson: person,
            identifiers: protectTravellerIdentifiers(tenant, person, entries),
          };
        }
      }
      return (
        await this.operationsPool.query(
          crm === "hajj-packages"
            ? "SELECT authority.hajj_packages_command($1,$2,$3) AS value"
            : crm
              ? "SELECT authority.crm_command($1,$2,$3) AS value"
              : "SELECT authority.operations_command($1,$2,$3) AS value",
          [token, operation, payload],
        )
      ).rows[0];
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException ||
        error instanceof ServiceUnavailableException
      )
        throw error;
      const state =
        error instanceof Error && "code" in error ? error.code : null;
      if (
        crm &&
        state === "23514" &&
        error instanceof Error &&
        "constraint" in error
      ) {
        if (error.constraint === "crm_preserve_linked")
          throw new ConflictException(
            "This record is linked or no longer available. It was not deleted.",
          );
        if (error.constraint === "crm_conversion_requires_traveller")
          throw new BadRequestException(
            "Link a Traveller before converting this Lead.",
          );
      }
      if (state === "42501")
        throw new ForbiddenException(
          "This action requires a licensed Company Admin.",
        );
      if (state === "23505" && crm === "hajj-packages")
        throw new ConflictException(
          "The package changed, is full, or the case already has a live hold.",
        );
      if (state === "23505")
        throw new ConflictException(
          "A duplicate exists or the licensed branch limit has been reached.",
        );
      if (
        typeof state === "string" &&
        (state.startsWith("22") || ["23502", "23503", "23514"].includes(state))
      ) {
        throw new BadRequestException(
          "Check the required fields, dates, and active company records.",
        );
      }
      throw new ServiceUnavailableException(
        "Company operations are unavailable.",
      );
    }
  }

  async teamQuery(sql: string, args: unknown[]) {
    try {
      return (await this.db().query(sql, args)).rows[0];
    } catch (error) {
      const state =
        error instanceof Error && "code" in error ? error.code : null;
      if (state === "42501")
        throw new ForbiddenException(
          "Live company authority or delegation is missing.",
        );
      if (state === "23505")
        throw new ConflictException(
          "Seat limit, conflicting account or stale access change.",
        );
      if (state === "23514")
        throw new BadRequestException(
          "That membership change is not supported.",
        );
      throw new ServiceUnavailableException(
        "Company user authority is unavailable.",
      );
    }
  }

  async refresh(token: string) {
    const result = await this.transaction(async (db) => {
      // Serialize all refreshes for this family, including replays of old tokens.
      const family = (
        await db.query(
          "SELECT session_id FROM identity.refresh_token WHERE digest=$1",
          [digest(token)],
        )
      ).rows[0];
      if (!family) return null;
      await db.query("SELECT id FROM identity.session WHERE id=$1 FOR UPDATE", [
        family.session_id,
      ]);
      const old = (
        await db.query(
          "SELECT used_at FROM identity.refresh_token WHERE digest=$1",
          [digest(token)],
        )
      ).rows[0];
      if (old.used_at) {
        const revoked = (
          await db.query(
            "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL RETURNING credential_id,membership_id",
            [family.session_id],
          )
        ).rows[0];
        if (revoked)
          await this.event(
            db,
            revoked.credential_id,
            revoked.membership_id,
            "session_revoke",
            true,
          );
        return null;
      }
      const session = (
        await db.query(this.sessionQuery + " AND s.id=$1", [family.session_id])
      ).rows[0];
      if (!session) return null;
      const access = opaqueToken(),
        refresh = opaqueToken();
      await db.query(
        "UPDATE identity.refresh_token SET used_at=clock_timestamp() WHERE digest=$1",
        [digest(token)],
      );
      await db.query(
        "INSERT INTO identity.refresh_token(digest,session_id) VALUES($1,$2)",
        [digest(refresh), session.id],
      );
      await db.query(
        "UPDATE identity.session SET digest=$2,idle_expires_at=least(absolute_expires_at,clock_timestamp()+interval '15 minutes') WHERE id=$1",
        [session.id, digest(access)],
      );
      return { access, refresh };
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }
  async logout(access: string) {
    await this.transaction(async (db) => {
      const row = (
        await db.query(
          "UPDATE identity.session SET revoked_at=clock_timestamp() WHERE digest=$1 AND revoked_at IS NULL RETURNING credential_id,membership_id",
          [digest(access)],
        )
      ).rows[0];
      if (row)
        await this.event(
          db,
          row.credential_id,
          row.membership_id,
          "logout",
          true,
        );
    });
  }
}

@Controller("api/v1/auth")
export class AuthController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}
  private csrf(origin: string | undefined) {
    if (
      !origin ||
      origin !== (process.env.NEX_WEB_ORIGIN ?? "http://localhost:3000")
    )
      throw new UnauthorizedException();
  }
  private token(cookie: string | undefined, name: string) {
    return (
      cookie?.match(
        new RegExp("(?:^|; )" + name + "=([A-Za-z0-9_-]{43})(?:;|$)"),
      )?.[1] ?? ""
    );
  }
  private options = {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NEX_WEB_ORIGIN?.startsWith("https:") ?? false,
    path: "/",
  };
  private cookies(reply: Reply, value: { access: string; refresh: string }) {
    reply.clearCookie("nex_access", { ...this.options, path: "/api/v1/auth" });
    reply.clearCookie("nex_refresh", { ...this.options, path: "/api/v1/auth" });
    reply.cookie("nex_access", value.access, {
      ...this.options,
      maxAge: 900000,
    });
    reply.cookie("nex_refresh", value.refresh, {
      ...this.options,
      maxAge: 28800000,
    });
    return { authenticated: true };
  }
  @Post("login")
  @HttpCode(200)
  async login(
    @Body() input: Login,
    @Headers("origin") origin: string | undefined,
    @Res({ passthrough: true }) reply: Reply,
  ) {
    this.csrf(origin);
    const result = await this.identity.login(input ?? {}, "loopback");
    if ("companies" in result) return result;
    return this.cookies(reply, result);
  }
  @Get("context")
  @Header("Cache-Control", "private, no-store")
  context(@Headers("cookie") cookie: string | undefined) {
    return this.identity.context(this.token(cookie, "nex_access"));
  }
  @Get("license-summary")
  @Header("Cache-Control", "private, no-store")
  licenseSummary(@Headers("cookie") cookie: string | undefined) {
    return this.identity.licensedSummary(this.token(cookie, "nex_access"));
  }
  @Sse("license-events")
  licenseEvents(@Headers("cookie") cookie: string | undefined) {
    return this.identity.licenseEvents(this.token(cookie, "nex_access"));
  }
  @Post("refresh")
  @HttpCode(200)
  async refresh(
    @Headers("origin") origin: string | undefined,
    @Headers("cookie") cookie: string | undefined,
    @Res({ passthrough: true }) reply: Reply,
  ) {
    this.csrf(origin);
    return this.cookies(
      reply,
      await this.identity.refresh(this.token(cookie, "nex_refresh")),
    );
  }

  @Post("password/change")
  @HttpCode(204)
  changePassword(
    @Body() body: { current?: unknown; password?: unknown },
    @Headers("origin") origin: string | undefined,
    @Headers("cookie") cookie: string | undefined,
  ) {
    this.csrf(origin);
    return this.identity.changePassword(
      this.token(cookie, "nex_access"),
      body?.current,
      body?.password,
    );
  }
  @Post("password/reset")
  @HttpCode(204)
  resetPassword(
    @Body() body: { token?: unknown; password?: unknown },
    @Headers("origin") origin: string | undefined,
  ) {
    this.csrf(origin);
    return this.identity.resetPassword(body?.token, body?.password);
  }
  @Post("initial-admin/activate")
  @HttpCode(204)
  activateInitialAdmin(
    @Body() body: { code?: unknown; password?: unknown },
    @Headers("origin") origin: string | undefined,
  ) {
    this.csrf(origin);
    return this.identity.acceptInitialAdmin(body?.code, body?.password);
  }
  @Post("mfa/enroll")
  @HttpCode(200)
  enrollment(
    @Body() body: { token?: unknown; code?: unknown },
    @Headers("origin") origin: string | undefined,
    @Res({ passthrough: true })
    reply: Reply & { setHeader(name: string, value: string): void },
  ) {
    this.csrf(origin);
    reply.setHeader("Cache-Control", "no-store");
    return this.identity.enrollment(body?.token, body?.code);
  }
  @Post("logout")
  @HttpCode(204)
  async logout(
    @Headers("origin") origin: string | undefined,
    @Headers("cookie") cookie: string | undefined,
    @Res({ passthrough: true }) reply: Reply,
  ) {
    this.csrf(origin);
    await this.identity.logout(this.token(cookie, "nex_access"));
    reply.clearCookie("nex_access", this.options);
    reply.clearCookie("nex_refresh", this.options);
  }
}
