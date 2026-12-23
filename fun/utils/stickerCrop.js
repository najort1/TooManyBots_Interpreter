// Allow for near-black padding after a second compression by a social network.
export const BORDER_FILTER = 'cropdetect=limit=0.12:round=2:reset=1:skip=0';

export function createBorderDetector() {
  let width, height;
  let changed = false;
  let frames = 0;
  const horizontal = { min: Infinity, max: Infinity, full: 0, stable: 0 };
  const vertical = { min: Infinity, max: Infinity, full: 0, stable: 0 };

  function observe(axis, a, b, size) {
    // A flash spanning both edges can be ignored. Text on just one side
    // must still veto the cut, even when it appears for only one frame.
    if (a <= 2 && b <= 2) {
      axis.full++;
      return;
    }
    axis.min = Math.min(axis.min, a, b);
    axis.max = Math.min(axis.max, Math.max(a, b));
    if (Math.min(a, b) >= size * 0.025 && Math.abs(a - b) <= Math.max(4, size * 0.04)) axis.stable++;
  }

  function read(line) {
    if (line.startsWith('[Parsed_showinfo_')) {
      const size = line.match(/\bs:(\d+)x(\d+)/u);
      if (!size) return;
      if (width && (width !== +size[1] || height !== +size[2])) changed = true;
      width = +size[1];
      height = +size[2];
      return;
    }
    if (!width || !line.startsWith('[Parsed_cropdetect_')) return;
    const bounds = line.match(/x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/u);
    if (!bounds) return;
    const [, left, right, top, bottom] = bounds.map(Number);
    if (right <= left || bottom <= top) return; // Black frame.
    frames++;
    observe(horizontal, left, width - 1 - right, width);
    observe(vertical, top, height - 1 - bottom, height);
  }

  function inset(axis, size) {
    if (axis.full > frames * 0.02 || axis.stable < frames * 0.8) return 0;
    const trim = Math.floor(axis.min / 2) * 2;
    if (trim < Math.max(4, size * 0.025) || trim > size * 0.4) return 0;
    if (axis.max - axis.min > Math.max(4, trim * 0.15)) return 0;
    return trim;
  }

  function result() {
    if (changed || frames < 3) return null;
    const x = inset(horizontal, width);
    const y = inset(vertical, height);
    return x || y ? { x, y } : null;
  }
  return { read, result };
}

export function cropFilters(crop) {
  if (!crop) return [];
  const { x, y } = crop;
  if (![x, y].every(n => Number.isSafeInteger(n) && n >= 0)) return [];
  return [`crop=iw-${2 * x}:ih-${2 * y}:${x}:${y}:exact=1`];
}
