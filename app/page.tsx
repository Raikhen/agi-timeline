// "The Map" — a zoomable, pannable chart of AI history on a single axis.
// Server component: fetches all events and initial filter state from the URL,
// then hands off to the client-side instrument.

import type { Metadata } from "next";
import { IBM_Plex_Mono, Instrument_Sans } from "next/font/google";
import { getAllEvents } from "@/lib/events";
import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";
import { CATEGORIES, type Category } from "@/lib/types";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { EventImage } from "@/lib/types";
import TheMap from "./map/TheMap";
import { LAB_LAYERS, type LabLayer } from "./map/lib";
import type { ScaleMode } from "./map/lib";
import "./map/map.css";

const ui = Instrument_Sans({
  subsets: ["latin"],
  variable: "--tm-font-ui",
});
const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--tm-font-mono",
});

export const metadata: Metadata = {
  title: SITE_NAME,
  description: SITE_DESCRIPTION,
};

/**
 * Lab: pictures proposed for events that don't have one yet, kept in the repo
 * (data/lab/event-images.json) rather than the database while they're under
 * review. An event's own image always wins.
 */
async function readLabImages(): Promise<Record<string, EventImage>> {
  try {
    const raw = await fs.readFile(
      path.join(process.cwd(), "data", "lab", "event-images.json"),
      "utf8",
    );
    return JSON.parse(raw) as Record<string, EventImage>;
  } catch {
    return {};
  }
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [dbEvents, sp, labImages] = await Promise.all([
    getAllEvents(),
    searchParams,
    readLabImages(),
  ]);
  const events = dbEvents.map((ev) =>
    !ev.image && labImages[ev.slug] ? { ...ev, image: labImages[ev.slug] } : ev,
  );

  // An absent `cats` param means "all"; a present one (even empty, i.e. all
  // categories cleared) is honored as-is.
  const rawCats = typeof sp.cats === "string" ? sp.cats : null;
  const initialCats: Category[] =
    rawCats === null
      ? [...CATEGORIES]
      : rawCats
          .split(",")
          .filter((c): c is Category =>
            (CATEGORIES as readonly string[]).includes(c),
          );

  const rawMin = typeof sp.min === "string" ? parseInt(sp.min, 10) : NaN;
  const initialMin =
    Number.isFinite(rawMin) && rawMin >= 1 && rawMin <= 5 ? rawMin : 1;

  const initialScale: ScaleMode = sp.scale === "linear" ? "linear" : "log";

  const initialLab: LabLayer[] =
    typeof sp.lab === "string"
      ? LAB_LAYERS.filter((l) => (sp.lab as string).split(",").includes(l))
      : [];

  return (
    <div className={`${ui.variable} ${mono.variable}`}>
      <TheMap
        events={events}
        initialCats={initialCats}
        initialMin={initialMin}
        initialScale={initialScale}
        initialLab={initialLab}
      />
    </div>
  );
}
