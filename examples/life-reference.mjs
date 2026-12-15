/** The same computation, written by hand in JavaScript. */
export function reference(ticks) {
  const rows = 8, cols = 8;
  let cells = new Array(rows * cols).fill(0);
  cells[1 * cols + 2] = 1;
  cells[2 * cols + 3] = 1;
  cells[3 * cols + 1] = 1;
  cells[3 * cols + 2] = 1;
  cells[3 * cols + 3] = 1;
  let total = 0;
  for (let t = 0; t <= ticks - 1; t++) {
    const next = new Array(rows * cols).fill(0);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let n = 0;
        if (r > 0) n += cells[(r - 1) * cols + c];
        if (r + 1 < rows) n += cells[(r + 1) * cols + c];
        if (c > 0) n += cells[r * cols + c - 1];
        if (c + 1 < cols) n += cells[r * cols + c + 1];
        next[r * cols + c] = (cells[r * cols + c] === 1 ? n === 2 || n === 3 : n === 3) ? 1 : 0;
      }
    }
    cells = next;
    total += cells.reduce((a, b) => a + b, 0);
  }
  return total;
}
