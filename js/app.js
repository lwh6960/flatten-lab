/*
 * app.js：操作介面
 * 流程：載入圖片 → 依目前功能與參數呼叫 filters.js / scanner.js → 畫出前後對照
 */
(function () {
  'use strict';
  const F = window.Filters;
  const S = window.Scanner;
  const $ = (id) => document.getElementById(id);
  const MAX_SIDE = 1600; // 靜態圖片長邊上限，避免大圖讓瀏覽器卡住
  const LIVE_SIDE = 480; // 攝影機即時處理的長邊

  // ---------- 功能清單：每個功能的參數、說明與處理函式 ----------

  const kernel = (name, value, max) => ({ key: 'size', name, type: 'range', min: 3, max, step: 2, value, unit: ' px' });

  const TOOLS = [
    {
      id: 'scan', name: '文件攤平',
      hint: '拖曳黃色圓點對準紙張四個角。也可以用 Tab 選圓點，再按方向鍵微調。',
      theory: '先用 Canny 邊緣與 Otsu 亮部各找一次紙張範圍，取凸包後選出面積最大的四邊形當作四個角。四組對應點可以解出 3×3 透視矩陣，再由輸出的每個像素反推原圖位置，用雙線性內插取色。去陰影是先估計紙張各處的亮度，再把原圖除以這個亮度。',
      params: [
        { key: 'look', name: '輸出樣式', type: 'select', value: 'clean', options: [['plain', '只校正角度'], ['clean', '去除陰影'], ['bw', '黑白文件']] },
        { key: 'c', name: '黑白濃淡', type: 'range', min: 2, max: 40, step: 1, value: 14, when: (p) => p.look === 'bw' },
        { key: 'ratio', name: '輸出比例', type: 'select', value: 'portrait', options: [['portrait', 'A4 直式'], ['landscape', 'A4 橫式'], ['auto', '依四邊長度估計']] },
      ],
      run(img, p) {
        const flat = S.warp(img, state.corners, p.ratio);
        if (!flat) return { img, note: '四個角交叉了，請把圓點拖回紙張的四個角' };
        if (p.look === 'clean') return { img: S.removeShadow(flat) };
        if (p.look === 'bw') {
          const size = Math.max(15, Math.round(Math.max(flat.width, flat.height) / 30) | 1);
          return { img: F.grayToRGBA(F.adaptive(F.gaussian(F.toGray(flat), 3), size, p.c)) };
        }
        return { img: flat };
      },
    },
    {
      id: 'tone', name: '亮度與對比',
      hint: '調整明暗與層次，可以搭配右側的直方圖觀察變化。',
      theory: '點運算：每個像素的新值只和自己的舊值有關，g = 對比 ×（f − 128）+ 128 + 亮度，再做 Gamma 校正。先算好 256 格查找表，整張圖查表即可。直方圖等化用累積分佈函數把集中的灰階攤開。',
      params: [
        { key: 'brightness', name: '亮度', type: 'range', min: -100, max: 100, step: 1, value: 0 },
        { key: 'contrast', name: '對比', type: 'range', min: 0.2, max: 3, step: 0.05, value: 1.2, unit: ' 倍' },
        { key: 'gamma', name: 'Gamma', type: 'range', min: 0.3, max: 3, step: 0.05, value: 1 },
        { key: 'equalize', name: '直方圖等化', type: 'check', value: false },
        { key: 'gray', name: '轉成灰階', type: 'check', value: false },
      ],
      run(img, p) {
        let out = F.applyLUT(img, F.toneLUT(p.brightness, p.contrast, p.gamma));
        if (p.equalize) out = F.equalizeColor(out);
        if (p.gray) out = F.grayToRGBA(F.toGray(out));
        return { img: out };
      },
    },
    {
      id: 'blur', name: '模糊去噪',
      hint: '視窗越大越平滑，但細節也會跟著消失。',
      theory: '高斯模糊用離中心越遠權重越小的平均，拆成橫向與直向兩次計算來減少乘法。中值濾波取視窗內的中間值，極端的雜點不會影響結果，所以去椒鹽雜訊時比較能保留邊緣。',
      params: [
        { key: 'type', name: '方法', type: 'select', value: 'gaussian', options: [['gaussian', '高斯模糊'], ['median', '中值濾波']] },
        kernel('視窗大小', 9, 31),
      ],
      run: (img, p) => ({ img: F[p.type](img, p.size) }),
    },
    {
      id: 'sharpen', name: '銳化',
      hint: '強度太高時，邊緣會出現白邊，雜訊也會一起變明顯。',
      theory: '反銳化遮罩：原圖減去模糊後的圖，剩下的就是邊緣與紋理等高頻細節，乘上強度後加回原圖。',
      params: [{ key: 'amount', name: '強度', type: 'range', min: 0, max: 4, step: 0.1, value: 1.5 }, kernel('細節尺度', 5, 21)],
      run: (img, p) => ({ img: F.sharpen(img, p.size, p.amount) }),
    },
    {
      id: 'edge', name: '邊緣偵測',
      hint: '調高低門檻會少掉細碎的線；調高高門檻則只留下明顯的輪廓。',
      theory: 'Sobel 用兩個 3×3 遮罩算出水平與垂直的灰階變化，合成梯度強度。Canny 再往下做三步：沿梯度方向只留最大值讓線變細、用高低門檻分成強弱邊緣、弱邊緣有連到強邊緣才保留。',
      params: [
        { key: 'type', name: '方法', type: 'select', value: 'canny', options: [['canny', 'Canny'], ['sobel', 'Sobel']] },
        { key: 'pre', name: '先做高斯模糊', type: 'range', min: 1, max: 15, step: 2, value: 5, unit: ' px' },
        { key: 'low', name: '低門檻', type: 'range', min: 0, max: 400, step: 5, value: 50, when: (p) => p.type === 'canny' },
        { key: 'high', name: '高門檻', type: 'range', min: 0, max: 800, step: 5, value: 150, when: (p) => p.type === 'canny' },
        { key: 'invert', name: '白底黑線', type: 'check', value: false },
      ],
      run(img, p) {
        let g = F.toGray(img);
        if (p.pre > 1) g = F.gaussian(g, p.pre);
        g = p.type === 'canny' ? F.canny(g, p.low, p.high) : F.sobel(g);
        const swapped = p.type === 'canny' && p.low > p.high;
        return { img: F.grayToRGBA(p.invert ? F.invert(g) : g), note: swapped ? '低門檻大於高門檻，已自動對調計算' : '' };
      },
    },
    {
      id: 'binary', name: '二值化',
      hint: '光線不均勻的圖片，自適應門檻通常比單一門檻合適。',
      theory: '把灰階圖分成黑白兩類。Otsu 會試過所有門檻，選出讓兩類平均差異（組間變異數）最大的一個。自適應門檻讓每個像素和周圍的平均比較，並用積分影像讓計算量不隨視窗變大。',
      params: [
        { key: 'type', name: '方法', type: 'select', value: 'otsu', options: [['manual', '手動門檻'], ['otsu', 'Otsu 自動門檻'], ['adaptive', '自適應門檻']] },
        { key: 't', name: '門檻值', type: 'range', min: 0, max: 255, step: 1, value: 128, when: (p) => p.type === 'manual' },
        { key: 'block', name: '鄰域大小', type: 'range', min: 3, max: 151, step: 2, value: 41, unit: ' px', when: (p) => p.type === 'adaptive' },
        { key: 'c', name: '扣除常數 C', type: 'range', min: -20, max: 40, step: 1, value: 8, when: (p) => p.type === 'adaptive' },
        { key: 'invert', name: '黑白反轉', type: 'check', value: false },
      ],
      run(img, p) {
        const g = F.toGray(img);
        let out;
        let note = '';
        if (p.type === 'adaptive') out = F.adaptive(g, p.block, p.c);
        else {
          const t = p.type === 'otsu' ? F.otsu(g) : p.t;
          out = F.threshold(g, t);
          if (p.type === 'otsu') note = `Otsu 算出的門檻：${t}`;
        }
        return { img: F.grayToRGBA(p.invert ? F.invert(out) : out), note };
      },
    },
    {
      id: 'morph', name: '形態學',
      hint: '先用 Otsu 轉成黑白，再處理白色區域。要處理黑色物體時請勾選「黑白反轉」。',
      theory: '用方形結構元素掃過影像：侵蝕取最小值讓白色縮小，膨脹取最大值讓白色長大。先侵蝕再膨脹是開運算，會去掉小白點；先膨脹再侵蝕是閉運算，會補起小黑洞；兩者相減則得到輪廓。',
      params: [
        { key: 'op', name: '運算', type: 'select', value: 'close', options: [['erode', '侵蝕'], ['dilate', '膨脹'], ['open', '開運算（去小白點）'], ['close', '閉運算（補小黑洞）'], ['gradient', '形態學梯度（輪廓）']] },
        kernel('結構元素', 5, 31),
        { key: 'invert', name: '黑白反轉', type: 'check', value: false },
      ],
      run(img, p) {
        const g = F.toGray(img);
        let b = F.threshold(g, F.otsu(g));
        if (p.invert) b = F.invert(b);
        return { img: F.grayToRGBA(F.morphology(b, p.op, p.size)) };
      },
    },
    {
      id: 'color', name: '顏色分割',
      hint: '直接點左邊圖片上的顏色就能選色，再用色相範圍微調。',
      theory: 'HSV 把顏色拆成色相、飽和度、明度。同一個顏色在亮處和暗處的 RGB 差很多，色相卻差不多，所以比較容易設定範圍。遮罩再用開運算去雜點、閉運算補破洞。',
      params: [
        { key: 'hue', name: '色相', type: 'range', min: 0, max: 359, step: 1, value: 0, unit: '°', swatch: true },
        { key: 'range', name: '色相範圍', type: 'range', min: 2, max: 90, step: 1, value: 15, unit: '°' },
        { key: 's', name: '最低飽和度', type: 'range', min: 0, max: 255, step: 1, value: 90 },
        { key: 'v', name: '最低明度', type: 'range', min: 0, max: 255, step: 1, value: 50 },
        { key: 'clean', name: '去雜點與補洞', type: 'range', min: 1, max: 15, step: 2, value: 5, unit: ' px' },
        { key: 'view', name: '顯示方式', type: 'select', value: 'keep', options: [['keep', '保留選取顏色，其餘灰階'], ['mask', '黑白遮罩']] },
      ],
      run(img, p) {
        let m = F.colorMask(img, p.hue, p.range, p.s, p.v);
        if (p.clean > 1) m = F.morphology(F.morphology(m, 'open', p.clean), 'close', p.clean);
        let n = 0;
        for (const v of m.data) if (v) n++;
        return { img: p.view === 'mask' ? F.grayToRGBA(m) : F.keepColor(img, m), note: `選取範圍占 ${((n / m.data.length) * 100).toFixed(1)}%` };
      },
    },
  ];

  // ---------- 狀態 ----------

  const defaults = (tool) => Object.fromEntries(tool.params.map((p) => [p.key, p.value]));
  const state = {
    tool: TOOLS[0],
    values: Object.fromEntries(TOOLS.map((t) => [t.id, defaults(t)])),
    source: null, // 處理前
    result: null, // 處理後
    corners: null, // 文件四角（圖片座標）
    found: false, // 四角是不是自動找到的
    history: [], // 「上一步」用
    stream: null, // 攝影機串流
    loadId: 0, // 避免先選的大圖比後選的小圖晚載完而蓋掉它
  };

  // ---------- 提示訊息 ----------

  let toastTimer;
  function toast(text) {
    $('toast').textContent = text;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
  }

  // ---------- 載入圖片 ----------

  /** 把 img 或 video 畫到暫存畫布上，縮小到長邊上限後取出像素 */
  function toPixels(el, w, h, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // 透明 PNG 以白色為底
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(el, 0, 0, c.width, c.height);
    return ctx.getImageData(0, 0, c.width, c.height);
  }

  function setSource(img, keepHistory) {
    if (!keepHistory) state.history = [];
    state.source = img;
    state.corners = null;
    render();
  }

  function loadFrom(url, isFile) {
    const id = ++state.loadId;
    const el = new Image();
    el.onload = () => {
      if (isFile) URL.revokeObjectURL(url);
      if (id !== state.loadId) return;
      stopCamera();
      setSource(toPixels(el, el.naturalWidth, el.naturalHeight, MAX_SIDE));
    };
    el.onerror = () => {
      if (isFile) URL.revokeObjectURL(url);
      if (id === state.loadId) toast('這張圖片打不開，檔案可能損壞或瀏覽器不支援此格式。請改用 JPG 或 PNG。');
    };
    el.src = url;
  }

  function loadFile(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast(`「${file.name}」不是圖片檔，請選擇 JPG、PNG 或 WebP。`);
      return;
    }
    loadFrom(URL.createObjectURL(file), true);
  }

  // ---------- 攝影機 ----------

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('這個瀏覽器無法使用攝影機。請確認網址是 https 開頭，或改用上傳圖片。');
      return;
    }
    $('camera').disabled = true;
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
      const video = $('video');
      video.srcObject = state.stream;
      await video.play();
      state.loadId++;
      state.history = [];
      state.corners = null;
      $('camera').textContent = '關閉攝影機';
      $('shoot').hidden = false;
      liveLoop();
    } catch (err) {
      stopCamera();
      const why = {
        NotAllowedError: '沒有取得攝影機權限。請在網址列允許攝影機後再試一次。',
        NotFoundError: '找不到攝影機，請確認裝置已接上，或改用上傳圖片。',
        NotReadableError: '攝影機正被其他程式使用，請關閉那個程式後再試。',
      };
      toast(why[err.name] || '攝影機無法開啟，請改用上傳圖片。');
    } finally {
      $('camera').disabled = false;
    }
  }

  function stopCamera() {
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
    $('video').srcObject = null;
    $('camera').textContent = '開啟攝影機';
    $('shoot').hidden = true;
  }

  function liveLoop() {
    if (!state.stream) return;
    const v = $('video');
    if (v.videoWidth) {
      state.source = toPixels(v, v.videoWidth, v.videoHeight, LIVE_SIDE);
      state.corners = null; // 每一格都重新偵測
      renderNow();
    }
    requestAnimationFrame(liveLoop);
  }

  function shoot() {
    const v = $('video');
    if (!v.videoWidth) return;
    const shot = toPixels(v, v.videoWidth, v.videoHeight, MAX_SIDE); // 以完整解析度重新處理
    stopCamera();
    setSource(shot);
  }

  // ---------- 處理與顯示 ----------

  function paint(canvas, img) {
    if (canvas.width !== img.width || canvas.height !== img.height) {
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.parentElement.style.setProperty('--ar', img.width / img.height);
    }
    canvas.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  }

  function ensureCorners() {
    if (state.corners) return;
    const { width: w, height: h } = state.source;
    const found = S.findDocument(state.source);
    state.found = Boolean(found);
    state.corners = found || [[0.08, 0.08], [0.92, 0.08], [0.92, 0.92], [0.08, 0.92]].map(([x, y]) => [x * w, y * h]);
  }

  let queued = false;
  /** 連續拖動滑桿時，每次畫面更新最多只算一次 */
  function render() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; renderNow(); });
  }

  function renderNow() {
    const has = Boolean(state.source);
    $('empty').hidden = has;
    $('pair').hidden = !has;
    if (!has) return;
    const isScan = state.tool.id === 'scan';
    const start = performance.now();
    let out;
    try {
      if (isScan) ensureCorners();
      out = state.tool.run(state.source, state.values[state.tool.id]);
    } catch (err) {
      console.error(err);
      toast('處理這張圖片時發生錯誤，請換一張圖片或恢復預設參數。');
      return;
    }
    const ms = performance.now() - start;
    state.result = out.img;
    paint($('before'), state.source);
    paint($('after'), state.result);
    drawCorners(isScan);
    drawHistogram();
    $('before').parentElement.classList.toggle('pick', state.tool.id === 'color');
    $('undo').disabled = state.history.length === 0;
    const notes = [`${state.result.width}×${state.result.height}，本次處理 ${ms.toFixed(0)} ms`];
    if (isScan && !out.note) notes.unshift(state.found ? '已自動找到紙張的四個角' : '找不到完整的紙張邊界，請拖曳黃色圓點對準四個角');
    if (out.note) notes.unshift(out.note);
    $('status').textContent = notes.join('。');
  }

  function drawHistogram() {
    const c = $('hist');
    const ctx = c.getContext('2d');
    const a = F.histogram(F.toGray(state.source));
    const b = F.histogram(F.toGray(state.result));
    // 以各自第 98 百分位的高度為上限，避免純黑或純白的長條把其他部分壓扁
    const top = (h) => Math.max(1, Array.from(h).sort((x, y) => x - y)[250]) * 1.1;
    const ta = top(a);
    const tb = top(b);
    const bw = c.width / 256;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#a9b9b3';
    for (let v = 0; v < 256; v++) {
      const h = Math.min(1, a[v] / ta) * c.height;
      ctx.fillRect(v * bw, c.height - h, bw + 0.5, h);
    }
    ctx.strokeStyle = '#a62a1f';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let v = 0; v < 256; v++) ctx.lineTo((v + 0.5) * bw, c.height - 2 - Math.min(1, b[v] / tb) * (c.height - 6));
    ctx.stroke();
  }

  // ---------- 文件四角的拖曳 ----------

  const svg = $('corners');
  const names = ['左上角', '右上角', '右下角', '左下角'];
  const dots = names.map((name, i) => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('tabindex', '0');
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', `${name}，可用方向鍵移動`);
    c.addEventListener('pointerdown', (e) => { if (!state.stream) { c.setPointerCapture(e.pointerId); e.preventDefault(); c.focus(); } });
    c.addEventListener('pointermove', (e) => {
      if (!c.hasPointerCapture(e.pointerId)) return;
      const r = $('before').getBoundingClientRect();
      moveCorner(i, ((e.clientX - r.left) / r.width) * state.source.width, ((e.clientY - r.top) / r.height) * state.source.height);
    });
    c.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!step || state.stream) return;
      e.preventDefault();
      const n = e.shiftKey ? 10 : 1;
      moveCorner(i, state.corners[i][0] + step[0] * n, state.corners[i][1] + step[1] * n);
    });
    svg.appendChild(c);
    return c;
  });

  function moveCorner(i, x, y) {
    state.corners[i] = [F.clamp(x, 0, state.source.width - 1), F.clamp(y, 0, state.source.height - 1)];
    state.found = true;
    render();
  }

  function drawCorners(show) {
    svg.toggleAttribute('hidden', !show);
    if (!show) return;
    const { width: w, height: h } = state.source;
    const px = w / ($('before').clientWidth || w); // 讓圓點在不同大小的圖片上看起來一樣大
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.firstElementChild.setAttribute('points', state.corners.map((p) => p.join(',')).join(' '));
    svg.firstElementChild.style.strokeWidth = 2.5 * px;
    dots.forEach((c, i) => {
      c.setAttribute('cx', state.corners[i][0]);
      c.setAttribute('cy', state.corners[i][1]);
      c.setAttribute('r', 10 * px);
      c.style.strokeWidth = 2.5 * px;
    });
  }

  // ---------- 功能選單與參數 ----------

  function buildTools() {
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.name;
      b.dataset.tool = t.id;
      b.addEventListener('click', () => selectTool(t));
      $('tools').appendChild(b);
    }
  }

  function selectTool(t) {
    state.tool = t;
    for (const b of $('tools').children) b.setAttribute('aria-current', String(b.dataset.tool === t.id));
    $('toolName').textContent = t.name;
    $('toolHint').textContent = t.hint;
    $('theory').textContent = t.theory;
    buildParams();
    render();
  }

  function buildParams() {
    const box = $('params');
    const vals = state.values[state.tool.id];
    box.textContent = '';
    for (const p of state.tool.params) {
      const field = document.createElement('div');
      field.className = 'field' + (p.type === 'check' ? ' check' : '');
      field.dataset.key = p.key;
      const id = `p-${p.key}`;
      const label = document.createElement('label');
      label.htmlFor = id;
      let input;
      if (p.type === 'select') {
        input = document.createElement('select');
        for (const [v, text] of p.options) input.add(new Option(text, v));
        input.value = vals[p.key];
        label.textContent = p.name;
        field.append(label, input);
      } else {
        input = document.createElement('input');
        input.type = p.type === 'check' ? 'checkbox' : 'range';
        if (p.type === 'check') {
          input.checked = vals[p.key];
          label.append(input, p.name);
          field.append(label);
        } else {
          Object.assign(input, { min: p.min, max: p.max, step: p.step });
          input.value = vals[p.key];
          const o = document.createElement('output');
          label.append(p.name, o);
          field.append(label, input);
          if (p.swatch) { const s = document.createElement('div'); s.className = 'swatch'; field.append(s); }
        }
      }
      input.id = id;
      input.addEventListener('input', () => {
        vals[p.key] = p.type === 'check' ? input.checked : p.type === 'range' ? Number(input.value) : input.value;
        refreshParams();
        render();
      });
      box.append(field);
    }
    refreshParams();
  }

  /** 更新數值顯示，並藏起目前方法用不到的參數 */
  function refreshParams() {
    const vals = state.values[state.tool.id];
    for (const p of state.tool.params) {
      const field = $('params').querySelector(`[data-key="${p.key}"]`);
      field.hidden = Boolean(p.when) && !p.when(vals);
      const o = field.querySelector('output');
      if (o) o.textContent = vals[p.key] + (p.unit || '');
      const s = field.querySelector('.swatch');
      if (s) s.style.background = `hsl(${vals[p.key]} 85% 50%)`;
    }
  }

  // ---------- 按鈕事件 ----------

  const NEED = '請先上傳圖片，或點一張範例圖片。';

  $('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('camera').addEventListener('click', () => {
    if (!state.stream) { startCamera(); return; }
    stopCamera();
    render();
  });
  $('shoot').addEventListener('click', shoot);

  $('save').addEventListener('click', () => {
    if (!state.result) { toast(NEED); return; }
    const name = `攤平_${state.tool.name}.png`;
    $('after').toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  });

  $('chain').addEventListener('click', () => {
    if (!state.result) { toast(NEED); return; }
    if (state.stream) shoot();
    if (state.history.length >= 10) state.history.shift(); // 最多記 10 步，控制記憶體用量
    renderNow();
    state.history.push(state.source);
    const next = state.result;
    // 攤平後的圖不需要再攤平一次，直接帶到下一個功能
    if (state.tool.id === 'scan') selectTool(TOOLS[1]);
    setSource(next, true);
  });

  $('undo').addEventListener('click', () => { if (state.history.length) setSource(state.history.pop(), true); });
  $('reset').addEventListener('click', () => {
    state.values[state.tool.id] = defaults(state.tool);
    if (state.tool.id === 'scan') state.corners = null;
    buildParams();
    render();
  });

  // 顏色分割：點圖片選色，取 5×5 的平均避免點到雜訊
  $('before').addEventListener('click', (e) => {
    if (state.tool.id !== 'color') return;
    const r = $('before').getBoundingClientRect();
    const { width: w, height: h, data: d } = state.source;
    const cx = Math.floor(((e.clientX - r.left) / r.width) * w);
    const cy = Math.floor(((e.clientY - r.top) / r.height) * h);
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = Math.max(0, cy - 2); y <= Math.min(h - 1, cy + 2); y++) {
      for (let x = Math.max(0, cx - 2); x <= Math.min(w - 1, cx + 2); x++, n++) {
        for (let c = 0; c < 3; c++) sum[c] += d[(y * w + x) * 4 + c];
      }
    }
    const [hue, s] = F.rgbToHsv(sum[0] / n, sum[1] / n, sum[2] / n);
    if (s < 25) { toast('這裡接近灰色，沒有明顯的色相，請點比較鮮豔的地方。'); return; }
    state.values.color.hue = Math.round(hue) % 360;
    state.values.color.s = Math.min(state.values.color.s, Math.round(s * 0.6));
    buildParams();
    render();
  });

  // 拖放圖片
  const mat = $('mat');
  for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => e.preventDefault());
  mat.addEventListener('dragover', () => mat.classList.add('drag'));
  mat.addEventListener('dragleave', () => mat.classList.remove('drag'));
  mat.addEventListener('drop', (e) => { mat.classList.remove('drag'); loadFile(e.dataTransfer.files[0]); });
  $('params').addEventListener('submit', (e) => e.preventDefault());
  window.addEventListener('resize', () => { if (state.source) drawCorners(state.tool.id === 'scan'); });

  // ---------- 啟動 ----------

  for (const s of window.SAMPLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = `範例：${s.name}`;
    b.setAttribute('aria-label', `載入範例圖片：${s.name}`);
    b.style.backgroundImage = `url(${s.src})`;
    b.addEventListener('click', () => loadFrom(s.src, false));
    $('samples').appendChild(b);
  }
  buildTools();
  selectTool(TOOLS[0]);
})();
