#!/usr/bin/env node
// Prints where the container images of a release go, as settings of deploy/compose.app.yaml. Used by
// .github/workflows/release.yml.
//
//   node scripts/image-names.mjs v0.2.0 niyasnext          # the version
//   node scripts/image-names.mjs v0.2.0 niyasnext arm64    # one platform of it
const [tag = '', owner = '', arch = ''] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag) || !/^[\w-]+$/.test(owner) || !/^(amd64|arm64)?$/.test(arch)) {
  console.error('Usage: node scripts/image-names.mjs v0.2.0 <owner> [amd64|arm64]');
  process.exit(1);
}
// The registry accepts only lowercase names.
console.log(`DEPLOY_IMAGE_PREFIX=ghcr.io/${owner.toLowerCase()}/open-fieldwork`);
console.log(`DEPLOY_IMAGE_TAG=${tag.slice(1)}${arch && `-${arch}`}`);
