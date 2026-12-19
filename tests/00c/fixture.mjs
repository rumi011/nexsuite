import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
export const actions = [
  "travel.booking.read",
  "travel.booking.post",
  "travel.booking.export",
  "team.seat.reserve",
  "finance.payment.settle",
];
export const grants = [
  "travel",
  "travel.booking",
  "finance",
  "finance.payment",
  "team",
  "team.seat",
  ...actions,
];
export async function setup(admin, a, b) {
  await admin.query("CREATE EXTENSION btree_gist");
  await admin.query("SET LOCAL ROLE migration_role");
  await admin.query(
    await readFile(
      new URL(
        "../../infra/postgres/migrations/007_license_state.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const name of ["license", "changes"])
    await admin.query(
      await readFile(
        new URL("../../infra/postgres/00c/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  await admin.query("RESET ROLE");
  // Expose only the pure interval function to the test observer for exact microsecond vectors.
  await admin.query(
    "GRANT EXECUTE ON FUNCTION authority.license_state(timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz,boolean,boolean,timestamptz,boolean) TO platform_service",
  );
  const maker = randomBytes(32).toString("hex"),
    checker = randomBytes(32).toString("hex");
  for (const [secret, cap] of [
    [maker, "maker"],
    [checker, "checker"],
  ])
    await admin.query(
      "INSERT INTO authority.platform_actor VALUES(sha256(convert_to($1,'UTF8')),$2,$3)",
      [secret, randomUUID(), cap],
    );
  for (const ctx of [a, b]) {
    Object.assign(ctx, {
      actor: randomUUID(),
      contract: randomUUID(),
      record: randomUUID(),
      other: randomUUID(),
      foreignBranch: randomUUID(),
      staff: randomBytes(32).toString("hex"),
    });
    await admin.query(
      "INSERT INTO authority.access_control(tenant) VALUES($1)",
      [ctx.tenant],
    );
    await admin.query("INSERT INTO public.quota_usage(tenant) VALUES($1)", [
      ctx.tenant,
    ]);
    await admin.query(
      "INSERT INTO authority.contract VALUES($1,$2,'plan.v1',false,false,NULL,NULL,true)",
      [ctx.tenant, ctx.contract],
    );
    await admin.query(
      "INSERT INTO authority.session_grant VALUES(sha256(convert_to($1,'UTF8')),$2,true,now()+interval '1 hour')",
      [ctx.staff, ctx.tenant],
    );
    for (const [token, id, owner] of [
      [ctx.session, ctx.actor, true],
      [ctx.staff, randomUUID(), false],
    ])
      await admin.query(
        "INSERT INTO authority.member_policy(tenant,actor,session_digest,role_name,owner_access,branch,fields) VALUES($1,$2,sha256(convert_to($3,'UTF8')),'agent',$4,'north',ARRAY['name'])",
        [ctx.tenant, id, token, owner],
      );
    await admin.query(
      "INSERT INTO authority.permission SELECT $1,'agent',x,true FROM unnest($2::text[]) x",
      [ctx.tenant, actions],
    );
    await admin.query(
      "INSERT INTO authority.record_scope VALUES($1,$2,'north',true),($1,$3,'north',false),($1,$4,'south',true)",
      [ctx.tenant, ctx.record, ctx.other, ctx.foreignBranch],
    );
  }
  b.perpetual = randomUUID();
  await admin.query(
    "INSERT INTO authority.contract VALUES($1,$2,'hosted.v1',true,true,clock_timestamp()+interval '1 hour',clock_timestamp()-interval '1 day',true)",
    [b.tenant, b.perpetual],
  );
  return { maker, checker };
}
