const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_PATHS = {
  dashboard: [
    { tag: 'rect', attrs: { x: '3', y: '3', width: '7', height: '9', rx: '1.5' } },
    { tag: 'rect', attrs: { x: '14', y: '3', width: '7', height: '5', rx: '1.5' } },
    { tag: 'rect', attrs: { x: '14', y: '12', width: '7', height: '9', rx: '1.5' } },
    { tag: 'rect', attrs: { x: '3', y: '16', width: '7', height: '5', rx: '1.5' } },
  ],
  terminal: [
    { tag: 'polyline', attrs: { points: '4 17 10 11 4 5' } },
    { tag: 'line', attrs: { x1: '12', y1: '19', x2: '20', y2: '19' } },
  ],
  sliders: [
    { tag: 'line', attrs: { x1: '4', y1: '21', x2: '4', y2: '14' } },
    { tag: 'line', attrs: { x1: '4', y1: '10', x2: '4', y2: '3' } },
    { tag: 'line', attrs: { x1: '12', y1: '21', x2: '12', y2: '12' } },
    { tag: 'line', attrs: { x1: '12', y1: '8', x2: '12', y2: '3' } },
    { tag: 'line', attrs: { x1: '20', y1: '21', x2: '20', y2: '16' } },
    { tag: 'line', attrs: { x1: '20', y1: '12', x2: '20', y2: '3' } },
    { tag: 'line', attrs: { x1: '1', y1: '14', x2: '7', y2: '14' } },
    { tag: 'line', attrs: { x1: '9', y1: '8', x2: '15', y2: '8' } },
    { tag: 'line', attrs: { x1: '17', y1: '16', x2: '23', y2: '16' } },
  ],
  shield: [
    { tag: 'path', attrs: { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' } },
    { tag: 'path', attrs: { d: 'm9 12 2 2 4-4' } },
  ],
  heart: [
    { tag: 'path', attrs: { d: 'M22 12h-4l-3 9L9 3l-3 9H2' } },
  ],
  cpu: [
    { tag: 'rect', attrs: { x: '4', y: '4', width: '16', height: '16', rx: '2' } },
    { tag: 'rect', attrs: { x: '9', y: '9', width: '6', height: '6' } },
    { tag: 'line', attrs: { x1: '9', y1: '1', x2: '9', y2: '4' } },
    { tag: 'line', attrs: { x1: '15', y1: '1', x2: '15', y2: '4' } },
    { tag: 'line', attrs: { x1: '9', y1: '20', x2: '9', y2: '23' } },
    { tag: 'line', attrs: { x1: '15', y1: '20', x2: '15', y2: '23' } },
    { tag: 'line', attrs: { x1: '20', y1: '9', x2: '23', y2: '9' } },
    { tag: 'line', attrs: { x1: '20', y1: '14', x2: '23', y2: '14' } },
    { tag: 'line', attrs: { x1: '1', y1: '9', x2: '4', y2: '9' } },
    { tag: 'line', attrs: { x1: '1', y1: '14', x2: '4', y2: '14' } },
  ],
  globe: [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
    { tag: 'line', attrs: { x1: '2', y1: '12', x2: '22', y2: '12' } },
    { tag: 'path', attrs: { d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z' } },
  ],
  users: [
    { tag: 'path', attrs: { d: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' } },
    { tag: 'circle', attrs: { cx: '9', cy: '7', r: '4' } },
    { tag: 'path', attrs: { d: 'M23 21v-2a4 4 0 0 0-3-3.87' } },
    { tag: 'path', attrs: { d: 'M16 3.13a4 4 0 0 1 0 7.75' } },
  ],
  copy: [
    { tag: 'rect', attrs: { x: '9', y: '9', width: '13', height: '13', rx: '2' } },
    { tag: 'path', attrs: { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' } },
  ],
  external: [
    { tag: 'path', attrs: { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' } },
    { tag: 'polyline', attrs: { points: '15 3 21 3 21 9' } },
    { tag: 'line', attrs: { x1: '10', y1: '14', x2: '21', y2: '3' } },
  ],
};

export function createSvgIcon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const shapes = ICON_PATHS[name] || ICON_PATHS.dashboard;
  for (const item of shapes) {
    const el = document.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}
