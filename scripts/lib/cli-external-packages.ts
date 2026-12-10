/** Keep bundler externals and staged runtime dependency roots aligned. */
// Filesystem-loaded externals need dependencies outside the bundle.
const CLI_RUNTIME_EXTERNAL_PREFIXES = [
  // Cursor ships computed Webpack imports and platform helper packages.
  "@cursor/sdk",
  // Playwright reads package.json and browsers.json beside its runtime modules.
  "playwright-core",
  "node-pty",
  "ffi-rs",
  "@yuuang/",
  "@ff-labs/",
  "transcribe-cpp",
  "@transcribe-cpp/",
  "koffi",
  "@koromix/",
  // The local speech worker imports it from disk to encode MP3 off the server's thread.
  "@breezystack/lamejs",
  // Speech Rule Engine reads its rule files from beside its module, and requires these.
  "speech-rule-engine",
  "@xmldom/xmldom",
  "commander",
  "wicked-good-xpath",
  "@napi-rs/keyring",
  "@clerk/electron-passkeys",
  "node-gyp-build",
  "node-addon-api",
  "bufferutil",
  "utf-8-validate",
  // Embedding runtime, loaded via createRequire. Kept external because
  // transformers statically imports sharp and onnxruntime-common, which the
  // single executable cannot `import` (built-ins only).
  "@huggingface/",
  // onnxruntime-node requires its addon by a path relative to its own lib dir;
  // inlined, that resolves against apps/server/dist and semantic search
  // silently degrades to lexical-only. onnxruntime-common is required by name.
  "onnxruntime-node",
  "onnxruntime-common",
  // @huggingface/transformers statically imports sharp, a libvips addon that
  // loads its @img/sharp-<platform> binding by package name. Inlined, the whole
  // embedding chunk fails to load. semver, detect-libc and @img/colour are its
  // runtime closure.
  "sharp",
  "@img/",
  "semver",
  "detect-libc",
] as const;

/**
 * Declared dependencies of external packages that Node never loads at runtime,
 * e.g. onnxruntime-node's postinstall downloader deps (adm-zip, global-agent),
 * disabled via pnpm-workspace.yaml `allowBuilds`. Exempt from the closure rule.
 */
export const CLI_EXTERNAL_INSTALL_ONLY_DEPENDENCIES = [
  "adm-zip",
  "global-agent",
  // transformers declares the web runtime but its Node build inlines the parts
  // it needs, so nothing ever requires the package (or its protobufjs tree) by
  // name on this platform. On Node it loads onnxruntime-node instead.
  "onnxruntime-web",
] as const;

/** True when `name` is only reached by an external package's install script. */
export function isInstallOnlyExternalDependency(name: string): boolean {
  return CLI_EXTERNAL_INSTALL_ONLY_DEPENDENCIES.some((entry) => entry === name);
}

// Match Cursor dependency boundaries so zod does not externalize zod-to-json-schema.
const CURSOR_RUNTIME_DEPENDENCIES = [
  "@bufbuild/protobuf",
  "@connectrpc/connect",
  "@connectrpc/connect-node",
  "@connectrpc/connect-web",
  "@statsig/js-client",
  "@statsig/client-core",
  "zod",
  "undici",
  "@fastify/busboy",
] as const;

export function isRuntimeExternalCliDependency(id: string): boolean {
  return (
    CLI_RUNTIME_EXTERNAL_PREFIXES.some((prefix) => id.startsWith(prefix)) ||
    CURSOR_RUNTIME_DEPENDENCIES.some((name) => id === name || id.startsWith(`${name}/`))
  );
}

/** Use neverBundle: false from alwaysBundle means no opinion and leaves transitive packages bundled. */
export function isExternalCliDependency(id: string): boolean {
  return isRuntimeExternalCliDependency(id);
}

export function shouldBundleCliDependency(id: string): boolean {
  if (id.startsWith("node:")) return false;
  return !isExternalCliDependency(id);
}

export function selectCliRuntimeExternalDependencies(
  dependencies: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => isRuntimeExternalCliDependency(name)),
  );
}

/** moduleCount distinguishes a clean bundle from a scan that saw no modules. */
export function findInlinedExternalPackages(modulePaths: Iterable<string>): {
  readonly moduleCount: number;
  readonly inlined: ReadonlyArray<string>;
  readonly inlinedPackages: ReadonlyArray<string>;
} {
  const packagePattern = /node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//g;

  let moduleCount = 0;
  const inlined = new Set<string>();
  const inlinedPackages = new Set<string>();
  for (const modulePath of modulePaths) {
    moduleCount += 1;
    for (const candidate of modulePath.matchAll(packagePattern)) {
      const name = candidate[1];
      if (name === undefined || name === ".pnpm") continue;
      inlinedPackages.add(name);
      if (isExternalCliDependency(name)) inlined.add(name);
    }
  }

  return {
    moduleCount,
    inlined: [...inlined].sort(),
    inlinedPackages: [...inlinedPackages].sort(),
  };
}
