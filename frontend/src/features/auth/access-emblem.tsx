import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
];

const letterCenters = [51, 104, 149, 194];
const baseline = 121;
const lead = { x: 194, y: baseline };
const flightCurves = [
  [[194, 121], [203, 121], [211, 109], [205, 94]],
  [[205, 94], [196, 72], [174, 59], [153, 65]],
  [[153, 65], [132, 71], [124, 101], [99, 88]],
  [[99, 88], [79, 78], [73, 47], [50, 54]],
] as const;

// Measure the shared curve so each letter keeps its distance behind the next one.
const flightRoute = [{ ...lead, distance: 0 }];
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
  if (distance <= 0) return { x: lead.x + distance, y: lead.y, tilt: 0 };

  const nextIndex = flightRoute.findIndex(point => point.distance >= distance);
  const next = flightRoute[nextIndex];
  const previous = flightRoute[nextIndex - 1];
  const span = next.distance - previous.distance;
  const part = (distance - previous.distance) / span;
  const dx = next.x - previous.x;
  const dy = next.y - previous.y;
  return { x: previous.x + dx * part, y: previous.y + dy * part, tilt: .35 * dy / span };
}

function fly(letter: string, center: number, progress: number) {
  const traveled = flightLength * progress ** 2 * (3 - 2 * progress);
  const position = flightPosition(traveled + (center - lead.x));
  const scale = 1 - .28 * Math.min(1, progress * 4);
  const cosine = scale * Math.cos(position.tilt);
  const sine = scale * Math.sin(position.tilt);
  return letter.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x: string, y: string) => {
    const dx = Number(x) - center;
    const dy = Number(y) - baseline;
    return `${(position.x + dx * cosine - dy * sine).toFixed(2)} ${(position.y + dx * sine + dy * cosine).toFixed(2)}`;
  });
}

const duration = 4.4;
const flightFrames = Array.from({ length: 19 }, (_, index) => index / 18);
const forwardTimes = [0, ...flightFrames.map(progress => .32 + 1.28 * progress), 1.96];
const keyTimes = [...forwardTimes, ...forwardTimes.map(time => duration - time).reverse()]
  .map(time => (time / duration).toFixed(4)).join(';');
const linear = '0 0 1 1';
const forwardSplines = [...flightFrames.map(() => linear), '0.4 0 0.6 1'];
const keySplines = [...forwardSplines, linear, ...forwardSplines.slice().reverse()].join(';');

// The lead letter ends on the left, so the strokes settle into nearby halves of the brand mark.
const assemblyOrder = [3, 1, 2, 0];
const motionPaths = letters.map((letter, index) => {
  const forward = [letter, ...flightFrames.map(progress => fly(letter, letterCenters[index], progress)),
    brandMark.paths[assemblyOrder[index]]];
  return [...forward, ...forward.slice().reverse()].join(';');
});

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
        {letters.map((letter, index) => <path key={letter} d={letter}>
          <animate attributeName="d" dur={`${duration}s`} repeatCount="indefinite" keyTimes={keyTimes} calcMode="spline"
            keySplines={keySplines} values={motionPaths[index]}/>
        </path>)}
      </g>
      <g className="access-mark-still">
        {brandMark.paths.map(mark => <path key={mark} d={mark}/>)}
      </g>
    </svg>
  </div>;
}
