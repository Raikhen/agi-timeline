/**
 * Copies the 250px rendition of every event picture out of the `event-images`
 * bucket into public/event-thumbs/, so the map's first screen is served by
 * the site itself. (The bucket turns away part of a burst of a few hundred
 * uncached requests with HTTP 429, which left portraits broken.)
 *
 * Usage (bun auto-loads .env.local):
 *   bun run scripts/sync-thumbs.ts            # fetch what's missing
 *   bun run scripts/sync-thumbs.ts --force    # re-fetch everything (a picture was replaced)
 *   bun run scripts/sync-thumbs.ts --check    # no network: exit 1 if anything is missing
 *
 * Pictures come from the lab manifests (data/lab/event-images*.json) and from
 * events in the database that carry an image. Writes data/event-thumbs.json:
 * bucket file name -> content hash, which the site uses both to know a local
 * copy exists and to version its URL. Run it whenever pictures are added or
 * replaced, and commit the result.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAllEvents } from "../lib/events";
import { LAB_IMAGES } from "../lib/lab-images";

const FORCE = process.argv.includes("--force");
const CHECK = process.argv.includes("--check");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "public", "event-thumbs");
const MANIFEST = path.join(ROOT, "data", "event-thumbs.json");
const BUCKET_FILE = /\/storage\/v1\/object\/public\/event-images\/([^/]+)\.webp$/;
const PARALLEL = 4; // well under what the bucket tolerates
const RETRY_MS = [1000, 3000, 8000];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchThumb(url: string): Promise<Buffer> {
  for (let n = 0; ; n++) {
    const res = await fetch(url);
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && type.startsWith("image/"))
      return Buffer.from(await res.arrayBuffer());
    if (n >= RETRY_MS.length)
      throw new Error(`${res.status} ${type || "no content-type"}`);
    await sleep(RETRY_MS[n]);
  }
}

async function main(): Promise<number> {
  // name (bucket file, no extension) -> full-size URL
  const pictures = new Map<string, string>();
  const skipped: string[] = [];
  const add = (url: string) => {
    const name = url.match(BUCKET_FILE)?.[1];
    if (name && !name.endsWith("-250")) pictures.set(name, url);
    else skipped.push(url);
  };
  Object.values(LAB_IMAGES).forEach((im) => add(im.url));
  for (const ev of await getAllEvents()) if (ev.image) add(ev.image.url);

  await mkdir(OUT_DIR, { recursive: true });
  const have = new Set(await readdir(OUT_DIR));
  const names = [...pictures.keys()].sort();
  const todo = names.filter((n) => FORCE || !have.has(`${n}.webp`));

  if (CHECK) {
    let manifest: Record<string, string> = {};
    try {
      manifest = JSON.parse(await readFile(MANIFEST, "utf8"));
    } catch {
      /* no manifest yet */
    }
    const missing = names.filter(
      (n) => !have.has(`${n}.webp`) || !manifest[`${n}.webp`],
    );
    console.log(`${names.length} pictures, ${missing.length} without a local thumbnail`);
    missing.forEach((n) => console.log(`  missing: ${n}`));
    return missing.length ? 1 : 0;
  }

  const failed: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (next < todo.length) {
        const name = todo[next++];
        const src = pictures.get(name)!.replace(/\.webp$/, "-250.webp");
        try {
          await writeFile(path.join(OUT_DIR, `${name}.webp`), await fetchThumb(src));
        } catch (err) {
          failed.push(`${name}: ${(err as Error).message}`);
        }
      }
    }),
  );

  // Manifest covers every picture that has a file on disk, fetched now or before.
  const onDisk = new Set(await readdir(OUT_DIR));
  const manifest: Record<string, string> = {};
  for (const name of names) {
    const file = `${name}.webp`;
    if (!onDisk.has(file)) continue;
    const bytes = await readFile(path.join(OUT_DIR, file));
    manifest[file] = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  }
  await writeFile(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");

  const stale = [...onDisk].filter((f) => !pictures.has(f.replace(/\.webp$/, "")));
  console.log(
    `${names.length} pictures: ${todo.length - failed.length} fetched, ` +
      `${names.length - todo.length} already present, ${failed.length} failed`,
  );
  failed.forEach((f) => console.log(`  failed: ${f}`));
  skipped.forEach((u) => console.log(`  not in the bucket, left as is: ${u}`));
  stale.forEach((f) => console.log(`  no longer used (delete by hand): public/event-thumbs/${f}`));
  return failed.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
