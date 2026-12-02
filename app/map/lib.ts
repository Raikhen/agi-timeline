/**
 * World-coordinate machinery + scene layout for The Map.
 *
 * Time is mapped onto a single world axis u ∈ [0, 1] in one of two modes:
 *
 *  - "log": reverse-logarithmic time — position on the axis grows with the
 *    log of distance from the present, so the recent, busier years get most
 *    of the room and 1943–2011 (34 events) doesn't crush 2023–2026
 *    (~150 events) into a wall of pixels. Approximated by a fine
 *    piecewise-linear warp so the segment-based tick machinery applies.
 *  - "linear": true proportional calendar time.
 *
 * Every coordinate function takes the active mode; axis ticks are plain
 * calendar years in both.
 */

import {
  CATEGORIES,
  type Category,
  type EventImage,
  type TimelineEvent,
} from "@/lib/types";

/* ----------------------------------------------------------- time warp */

export type ScaleMode = "log" | "linear";

interface Segment {
  t0: number;
  t1: number;
  u0: number;
  u1: number;
}

const T_MIN = Date.UTC(1943, 0, 1);
// End of today (UTC): the ingest adds events daily, and anything past T_MAX is
// clamped onto the edge. Layout only runs client-side, so no hydration skew.
const T_MAX = (() => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
})();
const YEAR_MS = 365.25 * 24 * 3600 * 1000;

/**
 * Blank margin reserved at each end of the world axis, as a fraction of u.
 * At fit zoom the world spans the viewport exactly and clampView's overscroll
 * pad is deliberately zero, so without this the 1943 markers (r up to 7.5px)
 * would straddle the screen edge.
 */
export const U_PAD = 0.012;

/**
 * Reverse-log warp: u(t) = ln(A0/a) / ln(A0/TAIL), where a = T_MAX − t + TAIL
 * is "time before the present" and A0 = T_MAX − T_MIN + TAIL. TAIL keeps the
 * warp finite at the right edge and sets how hard the recent end is
 * magnified — 3 months gives the last year ~28% of the axis and 1943–1974
 * ~8%, close to the old hand-tuned density warp. Sampled into LOG_STEPS
 * linear segments (equal in u) so both modes share the segment machinery.
 */
const LOG_TAIL = YEAR_MS / 4;
const LOG_STEPS = 96;
const LOG_SEGMENTS: Segment[] = (() => {
  const A0 = T_MAX - T_MIN + LOG_TAIL;
  const uToT = (u: number) =>
    T_MAX + LOG_TAIL - A0 * Math.pow(LOG_TAIL / A0, u);
  const pad = (u: number) => U_PAD + u * (1 - 2 * U_PAD);
  const segs: Segment[] = [];
  for (let i = 0; i < LOG_STEPS; i++) {
    segs.push({
      t0: i === 0 ? T_MIN : uToT(i / LOG_STEPS),
      t1: i === LOG_STEPS - 1 ? T_MAX : uToT((i + 1) / LOG_STEPS),
      u0: pad(i / LOG_STEPS),
      u1: pad((i + 1) / LOG_STEPS),
    });
  }
  return segs;
})();

/** Linear mode is just the trivial one-segment warp. */
const LINEAR_SEGMENTS: Segment[] = [
  { t0: T_MIN, t1: T_MAX, u0: U_PAD, u1: 1 - U_PAD },
];

function segments(mode: ScaleMode): Segment[] {
  return mode === "linear" ? LINEAR_SEGMENTS : LOG_SEGMENTS;
}

export function timeToU(t: number, mode: ScaleMode): number {
  const tc = Math.min(Math.max(t, T_MIN), T_MAX);
  for (const e of segments(mode)) {
    if (tc <= e.t1) return e.u0 + ((tc - e.t0) / (e.t1 - e.t0)) * (e.u1 - e.u0);
  }
  return 1 - U_PAD;
}

export function dateToU(iso: string, mode: ScaleMode): number {
  const [y, m, d] = iso.split("-").map(Number);
  return timeToU(Date.UTC(y, (m || 1) - 1, d || 1), mode);
}

export function uToTime(u: number, mode: ScaleMode): number {
  // Clamp into the padded range so the blank margins read as T_MIN / T_MAX
  // instead of extrapolating past them.
  const uc = Math.min(Math.max(u, U_PAD), 1 - U_PAD);
  for (const e of segments(mode)) {
    if (uc <= e.u1) return e.t0 + ((uc - e.u0) / (e.u1 - e.u0)) * (e.t1 - e.t0);
  }
  return T_MAX;
}

function segAtU(u: number, mode: ScaleMode): Segment {
  const segs = segments(mode);
  for (const e of segs) if (u <= e.u1) return e;
  return segs[segs.length - 1];
}

/** Local pixel density of calendar time at world position u, scale s px/unit. */
export function pxPerYearAt(u: number, s: number, mode: ScaleMode): number {
  const seg = segAtU(u, mode);
  const years = (seg.t1 - seg.t0) / YEAR_MS;
  return (s * (seg.u1 - seg.u0)) / years;
}

/* ------------------------------------------------------------------ ticks */

export interface Tick {
  u: number;
  label: string;
  major: boolean;
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const YEAR_STEPS = [1, 2, 5, 10, 20, 50];
const MONTH_STEPS = [1, 3, 6];

/**
 * Axis ticks for the world range [uFrom, uTo] at scale `s` px/unit.
 * Density adapts per warp segment, because px-per-year differs across it.
 * Labels are plain years (or "Mar ’23" when a month is wider than MIN_PX).
 */
export function genTicks(
  uFrom: number,
  uTo: number,
  s: number,
  mode: ScaleMode,
): Tick[] {
  const ticks: Tick[] = [];
  const MIN_PX = 82;

  for (const seg of segments(mode)) {
    if (seg.u1 < uFrom || seg.u0 > uTo) continue;
    const segYears = (seg.t1 - seg.t0) / YEAR_MS;
    const pxPerYear = (s * (seg.u1 - seg.u0)) / segYears;

    let placed = false;
    for (const m of MONTH_STEPS) {
      if ((pxPerYear * m) / 12 >= MIN_PX) {
        const d0 = new Date(seg.t0);
        let y = d0.getUTCFullYear();
        let mo = Math.ceil(d0.getUTCMonth() / m) * m;
        for (;;) {
          if (mo >= 12) {
            y += Math.floor(mo / 12);
            mo = mo % 12;
          }
          const t = Date.UTC(y, mo, 1);
          if (t > seg.t1) break;
          if (t >= seg.t0) {
            const u = timeToU(t, mode);
            if (u >= uFrom && u <= uTo) {
              ticks.push({
                u,
                label: mo === 0 ? String(y) : `${MONTHS_SHORT[mo]} ’${String(y).slice(2)}`,
                major: mo === 0,
              });
            }
          }
          mo += m;
        }
        placed = true;
        break;
      }
    }
    if (!placed) {
      let step = YEAR_STEPS[YEAR_STEPS.length - 1];
      for (const st of YEAR_STEPS) {
        if (st * pxPerYear >= MIN_PX) {
          step = st;
          break;
        }
      }
      const y0 = new Date(seg.t0).getUTCFullYear();
      const y1 = new Date(seg.t1).getUTCFullYear();
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
        const t = Date.UTC(y, 0, 1);
        if (t < seg.t0 || t > seg.t1) continue;
        const u = timeToU(t, mode);
        if (u < uFrom || u > uTo) continue;
        ticks.push({ u, label: String(y), major: y % (step * 5) === 0 });
      }
    }
  }

  // Dedupe ticks that land too close across segment boundaries.
  ticks.sort((a, b) => a.u - b.u);
  const out: Tick[] = [];
  for (const t of ticks) {
    const prev = out[out.length - 1];
    if (prev && (t.u - prev.u) * s < 48) continue;
    out.push(t);
  }
  return out;
}

/** A sparse year scale for the minimap: plain years, min Δu spacing. */
export function minimapScale(mode: ScaleMode): Tick[] {
  const candidates = [
    1950, 1960, 1970, 1980, 1990, 2000, 2010, 2015,
    2018, 2020, 2022, 2023, 2024, 2025, 2026,
  ];
  const out: Tick[] = [];
  for (const y of candidates) {
    const u = timeToU(Date.UTC(y, 0, 1), mode);
    const prev = out[out.length - 1];
    if (prev && u - prev.u < 0.052) continue;
    out.push({ u, label: String(y), major: false });
  }
  return out;
}

/* ------------------------------------------------------------- formatting */

/** Honor date_precision: year → "1956", month → "March 2023", day → full. */
export function fmtEventDate(ev: Pick<TimelineEvent, "date" | "date_precision">): string {
  const [y, m, d] = ev.date.split("-").map(Number);
  if (ev.date_precision === "year") return String(y);
  if (ev.date_precision === "month") return `${MONTHS_LONG[(m || 1) - 1]} ${y}`;
  return `${MONTHS_LONG[(m || 1) - 1]} ${d}, ${y}`;
}

export function eventYear(ev: Pick<TimelineEvent, "date">): string {
  return ev.date.slice(0, 4);
}

/** Cursor readout: precision follows the local px-per-year at that point. */
export function fmtCursorDate(u: number, s: number, mode: ScaleMode): string {
  const ppy = pxPerYearAt(u, s, mode);
  const dt = new Date(uToTime(u, mode));
  const y = dt.getUTCFullYear();
  if (ppy >= 2600) return `${MONTHS_SHORT[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${y}`;
  if (ppy >= 300) return `${MONTHS_SHORT[dt.getUTCMonth()]} ${y}`;
  return String(y);
}

/* ---------------------------------------------------------------- labels */

export const CAT_LABEL: Record<Category, string> = {
  capabilities: "Capabilities",
  safety: "Safety",
  governance: "Governance",
  industry: "Industry",
  research: "Research",
  culture: "Culture",
};

export const IMP_LABEL: Record<number, string> = {
  5: "Textbook",
  4: "Major",
  3: "Notable",
  2: "Context",
  1: "Footnote",
};

export const SOURCE_TYPE_LABEL: Record<string, string> = {
  official: "Official",
  news: "News",
  paper: "Paper",
  blog: "Blog",
  tweet: "Post",
  wiki: "Wiki",
};

export const PLATFORM_LABEL: Record<string, string> = {
  x: "on X",
  substack: "on Substack",
  blog: "on their blog",
  news: "in the press",
  other: "",
};

/** Minimum importance eligible for a static label at zoom factor z. */
export function labelTier(z: number): number {
  if (z >= 18) return 1;
  if (z >= 10) return 2;
  if (z >= 5) return 3;
  if (z >= 1.8) return 4;
  return 5;
}

/* ----------------------------------------------------------- scene layout
 *
 * One pure pass turns the filtered events into a fully collision-resolved
 * scene at the current scale: beeswarm marker rows around a single axis and
 * label chips fitted into horizontal tracks above/below the swarm (leader
 * lines reserved so nothing is crossed). Anything that doesn't fit is
 * dropped, in strict importance-then-recency priority. Deterministic for a
 * given input. Reactions live exclusively in the detail panel.
 */

export interface SceneMarker {
  ev: TimelineEvent;
  u: number;
  x: number;
  y: number;
  r: number;
  labeled: boolean;
  /** Lab "dots": the marker itself is drawn as a round photograph. */
  photo?: boolean;
}

export interface SceneLabel {
  slug: string;
  cat: Category;
  imp: number;
  u: number;
  title: string;
  year: string;
  /** Left edge, vertical center, width of the chip. */
  a: number;
  y: number;
  w: number;
  /** Which way the chip hangs off its leader: 0 = centered on it. */
  dir: -1 | 0 | 1;
  /** Medallion labels: round picture + wrapped title. */
  medal?: { image: EventImage; d: number; lines: string[] };
}

export interface ScenePlate {
  slug: string;
  cat: Category;
  imp: number;
  u: number;
  title: string;
  year: string;
  image: EventImage;
  /** 0 = band above the axis, 1 = band below. */
  side: 0 | 1;
  /** Center x; top of the picture; picture size. */
  x: number;
  imgTop: number;
  w: number;
  imgH: number;
  capH: number;
}

/** A connector from a marker to its label or picture, as an SVG path. */
export interface SceneLeader {
  key: string;
  cat: Category;
  u: number;
  d: string;
  /** Leaders to pictures take the category hue; label leaders stay grey. */
  tint: boolean;
}

export interface Scene {
  markers: SceneMarker[];
  labels: SceneLabel[];
  plates: ScenePlate[];
  leaders: SceneLeader[];
  axisY: number;
  /** Cloud: how far the portraits had to shrink to pack (1 = not at all). */
  scale: number;
}

export type PhotoMode = "off" | "plates" | "strip" | "medals" | "dots";
export type LineStyle = "straight" | "curve" | "elbow" | "arc" | "vine";

export interface SceneOpts {
  /** Active time-scale mode. */
  mode: ScaleMode;
  /** World scale, px per unit. */
  s: number;
  /** Stage size. */
  w: number;
  h: number;
  /** Height of the top tick ruler. */
  axisH: number;
  /** Minimum importance eligible for a static label. */
  tier: number;
  /** Lab: how events that have a picture show it on the map. */
  photos?: PhotoMode;
  /** Lab: leader shape. Anything but "straight" hangs labels off their
   *  leaders like flags. */
  lines?: LineStyle;
  /** Lab: "hover" places no static labels at all — titles show on hover. */
  labels?: "auto" | "hover";
  /** Cloud: fixed size factor for the portraits (default: from stage area). */
  fit?: number;
  selectedSlug: string | null;
  measureUi: (text: string, px: number, weight: number) => number;
  measureMono: (text: string, px: number) => number;
}

const MARKER_R: Record<number, number> = { 1: 2.5, 2: 3, 3: 4, 4: 5.5, 5: 7.5 };
/** Beeswarm vertical offsets from the axis, tried in order. */
const SWARM_OFFSETS = [0, -13, 13, -26, 26, -39, 39];
const SWARM_ZONE = 48; // half-height of the marker band
const LABEL_ROW_H = 21; // minimum row pitch; rows spread wider when room allows
const MAX_LABEL_ROWS = 6;
const LABEL_GAP = 14; // min horizontal gap between label chips
const LEADER_HALF = 5; // half-width of the sliver a leader reserves
/** Curved leaders: how far sideways the label hangs, per style. */
const HOOK: Record<LineStyle, number> = {
  straight: 0,
  curve: 16,
  elbow: 14,
  arc: 30,
  vine: 26,
};
/** Lab "dots": radius of a marker drawn as a photograph. */
const PHOTO_R: Record<number, number> = { 1: 8, 2: 9, 3: 12, 4: 16, 5: 22 };
/** Cloud (textless dots): radius by importance — area grows ~2.5x a step. */
const CLOUD_R: Record<number, number> = { 1: 5, 2: 8, 3: 12, 4: 19, 5: 32 };
const MEDAL_ROWS = 3; // label rows a medallion spans

interface Interval {
  a: number;
  b: number;
  /** Set for label intervals — a leader may pass behind its own label. */
  slug?: string;
}

function fits(
  row: Interval[],
  x0: number,
  x1: number,
  ignoreSlug?: string,
): boolean {
  for (const iv of row) {
    if (ignoreSlug !== undefined && iv.slug === ignoreSlug) continue;
    if (x0 < iv.b && x1 > iv.a) return false;
  }
  return true;
}

const f1 = (n: number) => n.toFixed(1);

/** Straight vertical connector. */
function lineV(x: number, y1: number, y2: number): string {
  return `M${f1(x)},${f1(y1)}L${f1(x)},${f1(y2)}`;
}
/** Leaves (x1,y1) vertically, arrives at (x2,y2) horizontally. */
function curveToSide(x1: number, y1: number, x2: number, y2: number): string {
  return `M${f1(x1)},${f1(y1)}C${f1(x1)},${f1(y1 + (y2 - y1) * 0.7)} ${f1(x1)},${f1(y2)} ${f1(x2)},${f1(y2)}`;
}
/** Vertical run, a tight rounded corner, then a short horizontal. */
function elbow(x1: number, y1: number, x2: number, y2: number): string {
  const r = Math.min(9, Math.abs(x2 - x1), Math.abs(y2 - y1));
  const sy = Math.sign(y2 - y1);
  const sx = Math.sign(x2 - x1);
  return `M${f1(x1)},${f1(y1)}L${f1(x1)},${f1(y2 - sy * r)}Q${f1(x1)},${f1(y2)} ${f1(x1 + sx * r)},${f1(y2)}L${f1(x2)},${f1(y2)}`;
}
/** One even bend across the whole run. */
function arc(x1: number, y1: number, x2: number, y2: number): string {
  return `M${f1(x1)},${f1(y1)}Q${f1(x1)},${f1(y2)} ${f1(x2)},${f1(y2)}`;
}
/** S-curve, vertical at both ends. */
function curveS(x1: number, y1: number, x2: number, y2: number): string {
  const ym = (y1 + y2) / 2;
  return `M${f1(x1)},${f1(y1)}C${f1(x1)},${f1(ym)} ${f1(x2)},${f1(ym)} ${f1(x2)},${f1(y2)}`;
}

/**
 * Centers for items that want to sit at `desired` (ascending) but must stay
 * `step` apart and in order: least-squares displacement by pooling adjacent
 * violators, then clamped into [lo, hi].
 */
function spreadApart(
  desired: number[],
  step: number,
  lo: number,
  hi: number,
): number[] {
  const blocks: Array<{ sum: number; n: number }> = [];
  desired.forEach((d, i) => {
    blocks.push({ sum: d - i * step, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.n <= b.sum / b.n) break;
      a.sum += b.sum;
      a.n += b.n;
      blocks.pop();
    }
  });
  const out: number[] = [];
  for (const b of blocks)
    for (let k = 0; k < b.n; k++) out.push(b.sum / b.n + out.length * step);
  const n = out.length;
  for (let i = 0; i < n; i++) out[i] = Math.max(out[i], lo + i * step);
  for (let i = n - 1; i >= 0; i--)
    out[i] = Math.min(out[i], hi - (n - 1 - i) * step);
  return out;
}

/** Greedy word wrap into at most `maxLines` lines, ellipsis on overflow. */
function wrapLines(
  text: string,
  maxW: number,
  maxLines: number,
  measure: (t: string) => number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (cur && measure(next) > maxW) {
      if (lines.length === maxLines - 1) {
        let last = `${cur}…`;
        while (measure(last) > maxW && last.length > 4)
          last = `${last.slice(0, -2).trimEnd()}…`;
        lines.push(last);
        return lines;
      }
      lines.push(cur);
      cur = words[i];
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

const byPriority = (a: SceneMarker, b: SceneMarker) =>
  b.ev.importance !== a.ev.importance
    ? b.ev.importance - a.ev.importance
    : b.ev.date < a.ev.date
      ? -1
      : 1;

export function layoutScene(events: TimelineEvent[], o: SceneOpts): Scene {
  const axisY = o.axisH + (o.h - o.axisH) * 0.5;
  const half = (o.h - o.axisH) * 0.5;
  const photos: PhotoMode = o.photos ?? "off";
  const lines: LineStyle = o.lines ?? "straight";
  const curve = lines !== "straight";
  const hook = HOOK[lines];
  const dots = photos === "dots";
  const textless = o.labels === "hover";
  // Photograph markers are far bigger than dots, so the swarm gets more room
  // — and with no labels to leave space for, the whole stage.
  const zone = !dots
    ? SWARM_ZONE
    : textless
      ? half - 10
      : Math.max(SWARM_ZONE, Math.min(108, half * 0.36));

  /* ---- markers: beeswarm around the axis ---- */
  const swarmLast: Array<{ x: number; r: number }> = SWARM_OFFSETS.map(() => ({
    x: -Infinity,
    r: 0,
  }));
  const markers: SceneMarker[] = [];
  const bySlug = new Map<string, SceneMarker>();
  const nOffsets = half >= SWARM_ZONE + 30 ? SWARM_OFFSETS.length : 5;
  for (const ev of events) {
    const u = dateToU(ev.date, o.mode);
    const x = u * o.s;
    const r = MARKER_R[ev.importance] ?? 4;
    let idx = -1;
    for (let i = 0; i < nOffsets; i++) {
      const last = swarmLast[i];
      if (x - last.x >= r + last.r + 5) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      idx = 0;
      for (let i = 1; i < nOffsets; i++)
        if (swarmLast[i].x < swarmLast[idx].x) idx = i;
    }
    swarmLast[idx] = { x, r };
    const m: SceneMarker = {
      ev,
      u,
      x,
      y: axisY + SWARM_OFFSETS[idx],
      r,
      labeled: false,
    };
    markers.push(m);
    bySlug.set(ev.slug, m);
  }

  const leaders: SceneLeader[] = [];
  let packScale = 1;
  const eligible = (m: SceneMarker) =>
    m.ev.importance >= o.tier || m.ev.slug === o.selectedSlug;

  // Dots: every event that would get a label and has a picture becomes a
  // photograph on the line itself. Sizes now differ too much for fixed swarm
  // rows, so pack circles instead — biggest first, each as close to the axis
  // as the ones already placed allow.
  if (dots) {
    // Textless: every marker is sized by importance (radius linear in the
    // score), shrunk a little on small stages so the cloud still fits.
    const fit =
      o.fit ?? clamp(Math.sqrt((o.w * half * 2) / 820000), 0.62, 1.15);
    for (const m of markers) {
      if (textless) {
        m.r = (CLOUD_R[m.ev.importance] ?? 12) * fit;
        m.photo = m.ev.image != null;
      } else if (m.ev.image != null && eligible(m)) {
        m.r = PHOTO_R[m.ev.importance] ?? 12;
        m.photo = true;
      }
    }
    // Pack; if a column is too full for some circle, shrink everything a
    // notch and pack again rather than let circles pile up on the axis.
    const base = markers.map((m) => m.r);
    const order = [...markers].sort((a, b) => b.r - a.r || a.x - b.x);
    const CELL = 96; // > two radii + pad, so neighbours are one cell away
    const STEP = 4;
    const pad = textless ? 4.5 : 2.5;
    for (let attempt = 0, k = 1; attempt < 8; attempt++, k *= 0.9) {
      if (attempt > 0) markers.forEach((m, i) => (m.r = base[i] * k));
      // Cloud: a big portrait at either end of the record is nudged inward
      // so it never runs off the edge of the world.
      if (textless)
        for (const m of markers)
          m.x = clamp(m.u * o.s, m.r + 6, Math.max(m.r + 6, o.s - m.r - 6));
      // Placed circles, bucketed by x so each test only sees its neighbours.
      const grid = new Map<number, SceneMarker[]>();
      let misses = 0;
      for (const m of order) {
        const c = Math.floor(m.x / CELL);
        const near = [
          ...(grid.get(c - 1) ?? []),
          ...(grid.get(c) ?? []),
          ...(grid.get(c + 1) ?? []),
        ];
        let y = axisY;
        let found = false;
        search: for (let n = 0; n * STEP + m.r <= zone || n === 0; n++) {
          for (const sgn of n === 0 ? [1] : [-1, 1]) {
            const ty = axisY + sgn * n * STEP;
            let ok = true;
            for (const p of near) {
              const lim = p.r + m.r + pad;
              const dx = p.x - m.x;
              if (dx >= lim || dx <= -lim) continue;
              const dy = p.y - ty;
              if (dx * dx + dy * dy < lim * lim) {
                ok = false;
                break;
              }
            }
            if (ok) {
              y = ty;
              found = true;
              break search;
            }
          }
        }
        if (!found) misses++;
        m.y = y;
        const cell = grid.get(c);
        if (cell) cell.push(m);
        else grid.set(c, [m]);
      }
      packScale = k;
      if (misses === 0 || !textless) break;
    }
  }

  /* ---- geometry of the label tracks ---- */
  // First label row center, from axis: clear daylight between the marker
  // swarm and the text band. Shrinks back toward the swarm when the stage is
  // too short to afford it.
  const labelBase = zone + clamp(half - zone - 3 * LABEL_ROW_H, 14, 34);
  const EDGE = 12; // keep-out at the stage top/bottom

  /* ---- pictures in bands along the stage edges (plates / strip) ---- */
  const banded = photos === "plates" || photos === "strip";
  const plateDims =
    !banded || half < 250
      ? null
      : half < 320
        ? { w: 124, imgH: 78, capH: 50 }
        : photos === "strip"
          ? { w: 140, imgH: 90, capH: 52 }
          : { w: 164, imgH: 102, capH: 52 };
  const PLATE_GAP = 14;
  const PLATE_EDGE = 8;
  const plateBand = plateDims
    ? PLATE_EDGE + plateDims.capH + plateDims.imgH + 10
    : 0;
  const plates: ScenePlate[] = [];
  const pictured = new Set<string>();
  // Leader slivers the plates need kept clear in every label row, per side.
  const plateLeaders: number[][] = [[], []];
  const mkPlate = (m: SceneMarker, side: 0 | 1, cx: number): ScenePlate => {
    const { w, imgH, capH } = plateDims!;
    return {
      slug: m.ev.slug,
      cat: m.ev.category,
      imp: m.ev.importance,
      u: m.u,
      title: m.ev.title,
      year: eventYear(m.ev),
      image: m.ev.image!,
      side,
      x: cx,
      imgTop:
        side === 0
          ? o.axisH + PLATE_EDGE + capH
          : o.h - PLATE_EDGE - capH - imgH,
      w,
      imgH,
      capH,
    };
  };
  const withPicture = () =>
    markers.filter((m) => m.ev.image != null && eligible(m)).sort(byPriority);

  if (plateDims && photos === "plates") {
    const occ: Interval[][] = [[], []];
    const { w, imgH } = plateDims;
    // The picture may slide sideways under its (vertical) leader, as long as
    // the leader still lands on it.
    const slides = [0, -0.2, 0.2, -0.4, 0.4].map((f) => f * w);
    for (const m of withPicture()) {
      const lean = m.y > axisY ? 1 : m.y < axisY ? 0 : -1;
      const first = lean >= 0 ? lean : occ[0].length <= occ[1].length ? 0 : 1;
      let done = false;
      for (const side of [first, 1 - first] as Array<0 | 1>) {
        for (const dx of slides) {
          let cx = m.x + dx;
          cx = Math.min(Math.max(cx, w / 2 + 10), o.s - 10 - w / 2);
          if (Math.abs(cx - m.x) > w / 2 - 8) continue;
          const a = cx - w / 2 - PLATE_GAP / 2;
          const b = cx + w / 2 + PLATE_GAP / 2;
          if (!fits(occ[side], a, b)) continue;
          occ[side].push({ a, b });
          const p = mkPlate(m, side, cx);
          plates.push(p);
          leaders.push({
            key: m.ev.slug,
            cat: m.ev.category,
            u: m.u,
            tint: true,
            d:
              side === 0
                ? lineV(m.x, p.imgTop + imgH, m.y - m.r - 3)
                : lineV(m.x, m.y + m.r + 3, p.imgTop),
          });
          pictured.add(m.ev.slug);
          plateLeaders[side].push(m.x);
          m.labeled = true;
          done = true;
          break;
        }
        if (done) break;
      }
    }
  }

  // Strip: one row of pictures along the top, in date order, each as close
  // to its event as its neighbours allow, tied down by an S-curve. The top
  // half belongs to the curves; text labels go below the axis.
  if (plateDims && photos === "strip") {
    const { w, imgH } = plateDims;
    const step = w + PLATE_GAP;
    const lo = w / 2 + 10;
    const hi = o.s - 10 - w / 2;
    const maxDrift = step * 1.5;
    let chosen: SceneMarker[] = [];
    let centers: number[] = [];
    for (const m of withPicture()) {
      if ((chosen.length + 1) * step > hi - lo + step) break;
      const trial = [...chosen, m].sort((p, q) => p.x - q.x);
      const cs = spreadApart(
        trial.map((t) => t.x),
        step,
        lo,
        hi,
      );
      if (trial.some((t, i) => Math.abs(cs[i] - t.x) > maxDrift)) continue;
      chosen = trial;
      centers = cs;
    }
    chosen.forEach((m, i) => {
      const p = mkPlate(m, 0, centers[i]);
      plates.push(p);
      leaders.push({
        key: m.ev.slug,
        cat: m.ev.category,
        u: m.u,
        tint: true,
        d: curve
          ? curveS(p.x, p.imgTop + imgH, m.x, m.y - m.r - 3)
          : `M${f1(p.x)},${f1(p.imgTop + imgH)}L${f1(m.x)},${f1(m.y - m.r - 3)}`,
      });
      pictured.add(m.ev.slug);
      m.labeled = true;
    });
  }

  const stripOn = photos === "strip" && plateDims !== null;
  const rowsFor = (room: number) =>
    Math.max(
      1,
      Math.min(
        MAX_LABEL_ROWS,
        Math.floor((room - labelBase - EDGE) / LABEL_ROW_H) + 1,
      ),
    );
  const band = photos === "plates" ? plateBand : 0;
  const rowsAbove = stripOn ? 0 : rowsFor(axisY - o.axisH - band);
  const rowsBelow = rowsFor(o.h - axisY - band);
  // Spread the rows across the room each side actually has, rather than
  // stacking them at minimum pitch against the swarm — on tall stages the
  // label band breathes over the whole half instead of hugging the axis.
  const gapFor = (room: number, rows: number) =>
    rows > 1
      ? Math.max(LABEL_ROW_H, (room - labelBase - EDGE) / (rows - 1))
      : LABEL_ROW_H;
  const gapAbove = gapFor(axisY - o.axisH - band, rowsAbove);
  const gapBelow = gapFor(o.h - axisY - band, rowsBelow);

  // occupied[side][row] — side 0 = above, 1 = below. Row arrays hold label
  // intervals and reserved leader slivers.
  const occupied: Interval[][][] = [
    Array.from({ length: rowsAbove }, () => []),
    Array.from({ length: rowsBelow }, () => []),
  ];
  for (const side of [0, 1])
    for (const x of plateLeaders[side])
      for (const row of occupied[side])
        row.push({ a: x - LEADER_HALF, b: x + LEADER_HALF });
  const labelRowY = (side: number, row: number) =>
    side === 0
      ? axisY - labelBase - row * gapAbove
      : axisY + labelBase + row * gapBelow;

  /* ---- labels: importance desc, then recency desc ---- */
  const candidates = textless
    ? []
    : markers
        .filter((m) => m.ev.importance >= o.tier && !pictured.has(m.ev.slug))
        .sort(byPriority);
  // Selected event's label is always attempted first.
  if (o.selectedSlug) {
    const sel = bySlug.get(o.selectedSlug);
    if (sel && !textless && !pictured.has(sel.ev.slug)) {
      const i = candidates.indexOf(sel);
      if (i > 0) {
        candidates.splice(i, 1);
        candidates.unshift(sel);
      } else if (i === -1) {
        candidates.unshift(sel);
      }
    }
  }

  const labels: SceneLabel[] = [];
  const canMedal =
    photos === "medals" &&
    Math.max(occupied[0].length, occupied[1].length) >= MEDAL_ROWS;
  for (const m of candidates) {
    const big = m.ev.importance === 5;
    const fontPx = big ? 13 : 12;
    const fontWt = big ? 600 : 500;
    const yearW = o.measureMono(eventYear(m.ev), 9.5);

    // A medallion — round picture with the title wrapped beside it — when
    // the event has a picture and there's a three-row block to hold it.
    let medal: SceneLabel["medal"];
    let title = m.ev.title;
    let w: number;
    let span = 1;
    if (canMedal && m.ev.image != null) {
      const d = big ? 58 : 50;
      const lines = wrapLines(title, 150, 3, (t) => o.measureUi(t, 12, fontWt));
      const textW = Math.max(
        ...lines.map((l) => o.measureUi(l, 12, fontWt)),
        yearW,
      );
      medal = { image: m.ev.image, d, lines };
      w = d + 9 + textW + 16;
      span = MEDAL_ROWS;
    } else {
      let titleW = o.measureUi(title, fontPx, fontWt);
      // Never let a single label exceed the viewport: truncate with ellipsis.
      const maxTitleW = o.w - 32 - 7 - yearW;
      while (titleW > maxTitleW && title.length > 12) {
        const ratio = Math.min(0.94, maxTitleW / titleW);
        title = `${title.replace(/…$/, "").slice(0, Math.floor(title.length * ratio) - 1).trimEnd()}…`;
        titleW = o.measureUi(title, fontPx, fontWt);
      }
      w = titleW + 7 + yearW + 14;
    }

    // Horizontal placements to try, in order: [left edge, direction].
    const options: Array<[number, -1 | 0 | 1]> = [];
    if (curve) {
      const right: [number, 1] = [m.x + hook, 1];
      const left: [number, -1] = [m.x - hook - w, -1];
      // Hang toward the middle of the world so edge labels stay on screen.
      if (m.x > o.s * 0.5) options.push(left, right);
      else options.push(right, left);
    } else if (medal) {
      options.push([m.x - medal.d / 2, 1]);
      options.push([m.x + medal.d / 2 - w, -1]);
    } else {
      // Shift labels of events near the world's edges inward (as far as the
      // leader still lands inside the chip) so they don't clip at fit zoom.
      const maxShift = Math.max(0, w / 2 - 8);
      let lx = Math.min(Math.max(m.x, w / 2 + 4), o.s - 4 - w / 2);
      lx = Math.min(Math.max(lx, m.x - maxShift), m.x + maxShift);
      options.push([lx - w / 2, 0]);
    }

    // Prefer the side the marker leans toward; on-axis markers prefer above.
    const prefSide = m.y > axisY ? 1 : 0;
    let placed = false;
    // First pass: the leader must pass cleanly through nearer rows. Flag
    // labels hang over their neighbours' markers, so with curved leaders a
    // second pass lets a leader run behind a chip rather than drop the label.
    outer: for (const strict of curve ? [true, false] : [true])
    for (let row = 0; row < MAX_LABEL_ROWS && !placed; row++) {
      for (const side of [prefSide, 1 - prefSide]) {
        const rows = occupied[side];
        if (row + span > rows.length) continue;
        let clear = true;
        for (let k = 0; strict && k < row; k++) {
          if (!fits(rows[k], m.x - LEADER_HALF, m.x + LEADER_HALF)) {
            clear = false;
            break;
          }
        }
        if (!clear) continue;
        // A medallion is taller than its rows: keep it inside the stage.
        if (medal) {
          const yc = labelRowY(side, row + (span - 1) / 2);
          if (yc - medal.d / 2 < o.axisH + 6 || yc + medal.d / 2 > o.h - 6)
            continue;
        }
        for (const [a, dir] of options) {
          const b = a + w;
          if (a < 4 || b > o.s - 4) continue;
          // With a curved leader the chip's own rows must also be clear
          // between the marker and the chip.
          const ra = curve ? Math.min(a, m.x - LEADER_HALF) : a;
          const rb = curve ? Math.max(b, m.x + LEADER_HALF) : b;
          let free = true;
          for (let k = row; k < row + span; k++) {
            if (!fits(rows[k], ra - LABEL_GAP / 2, rb + LABEL_GAP / 2)) {
              free = false;
              break;
            }
          }
          if (!free) continue;
          for (let k = row; k < row + span; k++)
            rows[k].push({
              a: ra - LABEL_GAP / 2,
              b: rb + LABEL_GAP / 2,
              slug: m.ev.slug,
            });
          for (let k = 0; k < row; k++)
            rows[k].push({ a: m.x - LEADER_HALF, b: m.x + LEADER_HALF });
          const y = labelRowY(side, row + (span - 1) / 2);
          const blockH = medal ? medal.d : 20;
          const from = side === 0 ? m.y - m.r - 3 : m.y + m.r + 3;
          let d: string;
          if (lines === "vine") {
            // Lands on the underside of the chip (or the medallion's base),
            // on the side facing the axis.
            const ex = medal
              ? dir === 1
                ? a + medal.d / 2
                : b - medal.d / 2
              : dir === 1
                ? a + 12
                : b - 12;
            d = curveS(m.x, from, ex, side === 0 ? y + blockH / 2 : y - blockH / 2);
          } else if (curve) {
            const end = dir === 1 ? a : b;
            d =
              lines === "elbow"
                ? elbow(m.x, from, end, y)
                : lines === "arc"
                  ? arc(m.x, from, end, y)
                  : curveToSide(m.x, from, end, y);
          } else if (medal) {
            const cx = dir === 1 ? a + medal.d / 2 : b - medal.d / 2;
            d = lineV(cx, from, side === 0 ? y + blockH / 2 : y - blockH / 2);
          } else {
            d = lineV(m.x, from, side === 0 ? y + 10 : y - 10);
          }
          leaders.push({
            key: m.ev.slug,
            cat: m.ev.category,
            u: m.u,
            tint: !!medal,
            d,
          });
          labels.push({
            slug: m.ev.slug,
            cat: m.ev.category,
            imp: m.ev.importance,
            u: m.u,
            title,
            year: eventYear(m.ev),
            a,
            y,
            w,
            dir,
            medal,
          });
          m.labeled = true;
          placed = true;
          break outer;
        }
      }
    }
  }

  return { markers, labels, plates, leaders, axisY, scale: packScale };
}

/* ------------------------------------------------------------ lab config
 *
 * Experimental visuals. Every option lives in the URL, so a link is a
 * version: /?photos=strip&lines=curve&eras=strip
 */

export interface LabConfig {
  photos: PhotoMode;
  lines: LineStyle;
  terrain: boolean;
  eras: "off" | "bands" | "strip";
  /** Play the record in once on arrival. */
  motion: boolean;
  /** "hover": no static labels; titles appear on hover. */
  labels: "auto" | "hover";
  /** Cloud: what a dot with no picture shows instead. */
  fallback: Fallback;
  /**
   * How dots come and go when the filters change. "pop": they shrink away
   * and spring in, staggered in date order; "fade": they fade in place;
   * "off": the map just redraws.
   */
  shift: ShiftStyle;
}

export type ShiftStyle = "pop" | "fade" | "off";
const SHIFT_STYLES = ["pop", "fade", "off"] as const;
export type Fallback = "glyph" | "year" | "rings" | "plain";
const FALLBACKS = ["glyph", "year", "rings", "plain"] as const;

/** One line-drawn sign per category (24 x 24, stroked). */
export const CAT_GLYPH: Record<Category, string> = {
  capabilities: "M13 2.5 4.5 14H11l-1 7.5L18.5 10H12z",
  safety: "M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6z",
  governance: "M3 9.5 12 4l9 5.5M5.5 10v8M10 10v8M14 10v8M18.5 10v8M3 20.5h18",
  industry: "M5 20v-6M12 20V5M19 20v-10M2.5 20.5h19",
  research:
    "M9 3h6M10 3v6.5L4.8 19a1.4 1.4 0 0 0 1.3 2h11.8a1.4 1.4 0 0 0 1.3-2L14 9.5V3M7.5 15h9",
  culture: "M4 5h16v11H10.5L6 20v-4H4z",
};

/** What a bare URL shows: the portrait cloud. */
export const LAB_DEFAULT: LabConfig = {
  photos: "dots",
  lines: "vine",
  terrain: true,
  eras: "strip",
  motion: true,
  labels: "hover",
  fallback: "glyph",
  shift: "pop",
};

/** The retired "River" look, which the other archived versions vary. */
const RIVER: LabConfig = { ...LAB_DEFAULT, photos: "medals", labels: "auto" };

const PHOTO_MODES = ["off", "plates", "strip", "medals", "dots"] as const;
const LINE_STYLES = ["straight", "curve", "elbow", "arc", "vine"] as const;
const ERA_MODES = ["off", "bands", "strip"] as const;

const pick = <T extends string>(
  v: unknown,
  allowed: readonly T[],
  d: T,
): T =>
  typeof v === "string" && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : d;
const flag = (v: unknown, d: boolean) => (v === "1" ? true : v === "0" ? false : d);

export function parseLab(
  sp: Record<string, string | string[] | undefined>,
): LabConfig {
  const D = LAB_DEFAULT;
  return {
    photos: pick(sp.photos, PHOTO_MODES, D.photos),
    lines: pick(sp.lines, LINE_STYLES, D.lines),
    terrain: flag(sp.terrain, D.terrain),
    eras: pick(sp.eras, ERA_MODES, D.eras),
    motion: flag(sp.motion, D.motion),
    labels: pick(sp.labels, ["auto", "hover"] as const, D.labels),
    fallback: pick(sp.fallback, FALLBACKS, D.fallback),
    shift: pick(sp.shift, SHIFT_STYLES, D.shift),
  };
}

/** URL parameters for a config: only what differs from the default. */
export function labQuery(c: LabConfig): Record<string, string> {
  const D = LAB_DEFAULT;
  const q: Record<string, string> = {};
  if (c.photos !== D.photos) q.photos = c.photos;
  if (c.lines !== D.lines) q.lines = c.lines;
  if (c.terrain !== D.terrain) q.terrain = c.terrain ? "1" : "0";
  if (c.eras !== D.eras) q.eras = c.eras;
  if (c.motion !== D.motion) q.motion = c.motion ? "1" : "0";
  if (c.labels !== D.labels) q.labels = c.labels;
  if (c.fallback !== D.fallback) q.fallback = c.fallback;
  if (c.shift !== D.shift) q.shift = c.shift;
  return q;
}

export interface LabPreset {
  id: string;
  name: string;
  blurb: string;
  cfg: LabConfig;
}

export const LAB_PRESETS: LabPreset[] = [
  {
    id: "C",
    name: "Cloud",
    blurb:
      "The default: every dot is a portrait sized by importance, packed into a cloud around the axis. No text until you hover, when a vine grows out to the title. History plays in once on arrival.",
    cfg: LAB_DEFAULT,
  },
];

/** Retired experiments: still reachable by URL. */
export const LAB_ARCHIVE: LabPreset[] = [
  {
    id: "R",
    name: "River",
    blurb:
      "Portraits beside their titles on vine leaders, over the category streamgraph.",
    cfg: RIVER,
  },
  {
    id: "c",
    name: "Cloud, no terrain",
    blurb: "The portrait cloud on plain paper.",
    cfg: { ...LAB_DEFAULT, terrain: false },
  },
  {
    id: "D",
    name: "Dots",
    blurb:
      "Landmark events become photo dots on the line, with text labels; more appear as you zoom.",
    cfg: { ...RIVER, photos: "dots" },
  },
  {
    id: "S",
    name: "Strip",
    blurb: "A row of photographs along the top, tied to their events by S-curves.",
    cfg: { ...RIVER, photos: "strip", lines: "curve" },
  },
  {
    id: "P",
    name: "Plates",
    blurb: "Framed photographs along both edges on straight leaders.",
    cfg: { ...RIVER, photos: "plates", lines: "straight" },
  },
  {
    id: "1",
    name: "Sweep",
    blurb: "Earlier curve: leaves the dot vertically and sweeps sideways into the label.",
    cfg: { ...RIVER, lines: "curve" },
  },
  {
    id: "2",
    name: "Elbow",
    blurb: "Straight leaders that turn a tight rounded corner into the label.",
    cfg: { ...RIVER, lines: "elbow" },
  },
  {
    id: "3",
    name: "Arc",
    blurb: "One even bend over the whole run, labels hung further out.",
    cfg: { ...RIVER, lines: "arc" },
  },
  {
    id: "B",
    name: "Era bands",
    blurb: "Eras tint and divide the whole stage instead of sitting in a strip.",
    cfg: { ...RIVER, eras: "bands" },
  },
  {
    id: "0",
    name: "Plain",
    blurb: "The map as it is on main: no pictures, straight leaders, no terrain.",
    cfg: {
      photos: "off",
      lines: "straight",
      terrain: false,
      eras: "off",
      motion: false,
      labels: "auto",
      fallback: "plain",
      shift: "off",
    },
  },
];

/**
 * Cloud hover: a vine from a marker out to a title chip. Rises (or drops,
 * when there's no headroom) and leans toward the middle of the viewport.
 * The chip is anchored by the corner nearest the marker, so its size never
 * needs measuring.
 */
export function hoverVine(
  m: { x: number; y: number; r: number },
  o: { screenX: number; w: number; top: number },
): { d: string; x: number; y: number; dir: 1 | -1; up: boolean } {
  const dir: 1 | -1 = o.screenX > o.w * 0.5 ? -1 : 1;
  const rr = m.r * 1.12 + 2; // the hovered dot is scaled up
  const rise = 46 + m.r * 0.35;
  const up = m.y - rr - rise - 70 > o.top;
  const ex = m.x + dir * (m.r * 0.7 + 38);
  const ey = up ? m.y - rr - rise : m.y + rr + rise;
  return {
    // both ends tuck a few px under the portrait and the chip
    d: curveS(m.x, up ? m.y - rr + 6 : m.y + rr - 6, ex, up ? ey - 4 : ey + 4),
    x: ex - dir * 14,
    y: ey,
    dir,
    up,
  };
}

/* -------------------------------------------------------------- terrain
 *
 * Lab backdrop: a streamgraph of where the record is thick. Each event adds
 * a gaussian bump (wider than a marker, weighted by importance) to its
 * category's layer; layers stack symmetrically around the axis. Computed in
 * screen space at the current scale, so zooming in resolves one broad swell
 * into the separate episodes inside it.
 */

const TERRAIN_W: Record<number, number> = { 1: 0.3, 2: 0.55, 3: 1, 4: 1.8, 5: 3 };

export interface TerrainLayer {
  cat: Category;
  d: string;
}

export function terrainLayers(
  events: TimelineEvent[],
  o: { mode: ScaleMode; s: number; viewO: number; w: number; axisY: number; maxH: number },
): TerrainLayer[] {
  const STEP = 6;
  const SIGMA = 30;
  const n = Math.ceil(o.w / STEP) + 1;
  const dens = CATEGORIES.map(() => new Float32Array(n));
  const catIdx = new Map(CATEGORIES.map((c, i) => [c, i] as const));
  const x0 = o.viewO * o.s;
  for (const ev of events) {
    const ex = dateToU(ev.date, o.mode) * o.s - x0;
    if (ex < -3 * SIGMA || ex > o.w + 3 * SIGMA) continue;
    const wt = TERRAIN_W[ev.importance] ?? 1;
    const row = dens[catIdx.get(ev.category) ?? 0];
    const i0 = Math.max(0, Math.floor((ex - 3 * SIGMA) / STEP));
    const i1 = Math.min(n - 1, Math.ceil((ex + 3 * SIGMA) / STEP));
    for (let i = i0; i <= i1; i++) {
      const z = (i * STEP - ex) / SIGMA;
      row[i] += wt * Math.exp(-0.5 * z * z);
    }
  }
  // Saturating height: one landmark is a visible bump, a dense stretch
  // approaches maxH without ever exceeding it.
  const K = 26;
  const tops = new Float32Array(n);
  const scale = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let tot = 0;
    for (const row of dens) tot += row[i];
    const H = tot > 0 ? o.maxH * (1 - Math.exp(-tot / K)) : 0;
    tops[i] = o.axisY - H / 2;
    scale[i] = tot > 0 ? H / tot : 0;
  }
  const upper = Float32Array.from(tops);
  return CATEGORIES.map((cat, c) => {
    let fwd = "";
    let back = "";
    for (let i = 0; i < n; i++) {
      const x = i * STEP;
      const yT = upper[i];
      const yB = yT + dens[c][i] * scale[i];
      fwd += `${i === 0 ? "M" : "L"}${x},${yT.toFixed(1)}`;
      back = `L${x},${yB.toFixed(1)}${back}`;
      upper[i] = yB;
    }
    return { cat, d: `${fwd}${back}Z` };
  });
}

/* ------------------------------------------------------------------ eras */

export interface Era {
  from: string;
  name: string;
  note: string;
}

/** Lab: named stretches of the record. Each runs until the next one starts. */
export const ERAS: Era[] = [
  { from: "1943-01-01", name: "First ideas", note: "Neurons, Turing, Dartmouth" },
  { from: "1957-01-01", name: "Symbolic AI", note: "Perceptrons, logic, the first winter" },
  { from: "1980-01-01", name: "Expert systems & backprop", note: "A boom, a second winter" },
  { from: "1994-01-01", name: "Statistical learning", note: "Data and compute start to win" },
  { from: "2012-01-01", name: "Deep learning", note: "AlexNet to AlphaGo" },
  { from: "2017-06-01", name: "Transformers & scaling", note: "Attention, GPT-3, scaling laws" },
  { from: "2022-11-30", name: "The ChatGPT era", note: "AI goes public" },
  { from: "2025-01-01", name: "Reasoning & agents", note: "2025" },
  { from: "2026-01-01", name: "Glimmers of RSI", note: "AI starts doing AI research" },
];

/** Era spans in world u for the active mode. */
export function eraSpans(mode: ScaleMode): Array<Era & { u0: number; u1: number }> {
  return ERAS.map((e, i) => ({
    ...e,
    u0: i === 0 ? 0 : dateToU(e.from, mode),
    u1: i === ERAS.length - 1 ? 1 : dateToU(ERAS[i + 1].from, mode),
  }));
}

/**
 * Smaller rendition of an event picture. Wikimedia thumbnails carry their
 * width in the file name and only serve a fixed set of sizes; other hosts
 * are returned unchanged.
 */
export function thumbUrl(
  url: string,
  width: 120 | 250 | 330 | 500 | 960,
): string {
  // Re-hosted pictures: a 250px rendition sits beside each full one.
  if (/\/storage\/v1\/object\/public\/event-images\/[^/]+\.webp$/.test(url))
    return width <= 250 && !url.endsWith("-250.webp")
      ? url.replace(/\.webp$/, "-250.webp")
      : url;
  if (!/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(url)) return url;
  return url.replace(/\/\d+px-([^/?]+)(\?.*)?$/, `/${width}px-$1`);
}

/**
 * Where to load an event picture from at a given width. Small sizes use the
 * copy shipped with the site when there is one; the rest come from the
 * picture's own host.
 */
export function pictureSrc(
  image: EventImage,
  width: 120 | 250 | 330 | 500 | 960,
): string {
  return image.thumb && width <= 250 ? image.thumb : thumbUrl(image.url, width);
}

/* ----------------------------------------------------------------- misc */

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

export const Z_MIN = 1;
export const Z_MAX = 200;

export interface View {
  /** World u at the left edge of the viewport. */
  o: number;
  /** Zoom factor: viewport shows 1/z of the world. */
  z: number;
}

export function clampView(o: number, z: number): View {
  const zc = clamp(z, Z_MIN, Z_MAX);
  const span = 1 / zc;
  // Overscroll pad: a little breathing room past the world's edges while
  // zoomed in — but it must vanish at fit (z = 1), where span === world and
  // any nonzero pad would leave residual panning slack after FIT. Scale it
  // by (1 - span) so pad === 0 exactly when the whole world is in view.
  const pad = (0.012 / zc + 0.004) * (1 - span);
  return { o: clamp(o, -pad, 1 + pad - span), z: zc };
}

export function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}
