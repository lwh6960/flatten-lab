/*
 * scanner.js：文件攤平
 * 找出照片中的文件四個角 → 求透視變換矩陣 → 把歪斜的文件拉成正面 → 去除陰影
 */
(function (root) {
  'use strict';
  const F = root.Filters || require('./filters.js');

  /** 以平均值縮小影像，偵測四角時不需要原尺寸 */
  function shrink(gray, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(gray.width, gray.height));
    if (scale === 1) return { img: gray, scale };
    const w = Math.max(1, Math.round(gray.width * scale));
    const h = Math.max(1, Math.round(gray.height * scale));
    const out = F.makeGray(w, h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * gray.height) / h);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * gray.height) / h));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor((x * gray.width) / w);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * gray.width) / w));
        let sum = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += gray.data[j * gray.width + i];
        out.data[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
      }
    }
    return { img: out, scale };
  }

  /** 從畫面四邊往內填滿，碰到邊緣線就停；填不到的地方就是被線圍住的物體 */
  function enclosed(edges) {
    const { width: w, height: h, data: e } = edges;
    const out = F.makeGray(w, h);
    out.data.fill(255);
    const stack = [];
    const visit = (i) => { if (!e[i] && out.data[i]) { out.data[i] = 0; stack.push(i); } };
    for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
    }
    return out;
  }

  /** 最大的連通區域，回傳面積與每列最左、最右的邊界點 */
  function largestRegion(mask) {
    const { width: w, height: h, data: m } = mask;
    const seen = new Uint8Array(w * h);
    let best = null;
    for (let start = 0; start < m.length; start++) {
      if (!m[start] || seen[start]) continue;
      const left = new Int32Array(h).fill(w);
      const right = new Int32Array(h).fill(-1);
      const stack = [start];
      seen[start] = 1;
      let area = 0;
      while (stack.length) {
        const i = stack.pop();
        const x = i % w;
        const y = (i - x) / w;
        area++;
        if (x < left[y]) left[y] = x;
        if (x > right[y]) right[y] = x;
        const go = (n) => { if (m[n] && !seen[n]) { seen[n] = 1; stack.push(n); } };
        if (x > 0) go(i - 1);
        if (x < w - 1) go(i + 1);
        if (y > 0) go(i - w);
        if (y < h - 1) go(i + w);
      }
      if (!best || area > best.area) best = { area, left, right };
    }
    if (!best) return null;
    const points = [];
    for (let y = 0; y < h; y++) {
      if (best.right[y] < 0) continue;
      points.push([best.left[y], y], [best.right[y], y]);
    }
    return { area: best.area, points };
  }

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  /** 凸包（Andrew 單調鏈）：像橡皮筋一樣包住所有點 */
  function convexHull(points) {
    const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list) => {
      const s = [];
      for (const q of list) {
        while (s.length >= 2 && cross(s[s.length - 2], s[s.length - 1], q) <= 0) s.pop();
        s.push(q);
      }
      s.pop();
      return s;
    };
    return half(p).concat(half(p.reverse()));
  }

  function polygonArea(p) {
    let a = 0;
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length];
      a += p[i][0] * q[1] - q[0] * p[i][1];
    }
    return Math.abs(a) / 2;
  }

  /** 從凸包頂點中選 4 個，讓圍出的四邊形面積最大，這 4 點就是文件的角 */
  function largestQuad(hull) {
    // 頂點太多時，每次刪掉「對形狀影響最小」的點，直到剩 24 個
    const pts = hull.slice();
    while (pts.length > 24) {
      let worst = 0;
      let min = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[(i + pts.length - 1) % pts.length];
        const t = Math.abs(cross(a, pts[i], pts[(i + 1) % pts.length]));
        if (t < min) { min = t; worst = i; }
      }
      pts.splice(worst, 1);
    }
    if (pts.length < 4) return null;
    let best = null;
    let max = 0;
    const n = pts.length;
    for (let a = 0; a < n - 3; a++) for (let b = a + 1; b < n - 2; b++) {
      for (let c = b + 1; c < n - 1; c++) for (let d = c + 1; d < n; d++) {
        const quad = [pts[a], pts[b], pts[c], pts[d]];
        const area = polygonArea(quad);
        if (area > max) { max = area; best = quad; }
      }
    }
    return best;
  }

  /** 排成 左上、右上、右下、左下 */
  function orderCorners(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4;
    const cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const ring = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let start = 0;
    for (let i = 1; i < 4; i++) if (ring[i][0] + ring[i][1] < ring[start][0] + ring[start][1]) start = i;
    return [0, 1, 2, 3].map((i) => ring[(start + i) % 4]);
  }

  /**
   * 自動找文件四角。找不到時回傳 null，由使用者自己拖曳。
   * 準備兩種遮罩各試一次：Canny 邊緣圍出的區域、Otsu 分出的亮部，取形狀最像四邊形的。
   */
  function findDocument(img) {
    const { img: small, scale } = shrink(F.toGray(img), 500);
    const smooth = F.gaussian(small, 5);
    const total = small.width * small.height;
    const edges = F.dilate(F.canny(smooth, 40, 120), 3); // 膨脹讓斷掉的線接起來
    const masks = [
      F.erode(F.morphology(enclosed(edges), 'open', 9), 3), // 開運算去掉桌面紋理的細線，再縮回膨脹的寬度
      F.morphology(F.threshold(smooth, F.otsu(smooth)), 'open', 9),
    ];
    let best = null;
    for (const mask of masks) {
      const region = largestRegion(mask);
      if (!region) continue;
      const hull = convexHull(region.points);
      const quad = largestQuad(hull);
      if (!quad) continue;
      const area = polygonArea(quad);
      if (area < total * 0.1 || area > total * 0.97) continue; // 太小或幾乎整張圖都不算
      // 吻合度：紙張應該沒有凹陷（區域填滿凸包），而且四個點就能描述外形（四邊形填滿凸包）
      const hullArea = polygonArea(hull);
      const fit = Math.min(region.area / hullArea, area / hullArea);
      if (fit > 0.92 && (!best || fit > best.fit)) best = { fit, quad };
    }
    if (!best) return null;
    return orderCorners(best.quad).map(([x, y]) => [(x + 0.5) / scale - 0.5, (y + 0.5) / scale - 0.5]);
  }

  /** 四組對應點可列出 8 條方程式，用高斯消去法解出透視矩陣的 8 個未知數 */
  function homography(from, to) {
    const m = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = from[i];
      const [u, v] = to[i];
      m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      m.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let c = 0; c < 8; c++) {
      let pivot = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
      if (Math.abs(m[pivot][c]) < 1e-10) return null; // 四點共線，無解
      [m[c], m[pivot]] = [m[pivot], m[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = m[r][c] / m[c][c];
        for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k];
      }
    }
    return m.map((row, i) => row[8] / row[i]).concat(1);
  }

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /** 四角是否圍成凸四邊形（拖曳成蝴蝶結形狀時無法校正） */
  function isConvex(q) {
    const signs = q.map((_, i) => Math.sign(cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4])));
    return signs[0] !== 0 && signs.every((s) => s === signs[0]);
  }

  /**
   * 透視校正。反向對應：由輸出的每個像素回頭找原圖位置，再用雙線性內插取色，才不會有破洞。
   * ratio：'portrait' A4 直式、'landscape' A4 橫式、'auto' 直接用四邊長度估計。
   * 斜拍會讓遠端縮短，只看邊長會估錯長寬比，所以知道紙張規格時直接指定比較準。
   */
  function warp(img, corners, ratio) {
    if (!isConvex(corners)) return null;
    const [tl, tr, br, bl] = corners;
    let w = Math.round(Math.max(dist(tl, tr), dist(bl, br)));
    let h = Math.round(Math.max(dist(tl, bl), dist(tr, br)));
    if (ratio !== 'auto') {
      const k = ratio === 'portrait' ? Math.SQRT2 : 1 / Math.SQRT2; // 高 ÷ 寬
      h = Math.max(h, Math.round(w * k)); // 只放大較短的方向，不損失解析度
      w = Math.round(h / k);
    }
    w = F.clamp(w, 16, 2400);
    h = F.clamp(h, 16, 2400);
    const M = homography([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], corners);
    if (!M) return null;
    const out = F.makeRGBA(w, h);
    const { width: sw, height: sh, data: s } = img;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = M[6] * x + M[7] * y + 1;
        const sx = F.clamp((M[0] * x + M[1] * y + M[2]) / d, 0, sw - 1);
        const sy = F.clamp((M[3] * x + M[4] * y + M[5]) / d, 0, sh - 1);
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const fx = sx - x0;
        const fy = sy - y0;
        const a = (y0 * sw + x0) * 4;
        const b = x0 + 1 < sw ? a + 4 : a;
        const down = y0 + 1 < sh ? sw * 4 : 0;
        const p = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          out.data[p + c] =
            (s[a + c] * (1 - fx) + s[b + c] * fx) * (1 - fy) +
            (s[a + down + c] * (1 - fx) + s[b + down + c] * fx) * fy;
        }
        out.data[p + 3] = 255;
      }
    }
    return out;
  }

  /** 去陰影：膨脹把字蓋掉、再大範圍模糊，得到「只有光線的紙」，原圖除以它就會均勻 */
  function removeShadow(img) {
    const { img: small } = shrink(F.toGray(img), 400);
    const light = F.gaussian(F.dilate(small, 15), 31);
    const { width: w, height: h } = img;
    const out = F.makeRGBA(w, h);
    for (let y = 0; y < h; y++) {
      const sy = F.clamp(((y + 0.5) * light.height) / h - 0.5, 0, light.height - 1);
      const y0 = Math.floor(sy);
      const y1 = Math.min(y0 + 1, light.height - 1);
      for (let x = 0; x < w; x++) {
        const sx = F.clamp(((x + 0.5) * light.width) / w - 0.5, 0, light.width - 1);
        const x0 = Math.floor(sx);
        const x1 = Math.min(x0 + 1, light.width - 1);
        const L = light.data;
        const top = L[y0 * light.width + x0] * (1 - sx + x0) + L[y0 * light.width + x1] * (sx - x0);
        const bot = L[y1 * light.width + x0] * (1 - sx + x0) + L[y1 * light.width + x1] * (sx - x0);
        const gain = 250 / Math.max(20, top * (1 - sy + y0) + bot * (sy - y0));
        const p = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) out.data[p + c] = img.data[p + c] * gain;
        out.data[p + 3] = 255;
      }
    }
    return out;
  }

  const api = { findDocument, homography, warp, removeShadow, isConvex, orderCorners };
  root.Scanner = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
