/**
 * `pnpm catalog:ls-butterdb`: list what is stored in the shared ButterDB bucket (name, size, public link).
 * Uses the same ~/.swarmplay/butterdb.json as catalog:push-butterdb. Read-only.
 */
import { S3Client } from '@swarmplay/core';
import { loadButterConfig } from './push-butterdb';

async function main(): Promise<void> {
  const b = loadButterConfig();
  const s3 = new S3Client({
    endpoint: b.endpoint,
    region: b.region,
    accessKeyId: b.accessKeyId,
    secretAccessKey: b.secretAccessKey,
  });
  const objects = await s3.listObjects(b.bucket);
  if (objects.length === 0) console.log(`bucket "${b.bucket}" is empty`);
  for (const o of objects)
    console.log(`${String(o.size).padStart(10)}  ${b.publicUrl}/${b.bucket}/${o.key}`);
  const total = objects.reduce((n, o) => n + o.size, 0);
  console.log(
    `\n${objects.length} objects, ${(total / 1024 / 1024).toFixed(2)} MiB in "${b.bucket}"`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
