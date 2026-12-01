// Lab: crop review. Every candidate picture as the site crops it — the round
// marker, the panel's tall-picture window and its wide banner — beside the
// whole picture, so bad focus points are easy to spot.

import { promises as fs } from "node:fs";
import path from "node:path";
import type { EventImage } from "@/lib/types";
import { thumbUrl } from "../../map/lib";

const PER = 18;

export default async function CropsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const dir = path.join(process.cwd(), "data", "lab");
  const all: Record<string, EventImage> = {};
  for (const name of (await fs.readdir(dir))
    .filter((n) => /^event-images.*\.json$/.test(n))
    .sort())
    Object.assign(all, JSON.parse(await fs.readFile(path.join(dir, name), "utf8")));
  const only = typeof sp.only === "string" ? new Set(sp.only.split(",")) : null;
  const slugs = Object.keys(all)
    .sort()
    .filter((s) => !only || only.has(s));
  const page = Math.max(1, parseInt(String(sp.p ?? "1"), 10) || 1);
  const pages = Math.ceil(slugs.length / PER);
  const shown = slugs.slice((page - 1) * PER, page * PER);
  const box = { background: "#ddd", flex: "none", objectFit: "cover" } as const;
  return (
    <main style={{ padding: 8, fontFamily: "ui-monospace, monospace", fontSize: 11, background: "#fff", color: "#000", minHeight: "100vh" }}>
      <div style={{ marginBottom: 4 }}>
        crops · page {page}/{pages} · {slugs.length} pictures ·{" "}
        {page > 1 && <a href={`?p=${page - 1}`}>prev</a>}{" "}
        {page < pages && <a href={`?p=${page + 1}`}>next</a>} · whole | marker | tall window | wide banner
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px 14px" }}>
        {shown.map((slug, i) => {
          const im = all[slug];
          const src = thumbUrl(im.url, 250);
          const pos = im.focus ?? "50% 25%";
          return (
            <div key={slug}>
              <div style={{ whiteSpace: "nowrap", overflow: "hidden" }}>
                <b>#{(page - 1) * PER + i + 1}</b> {slug.slice(0, 44)} · {pos} · {im.kind}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                {/* eslint-disable @next/next/no-img-element */}
                <img src={src} alt="" style={{ ...box, width: 84, height: 84, objectFit: "contain" }} />
                <img
                  src={src}
                  alt=""
                  style={{
                    ...box,
                    width: 84,
                    height: 84,
                    borderRadius: "50%",
                    objectPosition: pos,
                    ...(im.kind === "logo"
                      ? { objectFit: "contain", padding: 13, background: "#fff", border: "1px solid #999" }
                      : {}),
                  }}
                />
                <img src={src} alt="" style={{ ...box, width: 117, height: 84, objectPosition: pos }} />
                <img src={src} alt="" style={{ ...box, width: 150, height: 56, objectPosition: pos }} />
              </div>
            </div>
          );
        })}
      </div>
    </main>
  );
}
