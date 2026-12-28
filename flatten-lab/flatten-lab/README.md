# 攤平：文件掃描校正與影像處理工具

**執行網址：https://你的帳號.github.io/flatten-lab/**　（部署後請把「你的帳號」改成自己的 GitHub 帳號）

把拍歪的文件拉成正面、去除陰影，再接著做邊緣偵測、二值化、形態學等影像處理。開啟網址就能使用，圖片只在瀏覽器裡處理，不會上傳。

![文件攤平](assets/screenshots/scan.png)

## 功能

| 功能 | 內容 | 可調參數 |
| --- | --- | --- |
| 文件攤平 | 自動找四角、透視校正、去陰影、黑白文件 | 四個角、輸出樣式、比例、濃淡 |
| 亮度與對比 | 亮度、對比、Gamma、直方圖等化、灰階 | 亮度、對比、Gamma |
| 模糊去噪 | 高斯模糊、中值濾波 | 方法、視窗大小 |
| 銳化 | 反銳化遮罩 | 強度、細節尺度 |
| 邊緣偵測 | Canny、Sobel | 前置模糊、高低門檻 |
| 二值化 | 手動、Otsu、自適應門檻 | 門檻、鄰域大小、常數 C |
| 形態學 | 侵蝕、膨脹、開、閉、梯度 | 運算、結構元素大小 |
| 顏色分割 | HSV 色彩範圍，可直接點圖選色 | 色相、範圍、飽和度、明度 |

另有攝影機即時處理、處理前後對照、灰階直方圖、下載 PNG、串接多個處理與上一步。

## 操作方式

1. 按「上傳圖片」、把圖片拖進畫面、點一張範例，或開啟攝影機。
2. 從左側選功能，在右側調整參數，結果會立即更新。
3. 使用「文件攤平」時，可以拖曳黃色圓點修正紙張的四個角。
4. 按「下載結果」存成 PNG，或按「用結果繼續處理」接著套用下一個功能。

| 邊緣偵測 | 顏色分割 |
| --- | --- |
| ![邊緣偵測](assets/screenshots/edge.png) | ![顏色分割](assets/screenshots/color.png) |

## 使用技術

HTML、CSS、原生 JavaScript（Canvas、getUserMedia）。演算法全部自行逐像素實作，沒有使用 OpenCV.js 或其他函式庫，以 GitHub Pages 部署。

```text
index.html            頁面
style.css             樣式
js/filters.js         影像處理演算法
js/scanner.js         文件四角偵測與透視校正
js/app.js             介面操作
js/samples.js         內建範例圖（由 tools/make_samples.py 產生）
tests/                測試程式
```

## 測試

```bash
python tests/compare_opencv.py   # 和 OpenCV 逐像素比對（需要 Node.js、numpy、opencv-python-headless）
python tests/test_ui.py          # 自動操作瀏覽器（需要 playwright）
python tests/test_ui.py https://你的帳號.github.io/flatten-lab/   # 測試線上版本
```

灰階、中值濾波、Canny、Sobel、直方圖等化、Otsu、自適應門檻、形態學在 4 張範例圖上與 OpenCV 5.0.0 完全相同；高斯模糊每個像素最多相差 2，透視校正最多相差 1。

## 已知限制

- 圖片長邊超過 1600 px 會先縮小。
- 四角偵測需要紙張四邊都在畫面內，而且和桌面有明顯差異；找不到時可以手動拖曳。

## 圖片來源與工具

- 貓：Stefan van der Walt，CC0，取自 [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html)
- 古錢幣：Brooklyn Museum，無已知著作權限制，取自 scikit-image
- 文件、色紙：本專案自行產生
- 開發時使用 Claude 協助撰寫程式、測試與文件初稿
