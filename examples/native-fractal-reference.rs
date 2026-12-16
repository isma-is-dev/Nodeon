// Independent, optimized Rust comparison for the same escape-time checksum.
// Pixel and step counters are integers; floating-point operations are in the
// same order as native-fractal.no. No fast-math, FMA, parallelism or I/O in the loop.
#![forbid(unsafe_code)]

fn escape_steps(cr: f64, ci: f64) -> u64 {
    let (mut x, mut y) = (0.0, 0.0);
    for step in 0..80 {
        if x * x + y * y > 4.0 {
            return step;
        }
        let next = x * x - y * y + cr;
        y = 2.0 * x * y + ci;
        x = next;
    }
    80
}

fn checksum(side: u32, shift: f64) -> u64 {
    let size = f64::from(side);
    let mut total = 0;
    for row in 0..side {
        let ci = 2.0 * f64::from(row) / size - 1.0;
        for col in 0..side {
            let cr = 3.0 * f64::from(col) / size - 2.0 + shift;
            total += escape_steps(cr, ci);
        }
    }
    total
}

fn main() {
    let mut args = std::env::args().skip(1);
    let side = args.next().expect("view width").parse::<u32>().expect("u32 width");
    let shift = args.next().expect("real axis shift").parse::<f64>().expect("f64 shift");
    assert!(args.next().is_none() && shift.is_finite());
    println!("{}", checksum(side, shift));
}
