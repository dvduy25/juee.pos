import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
];

const wordmark = letters.join('') + 'M80 86C84 84 89 85 92 89';
const assembled = brandMark.paths.join('') + 'M107.7 80.1C107.7 80.1 107.7 80.1 107.7 80.1';
const smooth = (progress: number) => progress * progress * (3 - 2 * progress);

function risingWordmark(progress: number) {
  if (progress === 0) return wordmark;

  const swell = Math.sin(Math.PI * progress);
  const squeeze = smooth(progress);
  // All the letters share this bend, so joined strokes stay together as the right edge lifts first.
  return wordmark.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, rawX: string, rawY: string) => {
    const x = Number(rawX);
    const y = Number(rawY);
    const along = Math.min(1, Math.max(0, (x - 24) / 196));
    const delay = .34 * (1 - along);
    const rise = smooth(Math.max(0, (progress - delay) / (1 - delay)));
    const wave = 16 * swell * Math.sin(2 * Math.PI * (.9 * along + .92 * progress));
    const liftedX = 120 + (x - 120) * (1 - .17 * squeeze) + 15 * swell;
    const liftedY = 121 + (y - 121) * (1 - .1 * squeeze) - (49 + 12 * along) * rise + wave;
    return `${liftedX.toFixed(2)} ${liftedY.toFixed(2)}`;
  });
}

const duration = 5;
const flightFrames = Array.from({ length: 19 }, (_, index) => index / 18);
const forwardTimes = [0, ...flightFrames.map(progress => .45 + 1.42 * progress), 2.25];
const keyTimes = [...forwardTimes, ...forwardTimes.map(time => duration - time).reverse()]
  .map(time => (time / duration).toFixed(4)).join(';');
const linear = '0 0 1 1';
const morph = '0.4 0 0.6 1';
const forwardSplines = [...flightFrames.map(() => linear), morph];
const keySplines = [...forwardSplines, linear, ...forwardSplines.slice().reverse()].join(';');

const forwardPaths = [wordmark, ...flightFrames.map(risingWordmark), assembled];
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
