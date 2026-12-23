import { memo, useId } from 'react';

// Original local artwork. All the ridges share a fixed seed so renders stay
// motionless when the Android worker refreshes a card in the foreground.
function firs(count: number, from: number, to: number, y: (x: number) => number, size: number) {
  let seed = count * 737;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const p = (n: number) => n.toFixed(1);
  let path = '';
  for (let i = 0; i < count; i++) {
    const x = from + ((to - from) * (i + 0.25 * random())) / count,
      base = y(x);
    const h = size * (0.25 + random() * 0.92),
      w = h * (0.1 + random() * 0.09);
    path += 'M' + p(x) + ' ' + p(base - h);
    for (const sign of [1, -1]) {
      path += ' M' + p(x) + ' ' + p(base - h);
      for (let t = 1; t <= 5; t++) {
        const d = w * sign * (t / 5 + 0.15 * random());
        path += 'l' + p(d * 0.9) + ' ' + p(h * 0.22) + 'l' + p(-d * 0.78) + ' ' + p(-h * 0.05);
      }
      path += 'L' + p(x) + ' ' + p(base) + 'z';
    }
  }
  return path;
}
const far = firs(110, 414, 888, (x) => 326 - (x - 414) * 0.36 + Math.sin(x / 40) * 12, 22);
const mid = firs(62, 602, 904, (x) => 288 - (x - 600) * 0.35 + Math.sin(x / 23) * 10, 45);
const close = firs(33, 755, 910, (x) => 293 - (x - 755) * 0.45 + Math.sin(x / 18) * 13, 82);
const spires = firs(10, 827, 931, (x) => 321 - (x - 825) * 0.26, 152);
const pine =
  'M0-180l4 27 6 9-6-1 11 16-10-2 5 9 7 7-4 1 9 11-13-4 5 8 7 7-5 2 9 13-16-4 8 10 10 5-5 1 11 13-16-2-10-7 6 12 12 8-5 1 14 11-16-2-16-9-1 39-5 .4-1-39-12 8-16 6 6-9-9 4 9-12 10-6 7-11-9 5-11 2 7-9-6 2 8-11 9-5 4-7-17 7 7-11-6 2 10-13 8-5 3-7-13 6 6-10-5 2 7-12 6-7-9 4 8-13-3 1 5-15z';
export const TrailArt = memo(function TrailArt() {
  const id = useId().replace(/:/g, '');
  const url = (part: string) => 'url(#' + id + part + ')';
  return (
    <svg className="trail-art" viewBox="0 0 880 376" preserveAspectRatio="none" fill="none" aria-hidden>
      <defs>
        <linearGradient id={id + 'sky'} x1="0" y1="0" x2=".8" y2=".5">
          <stop stopColor="#edf1e1" />
          <stop offset="1" stopColor="#f9f1d9" />
        </linearGradient>
        <linearGradient id={id + 'shade'} x2="0" y2="1">
          <stop stopColor="#386c59" />
          <stop offset="1" stopColor="#174035" />
        </linearGradient>
        <linearGradient id={id + 'mist'}>
          <stop stopColor="#eef2e3" />
          <stop offset=".29" stopColor="#eef2e3" stopOpacity=".92" />
          <stop offset=".58" stopColor="#eef2e3" stopOpacity="0" />
        </linearGradient>
        <filter id={id + 'grain'} x="0" y="0" width="1" height="1">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".49"
            numOctaves="3"
            seed="18"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <path d="M0 0h880v376H0z" fill={url('sky')} />
      <circle cx="657" cy="96" r="47" fill="#f4ae64" />
      <circle cx="657" cy="96" r="55" stroke="#f2c88f" strokeWidth="1.15" opacity=".6" />
      <path
        fill="#fffdf1"
        opacity=".77"
        d="M371 120l87-4 17-3 33 2 72 2 21 3-170 1zm184-54 31-4 36 2 34 2h-99zm96 43 76-7 39 2 35 6-106 1zm-291 73 162-9 86 6-110 8z"
      />
      <g stroke="#39574c" strokeWidth="2.4" strokeLinecap="round">
        <path d="M512 95q10-3 17 4 3-9 13-12M546 79q6-2 10 1 2-6 9-8M509 73q5-2 8 2 3-5 8-6" />
      </g>
      <path
        fill="#dce4d3"
        d="M0 225l165-36 36 3 51-21 30-3 51-25 56 23 18-2 42 19 31-3 28-14 46-11 46-26 29 8 39 13 67-7 48-26 28-4 28-16 29 4 38-20 22 2v311H0z"
      />
      <path
        fill="#c9d9c8"
        d="M70 286l154-85 78 19 42-11 37-6 25-13 42-7 41-19 27-1 70 27 44 11 39-23 48-18 18-13 25-4 51-20 41-28 17 2 30-29 26-5v314H71z"
      />
      <path
        fill="#a4c0af"
        d="M-4 321q122-20 207-79l70 16 48-9 54-18 45-13 39-23 12 6 18-6 56 13 29-5 46-28 54-16 33-17 28 2 31-12 46-8 32-8 38-22v290H0z"
      />
      <path fill="#e7eadb" opacity=".72" d="M208 257q131-22 176-41 53-7 127-1l144 2-172 19-149 36z" />
      <path
        fill="#7da792"
        d="M305 292q96-37 136-36l90-5 74-29 27-22 47-3 87-35 31-25 60-10 33-18v280H177z"
      />
      <g fill="#598b74">
        <path d={far} />
        <path d="M413 328l26-20 34-16 45-1 43-1 41-24 41-29 40-19 40-14 51-14 61-17 55-20v233H394z" />
      </g>
      <path fill="#b9cdb5" d="M0 275l75-10 93 14q118 38 210 21l104-29 62 1 92-9-195 73H0z" />
      <path d="M0 291q190-70 328 19l82 18 218-29 272-97v176H0z" fill="#8caf96" />
      <g fill="#356e5b">
        <path d={mid} />
        <path d="M556 319l51-32 29-4 79-45 64-14 55-28 54-10v199H506z" />
      </g>
      <path
        d="M126 376q35-65 195-50c94 7 116-39 195-43 66-5 107-27 151-17 33 6 92 32 140 25l85-25v134z"
        fill="#739f67"
      />
      <path
        d="M249 387q62-25 104-24c83-3 104-52 209-55 55-2 81-26 120-26l72 21 84-1 60-16v107z"
        fill="#467956"
      />
      <g fill="#225242">
        <path d={close} />
        <path d={spires} />
        <path d={pine} transform="translate(785 297) scale(.77 .87)" />
        <path d={pine} transform="translate(835 278) scale(1 1.14)" />
        <path d={pine} transform="translate(865 285) scale(1.45 1.38)" />
        <path d={pine} transform="translate(753 293) scale(.45 .55)" />
      </g>
      <path d="M387 376q150-9 195-43c69-48 128-31 203-54q90-28 130-58v166H387z" fill={url('shade')} />
      <path
        fill="#f6e5ae"
        d="M650 266c-9 10-87 20-72 26 15 7 127-10 144 13 9 16-151 26-114 71h-80c21-56 167-57 170-69 2-9-70-6-108-8-74-4 54-25 56-33z"
      />
      <path fill="#ffc56c" opacity=".63" d="M550 376c10-24 47-36 72-42-28 12-35 17-43 42z" />
      <path d="M0 0h880v376H0z" fill={url('mist')} />
      <g transform="translate(651 265)">
        <ellipse cy="2" rx="16" ry="2" fill="#1f352b" opacity=".35" />
        <path d="M-6-18l-6 18h5l8-13L5 1h6L7-16z" fill="#212f2b" />
        <path d="M-9-30q1-7 9-9 10 0 9 20l-3 6-13-2z" fill="#ec5a20" />
        <path d="M-1-33 7-22l8-4" stroke="#fb8a37" strokeWidth="5" strokeLinecap="round" />
        <path d="M-9-34q-8 2-6 17l9 1 3-15z" fill="#30483e" />
        <path d="M15-29 14 2" stroke="#352e23" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="1" cy="-40" r="5.4" fill="#413428" />
        <path d="M-5-41q2-8 10-4l2 4h3v2z" fill="#d84a21" />
      </g>
      <path d="M677 376q112-11 148-46 31-28 66-32v85z" fill="#173d33" />
      <g fill="#173d33">
        <path d={pine} transform="translate(865 370) scale(.92)" />
        <path d={pine} transform="translate(816 383) scale(.5 .62)" />
      </g>
      <g opacity=".7" stroke="#bad295" strokeWidth="2" strokeLinecap="round">
        <path d="M719 359l-7-14m8 14 2-12m2 12 4-6m31-15-4-9m5 9 4-13m-85 41-5-10m6 10 3-7M470 337l-4-8m5 8 3-10" />
      </g>
      <path d="M0 0h880v376H0z" filter={url('grain')} opacity=".19" style={{ mixBlendMode: 'multiply' }} />
    </svg>
  );
});
