"use client";

import { useState, type FormEvent } from "react";
import { Button, Feedback, Field } from "../../components/admin-ui";
import {
  formatDateDMY,
  packageImageUrl,
  type Cost,
  type Detail,
  type Room,
  type Season,
} from "./hajj-package-model";
import {
  PackageImageCropper,
  type PackageImageState,
} from "./hajj-package-image-cropper";
import { uploadPackageImage } from "./hajj-package-request";

const steps = [
  "Basic Details",
  "Travel & Room Accommodation",
  "Services & Costing",
  "Review",
];
const mealOptions = [
  { id: "breakfast", label: "Breakfast" },
  { id: "lunch", label: "Lunch" },
  { id: "dinner", label: "Dinner" },
  { id: "snacks", label: "Snacks" },
] as const;
const moneyPattern = "\\d{1,12}(?:\\.\\d{1,2})?";

function scaled(value: FormDataEntryValue | null | string, precision: number) {
  const [whole = "0", fraction = ""] = String(value || "0").split(".");
  return BigInt(whole + fraction.padEnd(precision, "0"));
}

function amount(cents: bigint) {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, "0");
  return (cents < 0n ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

const emptyRoom: Room = { line: 1, label: "", per_person: "" };
const emptyCost: Cost = {
  label: "",
  basis: "PERSON",
  quantity: "1",
  unit_cost: "",
};

type ReviewSnapshot = {
  year: string;
  name: string;
  tier: string;
  capacity: string;
  shifting: boolean;
  duration: string;
  travelFrom: string;
  travelTo: string;
  itinerary: string;
  makkah: string;
  madinah: string;
  aziziyah: string;
  terms: string;
  meals: string[];
  inclusions: string;
  exclusions: string;
  planned: string;
  costPerPerson: string;
  startingPrice: string;
  rooms: {
    label: string;
    price: string;
    margin: string;
    upgradeLabel: string;
    upgradePrice: string;
  }[];
  costs: { label: string; basis: string; quantity: string; unitCost: string }[];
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
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [imageState, setImageState] = useState<PackageImageState>({
    action: current?.hasImage ? "KEEP" : "NONE",
    ...(current?.hasImage
      ? { previewUrl: packageImageUrl(current.id, current.version) }
      : {}),
  });
  const [review, setReview] = useState<ReviewSnapshot>();

  const isBusy = busy || uploading;

  function validateStep(
    form: HTMLFormElement,
    targetStep: number,
  ): Record<string, string> {
    const errs: Record<string, string> = {};
    const fields = new FormData(form);
    const get = (name: string) => String(fields.get(name) ?? "").trim();
    const inputs = form.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >(
      `[data-step="${targetStep}"] input, [data-step="${targetStep}"] select, [data-step="${targetStep}"] textarea`,
    );
    for (const input of inputs) {
      if (input.disabled || !input.name) continue;
      if (input.required && !input.value.trim()) {
        errs[input.name] = "This field is required.";
      } else if (!input.checkValidity()) {
        errs[input.name] = input.validationMessage || "Invalid value.";
      }
    }
    if (targetStep === 1) {
      const yearVal = current ? String(current.year) : get("year");
      const season = seasons.find((s) => String(s.year) === yearVal);
      const from = get("travelFrom");
      const to = get("travelTo");
      const dur = Number(get("duration") || "0");
      if (from && to && to < from) {
        errs.travelTo = "Travel window end cannot precede its start.";
      } else if (from && to && dur > 0) {
        const spanDays =
          Math.round(
            (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) /
              86400000,
          ) + 1;
        if (dur > spanDays) {
          errs.duration = `Duration cannot exceed the travel window (${spanDays} days).`;
        }
      }
      if (season && from && from < season.starts_on) {
        errs.travelFrom = `Travel start must be on or after ${formatDateDMY(season.starts_on)}.`;
      }
      if (season && to && to > season.ends_on) {
        errs.travelTo = `Travel end must be on or before ${formatDateDMY(season.ends_on)}.`;
      }
      if (get("shifting") === "yes" && !get("aziziyah")) {
        errs.aziziyah = "Enter Aziziyah accommodation for a shifting package.";
      }
    }
    if (targetStep === 2) {
      const cap = Number(get("capacity") || "0");
      const plannedVal = get("planned");
      if (plannedVal && cap > 0 && Number(plannedVal) > cap) {
        errs.planned = `Planned pilgrims cannot exceed capacity (${cap}).`;
      }
    }
    return errs;
  }

  function buildSnapshot(form: HTMLFormElement): ReviewSnapshot {
    const fields = new FormData(form);
    const get = (name: string) => String(fields.get(name) ?? "").trim();
    const meals = fields
      .getAll("meals")
      .map((m) => String(m))
      .filter(Boolean);

    const rooms = Array.from({ length: roomCount }, (_, i) => ({
      label: get(`roomLabel${i}`),
      price: get(`roomPrice${i}`),
      upgradeLabel: get(`upgradeLabel${i}`),
      upgradePrice: get(`upgradePrice${i}`),
    }));
    const costs = Array.from({ length: costCount }, (_, i) => ({
      label: get(`costLabel${i}`),
      basis: get(`costBasis${i}`),
      quantity: get(`costQuantity${i}`),
      unitCost: get(`costUnit${i}`),
    }));

    const planned = get("planned");
    const hasGroup = costs.some((c) => c.basis === "GROUP");
    const divisor = BigInt(hasGroup && planned ? planned : "1");
    const totalCents = costs.reduce((sum, cost) => {
      const lineTotal = scaled(cost.quantity, 3) * scaled(cost.unitCost, 2);
      const perPilgrim =
        cost.basis === "GROUP" ? lineTotal : lineTotal * divisor;
      return sum + (perPilgrim + 500n) / 1000n;
    }, 0n);
    const estimated = (totalCents + divisor / 2n) / divisor;

    const sortedPrices = rooms
      .map((r) => scaled(r.price, 2))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const startingPrice = sortedPrices.length
      ? amount(sortedPrices[0]!)
      : "0.00";

    return {
      year: current ? String(current.year) : get("year"),
      name: get("name"),
      tier: get("tier"),
      capacity: get("capacity"),
      shifting: get("shifting") === "yes",
      duration: get("duration"),
      travelFrom: get("travelFrom"),
      travelTo: get("travelTo"),
      itinerary: get("itinerary"),
      makkah: get("makkah"),
      madinah: get("madinah"),
      aziziyah: get("aziziyah"),
      terms: get("terms"),
      meals,
      inclusions: get("inclusions"),
      exclusions: get("exclusions"),
      planned,
      costPerPerson: amount(estimated),
      startingPrice,
      rooms: rooms.map((room) => ({
        ...room,
        price: amount(scaled(room.price, 2)),
        margin: amount(scaled(room.price, 2) - estimated),
      })),
      costs,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isBusy) return;
    const form = event.currentTarget;
    setIssue("");
    const errs = validateStep(form, step);
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setIssue("Please fix the highlighted fields before continuing.");
      return;
    }
    setFieldErrors({});

    const snap = buildSnapshot(form);
    if (
      step === 2 &&
      snap.costs.some((c) => c.basis === "GROUP") &&
      !snap.planned
    ) {
      setFieldErrors({
        planned:
          "Enter planned pilgrims when a cost applies to the whole group.",
      });
      setIssue("Please fix the highlighted fields before continuing.");
      return;
    }

    if (step < steps.length - 1) {
      if (step === 2) {
        setReview(snap);
      }
      setStep(step + 1);
      return;
    }

    let uploadedImageId: string | undefined;
    if (imageState.action === "UPLOAD" && imageState.blob) {
      setUploading(true);
      try {
        const res = await uploadPackageImage(
          imageState.blob,
          imageState.filename ?? "package-cover.jpg",
        );
        uploadedImageId = res.imageId;
      } catch (err) {
        setIssue(
          err instanceof Error
            ? err.message
            : "Unable to upload package image.",
        );
        setUploading(false);
        return;
      }
      setUploading(false);
    }

    const finalSnap = review ?? snap;
    onSave({
      year: finalSnap.year,
      name: finalSnap.name,
      tier: finalSnap.tier,
      capacity: finalSnap.capacity,
      shifting: finalSnap.shifting,
      duration: finalSnap.duration,
      travelFrom: finalSnap.travelFrom,
      travelTo: finalSnap.travelTo,
      itinerary: finalSnap.itinerary,
      makkah: finalSnap.makkah,
      madinah: finalSnap.madinah,
      ...(finalSnap.aziziyah ? { aziziyah: finalSnap.aziziyah } : {}),
      terms: finalSnap.terms,
      meals: finalSnap.meals,
      inclusions: finalSnap.inclusions,
      exclusions: finalSnap.exclusions,
      ...(finalSnap.planned ? { planned: finalSnap.planned } : {}),
      rooms: finalSnap.rooms.map((r) => ({
        label: r.label,
        price: r.price,
        ...(r.upgradeLabel && r.upgradePrice
          ? { upgradeLabel: r.upgradeLabel, upgradePrice: r.upgradePrice }
          : {}),
      })),
      costs: finalSnap.costs,
      imageAction: imageState.action,
      ...(uploadedImageId ? { imageId: uploadedImageId } : {}),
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
      <h2>{current ? "Publish a new package version" : "New Hajj Package"}</h2>
      {current && (
        <p>
          Existing selections keep their version and price. Capacity cannot fall
          below live holds.
        </p>
      )}
      <ol className="ns-package-steps" aria-label="Package progress">
        {steps.map((label, index) => (
          <li
            key={label}
            data-step-num={index + 1}
            aria-current={index === step ? "step" : undefined}
          >
            {label}
          </li>
        ))}
      </ol>
      <form
        className="ns-package-form"
        noValidate
        onSubmit={(e) => void submit(e)}
      >
        <h3 className="ns-section-heading">{steps[step]}</h3>

        <section data-step={0} hidden={step !== 0}>
          <div className="ns-registry-form">
            <Field label="Hajj season *">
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
                {seasons.map((season) => (
                  <option key={season.year} value={season.year}>
                    {season.year} ({formatDateDMY(season.starts_on)} to{" "}
                    {formatDateDMY(season.ends_on)})
                  </option>
                ))}
              </select>
              {fieldErrors.year && (
                <small className="ns-field-error">{fieldErrors.year}</small>
              )}
            </Field>
            <Field label="Package name *">
              <input
                name="name"
                maxLength={120}
                defaultValue={current?.name}
                required
              />
              {fieldErrors.name && (
                <small className="ns-field-error">{fieldErrors.name}</small>
              )}
            </Field>
            <Field label="Tier *">
              <select
                name="tier"
                defaultValue={current?.tier ?? "Standard"}
                required
              >
                {["Economy", "Standard", "Premium", "Custom"].map((tier) => (
                  <option key={tier}>{tier}</option>
                ))}
              </select>
              {fieldErrors.tier && (
                <small className="ns-field-error">{fieldErrors.tier}</small>
              )}
            </Field>
            <Field label="Capacity *">
              <input
                type="number"
                name="capacity"
                min={1}
                max={999999}
                defaultValue={current?.capacity}
                required
              />
              {fieldErrors.capacity && (
                <small className="ns-field-error">{fieldErrors.capacity}</small>
              )}
            </Field>
          </div>
          <PackageImageCropper
            currentImageUrl={
              current?.hasImage
                ? packageImageUrl(current.id, current.version)
                : undefined
            }
            onChange={setImageState}
          />
        </section>

        <section data-step={1} hidden={step !== 1}>
          <div className="ns-registry-form">
            <Field label="Accommodation movement *">
              <select
                name="shifting"
                defaultValue={current?.shifting ? "yes" : "no"}
              >
                <option value="no">Non-shifting</option>
                <option value="yes">Shifting</option>
              </select>
            </Field>
            <Field label="Estimated duration (days) *">
              <input
                type="number"
                name="duration"
                min={1}
                max={365}
                defaultValue={current?.duration}
                required
              />
              {fieldErrors.duration && (
                <small className="ns-field-error">{fieldErrors.duration}</small>
              )}
            </Field>
            <Field label="Travel window start *">
              <input
                type="date"
                name="travelFrom"
                defaultValue={current?.travel_from}
                required
              />
              {fieldErrors.travelFrom && (
                <small className="ns-field-error">
                  {fieldErrors.travelFrom}
                </small>
              )}
            </Field>
            <Field label="Travel window end *">
              <input
                type="date"
                name="travelTo"
                defaultValue={current?.travel_to}
                required
              />
              {fieldErrors.travelTo && (
                <small className="ns-field-error">{fieldErrors.travelTo}</small>
              )}
            </Field>
            <Field label="Itinerary summary *">
              <textarea
                name="itinerary"
                maxLength={1500}
                rows={3}
                defaultValue={current?.itinerary}
                required
              />
              {fieldErrors.itinerary && (
                <small className="ns-field-error">
                  {fieldErrors.itinerary}
                </small>
              )}
            </Field>
            <Field label="Makkah accommodation *">
              <textarea
                name="makkah"
                maxLength={500}
                rows={2}
                defaultValue={current?.makkah}
                required
              />
              {fieldErrors.makkah && (
                <small className="ns-field-error">{fieldErrors.makkah}</small>
              )}
            </Field>
            <Field label="Madinah accommodation *">
              <textarea
                name="madinah"
                maxLength={500}
                rows={2}
                defaultValue={current?.madinah}
                required
              />
              {fieldErrors.madinah && (
                <small className="ns-field-error">{fieldErrors.madinah}</small>
              )}
            </Field>
            <Field label="Aziziyah accommodation (if shifting)">
              <textarea
                name="aziziyah"
                maxLength={500}
                rows={2}
                defaultValue={current?.aziziyah}
              />
              {fieldErrors.aziziyah && (
                <small className="ns-field-error">{fieldErrors.aziziyah}</small>
              )}
            </Field>
            <Field label="Terms and conditions *">
              <textarea
                name="terms"
                maxLength={1500}
                rows={3}
                defaultValue={current?.terms}
                required
              />
              {fieldErrors.terms && (
                <small className="ns-field-error">{fieldErrors.terms}</small>
              )}
            </Field>
          </div>
        </section>

        <section data-step={2} hidden={step !== 2}>
          <div>
            <strong>Meals included</strong>
            <div className="ns-meal-checks">
              {mealOptions.map((meal) => (
                <label key={meal.id}>
                  <input
                    type="checkbox"
                    name="meals"
                    value={meal.id}
                    defaultChecked={current?.meals?.includes(meal.id) ?? false}
                  />
                  {meal.label}
                </label>
              ))}
            </div>
          </div>
          <div className="ns-registry-form">
            <Field label="Included services *">
              <textarea
                name="inclusions"
                maxLength={1500}
                rows={3}
                defaultValue={current?.inclusions}
                required
              />
              {fieldErrors.inclusions && (
                <small className="ns-field-error">
                  {fieldErrors.inclusions}
                </small>
              )}
            </Field>
            <Field label="Excluded services *">
              <textarea
                name="exclusions"
                maxLength={1500}
                rows={3}
                defaultValue={current?.exclusions}
                required
              />
              {fieldErrors.exclusions && (
                <small className="ns-field-error">
                  {fieldErrors.exclusions}
                </small>
              )}
            </Field>
            <Field label="Planned pilgrims (for group costs)">
              <input
                type="number"
                name="planned"
                min={1}
                max={999999}
                defaultValue={current?.planned}
              />
              {fieldErrors.planned && (
                <small className="ns-field-error">{fieldErrors.planned}</small>
              )}
            </Field>
          </div>

          <h4>Cost lines</h4>
          {Array.from({ length: costCount }, (_, index) => {
            const cost = current?.costs?.[index] ?? emptyCost;
            return (
              <fieldset key={index} className="ns-registry-form">
                <legend>Cost line {index + 1}</legend>
                <Field label="Item *">
                  <input
                    name={`costLabel${index}`}
                    maxLength={120}
                    defaultValue={cost.label}
                    required
                  />
                </Field>
                <Field label="Basis *">
                  <select name={`costBasis${index}`} defaultValue={cost.basis}>
                    <option value="PERSON">Per pilgrim</option>
                    <option value="GROUP">Whole group</option>
                  </select>
                </Field>
                <Field label="Quantity *">
                  <input
                    name={`costQuantity${index}`}
                    pattern="(?=.*[1-9])\d{1,9}(?:\.\d{1,3})?"
                    defaultValue={cost.quantity}
                    required
                  />
                </Field>
                <Field label="Unit cost *">
                  <input
                    name={`costUnit${index}`}
                    pattern={moneyPattern}
                    defaultValue={cost.unit_cost}
                    required
                  />
                </Field>
              </fieldset>
            );
          })}
          <div className="ns-list-toolbar">
            <Button
              type="button"
              disabled={costCount >= 30}
              onClick={() => setCostCount(costCount + 1)}
            >
              Add cost line
            </Button>
            {costCount > 1 && (
              <Button type="button" onClick={() => setCostCount(costCount - 1)}>
                Remove last cost
              </Button>
            )}
          </div>

          <h4>Room-sharing options & selling prices</h4>
          {Array.from({ length: roomCount }, (_, index) => {
            const room = current?.rooms[index] ?? emptyRoom;
            return (
              <fieldset key={index} className="ns-registry-form">
                <legend>Room option {index + 1}</legend>
                <Field label="Room label *">
                  <input
                    name={`roomLabel${index}`}
                    maxLength={100}
                    defaultValue={room.label}
                    required
                  />
                </Field>
                <Field label="Selling price per person *">
                  <input
                    name={`roomPrice${index}`}
                    pattern={moneyPattern}
                    defaultValue={room.per_person}
                    required
                  />
                </Field>
                <Field label="Optional upgrade label">
                  <input
                    name={`upgradeLabel${index}`}
                    maxLength={100}
                    defaultValue={room.upgrade_label}
                  />
                </Field>
                <Field label="Optional upgrade price">
                  <input
                    name={`upgradePrice${index}`}
                    pattern={moneyPattern}
                    defaultValue={room.upgrade_price}
                  />
                </Field>
              </fieldset>
            );
          })}
          <div className="ns-list-toolbar">
            <Button
              type="button"
              disabled={roomCount >= 30}
              onClick={() => setRoomCount(roomCount + 1)}
            >
              Add room option
            </Button>
            {roomCount > 1 && (
              <Button type="button" onClick={() => setRoomCount(roomCount - 1)}>
                Remove last room
              </Button>
            )}
          </div>
        </section>

        <section data-step={3} hidden={step !== 3}>
          {review && (
            <div className="ns-review-grid">
              <div className="ns-review-card">
                <div className="ns-review-card-head">
                  <strong>1. Basic Details</strong>
                  <Button type="button" onClick={() => setStep(0)}>
                    Edit
                  </Button>
                </div>
                {imageState.previewUrl && imageState.action !== "REMOVE" && (
                  <div className="ns-package-detail-media">
                    <img
                      className="ns-package-detail-img"
                      src={imageState.previewUrl}
                      alt={review.name}
                    />
                  </div>
                )}
                <p>
                  {review.year} Hajj · {review.name} · {review.tier} · Capacity{" "}
                  {review.capacity}
                </p>
              </div>

              <div className="ns-review-card">
                <div className="ns-review-card-head">
                  <strong>2. Travel & Room Accommodation</strong>
                  <Button type="button" onClick={() => setStep(1)}>
                    Edit
                  </Button>
                </div>
                <p>
                  {review.shifting ? "Shifting" : "Non-shifting"} ·{" "}
                  {review.duration} days · {formatDateDMY(review.travelFrom)} to{" "}
                  {formatDateDMY(review.travelTo)}
                </p>
                <p>
                  <strong>Itinerary:</strong> {review.itinerary}
                </p>
                <p>
                  <strong>Makkah:</strong> {review.makkah}
                </p>
                <p>
                  <strong>Madinah:</strong> {review.madinah}
                </p>
                {review.aziziyah && (
                  <p>
                    <strong>Aziziyah:</strong> {review.aziziyah}
                  </p>
                )}
                <p>
                  <strong>Terms:</strong> {review.terms}
                </p>
              </div>

              <div className="ns-review-card">
                <div className="ns-review-card-head">
                  <strong>3. Services, Costing & Room Prices</strong>
                  <Button type="button" onClick={() => setStep(2)}>
                    Edit
                  </Button>
                </div>
                <p>
                  <strong>Meals:</strong>{" "}
                  {review.meals.length ? review.meals.join(", ") : "None"}
                </p>
                <p>
                  <strong>Included:</strong> {review.inclusions}
                </p>
                <p>
                  <strong>Excluded:</strong> {review.exclusions}
                </p>
                <p>
                  <strong>Estimated buying cost per person:</strong>{" "}
                  {review.costPerPerson} · <strong>Starting price:</strong>{" "}
                  {review.startingPrice}
                </p>
                <ul>
                  {review.rooms.map((room, i) => (
                    <li key={i}>
                      {room.label}: selling {room.price} (estimated margin{" "}
                      {room.margin})
                      {room.upgradeLabel && room.upgradePrice
                        ? ` · Upgrade: ${room.upgradeLabel} (${room.upgradePrice})`
                        : ""}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>

        {issue && <Feedback error>{issue}</Feedback>}
        <div className="ns-list-toolbar">
          <Button type="button" disabled={isBusy} onClick={onCancel}>
            Cancel
          </Button>
          {step > 0 && (
            <Button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setIssue("");
                setFieldErrors({});
                setStep(step - 1);
              }}
            >
              Back
            </Button>
          )}
          {step < steps.length - 1 ? (
            <Button type="submit" disabled={isBusy}>
              Next
            </Button>
          ) : (
            <Button type="submit" disabled={isBusy}>
              {uploading
                ? "Uploading image…"
                : busy
                  ? "Saving…"
                  : current
                    ? "Save Revision"
                    : "Create Package"}
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
