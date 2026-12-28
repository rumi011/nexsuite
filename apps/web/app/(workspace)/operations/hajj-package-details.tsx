import { Button, StatusBadge } from "../../components/admin-ui";
import {
  formatDateDMY,
  packageImageUrl,
  price,
  type Detail,
} from "./hajj-package-model";

export function PackageDetails({
  item,
  busy,
  onSave,
  onRevise,
}: {
  item: Detail;
  busy: boolean;
  onSave: (body: object) => void;
  onRevise: () => void;
}) {
  return (
    <>
      <section className="ns-card">
        <div className="ns-list-toolbar">
          <StatusBadge state={item.status} />
        </div>
        {item.hasImage && (
          <div className="ns-package-detail-media">
            <img
              className="ns-package-detail-img"
              src={packageImageUrl(item.id, item.version)}
              alt={item.name}
            />
          </div>
        )}
        <p>
          {item.year} Hajj · {item.tier} · {item.duration} estimated days ·{" "}
          {item.shifting ? "Shifting" : "Non-shifting"} · Version {item.version}
        </p>
        <p>
          Travel window: {formatDateDMY(item.travel_from)} to{" "}
          {formatDateDMY(item.travel_to)} · {item.available} of {item.capacity}{" "}
          seats available
        </p>
      </section>
      <section className="ns-card">
        <h2>Itinerary</h2>
        <p className="ns-package-text">{item.itinerary}</p>
      </section>
      <section className="ns-card">
        <h2>Accommodation</h2>
        <dl className="ns-package-details">
          {(
            [
              ["Makkah", item.makkah],
              ["Madinah", item.madinah],
              ["Aziziyah", item.aziziyah],
            ] as const
          ).map(([label, value]) =>
            value ? (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="ns-package-text">{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </section>
      <section className="ns-card">
        <h2>Services</h2>
        <dl className="ns-package-details">
          {!!item.meals?.length && (
            <div>
              <dt>Meals</dt>
              <dd className="ns-package-text">{item.meals.join(", ")}</dd>
            </div>
          )}
          <div>
            <dt>Inclusions</dt>
            <dd className="ns-package-text">{item.inclusions}</dd>
          </div>
          <div>
            <dt>Exclusions</dt>
            <dd className="ns-package-text">{item.exclusions}</dd>
          </div>
        </dl>
      </section>
      <section className="ns-card">
        <h2>Room prices</h2>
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
      </section>
      <section className="ns-card">
        <h2>Terms</h2>
        <p className="ns-package-text">{item.terms}</p>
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
    </>
  );
}
