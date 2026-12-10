import { saveRecentUpload } from "./historyStore";
import { PanelShape, BackgroundTheme, renderRefractedGlassPatch, computeCalibratedBlurPx, computeStageCornerRadius, generateStandaloneGlassSvg } from "./liquidGlassEngine";

export interface GifFrameItem { canvas: HTMLCanvasElement; delay: number; }
export interface LoadedMedia {
  kind: "static" | "video" | "gif-anim";
  isMotion: boolean;
  width: number;
  height: number;
  name: string;
  canvas?: HTMLCanvasElement;
  video?: HTMLVideoElement;
  frames?: GifFrameItem[];
  totalDurationMs?: number;
}
export interface PanelInstance {
  id: string;
  shape: PanelShape;
  theme: BackgroundTheme;
  widthInput: string;
  heightInput: string;
  x: number;
  y: number;
}

export function getMediaFrameAt(media: LoadedMedia, timeMs: number): CanvasImageSource {
  if (media.kind === "video" && media.video) return media.video;
  if (media.kind === "gif-anim" && media.frames && media.frames.length > 0) {
    const total = Math.max(40, media.totalDurationMs || 1000);
    let rem = ((timeMs % total) + total) % total;
    for (const f of media.frames) {
      if (rem < f.delay) return f.canvas;
      rem -= f.delay;
    }
    return media.frames[media.frames.length - 1].canvas;
  }
  return media.canvas!;
}

async function _loadUniversalMediaCore(file: File): Promise<LoadedMedia> {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();

  if (ext === "psd" || mime.includes("photoshop")) {
    const { readPsd } = await import("ag-psd");
    const psd = readPsd(await file.arrayBuffer());
    const c = document.createElement("canvas");
    c.width = Math.max(16, psd.width || 1080);
    c.height = Math.max(16, psd.height || 1080);
    const ctx = c.getContext("2d")!;
    if (psd.canvas) ctx.drawImage(psd.canvas, 0, 0);
    else if (psd.children) {
      const draw = (ls: any[]) => ls.forEach((l) => {
        if (l.hidden) return;
        if (l.children) draw(l.children);
        else if (l.canvas) { ctx.save(); ctx.globalAlpha = l.opacity ?? 1; ctx.drawImage(l.canvas, l.left || 0, l.top || 0); ctx.restore(); }
      });
      draw(psd.children);
    }
    return { kind: "static", isMotion: false, width: c.width, height: c.height, name: file.name, canvas: c };
  }

  if (ext === "tif" || ext === "tiff" || mime === "image/tiff") {
    const UTIF = await import("utif");
    const buf = await file.arrayBuffer();
    const ifds = UTIF.decode(buf);
    UTIF.decodeImage(buf, ifds[0]);
    const w = ifds[0].width, h = ifds[0].height;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d")!;
    const id = ctx.createImageData(w, h);
    id.data.set(UTIF.toRGBA8(ifds[0]));
    ctx.putImageData(id, 0, 0);
    return { kind: "static", isMotion: false, width: w, height: h, name: file.name, canvas: c };
  }

  if (ext === "gif" || mime === "image/gif") {
    try {
      const { parseGIF, decompressFrames } = await import("gifuct-js");
      const parsed = parseGIF(await file.arrayBuffer());
      const raw = decompressFrames(parsed, true);
      if (raw && raw.length > 1) {
        const gw = parsed.lsd.width || raw[0].dims.width, gh = parsed.lsd.height || raw[0].dims.height;
        const acc = document.createElement("canvas"); acc.width = gw; acc.height = gh;
        const aCtx = acc.getContext("2d")!;
        const pat = document.createElement("canvas"), pCtx = pat.getContext("2d")!;
        const frames: GifFrameItem[] = [];
        let total = 0;
        for (const rf of raw) {
          const { width: pw, height: ph, left: px, top: py } = rf.dims;
          const prev = rf.disposalType === 3 ? aCtx.getImageData(0, 0, gw, gh) : null;
          pat.width = pw; pat.height = ph;
          const pd = pCtx.createImageData(pw, ph); pd.data.set(rf.patch); pCtx.putImageData(pd, 0, 0);
          aCtx.drawImage(pat, px, py);
          const snap = document.createElement("canvas"); snap.width = gw; snap.height = gh;
          snap.getContext("2d")!.drawImage(acc, 0, 0);
          const d = Math.max(30, rf.delay || 80);
          frames.push({ canvas: snap, delay: d }); total += d;
          if (rf.disposalType === 2) aCtx.clearRect(px, py, pw, ph);
          else if (rf.disposalType === 3 && prev) aCtx.putImageData(prev, 0, 0);
        }
        return { kind: "gif-anim", isMotion: true, width: gw, height: gh, name: file.name, frames, totalDurationMs: total };
      }
    } catch {}
  }

  if (mime.startsWith("video/") || ["mp4", "mov", "webm", "m4v", "ogv"].includes(ext)) {
    const vid = document.createElement("video");
    vid.muted = true; vid.loop = true; vid.playsInline = true; vid.preload = "auto";
    vid.src = URL.createObjectURL(file);
    await new Promise<void>((res, rej) => { vid.onloadeddata = () => res(); vid.onerror = () => rej(new Error("Unsupported video")); });
    await vid.play().catch(() => {});
    return { kind: "video", isMotion: true, width: vid.videoWidth || 1920, height: vid.videoHeight || 1080, name: file.name, video: vid };
  }

  const url = URL.createObjectURL(file);
  const img = new Image();
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("Unsupported image")); img.src = url; });
  const c = document.createElement("canvas");
  c.width = img.naturalWidth || 1080; c.height = img.naturalHeight || 1080;
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return { kind: "static", isMotion: false, width: c.width, height: c.height, name: file.name, canvas: c };
}

let __gfsMediaRotDeg = 0;
export function setActiveMediaRotation(deg: number) {
  __gfsMediaRotDeg = Number.isFinite(deg) ? deg : 0;
}
export function drawMediaWithRotation(
  ctx: CanvasRenderingContext2D, drawable: CanvasImageSource,
  mx: number, my: number, sw: number, sh: number
) {
  const deg = __gfsMediaRotDeg;
  if (!deg || Math.abs(deg % 360) < 0.01) {
    ctx.drawImage(drawable, mx, my, sw, sh); return;
  }
  const cx = mx + sw / 2, cy = my + sh / 2;
  ctx.save(); ctx.translate(cx, cy);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(drawable, -sw / 2, -sh / 2, sw, sh);
  ctx.restore();
}
export function renderFrameWithPanels(
  outCtx: CanvasRenderingContext2D, frameW: number, frameH: number, drawable: CanvasImageSource,
  mediaX: number, mediaY: number, scaledW: number, scaledH: number, panels: PanelInstance[], primaryOpacity: number, unitScale = 1
) {
  const bgBuf = document.createElement("canvas");
  bgBuf.width = frameW; bgBuf.height = frameH;
  const bCtx = bgBuf.getContext("2d")!;
  bCtx.imageSmoothingEnabled = true; bCtx.imageSmoothingQuality = "high";
  bCtx.fillStyle = "#FFFFFF"; bCtx.fillRect(0, 0, frameW, frameH);
  drawMediaWithRotation(bCtx, drawable, mediaX, mediaY, scaledW, scaledH);

  outCtx.clearRect(0, 0, frameW, frameH);
  outCtx.drawImage(bgBuf, 0, 0);

  for (const p of panels) {
    const pw = Math.max(24, parseInt(p.widthInput || "0", 10) || 0);
    const ph = p.shape === "circle" ? pw : Math.max(24, parseInt(p.heightInput || "0", 10) || 0);
    if (pw < 24 || ph < 24) continue;
    const patch = renderRefractedGlassPatch(bgBuf, frameW, frameH, p.x, p.y, {
      width: pw, height: ph, shape: p.shape, theme: p.theme, frostOpacity: 0.35, blurPct: primaryOpacity, unitScale,
    });
    outCtx.drawImage(patch, Math.round(p.x - (patch.width - pw) / 2), Math.round(p.y - (patch.height - ph) / 2));
  }
}

export function exportMultiPanelSvg(frameW: number, frameH: number, drawable: CanvasImageSource, mediaX: number, mediaY: number, scaledW: number, scaledH: number, panels: PanelInstance[], primaryBlurPct: number): string {
  const es = Math.min(2, 8192 / Math.max(1, frameW, frameH)), outW = Math.max(2, Math.round(frameW * es)), outH = Math.max(2, Math.round(frameH * es)), sx = outW / frameW, sy = outH / frameH;
  const bgBuf = document.createElement("canvas"); bgBuf.width = outW; bgBuf.height = outH;
  const bCtx = bgBuf.getContext("2d")!; bCtx.imageSmoothingEnabled = true; bCtx.imageSmoothingQuality = "high"; bCtx.fillStyle = "#FFFFFF"; bCtx.fillRect(0, 0, outW, outH);
  drawMediaWithRotation(bCtx, drawable, mediaX * sx, mediaY * sy, scaledW * sx, scaledH * sy);
  const bgUrl = bgBuf.toDataURL("image/png"); let defs = "", blurs = "", overlays = "";
  panels.forEach((p, i) => {
    const pw = Math.max(24, parseInt(p.widthInput || "0", 10) || 0), ph = p.shape === "circle" ? pw : Math.max(24, parseInt(p.heightInput || "0", 10) || 0);
    const maxR = Math.min(pw, ph) / 2, r = p.shape === "circle" || p.shape === "cta-pill" ? maxR : Math.min(computeStageCornerRadius(frameW, frameH, 20), maxR), px = Math.round(p.x), py = Math.round(p.y);
    const bPx = computeCalibratedBlurPx(p.theme, primaryBlurPct, frameW, frameH);
    defs += `<clipPath id="pc-${i}"><rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="${r}" ry="${r}"/></clipPath>` + (bPx > 0.01 ? `<filter id="sb-${i}" x="-15%" y="-15%" width="130%" height="130%"><feGaussianBlur stdDeviation="${bPx.toFixed(2)}"/></filter>` : "");
    blurs += `<g clip-path="url(#pc-${i})"><image href="${bgUrl}" x="0" y="0" width="${frameW}" height="${frameH}"${bPx > 0.01 ? ` filter="url(#sb-${i})"` : ""}/></g>`;
    overlays += generateStandaloneGlassSvg({ width: pw, height: ph, shape: p.shape, theme: p.theme, frostOpacity: 0.35, customRadius: r }).replace(/<\?xml.*?\?>\s*/g, "").replace(/id="([a-z]+)"/g, `id="$1_${i}"`).replace(/url\(#([a-z]+)\)/g, `url(#$1_${i})`).replace(/<svg[^>]*>/, `<g transform="translate(${px},${py})">`).replace(/<\/svg>\s*$/, "</g>");
  });
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${frameW} ${frameH}" fill="none"><defs>${defs}</defs><image href="${bgUrl}" x="0" y="0" width="${frameW}" height="${frameH}"/>${blurs}${overlays}</svg>`;
}

export async function exportCompositedMp4(
  media: LoadedMedia, frameW: number, frameH: number, mediaX: number, mediaY: number,
  scaledW: number, scaledH: number, panels: PanelInstance[], primaryOpacity: number, onProgress: (pct: number) => void
): Promise<Blob> {
  const evenW = Math.max(16, Math.round(frameW / 2) * 2), evenH = Math.max(16, Math.round(frameH / 2) * 2);
  const sx = evenW / frameW, sy = evenH / frameH;
  const sp = panels.map((p) => ({
    ...p, x: p.x * sx, y: p.y * sy,
    widthInput: String(Math.round((parseInt(p.widthInput || "0", 10) || 0) * sx)),
    heightInput: String(Math.round((parseInt(p.heightInput || "0", 10) || 0) * sy)),
  }));
  const recCanvas = document.createElement("canvas"); recCanvas.width = evenW; recCanvas.height = evenH;
  const rCtx = recCanvas.getContext("2d")!;
  const mimes = ["video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
  const chosen = mimes.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "";
  const recorder = new MediaRecorder(recCanvas.captureStream(30), { ...(chosen ? { mimeType: chosen } : {}), videoBitsPerSecond: 12_000_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
  const durSec = media.kind === "video" && media.video ? Math.min(25, Math.max(2, media.video.duration || 5)) : Math.min(20, Math.max(2.5, (media.totalDurationMs || 3000) / 1000));
  if (media.kind === "video" && media.video) { media.video.currentTime = 0; await media.video.play().catch(() => {}); }

  return new Promise<Blob>((resolve, reject) => {
    recorder.onerror = (e) => reject(e);
    recorder.onstop = () => resolve(new Blob(chunks, { type: chosen || "video/mp4" }));
    recorder.start(100);
    const startMs = performance.now(), totalMs = durSec * 1000;
    const tick = () => {
      const elapsed = performance.now() - startMs;
      onProgress(Math.min(99, Math.round((elapsed / totalMs) * 100)));
      renderFrameWithPanels(rCtx, evenW, evenH, getMediaFrameAt(media, elapsed), mediaX * sx, mediaY * sy, scaledW * sx, scaledH * sy, sp, primaryOpacity, sx);
      if (elapsed >= totalMs) { onProgress(100); recorder.stop(); } else requestAnimationFrame(tick);
    };
    tick();
  });
}

export async function renderExactCompositedFrame(
  ctx: CanvasRenderingContext2D, media: LoadedMedia, tSec: number,
  frameW: number, frameH: number, outW: number, outH: number,
  mediaX: number, mediaY: number, scaledW: number, scaledH: number,
  panels: PanelInstance[], primaryOpacity: number
): Promise<void> {
  const sx = outW / Math.max(1, frameW), sy = outH / Math.max(1, frameH);
  const sp = panels.map((pn: any) => ({
    ...pn, x: pn.x * sx, y: pn.y * sy,
    ...(pn.width !== undefined ? { width: pn.width * sx } : {}),
    ...(pn.height !== undefined ? { height: pn.height * sy } : {}),
    ...(pn.w !== undefined ? { w: pn.w * sx } : {}),
    ...(pn.h !== undefined ? { h: pn.h * sy } : {}),
    ...(pn.widthInput !== undefined ? { widthInput: String(Math.max(12, Math.round((parseInt(pn.widthInput || "0", 10) || 0) * sx))) } : {}),
    ...(pn.heightInput !== undefined ? { heightInput: String(Math.max(12, Math.round((parseInt(pn.heightInput || "0", 10) || 0) * sy))) } : {}),
  }));
  const src = (getMediaFrameAt as any)(media, tSec * 1000);
  (renderFrameWithPanels as any)(
    ctx, outW, outH, src, mediaX * sx, mediaY * sy,
    scaledW * sx, scaledH * sy, sp, primaryOpacity, sx
  );
}

export async function loadUniversalMediaFile(file: File): Promise<LoadedMedia> {
  const res = await _loadUniversalMediaCore(file);
  (res as any).__rawFile = file;
  if (!(file as any).__skipUploadHistory) {
    try {
      const m: any = res;
      const w = Number(m.width || m.naturalWidth || 1920), h = Number(m.height || m.naturalHeight || 1080);
      const isMot = Boolean(m.isMotion || m.kind === "video" || m.kind === "gif" || /\.(mp4|mov|webm|gif)$/i.test(file.name));
      const src = (getMediaFrameAt as any)(res, 0);
      const tc = document.createElement("canvas");
      const sc = Math.min(1, 320 / Math.max(w, h));
      tc.width = Math.max(2, Math.round(w * sc)); tc.height = Math.max(2, Math.round(h * sc));
      const tx = tc.getContext("2d");
      if (tx && src) drawMediaWithRotation(tx, src,  0, 0, tc.width, tc.height);
      saveRecentUpload(file, tc.toDataURL("image/jpeg", 0.82), `${w}x${h}`, isMot).catch(() => {});
    } catch {}
  }
  return res;
}
