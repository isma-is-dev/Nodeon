# Which TypeScript sources are still in use?

The primary JavaScript compiler and CLI live in [`src/`](../src). Prefer
`nodeon` (`bin/nodeon-self.js`) to the legacy `nodeon-ts` launcher.

The TypeScript tree is **not** entirely obsolete. A checkout without a compiled
compiler starts with `bootstrap/compiler/compile.ts`, and the experimental
[WebAssembly target](../README.md#experimental-webassembly) is implemented in
`bootstrap/compiler/compile-wasm.ts` and `bootstrap/compiler/ir/`. The build
bundles it separately as `dist/nodeon-wasm.cjs`. JavaScript and browser
compilation do not load this backend.

Use `npm run build:bootstrap` for a fresh build. Run `npm run demo:wasm`
to compare the real CLI outputs against a hand-written reference. Most Vitest
compiler tests resolve the TypeScript sources, so passing them alone does not
prove that the packaged CLI works or that self-compilation reaches a fixpoint.
