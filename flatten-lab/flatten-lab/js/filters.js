/*
 * filters.js：影像處理核心
 * 全部用原生 JavaScript 逐像素實作，不依賴任何外部函式庫，也不碰畫面（DOM）。
 *
 * 資料格式
 *   彩色影像：{ width, height, data }，data 為 RGBA 排列（與 canvas 的 ImageData 相同）
 *   灰階影像：{ width, height, data }，data 每個像素 1 個位元組
 */
(function (root) {
  'use strict';

  // ---------- 基本工具 ----------

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function makeRGBA(width, height) {
    return { width, height, data: new Uint8ClampedArray(width * height * 4) };
  }

  function makeGray(width, height) {
    return { width, height, data: new Uint8Array(width * height) };
  }

  /** 灰階轉回 RGBA，才能畫到 canvas 上 */
  function grayToRGBA(gray) {
    const out = makeRGBA(gray.width, gray.height);
    for (let i = 0, p = 0; i < gray.data.length; i++, p += 4) {
      out.data[p] = out.data[p + 1] = out.data[p + 2] = gray.data[i];
      out.data[p + 3] = 255;
    }
    return out;
  }

  /** 邊界鏡射（不重複邊緣像素）：…2 1 | 0 1 2… 對應 OpenCV 的 BORDER_REFLECT_101 */
  function reflect101(i, n) {
    if (n === 1) return 0;
    while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
    return i;
  }

  // ---------- 灰階與點運算 ----------

  /** 灰階：人眼對綠色最敏感，所以三個通道的權重不同 */
  function toGray(img) {
    const out = makeGray(img.width, img.height);
    const s = img.data;
    for (let i = 0, p = 0; i < out.data.length; i++, p += 4) {
      out.data[i] = Math.round(0.299 * s[p] + 0.587 * s[p + 1] + 0.114 * s[p + 2]);
    }
    return out;
  }

  /** 對 RGB 三個通道套用同一張 256 格的查找表 */
  function applyLUT(img, lut) {
    const out = makeRGBA(img.width, img.height);
    for (let p = 0; p < img.data.length; p += 4) {
      out.data[p] = lut[img.data[p]];
      out.data[p + 1] = lut[img.data[p + 1]];
      out.data[p + 2] = lut[img.data[p + 2]];
      out.data[p + 3] = 255;
    }
    return out;
  }

  /** 亮度、對比、Gamma 合併成一張查找表，每個像素只要查一次 */
  function toneLUT(brightness, contrast, gamma) {
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const linear = clamp(contrast * (v - 128) + 128 + brightness, 0, 255);
      lut[v] = Math.round(255 * Math.pow(linear / 255, 1 / gamma));
    }
    return lut;
  }

  /** 256 格灰階直方圖 */
  function histogram(gray) {
    const h = new Uint32Array(256);
    for (let i = 0; i < gray.data.length; i++) h[gray.data[i]]++;
    return h;
  }

  /** 直方圖等化的查找表：用累積分佈把灰階重新攤開到 0～255 */
  function equalizeLUT(gray) {
    const h = histogram(gray);
    const lut = new Uint8Array(256);
    let first = 0;
    while (first < 255 && h[first] === 0) first++;
    const rest = gray.data.length - h[first];
    if (rest === 0) { // 整張圖只有一種灰階，維持原樣
      for (let v = 0; v < 256; v++) lut[v] = v;
      return lut;
    }
    let sum = 0;
    for (let v = first + 1; v < 256; v++) {
      sum += h[v];
      lut[v] = Math.round((sum * 255) / rest);
    }
    return lut;
  }

  /** 彩色等化：只改變亮度，把亮度差加回三個通道，避免色偏 */
  function equalizeColor(img) {
    const gray = toGray(img);
    const lut = equalizeLUT(gray);
    const out = makeRGBA(img.width, img.height);
    for (let i = 0, p = 0; i < gray.data.length; i++, p += 4) {
      const delta = lut[gray.data[i]] - gray.data[i];
      out.data[p] = img.data[p] + delta; // Uint8ClampedArray 會自動限制在 0～255
      out.data[p + 1] = img.data[p + 1] + delta;
      out.data[p + 2] = img.data[p + 2] + delta;
      out.data[p + 3] = 255;
    }
    return out;
  }

  // ---------- 平滑與銳化 ----------

  function gaussianKernel(size) {
    const sigma = 0.3 * ((size - 1) * 0.5 - 1) + 0.8; // 與 OpenCV 由視窗大小推算 sigma 的公式相同
    const r = size >> 1;
    const k = new Float32Array(size);
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    for (let i = 0; i < size; i++) k[i] /= sum;
    return k;
  }

  /**
   * 高斯模糊。二維高斯可以拆成「先橫向、再直向」兩次一維運算，
   * 每個像素的乘法次數由 k×k 降為 2k。
   * ch 為通道數：灰階 1、RGBA 4。
   */
  function gaussian(img, size) {
    const { width: w, height: h, data: s } = img;
    const ch = s.length / (w * h);
    const k = gaussianKernel(size);
    const r = size >> 1;
    const tmp = new Float32Array(s.length);
    const out = ch === 4 ? makeRGBA(w, h) : makeGray(w, h);

    const xs = new Int32Array(w + 2 * r); // 先算好鏡射後的欄位置
    for (let x = -r; x < w + r; x++) xs[x + r] = reflect101(x, w) * ch;
    for (let y = 0; y < h; y++) {
      const row = y * w * ch;
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < ch; c++) {
          let v = 0;
          for (let i = 0; i < size; i++) v += k[i] * s[row + xs[x + i] + c];
          tmp[row + x * ch + c] = v;
        }
      }
    }
    const line = w * ch;
    const acc = new Float32Array(line);
    for (let y = 0; y < h; y++) {
      acc.fill(0);
      for (let i = 0; i < size; i++) {
        const from = reflect101(y + i - r, h) * line;
        for (let x = 0; x < line; x++) acc[x] += k[i] * tmp[from + x];
      }
      for (let x = 0; x < line; x++) out.data[y * line + x] = Math.round(acc[x]);
    }
    return out;
  }

  /**
   * 中值濾波：取視窗內排序後的中間值，適合去除椒鹽雜訊。
   * 視窗右移時只更新進出的兩欄直方圖，不必每次重新排序。
   */
  function median(img, size) {
    const { width: w, height: h, data: s } = img;
    const r = size >> 1;
    const half = (size * size) >> 1;
    const out = makeRGBA(w, h);
    const hist = new Int32Array(256);
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < h; y++) {
        hist.fill(0);
        const at = (yy, xx) => s[(clamp(yy, 0, h - 1) * w + clamp(xx, 0, w - 1)) * 4 + c];
        for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) hist[at(y + j, i)]++;
        let m = 0;
        let below = 0; // 比 m 小的像素個數
        for (let x = 0; x < w; x++) {
          if (x > 0) {
            for (let j = -r; j <= r; j++) {
              const gone = at(y + j, x - r - 1);
              const come = at(y + j, x + r);
              hist[gone]--; if (gone < m) below--;
              hist[come]++; if (come < m) below++;
            }
          }
          while (below > half) below -= hist[--m];
          while (below + hist[m] <= half) below += hist[m++];
          const p = (y * w + x) * 4;
          out.data[p + c] = m;
          out.data[p + 3] = 255;
        }
      }
    }
    return out;
  }

  /** 反銳化遮罩：原圖 +（原圖 − 模糊圖）× 強度 */
  function sharpen(img, size, amount) {
    const blur = gaussian(img, size);
    const out = makeRGBA(img.width, img.height);
    for (let p = 0; p < img.data.length; p += 4) {
      for (let c = 0; c < 3; c++) {
        const v = img.data[p + c];
        out.data[p + c] = v + amount * (v - blur.data[p + c]);
      }
      out.data[p + 3] = 255;
    }
    return out;
  }

  // ---------- 邊緣偵測 ----------

  /** Sobel：分別計算水平與垂直方向的灰階變化量（邊界以重複邊緣像素處理） */
  function sobelXY(gray) {
    const { width: w, height: h, data: s } = gray;
    const gx = new Int32Array(w * h);
    const gy = new Int32Array(w * h);
    for (let y = 0; y < h; y++) {
      const a = Math.max(y - 1, 0) * w;
      const b = y * w;
      const c = Math.min(y + 1, h - 1) * w;
      for (let x = 0; x < w; x++) {
        const l = Math.max(x - 1, 0);
        const r = Math.min(x + 1, w - 1);
        gx[b + x] = s[a + r] + 2 * s[b + r] + s[c + r] - s[a + l] - 2 * s[b + l] - s[c + l];
        gy[b + x] = s[c + l] + 2 * s[c + x] + s[c + r] - s[a + l] - 2 * s[a + x] - s[a + r];
      }
    }
    return { gx, gy };
  }

  function sobel(gray) {
    const { gx, gy } = sobelXY(gray);
    const out = makeGray(gray.width, gray.height);
    for (let i = 0; i < gx.length; i++) out.data[i] = Math.min(255, Math.round(Math.hypot(gx[i], gy[i])));
    return out;
  }

  /**
   * Canny 邊緣偵測
   *   1. Sobel 求梯度   2. 非極大值抑制，只留最強的一條細線
   *   3. 雙門檻分成強、弱邊緣   4. 弱邊緣要連到強邊緣才保留
   */
  function canny(gray, low, high) {
    if (low > high) [low, high] = [high, low];
    const { width: w, height: h } = gray;
    const { gx, gy } = sobelXY(gray);
    const W = w + 2; // 外圍補一圈 0，比較鄰居時不必檢查邊界
    const mag = new Int32Array(W * (h + 2));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        mag[(y + 1) * W + x + 1] = Math.abs(gx[i]) + Math.abs(gy[i]);
      }
    }
    const state = new Uint8Array(mag.length); // 0 非邊緣、1 弱邊緣、2 已確認的邊緣
    const stack = [];
    const TAN22 = Math.SQRT2 - 1;
    const TAN67 = Math.SQRT2 + 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = (y + 1) * W + x + 1;
        const m = mag[q];
        if (m <= low) continue;
        const dx = gx[y * w + x];
        const dy = gy[y * w + x];
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        let peak;
        if (ay < ax * TAN22) peak = m > mag[q - 1] && m >= mag[q + 1]; // 梯度接近水平
        else if (ay > ax * TAN67) peak = m > mag[q - W] && m >= mag[q + W]; // 接近垂直
        else {
          const d = (dx ^ dy) < 0 ? -1 : 1; // 兩條對角線方向
          peak = m > mag[q - W - d] && m > mag[q + W + d];
        }
        if (!peak) continue;
        if (m > high) { state[q] = 2; stack.push(q); } else state[q] = 1;
      }
    }
    const near = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1];
    while (stack.length) {
      const q = stack.pop();
      for (const d of near) if (state[q + d] === 1) { state[q + d] = 2; stack.push(q + d); }
    }
    const out = makeGray(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) if (state[(y + 1) * W + x + 1] === 2) out.data[y * w + x] = 255;
    }
    return out;
  }

  // ---------- 二值化 ----------

  function threshold(gray, t) {
    const out = makeGray(gray.width, gray.height);
    for (let i = 0; i < gray.data.length; i++) out.data[i] = gray.data[i] > t ? 255 : 0;
    return out;
  }

  /** Otsu：試過每一個門檻，找出讓前景、背景「組間變異數」最大的那個 */
  function otsu(gray) {
    const h = histogram(gray);
    const total = gray.data.length;
    let sumAll = 0;
    for (let v = 0; v < 256; v++) sumAll += v * h[v];
    let count = 0;
    let sum = 0;
    let best = 0;
    let bestVar = 0;
    for (let v = 0; v < 256; v++) {
      count += h[v];
      sum += v * h[v];
      if (count === 0) continue;
      if (count === total) break;
      const diff = sum / count - (sumAll - sum) / (total - count);
      const between = (count / total) * (1 - count / total) * diff * diff;
      if (between > bestVar * (1 + 1e-12)) { bestVar = between; best = v; }
    }
    return best;
  }

  /** 自適應門檻：每個像素和自己周圍的平均比較，用積分影像快速求平均 */
  function adaptive(gray, size, c) {
    const { width: w, height: h, data: s } = gray;
    const r = size >> 1;
    const W = w + 2 * r;
    const H = h + 2 * r;
    const integral = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      const from = clamp(y - r, 0, h - 1) * w;
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += s[from + clamp(x - r, 0, w - 1)];
        integral[(y + 1) * (W + 1) + x + 1] = integral[y * (W + 1) + x + 1] + row;
      }
    }
    const out = makeGray(w, h);
    const area = size * size;
    for (let y = 0; y < h; y++) {
      const top = y * (W + 1);
      const bottom = (y + size) * (W + 1);
      for (let x = 0; x < w; x++) {
        const sum = integral[bottom + x + size] - integral[top + x + size] - integral[bottom + x] + integral[top + x];
        out.data[y * w + x] = s[y * w + x] > Math.round(sum / area) - c ? 255 : 0;
      }
    }
    return out;
  }

  function invert(gray) {
    const out = makeGray(gray.width, gray.height);
    for (let i = 0; i < gray.data.length; i++) out.data[i] = 255 - gray.data[i];
    return out;
  }

  // ---------- 形態學 ----------

  /** 方形結構元素的侵蝕（取最小）或膨脹（取最大），同樣拆成橫、直兩次 */
  function minMax(gray, size, isMax) {
    const { width: w, height: h } = gray;
    const r = size >> 1;
    const pick = isMax ? Math.max : Math.min;
    const run = (src, step, len, lineStep, lines) => {
      const dst = new Uint8Array(src.length);
      for (let j = 0; j < lines; j++) {
        for (let i = 0; i < len; i++) {
          let v = src[j * lineStep + i * step];
          const end = Math.min(len - 1, i + r);
          for (let k = Math.max(0, i - r); k <= end; k++) v = pick(v, src[j * lineStep + k * step]);
          dst[j * lineStep + i * step] = v;
        }
      }
      return dst;
    };
    return { width: w, height: h, data: run(run(gray.data, 1, w, w, h), w, h, 1, w) };
  }

  const erode = (g, size) => minMax(g, size, false);
  const dilate = (g, size) => minMax(g, size, true);

  function morphology(gray, op, size) {
    if (op === 'erode') return erode(gray, size);
    if (op === 'dilate') return dilate(gray, size);
    if (op === 'open') return dilate(erode(gray, size), size); // 先侵蝕再膨脹：去小白點
    if (op === 'close') return erode(dilate(gray, size), size); // 先膨脹再侵蝕：補小黑洞
    const a = dilate(gray, size); // 形態學梯度：膨脹減侵蝕，留下輪廓
    const b = erode(gray, size);
    for (let i = 0; i < a.data.length; i++) a.data[i] -= b.data[i];
    return a;
  }

  // ---------- 色彩分割 ----------

  /** RGB 轉 HSV。H 為 0～360 度，S、V 為 0～255 */
  function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d > 0) {
      if (max === r) h = (60 * (g - b)) / d;
      else if (max === g) h = 120 + (60 * (b - r)) / d;
      else h = 240 + (60 * (r - g)) / d;
      if (h < 0) h += 360;
    }
    return [h, max === 0 ? 0 : (255 * d) / max, max];
  }

  /** 產生顏色遮罩。色相是一個環，紅色跨過 0 度，所以要比較「環上的距離」 */
  function colorMask(img, hue, range, minS, minV) {
    const out = makeGray(img.width, img.height);
    const d = img.data;
    for (let i = 0, p = 0; i < out.data.length; i++, p += 4) {
      const [h, s, v] = rgbToHsv(d[p], d[p + 1], d[p + 2]);
      const gap = Math.abs(h - hue);
      if (Math.min(gap, 360 - gap) <= range && s >= minS && v >= minV) out.data[i] = 255;
    }
    return out;
  }

  /** 遮罩內保留原色，遮罩外變成灰階 */
  function keepColor(img, mask) {
    const out = grayToRGBA(toGray(img));
    for (let i = 0, p = 0; i < mask.data.length; i++, p += 4) {
      if (!mask.data[i]) continue;
      out.data[p] = img.data[p];
      out.data[p + 1] = img.data[p + 1];
      out.data[p + 2] = img.data[p + 2];
    }
    return out;
  }

  const api = {
    clamp, makeRGBA, makeGray, grayToRGBA, toGray, applyLUT, toneLUT, histogram, equalizeLUT, equalizeColor,
    gaussian, median, sharpen, sobel, canny, threshold, otsu, adaptive, invert, erode, dilate, morphology,
    rgbToHsv, colorMask, keepColor,
  };
  root.Filters = api;
  if (typeof module !== 'undefined') module.exports = api; // 讓 Node.js 測試也能載入
})(typeof window !== 'undefined' ? window : globalThis);
