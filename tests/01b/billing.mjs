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
  otherTenant,
  companyCookie,
}) {
  const expansionCompany = randomUUID();
  const period = (
    await pool.query(
      "INSERT INTO authority.company(id,slug,name) VALUES($1,'trial-expansion-fixture','Trial expansion fixture') RETURNING (clock_timestamp() AT TIME ZONE timezone)::date::text AS today, ((clock_timestamp() AT TIME ZONE timezone)::date+30)::text AS until",
      [expansionCompany],
    )
  ).rows[0];
  const zeroPlan = {
    ...plan,
    effectiveFrom: period.today,
    effectiveTo: period.until,
    fees: [{ ...plan.fees[0], amount: "0.00" }],
  };
  async function publishedTrial(data) {
    const draft = await catalog("draft", data);
    assert.equal(draft.status, 201);
    const { id } = await draft.json();
    assert.equal((await catalog("publish", { id })).status, 201);
    return id;
  }
  const initialPlan = await publishedTrial({
    ...zeroPlan,
    name: "Unexpanded trial fixture",
  });
  const upgradedPlan = await publishedTrial({
    ...zeroPlan,
    name: "Expanded trial fixture",
    modules: [...zeroPlan.modules, "operations"],
    grants: {
      ...zeroPlan.grants,
      "operations.leads": ["View", "Create", "Edit Draft", "Delete Draft"],
    },
  });
  const initial = await post(
    "licenses",
    {
      company: expansionCompany,
      id: randomUUID(),
      plan: initialPlan,
      startsOn: period.today,
      operation: "TRIAL",
      version: 0,
      reason: "Synthetic initial trial",
    },
    platformCookie,
  );
  assert.equal(initial.status, 201);
  const expansion = {
    company: expansionCompany,
    id: randomUUID(),
    plan: upgradedPlan,
    version: 1,
    reason: "Synthetic expansion",
  };
  const amendment = (data, as = platformCookie) =>
    post("licenses/trial-entitlements", data, as);
  assert.equal((await amendment(expansion, companyCookie)).status, 403);
  const doubled = await Promise.all([
    amendment(expansion),
    amendment(expansion),
  ]);
  for (const response of doubled) {
    assert.equal(
      response.status,
      201,
      response.ok ? undefined : await response.text(),
    );
    assert.deepEqual(await response.json(), { version: 2 });
  }
  assert.equal(
    (await amendment({ ...expansion, id: randomUUID() })).status,
    409,
  );
  const history = await pool.query(
    "SELECT count(*)::int AS terms, count(*) FILTER (WHERE entitlement->'grants' ? 'operations.leads')::int AS expanded, bool_and(ends_at <= (SELECT original_end FROM authority.trial_entitlement_amendment WHERE change_id=$2)) AS bounded FROM authority.license_term WHERE company_id=$1",
    [expansionCompany, expansion.id],
  );
  assert.deepEqual(history.rows, [{ terms: 2, expanded: 1, bounded: true }]);
  const facts = (
    await (
      await request("licenses?company=" + expansionCompany, {
        cookie: platformCookie,
      })
    ).json()
  ).facts;
  assert.equal(facts.state, "TRIAL");
  assert.equal(facts.version, 2);
  console.log(
    "PASS zero-priced trial expansion preserves the original deadline, versions the entitlement and denies stale and company-realm writes",
  );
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
    branchLimit: 1,
    modules: [
      ...plan.modules,
      "operations",
      "hajj",
      "umrah",
      "tour-operations",
    ],
    grants: {
      ...plan.grants,
      "operations.branches": ["View", "Create"],
      "operations.customers": ["View", "Create"],
      "operations.leads": ["View", "Create", "Edit Draft", "Delete Draft"],
      "operations.travellers": ["View", "Create", "Edit Draft", "Delete Draft"],
      "hajj.cases": ["View", "Create"],
      "hajj.packages": [
        "View",
        "Create",
        "Edit Draft",
        "Approve",
        "Submit",
        "Cancel",
      ],
      "hajj.package-costs": ["View"],
      "umrah.cases": ["View", "Create"],
      "tour-operations.cases": ["View", "Create"],
    },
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
  assert.equal((await catalog("publish", { id: planId })).status, 201);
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
  assert.equal((await command("APPROVE", { invoice })).status, 400);
  assert.equal(
    (
      await command(
        "VERIFY",
        { invoice, id: receipt, company: otherTenant },
        platformCookie,
      )
    ).status,
    403,
  );
  assert.equal((await command("VERIFY", { invoice, id: receipt })).status, 201);
  assert.equal((await command("APPROVE", { invoice })).status, 400);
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
  assert.equal((await command("VERIFY", { invoice, id: credit })).status, 201);
  assert.equal((await overview()).license.state, "PENDING");
  const approved = await command("APPROVE", { invoice });
  assert.equal(
    approved.status,
    201,
    approved.ok ? undefined : await approved.text(),
  );
  assert.equal((await command("APPROVE", { invoice })).status, 201);
  assert.equal(
    (await amendment({ ...expansion, company, id: randomUUID(), version: 1 }))
      .status,
    400,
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
  const { id: hold, code } = await held.json();
  assert.ok(code);
  assert.equal(
    (await invite("CANCEL", { id: hold, company: otherTenant })).status,
    403,
  );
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
  const ops = (area, operation, fields = {}, as = memberCookie) =>
    post("operations", { area, operation, ...fields }, as);
  const listOps = (area, q = "") =>
    request("operations?" + new URLSearchParams({ area, q }), {
      cookie: memberCookie,
    });
  const opsId = async (response) => {
    assert.equal(
      response.status,
      201,
      response.ok ? undefined : await response.text(),
    );
    return (await response.json()).id;
  };
  const branchList = await listOps("branches");
  assert.equal(
    branchList.status,
    200,
    branchList.ok ? undefined : await branchList.text(),
  );
  const activeOwner = (await branchList.json()).owners[0].id;
  const menuContext = await request("context", { cookie: memberCookie });
  assert.equal(menuContext.status, 200);
  const menu = await menuContext.json();
  assert.deepEqual([...menu.operationAreas].sort(), [
    "branches",
    "customers",
    "hajj",
    "travel",
    "umrah",
  ]);
  assert.equal(menu.erpMenuPreview, undefined);
  const branchSetup = (code) =>
    ops("branches", "BRANCH", {
      name: code,
      code,
      address: "Fixture address",
      owner: activeOwner,
    });
  const branchRace = await Promise.all([
    branchSetup("North"),
    branchSetup("South"),
  ]);
  assert.deepEqual(branchRace.map((r) => r.status).sort(), [201, 409]);
  const branch = await opsId(branchRace.find((r) => r.ok));
  assert.equal(
    (await ops("branches", "BRANCH", { owner: randomUUID() })).status,
    400,
  );
  assert.equal(
    (
      await ops(
        "customers",
        "CUSTOMER",
        { name: "Platform denied" },
        platformCookie,
      )
    ).status,
    403,
  );
  const leadInput = {
    name: "Travel lead fixture",
    email: "lead@example.invalid",
    service: "Hajj",
    requirement: "Pilgrimage enquiry",
    source: "Referral",
    travellers: "2",
  };
  assert.equal(
    (await ops("leads", "CREATE", { ...leadInput, email: "" })).status,
    400,
  );
  const lead = await opsId(await ops("leads", "CREATE", leadInput));
  assert.equal(
    (await ops("travellers", "CREATE", { lead, contactTravels: "true" }))
      .status,
    403,
  );
  assert.equal(
    (await ops("leads", "STATUS", { id: lead, status: "Lost" })).status,
    400,
  );
  for (const status of ["Contacted", "Qualified"])
    await opsId(await ops("leads", "STATUS", { id: lead, status }));
  const leadSearch = await listOps("leads", "lead@example.invalid");
  const leadRow = (await leadSearch.json()).items[0];
  assert.equal(leadRow.id, lead);
  assert.equal(leadRow.owner_id, activeOwner);
  assert.equal(leadRow.status, "Qualified");
  const leadEdit = { ...leadInput, id: lead, status: "Converted" };
  assert.equal((await ops("leads", "EDIT", leadEdit)).status, 400);
  const contactTraveller = await opsId(
    await ops("travellers", "CREATE", { lead, contactTravels: "true" }),
  );
  const otherTraveller = await opsId(
    await ops("travellers", "CREATE", {
      lead,
      name: "Separate traveller",
      mobile: "+8801123456789",
    }),
  );
  assert.notEqual(contactTraveller, otherTraveller);
  const direct = {
    name: "Independent traveller",
    email: "traveller@example.invalid",
  };
  const directId = await opsId(
    await ops("travellers", "CREATE", {
      ...direct,
      identityType: "NID",
      identityNumber: "SYNTHETICNID123",
      passportNumber: "TESTP123",
      passportIssue: "2020-01-01",
      passportExpiry: "2028-01-01",
      address: "Synthetic test address",
    }),
  );
  const identifiers = await pool.query(
    "SELECT kind, key_version, encode(ciphertext,'hex') AS ciphertext, octet_length(blind_index) AS index_size FROM public.traveller_intake_identifier WHERE tenant_id=$1 AND person_id=$2 ORDER BY kind",
    [company, directId],
  );
  assert.deepEqual(
    identifiers.rows.map(({ kind, key_version, index_size }) => ({
      kind,
      key_version,
      index_size,
    })),
    [
      { kind: "NID", key_version: 1, index_size: 32 },
      { kind: "PASSPORT", key_version: 1, index_size: 32 },
    ],
  );
  const listedDirect = await listOps("travellers", "Independent traveller");
  const listedJson = await listedDirect.text();
  assert.ok(
    !listedJson.includes("SYNTHETICNID123") && !listedJson.includes("TESTP123"),
  );
  const duplicateDocument = await ops("travellers", "CREATE", {
    name: "Different traveller",
    email: "duplicate-document@example.invalid",
    passportNumber: "testp123",
  });
  assert.equal((await duplicateDocument.json()).matches[0].id, directId);
  assert.equal(
    (
      await ops("travellers", "CREATE", {
        ...direct,
        passportIssue: "2021-01-01",
        passportExpiry: "2020-01-01",
      })
    ).status,
    400,
  );
  const linkedContact = await opsId(
    await ops("travellers", "CREATE", {
      lead,
      leadContact: "true",
      name: "Linked-contact traveller",
      address: "Fixture address",
    }),
  );
  const linkedContactList = (
    await (await listOps("travellers", "Linked-contact traveller")).json()
  ).items;
  assert.equal(linkedContactList[0].id, linkedContact);
  assert.equal(linkedContactList[0].contact_name, "Travel lead fixture");
  const match = await ops("travellers", "CREATE", direct);
  assert.equal((await match.json()).matches[0].id, directId);
  await opsId(
    await ops("travellers", "EDIT", {
      id: directId,
      ...direct,
      name: "Edited traveller",
    }),
  );
  const travellers = (
    await (await listOps("travellers", "Separate traveller")).json()
  ).items;
  assert.equal(travellers[0].leads[0].id, lead);
  await opsId(await ops("leads", "EDIT", leadEdit));
  const converted = await request(
    "operations?area=leads&status=Converted&service=Hajj&owner=" +
      activeOwner +
      "&sort=name",
    { cookie: memberCookie },
  );
  assert.equal(converted.status, 200);
  assert.deepEqual(
    (await converted.json()).items.map((item) => item.id),
    [lead],
  );
  const linkedTravellers = await request(
    "operations?area=travellers&linked=yes&contact=mobile&sort=name-desc",
    { cookie: memberCookie },
  );
  assert.deepEqual(
    (await linkedTravellers.json()).items.map((item) => item.id),
    [otherTraveller],
  );
  assert.equal((await ops("leads", "DELETE", { id: lead })).status, 409);
  assert.equal(
    (await ops("travellers", "DELETE", { id: contactTraveller })).status,
    409,
  );
  await opsId(await ops("travellers", "DELETE", { id: directId }));
  assert.deepEqual(
    (await (await listOps("travellers", "Edited traveller")).json()).items,
    [],
  );
  const removable = await opsId(
    await ops("leads", "CREATE", {
      ...leadInput,
      name: "Unlinked fixture",
      email: "unlinked-lead@example.invalid",
    }),
  );
  await opsId(await ops("leads", "DELETE", { id: removable }));
  assert.deepEqual(
    (await (await listOps("leads", "Unlinked fixture")).json()).items,
    [],
  );
  const noConversion = await pool.query(
    "SELECT (SELECT count(*)::int FROM public.service_case WHERE tenant_id=$1) AS cases, (SELECT count(*)::int FROM authority.subscription_invoice WHERE company_id=$1) AS invoices",
    [company],
  );
  assert.deepEqual(noConversion.rows, [{ cases: 0, invoices: 1 }]);
  assert.equal(
    (await ops("leads", "CREATE", leadInput, platformCookie)).status,
    403,
  );
  const personName = "Shared operations fixture";
  const customer = await opsId(
    await ops("customers", "CUSTOMER", {
      name: personName,
      kind: "Individual",
      email: "operations@example.invalid",
    }),
  );
  const list = (await (await listOps("customers", personName)).json()).items;
  assert.equal(list.length, 1);
  const person = list[0].person_id;
  await opsId(
    await ops("hajj", "SEASON", {
      year: "2027",
      start: "2027-04-01",
      end: "2027-07-01",
    }),
  );
  const caseFields = {
    person,
    customer,
    branch,
    owner: activeOwner,
    date: today,
  };
  const hajjDraft = await opsId(
    await ops("hajj", "CASE", { ...caseFields, year: "2027" }),
  );
  await opsId(await ops("hajj", "REGISTER", { id: hajjDraft }));
  assert.equal(
    (await ops("hajj", "REGISTER", { ...caseFields, year: "2027" })).status,
    409,
  );
  await opsId(
    await ops("umrah", "REGISTER", {
      ...caseFields,
      departure: "2027-06-01",
      arrival: "2027-06-12",
    }),
  );
  await opsId(await ops("travel", "CASE", caseFields));
  assert.equal(
    (await ops("travel", "CASE", { ...caseFields, person: randomUUID() }))
      .status,
    400,
  );
  assert.equal(
    (await ops("travel", "CASE", { ...caseFields, branch: randomUUID() }))
      .status,
    400,
  );
  for (const [area, milestone] of [
    ["hajj", "Pre-registered"],
    ["umrah", "Pending Documents"],
    ["travel", "Draft"],
  ]) {
    const cases = (await (await listOps(area, personName)).json()).items;
    assert.deepEqual(
      cases.map((row) => row.milestone),
      [milestone],
    );
  }
  const foreignBranch = (
    await pool.query(
      "INSERT INTO public.branch(tenant_id,code,name,address) VALUES($1,'foreign-ops','Foreign operations fixture','Fixture address') RETURNING id",
      [otherTenant],
    )
  ).rows[0].id;
  assert.equal(
    (await ops("travel", "CASE", { ...caseFields, branch: foreignBranch }))
      .status,
    400,
  );
  assert.deepEqual(
    (await (await listOps("branches", "Foreign operations fixture")).json())
      .items,
    [],
  );
  const foreignOwner = (
    await pool.query(
      "INSERT INTO identity.company_user(email,mobile,status) VALUES('foreign-ops-owner@example.invalid','0000000000','ACTIVE') RETURNING id",
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO identity.membership(tenant_id,user_id,login,status) VALUES($1,$2,'foreign-ops-owner','ACTIVE')",
    [otherTenant, foreignOwner],
  );
  assert.equal(
    (await ops("travel", "CASE", { ...caseFields, owner: foreignOwner }))
      .status,
    400,
  );
  const foreignLead = (
    await pool.query(
      "INSERT INTO public.sales_lead(tenant_id,name,email,service,requirement,source,owner_id) VALUES($1,'Foreign CRM record','foreign-lead@example.invalid','Hajj','Fixture','Web',$2) RETURNING id",
      [otherTenant, foreignOwner],
    )
  ).rows[0].id;
  assert.deepEqual(
    (await (await listOps("leads", "Foreign CRM record")).json()).items,
    [],
  );
  assert.equal(
    (await ops("leads", "EDIT", { id: foreignLead, ...leadInput })).status,
    403,
  );
  assert.equal(
    (
      await ops("travellers", "CREATE", {
        lead: foreignLead,
        contactTravels: "true",
      })
    ).status,
    403,
  );
  console.log(
    "PASS Lead qualification and search, Traveller linkage and reuse, cross-company denial and no financial side effects",
  );
  await pool.query(
    "INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed) SELECT id,'tour-operations.cases','View',false FROM identity.membership WHERE tenant_id=$1 AND user_id=$2",
    [company, activeOwner],
  );
  assert.equal((await listOps("travel")).status, 403);
  await pool.query(
    "DELETE FROM authority.member_action_grant g USING identity.membership m WHERE g.membership_id=m.id AND m.tenant_id=$1 AND m.user_id=$2 AND g.feature='tour-operations.cases' AND NOT g.allowed",
    [company, activeOwner],
  );
  const shared = await pool.query(
    "SELECT count(DISTINCT person_id)::int AS people, count(*)::int AS cases FROM public.service_case WHERE tenant_id=$1",
    [company],
  );
  assert.deepEqual(shared.rows, [{ people: 1, cases: 3 }]);
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=clock_timestamp() WHERE company_id=$1",
    [company],
  );
  assert.equal((await listOps("travel")).status, 403);
  assert.equal((await ops("travel", "CASE", caseFields)).status, 403);
  await pool.query(
    "UPDATE authority.company_license SET suspended_at=NULL WHERE company_id=$1",
    [company],
  );
  console.log(
    "PASS licensed branch quota race, shared Customer/Person, Hajj pre-registration, Umrah registration, draft Travel search and unauthorized record denial",
  );
  const packages = (operation, fields = {}, as = memberCookie) =>
    post("hajj-packages", { operation, ...fields }, as);
  const readPackages = (query) =>
    request("hajj-packages?" + new URLSearchParams(query), {
      cookie: memberCookie,
    });
  const packageDraft = {
    year: "2027",
    name: "Hajj costing fixture",
    tier: "Standard",
    shifting: true,
    duration: "15",
    travelFrom: "2027-05-01",
    travelTo: "2027-06-01",
    capacity: "1",
    planned: "1",
    itinerary: "Synthetic itinerary",
    makkah: "Makkah fixture",
    madinah: "Madinah fixture",
    aziziyah: "Aziziyah fixture",
    inclusions: "Accommodation",
    exclusions: "Personal expenses",
    terms: "Provisional estimates",
    rooms: [
      {
        label: "Quad sharing",
        price: "450.00",
        upgradeLabel: "Meal option",
        upgradePrice: "25.00",
      },
    ],
    costs: [
      { label: "Lodging", basis: "PERSON", quantity: "2", unitCost: "100.00" },
      { label: "Guide", basis: "GROUP", quantity: "1", unitCost: "60.00" },
    ],
  };
  assert.equal(
    (await packages("CREATE", packageDraft, platformCookie)).status,
    403,
  );
  assert.equal(
    (await packages("CREATE", { ...packageDraft, planned: "" })).status,
    400,
  );
  assert.equal(
    (await packages("CREATE", { ...packageDraft, travelFrom: "2027-01-01" }))
      .status,
    400,
  );
  await pool.query(
    "INSERT INTO public.hajj_season(tenant_id,year,starts_on,ends_on) VALUES($1,2027,'2027-04-01','2027-07-01')",
    [otherTenant],
  );
  const foreignPackage = (
    await pool.query(
      "INSERT INTO public.hajj_package(tenant_id,season_year) VALUES($1,2027) RETURNING id",
      [otherTenant],
    )
  ).rows[0].id;
  assert.equal((await readPackages({ id: foreignPackage })).status, 403);
  assert.equal(
    (await packages("ACTIVATE", { id: foreignPackage })).status,
    403,
  );
  const packageId = await opsId(await packages("CREATE", packageDraft));
  const detail = async () => {
    const response = await readPackages({ id: packageId });
    assert.equal(
      response.status,
      200,
      response.ok ? undefined : await response.text(),
    );
    return response.json();
  };
  const firstPackage = await detail();
  assert.equal(firstPackage.costPerPerson, "260.00");
  assert.equal(firstPackage.margins["1"], "190.00");
  const pick = {
    id: packageId,
    version: "1",
    caseId: hajjDraft,
    room: "1",
    upgrade: true,
  };
  assert.equal((await packages("HOLD", pick)).status, 409);
  await opsId(await packages("ACTIVATE", { id: packageId }));
  const secondCustomer = await opsId(
    await ops("customers", "CUSTOMER", {
      name: "Capacity test pilgrim",
      kind: "Individual",
      email: "capacity@example.invalid",
    }),
  );
  const secondPerson = (
    await (await listOps("customers", "Capacity test pilgrim")).json()
  ).items[0].person_id;
  const secondCase = await opsId(
    await ops("hajj", "REGISTER", {
      ...caseFields,
      customer: secondCustomer,
      person: secondPerson,
      year: "2027",
    }),
  );
  const holds = await Promise.all([
    packages("HOLD", pick),
    packages("HOLD", { ...pick, caseId: secondCase }),
  ]);
  assert.deepEqual(holds.map((response) => response.status).sort(), [201, 409]);
  const filled = (
    await (await readPackages({ year: "2027", status: "Fully booked" })).json()
  ).items;
  assert.equal(filled[0].available, 0);
  await opsId(
    await packages("REVISE", {
      ...packageDraft,
      id: packageId,
      version: "1",
      rooms: [{ label: "Quad sharing", price: "510.00" }],
    }),
  );
  const revised = await detail();
  assert.equal(revised.version, 2);
  assert.equal(revised.rooms[0].per_person, "510.00");
  assert.equal(revised.holds[0].version, 1);
  assert.equal(revised.holds[0].price, "475.00");
  assert.equal(revised.available, 0);
  await pool.query(
    "INSERT INTO authority.member_action_grant(membership_id,feature,action,allowed) SELECT id,'hajj.package-costs','View',false FROM identity.membership WHERE tenant_id=$1 AND user_id=$2",
    [company, activeOwner],
  );
  const publicPackage = await detail();
  assert.equal(publicPackage.costs, undefined);
  assert.equal(publicPackage.costPerPerson, undefined);
  assert.equal(publicPackage.margins, undefined);
  await pool.query(
    "DELETE FROM authority.member_action_grant g USING identity.membership m WHERE g.membership_id=m.id AND m.tenant_id=$1 AND m.user_id=$2 AND g.feature='hajj.package-costs'",
    [company, activeOwner],
  );
  await opsId(await packages("CLOSE", { id: packageId }));
  assert.equal((await detail()).status, "Closed");
  const identityCases = await pool.query(
    "SELECT count(*)::int AS n FROM public.service_case WHERE tenant_id=$1 AND status<>'Draft'",
    [company],
  );
  assert.equal(identityCases.rows[0].n, 0);
  console.log(
    "PASS Hajj costing, authorized presentation, concurrent capacity limit, status filters and immutable room-price hold snapshots",
  );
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
    "PASS initial-admin last-seat race, cancellation, direct issuance, suspension, single-use activation and tenant-scoped sign-in",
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
  const assignment = { id: targetUser.id, role: "USER", grants: [grant] };
  const changeId = randomUUID();
  await pool.query(
    "INSERT INTO authority.company_user_change(id,company_id,target,maker,expected,role,grants) SELECT $1,$2,id,(SELECT id FROM identity.membership WHERE tenant_id=$2 AND role='ADMIN'),version,'USER',$4 FROM identity.membership WHERE tenant_id=$2 AND id=$3",
    [changeId, company, targetUser.id, JSON.stringify([grant])],
  );
  assert.equal((await team("DISMISS", { company, id: changeId })).status, 403);
  assert.equal(
    (await team("DISMISS", { company, id: changeId }, platformCookie)).status,
    201,
  );
  assert.equal(
    (await team("APPROVE", { company, id: changeId }, platformCookie)).status,
    403,
  );
  // Remove an effective grant to ensure direct assignment fails closed.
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
  assert.equal((await team("APPLY", assignment)).status, 403);
  await pool.query(
    "UPDATE authority.license_term SET entitlement=$2 WHERE id=$1",
    [issued.license.term, currentTerm],
  );
  assert.equal((await team("APPLY", assignment)).status, 201);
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
    cookie: platformCookie,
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
    "PASS scoped team last-seat race, release, suspended activation, revoked grant, direct assignment and session revocation",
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
        platformCookie,
      )
    ).status,
    201,
  );
  assert.equal((await command("APPROVE", { invoice: renewal })).status, 201);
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
    "PASS invoice pricing, verified receipt and credit, direct activation, scheduled renewal and cross-company denial",
  );
}
