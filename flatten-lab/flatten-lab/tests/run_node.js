// 由 compare_opencv.py 呼叫：讀入原始像素，用本專案的 JS 處理後寫回檔案
const fs = require('fs');
const path = require('path');
const F = require('../js/filters.js');
const S = require('../js/scanner.js');

const dir = process.argv[2];
const jobs = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json')));
const meta = {};
for (const job of jobs) {
  const img = { width: job.w, height: job.h, data: new Uint8ClampedArray(fs.readFileSync(path.join(dir, job.src))) };
  const gray = F.toGray(img);
  let out;
  const [a, b, c, d] = job.args;
  switch (job.op) {
    case 'gray': out = gray; break;
    case 'gaussian': out = F.gaussian(img, a); break;
    case 'median': out = F.median(img, a); break;
    case 'canny': out = F.canny(gray, a, b); break;
    case 'sobel': out = F.sobel(gray); break;
    case 'equalize': out = F.applyLUT(F.grayToRGBA(gray), F.equalizeLUT(gray)); break;
    case 'otsu': meta[job.id] = F.otsu(gray); out = F.threshold(gray, meta[job.id]); break;
    case 'adaptive': out = F.adaptive(gray, a, b); break;
    case 'morph': out = F.morphology(gray, a, b); break;
    case 'hsv': out = F.colorMask(img, a, b, c, d); break;
    case 'warp': out = S.warp(img, a, 'auto'); break;
    case 'find': meta[job.id] = S.findDocument(img); out = gray; break;
    default: throw new Error(job.op);
  }
  meta[job.id + ':size'] = [out.width, out.height];
  fs.writeFileSync(path.join(dir, job.id + '.out'), Buffer.from(out.data.buffer));
}
fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
