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
  const { today } = (
    await pool.query(
      "INSERT INTO authority.company(id,slug,name) VALUES($1,'billing-verification','Billing verification') RETURNING (clock_timestamp() AT TIME ZONE timezone)::date::text AS today",
      [company],
    )
  ).rows[0];
  const draft = await catalog("draft", {
    ...plan,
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
  const memberEmail = "billing-verification@example.invalid";
  const password = auth.opaqueToken();
  await pool.query(
    `WITH account AS (
      INSERT INTO identity.company_user(email,mobile,status) VALUES($1,'0000000000','ACTIVE') RETURNING id
    ), credential AS (
      INSERT INTO identity.credential(company_user_id,password_hash) SELECT id,$2 FROM account RETURNING company_user_id
    ), membership AS (
      INSERT INTO identity.membership(tenant_id,user_id,login,status) SELECT $3,company_user_id,'billing-review','ACTIVE'
      FROM credential RETURNING id
    )
    INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed)
    SELECT id,'core-administration.license-summary','View',true FROM membership`,
    [memberEmail, await auth.hashPassword(password), company],
  );
  const signedIn = await post("login", { email: memberEmail, password });
  assert.equal(signedIn.status, 200);
  const memberCookie = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const live = await request("license-summary", { cookie: memberCookie });
  assert.equal(live.status, 200);
  assert.equal((await live.json()).state, "ACTIVE");
  assert.equal(
    (await request("billing?company=" + otherTenant, { cookie: memberCookie }))
      .status,
    403,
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
