import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// CI runs tests before building. Build a private copy so a pre-existing dist/
// cannot hide a missing bundle, and the test never cleans a developer's dist/.
const root = resolve(__dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "nodeon wasm cli "));
const project = join(scratch, "compiler");
const cli = join(project, "bin/nodeon-self.js");

beforeAll(() => {
  for (const item of ["src", "bootstrap", "scripts/build.js", "bin/nodeon-self.js", "bin/nodeon.js"]) {
    cpSync(join(root, item), join(project, item), { recursive: true });
  }
  const output = execFileSync(process.execPath, ["scripts/build.js", "--verify"], {
    cwd: project,
    env: { ...process.env, NODE_PATH: join(root, "node_modules") },
    stdio: "pipe",
    timeout: 90_000, encoding: "utf8",
  });
  expect(output).toContain("Fixpoint verified");
}, 95_000);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function invoke(entry: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: scratch, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, NODEON_CACHE: "none" },
  });
  if (result.error) throw result.error;
  return result;
}

const run = (...args: string[]) => invoke(cli, ...args);

it("runs the standalone smoke example and supports the deprecated binary", () => {
  const example = join(root, "examples/hello.no");
  const result = run("run", example);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Hello Ismael");
  expect(result.stdout).toContain("x = 3");
  const legacy = join(project, "bin/nodeon.js");
  const version = invoke(legacy, "--version");
  expect(version.status, version.stderr).toBe(0);
  expect(version.stdout).toBe(run("--version").stdout);
  const oldBuild = invoke(legacy, "build", example, "hello.js");
  expect(oldBuild.status, oldBuild.stderr).toBe(0);
  expect(readFileSync(join(scratch, "hello.js"), "utf8")).toContain("greet(");
}, 30_000);

describe("nodeon build --wasm", () => {
  it("advertises the target and builds a standalone module by default", () => {
    expect(run("--help").stdout).toContain("--wasm");
    writeFileSync(join(scratch, "calc.no"), "export fn add(a,b) { return a + b }");
    const result = run("build", "--wasm", "calc.no");
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(scratch, "calc.js"))).toBe(false);
    const module = new WebAssembly.Module(readFileSync(join(scratch, "calc.wasm")));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { add } = new WebAssembly.Instance(module).exports;
    expect((add as Function)(19, 23)).toBe(42);
  });

  it("runs the sample from outside the checkout with explicit output paths", () => {
    const input = join(root, "examples/life.no");
    for (const args of [["--wasm", input, "out file.wasm"], [input, "out file.js"]]) {
      const result = run("build", ...args);
      expect(result.status, result.stderr).toBe(0);
    }
    const js = readFileSync(join(scratch, "out file.js"), "utf8");
    const simulate = new Function(js + "\nreturn simulate;")();
    const module = new WebAssembly.Module(readFileSync(join(scratch, "out file.wasm")));
    const wasm = new WebAssembly.Instance(module).exports.simulate as Function;
    expect([simulate(1), wasm(1), simulate(16), wasm(16)]).toEqual([3, 3, 4, 4]);
  });

  it("refuses bad source and flags without replacing an earlier artifact or the input", () => {
    const target = join(scratch, "bad.wasm");
    const input = join(scratch, "bad.no");
    writeFileSync(target, "previous output");
    for (const source of ["fn f(){ return 1 ?? 2 }", "fn broken() { let x = }"]) {
      writeFileSync(input, source);
      const result = run("build", "--wasm", "bad.no");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("bad.no");
      expect(readFileSync(target, "utf8")).toBe("previous output");
      expect(readFileSync(input, "utf8")).toBe(source);
    }

    const valid = "fn f() { return 7 }";
    writeFileSync(input, valid);
    for (const args of [[], ["missing.no"], ["bad.no", "bad.no"],
      ["bad.no", "--prod"], ["--map", "bad.no"], ["bad.no", "x.wasm", "extra"]]) {
      expect(run("build", "--wasm", ...args).status).toBe(1);
    }
    expect(readFileSync(target, "utf8")).toBe("previous output");
    expect(readFileSync(input, "utf8")).toBe(valid);
    expect(existsSync(join(scratch, "bad.js"))).toBe(false);
  }, 30_000);
});

// These constructs occur in the compiler's own implementation. A stable
// bundle hash is not enough if both generations emit the same wrong program.
describe("self-hosted JS after a cold fixpoint build", () => {
  it.each([
    ["block-local bindings",
      "fn compute(flag) {\n  if flag { let x = 1\n    x = x + 1 } else { let x = 3\n    x = x + 4 }\n  let x = 5\n  return x\n}",
      "[compute(true), compute(false)]", [5,5]],
    ["object spreads, callbacks and contextual property names",
      "interface Item { type: string, value: number }\nfn transform(i: Item) {\n  const items = [i].map((p) => ({...p, value:p.value + 1}))\n  return items.filter(fn(p) { p.value > 3 }).map(fn(p) = p.type)\n}",
      "transform({type:\"ok\",value:3})", ["ok"]],
    ["a named callback as a value",
      "fn make(n) { return fn add(x) { return x + n } }",
      "make(2)(3)", 5],
    ["both Unicode escapes and literal braces",
      "fn label(n) { return \"{\" + \"\\u0041\\u{1F642}\" + \" {n}\" + \"}\" }",
      "label(7)", "{A🙂 7}"],
  ] as const)("executes %s", (_, source, expression, expected) => {
    const input = join(scratch, "compiler-case.no");
    const output = join(scratch, "compiler-case.js");
    writeFileSync(input, source);
    const result = run("build", input, output);
    expect(result.status, result.stderr).toBe(0);
    const js = readFileSync(output, "utf8");
    expect(new Function('"use strict";\n' + js + '\nreturn ' + expression)()).toEqual(expected);
  }, 15_000);
});
