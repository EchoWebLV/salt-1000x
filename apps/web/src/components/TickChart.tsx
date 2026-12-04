"use client";
// Scrolling tick chart ported from yolo-1000x/components/TickChart.tsx, fed by live Phoenix Perps ticks.
import { useEffect, useRef } from "react";
import { INK, LINE, MUTED, PAGE, RAISED, SHORT, SURFACE } from "@/lib/brand";
import { clock, history, onTick } from "@/lib/phoenix-ticks";

export interface Level {
  price: number;
  title: string;
  kind: "preview" | "entry" | "bust";
}

const WINDOW_MS = 30_000;
const AXIS_H = 24;
const PAD = 16;
const LEAD = 32;
const LABEL_H = 18;
const MIN_SPAN = 0.0002;
const MID_MS = 100;
const GRID_S = [5, 10, 15, 30];
const FILL = "rgba(242,242,242,0.06)";
const LEVEL_STYLE = {
  preview: { color: SHORT, dash: [6, 4] },
  entry: { color: INK, dash: [2, 3] },
  bust: { color: SHORT, dash: [] },
} as const;

const timeFmt = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const priceFmts = new Map<number, Intl.NumberFormat>();
const fmt = (p: number, d: number) => {
  let f = priceFmts.get(d);
  if (!f) {
    priceFmts.set(
      d,
      (f = new Intl.NumberFormat("en-US", {
        minimumFractionDigits: d,
        maximumFractionDigits: d,
      }))
    );
  }
  return f.format(p);
};

function niceStep(span: number, n: number) {
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
}

export default function TickChart({
  symbol,
  levels,
  fit,
  decimals,
}: {
  symbol: string;
  levels: Level[];
  fit: number[];
  decimals: number;
}) {
  const cv = useRef<HTMLCanvasElement>(null);
  const props = useRef({ levels, fit, decimals });
  useEffect(() => {
    props.current = { levels, fit, decimals };
  });

  useEffect(() => {
    const canvas = cv.current!;
    const ctx = canvas.getContext("2d")!;
    const mono = getComputedStyle(canvas).fontFamily;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0,
      h = 0,
      dpr = 1;
    let mid = 0,
      half = 0,
      prev = 0;
    let seen = true,
      dirty = true,
      raf = 0;

    const size = () => {
      dpr = devicePixelRatio || 1;
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      dirty = true;
    };
    const ro = new ResizeObserver(size);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      seen = e.isIntersecting;
    });
    io.observe(canvas);
    const off = onTick((s) => {
      if (s === symbol.toUpperCase()) dirty = true;
    });
    size();

    const hline = (y: number, x0: number, x1: number) => {
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    };
    const label = (
      y: number,
      text: string,
      bg: string,
      x: number,
      aw: number
    ) => {
      ctx.fillStyle = bg;
      ctx.fillRect(x, y - LABEL_H / 2, aw, LABEL_H);
      ctx.fillStyle = PAGE;
      ctx.fillText(text, x + 8, y);
    };

    const draw = (now: number) => {
      const { levels, fit, decimals } = props.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = SURFACE;
      ctx.fillRect(0, 0, w, h);
      ctx.font = `11px ${mono}`;
      ctx.textBaseline = "middle";

      const all = history(symbol);
      let first = all.length;
      while (first > 0 && all[first - 1].t > now - WINDOW_MS) first--;
      first = Math.max(0, first - 1);
      const last = all.length ? all[all.length - 1].p : null;

      const aw = Math.ceil(ctx.measureText(fmt(last ?? 0, decimals)).width) + 16;
      const x1 = w - aw;
      const yb = h - AXIS_H;
      const xNow = x1 - LEAD;
      const xAt = (t: number) => xNow - ((now - t) / WINDOW_MS) * xNow;

      if (last !== null) {
        let r = (last * MIN_SPAN) / 2;
        for (let i = first; i < all.length; i++)
          r = Math.max(r, Math.abs(all[i].p - last));
        for (const p of [...levels.map((l) => l.price), ...fit])
          r = Math.max(r, Math.abs(p - last));
        if (!half || reduce) {
          mid = last;
          half = r;
        } else {
          const k = (tau: number) => 1 - Math.exp(-(now - prev) / tau);
          mid += (last - mid) * k(MID_MS);
          half += (r - half) * k(r > half ? 80 : 250);
        }
      }
      prev = now;
      const lo = mid - half,
        hi = mid + half;
      const yAt = (p: number) =>
        yb - PAD - ((p - lo) / (hi - lo)) * (yb - 2 * PAD);
      const pAt = (y: number) =>
        lo + ((yb - PAD - y) / (yb - 2 * PAD)) * (hi - lo);

      ctx.strokeStyle = RAISED;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.fillStyle = MUTED;
      ctx.textAlign = "left";
      if (hi > lo) {
        const taken = [
          ...(last === null ? [] : [last]),
          ...levels.map((l) => l.price),
        ].map(yAt);
        const s = niceStep(hi - lo, Math.max(2, Math.floor(yb / 70)));
        const d = Math.max(decimals, Math.min(8, -Math.floor(Math.log10(s))));
        for (let n = Math.ceil(pAt(yb) / s); n * s <= pAt(0); n++) {
          const y = Math.round(yAt(n * s)) + 0.5;
          hline(y, 0, x1);
          const free = taken.every((t) => Math.abs(t - y) > LABEL_H);
          if (free && y > LABEL_H / 2 && y < yb - LABEL_H / 2)
            ctx.fillText(fmt(n * s, d), x1 + 8, y);
        }
      }
      const gs =
        (GRID_S.find((g) => (g * 1000 * xNow) / WINDOW_MS >= 80) ?? 60) * 1000;
      ctx.textAlign = "center";
      for (let t = Math.ceil((now - WINDOW_MS) / gs) * gs; t <= now; t += gs) {
        const x = Math.round(xAt(t)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, yb);
        ctx.stroke();
        if (x > 30 && x < x1 - 30)
          ctx.fillText(timeFmt.format(t), x, yb + AXIS_H / 2);
      }

      ctx.fillStyle = RAISED;
      ctx.font = `800 ${Math.round(Math.min(120, yb * 0.4))}px ${mono}`;
      ctx.fillText(symbol.toUpperCase(), x1 / 2, yb / 2);
      ctx.font = `11px ${mono}`;
      ctx.textAlign = "left";

      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x1 + 0.5, 0);
      ctx.lineTo(x1 + 0.5, yb);
      ctx.moveTo(0, yb + 0.5);
      ctx.lineTo(w, yb + 0.5);
      ctx.stroke();

      if (last === null) {
        ctx.fillStyle = MUTED;
        ctx.textAlign = "center";
        ctx.fillText("Connecting to live stream…", x1 / 2, yb / 2 + 70);
        return;
      }

      const yl = yAt(last);
      const line = new Path2D();
      line.moveTo(xAt(all[first].t), yAt(all[first].p));
      for (let i = first + 1; i < all.length; i++)
        line.lineTo(xAt(all[i].t), yAt(all[i].p));
      line.lineTo(xNow, yl);
      const area = new Path2D(line);
      area.lineTo(xNow, yb);
      area.lineTo(xAt(all[first].t), yb);
      area.closePath();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, x1, yb);
      ctx.clip();
      ctx.fillStyle = FILL;
      ctx.fill(area);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke(line);

      ctx.lineWidth = 1;
      for (const l of levels) {
        const st = LEVEL_STYLE[l.kind];
        const y = Math.round(yAt(l.price)) + 0.5;
        ctx.fillStyle = st.color;
        ctx.strokeStyle = st.color;
        ctx.setLineDash(st.dash);
        hline(y, 0, x1);
        ctx.fillText(l.title, 8, y - 9);
      }
      ctx.setLineDash([]);

      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(xNow, yl, 3.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.restore();

      for (const l of levels)
        label(
          Math.min(Math.max(yAt(l.price), LABEL_H / 2), yb - LABEL_H / 2),
          fmt(l.price, decimals),
          LEVEL_STYLE[l.kind].color,
          x1,
          aw
        );
      label(
        Math.min(Math.max(yl, LABEL_H / 2), yb - LABEL_H / 2),
        fmt(last, decimals),
        INK,
        x1,
        aw
      );
    };

    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (!seen || (reduce && !dirty) || !w || !h) return;
      dirty = false;
      draw(clock());
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      off();
    };
  }, [symbol]);

  return (
    <div className="lw" aria-hidden>
      <canvas ref={cv} className="ticks" />
    </div>
  );
}
