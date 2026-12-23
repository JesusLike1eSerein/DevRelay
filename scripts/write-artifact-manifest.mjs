import fs from 'node:fs/promises';
import path from 'node:path';

try {
  const commitSha = process.env.CI_COMMIT_SHA;
  const reference = process.env.DEVRELAY_IMAGE_REFERENCE;
  const digest = process.env.DEVRELAY_IMAGE_DIGEST;
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(commitSha ?? '')) throw new Error('Set CI_COMMIT_SHA to the full built commit SHA.');
  if (!reference || /\s/.test(reference)) throw new Error('Set DEVRELAY_IMAGE_REFERENCE to the built image repository.');
  if (!/^sha256:[a-f0-9]{64}$/i.test(digest ?? '')) throw new Error('Set DEVRELAY_IMAGE_DIGEST to the actual registry digest, not a mutable image tag.');
  const documents = process.env.DEVRELAY_DOCUMENTS_JSON ? JSON.parse(process.env.DEVRELAY_DOCUMENTS_JSON) : [];
  if (!Array.isArray(documents)) throw new Error('DEVRELAY_DOCUMENTS_JSON must be a JSON array.');
  const manifest = { schemaVersion: 1, commitSha, images: [{ reference, digest }], documents };
  await fs.writeFile(path.resolve('devrelay-artifacts.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log('Wrote devrelay-artifacts.json for the exact built SHA.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
