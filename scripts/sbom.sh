#!/bin/sh
# Software bill of materials (CycloneDX) for the source and both images, in sbom/. Needs npm and Docker.
set -eu
cd "$(dirname "$0")/.."
mkdir -p sbom
# npm takes the name from the folder; use the name of the product instead.
npm sbom --package-lock-only --omit=dev --sbom-format cyclonedx | node -e '
  const bom = JSON.parse(require("fs").readFileSync(0, "utf8")), c = bom.metadata.component, { name, version } = require("./package.json"), old = c["bom-ref"];
  Object.assign(c, { name, version, "bom-ref": `${name}@${version}`, purl: `pkg:npm/${name}@${version}` });
  for (const d of bom.dependencies) if (d.ref === old) d.ref = c["bom-ref"];
  console.log(JSON.stringify(bom, null, 2));' > sbom/source.cdx.json
for part in api web; do
  docker build -q -f "Dockerfile.$part" -t "mail2go-$part" . > /dev/null
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock:ro ghcr.io/anchore/syft:v1.58.0 -q "docker:mail2go-$part" -o cyclonedx-json > "sbom/image-$part.cdx.json"
done
ls -l sbom
