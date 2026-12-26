| Strategy | Plays | Instant starts | Start p50 | Start p95 | Warm-ups/play | Guesses | Guess right | Wasted per 100 plays |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| no warm-up | 14478 | 52.5% | 78 ms | 2254 ms | 0.00 | 0 | n/a | 0.0 MB |
| queue only (before 0040) | 14478 | 67.7% | 78 ms | 2018 ms | 0.17 | 0 | n/a | 4.7 MB |
| queue + guess, loose (p 0.25, w 1) | 14478 | 71.7% | 78 ms | 1923 ms | 0.30 | 1809 | 39.6% | 21.6 MB |
| queue + guess, p 0.4, w 1.5 | 14478 | 71.1% | 78 ms | 1943 ms | 0.28 | 1515 | 39.6% | 18.8 MB |
| queue + guess, default (p 0.5, w 2) | 14478 | 69.8% | 78 ms | 1971 ms | 0.23 | 827 | 44.7% | 11.8 MB |
| queue + guess, strict (p 0.6, w 3) | 14478 | 68.7% | 78 ms | 1991 ms | 0.20 | 341 | 50.1% | 7.4 MB |
