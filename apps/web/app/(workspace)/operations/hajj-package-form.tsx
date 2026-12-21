import { useState, type FormEvent } from "react";
import { Button, Feedback, Field } from "../../components/admin-ui";
import type { Cost, Detail, Room, Season } from "./hajj-package-model";

const steps = [
  "Basic Details",
  "Travel & Accommodation",
  "Services & Costing",
  "Room Prices & Terms",
  "Review",
];
const moneyPattern = "\\d{1,12}(?:\\.\\d{1,2})?";

function scaled(value: FormDataEntryValue | null, precision: number) {
  const [whole = "0", fraction = ""] = String(value || "0").split(".");
  return BigInt(whole + fraction.padEnd(precision, "0"));
}

function amount(cents: bigint) {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, "0");
  return (cents < 0n ? "?" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

const emptyRoom: Room = { line: 1, label: "", per_person: "" };
const emptyCost: Cost = {
  label: "",
  basis: "PERSON",
  quantity: "1",
  unit_cost: "",
};

export function PackageForm({
  seasons,
  current,
  busy,
  onSave,
  onCancel,
}: {
  seasons: Season[];
  current?: Detail | undefined;
  busy: boolean;
  onSave: (body: object) => void;
  onCancel: () => void;
}) {
  const [roomCount, setRoomCount] = useState(current?.rooms.length ?? 1);
  const [costCount, setCostCount] = useState(current?.costs?.length ?? 1);
  const [step, setStep] = useState(0);
  const [issue, setIssue] = useState("");
  const [summary, setSummary] = useState<{
    name: string;
    cost: string;
    rooms: { label: string; price: string; margin: string }[];
  }>();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const get = (name: string) => String(fields.get(name) ?? "").trim();
    setIssue("");
    const inputs = event.currentTarget.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >(
      '[data-step="' +
        step +
        '"] input, [data-step="' +
        step +
        '"] select, [data-step="' +
        step +
        '"] textarea',
    );
    for (const input of inputs) {
      if (input.disabled) continue;
      if (!input.reportValidity()) return;
      if (input.required && !input.value.trim()) {
        setIssue("Fill in the required fields before continuing.");
        input.focus();
        return;
      }
    }
    if (step === 1 && get("travelTo") < get("travelFrom")) {
      setIssue("Travel window end cannot precede its start.");
      return;
    }
    if (step === 1 && get("shifting") === "yes" && !get("aziziyah")) {
      setIssue("Enter Aziziyah accommodation for a shifting package.");
      return;
    }
    const info = Object.fromEntries(
      [
        "name",
        "tier",
        "year",
        "travelFrom",
        "travelTo",
        "duration",
        "capacity",
        "itinerary",
        "makkah",
        "madinah",
        "aziziyah",
        "inclusions",
        "exclusions",
        "terms",
        "planned",
      ].map((name) => [name, get(name)]),
    );
    const rooms = Array.from({ length: roomCount }, (_, i) => ({
      label: get("room" + i),
      price: get("sell" + i),
      upgradeLabel: get("upgrade" + i),
      upgradePrice: get("upgradePrice" + i),
    }));
    const costs = Array.from({ length: costCount }, (_, i) => ({
      label: get("cost" + i),
      basis: get("basis" + i),
      quantity: get("quantity" + i),
      unitCost: get("buy" + i),
    }));
    if (
      step === 2 &&
      costs.some((cost) => cost.basis === "GROUP") &&
      !info.planned
    ) {
      setIssue(
        "Enter the planned pilgrim count before adding whole-group costs.",
      );
      return;
    }
    if (
      step === 3 &&
      rooms.some(
        (room) => Boolean(room.upgradeLabel) !== Boolean(room.upgradePrice),
      )
    ) {
      setIssue(
        "Enter both the upgrade name and its price, or leave both blank.",
      );
      return;
    }
    if (step === 3) {
      const planned = BigInt(info.planned || "1");
      const divisor = planned * 1000n;
      const total = costs.reduce(
        (sum, cost) =>
          sum +
          scaled(cost.quantity, 3) *
            scaled(cost.unitCost, 2) *
            (cost.basis === "GROUP" ? 1n : planned),
        0n,
      );
      const estimated = (total + divisor / 2n) / divisor;
      setSummary({
        name: get("name"),
        cost: amount(estimated),
        rooms: rooms.map((room) => ({
          label: room.label,
          price: amount(scaled(room.price, 2)),
          margin: amount(scaled(room.price, 2) - estimated),
        })),
      });
    }
    if (step < steps.length - 1) {
      setStep(step + 1);
      return;
    }
    onSave({
      ...info,
      shifting: get("shifting") === "yes",
      rooms,
      costs,
      ...(current
        ? {
            operation: "REVISE",
            id: current.id,
            version: String(current.version),
          }
        : { operation: "CREATE" }),
    });
  }
  return (
    <section className="ns-card">
      <h2>
        {current ? "Publish a new package version" : "New Hajj package draft"}
      </h2>
      {current && (
        <p>
          Existing selections keep their version and price. Capacity cannot fall
          below live holds.
        </p>
      )}
      <ol className="ns-package-steps" aria-label="Package progress">
        {steps.map((label, index) => (
          <li key={label} aria-current={index === step ? "step" : undefined}>
            {label}
          </li>
        ))}
      </ol>
      <form className="ns-package-form" noValidate onSubmit={submit}>
        <h3>{steps[step]}</h3>
        <section data-step={0} hidden={step !== 0}>
          <div className="ns-registry-form">
            <Field label="Hajj season">
              <select
                name="year"
                defaultValue={current?.year ?? ""}
                disabled={Boolean(current)}
                required
              >
                <option value="">Select season</option>
                {current && (
                  <option value={current.year}>{current.year}</option>
                )}
                {!current &&
                  seasons.map((season) => (
                    <option key={season.year} value={season.year}>
                      {season.year} ({season.starts_on} to {season.ends_on})
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Package name">
              <input
                name="name"
                maxLength={120}
                defaultValue={current?.name}
                required
              />
            </Field>
            <Field label="Tier">
              <select name="tier" defaultValue={current?.tier ?? "Standard"}>
                {["Economy", "Standard", "Premium", "Custom"].map((tier) => (
                  <option key={tier}>{tier}</option>
                ))}
              </select>
            </Field>
            <Field label="Capacity">
              <input
                type="number"
                name="capacity"
                min={1}
                max={999999}
                defaultValue={current?.capacity}
                required
              />
            </Field>
          </div>
        </section>
        <section data-step={1} hidden={step !== 1}>
          <div className="ns-registry-form">
            <Field label="Accommodation movement">
              <select
                name="shifting"
                defaultValue={current?.shifting ? "yes" : "no"}
              >
                <option value="no">Non-shifting</option>
                <option value="yes">Shifting</option>
              </select>
            </Field>
            <Field label="Estimated duration (days)">
              <input
                type="number"
                name="duration"
                min={1}
                max={999999}
                defaultValue={current?.duration}
                required
              />
            </Field>
            <Field label="Travel window starts">
              <input
                type="date"
                name="travelFrom"
                defaultValue={current?.travel_from}
                required
              />
            </Field>
            <Field label="Travel window ends">
              <input
                type="date"
                name="travelTo"
                defaultValue={current?.travel_to}
                required
              />
            </Field>
            {(
              [
                ["itinerary", "Itinerary summary", current?.itinerary, 1500],
                ["makkah", "Makkah accommodation", current?.makkah, 500],
                ["madinah", "Madinah accommodation", current?.madinah, 500],
                [
                  "aziziyah",
                  "Aziziyah accommodation (required if shifting)",
                  current?.aziziyah,
                  500,
                ],
              ] as const
            ).map(([name, label, value, max]) => (
              <Field label={label} key={name}>
                <textarea
                  name={name}
                  rows={2}
                  maxLength={max}
                  defaultValue={value}
                  required={name !== "aziziyah"}
                />
              </Field>
            ))}
          </div>
        </section>
        <section data-step={2} hidden={step !== 2}>
          <div className="ns-registry-form">
            <Field label="Included services">
              <textarea
                name="inclusions"
                rows={2}
                maxLength={1500}
                required
                defaultValue={current?.inclusions}
              />
            </Field>
            <Field label="Exclusions">
              <textarea
                name="exclusions"
                rows={2}
                maxLength={1500}
                required
                defaultValue={current?.exclusions}
              />
            </Field>
          </div>
          <fieldset>
            <legend>Estimated buying costs (internal)</legend>
            <Field label="Planned pilgrim count (required for group costs)">
              <input
                name="planned"
                type="number"
                min={1}
                max={999999}
                defaultValue={current?.planned}
              />
            </Field>
            {Array.from({ length: costCount }, (_, i) => {
              const cost = current?.costs?.[i] ?? emptyCost;
              return (
                <div className="ns-registry-form" key={i}>
                  <Field label={"Cost line " + (i + 1)}>
                    <input
                      name={"cost" + i}
                      maxLength={120}
                      defaultValue={cost.label}
                      required
                    />
                  </Field>
                  <Field label="Cost basis">
                    <select name={"basis" + i} defaultValue={cost.basis}>
                      <option value="PERSON">Per pilgrim</option>
                      <option value="GROUP">Whole group</option>
                    </select>
                  </Field>
                  <Field label="Quantity">
                    <input
                      name={"quantity" + i}
                      inputMode="decimal"
                      pattern={"(?=.*[1-9])\\d{1,9}(?:\\.\\d{1,3})?"}
                      defaultValue={cost.quantity}
                      required
                    />
                  </Field>
                  <Field label="Estimated unit cost">
                    <input
                      name={"buy" + i}
                      inputMode="decimal"
                      pattern={moneyPattern}
                      defaultValue={cost.unit_cost}
                      required
                    />
                  </Field>
                </div>
              );
            })}
            <Button
              type="button"
              disabled={costCount >= 30}
              onClick={() => setCostCount(costCount + 1)}
            >
              Add cost line
            </Button>{" "}
            {costCount > 1 && (
              <Button type="button" onClick={() => setCostCount(costCount - 1)}>
                Remove last cost line
              </Button>
            )}
          </fieldset>
        </section>
        <section data-step={3} hidden={step !== 3}>
          <fieldset>
            <legend>Room sharing and selling prices</legend>
            {Array.from({ length: roomCount }, (_, i) => {
              const room = current?.rooms[i] ?? emptyRoom;
              return (
                <div className="ns-registry-form" key={i}>
                  <Field label={"Room option " + (i + 1)}>
                    <input
                      name={"room" + i}
                      maxLength={100}
                      defaultValue={room.label}
                      required
                    />
                  </Field>
                  <Field label="Selling price per person">
                    <input
                      name={"sell" + i}
                      inputMode="decimal"
                      pattern={moneyPattern}
                      defaultValue={room.per_person}
                      required
                    />
                  </Field>
                  <Field label="Optional upgrade">
                    <input
                      name={"upgrade" + i}
                      maxLength={100}
                      defaultValue={room.upgrade_label}
                    />
                  </Field>
                  <Field label="Upgrade price per person">
                    <input
                      name={"upgradePrice" + i}
                      inputMode="decimal"
                      pattern={moneyPattern}
                      defaultValue={room.upgrade_price}
                    />
                  </Field>
                </div>
              );
            })}
            <Button
              type="button"
              disabled={roomCount >= 30}
              onClick={() => setRoomCount(roomCount + 1)}
            >
              Add room option
            </Button>{" "}
            {roomCount > 1 && (
              <Button type="button" onClick={() => setRoomCount(roomCount - 1)}>
                Remove last room option
              </Button>
            )}
          </fieldset>
          <Field label="Terms">
            <textarea
              name="terms"
              rows={2}
              maxLength={1500}
              required
              defaultValue={current?.terms}
            />
          </Field>
        </section>
        {step === 4 && summary && (
          <section>
            <h4>{summary.name}</h4>
            <p>
              Estimated cost per person: {summary.cost}{" "}
              {current?.currency ?? "(company currency)"}
            </p>
            <ul>
              {summary.rooms.map((room, index) => (
                <li key={index}>
                  {room.label}: {room.price} per person ? estimated margin{" "}
                  {room.margin}
                </li>
              ))}
            </ul>
            <p>Estimates exclude taxes and optional upgrades.</p>
          </section>
        )}
        {issue && <Feedback error>{issue}</Feedback>}
        <div className="ns-list-toolbar">
          {step > 0 && (
            <Button
              type="button"
              onClick={() => {
                setIssue("");
                setStep(step - 1);
              }}
            >
              Back
            </Button>
          )}
          <Button disabled={busy}>
            {step < steps.length - 1
              ? "Continue"
              : current
                ? "Publish new version"
                : "Save draft"}
          </Button>
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
