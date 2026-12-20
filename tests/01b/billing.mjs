import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import auth from "../../apps/api/dist/core/auth-crypto.js";

export async function verifyBilling({
  pool,
  catalog,
  plan,
  request,
  post,
  platformCookie,
  checkerCookie,
  otherTenant,
  companyCookie,
}) {
  const company = randomUUID();
  const memberEmail = "billing-verification@example.invalid";
  const { today } = (
    await pool.query(
      "INSERT INTO authority.company(id,slug,name,initial_admin_email) VALUES($1,'billing-verification','Billing verification',$2) RETURNING (clock_timestamp() AT TIME ZONE timezone)::date::text AS today",
      [company, memberEmail],
    )
  ).rows[0];
  const draft = await catalog("draft", {
    ...plan,
    userLimit: 2,
    name: "Billing verification monthly",
    effectiveFrom: today,
    effectiveTo: "2099-12-31",
    fees: [
      {
        kind: "SUBSCRIPTION",
        frequency: "MONTHLY",
        amount: "10.00",
        taxRate: "10.00",
        taxTreatment: "EXCLUSIVE",
      },
      {
        kind: "INSTALLATION",
        frequency: "ONE_TIME",
        amount: "2.00",
        taxRate: "0.00",
        taxTreatment: "INCLUSIVE",
      },
    ],
  });
  assert.equal(draft.status, 201);
  const { id: planId } = await draft.json();
  assert.equal(
    (await catalog("approve", { id: planId }, checkerCookie)).status,
    201,
  );
  assert.equal(
    (await catalog("publish", { id: planId }, checkerCookie)).status,
    201,
  );
  const command = (operation, data, as = platformCookie) =>
    post("billing", { company, id: randomUUID(), operation, ...data }, as);
  const overview = async () => {
    const result = await request("billing?company=" + company, {
      cookie: platformCookie,
    });
    assert.equal(result.status, 200);
    return result.json();
  };
  const invite = (operation, data = {}, as = platformCookie) =>
    post("initial-admin", { company, operation, ...data }, as);
  const reserve = () => invite("RESERVE", { mobile: "+8801700000000" });
  assert.equal((await reserve()).status, 400);
  assert.equal(
    (await request("billing?company=" + company, { cookie: companyCookie }))
      .status,
    403,
  );
  const created = await command("ISSUE", { plan: planId, start: today });
  assert.equal(created.status, 201);
  const { id: invoice } = await created.json();
  assert.equal((await overview()).invoices[0].total, "13.00");
  const receipt = randomUUID();
  assert.equal(
    (
      await command("RECORD", {
        invoice,
        id: receipt,
        kind: "RECEIPT",
        channel: "BANK",
        payer: "Synthetic client",
        date: today,
        reference: "LOCAL-RECEIPT-1",
        amount: "7.00",
      })
    ).status,
    201,
  );
  assert.equal((await command("REQUEST", { invoice })).status, 400);
  assert.equal(
    (await command("APPROVE", { invoice }, checkerCookie)).status,
    403,
  );
  assert.equal((await command("VERIFY", { invoice, id: receipt })).status, 403);
  assert.equal(
    (
      await command(
        "VERIFY",
        { invoice, id: receipt, company: otherTenant },
        checkerCookie,
      )
    ).status,
    403,
  );
  assert.equal(
    (await command("VERIFY", { invoice, id: receipt }, checkerCookie)).status,
    201,
  );
  assert.equal((await command("REQUEST", { invoice })).status, 400);
  assert.equal((await overview()).license.state, "PENDING");
  const credit = randomUUID();
  assert.equal(
    (
      await command("RECORD", {
        invoice,
        id: credit,
        kind: "CREDIT",
        payer: "Synthetic client",
        date: today,
        reference: "LOCAL-CREDIT-1",
        amount: "6.00",
      })
    ).status,
    201,
  );
  assert.equal(
    (await command("VERIFY", { invoice, id: credit }, checkerCookie)).status,
    201,
  );
  assert.equal((await command("REQUEST", { invoice })).status, 201);
  assert.equal((await command("APPROVE", { invoice })).status, 403);
  assert.equal((await overview()).license.state, "PENDING");
  const approved = await command("APPROVE", { invoice }, checkerCookie);
  assert.equal(
    approved.status,
    201,
    approved.ok ? undefined : await approved.text(),
  );
  assert.equal(
    (await command("APPROVE", { invoice }, checkerCookie)).status,
    201,
  );
  const issued = await overview();
  assert.equal(issued.license.state, "ACTIVE");
  assert.equal(issued.license.version, 1);
  assert.equal(issued.invoices[0].applied, true);
  const password = auth.opaqueToken();
  const reservations = await Promise.all([reserve(), reserve()]);
  assert.deepEqual(
    reservations.map((response) => response.status).sort(),
    [201, 409],
  );
  const { id: cancelled } = await reservations
    .find((response) => response.ok)
    .json();
  assert.equal((await invite("CANCEL", { id: cancelled })).status, 201);
  const held = await reserve();
  assert.equal(held.status, 201);
  const { id: hold } = await held.json();
  assert.equal((await invite("APPROVE", { id: hold })).status, 403);
  assert.equal(
    (await invite("APPROVE", { id: hold, company: otherTenant }, checkerCookie))
      .status,
    403,
  );
  const approvedInvite = await invite("APPROVE", { id: hold }, checkerCookie);
  assert.equal(approvedInvite.status, 201);
  const { code } = await approvedInvite.json();
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=clock_timestamp() WHERE company_id=$1",
    [company],
  );
  assert.equal(
    (await post("initial-admin/activate", { code, password })).status,
    403,
  );
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=NULL WHERE company_id=$1",
    [company],
  );
  const activations = await Promise.all([
    post("initial-admin/activate", { code, password }),
    post("initial-admin/activate", { code, password }),
  ]);
  assert.deepEqual(
    activations.map((response) => response.status).sort(),
    [204, 403],
  );
  assert.equal((await reserve()).status, 409);
  const signedIn = await post("login", { email: memberEmail, password });
  assert.equal(signedIn.status, 200);
  const memberCookie = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const live = await request("license-summary", { cookie: memberCookie });
  assert.equal(live.status, 200);
  assert.equal((await live.json()).state, "ACTIVE");
  const session = await request("context", { cookie: memberCookie });
  assert.equal((await session.json()).role, "ADMIN");
  assert.equal(
    (await invite("CANCEL", { company: otherTenant, id: hold }, memberCookie))
      .status,
    403,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS total FROM authority.initial_admin_invite i JOIN identity.auth_event a ON a.membership_id=i.membership_id WHERE i.id=$1 AND a.action='membership_change'",
        [hold],
      )
    ).rows[0].total,
    1,
  );
  console.log(
    "PASS initial-admin last-seat race, cancellation, independent approval, suspension, single-use activation and tenant-scoped sign-in",
  );
  assert.equal(
    (await request("billing?company=" + otherTenant, { cookie: memberCookie }))
      .status,
    403,
  );

  const team = (operation, data = {}, as = memberCookie) =>
    post("team", { operation, ...data }, as);
  const inviteUser = (suffix) =>
    team("INVITE", {
      email: "team-" + suffix + "@example.invalid",
      login: "team-" + suffix,
      mobile: "+8801700000000",
    });
  const teamRequest = await request("team", { cookie: memberCookie });
  assert.equal(teamRequest.status, 200);
  assert.equal((await teamRequest.json()).seats.limit, 2);
  assert.equal(
    (await request("team?company=" + otherTenant, { cookie: memberCookie }))
      .status,
    403,
  );
  const foreign = (
    await pool.query(
      "SELECT id FROM identity.membership WHERE tenant_id<>$1 LIMIT 1",
      [company],
    )
  ).rows[0].id;
  assert.equal((await team("DISABLE", { id: foreign })).status, 403);
  const attempts = await Promise.all([inviteUser("one"), inviteUser("two")]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [201, 409]);
  const holdTeam = await attempts.find((result) => result.ok).json();
  assert.equal((await team("CANCEL", { id: holdTeam.id })).status, 201);
  const newInvite = await inviteUser("accepted");
  assert.equal(newInvite.status, 201);
  const userToken = (await newInvite.json()).code;
  const userPassword = auth.opaqueToken();
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=clock_timestamp() WHERE company_id=$1",
    [company],
  );
  assert.equal((await inviteUser("suspended")).status, 403);
  assert.equal(
    (await post("team/activate", { code: userToken, password: userPassword }))
      .status,
    403,
  );
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=NULL WHERE company_id=$1",
    [company],
  );
  assert.equal(
    (await post("team/activate", { code: userToken, password: userPassword }))
      .status,
    204,
  );
  assert.equal((await inviteUser("full")).status, 409);
  const users = (await (await request("team", { cookie: memberCookie })).json())
    .users;
  const targetUser = users.find((user) => user.login === "team-accepted");
  const grant = {
    feature: "core-administration.license-summary",
    action: "View",
  };
  const proposed = await team("REQUEST", {
    id: targetUser.id,
    role: "USER",
    grants: [grant],
  });
  assert.equal(proposed.status, 201);
  const changeId = (await proposed.json()).id;
  assert.equal((await team("APPROVE", { company, id: changeId })).status, 403);
  // Change the effective grant in the isolated fixture before checking the approval.
  const currentTerm = (
    await pool.query(
      "SELECT entitlement FROM authority.license_term WHERE id=$1",
      [issued.license.term],
    )
  ).rows[0].entitlement;
  await pool.query(
    "UPDATE authority.license_term SET entitlement=entitlement #- '{grants,core-administration.license-summary}' WHERE id=$1",
    [issued.license.term],
  );
  assert.equal(
    (await team("APPROVE", { company, id: changeId }, checkerCookie)).status,
    403,
  );
  await pool.query(
    "UPDATE authority.license_term SET entitlement=$2 WHERE id=$1",
    [issued.license.term, currentTerm],
  );
  assert.equal(
    (await team("APPROVE", { company, id: changeId }, checkerCookie)).status,
    201,
  );
  const ordinaryLogin = await post("login", {
    email: "team-accepted@example.invalid",
    password: userPassword,
  });
  assert.equal(ordinaryLogin.status, 200);
  const ordinary = ordinaryLogin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  assert.equal(
    (await request("license-summary", { cookie: ordinary })).status,
    200,
  );
  await pool.query(
    "UPDATE authority.license_term SET entitlement=jsonb_set(entitlement,'{modules}',(entitlement->'modules') - 'core-administration') WHERE id=$1",
    [issued.license.term],
  );
  assert.equal(
    (await request("license-summary", { cookie: ordinary })).status,
    403,
  );
  assert.equal((await request("team", { cookie: memberCookie })).status, 403);
  await pool.query(
    "UPDATE authority.license_term SET entitlement=$2 WHERE id=$1",
    [issued.license.term, currentTerm],
  );
  assert.equal((await request("team", { cookie: ordinary })).status, 403);
  assert.equal((await team("DISABLE", { id: targetUser.id })).status, 201);
  assert.equal((await request("context", { cookie: ordinary })).status, 401);
  assert.equal((await inviteUser("released")).status, 201);
  const platformStatus = await request("team?company=" + company, {
    cookie: checkerCookie,
  });
  assert.equal(
    platformStatus.status,
    200,
    platformStatus.ok ? undefined : await platformStatus.text(),
  );
  const status = await platformStatus.json();
  assert.deepEqual([status.seats.used, status.seats.reserved], [1, 1]);
  assert.equal(status.users, undefined);
  console.log(
    "PASS scoped team last-seat race, release, suspended activation, revoked grant, protected approval and session revocation",
  );
  const renewed = await command("ISSUE", { start: issued.invoices[0].ends_on });
  assert.equal(renewed.status, 201);
  const { id: renewal } = await renewed.json();
  assert.equal((await overview()).invoices[0].total, "11.00");
  const renewalCredit = randomUUID();
  const renewalEvidence = {
    invoice: renewal,
    id: renewalCredit,
    kind: "CREDIT",
    payer: "Synthetic client",
    date: today,
    reference: "LOCAL-CREDIT-2",
    amount: "11.00",
  };
  assert.equal(
    (
      await command("RECORD", {
        ...renewalEvidence,
        reference: "LOCAL-CREDIT-1",
      })
    ).status,
    409,
  );
  assert.equal((await command("RECORD", renewalEvidence)).status, 201);
  assert.equal(
    (
      await command(
        "VERIFY",
        { invoice: renewal, id: renewalCredit },
        checkerCookie,
      )
    ).status,
    201,
  );
  assert.equal((await command("REQUEST", { invoice: renewal })).status, 201);
  assert.equal(
    (await command("APPROVE", { invoice: renewal }, checkerCookie)).status,
    201,
  );
  const scheduled = await overview();
  assert.equal(scheduled.license.term, issued.license.term);
  assert.equal(scheduled.license.version, 2);
  assert.equal(scheduled.license.nextStart, issued.license.endsAt);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM authority.license_outbox WHERE company_id=$1",
        [company],
      )
    ).rows,
    [{ count: 2 }],
  );
  console.log(
    "PASS invoice pricing, verified receipt and credit, independent activation, scheduled renewal and cross-company denial",
  );
}
