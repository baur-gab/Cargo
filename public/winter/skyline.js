// Векторные силуэты Астаны и Китая для светлой темы кабинета (стиль «Фирменный градиент»)
(function () {
  const G = 0; // земля = y 0, всё рисуется вверх (отрицательные y)
  const roof = (w0, y0, w1, y1) => `M${-w0 - 5} ${y0 - 3} Q${-w0 + 6} ${y0 - 2} ${-w1} ${y1} L${w1} ${y1} Q${w0 - 6} ${y0 - 2} ${w0 + 5} ${y0 - 3} L${w0 - 4} ${y0} L${-w0 + 4} ${y0}Z`;
  const win = (x0, x1, y0, y1, sx, sy, p = 0.55, seed = 1) => { let s = seed * 9301, o = ''; for (let y = y0; y > y1; y -= sy) for (let x = x0; x < x1; x += sx) { s = (s * 16807) % 2147483647; if (s / 2147483647 < p) o += `<rect class="w" x="${x}" y="${y}" width="${sx * .45}" height="${sy * .45}"/>`; } return o; };

  const L = {
    baiterek: () => `
      <ellipse class="halo" cx="0" cy="-196" rx="60" ry="60"/>
      <path class="s" d="M-44 0 L-36 -12 L36 -12 L44 0Z"/>
      <path class="s" d="M-10 -12 L-6 -150 L6 -150 L10 -12Z"/>
      <path class="l" d="M-8 -30 L8 -60 M8 -30 L-8 -60 M-7 -70 L7 -100 M7 -70 L-7 -100 M-6 -110 L6 -140 M6 -110 L-6 -140"/>
      <path class="br" d="M-6 -150 C-22 -165 -36 -186 -31 -214 M6 -150 C22 -165 36 -186 31 -214 M-3 -150 C-12 -170 -24 -192 -19 -220 M3 -150 C12 -170 24 -192 19 -220 M0 -150 L0 -176 M-5 -152 C-30 -160 -44 -176 -40 -196 M5 -152 C30 -160 44 -176 40 -196"/>
      <circle class="a" cx="0" cy="-196" r="19"/>
      <path class="ah" d="M-19 -196 Q0 -186 19 -196 M-15 -207 Q0 -200 15 -207"/>`,
    khan: () => `
      <ellipse class="halo" cx="0" cy="-60" rx="120" ry="70"/>
      <path class="s k" d="M-104 0 C-74 -20 -14 -90 14 -168 L22 -172 C36 -110 72 -30 104 0Z"/>
      <path class="l" d="M18 -170 Q-30 -70 -72 -10 M18 -170 Q-4 -60 -30 -2 M18 -170 Q22 -60 18 0 M18 -170 Q46 -60 62 -4 M-80 -16 Q10 -36 92 -10 M-50 -44 Q14 -62 70 -40 M-20 -84 Q18 -96 46 -84 M2 -126 Q18 -132 32 -126"/>
      <path class="br" d="M18 -170 L21 -196"/>
      <ellipse class="s" cx="0" cy="-2" rx="104" ry="6"/>`,
    pyramid: () => `
      <path class="s p" d="M-62 0 L0 -118 L62 0Z"/>
      <path class="l" d="M-47 -28 H47 M-31 -58 H31 M-21 -78 H21 M-31 0 L0 -118 L31 0 M0 0 V-118"/>
      <path class="a" d="M-16 -88 L0 -118 L16 -88Z"/>`,
    mosque: () => `
      ${[-92, -60, 60, 92].map((x) => `<path class="s" d="M${x - 4} 0 V-128 L${x - 6} -130 L${x} -152 L${x + 6} -130 L${x + 4} -128 V0Z"/><path class="l" d="M${x - 6} -96 H${x + 6} M${x - 6} -60 H${x + 6}"/><circle class="a sm" cx="${x}" cy="-155" r="2.4"/>`).join('')}
      <path class="s" d="M-74 0 V-40 H74 V0Z"/>
      <path class="s" d="M-56 -40 C-56 -62 -36 -66 -36 -40Z M56 -40 C56 -62 36 -66 36 -40Z"/>
      <path class="s" d="M-34 -40 V-52 H34 V-40Z"/>
      <path class="s m" d="M-34 -52 C-36 -96 -8 -98 0 -112 C8 -98 36 -96 34 -52Z"/>
      <path class="br" d="M0 -112 V-124"/><circle class="a sm" cx="0" cy="-127" r="3"/>
      ${win(-66, 66, -14, -38, 9, 10, .9, 3)}`,
    akorda: () => `
      <path class="s" d="M-86 0 V-48 H86 V0Z"/>
      <path class="s" d="M-38 -48 V-62 H38 V-48Z"/>
      <path class="l" d="${Array.from({ length: 9 }, (_, i) => `M${-32 + i * 8} -6 V-46`).join(' ')}"/>
      <path class="s" d="M-20 -62 V-74 H20 V-62Z"/>
      <path class="s d" d="M-23 -74 C-23 -100 23 -100 23 -74Z"/>
      <path class="br" d="M0 -96 V-120"/><path class="s" d="M-2.5 -96 L0 -148 L2.5 -96Z"/><circle class="a sm" cx="0" cy="-150" r="4"/>
      ${win(-80, -42, -14, -44, 8, 10, .8, 5)}${win(42, 80, -14, -44, 8, 10, .8, 6)}`,
    nuralem: () => `
      <ellipse class="halo" cx="0" cy="-64" rx="70" ry="70"/>
      <path class="s" d="M-28 0 L-14 -14 L14 -14 L28 0Z"/>
      <circle class="s n" cx="0" cy="-64" r="50"/>
      <path class="l" d="M-50 -64 H50 M-44 -88 H44 M-44 -40 H44 M-30 -105 H30 M-30 -23 H30 M0 -114 C-30 -100 -30 -28 0 -14 M0 -114 C30 -100 30 -28 0 -14 M0 -114 V-14"/>`,
    arch: () => `
      <path class="s" d="M-34 0 V-96 H-16 V0Z M16 0 V-96 H34 V0Z M-40 -96 H40 V-112 H-40Z"/>
      <path class="s" d="M-16 -96 Q0 -80 16 -96Z"/>
      <path class="s" d="M-12 -112 C-12 -126 12 -126 12 -112Z"/><path class="br" d="M0 -124 V-134"/>`,
    // ——— Китай ———
    heaven: () => `
      <ellipse class="halo" cx="0" cy="-80" rx="90" ry="70"/>
      <path class="s t" d="M-84 0 V-8 H84 V0Z M-72 -8 V-16 H72 V-8Z M-60 -16 V-24 H60 V-16Z"/>
      <path class="s r" d="M-40 -24 V-48 H40 V-24Z M-30 -64 V-80 H30 V-64Z M-20 -94 V-108 H20 V-94Z"/>
      <path class="l" d="M-30 -26 V-46 M-15 -26 V-46 M0 -26 V-46 M15 -26 V-46 M30 -26 V-46"/>
      <path class="s g" d="${roof(60, -48, 38, -64)} ${roof(46, -80, 26, -94)} M-37 -106 Q-30 -112 -18 -122 Q-6 -132 0 -138 Q6 -132 18 -122 Q30 -112 37 -106 L33 -108 L-33 -108Z"/>
      <circle class="a sm" cx="0" cy="-142" r="4.5"/>`,
    pagoda: () => {
      let o = '<path class="s r" d="M-30 0 V-20 H30 V0Z"/>', y = -20, w = 30;
      for (let i = 0; i < 7; i++) { const h = 20 - i * 1.2, w1 = w - 3; o += `<path class="s g" d="${roof(w + 8, y, w1 - 4, y - 6)}"/><path class="s r" d="M${-w1 + 4} ${y - 6} V${y - 6 - h} H${w1 - 4} V${y - 6}Z"/>`; o += win(-w1 + 8, w1 - 6, y - 10, y - 4 - h, 8, 12, .7, i + 2); y -= 6 + h; w = w1; }
      return o + `<path class="s g" d="${roof(w + 8, y, 4, y - 14)}"/><path class="br" d="M0 ${y - 14} V${y - 34}"/><circle class="a sm" cx="0" cy="${y - 36}" r="3"/>`;
    },
    pearl: () => `
      <ellipse class="halo" cx="0" cy="-90" rx="70" ry="60"/>
      <path class="s" d="M-44 0 L-10 -58 L-4 -56 L-34 0Z M44 0 L10 -58 L4 -56 L34 0Z M-4 0 L-2 -50 L2 -50 L4 0Z"/>
      <path class="s" d="M-9 -60 V-200 H-4 V-60Z M4 -60 V-200 H9 V-60Z M-2 -60 V-200 H2 V-60Z"/>
      ${[-120, -134, -148, -162].map((y) => `<circle class="a sm2" cx="0" cy="${y}" r="5"/>`).join('')}
      <circle class="s pk" cx="0" cy="-86" r="32"/>
      <circle class="s pk" cx="0" cy="-206" r="20"/>
      <path class="s" d="M-3 -224 V-246 H3 V-224Z"/><circle class="s pk" cx="0" cy="-250" r="7"/>
      <path class="br" d="M0 -256 V-292"/>
      <path class="l" d="M-32 -86 H32 M-28 -100 H28 M-28 -72 H28 M-20 -206 H20 M-17 -214 H17 M-17 -198 H17"/>`,
    shanghai: () => `
      <path class="s" d="M-30 0 C-29 -110 -24 -210 -12 -292 L8 -298 C16 -210 26 -110 30 0Z"/>
      <path class="l" d="M30 0 C6 -110 18 -220 8 -298 M-30 -20 C-10 -80 -14 -160 -12 -292"/>
      ${win(-24, 22, -10, -250, 7, 9, .25, 9)}`,
    swfc: () => `
      <path class="s" fill-rule="evenodd" d="M-24 0 L-12 -258 L12 -258 L24 0Z M-8 -246 L8 -246 L7 -230 L-7 -230Z"/>
      <path class="l" d="M0 0 V-226"/>
      ${win(-18, 16, -10, -220, 6, 9, .22, 4)}`,
    canton: () => `
      <ellipse class="halo" cx="0" cy="-150" rx="50" ry="120"/>
      <path class="s c" d="M-30 0 Q-2 -176 -16 -244 L16 -244 Q2 -176 30 0Z"/>
      <path class="l" d="${Array.from({ length: 9 }, (_, i) => { const y = -i * 26; return `M${-30 + i * 2.6} ${y} L${16 - i * .2} ${y - 60}`; }).join(' ')} ${Array.from({ length: 9 }, (_, i) => { const y = -i * 26; return `M${30 - i * 2.6} ${y} L${-16 + i * .2} ${y - 60}`; }).join(' ')}"/>
      <path class="br" d="M0 -244 V-306"/>`,
    gate: () => `
      <path class="s r" fill-rule="evenodd" d="M-114 0 V-40 H114 V0Z ${[-72, -36, 0, 36, 72].map((x) => `M${x - 7} 0 V-18 Q${x} -27 ${x + 7} -18 V0Z`).join(' ')}"/>
      <path class="s t" d="M-88 -40 V-46 H88 V-40Z"/>
      <path class="s r" d="M-72 -46 V-62 H72 V-46Z"/>
      <path class="l" d="${Array.from({ length: 10 }, (_, i) => `M${-64 + i * 14.2} -47 V-61`).join(' ')}"/>
      <path class="s g" d="${roof(84, -62, 64, -72)}"/>
      <path class="s r" d="M-58 -72 V-82 H58 V-72Z"/>
      <path class="s g" d="${roof(78, -82, 52, -98)} M-54 -98 H54 V-102 H-54Z"/>
      ${win(-104, 104, -30, -38, 12, 12, .9, 7)}`,
  };

  const wall = (x0, x1, base) => { // Великая стена по холмам
    const pts = []; for (let x = x0; x <= x1; x += 10) pts.push([x, base - 34 - 22 * Math.sin((x - x0) / 70) - 14 * Math.sin((x - x0) / 23)]);
    const d = 'M' + pts.map((p) => p.join(' ')).join(' L');
    const hill = d + ` L${x1} ${base} L${x0} ${base}Z`;
    const towers = pts.filter((_, i) => i % 9 === 4).map(([x, y]) => `<path class="s wl" d="M${x - 8} ${y + 4} V${y - 14} H${x + 8} V${y + 4}Z M${x - 10} ${y - 14} L${x} ${y - 21} L${x + 10} ${y - 14}Z"/>`).join('');
    return `<g class="wallg"><path class="hill" d="${hill}"/><path class="wl2" d="${d}"/><path class="crn" d="${pts.map((p) => `M${p[0]} ${p[1] - 2}`).join(' ').replace(/M/g, 'M')}"/>${towers}</g>`;
  };
  const city = (x0, x1, base, seed) => { let s = seed, o = ''; for (let x = x0; x < x1;) { s = (s * 16807) % 2147483647; const w = 18 + (s % 30), h = 30 + ((s >> 3) % 70); o += `<path class="cty" d="M${x} ${base} V${base - h} H${x + w} V${base}Z"/>` + win(x + 3, x + w - 3, base - 6, base - h + 4, 6, 8, .3, s % 97); x += w + 2; } return o; };


  window.wntSkyline = function () {
    const W = innerWidth < 700;
    const VW = W ? 640 : 1920, VH = 380, GY = 312;
  const place = W
    ? [['nuralem', 48, .7], ['khan', 148, .75], ['baiterek', 252, .85], ['pyramid', 342, .7], ['heaven', 432, .7], ['pearl', 518, .8], ['pagoda', 600, .6]]
    : [['arch', 70, .9], ['nuralem', 175, .95], ['khan', 450, 1.05], ['akorda', 600, .95], ['baiterek', 770, 1.12], ['pyramid', 905, .95], ['mosque', 1060, .9],
       ['heaven', 1290, .95], ['pagoda', 1430, .82], ['gate', 1575, .85], ['canton', 1720, .95], ['pearl', 1810, 1.05], ['swfc', 1872, .9], ['shanghai', 1900, 1]];
  const china = new Set(['heaven', 'pagoda', 'pearl', 'shanghai', 'swfc', 'canton', 'gate']);


    const STY = `
      .sky .s{fill:url(#br1);stroke:none} .sky .cn .s{fill:url(#br2)}
      .sky .l{fill:none;stroke:#ffffff;stroke-width:.7;opacity:.35}
      .sky .br{fill:none;stroke:#5a6dff;stroke-width:2.4;stroke-linecap:round} .sky .cn .br{stroke:#8a5cff}
      .sky .a{fill:url(#sun)} .sky .ah{fill:none;stroke:#b8741a;stroke-width:.8;opacity:.6} .sky .a.sm,.sky .a.sm2{fill:#ffd166}
      .sky .w{fill:#ffffff;opacity:.8}
      .sky .halo,.sky .crn{display:none}
      .sky .hill{fill:#cfd9fb} .sky .wl2{fill:none;stroke:#b9c6fa;stroke-width:3} .sky .wallg .s{fill:#b9c6fa}
      .sky .cty{fill:#d3dcfa} .sky .bg .w{display:none}
      .sky .bg{opacity:1}`;
    const K = W ? 1 : .8;
    const items = place.map(([k, x, s]) => `<g class="${china.has(k) ? 'cn' : 'kz'}" transform="translate(${x} ${GY}) scale(${s * K})">${L[k]()}</g>`).join('');
    const back = `<g class="bg">${city(0, VW, GY, 11)}${W ? '' : wall(1160, 1920, GY - 6)}</g>`;
    return `<svg class="sky" viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><defs><radialGradient id="sun" cx=".38" cy=".35" r=".7"><stop offset="0" stop-color="#fff6c8"/><stop offset=".45" stop-color="#ffc94a"/><stop offset="1" stop-color="#d9860f"/></radialGradient><linearGradient id="br1" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#2f6bff"/><stop offset="1" stop-color="#7a8cff"/></linearGradient><linearGradient id="br2" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#7a5cff"/><stop offset="1" stop-color="#c08cff"/></linearGradient></defs><style>${STY}</style>${back}${items}</svg>`;
  };
})();
