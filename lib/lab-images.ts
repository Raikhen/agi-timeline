// Pictures proposed for events that don't have one in the database yet, kept
// in the repo while they're under review. Imported statically so they ship
// with the build (no filesystem reads at request time). Later files win.

import type { EventImage } from "./types";
import a from "@/data/lab/event-images.json";
import b from "@/data/lab/event-images-b.json";
import c from "@/data/lab/event-images-c.json";
import d from "@/data/lab/event-images-d.json";
import e from "@/data/lab/event-images-e.json";

export const LAB_IMAGES: Record<string, EventImage> = {
  ...a,
  ...b,
  ...c,
  ...d,
  ...e,
} as Record<string, EventImage>;
