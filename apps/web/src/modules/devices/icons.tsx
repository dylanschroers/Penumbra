import type { HostKind } from "@penumbra/shared";

// Line glyphs drawn in a 24-unit box centred on the node.

const PATHS: Record<HostKind | "hub", string> = {
  laptop: "M5 7h14v9H5zM3 18h18",
  workstation: "M4 5h16v11H4zM9 20h6M12 16v4",
  server: "M5 4h14v6H5zM5 14h14v6H5zM8 7h.01M8 17h.01",
  hypervisor: "M12 3l8 4.5-8 4.5-8-4.5zM4 12l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5",
  vm: "M5 5h14v14H5zM9 9h6v6H9z",
  container: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  hub: "M12 2l8.7 5v10L12 22l-8.7-5V7zM12 8.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7z",
};

export function KindIcon({ kind }: { kind: HostKind | "hub" }) {
  return (
    <path className="um__icon" d={PATHS[kind]} transform="translate(-12 -12)" />
  );
}
