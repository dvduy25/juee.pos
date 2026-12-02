import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
];

const flightCurves = [
  [[25, 137], [49, 148], [64, 132], [87, 132]],
  [[87, 132], [108, 132], [128, 156], [154, 138]],
  [[154, 138], [182, 119], [202, 108], [200, 84]],
  [[200, 84], [198, 58], [176, 52], [150, 61]],
  [[150, 61], [124, 70], [117, 103], [96, 95]],
  [[96, 95], [74, 87], [81, 46], [54, 49]],
  [[54, 49], [34, 51], [32, 75], [47, 80]],
  [[47, 80], [68, 87], [86, 63], [104, 68]],
] as const;

// Follow a measured curve so the head and tail travel along the same route.
const [routeStart] = flightCurves[0];
const flightRoute: { x: number; y: number; distance: number }[] = [{ x: routeStart[0], y: routeStart[1], distance: 0 }];
for (const [start, first, second, end] of flightCurves) {
  for (let sample = 1; sample <= 16; sample++) {
    const t = sample / 16;
    const u = 1 - t;
    const cubic = (axis: 0 | 1) => u ** 3 * start[axis] + 3 * u ** 2 * t * first[axis] +
      3 * u * t ** 2 * second[axis] + t ** 3 * end[axis];
    const x = cubic(0);
    const y = cubic(1);
    const previous = flightRoute[flightRoute.length - 1];
    flightRoute.push({ x, y, distance: previous.distance + Math.hypot(x - previous.x, y - previous.y) });
  }
}
const flightLength = flightRoute[flightRoute.length - 1].distance;

function flightPosition(distance: number) {
  const target = Math.min(distance, flightLength);
  const nextIndex = flightRoute.findIndex((point, index) => index > 0 && point.distance >= target);
  const next = flightRoute[nextIndex];
  const previous = flightRoute[nextIndex - 1];
  const span = next.distance - previous.distance;
  const part = (target - previous.distance) / span;
  const dx = next.x - previous.x;
  const dy = next.y - previous.y;
  return { x: previous.x + dx * part, y: previous.y + dy * part, tx: dx / span, ty: dy / span };
}

function cordPath(progress: number) {
  const length = 148 + 16 * Math.sin(Math.PI * progress);
  const start = (flightLength - length) * progress ** 2 * (3 - 2 * progress);
  const segmentLength = length / (letters.length * 6);
  const handle = segmentLength / 3;
  const point = ({ x, y, tx, ty }: ReturnType<typeof flightPosition>, offset = 0) =>
    `${(x + tx * offset).toFixed(2)} ${(y + ty * offset).toFixed(2)}`;

  // Shared endpoints make the four letter strokes a continuous cord during flight.
  let path = '';
  let from = flightPosition(start);
  for (let segment = 0; segment < letters.length * 6; segment++) {
    if (segment % 6 === 0) path += `M${point(from)}`;
    const to = flightPosition(start + (segment + 1) * segmentLength);
    path += `C${point(from, handle)} ${point(to, -handle)} ${point(to)}`;
    from = to;
  }
  return path;
}

const duration = 4.4;
const flightFrames = Array.from({ length: 17 }, (_, index) => index / 16);
const forwardTimes = [0, .30, ...flightFrames.map(progress => .57 + 1.08 * progress), 1.96];
const keyTimes = [...forwardTimes, ...forwardTimes.map(time => duration - time).reverse()]
  .map(time => (time / duration).toFixed(4)).join(';');
const linear = '0 0 1 1';
const morph = '0.4 0 0.6 1';
const forwardSplines = [linear, morph, ...flightFrames.slice(1).map(() => linear), morph];
const keySplines = [...forwardSplines, linear, ...forwardSplines.slice().reverse()].join(';');

const wordmark = letters.join('');
const assembled = [3, 1, 2, 0].map(index => brandMark.paths[index]).join('');
const forwardPaths = [wordmark, wordmark, ...flightFrames.map(cordPath), assembled];
const motionPath = [...forwardPaths, ...forwardPaths.slice().reverse()].join(';');

export function AccessMark() {
  return <span className="access-mark" aria-hidden="true">
    <svg viewBox={brandMark.viewBox} fill="none" strokeWidth={brandMark.badgeStrokeWidth} strokeLinecap="round" focusable="false">
      {brandMark.paths.map((path, index) => <path key={path} d={path} stroke={brandMark.badgeColors[Math.floor(index / 2)]}/>)}
    </svg>
  </span>;
}

export function AccessEmblem() {
  return <div className="access-emblem">
    <svg className="access-mark-morph" viewBox={brandMark.viewBox} fill="none" stroke="currentColor"
      strokeWidth="4.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <g className="access-mark-animated">
        <path d={wordmark}>
          <animate attributeName="d" dur={`${duration}s`} repeatCount="indefinite" keyTimes={keyTimes} calcMode="spline"
            keySplines={keySplines} values={motionPath}/>
        </path>
      </g>
      <g className="access-mark-still">
        {brandMark.paths.map(mark => <path key={mark} d={mark}/>)}
      </g>
    </svg>
  </div>;
}
