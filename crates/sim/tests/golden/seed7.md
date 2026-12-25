| Scenario | Nodes | Plays | Peer offload | Availability | Availability (target met) | TTFA p50 | TTFA p95 | Cache hit | Stalls | Failed | Web seed GB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold-start | 1 | 169 | 0.0% | 100.00% | n/a | 26 ms | 39 ms | 98.8% | 0 | 0 | 0.0 |
| growing-swarm | 12 | 70 | 81.0% | 100.00% | n/a | 32 ms | 489 ms | 70.0% | 0 | 0 | 0.0 |
| uploader-leaves | 12 | 717 | 100.0% | 100.00% | 100.00% | 26 ms | 861 ms | 92.1% | 0 | 0 | 0.0 |
| popular-burst | 12 | 129 | 98.0% | 100.00% | n/a | 33 ms | 530 ms | 60.5% | 0 | 0 | 0.0 |
| cache-pressure | 12 | 1460 | 43.1% | 100.00% | n/a | 219 ms | 564 ms | 40.9% | 0 | 0 | 1.9 |
