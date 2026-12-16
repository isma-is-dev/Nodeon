![Nodeon Logo](packages/vscode-extension/assets/no-image.svg)

**Nodeon** is a programming language that compiles to JavaScript. It combines Python's simplicity with TypeScript's robustness while maintaining full compatibility with the JS/Node.js ecosystem. Its experimental checked Core profile also targets native executables and memoryless WebAssembly.

```
fn greet(name) {
  print("Hello {name}!")
}

greet("World")
```

## Why Nodeon

- **No noise** — no semicolons, no mandatory parentheses in `if`/`for`/`while`, implicit returns
- **Natural interpolation** — `"Hello {name}"` with double quotes, `'raw strings'` without interpolation
- **Optional typing** — write types when you need them, erased at compile time
- **Strict equality by default** — `==` compiles to `===`, `!=` to `!==`
- **Full JS ecosystem** — imports, classes, async/await, everything compiles to standard JS
- **DX first** — CLI with colored errors, VS Code extension, full Language Server
- **Self-hosting** — the compiler is written in Nodeon and compiles itself

## Installation

For development use npm and a recent **Node.js 22** or **24** release.
Use this checkout for unreleased features such as the experimental native and WebAssembly targets.

```bash
npm ci --ignore-scripts
npm run build:bootstrap
node bin/nodeon-self.js --version
```

The npm package is called `nodeon-lang`; the installed CLI command is `nodeon`.
In the examples below, `node bin/nodeon-self.js` runs this checkout instead of a
globally installed version.

## CLI

```bash
# Compile .no → .js
node bin/nodeon-self.js build examples/life.no

# Compile with minification
node bin/nodeon-self.js build -min examples/life.no

# Compile with source map
node bin/nodeon-self.js build --map examples/life.no

# Compile and run the dependency-free example in memory
node bin/nodeon-self.js run examples/hello.no

# Version
node bin/nodeon-self.js --version
```

Compilation errors show line, column, and caret:
```
error: Unexpected character '@' at 3:5
  --> example.no:3:5
   3 | x = @invalid
     |     ^
```

## Quick Syntax Reference

| Nodeon | JavaScript |
|--------|-----------|
| `x = 42` | `let x = 42;` |
| `const PI = 3.14` | `const PI = 3.14;` |
| `fn add(a, b) { a + b }` | `function add(a, b) { return a + b; }` |
| `print("Hello {name}")` | `` console.log(`Hello ${name}`) `` |
| `if x > 0 { ... }` | `if (x > 0) { ... }` |
| `for i in 0..10 { ... }` | `for (let i = 0; i <= 10; i++) { ... }` |
| `for item in items { ... }` | `for (const item of items) { ... }` |
| `x == 5` | `x === 5` |
| `obj?.prop ?? fallback` | `obj?.prop ?? fallback` |
| `match x { case 1 { ... } }` | `if (x === 1) { ... }` |
| `const { a, b } = obj` | `const { a, b } = obj;` |
| `fn add(a: number, b: number) { ... }` | `function add(a, b) { ... }` |

### Strings
- **Double-quoted** `"Hello {name}"` — interpolation with `{expr}`
- **Single-quoted** `'raw {no interpolation}'` — literal, no interpolation
- **Backtick** `` `Hello ${name}` `` — JS-standard interpolation

### Functions
```
fn double(x) { x * 2 }                    // implicit return
fn clamp(v, min = 0, max = 100) { ... }   // default parameters
fn sum(...nums) { ... }                    // rest parameters
async fn fetch(url) { ... }               // async functions
add = (a, b) => a + b                     // arrow functions
fn* generate() { yield 1 }               // generators
```

### Classes
```
class Dog extends Animal {
  #name                              // private field
  static count = 0                   // static field

  constructor(name) {
    super()
    this.#name = name
  }

  fn bark() {
    print("{this.#name} says Woof!")
  }
}
```

### Control Flow
```
// if / else if / else
if score >= 90 { print("A") }
else if score >= 80 { print("B") }
else { print("F") }

// switch (block-style, no fall-through)
switch color {
  case "red" { print("Stop") }
  case "green" { print("Go") }
  default { print("Unknown") }
}

// pattern matching with guard clauses
match shape {
  case "circle" { return PI * r * r }
  case "square" when side > 0 { return side * side }
  default { return 0 }
}

// loops
for i in 0..10 { print(i) }
for item in items { print(item) }
while x > 0 { x = x - 1 }
do { x = x - 1 } while x > 0
```

### Destructuring & Types
```
const { name, age } = person         // object destructuring
const [first, ...rest] = items       // array destructuring

fn add(a: number, b: number): number {   // type annotations
  return a + b                           // (erased at compile time)
}
```

### Enums & Interfaces
```
enum Color { Red, Green, Blue }      // → Object.freeze({Red: 0, ...})

interface Shape {                    // type-only (stripped from output)
  area(): number
}
```

### Comments
```
// Line comment
/* Block comment */
```

> **Note:** `#` is NOT for comments — it's for private class fields (`#name`).

## Experimental WebAssembly

Run the same Nodeon program as JavaScript and as a standalone WebAssembly
module. From a checkout after `npm ci --ignore-scripts`:

```bash
npm run demo:wasm
```

The demo builds the compiler, invokes the public CLI twice, instantiates the
binary with **no host imports**, and compares both results with an
[independent reference](examples/life-reference.mjs). It exits nonzero on
a mismatch and removes its temporary outputs. The [8×8 simulation](examples/life.no)
uses four neighbours, not eight. It returns the cumulative population after
each step, so the population can die out while the cumulative count stays at four.

| Steps | 0 | 1 | 2 | 3 | 4 | 8 | 16 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Expected total | 0 | 3 | 4 | 4 | 4 | 4 | 4 |

To keep and run the binary after building:

```bash
node bin/nodeon-self.js build --wasm examples/life.no life.wasm
node -e "const b = require('node:fs').readFileSync('life.wasm'); const m = new WebAssembly.Module(b); console.log(new WebAssembly.Instance(m).exports.simulate(2))"
# 4
```

**Scope.** `nodeon build --wasm <input.no> [output.wasm]` compiles one file.
Without an output path it writes a sibling `.wasm`. The output directory must
exist. Use functions with numeric arguments and results at the host boundary.
The simulation also exercises loops, calls, arrays and records internally.
Functions can be exported even without the `export` keyword. Values such as
strings and records use linear-memory addresses, not native JS values.

**Limits.** This is not a drop-in replacement for JS. The single-file command
does not link imports, run top-level statements, read `nodeon.json` or accept
JS build flags. It rejects syntax errors and known unsupported expressions
such as `??` instead of silently writing JavaScript or replacing a previous
artifact. A valid binary alone does not guarantee equivalent behaviour for
arbitrary programs. The TypeScript backend's WAT output is a diagnostic
preview for numeric IR, not a disassembly of the emitted binary.

## Experimental Nodeon Core

For small, typed numerical programs, compile the same `.no` source to a host
executable or to a WebAssembly module with no imports or linear memory.

```bash
node bin/nodeon-self.js build --native examples/native-fractal.no fractal.native
./fractal.native 160 0.015625
node bin/nodeon-self.js build --wasm --portable examples/native-fractal.no fractal.wasm

# Validate and compare JS, WASM Core, native output and optimized Rust
npm run bench:native
```

The native build needs `rustc` locally. Its executable does not need Node.js
at runtime. Core requires an explicitly typed numeric `main` and verifies
types, branches and returns before emitting code. This is a separate profile
from the general JS and WASM backends, not native support for every Nodeon
program. See the [Core contract, verified platforms and benchmark](docs/native-core.md).

## Project Structure

```
src/                          # Nodeon sources for the JS compiler and CLI
bootstrap/compiler/           # TypeScript bootstrap, checked Core and WASM backends
dist/                         # Generated CLI, compiler and target bundles
bin/nodeon-self.js            # Public nodeon executable
packages/                     # Language server, VS Code extension and libraries
scripts/                      # Build scripts, parity demo and native comparison
tests/                        # Vitest suites
examples/                     # Example programs and the independent Life reference
docs/                         # Technical documentation
```

## Testing

```bash
npm test
npm run test:watch
npm test -- tests/wasm-api.test.ts tests/wasm-cli.test.ts tests/program.test.ts
```

The source-level tests cover parsing, type checking, JS generation and WASM
execution. The CLI suite builds an isolated checkout, invokes the executable
from outside the project, and checks both successful and failed builds.

## VS Code Extension

The extension provides professional IDE support:

- **Syntax highlighting** — functions, methods, classes, parameters, properties, constants, types, interpolation, regex
- **Semantic tokens** — AST-based highlighting that differentiates function calls, method calls, class references, parameters, and properties
- **Diagnostics** — real-time parse errors + type warnings + semantic analysis (undefined variables, unused declarations)
- **Hover** — keyword documentation + symbol info
- **Completions** — keywords + built-ins + document symbols
- **Go-to-Definition** — jump to fn/class/variable declarations
- **Find References** — locate all usages of a symbol
- **Rename Symbol** — rename across document
- **Formatting** — auto-indent with brace tracking
- **Code Actions** — quick fixes (declare with `let`, type suggestions)

### Install Extension
```bash
cd packages/vscode-extension
npm install
npm run build
# F5 in VS Code to launch Extension Development Host
```

### Package VSIX
```bash
cd packages/vscode-extension
npx vsce package
code --install-extension nodeon-vscode-extension-0.0.1.vsix
```

## Self-Hosting

```bash
npm run build:bootstrap      # Start from TypeScript; generate dist/
npm run build                # Prefer the compiled Nodeon compiler when available
npm run build:verify         # Compare successive self-hosted compiler bundles
```

The bootstrap and self-hosted verification are separate checks. The WebAssembly
backend is bundled from TypeScript; the JS compiler is written in Nodeon.
See the [bootstrap notes](bootstrap/DEPRECATED.md).

## Documentation

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for exhaustive technical documentation covering:
- Complete language specification
- Compiler pipeline (lexer → parser → type checker → generator)
- AST node reference (70+ node types)
- LSP implementation details
- Self-hosting bootstrap process
- Design decisions and rationale

## Roadmap

### Completed ✅
- [x] Lexer with line:col tracking
- [x] Pratt parser with ES2020+ support
- [x] JS generator with minification
- [x] CLI build/run with colored errors
- [x] Destructuring (object/array)
- [x] Type annotations (TypeScript-style erasure)
- [x] Pattern matching with guard clauses
- [x] Source maps (V3 spec with VLQ encoding)
- [x] Full LSP (diagnostics, hover, completions, go-to-definition, formatting, rename, references, semantic tokens, code actions)
- [x] VS Code extension with professional syntax highlighting
- [x] Self-hosting bootstrap (compiler compiles itself)
- [x] Experimental single-file WebAssembly target with a [JS parity demo](#experimental-webassembly)
- [x] Vitest compiler and CLI tests
- [x] GitHub Actions CI (Node 20/22)

### Next 🚧
- [ ] **npm publish** — `npm install -g nodeon-lang`
- [ ] **Multi-file compilation** — resolve imports across .no files
- [ ] **Exhaustive type checking** — narrowing, exhaustiveness checks
- [ ] **VS Code Marketplace** — publish extension

### Future 🔭
- [ ] **Nodeon stdlib** — idiomatic wrappers for fs, path, http
- [ ] **WASM target** — extend language coverage and expose multi-file linking in the CLI
- [ ] **Integrated bundler** — resolve imports and emit a single .js

## License

MIT
