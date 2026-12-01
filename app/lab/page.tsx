// Lab index — every experimental version of the map as a link.

import type { Metadata } from "next";
import Link from "next/link";
import { LAB_PRESETS, labQuery } from "../map/lib";

export const metadata: Metadata = { title: "Lab — AGI Trajectory" };

export default function LabPage() {
  return (
    <main
      style={{
        maxWidth: 720,
        margin: "0 auto",
        padding: "56px 24px 80px",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
        lineHeight: 1.5,
      }}
    >
      <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>
        AGI Trajectory — lab
      </h1>
      <p style={{ opacity: 0.7, margin: "6px 0 32px", fontSize: 14 }}>
        Visual experiments on the map. Each version is only a set of URL
        parameters, so any combination is a link; the bar under the map&apos;s
        controls switches between them live.
      </p>
      <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {LAB_PRESETS.map((p) => {
          const qs = new URLSearchParams(labQuery(p.cfg)).toString();
          const href = qs ? `/?${qs}` : "/";
          return (
            <li
              key={p.id}
              style={{
                display: "grid",
                gridTemplateColumns: "28px 1fr",
                gap: 12,
                padding: "16px 0",
                borderTop: "1px solid color-mix(in oklch, currentColor 15%, transparent)",
              }}
            >
              <span style={{ fontFamily: "ui-monospace, monospace", opacity: 0.6 }}>
                {p.id}
              </span>
              <div>
                <Link href={href} style={{ fontWeight: 600, textDecoration: "underline" }}>
                  {p.name}
                </Link>
                <p style={{ margin: "2px 0 4px", fontSize: 14, opacity: 0.8 }}>
                  {p.blurb}
                </p>
                <code style={{ fontSize: 12, opacity: 0.55 }}>{href}</code>
              </div>
            </li>
          );
        })}
      </ol>
    </main>
  );
}
