#!/bin/sh
# Exercise a local staging proxy and two independent versions without touching the live web service.
set -eu
base_image=${1:-antarctic-atlas:web}
scratch=$(mktemp -d)
name=atlas-rehearsal-$$
network=$name
next_image=$name:next
previous=$name-a
next=$name-b
proxy=$name-proxy
cleanup() {
  docker rm -f "$proxy" "$next" "$previous" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  docker image rm "$next_image" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT HUP INT TERM
mkdir -p "$scratch/checkout/previous/retained" test-results
# The second build uses a source checkout without generated files, modules or test output.
tar --exclude=.git --exclude=.env --exclude=.env.local --exclude=node_modules --exclude=.astro --exclude=dist --exclude=work --exclude=artifacts --exclude=test-results --exclude=previous --exclude=public/data -cf - . | tar -xf - -C "$scratch/checkout"
docker network create "$network" >/dev/null
docker run -d --name "$previous" --network "$network" --network-alias old "$base_image" >/dev/null
docker cp "$previous:/srv/atlas/." "$scratch/checkout/previous/retained/"
docker run --rm -v "$scratch/checkout:/checkout" -w /checkout node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 node --input-type=module -e '
import fs from "node:fs";
const path = "data/catalog.json";
const data = JSON.parse(fs.readFileSync(path));
data.release_id += "-rehearsal";
fs.writeFileSync(path, JSON.stringify(data,null,2));
'
docker build --target web --tag "$next_image" "$scratch/checkout" >"$scratch/build.log" 2>&1 || { cat "$scratch/build.log"; exit 1; }
docker run -d --name "$next" --network "$network" --network-alias new "$next_image" >/dev/null

# Reload only the isolated proxy. Its internal HTTP endpoint stays the same for all three probes.
switch() {
  printf ':8080 {\n reverse_proxy %s:8080\n}\n' "$1" >"$scratch/Caddyfile"
  if [ "$2" = first ]; then
    docker run -d --name "$proxy" --network "$network" --network-alias atlas -v "$scratch:/rehearsal:ro" caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d caddy run --config /rehearsal/Caddyfile --adapter caddyfile >/dev/null
  else
    docker exec "$proxy" caddy reload --config /rehearsal/Caddyfile --adapter caddyfile >/dev/null
  fi
}
probe() {
  docker run --rm --network "$network" --mount "type=bind,src=$scratch/checkout/previous/retained/data/manifest.json,dst=/previous.json,readonly" node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 node --input-type=module -e '
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const before=JSON.parse(readFileSync("/previous.json"));
const stage=process.argv[1], expected=before.release_id + (stage === "next" ? "-rehearsal" : "");
const base="http://atlas:8080";
const html=await(await fetch(base+"/")).text();
assert.ok(html.includes(expected));
for(const route of ["/stations/vostok/","/stations/amundsen-scott/","/datasets/"]) assert.equal((await fetch(base+route)).status,200);
assert.equal((await fetch(base+"/404-rehearsal")).status,404);
const manifest=await(await fetch(base+"/data/manifest.json")).json();
assert.equal(manifest.release_id,expected);
for(const version of (stage === "next" ? [manifest,before] : [manifest])) {
  for(const item of Object.values(version.files)) {
    const file=await fetch(new URL(item.path,base+"/data/manifest.json"));
    assert.equal(file.status,200,item.path);
    assert.equal(createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex"),item.sha256,item.path);
  }
}
console.log(stage,manifest.release_id,Object.keys(manifest.files).length,"файлов проверены по HTTP");
' "$1" >>"$scratch/verified"
}
switch old first
probe initial
switch new reload
probe next
switch old reload
probe rollback
cp "$scratch/verified" test-results/rollback.txt
cat test-results/rollback.txt
