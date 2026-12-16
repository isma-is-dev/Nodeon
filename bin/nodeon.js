#!/usr/bin/env node
// ⚠️  DEPRECATED: This is the legacy TypeScript-based compiler.
// It is no longer actively maintained. Use `nodeon` (self-hosted) instead.
// This entry point is kept only as a bootstrap fallback.
console.warn("\x1b[33m⚠  nodeon-ts is deprecated. Use `nodeon` (self-hosted) instead.\x1b[0m");

const path = require("path");
const fs = require("fs");

// Prefer prebuilt bundle if present (production fast path).
const distBundle = path.resolve(__dirname, "../dist/nodeon.js");
if (fs.existsSync(distBundle)) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const bundled = require(distBundle);
  if (bundled && typeof bundled.main === "function") {
    const maybe = bundled.main();
    if (maybe && typeof maybe.then === "function") {
      maybe.catch((err) => {
        console.error(err);
        process.exit(1);
      });
    }
    return;
  }
  return;
}

// A normal build ships nodeon-cli.cjs, not the optional build:cli bundle.
// Fall back to the same entry point as nodeon. The removed TS CLI sources
// and tsconfig-paths are not runtime dependencies of the installed package.
require("./nodeon-self.js");
