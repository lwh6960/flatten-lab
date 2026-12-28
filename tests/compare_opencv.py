"""把 js/ 裡自己寫的演算法和 OpenCV 的結果逐像素比對。
執行：python tests/compare_opencv.py   （需要 Node.js、numpy、opencv-python-headless）
"""
import json, pathlib, subprocess, tempfile
import cv2
import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
ASSETS = HERE.parent / "assets"
rng = np.random.default_rng(2026)
images = {n: cv2.cvtColor(cv2.imread(str(ASSETS / f"{n}.jpg")), cv2.COLOR_BGR2RGB) for n in ["document", "cat", "coins", "paper"]}
jobs, expect = [], {}


def add(tmp, name, op, args, want=None):
    img = images[name]
    src = tmp / f"{name}.raw"
    if not src.exists():
        np.dstack([img, np.full(img.shape[:2], 255, np.uint8)]).tofile(src)
    i = f"{len(jobs):03d}"
    jobs.append(dict(id=i, src=src.name, w=img.shape[1], h=img.shape[0], op=op, args=args, name=name))
    expect[i] = want


def cv_mask(img, hue, rng_, s, v):
    hsv = cv2.cvtColor(img.astype(np.float32), cv2.COLOR_RGB2HSV)  # H 0~360、S 0~1、V 0~255
    gap = np.abs(hsv[..., 0] - hue)
    return ((np.minimum(gap, 360 - gap) <= rng_) & (hsv[..., 1] * 255 >= s) & (hsv[..., 2] >= v)).astype(np.uint8) * 255


def random_document():
    """隨機桌面顏色、紙張位置與角度，已知四角真值"""
    w, h = 1000, 800
    desk = rng.integers(30, 130, 3).astype(float)
    img = np.clip(desk + cv2.GaussianBlur(rng.normal(0, 40, (h, w, 1)), (0, 0), 3)[..., None], 0, 255)
    img = np.repeat(img, 3, 2) if img.shape[2] == 1 else img
    pw, ph = rng.uniform(380, 520), rng.uniform(480, 640)
    base = np.array([[-pw, -ph], [pw, -ph], [pw, ph], [-pw, ph]]) / 2 + rng.uniform(-45, 45, (4, 2))
    t = np.deg2rad(rng.uniform(-14, 14))
    q = base @ np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]]) + [w / 2, h / 2]
    q = np.clip(q, 12, [w - 13, h - 13])
    page = np.full((640, 480, 3), 245, np.uint8)
    for y in range(60, 600, 32):
        cv2.line(page, (50, y), (int(rng.integers(200, 430)), y), (40, 40, 40), 5)
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [479, 0], [479, 639], [0, 639]]), q.astype(np.float32))
    warp = cv2.warpPerspective(page, M, (w, h)).astype(float)
    m = cv2.warpPerspective(np.full((640, 480), 255, np.uint8), M, (w, h))[..., None] / 255.0
    light = np.linspace(rng.uniform(0.7, 1), rng.uniform(0.7, 1), w)[None, :, None]
    return np.clip((img * (1 - m) + warp * m) * light + rng.normal(0, 3, (h, w, 1)), 0, 255).astype(np.uint8), q


with tempfile.TemporaryDirectory() as t:
    tmp = pathlib.Path(t)
    for n in list(images):
        im = images[n]
        g = cv2.cvtColor(im, cv2.COLOR_RGB2GRAY)
        add(tmp, n, "gray", [], g)
        for k in (3, 9, 21):
            s = 0.3 * ((k - 1) * 0.5 - 1) + 0.8
            add(tmp, n, "gaussian", [k], cv2.GaussianBlur(im, (k, k), s))
        for k in (3, 7):
            add(tmp, n, "median", [k], cv2.medianBlur(im, k))
        for lo, hi in ((50, 150), (100, 250)):
            add(tmp, n, "canny", [lo, hi], lambda g, lo=lo, hi=hi: cv2.Canny(g, lo, hi))
        add(tmp, n, "sobel", [], lambda g: np.clip(np.rint(np.hypot(
            cv2.Sobel(g, cv2.CV_64F, 1, 0, borderType=cv2.BORDER_REPLICATE),
            cv2.Sobel(g, cv2.CV_64F, 0, 1, borderType=cv2.BORDER_REPLICATE))), 0, 255).astype(np.uint8))
        add(tmp, n, "equalize", [], lambda g: cv2.equalizeHist(g))
        add(tmp, n, "otsu", [], lambda g: cv2.threshold(g, 0, 255, cv2.THRESH_OTSU))
        for k, c in ((11, 2), (31, 10)):
            add(tmp, n, "adaptive", [k, c], lambda g, k=k, c=c: cv2.adaptiveThreshold(g, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY, k, c))
        for op, code in (("erode", 0), ("dilate", 1), ("open", 2), ("close", 3), ("gradient", 4)):
            add(tmp, n, "morph", [op, 5], lambda g, code=code: cv2.morphologyEx(g, code, np.ones((5, 5), np.uint8)))
        add(tmp, n, "hsv", [0, 15, 90, 60], cv_mask(im, 0, 15, 90, 60))
    quad = [[338, 92], [905, 150], [1010, 985], [160, 925]]
    add(tmp, "document", "warp", [quad])
    for i in range(40):
        images[f"rand{i}"], q = random_document()
        add(tmp, f"rand{i}", "find", [], q)
    (tmp / "jobs.json").write_text(json.dumps(jobs))
    subprocess.run(["node", str(HERE / "run_node.js"), str(tmp)], check=True)
    meta = json.loads((tmp / "meta.json").read_text())

    rows, grays, errs, missed = {}, {}, [], 0
    for j in jobs:
        i, op = j["id"], j["op"]
        w, h = meta[i + ":size"]
        got = np.fromfile(tmp / f"{i}.out", np.uint8).reshape(h, w, -1)
        got = got[..., :3] if got.shape[2] == 4 else got[..., 0]
        want = expect[i]
        if op == "gray":
            grays[j["name"]] = got.copy()
        if op == "find":
            if meta[i] is None:
                missed += 1
            else:
                errs.append(np.linalg.norm(np.array(meta[i]) - want, axis=1).max())
            continue
        if op == "warp":
            q = np.float32(j["args"][0])
            M = cv2.getPerspectiveTransform(np.float32([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]]), q)
            want = cv2.warpPerspective(images[j["name"]], M, (w, h), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        if callable(want):
            want = want(grays[j["name"]])  # 灰階轉換另外比對，這裡用同一張灰階圖當輸入
        if op == "otsu":
            assert int(want[0]) == meta[i], ("Otsu 門檻不同", j["name"], want[0], meta[i])
            want = want[1]
        if op == "equalize":
            got = got[..., 0]
        d = np.abs(got.astype(int) - want.astype(int))
        r = rows.setdefault(op, [0, 0, 0, 0.0])
        r[0] += 1; r[1] += d.size; r[2] += int((d > 0).sum()); r[3] = max(r[3], int(d.max()))
        rows[op] = r
    print(f"{'演算法':<10}{'組數':>4}{'相同像素比例':>14}{'最大差值':>8}")
    for op, (n, size, bad, mx) in rows.items():
        print(f"{op:<12}{n:>4}{100 * (1 - bad / size):>15.4f}%{mx:>10}")
    e = np.array(errs)
    print(f"文件四角偵測：{len(e)}/{len(e) + missed} 張找到；每張最差角點誤差 中位數 {np.median(e):.2f} px、最大 {e.max():.2f} px")
