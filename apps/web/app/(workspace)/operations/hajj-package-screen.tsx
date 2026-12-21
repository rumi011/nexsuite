"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Feedback, PageHeading } from "../../components/admin-ui";
import { PackageDetails } from "./hajj-package-details";
import { PackageForm } from "./hajj-package-form";
import type { Detail, Listing } from "./hajj-package-model";
import { packageRequest } from "./hajj-package-request";
import { packagePath } from "./hajj-packages-view";

export function HajjPackageScreen({ id }: { id: string }) {
  const router = useRouter();
  const creating = id === "new";
  const [editing, setEditing] = useState(creating);
  const [listing, setListing] = useState<Listing>();
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const fail = (failure: Error) => {
      if (!abort.signal.aborted) setError(failure.message);
    };
    if (creating)
      void packageRequest<Listing>({}, undefined, abort.signal)
        .then(setListing)
        .catch(fail);
    else
      void packageRequest<Detail>({ id }, undefined, abort.signal)
        .then(setDetail)
        .catch(fail);
    return () => abort.abort();
  }, [creating, id]);

  async function save(body: object) {
    setError("");
    setSaved(false);
    setBusy(true);
    try {
      const result = await packageRequest<{ id: string }>(
        {},
        creating ? body : { ...body, id },
      );
      if (creating) {
        router.replace(packagePath + "/" + result.id);
      } else {
        setDetail(await packageRequest<Detail>({ id }));
        setEditing(false);
        setSaved(true);
      }
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Unable to save package.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ns-feature-page">
      <PageHeading
        parent="Hajj Packages & Costing"
        title={creating ? "New package" : (detail?.name ?? "Package details")}
        description=""
        action={
          <Link className="ns-button" href={packagePath}>
            Back to packages
          </Link>
        }
      />
      {error && <Feedback error>{error}</Feedback>}
      {saved && <Feedback>Package change saved.</Feedback>}
      {!error && !listing && !detail && <Feedback>Loading package…</Feedback>}
      {creating && listing && !listing.canCreate && (
        <Feedback error>You do not have access to create packages.</Feedback>
      )}
      {editing && (creating ? listing?.canCreate : detail?.canRevise) && (
        <PackageForm
          current={detail}
          seasons={listing?.seasons ?? []}
          busy={busy}
          onSave={(body) => void save(body)}
          onCancel={() =>
            creating ? router.push(packagePath) : setEditing(false)
          }
        />
      )}
      {!editing && detail && (
        <PackageDetails
          item={detail}
          busy={busy}
          onSave={(body) => void save(body)}
          onRevise={() => setEditing(true)}
        />
      )}
    </div>
  );
}
