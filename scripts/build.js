#!/usr/bin/env node
// Unified build script for Nodeon compiler.
//
// Strategy:
//   1. If dist/nodeon-compiler.cjs exists → use self-hosted compiler (fast, no TS deps)
//   2. Otherwise → bootstrap from TypeScript sources using esbuild
//
// Usage:
//   node scripts/build.js              # auto-detect best compiler
//   node scripts/build.js --bootstrap  # force TS bootstrap compiler
//   node scripts/build.js --self       # force self-hosted compiler (error if missing)
//   node scripts/build.js --verify     # build + verify fixpoint (self === self²)

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SRC_DIR = path.resolve(__dirname, "../src");
const OUT_DIR = path.resolve(__dirname, "../dist");
const BUNDLE_PATH = path.resolve(OUT_DIR, "nodeon-compiler.cjs");
const CLI_BUNDLE_PATH = path.resolve(OUT_DIR, "nodeon-cli.cjs");
const ENTRY_JS = path.resolve(OUT_DIR, "compiler/compile.js");
const CLI_ENTRY_JS = path.resolve(OUT_DIR, "cli/index.js");
const BROWSER_DIR = path.resolve(OUT_DIR, "browser");
const BROWSER_BUNDLE_PATH = path.resolve(BROWSER_DIR, "nodeon-compiler.browser.js");

const emptyNodeBuiltinPlugin = {
  name: "empty-node-builtins",
  setup(build) {
    build.onResolve({ filter: /^(fs|path)$/ }, (args) => {
      return { path: args.path, namespace: "empty-node" };
    });
    build.onLoad({ filter: /.*/, namespace: "empty-node" }, (args) => {
      if (args.path === "path") {
        return { contents: "export function resolve(p){return p}; export function dirname(p){return p}; export function join(...xs){return xs.join('/')};" };
      }
      return { contents: "export default {}; export function existsSync(){ return false; }" };
    });
  },
};

const args = process.argv.slice(2);
const forceBootstrap = args.includes("--bootstrap");
const forceSelf = args.includes("--self");
const verify = args.includes("--verify");

function findNoFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findNoFiles(full));
    } else if (entry.name.endsWith(".no")) {
      results.push(full);
    }
  }
  return results;
}

// The clean build and the experimental WebAssembly backend share the TS
// front end. Resolve aliases here instead of relying on workspace-hoisted
// ts-node/tsconfig-paths or on tsconfig.json, which points at the .no tree.
function bundleBootstrap(entry, outfile) {
  const root = path.resolve(__dirname, "../bootstrap");
  require("esbuild").buildSync({
    entryPoints: [path.join(root, "compiler", entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    alias: {
      "@language": path.join(root, "language"),
      "@lexer": path.join(root, "compiler/lexer"),
      "@parser": path.join(root, "compiler/parser"),
      "@compiler": path.join(root, "compiler"),
      "@ast": path.join(root, "compiler/ast"),
      "@src": root,
    },
  });
}

function loadCompiler(mode) {
  if (mode === "self") return require(BUNDLE_PATH);

  // buildAll replaces dist after loading the compiler. This temporary
  // bundle must not end up in the npm package or overwrite a known-good one.
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "nodeon-build-"));
  const file = path.join(dir, "bootstrap.cjs");
  try {
    bundleBootstrap("compile.ts", file);
    return require(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildAll(compiler, label) {
  const files = findNoFiles(SRC_DIR);
  let ok = 0;
  let fail = 0;

  // Clean output
  if (fs.existsSync(OUT_DIR)) {
    fs.rmSync(OUT_DIR, { recursive: true });
  }

  for (const file of files) {
    const rel = path.relative(SRC_DIR, file);
    const outRel = rel.replace(/\.no$/, ".js");
    const outPath = path.join(OUT_DIR, outRel);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    try {
      const source = fs.readFileSync(file, "utf8");
      const result = compiler.compile(source);

      // A file that reported parse errors was only partially compiled: the
      // broken statement — and, before the ErrorStatement fix, often the whole
      // enclosing function — is missing from the output. Writing that as a
      // success is how broken code reached dist/. Treat it as a failure.
      const diagnostics = result.diagnostics || [];
      if (diagnostics.length > 0) {
        fail++;
        console.error(`  \u2717 ${rel}: ${diagnostics.length} diagnostic(s)`);
        for (const d of diagnostics.slice(0, 5)) {
          console.error(`      ${d.message}`);
        }
        continue;
      }

      fs.writeFileSync(outPath, result.js, "utf8");
      ok++;
      const kb = (result.js.length / 1024).toFixed(1);
      console.log(`  \u2713 ${outRel}  (${kb}kb)`);
    } catch (err) {
      fail++;
      console.error(`  \u2717 ${rel}: ${err.message}`);
    }
  }

  console.log(`\n  ${ok} compiled, ${fail} failed (${label})\n`);
  if (fail > 0) process.exit(1);
}

async function bundle() {
  const esbuild = require("esbuild");
  // Bundle compiler API
  esbuild.buildSync({
    entryPoints: [ENTRY_JS],
    outfile: BUNDLE_PATH,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    minify: false,
    logLevel: "silent",
  });
  const size = (fs.statSync(BUNDLE_PATH).size / 1024).toFixed(1);
  console.log(`  Bundled: ${path.relative(process.cwd(), BUNDLE_PATH)}  (${size}kb)`);

  // Bundle browser-friendly IIFE (minified)
  fs.mkdirSync(BROWSER_DIR, { recursive: true });
  await esbuild.build({
    entryPoints: [ENTRY_JS],
    outfile: BROWSER_BUNDLE_PATH,
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "Nodeon",
    target: ["es2018"],
    minify: true,
    logLevel: "silent",
    plugins: [emptyNodeBuiltinPlugin],
    banner: {
      js: "// Nodeon compiler (browser) — exposes global Nodeon.compile(source, opts)"
    },
  });
  const browserSize = (fs.statSync(BROWSER_BUNDLE_PATH).size / 1024).toFixed(1);
  console.log(`  Bundled: ${path.relative(process.cwd(), BROWSER_BUNDLE_PATH)}  (${browserSize}kb)`);

  // Keep the experimental backends out of the default JS and browser bundles.
  bundleBootstrap("compile-wasm.ts", path.join(OUT_DIR, "nodeon-wasm.cjs"));
  bundleBootstrap("compile-native.ts", path.join(OUT_DIR, "nodeon-native.cjs"));

  // Bundle CLI entry point (async build for plugin support)
  // CLI files use dynamic require('...compile.no') — resolve .no → .js
  const noResolvePlugin = {
    name: "no-resolve",
    setup(b) {
      b.onResolve({ filter: /\.no$/ }, (args) => {
        const jsPath = args.path.replace(/\.no$/, ".js");
        const absPath = path.resolve(args.resolveDir, jsPath);
        return { path: absPath };
      });
    },
  };
  await esbuild.build({
    entryPoints: [CLI_ENTRY_JS],
    outfile: CLI_BUNDLE_PATH,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    minify: false,
    logLevel: "silent",
    plugins: [noResolvePlugin],
  });
  const cliSize = (fs.statSync(CLI_BUNDLE_PATH).size / 1024).toFixed(1);
  console.log(`  Bundled: ${path.relative(process.cwd(), CLI_BUNDLE_PATH)}  (${cliSize}kb)\n`);
}

function hashFile(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

// ── Main ─────────────────────────────────────────────────────────

(async () => {
  const hasSelfHosted = fs.existsSync(BUNDLE_PATH);

  let mode;
  if (forceBootstrap) {
    mode = "bootstrap";
  } else if (forceSelf) {
    if (!hasSelfHosted) {
      console.error("Error: --self requires dist/nodeon-compiler.cjs to exist.");
      console.error("Run 'node scripts/build.js --bootstrap' first to create it.");
      process.exit(1);
    }
    mode = "self";
  } else {
    // Auto-detect: prefer self-hosted if available
    mode = hasSelfHosted ? "self" : "bootstrap";
  }

  console.log(`\n  Nodeon build (${mode === "self" ? "self-hosted" : "TS bootstrap"})\n`);

  const compiler = loadCompiler(mode);
  buildAll(compiler, mode === "self" ? "self-hosted" : "TS bootstrap");
  await bundle();

  if (verify) {
    console.log("  Verifying fixpoint...\n");
    // A cold checkout produces a TypeScript seed first. It is not a
    // self-hosted generation: compare self(seed) with self(self(seed)).
    if (mode === "bootstrap") {
      const seed = require(BUNDLE_PATH);
      buildAll(seed, "self-hosted");
      await bundle();
    }
    // Save Gen1 hash
    const gen1Hash = hashFile(BUNDLE_PATH);

    // Gen2: recompile using Gen1 bundle
    // Need to clear require cache to pick up new bundle
    delete require.cache[require.resolve(BUNDLE_PATH)];
    const gen2Compiler = require(BUNDLE_PATH);
    buildAll(gen2Compiler, "self\u00b2 verify");
    await bundle();

    const gen2Hash = hashFile(BUNDLE_PATH);

    if (gen1Hash === gen2Hash) {
      console.log(`  \u2713 Fixpoint verified: ${gen1Hash.slice(0, 16)}\n`);
    } else {
      console.error(`  \u2717 Fixpoint FAILED!`);
      console.error(`    Gen1: ${gen1Hash.slice(0, 16)}`);
      console.error(`    Gen2: ${gen2Hash.slice(0, 16)}`);
      process.exit(1);
    }
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
