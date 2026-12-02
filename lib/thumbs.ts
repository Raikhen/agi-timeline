// Site-hosted thumbnails. The 250px rendition of each event picture is kept
// in public/event-thumbs/ (see scripts/sync-thumbs.ts) so the map's first
// screen — a few hundred portraits at once — doesn't depend on the image
// bucket, which rejects part of a burst that size. Imported statically: no
// filesystem reads at request time.

import type { EventImage } from "./types";
import manifest from "@/data/event-thumbs.json";

const HASHES = manifest as Record<string, string>;
const BUCKET_FILE = /\/storage\/v1\/object\/public\/event-images\/([^/]+\.webp)$/;

/** Adds `thumb` when a local copy of the picture's thumbnail ships with the site. */
export function withLocalThumb(image: EventImage): EventImage {
  const file = image.url.match(BUCKET_FILE)?.[1];
  const hash = file && HASHES[file];
  // The hash versions the URL, which is what lets it be cached as immutable.
  return hash ? { ...image, thumb: `/event-thumbs/${file}?v=${hash}` } : image;
}
