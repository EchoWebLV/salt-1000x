"use client";
// The moving ASCII field behind every page: a grid of glyphs whose density follows slow value noise that drifts
// down the screen like falling salt. One fixed canvas, one fillText per row, ten frames a second. The browser stops
// requestAnimationFrame in hidden tabs; prefers-reduced-motion gets a single still frame.
import { useEffect, useRef } from "react";

const RAMP = "  .:-+x#"; // sparse to dense
const SIZE = 12; // glyph size in CSS px
const ROW = 14;
const FPS = 10;

/** A repeatable 0..1 value for each integer grid point. */
function hash(x: number, y: number) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 2D value noise, 0..1. */
function noise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export default function Ascii() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let cols = 0, rows = 0, cell = SIZE * 0.6, frame = 0, last = 0;

    const size = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(innerWidth * dpr);
      canvas.height = Math.round(innerHeight * dpr);
      const css = getComputedStyle(canvas);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `${SIZE}px ${css.fontFamily}`;
      ctx.fillStyle = css.color;
      ctx.textBaseline = "top";
      cell = ctx.measureText("x").width;
      cols = Math.ceil(innerWidth / cell);
      rows = Math.ceil(innerHeight / ROW);
    };

    const draw = (t: number) => {
      const s = t / 1000;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (let r = 0; r < rows; r++) {
        let line = "";
        for (let c = 0; c < cols; c++) {
          const f = 0.65 * noise(c * 0.045 + s * 0.03, r * 0.11 - s * 0.12) + 0.35 * noise(c * 0.12 - s * 0.05, r * 0.25 - s * 0.3);
          const k = Math.min(RAMP.length - 1, Math.max(0, Math.floor(((f - 0.3) / 0.45) * RAMP.length)));
          line += RAMP[k];
        }
        ctx.fillText(line, 0, r * ROW);
      }
    };

    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      if (t - last < 1000 / FPS) return;
      last = t;
      draw(t);
    };

    const start = () => {
      cancelAnimationFrame(frame);
      size();
      if (still.matches) draw(0);
      else frame = requestAnimationFrame(loop);
    };

    let live = true;
    document.fonts.ready.then(() => { if (live) start(); });
    addEventListener("resize", start);
    still.addEventListener("change", start);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      removeEventListener("resize", start);
      still.removeEventListener("change", start);
    };
  }, []);

  return <canvas ref={ref} className="ascii" aria-hidden />;
}
