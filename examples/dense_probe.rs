//! Standalone lower-bound scan cost. Does not include provider, I/O, revision
//! checks, filtering or graph construction. Never opens Linklink data.
use std::hint::black_box;
use std::time::Instant;
fn main() {
    for dims in [384, 1536] {
        let mut seed = 123u64;
        let rows = (0..10000 * dims)
            .map(|_| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                ((seed >> 32) as u32 as f32 / u32::MAX as f32) - 0.5
            })
            .collect::<Vec<_>>();
        let mut times = vec![];
        for i in 0..101 {
            let q = black_box(&rows[i * dims..(i + 1) * dims]);
            let start = Instant::now();
            let mut scores = rows
                .chunks_exact(dims)
                .map(|v| {
                    v.iter()
                        .zip(q)
                        .map(|(&a, &b)| f64::from(a) * f64::from(b))
                        .sum::<f64>()
                })
                .collect::<Vec<_>>();
            scores.select_nth_unstable_by(64, |a, b| b.total_cmp(a));
            black_box(&scores[..64]);
            times.push(start.elapsed().as_micros());
        }
        let first = times.remove(0);
        times.sort_unstable();
        println!("dims={dims} n=10000 k=64 samples=100 us first={first} p50={} p95={} p99={} raw_bytes={}",times[49],times[94],times[98],rows.len()*4);
    }
}
