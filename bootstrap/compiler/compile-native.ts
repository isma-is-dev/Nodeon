import { parseKernel } from "./native/parse";
import { emitRustProgram } from "./native/emit-rust";

export function compileToRust(source: string): string {
  return emitRustProgram(parseKernel(source));
}
