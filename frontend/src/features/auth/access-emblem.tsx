import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M70 97C70 100.7 70 104.3 70 108C70 116 70 124 70 132C70 140 66 147 59 147C50 147 45 143 44 138C44 137.3 44 136.7 44 136C44 135.7 44 135.3 44 135',
  'M86 97C86 101.3 86 105.7 86 110C86 116.7 86 123.3 86 130C86 141 93 147 102 147C111 147 118 141 118 130C118 122.3 118 114.7 118 107C118 103.7 118 100.3 118 97',
  'M164 97C154.7 97 145.3 97 136 97C136 105 136 113 136 121C144 121 152 121 160 121C152 121 144 121 136 121C136 129.7 136 138.3 136 147C145.3 147 154.7 147 164 147',
  'M209 97C199.7 97 190.3 97 181 97C181 105 181 113 181 121C189 121 197 121 205 121C197 121 189 121 181 121C181 129.7 181 138.3 181 147C190.3 147 199.7 147 209 147',
];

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
      strokeWidth="6.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <g className="access-mark-animated">
        {letters.map((letter, index) => {
          const mark = brandMark.paths[index];
          return <path key={letter} d={letter}>
            <animate attributeName="d" dur="6s" repeatCount="indefinite" keyTimes="0;0.1;0.38;0.61;0.89;1" calcMode="spline"
              keySplines="0 0 1 1;0.4 0 0.2 1;0 0 1 1;0.4 0 0.2 1;0 0 1 1"
              values={[letter, letter, mark, mark, letter, letter].join(';')}/>
          </path>;
        })}
      </g>
      <g className="access-mark-still">
        {brandMark.paths.map(mark => <path key={mark} d={mark}/>)}
      </g>
    </svg>
  </div>;
}
