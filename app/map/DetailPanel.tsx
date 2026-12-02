"use client";

/**
 * Detail panel — docked slide-over with the full record for one event.
 * Leads with the human voices: contemporary reactions (official X/Substack
 * embeds where possible, attributed quote cards otherwise) come before the
 * source list.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { TimelineEvent } from "@/lib/types";
import {
  CAT_LABEL,
  IMP_LABEL,
  SOURCE_TYPE_LABEL,
  fmtEventDate,
} from "./lib";
import Reaction, { LinkCard, useLinkPreview } from "./ReactionEmbed";

interface Props {
  ev: TimelineEvent | null;
  index: number;
  total: number;
  onClose: () => void;
  onStep: (dir: -1 | 1) => void;
}

const PANEL_W_KEY = "tm-panel-w2"; // v2: new, wider default
const PANEL_MIN_W = 320;

function clampPanelWidth(w: number) {
  return Math.round(
    Math.min(Math.max(w, PANEL_MIN_W), Math.min(1000, window.innerWidth * 0.92)),
  );
}

/**
 * For events with no picture of their own: the primary source as a link
 * card, carrying whatever preview image its publisher set. Renders nothing
 * unless the source has an image — the plain source list covers the rest.
 */
function PrimarySourceCard({ url }: { url: string }) {
  const p = useLinkPreview(url);
  if (!p || !p.image) return null;
  return (
    <div className="tm-source-card">
      <LinkCard p={{ ...p, description: undefined }} />
    </div>
  );
}

const DetailPanel = forwardRef<HTMLDivElement, Props>(function DetailPanel(
  { ev, index, total, onClose, onStep },
  ref,
) {
  // Keep rendering the last event during the slide-out transition.
  const lastRef = useRef<TimelineEvent | null>(null);
  if (ev) lastRef.current = ev;
  const shown = ev ?? lastRef.current;

  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ev) bodyRef.current?.scrollTo({ top: 0 });
  }, [ev]);

  // Resizable width (desktop slide-over only; the mobile bottom sheet
  // overrides width in CSS). null = default width from the stylesheet.
  // Cover pictures that are square or taller can't fill a wide banner
  // without slicing a face in half: those are shown whole over a blurred
  // copy of themselves. Keyed by URL so it resets with the event.
  const [tallCover, setTallCover] = useState<string | null>(null);
  const checkCover = (img: HTMLImageElement | null) => {
    if (!img || !img.complete || !img.naturalHeight) return;
    const url = img.dataset.url ?? "";
    const tall = img.naturalWidth / img.naturalHeight < 1.25;
    setTallCover((cur) => (tall ? url : cur === url ? null : cur));
  };
  // A cover that fails to load is dropped: the panel falls back to the
  // layout of an event without a picture (source card instead of a banner).
  const [deadCovers, setDeadCovers] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const cover =
    shown?.image && !deadCovers.has(shown.image.url) ? shown.image : null;
  const coverFailed = (url: string) =>
    setDeadCovers((prev) => (prev.has(url) ? prev : new Set(prev).add(url)));
  const [width, setWidth] = useState<number | null>(null);
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    try {
      const saved = parseInt(localStorage.getItem(PANEL_W_KEY) ?? "", 10);
      if (Number.isFinite(saved)) setWidth(clampPanelWidth(saved));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const saveWidth = (w: number | null) => {
    try {
      if (w === null) localStorage.removeItem(PANEL_W_KEY);
      else localStorage.setItem(PANEL_W_KEY, String(w));
    } catch {
      /* storage unavailable */
    }
  };

  const onResizeStart = useCallback((e: ReactPointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(true);
    document.documentElement.classList.add("tm-resizing-x");
    let w: number | null = null;
    const onMove = (me: PointerEvent) => {
      w = clampPanelWidth(window.innerWidth - me.clientX);
      setWidth(w);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setResizing(false);
      document.documentElement.classList.remove("tm-resizing-x");
      if (w !== null) saveWidth(w);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  const onResizeKey = useCallback((e: ReactKeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? 24 : e.key === "ArrowRight" ? -24 : 0;
    if (!step) return;
    e.preventDefault();
    setWidth((prev) => {
      const w = clampPanelWidth(
        (prev ?? Math.max(560, window.innerWidth * 0.46)) + step,
      );
      saveWidth(w);
      return w;
    });
  }, []);

  const resetWidth = useCallback(() => {
    setWidth(null);
    saveWidth(null);
  }, []);

  return (
    <div
      className={`tm-panel${ev ? " open" : ""}${resizing ? " resizing" : ""}`}
      style={
        width !== null
          ? ({ "--tm-panel-w": `${width}px` } as CSSProperties)
          : undefined
      }
      ref={ref}
      role="dialog"
      aria-label={shown ? shown.title : "Event details"}
      aria-hidden={!ev}
      // keep hidden panel out of the tab order
      {...(!ev ? { inert: true } : {})}
    >
      <div
        className="tm-panel-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel (double-click to reset)"
        tabIndex={ev ? 0 : -1}
        onPointerDown={onResizeStart}
        onKeyDown={onResizeKey}
        onDoubleClick={resetWidth}
      />
      {shown && (
        <>
          <div className="tm-panel-head">
            <div className="tm-panel-nav">
              <button
                aria-label="Previous event"
                disabled={index <= 0}
                onClick={() => onStep(-1)}
              >
                ‹
              </button>
              <button
                aria-label="Next event"
                disabled={index < 0 || index >= total - 1}
                onClick={() => onStep(1)}
              >
                ›
              </button>
            </div>
            <span className="tm-panel-pos">
              {index >= 0 ? `${index + 1} / ${total}` : ""}
            </span>
            <div className="tm-bar-spacer" />
            <button
              className="tm-panel-close"
              aria-label="Close details"
              onClick={onClose}
            >
              ✕
            </button>
          </div>

          <div className="tm-panel-body" ref={bodyRef}>
            <header
              className={cover ? "tm-head-cover" : undefined}
              data-kind={cover?.kind}
              data-fit={
(cover && tallCover === cover.url) || undefined
              }
            >
              {cover && (
                <span
                  className="tm-cover-blur"
                  style={{ backgroundImage: `url("${cover.url}")` }}
                  aria-hidden
                />
              )}
              {cover && (
                <img
                  className="tm-cover-img"
                  key={cover.url}
                  ref={checkCover}
                  data-url={cover.url}
                  data-kind={cover.kind}
                  onLoad={(e) => checkCover(e.currentTarget)}
                  onError={() => coverFailed(cover.url)}
                  style={{ objectPosition: cover.focus ?? undefined }}
                  src={cover.url}
                  // credit rides along in alt/tooltip instead of on-screen
                  alt={
                    cover.credit
                      ? `${cover.alt} — ${cover.credit}`
                      : cover.alt
                  }
                  title={
                    [cover.caption, cover.credit]
                      .filter(Boolean)
                      .join(" — ") || undefined
                  }
                  loading="lazy"
                />
              )}
              <div className="tm-meta-row">
              <span
                className="tm-cat-tag"
                style={{ "--c": `var(--tm-cat-${shown.category})` } as CSSProperties}
              >
                <i aria-hidden />
                {CAT_LABEL[shown.category]}
              </span>
              {shown.secondary_category && (
                <span
                  className="tm-cat-tag secondary"
                  style={
                    {
                      "--c": `var(--tm-cat-${shown.secondary_category})`,
                    } as CSSProperties
                  }
                >
                  <i aria-hidden />
                  {CAT_LABEL[shown.secondary_category]}
                </span>
              )}
              <span
                className="tm-imp-badge"
                title={`Importance ${shown.importance} of 5`}
              >
                <span className="tm-imp-pips" aria-hidden>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <i key={n} className={n <= shown.importance ? "on" : ""} />
                  ))}
                </span>
                {IMP_LABEL[shown.importance] ?? shown.importance}
              </span>
              </div>

              <div className="tm-head-text">
                <p className="tm-panel-date">{fmtEventDate(shown)}</p>
                <h2 className="tm-panel-title">{shown.title}</h2>
              </div>
            </header>

            {cover && (cover.caption || cover.credit) && (
              <p className="tm-cover-credit">
                {cover.caption}
                {cover.caption && cover.credit ? " · " : ""}
                {cover.credit &&
                  (cover.credit_url ? (
                    <a
                      href={cover.credit_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {cover.credit}
                    </a>
                  ) : (
                    cover.credit
                  ))}
              </p>
            )}

            <p className="tm-panel-summary">{shown.summary}</p>

            {!cover && shown.sources[0] && (
              <PrimarySourceCard
                key={shown.sources[0].url}
                url={shown.sources[0].url}
              />
            )}

            {shown.reactions && shown.reactions.length > 0 && (
              <>
                <p className="tm-section-cap">
                  What people said
                  {shown.reactions.length > 1 && (
                    <span className="tm-section-n">
                      {shown.reactions.length}
                    </span>
                  )}
                </p>
                <div className="tm-quotes">
                  {shown.reactions.map((r, i) => (
                    <Reaction key={`${r.url}${i}`} r={r} />
                  ))}
                </div>
              </>
            )}

            <p className="tm-section-cap">Sources</p>
            <ul className="tm-sources">
              {shown.sources.map((src, i) => (
                <li
                  key={`${src.url}${i}`}
                  className={`tm-source${i === 0 ? " primary" : ""}`}
                >
                  <a href={src.url} target="_blank" rel="noopener noreferrer">
                    <span className="tm-source-type">
                      {i === 0 ? "Primary" : SOURCE_TYPE_LABEL[src.type] ?? src.type}
                    </span>
                    <span className="tm-source-title">
                      {src.title}
                      {src.author ? ` — ${src.author}` : ""}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
});

export default DetailPanel;
