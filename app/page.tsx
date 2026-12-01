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
import { parseLab } from "./map/lib";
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
  const dir = path.join(process.cwd(), "data", "lab");
  const out: Record<string, EventImage> = {};
  try {
    const names = (await fs.readdir(dir))
      .filter((n) => /^event-images.*\.json$/.test(n))
      .sort();
    for (const name of names) {
      try {
        Object.assign(out, JSON.parse(await fs.readFile(path.join(dir, name), "utf8")));
      } catch {
        // mid-write or malformed — skip this file
      }
    }
  } catch {
    // no lab directory
  }
  return out;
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

  const initialLab = parseLab(sp);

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
