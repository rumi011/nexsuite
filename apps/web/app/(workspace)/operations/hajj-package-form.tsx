import { useState, type FormEvent } from "react";
import { Button, Field } from "../../components/admin-ui";
import type { Cost, Detail, Room, Season } from "./hajj-package-model";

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
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const get = (name: string) => String(fields.get(name) ?? "").trim();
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
      <form className="ns-package-form" onSubmit={submit}>
        <div className="ns-registry-form">
          <Field label="Hajj season">
            <select
              name="year"
              defaultValue={current?.year ?? ""}
              disabled={Boolean(current)}
              required
            >
              <option value="">Select season</option>
              {seasons.map((season) => (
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
              ["inclusions", "Included services", current?.inclusions, 1500],
              ["exclusions", "Exclusions", current?.exclusions, 1500],
              ["terms", "Terms", current?.terms, 1500],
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
                    defaultValue={cost.quantity}
                    required
                  />
                </Field>
                <Field label="Estimated unit cost">
                  <input
                    name={"buy" + i}
                    inputMode="decimal"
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
        <div className="ns-list-toolbar">
          <Button disabled={busy}>
            {current ? "Publish new version" : "Save draft"}
          </Button>
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
