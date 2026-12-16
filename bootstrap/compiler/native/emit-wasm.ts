import { encodeF64, encodeU32, encodeWasmModule, OP } from "../ir/wasm-binary";
import type { WasmFunc, WasmValType } from "../ir/wasm-binary";
import type { Instruction, Kernel, KernelFunction, Scalar, Value } from "./kernel";

const emptyBlock = 0x40;
const boolBlock = 0x7f; // i32 result
const wasmType = (type: Scalar): WasmValType => type === "number" ? "f64" : "i32";
const operators = {
  "+": OP.f64_add, "-": OP.f64_sub, "*": OP.f64_mul, "/": OP.f64_div,
  "<": OP.f64_lt, "<=": OP.f64_le, ">": OP.f64_gt, ">=": OP.f64_ge,
  "==": OP.f64_eq, "!=": OP.f64_ne,
} as const;

// Reuse the binary encoder, but do not feed a checked f64 into the dynamic
// backend's i32/address inference. The scalar core needs no linear memory.
export function emitKernelWasm(kernel: Kernel): Uint8Array {
  return encodeWasmModule({
    functions: kernel.functions.map(emitFunction),
    exports: [{ name: "main", funcIndex: kernel.entry.id }],
    memoryless: true,
  });
}

function emitFunction(f: KernelFunction): WasmFunc {
  const body: number[] = [];
  const locals: WasmValType[] = [];

  function indexOp(op: number, index: number) {
    body.push(op);
    encodeU32(body, index);
  }

  function value(v: Value): void {
    switch (v.kind) {
      case "literal":
        if (typeof v.value === "number") {
          body.push(OP.f64_const);
          encodeF64(body, v.value);
        } else {
          body.push(OP.i32_const, v.value ? 1 : 0);
        }
        break;
      case "local":
        indexOp(OP.local_get, v.slot.id);
        break;
      case "unary":
        value(v.arg);
        body.push(v.op === "-" ? OP.f64_neg : OP.i32_eqz);
        break;
      case "call":
        for (const arg of v.args) value(arg);
        indexOp(OP.call, v.fn);
        break;
      case "binary":
        value(v.left);
        if (v.op === "&&" || v.op === "||") {
          // A boolean has a typed i32 result, but we must not eagerly
          // evaluate the other operand (it may call a function or diverge).
          body.push(OP.if, boolBlock);
          if (v.op === "&&") {
            value(v.right);
            body.push(OP.else, OP.i32_const, 0);
          } else {
            body.push(OP.i32_const, 1, OP.else);
            value(v.right);
          }
          body.push(OP.end);
          break;
        }
        value(v.right);
        if ((v.op === "==" || v.op === "!=") && v.left.type === "boolean") {
          body.push(v.op === "==" ? OP.i32_eq : OP.i32_ne);
        } else {
          body.push(operators[v.op]);
        }
        break;
    }
  }

  function block(code: Instruction[]): void {
    for (const instruction of code) {
      switch (instruction.kind) {
        case "bind":
        case "set":
          if (instruction.kind === "bind") {
            locals[instruction.slot.id - f.parameters.length] = wasmType(instruction.slot.type);
          }
          value(instruction.value);
          indexOp(OP.local_set, instruction.slot.id);
          break;
        case "return":
          value(instruction.value);
          body.push(OP.return);
          break;
        case "if":
          value(instruction.test);
          body.push(OP.if, emptyBlock);
          block(instruction.then);
          if (instruction.else.length) {
            body.push(OP.else);
            block(instruction.else);
          }
          body.push(OP.end);
          break;
        case "while":
          body.push(OP.block, emptyBlock, OP.loop, emptyBlock);
          value(instruction.test);
          body.push(OP.i32_eqz, OP.br_if, 1); // break out of the outer block
          block(instruction.body);
          body.push(OP.br, 0, OP.end, OP.end); // continue at the loop header
          break;
      }
    }
  }

  block(f.body);
  // The checker proves all paths return. Wasm's validator does not infer a
  // function result from an empty-typed if with returning arms.
  body.push(OP.unreachable);
  return {
    name: "kernel_" + f.id,
    type: { params: f.parameters.map(p => wasmType(p.type)), results: [wasmType(f.result)] },
    locals,
    body,
  };
}
