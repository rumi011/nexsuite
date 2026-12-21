import type { FormEvent } from "react";
import { Button, Field, StatusBadge } from "../../components/admin-ui";
import { ShortReference } from "../../components/list-tools";
import { price, type Detail } from "./hajj-package-model";

export function PackageDetails({
  item,
  busy,
  onSave,
  onRevise,
  onSearch,
}: {
  item: Detail;
  busy: boolean;
  onSave: (body: object) => void;
  onRevise: () => void;
  onSearch: (query: string) => void;
}) {
  function selectPackage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onSave({
      operation: "HOLD",
      caseId: data.get("case"),
      room: data.get("room"),
      version: String(item.version),
      upgrade: data.has("upgrade"),
    });
  }
  return (
    <>
      <section className="ns-card">
        <div className="ns-list-toolbar">
          <h2>{item.name}</h2>
          <StatusBadge state={item.status} />
        </div>
        <p>
          {item.year} Hajj · {item.tier} · {item.duration} estimated days ·{" "}
          {item.shifting ? "Shifting" : "Non-shifting"} · Version {item.version}
        </p>
        <p>
          Travel window: {item.travel_from} to {item.travel_to} ·{" "}
          {item.available} of {item.capacity} seats available
        </p>
        <h3>Room options</h3>
        <div className="ns-table-wrap">
          <table className="ns-table">
            <thead>
              <tr>
                <th scope="col">Room</th>
                <th scope="col">Price per person</th>
                <th scope="col">Optional upgrade</th>
              </tr>
            </thead>
            <tbody>
              {item.rooms.map((room) => (
                <tr key={room.line}>
                  <td>{room.label}</td>
                  <td>{price(item.currency, room.per_person)}</td>
                  <td>
                    {room.upgrade_label && room.upgrade_price
                      ? room.upgrade_label +
                        " (" +
                        price(item.currency, room.upgrade_price) +
                        ")"
                      : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="ns-package-details">
          {(
            [
              ["Itinerary", item.itinerary],
              ["Makkah", item.makkah],
              ["Madinah", item.madinah],
              ["Aziziyah", item.aziziyah],
              ["Inclusions", item.inclusions],
              ["Exclusions", item.exclusions],
              ["Terms", item.terms],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
        </dl>
        <div className="ns-list-toolbar">
          {item.canActivate && (
            <Button
              disabled={busy}
              onClick={() => onSave({ operation: "ACTIVATE" })}
            >
              Activate package
            </Button>
          )}
          {item.canRevise && (
            <Button disabled={busy} onClick={onRevise}>
              Revise package
            </Button>
          )}
          {item.canClose && (
            <Button
              disabled={busy}
              onClick={() => onSave({ operation: "CLOSE" })}
            >
              Close package
            </Button>
          )}
        </div>
      </section>
      {item.costs && item.costPerPerson !== undefined && (
        <section className="ns-card">
          <h2>Internal costing</h2>
          <p>
            Estimated buying cost per person:{" "}
            <strong>{price(item.currency, item.costPerPerson)}</strong>
          </p>
          {item.planned && (
            <p>
              Group costs are allocated across {item.planned} planned pilgrims.
            </p>
          )}
          <ul>
            {item.costs.map((cost, i) => (
              <li key={i}>
                {cost.label}: {cost.quantity} ×{" "}
                {price(item.currency, cost.unit_cost)} (
                {cost.basis === "GROUP" ? "whole group" : "per pilgrim"})
              </li>
            ))}
          </ul>
          <ul>
            {item.rooms.map((room) => (
              <li key={room.line}>
                {room.label}: estimated margin{" "}
                {price(item.currency, item.margins?.[room.line] ?? "-")} per
                person, before tax and optional upgrades
              </li>
            ))}
          </ul>
        </section>
      )}
      {item.cases && (
        <section className="ns-card">
          <h2>Optional pre-registration package hold</h2>
          <p>Holds last 24 hours and do not confirm a booking.</p>
          <Field label="Find pre-registered pilgrim">
            <input
              type="search"
              maxLength={80}
              onChange={(event) => onSearch(event.target.value)}
            />
          </Field>
          {item.cases.length ? (
            <form className="ns-registry-form" onSubmit={selectPackage}>
              <Field label="Pre-registration">
                <select name="case" required defaultValue="">
                  <option value="">Select pre-registration</option>
                  {item.cases.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} ({entry.id.slice(0, 8)})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Room option">
                <select name="room" required defaultValue="">
                  <option value="">Select room</option>
                  {item.rooms.map((room) => (
                    <option key={room.line} value={room.line}>
                      {room.label} ({price(item.currency, room.per_person)})
                    </option>
                  ))}
                </select>
              </Field>
              <label>
                <input type="checkbox" name="upgrade" /> Include the selected
                room's optional upgrade
              </label>
              <Button disabled={busy}>Hold package</Button>
            </form>
          ) : (
            <p>No eligible pre-registrations match.</p>
          )}
        </section>
      )}
      {!!item.holds?.length && (
        <section className="ns-card">
          <h2>Pre-registration price snapshots</h2>
          <div className="ns-table-wrap">
            <table className="ns-table">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Version</th>
                  <th scope="col">Room</th>
                  <th scope="col">Price held</th>
                  <th scope="col">Hold expiry</th>
                </tr>
              </thead>
              <tbody>
                {item.holds.map((hold) => (
                  <tr key={hold.id}>
                    <td>
                      <ShortReference>{hold.case_id}</ShortReference>
                    </td>
                    <td>{hold.version}</td>
                    <td>{hold.room_label}</td>
                    <td>{price(hold.currency, hold.price)}</td>
                    <td>{new Date(hold.expires_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
