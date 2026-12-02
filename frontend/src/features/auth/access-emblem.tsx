import brandMark from '../../../../website/src/brand-mark.json';

const wordmark = [
  'M41 139C44 133 36 128 29 131C21 134 21 146 28 151C40 160 55 149 62 135C68 122 68 100 79 86C65 81 45 85 34 96C46 80 75 74 92 89',
  'C93 101 83 115 79 129C75 142 79 149 89 150C100 151 110 140 117 128C125 114 128 101 134 91C130 109 120 127 119 138C118 145 123 148 131 143',
  'C130 135 133 122 143 111C137 107 137 99 144 93C151 87 164 86 171 95C165 85 152 87 144 95C136 103 137 113 147 116C154 119 162 114 157 111C149 105 136 119 131 130C126 142 134 152 146 151C155 150 165 144 171 136',
  'C172 126 176 118 185 111C179 107 179 99 186 93C193 87 206 86 213 95C207 85 194 87 186 95C178 103 179 113 189 116C196 119 204 114 199 111C191 105 178 119 173 130C168 142 176 152 188 151C203 150 214 140 220 133',
].join('');

function joinOutline(first: string, second: string) {
  return first + second.slice(second.indexOf('C'));
}

const upperLogo = joinOutline(brandMark.paths[0], brandMark.paths[1]);
const lowerLogo = joinOutline(brandMark.paths[2], brandMark.paths[3]);
const points = /(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g;
const angle = 29 * Math.PI / 180;
const cosine = Math.cos(angle) * 1.15;
const sine = Math.sin(angle) * 1.15;
// Unrotate the upper logo outline to create a starting rectangle with matching curves.
const rectangle = upperLogo.replace(points, (_, x: string, y: string) => {
  const dx = Number(x) - 120;
  const dy = Number(y) - 102.35;
  return `${(120 + dx * cosine - dy * sine).toFixed(2)} ${(120 + dx * sine + dy * cosine).toFixed(2)}`;
});

function moveRectangle(x: number, y: number) {
  return rectangle.replace(points, (_, rawX: string, rawY: string) =>
    `${(Number(rawX) + x).toFixed(2)} ${(Number(rawY) + y).toFixed(2)}`);
}

const upperRectangle = moveRectangle(-4, -34);
const lowerRectangle = moveRectangle(4, 34);
const wordStart = .14;
const wordWritten = wordStart + 2.5;
const wordRetract = wordWritten + .54;
const wordCleared = wordRetract + 1.2;
const rectangleStart = wordCleared + .13;
const splitStart = 1.07;
const merged = 4.06;
const rectangleCleared = 5.09;
const cycle = Number((rectangleStart + rectangleCleared + .15).toFixed(2));
const duration = `${cycle}s`;
const keyTimes = (...seconds: number[]) => seconds.map(time => (time / cycle).toFixed(5)).join(';');
const rectangleTimes = (...seconds: number[]) => keyTimes(0, ...seconds.map(time => rectangleStart + time), cycle);
const linear = '0 0 1 1';
const ease = '0.4 0 0.6 1';
const drawSplines = [linear, ease, linear, ease, linear].join(';');
const splitTimes = rectangleTimes(splitStart, 1.82, 2.49, 3.14, 3.64, merged);
const splitSplines = [linear, ease, ease, linear, ease, ease, linear].join(';');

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
        <path className="access-mark-word" d={wordmark} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1} opacity={0}>
          <animate attributeName="opacity" dur={duration} repeatCount="indefinite" calcMode="discrete"
            keyTimes={keyTimes(0, wordStart, wordCleared, cycle)} values="0;1;0;0"/>
          <animate attributeName="stroke-dashoffset" dur={duration} repeatCount="indefinite" calcMode="spline"
            keyTimes={keyTimes(0, wordStart, wordWritten, wordRetract, wordCleared, cycle)} keySplines={drawSplines} values="1;1;0;0;1;1"/>
        </path>
        <path className="access-mark-rectangle" d={rectangle} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1} opacity={0}>
          <animate attributeName="opacity" dur={duration} repeatCount="indefinite" calcMode="discrete"
            keyTimes={rectangleTimes(0, splitStart, merged, rectangleCleared)} values="0;1;0;1;0;0"/>
          <animate attributeName="stroke-dashoffset" dur={duration} repeatCount="indefinite" calcMode="spline"
            keyTimes={rectangleTimes(0, .83, 4.29, rectangleCleared)} keySplines={drawSplines} values="1;1;0;0;1;1"/>
        </path>
        <g className="access-mark-split" opacity={0}>
          <animate attributeName="opacity" dur={duration} repeatCount="indefinite" calcMode="discrete"
            keyTimes={rectangleTimes(splitStart, merged)} values="0;1;0;0"/>
          {[[upperRectangle, upperLogo], [lowerRectangle, lowerLogo]].map(([separated, logo]) => <path key={logo} d={rectangle}>
            <animate attributeName="d" dur={duration} repeatCount="indefinite" calcMode="spline"
              keyTimes={splitTimes} keySplines={splitSplines}
              values={[rectangle, rectangle, separated, logo, logo, separated, rectangle, rectangle].join(';')}/>
          </path>)}
        </g>
      </g>
      <g className="access-mark-still">
        {brandMark.paths.map(mark => <path key={mark} d={mark}/>)}
      </g>
    </svg>
  </div>;
}
