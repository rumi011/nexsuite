// Ownership is scoped to a full random UUID per test invocation.
export function ownedDockerRun(
  id: string,
  docker: (...args: string[]) => string,
) {
  const label = "nexsuite.test-run=" + id;
  function ids() {
    return docker("ps", "-aq", "--no-trunc", "--filter", "label=" + label)
      .split(/\s+/)
      .filter(Boolean);
  }
  function removeContainer(container: string) {
    if (!ids().includes(container))
      throw new Error("Container ownership mismatch");
    docker("stop", container);
    docker("rm", "-v", container);
  }
  function volume(name: string) {
    docker("volume", "create", "--label", label, name);
    if (
      docker(
        "volume",
        "inspect",
        "--format",
        '{{index .Labels "nexsuite.test-run"}}',
        name,
      ) !== id
    )
      throw new Error("Volume ownership mismatch");
  }
  function cleanup() {
    for (const container of ids()) removeContainer(container);
    const volumes = docker("volume", "ls", "-q", "--filter", "label=" + label)
      .split(/\s+/)
      .filter(Boolean);
    for (const name of volumes) docker("volume", "rm", name);
    if (
      ids().length ||
      docker("volume", "ls", "-q", "--filter", "label=" + label)
    )
      throw new Error("Owned resources remain");
  }
  return { label, volume, removeContainer, cleanup };
}
