import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
];

const wordmark = letters.join('') + 'M80 86C84 84 89 85 92 89';
const stillSegment = (point: string) => `M${point}C${point} ${point} ${point}`;
const flightCurves = [
  [[15, 139], [42, 139], [51, 118], [78, 124]],
  [[78, 124], [104, 130], [112, 149], [145, 142]],
  [[145, 142], [172, 136], [201, 134], [216, 114]],
  [[216, 114], [231, 94], [221, 72], [199, 63]],
  [[199, 63], [178, 54], [163, 51], [143, 66]],
  [[143, 66], [121, 83], [105, 100], [85, 80]],
  [[85, 80], [63, 59], [69, 30], [42, 38]],
  [[42, 38], [15, 46], [21, 76], [48, 95]],
  [[48, 95], [74, 114], [105, 96], [127, 129]],
  [[127, 129], [145, 156], [160, 115], [135, 100]],
] as const;

// Measure the route so the whole cord glides along it at a steady spacing.
const [[routeStart]] = flightCurves;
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
  const glide = progress ** 2 * (3 - 2 * progress);
  const length = 208 + 30 * Math.sin(Math.PI * progress) - 12 * glide;
  const start = (flightLength - length) * glide;
  const segmentLength = length / (letters.length * 6);
  const handle = segmentLength / 3;
  const point = ({ x, y, tx, ty }: ReturnType<typeof flightPosition>, offset = 0) =>
    `${(x + tx * offset).toFixed(2)} ${(y + ty * offset).toFixed(2)}`;

  let path = '';
  let from = flightPosition(start);
  for (let segment = 0; segment < letters.length * 6; segment++) {
    if (segment % 6 === 0) path += `M${point(from)}`;
    const to = flightPosition(start + (segment + 1) * segmentLength);
    path += `C${point(from, handle)} ${point(to, -handle)} ${point(to)}`;
    from = to;
  }
  return path + stillSegment(point(flightPosition(start + length / 2)));
}

const logoPaths = [0, 1, 3, 2].map(index => brandMark.paths[index]);
const upperJoin = logoPaths[0].slice(1, logoPaths[0].indexOf('C'));
const lowerJoin = logoPaths[2].slice(1, logoPaths[2].indexOf('C'));
const [upperX, upperY] = upperJoin.split(' ').map(Number);
const [lowerX, lowerY] = lowerJoin.split(' ').map(Number);
// Bring both loops together while the cord winds, then settle into the original brand outline.
const wound = logoPaths.slice(0, 2).join('') + logoPaths.slice(2).map(path =>
  path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x: string, y: string) =>
    `${(Number(x) + upperX - lowerX).toFixed(2)} ${(Number(y) + upperY - lowerY).toFixed(2)}`)).join('') + stillSegment(upperJoin);
const assembled = logoPaths.join('') + stillSegment(upperJoin);

const duration = 5.6;
const flightFrames = Array.from({ length: 19 }, (_, index) => index / 18);
const forwardTimes = [0, .43, ...flightFrames.map(progress => .84 + 1.29 * progress), 2.45, 2.6];
const keyTimes = [...forwardTimes, ...forwardTimes.map(time => duration - time).reverse()]
  .map(time => (time / duration).toFixed(4)).join(';');
const linear = '0 0 1 1';
const morph = '0.4 0 0.6 1';
const forwardSplines = [linear, morph, ...flightFrames.slice(1).map(() => linear), morph, morph];
const keySplines = [...forwardSplines, linear, ...forwardSplines.slice().reverse()].join(';');

const forwardPaths = [wordmark, wordmark, ...flightFrames.map(cordPath), wound, assembled];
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
