| Strategy | Plays | Start p50 | Start p95 | No source | Requests/play | Served by mac | Served by friend | Served by site |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed order, one at a time (before 0038) | 18000 | 552 ms | 4328 ms | 0.01% | 1.35 | 68.0% | 28.9% | 3.1% |
| ranked, hedge 100 ms | 18000 | 122 ms | 248 ms | 0.01% | 1.69 | 0.8% | 2.6% | 96.6% |
| ranked, hedge 300 ms (default) | 18000 | 123 ms | 256 ms | 0.02% | 1.04 | 0.8% | 2.2% | 96.9% |
| ranked, hedge 600 ms | 18000 | 123 ms | 274 ms | 0.01% | 1.02 | 2.0% | 2.8% | 95.2% |
| ranked, hedge 300 ms, penalty 1000 | 18000 | 123 ms | 258 ms | 0.01% | 1.04 | 0.9% | 2.5% | 96.7% |
| ranked, hedge 300 ms, penalty 6000 | 18000 | 123 ms | 255 ms | 0.01% | 1.03 | 0.8% | 2.2% | 96.9% |
