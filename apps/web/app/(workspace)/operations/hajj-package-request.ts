export async function packageRequest<T>(
  query: Record<string, string> = {},
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    "/api/v1/auth/hajj-packages?" + new URLSearchParams(query),
    {
      ...(signal ? { signal } : {}),
      cache: "no-store",
      ...(body && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    },
  );
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.message === "string"
        ? result.message
        : "Hajj packages are unavailable.",
    );
  return result as T;
}

export async function uploadPackageImage(
  file: Blob,
  filename: string,
): Promise<{ imageId: string }> {
  const form = new FormData();
  form.append("file", file, filename);
  const response = await fetch("/api/v1/auth/hajj-packages/image", {
    method: "POST",
    cache: "no-store",
    body: form,
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(
      typeof result.message === "string"
        ? result.message
        : "Unable to upload package image.",
    );
  }
  return result as { imageId: string };
}
