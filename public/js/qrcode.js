/* ============================================================================
 * Photon Arena — Self-Contained Local ISO/IEC 18004 QR Code Canvas Generator
 * Zero external image API calls, zero CDN dependencies. Supports Byte Mode
 * Versions 1 to 6 (Error Correction Level L) for URLs up to 134 bytes.
 * ============================================================================ */
(function (global) {
  "use strict";

  // Version table for EC Level L: [totalCodewords, ecCodewordsPerBlock, dataCodewords, alignmentCoords]
  const VERSION_TABLE = [
    null,
    { total: 26, ec: 7, data: 19, align: [] },
    { total: 44, ec: 10, data: 34, align: [6, 18] },
    { total: 70, ec: 15, data: 55, align: [6, 22] },
    { total: 100, ec: 20, data: 80, align: [6, 26] },
    { total: 134, ec: 26, data: 108, align: [6, 30] },
    { total: 172, ec: 18, blocks: 2, data: 136, align: [6, 34] }
  ];

  // GF(256) log/exp tables for Reed-Solomon Error Correction (primitive poly 0x11d)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const root = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(dataBytes, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const msg = new Uint8Array(dataBytes.length + ecCount);
    msg.set(dataBytes, 0);
    for (let i = 0; i < dataBytes.length; i++) {
      const coef = msg[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          msg[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return msg.slice(dataBytes.length);
  }

  function encodeDataBytes(text) {
    const utf8 = new TextEncoder().encode(text);
    let version = 1;
    while (version <= 6 && utf8.length + 2 > VERSION_TABLE[version].data) {
      version++;
    }
    if (version > 6) version = 6;
    const vInfo = VERSION_TABLE[version];

    const bits = [];
    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >> i) & 1);
      }
    }

    // Byte mode indicator (0100) + character count (8 bits for v1-9)
    pushBits(0b0100, 4);
    pushBits(utf8.length, 8);
    for (let i = 0; i < utf8.length; i++) {
      pushBits(utf8[i], 8);
    }

    const maxDataBits = vInfo.data * 8;
    const termLen = Math.min(4, maxDataBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = new Uint8Array(vInfo.data);
    const byteLen = bits.length / 8;
    for (let i = 0; i < byteLen; i++) {
      let b = 0;
      for (let k = 0; k < 8; k++) {
        b = (b << 1) | bits[i * 8 + k];
      }
      dataCodewords[i] = b;
    }

    const padBytes = [0xec, 0x11];
    for (let i = byteLen; i < vInfo.data; i++) {
      dataCodewords[i] = padBytes[(i - byteLen) % 2];
    }

    let finalCodewords;
    if (vInfo.blocks === 2) {
      const half = vInfo.data / 2;
      const b1 = dataCodewords.slice(0, half);
      const b2 = dataCodewords.slice(half);
      const ec1 = rsEncode(b1, vInfo.ec);
      const ec2 = rsEncode(b2, vInfo.ec);
      finalCodewords = [];
      for (let i = 0; i < half; i++) {
        finalCodewords.push(b1[i], b2[i]);
      }
      for (let i = 0; i < vInfo.ec; i++) {
        finalCodewords.push(ec1[i], ec2[i]);
      }
    } else {
      const ecBytes = rsEncode(dataCodewords, vInfo.ec);
      finalCodewords = Array.from(dataCodewords).concat(Array.from(ecBytes));
    }

    return { version, vInfo, codewords: finalCodewords };
  }

  function buildMatrix(text) {
    const { version, vInfo, codewords } = encodeDataBytes(text);
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Int8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunctionModule(r, c, dark) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function drawFinder(row, col) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = row + dr;
          const c = col + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunctionModule(r, c, inOuter && (onBorder || inCore));
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunctionModule(6, i, i % 2 === 0);
      setFunctionModule(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const coords = vInfo.align;
    for (let i = 0; i < coords.length; i++) {
      for (let j = 0; j < coords.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) {
          continue;
        }
        const cr = coords[i];
        const cc = coords[j];
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunctionModule(cr + dr, cc + dc, dark);
          }
        }
      }
    }

    // Reserve format information areas & dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) isFunc[8][i] = 1;
        if (!isFunc[i][8]) isFunc[i][8] = 1;
      }
      if (i < 8) {
        if (!isFunc[8][size - 1 - i]) isFunc[8][size - 1 - i] = 1;
        if (!isFunc[size - 1 - i][8]) isFunc[size - 1 - i][8] = 1;
      }
    }
    setFunctionModule(size - 8, 8, true);

    // Place data bits in upward/downward 2-column zig-zag
    const dataBits = [];
    for (const byte of codewords) {
      for (let b = 7; b >= 0; b--) {
        dataBits.push((byte >> b) & 1);
      }
    }

    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            const dark = bitIdx < dataBits.length ? dataBits[bitIdx++] === 1 : false;
            // Mask pattern 0: (r + c) % 2 === 0
            const masked = ((r + c) % 2 === 0) ? !dark : dark;
            modules[r][c] = masked ? 1 : 0;
          }
        }
      }
      upward = !upward;
    }

    // Write Format Info for EC Level L (01) and Mask 0 (000) => precomputed BCH 15-bit value 0x77c4
    const formatBits = 0x77c4;
    for (let i = 0; i <= 5; i++) setFunctionModule(8, i, ((formatBits >> i) & 1) === 1);
    setFunctionModule(8, 7, ((formatBits >> 6) & 1) === 1);
    setFunctionModule(8, 8, ((formatBits >> 7) & 1) === 1);
    setFunctionModule(7, 8, ((formatBits >> 8) & 1) === 1);
    for (let i = 9; i < 15; i++) setFunctionModule(14 - i, 8, ((formatBits >> i) & 1) === 1);

    for (let i = 0; i < 8; i++) setFunctionModule(8, size - 1 - i, ((formatBits >> i) & 1) === 1);
    for (let i = 8; i < 15; i++) setFunctionModule(size - 15 + i, 8, ((formatBits >> i) & 1) === 1);

    return { size, modules };
  }

  function renderToCanvas(canvas, text, opts = {}) {
    if (!canvas || !text) return;
    const { size, modules } = buildMatrix(text);
    const quietZone = 3;
    const totalModules = size + quietZone * 2;
    const targetPx = opts.size || 220;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = targetPx * dpr;
    canvas.height = targetPx * dpr;
    canvas.style.width = `${targetPx}px`;
    canvas.style.height = `${targetPx}px`;

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // High-contrast scannable white background with rounded frame
    ctx.fillStyle = opts.lightColor || "#ffffff";
    ctx.fillRect(0, 0, targetPx, targetPx);

    const cell = targetPx / totalModules;
    ctx.fillStyle = opts.darkColor || "#040818";

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c]) {
          const x = Math.floor((c + quietZone) * cell);
          const y = Math.floor((r + quietZone) * cell);
          const w = Math.ceil((c + quietZone + 1) * cell) - x;
          const h = Math.ceil((r + quietZone + 1) * cell) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
  }

  global.QuantumQR = {
    buildMatrix,
    renderToCanvas
  };
})(window);
