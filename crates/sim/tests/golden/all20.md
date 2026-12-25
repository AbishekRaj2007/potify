| Scenario | Nodes | Plays | Peer offload | Availability | Availability (target met) | TTFA p50 | TTFA p95 | Cache hit | Stalls | Failed | Web seed GB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold-start | 1 | 187 | 0.0% | 100.00% | n/a | 24 ms | 39 ms | 99.5% | 0 | 0 | 0.0 |
| growing-swarm | 20 | 82 | 72.7% | 100.00% | n/a | 26 ms | 556 ms | 73.2% | 0 | 0 | 0.0 |
| uploader-leaves | 20 | 1242 | 100.0% | 94.10% | 92.13% | 27 ms | 868 ms | 91.0% | 0 | 3 | 0.0 |
| popular-burst | 20 | 196 | 98.2% | 100.00% | n/a | 176 ms | 559 ms | 43.9% | 0 | 0 | 0.0 |
| cache-pressure | 20 | 2464 | 54.4% | 100.00% | n/a | 227 ms | 563 ms | 39.5% | 0 | 0 | 2.7 |
