"use client";
import { useEffect, useRef, useState } from "react";
import { STATUS, type Status } from "../../lib/format";

export interface PageBox { ref: string; status: Status; page: number; x0: number; y0: number; x1: number; y1: number }

export interface Word { id: string; text: string; page: number; x0: number; y0: number; x1: number; y1: number }

/**
 * The page as the reader saw it: the original PDF rendered with PDF.js (or a photo shown as it is),
 * and a box over every extracted value (positions are points from the top-left, as the parser
 * reports them; a photo is 595 points wide, like A4).
 */
export function PdfPane({ url, image, pages, boxes, selected, onSelect, words, pickedWords, onPickWord }: {
  url: string;
  /** The file is a photo or scan image, not a PDF. */
  image?: boolean;
  pages: { number: number; width: number | null; height: number | null }[];
  boxes: PageBox[];
  selected: string | null;
  onSelect: (ref: string) => void;
  /** Map mode: every word is clickable, so a reviewer can pick header labels off the page. */
  words?: Word[];
  pickedWords?: Set<string>;
  onPickWord?: (w: Word) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const canvases = useRef<Map<number, HTMLCanvasElement>>(new Map());

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 24));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!width || image) return;
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        const pdf = await pdfjs.getDocument({ url, withCredentials: true }).promise;
        for (const p of pages) {
          if (cancelled) return;
          const page = await pdf.getPage(p.number);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: width / base.width });
          const canvas = canvases.current.get(p.number);
          if (!canvas) continue;
          const ratio = window.devicePixelRatio || 1;
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;
          await page.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined }).promise;
        }
      } catch (e) {
        if (!cancelled) setError(`Could not show the page: ${(e as Error).message}`);
      }
    })();
    return () => { cancelled = true; };
  }, [url, width, pages, image]);

  // Scroll the selected value's box into view.
  useEffect(() => {
    if (!selected) return;
    wrap.current?.querySelector(`[data-ref="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [selected]);

  return (
    <div className="pdf" ref={wrap}>
      {error && <p className="error">{error}</p>}
      {pages.map((p) => {
        const scale = p.width ? width / p.width : 1;
        return (
          <div key={p.number} className="page" style={{ width, height: (p.height ?? 842) * scale }}>
            {image
              ? <img src={url} alt={`page ${p.number}`} style={{ width, height: (p.height ?? 842) * scale, display: "block" }} />
              : <canvas ref={(c) => { if (c) canvases.current.set(p.number, c); }} />}
            {words?.filter((w) => w.page === p.number).map((w) => (
              <button
                key={w.id}
                className={`word ${pickedWords?.has(w.id) ? "picked" : ""}`}
                title={w.text}
                style={{ left: w.x0 * scale - 1, top: w.y0 * scale - 1, width: (w.x1 - w.x0) * scale + 2, height: (w.y1 - w.y0) * scale + 2 }}
                onClick={() => onPickWord?.(w)}
              />
            ))}
            {!words && boxes.filter((b) => b.page === p.number).map((b) => (
              <button
                key={b.ref}
                data-ref={b.ref}
                className={`box ${STATUS[b.status].cls} ${selected === b.ref ? "sel" : ""}`}
                title={`${b.ref} · ${STATUS[b.status].label}`}
                style={{ left: b.x0 * scale - 2, top: b.y0 * scale - 2, width: (b.x1 - b.x0) * scale + 4, height: (b.y1 - b.y0) * scale + 4 }}
                onClick={() => onSelect(b.ref)}
              />
            ))}
            <span className="pageno">Page {p.number}</span>
          </div>
        );
      })}
    </div>
  );
}
