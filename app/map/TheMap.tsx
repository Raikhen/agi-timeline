"use client";

/**
 * The Map — a zoomable, pannable chart of AI history on a single axis.
 *
 * World model: time is warped onto u ∈ [0,1] (see lib.ts) in one of two
 * scale modes (reverse-log or linear). The viewport is {o, z}: world-u at
 * the left edge, and zoom factor (viewport shows 1/z of the world). Pan is a
 * single GPU transform on the world layer; zoom recomputes the
 * collision-resolved scene (markers, labels).
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  SITE_ABOUT,
  SITE_AUTHOR,
  SITE_AUTHOR_URL,
  SITE_NAME,
} from "@/lib/site";
import { CATEGORIES, type Category, type TimelineEvent } from "@/lib/types";
import {
  CAT_LABEL,
  clampView,
  dateToU,
  easeOutQuart,
  eraSpans,
  hoverVine,
  type SceneMarker,
  CAT_GLYPH,
  eventYear,
  labQuery,
  type LabConfig,
  fmtCursorDate,
  fmtEventDate,
  genTicks,
  labelTier,
  layoutScene,
  terrainLayers,
  pictureSrc,
  timeToU,
  U_PAD,
  uToTime,
  type ScaleMode,
  type View,
} from "./lib";
import Minimap from "./Minimap";
import DetailPanel from "./DetailPanel";
import { usePictureFallback } from "./pictures";

const RULER_H = 30;
const ERA_STRIP_H = 26;

/** Seconds for the playhead to cross the whole record. */
const INTRO_SECS = 5;
/** Vertical layout: left gutter that holds the year ticks. */
const V_GUTTER = 38;
/** Log/linear switch: how long the glide lasts (matches map.css). */
const MORPH_MS = 800;
/** Filter change: dots leave, the rest close ranks, new ones arrive (matches map.css). */
const SHIFT_MS = 700;
/** Arrivals and departures are spread over this long, in date order. */
const SHIFT_STAGGER_MS = 180;
/** How long the dots that stay take to reach their new places. */
const SHIFT_GLIDE: KeyframeAnimationOptions = {
  duration: 500,
  easing: "cubic-bezier(0.45, 0, 0.2, 1)",
};

/** Whether an event survives the category / importance filters. */
function passesFilter(
  ev: TimelineEvent,
  cats: readonly Category[],
  minImp: number,
): boolean {
  if (ev.importance < minImp) return false;
  if (cats.length === CATEGORIES.length) return true;
  return (
    cats.includes(ev.category) ||
    (ev.secondary_category != null && cats.includes(ev.secondary_category))
  );
}

/** Dots in flight after a filter change. */
interface FilterShift {
  /** Markers that just lost their place, kept where they were to shrink away. */
  leaving: SceneMarker[];
  /** Slugs that just arrived. */
  entering: ReadonlySet<string>;
  /** Per-slug start delay (ms) for either. */
  delay: ReadonlyMap<string, number>;
  /** Where every dot stood, and how big, before the change. */
  from: ReadonlyMap<string, { x: number; y: number; r: number }>;
  /** The terrain as it was, to fade out over the new one. */
  terrain: { cat: Category; d: string }[] | null;
}

/* ------------------------------------------------------- text measurement */

let measureCtx: CanvasRenderingContext2D | null = null;
function getCtx(): CanvasRenderingContext2D | null {
  if (!measureCtx) {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  return measureCtx;
}

interface Props {
  events: TimelineEvent[];
  initialCats: Category[];
  initialMin: number;
  initialScale: ScaleMode;
  initialLab: LabConfig;
}

export default function TheMap({
  events,
  initialCats,
  initialMin,
  initialScale,
  initialLab,
}: Props) {
  /* ------------------------------------------------------------ state */
  const [dims, setDims] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ o: 0, z: 1 });
  const [cats, setCats] = useState<Category[]>(initialCats);
  const [minImp, setMinImp] = useState(initialMin);
  const [mode, setMode] = useState<ScaleMode>(initialScale);
  const lab = initialLab;
  const AXIS_H = RULER_H + (lab.eras !== "off" ? ERA_STRIP_H : 0);
  // Playback: world-u of the playhead while history is playing in, else null.
  // Starts at 0 (everything still offstage) so the record is never shown
  // whole before the intro hides it.
  const [playU, setPlayU] = useState<number | null>(
    initialLab.motion ? 0 : null,
  );
  const [playing, setPlaying] = useState(false);
  const playURef = useRef<number | null>(playU);
  playURef.current = playU;
  const playRef = useRef<{ raf: number | null; u: number }>({ raf: null, u: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [interacted, setInteracted] = useState(false);
  const [fontTick, setFontTick] = useState(0);
  const [families, setFamilies] = useState<{ ui: string; mono: string } | null>(
    null,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const crossRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);

  const dimsRef = useRef(dims);
  dimsRef.current = dims;
  // Narrow screens get a different instrument: time runs down the page and
  // the browser's own scrolling moves through it (no pan, zoom or pinch).
  const vertical = dims.w > 0 && dims.w < 720;
  const verticalRef = useRef(vertical);
  verticalRef.current = vertical;
  const vScrollRef = useRef<HTMLDivElement>(null);
  const vWorldRef = useRef<HTMLDivElement>(null);
  const vEraRef = useRef<HTMLDivElement>(null);
  const vTodayRef = useRef<HTMLButtonElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    mode: "pan" | "pinch" | null;
    startX: number;
    o0: number;
    moved: number;
    pinchD0: number;
    pinchZ0: number;
    pinchU: number;
  }>({ mode: null, startX: 0, o0: 0, moved: 0, pinchD0: 0, pinchZ0: 1, pinchU: 0 });
  const suppressClickRef = useRef(false);
  const animRef = useRef<number | null>(null);
  const sceneRef = useRef<ReturnType<typeof layoutScene> | null>(null);
  const hoverSlugRef = useRef<string | null>(null);
  const morphTimer = useRef<number | undefined>(undefined);
  const endMorph = useCallback(() => {
    window.clearTimeout(morphTimer.current);
    stageRef.current?.removeAttribute("data-morph");
  }, []);
  // Category filter lives in a small popover off the bar.
  const [catsOpen, setCatsOpen] = useState(false);
  const catMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!catsOpen) return;
    const down = (e: PointerEvent) => {
      if (!catMenuRef.current?.contains(e.target as Node)) setCatsOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCatsOpen(false);
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [catsOpen]);
  const aboutRef = useRef<HTMLDialogElement>(null);
  const vineRef = useRef<SVGGElement>(null);
  const vineLblRef = useRef<HTMLDivElement>(null);

  /* --------------------------------------------------- layout plumbing */

  // Full-bleed setup: lock document scroll while the instrument is mounted.
  useEffect(() => {
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      html.style.overflow = prev;
    };
  }, []);

  // Dev-only hook so tests / tooling can drive the viewport deterministically.
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const w = window as unknown as Record<string, unknown>;
    w.__tmGoto = (o: number, z: number) => setView(clampView(o, z));
    w.__tmSelect = (slug: string | null) => setSelected(slug);
    w.__tmView = () => viewRef.current;
    return () => {
      delete w.__tmGoto;
      delete w.__tmSelect;
      delete w.__tmView;
    };
  }, []);

  // Stage size.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setDims({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Font families for canvas text measurement; re-measure once fonts load.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const cs = getComputedStyle(root);
    const ui = cs.getPropertyValue("--tm-font-u").trim() || "sans-serif";
    const mono = cs.getPropertyValue("--tm-font-m").trim() || "monospace";
    setFamilies({ ui, mono });
    let alive = true;
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (alive) setFontTick((t) => t + 1);
      });
    }
    return () => {
      alive = false;
    };
  }, []);

  const measure = useMemo(() => {
    // fontTick invalidates the cache once webfonts finish loading.
    void fontTick;
    const cache = new Map<string, number>();
    const ui = (text: string, px: number, weight: number) => {
      const key = `u${weight}|${px}|${text}`;
      let w = cache.get(key);
      if (w === undefined) {
        const ctx = getCtx();
        if (!ctx || !families) return text.length * px * 0.55;
        ctx.font = `${weight} ${px}px ${families.ui}`;
        w = ctx.measureText(text).width;
        cache.set(key, w);
      }
      return w;
    };
    const mono = (text: string, px: number) => {
      const key = `m${px}|${text}`;
      let w = cache.get(key);
      if (w === undefined) {
        const ctx = getCtx();
        if (!ctx || !families) return text.length * px * 0.62;
        ctx.font = `500 ${px}px ${families.mono}`;
        w = ctx.measureText(text).width;
        cache.set(key, w);
      }
      return w;
    };
    return { ui, mono };
  }, [families, fontTick]);

  /* ----------------------------------------------------------- filters */

  const filtered = useMemo(
    () => events.filter((ev) => passesFilter(ev, cats, minImp)),
    [events, cats, minImp],
  );

  // What the map draws: an event whose picture failed to load is laid out
  // and drawn as one without a picture (its category glyph, in the cloud).
  // The detail panel keeps the original and judges its own cover. (These
  // pictures only exist once the stage is measured on the client, so the
  // error handler is always attached before the load can fail.)
  const { missing, onPictureError } = usePictureFallback();
  const drawn = useMemo(
    () =>
      missing.size === 0
        ? filtered
        : filtered.map((ev) =>
            ev.image && missing.has(ev.slug) ? { ...ev, image: null } : ev,
          ),
    [filtered, missing],
  );
  const pictureProps = (slug: string, src: string) => ({
    src,
    onError: () => onPictureError(slug, src),
  });

  // Shareable URL state.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (cats.length < CATEGORIES.length) p.set("cats", cats.join(","));
    else p.delete("cats");
    if (minImp !== 3) p.set("min", String(minImp));
    else p.delete("min");
    if (mode !== "log") p.set("scale", mode);
    else p.delete("scale");
    for (const k of ["lab", "photos", "lines", "terrain", "eras", "motion", "labels", "fallback", "shift"])
      p.delete(k);
    for (const [k, v] of Object.entries(labQuery(lab))) p.set(k, v);
    const qs = p.toString();
    window.history.replaceState(
      null,
      "",
      qs ? `?${qs}` : window.location.pathname,
    );
  }, [cats, minImp, mode, lab]);

  /* ------------------------------------------------------ view helpers */

  const stopAnim = useCallback(() => {
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
  }, []);

  const animateTo = useCallback(
    (o2: number, z2: number) => {
      stopAnim();
      const target = clampView(o2, z2);
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setView(target);
        return;
      }
      const from = viewRef.current;
      const c0 = from.o + 0.5 / from.z;
      const c1 = target.o + 0.5 / target.z;
      const lz0 = Math.log(from.z);
      const lz1 = Math.log(target.z);
      const t0 = performance.now();
      const DUR = 420;
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / DUR);
        const e = easeOutQuart(t);
        const z = Math.exp(lz0 + (lz1 - lz0) * e);
        const c = c0 + (c1 - c0) * e;
        setView(clampView(c - 0.5 / z, z));
        if (t < 1) animRef.current = requestAnimationFrame(step);
        else animRef.current = null;
      };
      animRef.current = requestAnimationFrame(step);
    },
    [stopAnim],
  );

  const zoomCenter = useCallback(
    (factor: number) => {
      const v = viewRef.current;
      const c = v.o + 0.5 / v.z;
      const z2 = v.z * factor;
      animateTo(c - 0.5 / Math.min(Math.max(z2, 1), 200), z2);
      setInteracted(true);
    },
    [animateTo],
  );

  const fitAll = useCallback(() => {
    animateTo(0, 1);
    setInteracted(true);
  }, [animateTo]);

  const ensureVisible = useCallback(
    (u: number) => {
      const v = viewRef.current;
      const span = 1 / v.z;
      if (u < v.o + span * 0.06 || u > v.o + span * 0.94) {
        animateTo(u - span / 2, v.z);
      }
    },
    [animateTo],
  );

  // Switch scale mode, keeping the on-screen time range stable: the times at
  // the viewport edges in the old mode become the edges in the new one.
  const switchMode = useCallback(
    (next: ScaleMode) => {
      if (next === modeRef.current) return;
      stopAnim();
      const v = viewRef.current;
      const prev = modeRef.current;
      const span = 1 / v.z;
      // An edge sitting in the blank margin past the first/last date has no
      // time to convert — it keeps its place, so a fitted view stays fitted.
      const uL = v.o;
      const uR = v.o + span;
      const u0 = uL <= U_PAD ? uL : timeToU(uToTime(uL, prev), next);
      const u1 = Math.max(
        u0 + 1 / 200,
        uR >= 1 - U_PAD ? uR : timeToU(uToTime(uR, prev), next),
      );
      // Morph: for a moment everything glides to its place on the new scale.
      const stage = stageRef.current;
      if (
        stage &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        stage.dataset.morph = "1";
        window.clearTimeout(morphTimer.current);
        morphTimer.current = window.setTimeout(endMorph, MORPH_MS + 80);
      }
      setMode(next);
      setView(clampView(u0, 1 / (u1 - u0)));
      setInteracted(true);
    },
    [stopAnim],
  );

  /* ----------------------------------------------------- pointer input */

  const onStagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (verticalRef.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      stopAnim();
      endMorph();
      setInteracted(true);
      const pts = pointersRef.current;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = gestureRef.current;
      if (pts.size === 1) {
        g.mode = "pan";
        g.startX = e.clientX;
        g.o0 = viewRef.current.o;
        g.moved = 0;
      } else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        g.mode = "pinch";
        g.pinchD0 = Math.max(20, Math.abs(a.x - b.x));
        g.pinchZ0 = viewRef.current.z;
        const rect = stageRef.current!.getBoundingClientRect();
        const midPx = (a.x + b.x) / 2 - rect.left;
        g.pinchU =
          viewRef.current.o + midPx / (viewRef.current.z * dimsRef.current.w);
      }
    },
    [stopAnim],
  );

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const pts = pointersRef.current;
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = gestureRef.current;
      const W = dimsRef.current.w || 1;
      if (g.mode === "pan" && pts.size === 1) {
        const dx = e.clientX - g.startX;
        g.moved = Math.max(g.moved, Math.abs(dx));
        if (g.moved > 3) {
          suppressClickRef.current = true;
          stageRef.current?.classList.add("is-panning");
        }
        setView((v) => clampView(g.o0 - dx / (v.z * W), v.z));
      } else if (g.mode === "pinch" && pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.max(20, Math.abs(a.x - b.x));
        const z2 = g.pinchZ0 * (d / g.pinchD0);
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return;
        const midPx = (a.x + b.x) / 2 - rect.left;
        const zc = Math.min(Math.max(z2, 1), 200);
        setView(clampView(g.pinchU - midPx / (zc * W), z2));
        suppressClickRef.current = true;
      }
    };
    const up = (e: PointerEvent) => {
      const pts = pointersRef.current;
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      const g = gestureRef.current;
      if (pts.size === 0) {
        g.mode = null;
        stageRef.current?.classList.remove("is-panning");
        // allow the click that follows this pointerup to be evaluated first
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      } else if (pts.size === 1) {
        const [rest] = [...pts.values()];
        g.mode = "pan";
        g.startX = rest.x;
        g.o0 = viewRef.current.o;
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  // Wheel: zoom (vertical / pinch-gesture), pan (horizontal).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (verticalRef.current) return; // native scroll
      e.preventDefault();
      stopAnim();
      endMorph();
      setInteracted(true);
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const W = dimsRef.current.w || 1;
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        setView((v) => clampView(v.o + e.deltaX / (v.z * W), v.z));
      } else {
        const k = e.ctrlKey ? 0.012 : e.deltaMode === 1 ? 0.06 : 0.0024;
        const factor = Math.exp(-e.deltaY * k);
        setView((v) => {
          const u = v.o + px / (v.z * W);
          const z2 = v.z * factor;
          const zc = Math.min(Math.max(z2, 1), 200);
          return clampView(u - px / (zc * W), z2);
        });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stopAnim]);

  const onStageDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (verticalRef.current) return;
      const rect = stageRef.current!.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const v = viewRef.current;
      const W = dimsRef.current.w || 1;
      const u = v.o + px / (v.z * W);
      const z2 = Math.min(v.z * 2.2, 200);
      animateTo(u - px / (z2 * W), z2);
    },
    [animateTo],
  );

  // Markers don't hit-test themselves (their generous pointer targets would
  // overlap and shadow each other) — the stage resolves the pointer to the
  // nearest marker center instead, so between two close dots the closest one
  // always wins.
  const hitTestMarker = useCallback((clientX: number, clientY: number) => {
    const stage = stageRef.current;
    const sc = sceneRef.current;
    if (!stage || !sc) return null;
    const rect = stage.getBoundingClientRect();
    const v = viewRef.current;
    const W = dimsRef.current.w || 1;
    const wx = clientX - rect.left + v.o * Math.max(1, v.z * W);
    const y = clientY - rect.top;
    let best: string | null = null;
    let bestD = Infinity;
    const pu = playURef.current;
    for (const m of sc.markers) {
      // still offstage during the intro: not there to be hovered or clicked
      if (pu !== null && m.u > pu) continue;
      const thr = Math.max(22, m.r + 8);
      const dx = m.x - wx;
      const dy = m.y - y;
      const d = dx * dx + dy * dy;
      if (d <= thr * thr && d < bestD) {
        bestD = d;
        best = m.ev.slug;
      }
    }
    return best;
  }, []);

  // Cloud: the hovered portrait's title hangs off a vine that grows out of
  // it. One path pair + one chip, written directly — no re-render.
  const textless = lab.labels === "hover";
  const placeVine = useCallback(
    (slug: string | null, animate: boolean) => {
      const g = vineRef.current;
      const lbl = vineLblRef.current;
      if (!g || !lbl) return;
      const m =
        slug && textless
          ? sceneRef.current?.markers.find((k) => k.ev.slug === slug)
          : undefined;
      if (!m) {
        g.style.display = "none";
        lbl.style.display = "none";
        return;
      }
      const v = viewRef.current;
      const W = dimsRef.current.w || 1;
      const geo = hoverVine(m, {
        screenX: m.x - v.o * Math.max(1, v.z * W),
        w: W,
        top: AXIS_H,
      });
      const c = `var(--tm-cat-${m.ev.category})`;
      g.style.display = "";
      g.style.setProperty("--c", c);
      const paths = g.querySelectorAll("path");
      paths.forEach((p) => p.setAttribute("d", geo.d));
      lbl.style.display = "flex";
      lbl.style.setProperty("--c", c);
      lbl.style.left = `${geo.x}px`;
      lbl.style.top = `${geo.y}px`;
      lbl.style.transform = `translate(${geo.dir === 1 ? "0" : "-100%"}, ${geo.up ? "-100%" : "0"})`;
      lbl.dataset.up = String(geo.up);
      lbl.children[0].textContent = m.ev.title;
      lbl.children[1].textContent = fmtEventDate(m.ev);
      if (
        animate &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        paths.forEach((p) =>
          p.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
            duration: 260,
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
          }),
        );
        lbl.animate(
          [
            { opacity: 0, translate: `0 ${geo.up ? 6 : -6}px` },
            { opacity: 1, translate: "0 0" },
          ],
          { duration: 200, delay: 150, easing: "ease-out", fill: "backwards" },
        );
      }
    },
    [textless, AXIS_H],
  );

  const applyHover = useCallback((slug: string | null) => {
    if (slug === hoverSlugRef.current) return;
    const stage = stageRef.current;
    if (!stage) return;
    placeVine(slug, true);
    if (hoverSlugRef.current) {
      stage
        .querySelector(`.tm-mark[data-slug="${CSS.escape(hoverSlugRef.current)}"]`)
        ?.removeAttribute("data-hover");
    }
    hoverSlugRef.current = slug;
    if (slug) {
      stage
        .querySelector(`.tm-mark[data-slug="${CSS.escape(slug)}"]`)
        ?.setAttribute("data-hover", "true");
    }
    stage.classList.toggle("mark-hover", slug !== null);
  }, [placeVine]);

  // Crosshair + date readout + marker hover: direct DOM writes, no re-render.
  const onStagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse" || verticalRef.current) return;
      const stage = stageRef.current;
      const cross = crossRef.current;
      const readout = readoutRef.current;
      if (!stage || !cross || !readout) return;
      const rect = stage.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const v = viewRef.current;
      const W = dimsRef.current.w || 1;
      const u = v.o + px / (v.z * W);
      stage.classList.add("has-cursor");
      cross.style.transform = `translateX(${px}px)`;
      readout.style.left = `${Math.min(Math.max(px, 46), W - 46)}px`;
      readout.textContent = fmtCursorDate(u, v.z * W, modeRef.current);
      applyHover(
        gestureRef.current.mode ? null : hitTestMarker(e.clientX, e.clientY),
      );
    },
    [applyHover, hitTestMarker],
  );
  const onStagePointerLeave = useCallback(() => {
    stageRef.current?.classList.remove("has-cursor");
    applyHover(null);
  }, [applyHover]);

  /* ---------------------------------------------------------- keyboard */

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const inPanel = panelRef.current?.contains(e.target as Node);
      if (e.key === "Escape") {
        if (selected) {
          setSelected(null);
          e.preventDefault();
        }
        return;
      }
      if (inPanel) return;
      if (selected) return; // the map is out of reach while an event is open
      const v = viewRef.current;
      const W = dimsRef.current.w || 1;
      const panPx = e.shiftKey ? 400 : 140;
      switch (e.key) {
        case "ArrowLeft":
          setView(clampView(v.o - panPx / (v.z * W), v.z));
          setInteracted(true);
          e.preventDefault();
          break;
        case "ArrowRight":
          setView(clampView(v.o + panPx / (v.z * W), v.z));
          setInteracted(true);
          e.preventDefault();
          break;
        case "+":
        case "=":
          zoomCenter(1.6);
          e.preventDefault();
          break;
        case "-":
        case "_":
          zoomCenter(1 / 1.6);
          e.preventDefault();
          break;
        case "0":
          fitAll();
          e.preventDefault();
          break;
        case "Home":
          animateTo(0, v.z);
          e.preventDefault();
          break;
        case "End":
          animateTo(1 - 1 / v.z, v.z);
          e.preventDefault();
          break;
      }
    },
    [selected, zoomCenter, fitAll, animateTo],
  );

  /* --------------------------------------------------------- rendering */

  const s = Math.max(1, view.z * dims.w);

  // Ticks + scene are computed over a padded, quantized window so small pans
  // don't rebuild them every frame.
  const span = 1 / view.z;
  const quantO = Math.floor(view.o / (span * 0.5)) * (span * 0.5);
  const ticks = useMemo(
    () => genTicks(quantO - span * 0.75, quantO + span * 2.25, s, mode),
    [quantO, span, s, mode],
  );

  const selectedEv = useMemo(
    () => (selected ? filtered.find((e) => e.slug === selected) ?? null : null),
    [selected, filtered],
  );

  // If the selected event gets filtered away, drop the selection entirely so
  // the panel doesn't surprise-reopen when the filter comes back.
  useEffect(() => {
    if (selected && !filtered.some((e) => e.slug === selected)) {
      setSelected(null);
    }
  }, [selected, filtered]);
  const selIndex = selectedEv ? filtered.indexOf(selectedEv) : -1;

  // Label tier: zoom-based, but relaxed when filters leave the map sparse —
  // the collision fitter still guarantees nothing overlaps.
  const baseTier = labelTier(view.z);
  const tier =
    filtered.length <= 36
      ? Math.min(baseTier, 3)
      : filtered.length <= 90
        ? Math.min(baseTier, 4)
        : baseTier;

  // Vertical: the world is as long as it needs to be for every portrait to
  // sit at full size — grow it until nothing has to shrink.
  const vScene = useMemo(() => {
    if (!vertical || dims.h <= 0) return null;
    let L = Math.max(2400, dims.h * 3);
    let sc = null as ReturnType<typeof layoutScene> | null;
    for (let i = 0; i < 9; i++) {
      sc = layoutScene(drawn, {
        mode: "log",
        s: L,
        w: dims.h,
        h: dims.w,
        axisH: V_GUTTER,
        tier: 1,
        photos: "dots",
        lines: "vine",
        labels: "hover",
        fit: 1,
        selectedSlug: null,
        measureUi: measure.ui,
        measureMono: measure.mono,
      });
      if (sc.scale >= 0.89) break; // one notch of shrink is fine
      L *= 1.3;
    }
    return sc && { scene: sc, L: Math.round(L) };
  }, [vertical, drawn, mode, dims, measure]);
  const vSceneRef = useRef(vScene);
  vSceneRef.current = vScene;
  const vTerrain = useMemo(
    () =>
      vScene && lab.terrain
        ? terrainLayers(filtered, {
            mode: "log",
            s: vScene.L,
            viewO: 0,
            w: vScene.L,
            axisY: vScene.scene.axisY,
            maxH: Math.max(90, dims.w - V_GUTTER - 28),
          })
        : null,
    [vScene, lab, filtered, mode, dims.w],
  );
  const vTicks = useMemo(
    () => (vScene ? genTicks(0, 1, vScene.L, "log") : []),
    [vScene, mode],
  );
  const vEras = useMemo(() => (vertical ? eraSpans("log") : []), [vertical, mode]);

  // The era under the reader's eye rides in a pill at the top; a "Today"
  // button jumps to the end until you're there.
  const syncVScroll = useCallback(() => {
    const sc = vScrollRef.current;
    const vs = vSceneRef.current;
    if (!sc || !vs) return;
    const u = (sc.scrollTop + sc.clientHeight * 0.35) / vs.L;
    const era = eraSpans("log").find((e) => u < e.u1);
    if (vEraRef.current && era) vEraRef.current.textContent = era.name;
    const atEnd = sc.scrollTop + sc.clientHeight > vs.L - 240;
    vTodayRef.current?.toggleAttribute("data-hidden", atEnd);
  }, []);
  useEffect(() => {
    syncVScroll();
  }, [vScene, syncVScroll]);

  const onVClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    const world = vWorldRef.current;
    const vs = vSceneRef.current;
    if (!world || !vs) return;
    const r = world.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    const pu = playURef.current;
    let best: string | null = null;
    let bestD = Infinity;
    // transposed: a marker's x runs down the page, its y across it
    for (const m of vs.scene.markers) {
      if (pu !== null && m.u > pu) continue;
      const thr = Math.max(22, m.r + 8);
      const d = (m.y - cx) ** 2 + (m.x - cy) ** 2;
      if (d <= thr * thr && d < bestD) {
        bestD = d;
        best = m.ev.slug;
      }
    }
    if (best) setSelected(best);
  }, []);

  const scene = useMemo(() => {
    if (vertical) return null;
    if (dims.w <= 0 || dims.h <= 0) return null;
    return layoutScene(drawn, {
      mode,
      s,
      w: dims.w,
      h: dims.h,
      axisH: AXIS_H,
      tier,
      photos: lab.photos,
      lines: lab.lines,
      labels: lab.labels,
      selectedSlug: selected,
      measureUi: measure.ui,
      measureMono: measure.mono,
    });
  }, [vertical, drawn, mode, s, dims, tier, selected, measure, lab, AXIS_H]);
  sceneRef.current = scene;
  // Zooming repacks the cloud: keep the vine on its portrait.
  useEffect(() => {
    placeVine(hoverSlugRef.current, false);
  }, [scene, placeVine]);

  const terrain = useMemo(() => {
    if (!lab.terrain || !scene || dims.w <= 0) return null;
    const bands =
      scene.plates.length === 0 ? 0 : lab.photos === "strip" ? 1 : 2;
    const room = dims.h - AXIS_H - 60 - bands * 135;
    return terrainLayers(filtered, {
      mode,
      s,
      viewO: view.o,
      w: dims.w,
      axisY: scene.axisY,
      maxH: Math.max(90, Math.min(360, room)),
    });
  }, [lab, scene, filtered, mode, s, view.o, dims, AXIS_H]);

  const eras = useMemo(
    () => (lab.eras !== "off" ? eraSpans(mode) : null),
    [lab, mode],
  );

  const selectSlug = useCallback(
    (slug: string | null) => {
      setSelected(slug);
      if (slug) {
        const ev = events.find((e) => e.slug === slug);
        if (ev) ensureVisible(dateToU(ev.date, modeRef.current));
      }
    },
    [events, ensureVisible],
  );

  const guardedSelect = useCallback(
    (slug: string) => {
      if (suppressClickRef.current) return;
      selectSlug(slug);
    },
    [selectSlug],
  );

  // Marker clicks arrive here (markers are pointer-events: none) and resolve
  // to the nearest dot; labels and the panel still handle their own clicks.
  const onStageClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressClickRef.current) return;
      const t = e.target as Element;
      if (t.closest(".tm-lbl") || t.closest(".tm-plate") || t.closest("button"))
        return;
      const slug = hitTestMarker(e.clientX, e.clientY);
      if (slug) selectSlug(slug);
    },
    [hitTestMarker, selectSlug],
  );

  /* ---------------------------------------------------------- playback */

  const stopPlay = useCallback(() => {
    const pr = playRef.current;
    if (pr.raf !== null) cancelAnimationFrame(pr.raf);
    pr.raf = null;
    setPlaying(false);
  }, []);

  // Sweep the playhead from `fromU` to the present over `secs` (for the
  // whole record; a partial sweep takes proportionally less).
  const startPlay = useCallback(
    (fromU: number, secs: number, follow = false) => {
      stopPlay();
      const pr = playRef.current;
      pr.u = fromU;
      setPlayU(fromU);
      setPlaying(true);
      let last = performance.now();
      const step = (now: number) => {
        pr.u += (now - last) / 1000 / secs;
        last = now;
        if (pr.u >= 1) {
          pr.raf = null;
          setPlayU(null);
          // Let the last arrivals finish ringing before the stage settles.
          window.setTimeout(() => setPlaying(false), 1600);
          return;
        }
        setPlayU(pr.u);
        // The tour's camera rides along, holding the playhead at 62% across.
        if (follow) setView((v) => clampView(pr.u - 0.62 / v.z, v.z));
        pr.raf = requestAnimationFrame(step);
      };
      pr.raf = requestAnimationFrame(step);
    },
    [stopPlay],
  );

  // Play the record in once on arrival; it is not replayable.
  useEffect(() => {
    if (!initialLab.motion) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPlayU(null);
      return;
    }
    const id = window.setTimeout(() => startPlay(0, INTRO_SECS), 350);
    return () => {
      window.clearTimeout(id);
      stopPlay();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const future = (u: number) => (playU !== null && u > playU) || undefined;

  // Filter changes are animated: dots that drop out shrink away where they
  // stood, the survivors glide to their new places, and newcomers pop in.
  const [shift, setShift] = useState<FilterShift | null>(null);
  const shiftTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(shiftTimer.current), []);
  const changeFilter = (nextCats: Category[], nextMin: number) => {
    const stage = stageRef.current;
    const cur = vertical ? vScene?.scene.markers : scene?.markers;
    if (
      stage &&
      cur &&
      lab.shift !== "off" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const stagger = lab.shift === "pop" ? SHIFT_STAGGER_MS : 0;
      const had = new Set(cur.map((m) => m.ev.slug));
      const keep = new Set<string>();
      const entering: string[] = [];
      for (const ev of events) {
        if (!passesFilter(ev, nextCats, nextMin)) continue;
        keep.add(ev.slug);
        if (!had.has(ev.slug)) entering.push(ev.slug);
      }
      const leaving = cur
        .filter((m) => !keep.has(m.ev.slug))
        .sort((a, b) => a.u - b.u);
      const delay = new Map<string, number>();
      leaving.forEach((m, i) =>
        delay.set(m.ev.slug, (i / leaving.length) * stagger),
      );
      // `events` is in date order, so arrivals sweep forward through time.
      entering.forEach((slug, i) =>
        delay.set(slug, (i / entering.length) * stagger),
      );
      const from = new Map(
        cur.map((m) => [m.ev.slug, { x: m.x, y: m.y, r: m.r }] as const),
      );
      setShift({
        leaving,
        entering: new Set(entering),
        delay,
        from,
        terrain: (vertical ? vTerrain : terrain) ?? null,
      });
      endMorph();
      window.clearTimeout(shiftTimer.current);
      shiftTimer.current = window.setTimeout(() => setShift(null), SHIFT_MS);
    }
    setCats(nextCats);
    setMinImp(nextMin);
  };
  // The dots that stay are already at their new place and size in the DOM;
  // play them there from where they were. Only translate and scale move, so
  // the glide runs on the compositor — transitioning left/top/size instead
  // re-lays-out and repaints every portrait on every frame, which stutters.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const now = vertical ? vScene?.scene.markers : scene?.markers;
    if (!shift || !stage || !now) return;
    const els = new Map<string, HTMLElement>();
    stage
      .querySelectorAll<HTMLElement>(".tm-mark")
      .forEach((el) => els.set(el.dataset.slug ?? "", el));
    const anims: Animation[] = [];
    for (const m of now) {
      const was = shift.from.get(m.ev.slug);
      const el = els.get(m.ev.slug);
      if (!was || !el) continue;
      const dx = was.x - m.x;
      const dy = was.y - m.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
        anims.push(
          el.animate(
            {
              // the vertical layout draws the scene's x down the page
              translate: [
                vertical ? `${dy}px ${dx}px` : `${dx}px ${dy}px`,
                "0px 0px",
              ],
            },
            SHIFT_GLIDE,
          ),
        );
      const k = was.r / m.r;
      const dot = el.firstElementChild;
      if (dot && Math.abs(k - 1) > 0.01)
        anims.push(dot.animate({ scale: [String(k), "1"] }, SHIFT_GLIDE));
    }
    // Terrain: the old shape dissolves into the new one. (Morphing the
    // paths would re-lay-out and repaint the whole stage on every frame.)
    const old = stage.querySelector(".tm-terrain-old");
    if (old) {
      const fade = { duration: 500, easing: "ease-in-out" };
      anims.push(old.animate({ opacity: [1, 0] }, { ...fade, fill: "forwards" }));
      const fresh = stage.querySelector(".tm-terrain:not(.tm-terrain-old)");
      if (fresh) anims.push(fresh.animate({ opacity: [0, 1] }, fade));
    }
    return () => anims.forEach((a) => a.cancel());
    // Runs once per filter change, against the scene that change produced.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shift]);
  const toggleCat = (c: Category) =>
    changeFilter(
      cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c],
      minImp,
    );
  /** The scene's markers, then any still shrinking away after a filter change. */
  const withLeaving = (markers: SceneMarker[]) => {
    if (!shift || shift.leaving.length === 0) return markers;
    const here = new Set(markers.map((m) => m.ev.slug));
    return [...markers, ...shift.leaving.filter((m) => !here.has(m.ev.slug))];
  };

  const allCatsOn = cats.length === CATEGORIES.length;

  /* ------------------------------------------------------------ render */

  const cloud = textless || vertical;
  const markEl = (m: SceneMarker, left: number, top: number, below: boolean) => {
    const phase = !shift
      ? undefined
      : shift.entering.has(m.ev.slug)
        ? "in"
        : shift.leaving.includes(m)
          ? "out"
          : undefined;
    return (
                <button
                  key={m.ev.slug}
                  className="tm-mark"
                  data-slug={m.ev.slug}
                  data-shift={phase}
                  tabIndex={phase === "out" ? -1 : undefined}
                  data-imp={m.ev.importance}
                  data-future={future(m.u)}
                  data-photo={m.photo || undefined}
                  data-kind={(m.photo && m.ev.image?.kind) || undefined}
                  data-sel={selected === m.ev.slug || undefined}
                  style={
                    {
                      left,
                      top,
                      "--c": `var(--tm-cat-${m.ev.category})`,
                      "--r": `${m.r * 2}px`,
                      "--sd": phase
                        ? `${Math.round(shift?.delay.get(m.ev.slug) ?? 0)}ms`
                        : undefined,
                    } as CSSProperties
                  }
                  onClick={() => guardedSelect(m.ev.slug)}
                  onFocus={() => {
                    ensureVisible(m.u);
                    if (textless) applyHover(m.ev.slug);
                  }}
                  onBlur={textless ? () => applyHover(null) : undefined}
                  aria-label={`${m.ev.title} — ${fmtEventDate(m.ev)} — ${CAT_LABEL[m.ev.category]}, importance ${m.ev.importance} of 5`}
                >
                  <span className="tm-dot" aria-hidden>
                    {m.photo && m.ev.image && (
                      <img
                        {...pictureProps(
                          m.ev.slug,
                          pictureSrc(m.ev.image, m.r > 30 ? 250 : 120),
                        )}
                        alt=""
                        decoding="async"
                        draggable={false}
                        style={{
                          objectPosition: m.ev.image.focus ?? "50% 25%",
                        }}
                      />
                    )}
                    {cloud && !m.photo && lab.fallback === "glyph" && (
                      <svg className="tm-fb" viewBox="0 0 24 24">
                        <path d={CAT_GLYPH[m.ev.category]} />
                      </svg>
                    )}
                    {cloud && !m.photo && lab.fallback === "year" && (
                      <span className="tm-fb">
                        ’{eventYear(m.ev).slice(-2)}
                      </span>
                    )}
                  </span>
                  <span
                    className={`tm-hover${below ? " below" : ""}`}
                    aria-hidden
                  >
                    <b>{m.ev.title}</b>
                    <i>{fmtEventDate(m.ev)}</i>
                  </span>
                </button>
    );
  };


  return (
    <div className="tm-root" ref={rootRef} onKeyDown={onKeyDown}>
      {/* ---- control bar ---- */}
      <div className="tm-bar" inert={!!selectedEv}>
        <div className="tm-wordmark">
          <b>{SITE_NAME}</b>
          <button
            className="tm-about-btn"
            aria-label={`About ${SITE_NAME}`}
            title="About"
            onClick={() => aboutRef.current?.showModal()}
          >
            ?
          </button>
        </div>
        <dialog
          className="tm-about"
          ref={aboutRef}
          aria-labelledby="tm-about-title"
          // a click on the backdrop (the dialog element itself) closes it
          onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <div className="tm-about-body">
            <h2 id="tm-about-title">{SITE_NAME}</h2>
            <p>{SITE_ABOUT}</p>
            <p className="tm-about-by">
              Created by{" "}
              {SITE_AUTHOR_URL ? (
                <a href={SITE_AUTHOR_URL} target="_blank" rel="noreferrer">
                  {SITE_AUTHOR}
                </a>
              ) : (
                SITE_AUTHOR
              )}
            </p>
            <button
              className="tm-about-close"
              aria-label="Close"
              onClick={() => aboutRef.current?.close()}
            >
              ✕
            </button>
          </div>
        </dialog>

        <div className="tm-bar-spacer" />

        <div className="tm-catmenu" ref={catMenuRef}>
          <button
            className="tm-catbtn"
            aria-haspopup="true"
            aria-expanded={catsOpen}
            title="Filter by category"
            onClick={() => setCatsOpen((v) => !v)}
          >
            <span className="tm-catbtn-dots" aria-hidden>
              {CATEGORIES.map((c) => (
                <i
                  key={c}
                  data-on={cats.includes(c) || undefined}
                  style={{ "--c": `var(--tm-cat-${c})` } as CSSProperties}
                />
              ))}
            </span>
            <span className="tm-catbtn-text">
              {allCatsOn ? "Categories" : `${cats.length} of ${CATEGORIES.length}`}
            </span>
            <span className="tm-catbtn-caret" aria-hidden>
              ▾
            </span>
          </button>
          {catsOpen && (
            <div
              className="tm-catpop"
              role="group"
              aria-label="Filter by category — click a chip to hide or show it"
            >
          {CATEGORIES.map((c) => {
            const on = cats.includes(c);
            return (
              <button
                key={c}
                className="tm-chip"
                aria-pressed={on}
                title={
                  on
                    ? `${CAT_LABEL[c]} shown — click to hide`
                    : `${CAT_LABEL[c]} hidden — click to show`
                }
                style={{ "--c": `var(--tm-cat-${c})` } as CSSProperties}
                onClick={() => toggleCat(c)}
              >
                <i aria-hidden />
                {CAT_LABEL[c]}
              </button>
            );
          })}
          {!allCatsOn && (
            <button
              className="tm-chip tm-chip-action"
              title="Show all categories"
              onClick={() => changeFilter([...CATEGORIES], minImp)}
            >
              All
            </button>
          )}
          {allCatsOn && (
            <button
              className="tm-chip tm-chip-action"
              title="Hide all categories"
              onClick={() => changeFilter([], minImp)}
            >
              Clear
            </button>
          )}
            </div>
          )}
        </div>


        <div className="tm-imp" role="group" aria-label="Minimum importance">
          <span className="tm-imp-cap" id="tm-imp-cap">
            Min&nbsp;importance
          </span>
          <div className="tm-imp-steps" aria-labelledby="tm-imp-cap">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                aria-pressed={minImp === n}
                aria-label={`Show importance ${n} and above`}
                onClick={() => changeFilter(cats, n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div
          className="tm-scale"
          role="group"
          aria-label="Time scale"
          title="Log: recency spread logarithmically · Linear: proportional years"
        >
          <button
            aria-pressed={mode === "log"}
            title="Log — recent years get more room, the deep past compresses"
            onClick={() => switchMode("log")}
          >
            Log
          </button>
          <button
            aria-pressed={mode === "linear"}
            title="Linear — years take proportional space"
            onClick={() => switchMode("linear")}
          >
            Linear
          </button>
        </div>

        <div className="tm-zoom" role="group" aria-label="Zoom">
          <button aria-label="Zoom out" onClick={() => zoomCenter(1 / 1.6)}>
            −
          </button>
          <button aria-label="Zoom in" onClick={() => zoomCenter(1.6)}>
            +
          </button>
          <button className="tm-fit" onClick={fitAll}>
            Fit
          </button>
        </div>

      </div>

      {/* ---- stage ---- */}
      <div
        className="tm-stage"
        inert={!!selectedEv}
        data-motion={lab.motion || undefined}
        data-textless={cloud || undefined}
        data-vertical={vertical || undefined}
        data-fallback={lab.fallback}
        data-shift-style={lab.shift}
        data-playing={playing || undefined}
        ref={stageRef}
        tabIndex={0}
        role="region"
        aria-label="Timeline map. Drag to pan, scroll or press plus and minus to zoom, Tab to step through events."
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerLeave={onStagePointerLeave}
        onClick={onStageClick}
        onDoubleClick={onStageDoubleClick}
        // The browser auto-scrolls overflow:hidden containers to reveal
        // focused children, which would desync from our transform — undo it.
        onScroll={(e) => {
          e.currentTarget.scrollLeft = 0;
          e.currentTarget.scrollTop = 0;
        }}
      >
        <div className="tm-ruler" aria-hidden />

        {vertical && vScene && (
          <>
            <div
              className="tm-vscroll"
              ref={vScrollRef}
              onScroll={syncVScroll}
              onClick={onVClick}
            >
              <div
                className="tm-vworld"
                ref={vWorldRef}
                style={{ height: vScene.L }}
              >
                {vTerrain && (
                  <svg
                    className="tm-terrain"
                    width={dims.w}
                    height={vScene.L}
                    aria-hidden
                    style={
                      playU !== null
                        ? { clipPath: `inset(0 0 ${Math.max(0, (1 - playU) * vScene.L)}px 0)` }
                        : undefined
                    }
                  >
                    {/* computed along x; mirrored onto the page's y */}
                    <g transform="matrix(0 1 1 0 0 0)">
                      {vTerrain.map((l) => (
                        <path
                          key={l.cat}
                          d={l.d}
                          style={{ "--c": `var(--tm-cat-${l.cat})` } as CSSProperties}
                        />
                      ))}
                    </g>
                  </svg>
                )}
                {shift?.terrain && (
                  <svg
                    className="tm-terrain tm-terrain-old"
                    width={dims.w}
                    height={vScene.L}
                    aria-hidden
                  >
                    <g transform="matrix(0 1 1 0 0 0)">
                      {shift.terrain.map((l) => (
                        <path
                          key={l.cat}
                          d={l.d}
                          style={{ "--c": `var(--tm-cat-${l.cat})` } as CSSProperties}
                        />
                      ))}
                    </g>
                  </svg>
                )}
                <div
                  className="tm-vaxis"
                  style={{ left: vScene.scene.axisY }}
                  aria-hidden
                />
                {vEras.slice(1).map((e) => (
                  <div
                    key={e.from}
                    className="tm-vera-line"
                    style={{ top: e.u0 * vScene.L }}
                    aria-hidden
                  />
                ))}
                {vTicks.map((t) => (
                  <span
                    key={t.u}
                    className="tm-vtick"
                    data-major={t.major || undefined}
                    style={{ top: t.u * vScene.L }}
                  >
                    {t.label}
                  </span>
                ))}
                {withLeaving(vScene.scene.markers).map((m) =>
                  markEl(m, m.y, m.x, false),
                )}
              </div>
            </div>
            <div className="tm-vera" ref={vEraRef} aria-hidden />
            <button
              className="tm-vtoday"
              ref={vTodayRef}
              onClick={() =>
                vScrollRef.current?.scrollTo({
                  top: vScene.L,
                  behavior: "smooth",
                })
              }
            >
              Today ↓
            </button>
            {filtered.length === 0 && (
              <div className="tm-empty">
                <div>
                  <p>Nothing charted here</p>
                </div>
              </div>
            )}
          </>
        )}

        {scene && (
          <>
            {/* lab: eras (viewport space) — a name strip under the ruler;
                "bands" also tints and divides the stage below it */}
            {eras &&
              eras.map((e, i) => {
                const x0 = Math.max(0, (e.u0 - view.o) * s);
                const x1 = Math.min(dims.w, (e.u1 - view.o) * s);
                if (x1 <= 0 || x0 >= dims.w || x1 - x0 < 1) return null;
                const wide = x1 - x0;
                return (
                  <div
                    key={e.from}
                    className="tm-era"
                    data-mode={lab.eras}
                    data-alt={i % 2 === 1 || undefined}
                    data-future={future(e.u0)}
                    style={{ left: x0, width: wide, top: RULER_H }}
                    aria-hidden
                  >
                    {wide > 54 && (
                      <span className="tm-era-name">
                        <b>{e.name}</b>
                        {wide > 300 && <i>{e.note}</i>}
                      </span>
                    )}
                  </div>
                );
              })}

            {/* lab: category streamgraph behind everything (viewport space) */}
            {terrain && (
              <svg
                className="tm-terrain"
                width={dims.w}
                height={dims.h}
                aria-hidden
                style={
                  playU !== null
                    ? {
                        clipPath: `inset(0 ${Math.max(0, dims.w - (playU - view.o) * s)}px 0 0)`,
                      }
                    : undefined
                }
              >
                {terrain.map((l) => (
                  <path
                    key={l.cat}
                    d={l.d}
                    style={{ "--c": `var(--tm-cat-${l.cat})` } as CSSProperties}
                  />
                ))}
              </svg>
            )}
            {shift?.terrain && (
              <svg
                className="tm-terrain tm-terrain-old"
                width={dims.w}
                height={dims.h}
                aria-hidden
              >
                {shift.terrain.map((l) => (
                  <path
                    key={l.cat}
                    d={l.d}
                    style={{ "--c": `var(--tm-cat-${l.cat})` } as CSSProperties}
                  />
                ))}
              </svg>
            )}

            {/* the one axis — fixed, horizontal, full width */}
            <div className="tm-axis" style={{ top: scene.axisY }} aria-hidden />

            {/* leaders: one viewport-sized SVG, paths in world coordinates */}
            <svg
              className="tm-leaders"
              width={dims.w}
              height={dims.h}
              aria-hidden
            >
              <g transform={`translate(${-view.o * s},0)`}>
                {scene.leaders.map((l) => (
                  <path
                    key={l.key}
                    d={l.d}
                    pathLength={1}
                    data-tint={l.tint || undefined}
                    data-future={future(l.u)}
                    style={{ "--c": `var(--tm-cat-${l.cat})` } as CSSProperties}
                  />
                ))}
              </g>
            </svg>

            {/* playhead */}
            {playU !== null && (
              <div
                className="tm-playhead"
                style={{ transform: `translateX(${(playU - view.o) * s}px)` }}
                aria-hidden
              >
                <span>{fmtCursorDate(playU, s, mode).replace(/^.* /, "")}</span>
              </div>
            )}

            {/* panning world layer */}
            <div
              className="tm-layer"
              style={{ transform: `translate3d(${-view.o * s}px,0,0)` }}
            >
              {/* tick labels */}
              {ticks.map((t) => (
                <span
                  key={`l${t.u}`}
                  className="tm-tick-lbl"
                  data-major={t.major || undefined}
                  style={{ left: t.u * s }}
                >
                  {t.label}
                </span>
              ))}

              {/* lab: photo plates */}
              {scene.plates.map((p) => (
                <div
                  key={`p${p.slug}`}
                  className="tm-plate"
                  aria-hidden
                  data-side={p.side}
                  data-mode={lab.photos}
                  data-future={future(p.u)}
                  data-imp={p.imp}
                  data-kind={p.image.kind}
                  data-sel={selected === p.slug || undefined}
                  style={
                    {
                      left: p.x,
                      top: p.side === 0 ? p.imgTop - p.capH : p.imgTop,
                      width: p.w,
                      "--c": `var(--tm-cat-${p.cat})`,
                      "--img-h": `${p.imgH}px`,
                      "--cap-h": `${p.capH}px`,
                    } as CSSProperties
                  }
                  onClick={() => guardedSelect(p.slug)}
                >
                  <span className="tm-plate-frame">
                    <img
                      {...pictureProps(p.slug, pictureSrc(p.image, 330))}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      style={{ objectPosition: p.image.focus ?? "50% 25%" }}
                    />
                  </span>
                  <span className="tm-plate-cap">
                    <b>{p.title}</b> <i>{p.year}</i>
                  </span>
                </div>
              ))}

              {/* markers */}
              {withLeaving(scene.markers).map((m) =>
                markEl(m, m.x, m.y, m.y <= scene.axisY),
              )}

              {/* cloud hover vine: above the other portraits, beneath the
                  hovered one and its title chip */}
              <svg className="tm-vine" width={1} height={1} aria-hidden>
                <g ref={vineRef} style={{ display: "none" }}>
                  <path className="halo" pathLength={1} />
                  <path className="line" pathLength={1} />
                </g>
              </svg>
              <div className="tm-vine-lbl" ref={vineLblRef} aria-hidden>
                <b />
                <i />
              </div>

              {/* static labels */}
              {scene.labels.map((l) => (
                <div
                  key={l.slug}
                  className={l.medal ? "tm-lbl tm-medal" : "tm-lbl"}
                  aria-hidden
                  data-imp={l.imp}
                  data-dir={l.dir}
                  data-future={future(l.u)}
                  data-sel={selected === l.slug || undefined}
                  style={
                    {
                      left: l.a + l.w / 2,
                      top: l.y,
                      width: l.medal ? l.w : undefined,
                      "--c": `var(--tm-cat-${l.cat})`,
                    } as CSSProperties
                  }
                  onClick={() => guardedSelect(l.slug)}
                >
                  {l.medal ? (
                    <>
                      <span
                        className="tm-medal-img"
                        style={{ width: l.medal.d, height: l.medal.d }}
                      >
                        <img
                          {...pictureProps(
                            l.slug,
                            pictureSrc(l.medal.image, 250),
                          )}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          style={{
                            objectPosition: l.medal.image.focus ?? "50% 25%",
                          }}
                        />
                      </span>
                      <span className="tm-medal-text">
                        {l.medal.lines.map((ln, i) => (
                          <b key={i}>{ln}</b>
                        ))}
                        <i>{l.year}</i>
                      </span>
                    </>
                  ) : (
                    <>
                      <b>{l.title}</b>
                      <i>{l.year}</i>
                    </>
                  )}
                </div>
              ))}
            </div>

            <div className="tm-cross" ref={crossRef} aria-hidden />
            <div className="tm-readout" ref={readoutRef} aria-hidden />

            {filtered.length === 0 && (
              <div className="tm-empty">
                <div>
                  <p>Nothing charted here</p>
                  <span>
                    Re-enable a category or lower the importance floor to
                    bring the record back.
                  </span>
                </div>
              </div>
            )}

            {!interacted && filtered.length > 0 && (
              <div className="tm-hint" aria-hidden>
                drag to pan · scroll to zoom
              </div>
            )}
          </>
        )}
      </div>

      {/* ---- minimap ---- */}
      {!vertical && (
      <Minimap
        filtered={filtered}
        view={view}
        mode={mode}
        byCategory={lab.terrain}
        onNavigate={(o) => {
          stopAnim();
          setInteracted(true);
          setView((v) => clampView(o, v.z));
        }}
      />
      )}

      {/* ---- an open event takes over: the map greys out behind it and a
          click anywhere outside the panel closes it ---- */}
      <div
        className="tm-scrim"
        data-open={selectedEv ? true : undefined}
        onClick={() => setSelected(null)}
        aria-hidden
      />

      {/* ---- detail panel ---- */}
      <DetailPanel
        ref={panelRef}
        ev={selectedEv}
        index={selIndex}
        total={filtered.length}
        onClose={() => setSelected(null)}
        onStep={(dir) => {
          const next = filtered[selIndex + dir];
          if (next) selectSlug(next.slug);
        }}
      />
    </div>
  );
}
