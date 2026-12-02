import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
];

const orbitCenter = 120;
const orbitRadius = 67;
const orbitSegmentAngle = 74 * Math.PI / (180 * 6);
const orbitHandle = (4 / 3) * Math.tan(orbitSegmentAngle / 4) * orbitRadius;

function orbitPoint(angle: number, tangent = 0) {
  const x = orbitCenter + orbitRadius * Math.cos(angle) - tangent * Math.sin(angle);
  const y = orbitCenter + orbitRadius * Math.sin(angle) + tangent * Math.cos(angle);
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

// Each stroke becomes the next six cubic segments of the same open circle.
const orbitPaths = letters.map((_, index) => {
  const start = 155 * Math.PI / 180 + index * 6 * orbitSegmentAngle;
  let path = `M${orbitPoint(start)}`;
  for (let segment = 0; segment < 6; segment++) {
    const from = start + segment * orbitSegmentAngle;
    const to = from + orbitSegmentAngle;
    path += `C${orbitPoint(from, orbitHandle)} ${orbitPoint(to, -orbitHandle)} ${orbitPoint(to)}`;
  }
  return path;
});

const duration = '4.4s';
const keyTimes = '0;0.08;0.17;0.34;0.45;0.55;0.66;0.83;0.92;1';
const hold = '0 0 1 1';
const morph = '0.4 0 0.2 1';
const turn = '0.35 0.08 0.65 0.92';
const keySplines = [hold, morph, turn, morph, hold, morph, turn, morph, hold].join(';');
const rotation = [0, 0, 0, 360, 360, 360, 360, 0, 0, 0]
  .map(angle => `${angle} ${orbitCenter} ${orbitCenter}`).join(';');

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
        <animateTransform attributeName="transform" type="rotate" dur={duration} repeatCount="indefinite"
          keyTimes={keyTimes} calcMode="spline" keySplines={keySplines} values={rotation}/>
        {letters.map((letter, index) => {
          const mark = brandMark.paths[index];
          const orbit = orbitPaths[index];
          return <path key={letter} d={letter}>
            <animate attributeName="d" dur={duration} repeatCount="indefinite" keyTimes={keyTimes} calcMode="spline"
              keySplines={keySplines} values={[letter, letter, orbit, orbit, mark, mark, orbit, orbit, letter, letter].join(';')}/>
          </path>;
        })}
      </g>
      <g className="access-mark-still">
        {brandMark.paths.map(mark => <path key={mark} d={mark}/>)}
      </g>
    </svg>
  </div>;
}
