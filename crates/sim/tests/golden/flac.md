| Scenario | Nodes | Plays | Peer offload | Availability | Availability (target met) | TTFA p50 | TTFA p95 | Cache hit | Stalls | Failed | Web seed GB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold-start | 1 | 187 | 0.0% | 100.00% | n/a | 32 ms | 540 ms | 66.8% | 0 | 0 | 1.8 |
| growing-swarm | 100 | 483 | 60.9% | 100.00% | n/a | 261 ms | 568 ms | 33.1% | 0 | 0 | 3.7 |
| uploader-leaves | 100 | 6012 | 100.0% | 97.67% | 99.80% | 31 ms | 1329 ms | 68.9% | 0 | 11 | 0.0 |
| popular-burst | 100 | 956 | 99.4% | 100.00% | n/a | 256 ms | 566 ms | 31.0% | 0 | 0 | 0.1 |
| cache-pressure | 100 | 12150 | 0.0% | 100.00% | n/a | 377 ms | 577 ms | 0.0% | 0 | 0 | 356.0 |
