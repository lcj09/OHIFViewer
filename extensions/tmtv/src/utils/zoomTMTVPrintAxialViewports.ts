const AXIAL_VIEWPORT_ID = /^(?:baseline|followup)?(?:ct|pt|fusion)axial$/i;
const PRINT_ZOOM = 1.25;
const SAMPLE_SIZE = 256;

/** 2026-12-14 功能说明：估算画布边缘留白，限制居中放大时可能裁掉的图像内容。 */
function getCropLimitedZoom(canvas: HTMLCanvasElement): number {
  const { width, height } = canvas;
  if (!width || !height) return 1;

  const sample = canvas.ownerDocument.createElement('canvas');
  const ratio = Math.min(1, SAMPLE_SIZE / Math.max(width, height));
  sample.width = Math.max(1, Math.round(width * ratio));
  sample.height = Math.max(1, Math.round(height * ratio));
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context) return 1;

  try {
    const w = sample.width;
    const h = sample.height;
    context.drawImage(canvas, 0, 0, w, h);
    const { data } = context.getImageData(0, 0, w, h);
    const [red, green, blue, alpha] = data;
    let occupiedRadius = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const offset = (y * w + x) * 4;
        if (
          Math.abs(data[offset] - red) > 8 ||
          Math.abs(data[offset + 1] - green) > 8 ||
          Math.abs(data[offset + 2] - blue) > 8 ||
          Math.abs(data[offset + 3] - alpha) > 8
        ) {
          const radius = Math.max(Math.abs((2 * x + 1) / w - 1), Math.abs((2 * y + 1) / h - 1));
          occupiedRadius = Math.max(occupiedRadius, radius);
        }
      }
    }

    return occupiedRadius
      ? Math.max(1, Math.min(PRINT_ZOOM, 1 / (occupiedRadius + 4 / Math.min(w, h))))
      : 1;
  } catch {
    return 1;
  } finally {
    sample.width = sample.height = 0;
  }
}

/** 2026-12-14 功能说明：仅在打印副本中以同一倍率缩放轴位画布及其空间标注。 */
export default function zoomTMTVPrintAxialViewports(clonedGrid: HTMLElement): void {
  const layers: HTMLElement[] = [];
  let zoom = PRINT_ZOOM;
  for (const viewport of clonedGrid.querySelectorAll<HTMLElement>('[data-viewportid]')) {
    if (!AXIAL_VIEWPORT_ID.test(viewport.dataset.viewportid ?? '') || !viewport.getClientRects().length) {
      continue;
    }

    const layer = viewport.querySelector<HTMLElement>(':scope > .viewport-element');
    const canvas = layer?.querySelector<HTMLCanvasElement>(':scope > canvas.cornerstone-canvas');
    if (!layer || !canvas) continue;

    layers.push(layer);
    zoom = Math.min(zoom, getCropLimitedZoom(canvas));
  }

  if (zoom <= 1) return;
  for (const layer of layers) {
    layer.style.transformOrigin = 'center';
    layer.style.transform = `scale(${zoom})`;
  }
}
