// One exact local artifact. Reject shell syntax, ranges, URLs and path aliases.
// The native host independently validates the coordinate before opening a picker.
export type Ecosystem = "maven" | "node" | "cargo";
export type DependencyRequest = {
  readonly action: "read-dependency";
  readonly tool: Ecosystem;
  readonly dependency: string;
};
export type Artifact = "pom" | "jar" | "sources" | "package.json" | "crate";
export type DependencyMetadata = {
  readonly found: readonly Artifact[];
  readonly incomplete: boolean;
};

function component(s: string) {
  return (
    /^[a-z0-9_][a-z0-9_.+-]*$/i.test(s) &&
    !s.includes("..") &&
    !s.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s)
  );
}
export function validCoordinate(tool: Ecosystem, name: string) {
  if (!name || name.length > 192) return false;
  switch (tool) {
    case "maven": {
      const segments = name.split(":");
      return (
        segments.length === 3 &&
        segments.every(component) &&
        segments[0]!.split(".").every(component)
      );
    }
    case "cargo": {
      const [crate, version, ...rest] = name.split("@");
      return (
        !rest.length &&
        !!crate &&
        !!version &&
        component(crate) &&
        /^[a-z0-9_-]+$/i.test(crate) &&
        component(version) &&
        /^\d+\.\d+\.\d+(?:[-+][a-z0-9_.+-]+)?$/i.test(version)
      );
    }
    case "node": {
      const names = name.slice(1).split("/");
      return name.startsWith("@")
        ? names.length === 2 && names.every(component)
        : component(name);
    }
    default:
      return false;
  }
}
