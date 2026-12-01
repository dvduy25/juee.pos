import brandMark from '../../../../website/src/brand-mark.json';

// The letter strokes use the same cubic commands as the website symbol.
const letters = [
  'M35 97C45 85 65 82 80 86C74 92 71 101 68 113C64 131 58 146 47 152C37 158 25 153 24 144C23 136 30 130 37 132C42 133 44 137 41 141',
  'M92 89C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'M171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'M213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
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
      strokeWidth="4.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <g className="access-mark-animated">
        {letters.map((letter, index) => {
          const mark = brandMark.paths[index];
          return <path key={letter} d={letter}>
            <animate attributeName="d" dur="4.4s" repeatCount="indefinite" keyTimes="0;0.11;0.36;0.61;0.86;1" calcMode="spline"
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
