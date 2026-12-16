import type { Instruction, Kernel, KernelFunction, Scalar, Slot, Value } from "./kernel";

const rustType = (type: Scalar): string => type === "number" ? "f64" : "bool";
const local = ({ id }: Slot): string => "v_" + id;
const fn = (id: number): string => "kernel_" + id;

function emitValue(value: Value): string {
  switch (value.kind) {
    case "literal":
      return typeof value.value === "number"
        ? (Object.is(value.value, -0) ? "-0.0" : String(value.value)) + "_f64"
        : String(value.value);
    case "local": return local(value.slot);
    case "binary": return "(" + emitValue(value.left) + " " + value.op + " " + emitValue(value.right) + ")";
    case "unary": return "(" + value.op + "(" + emitValue(value.arg) + "))";
    case "call": return fn(value.fn) + "(" + value.args.map(emitValue).join(", ") + ")";
  }
}

function emitBlock(code: Instruction[], depth: number): string {
  const indent = "    ".repeat(depth);
  const statement = (i: Instruction): string => {
    switch (i.kind) {
      case "bind": return "let " + (i.slot.mutable ? "mut " : "") + local(i.slot) + ": "
        + rustType(i.slot.type) + " = " + emitValue(i.value) + ";";
      case "set": return local(i.slot) + " = " + emitValue(i.value) + ";";
      case "return": return "return " + emitValue(i.value) + ";";
      case "if": return "if " + emitValue(i.test) + " {\n" + emitBlock(i.then, depth + 1) + indent + "}"
        + (i.else.length ? " else {\n" + emitBlock(i.else, depth + 1) + indent + "}" : "");
      case "while": return "while " + emitValue(i.test) + " {\n" + emitBlock(i.body, depth + 1) + indent + "}";
    }
  };
  return code.map(i => indent + statement(i) + "\n").join("");
}

function emitFunction(f: KernelFunction): string {
  const params = f.parameters.map(p => "mut " + local(p) + ": " + rustType(p.type)).join(", ");
  return "fn " + fn(f.id) + "(" + params + ") -> " + rustType(f.result) + " {\n" + emitBlock(f.body, 1) + "}\n";
}

// All identifiers are compiler-owned. User input reaches Rust only through
// validated, typed operations and numeric/boolean literals, never raw syntax.
export function emitRustProgram(kernel: Kernel): string {
  const entry = kernel.entry;
  const count = entry.parameters.length;
  const args = entry.parameters.map((_, i) => "read_number(&args[" + i + "])").join(", ");
  return [
    "#![forbid(unsafe_code)]",
    "#![allow(unused_mut, unused_parens, unused_variables, dead_code)]",
    "",
    ...kernel.functions.map(emitFunction),
    "fn read_number(s: &str) -> f64 {",
    "    match s.parse::<f64>() {",
    "        Ok(n) if n.is_finite() => n,",
    '        _ => { eprintln!("Nodeon native: expected a finite number, got {s:?}"); std::process::exit(2); }',
    "    }",
    "}",
    "",
    "fn main() {",
    "    let args: Vec<_> = std::env::args_os().skip(1).collect();",
    "    if args.len() != " + count + " {",
    '        eprintln!("Nodeon native: expected ' + count + ' numeric arguments");',
    "        std::process::exit(2);",
    "    }",
    // args_os also handles non-Unicode shell arguments without a panic.
    '    let args: Vec<_> = args.iter().map(|arg| arg.to_string_lossy()).collect();',
    "    let out = " + fn(entry.id) + "(" + args + ");",
    // Round-trippable f64, including -0. Debug uses a compact exponent where
    // appropriate; formats non-finite *results* without pretending they're input.
    '    if out == f64::INFINITY { println!("Infinity"); }',
    '    else if out == f64::NEG_INFINITY { println!("-Infinity"); }',
    '    else { println!("{out:?}"); }',
    "}",
    "",
  ].join("\n");
}
