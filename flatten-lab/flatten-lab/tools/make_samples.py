"""產生 js/samples.js（內建範例圖）。
範例圖以 Base64 寫進 .js，所以直接雙擊 index.html 也能用，不會被瀏覽器的本機檔案安全限制擋下。
需要：opencv-python-headless、numpy、Pillow、scikit-image，以及 Noto Sans CJK 字型。
"""
import base64, json, pathlib
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from skimage import data

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-{}.ttc"
rng = np.random.default_rng(7)


def font(size, weight="Regular"):
    return ImageFont.truetype(FONT.format(weight), size, index=3)  # index 3 = 繁體中文


def page():
    """自製的觀察紀錄單，不含任何真實個資"""
    im = Image.new("RGB", (900, 1273), "#fdfdfb")
    d = ImageDraw.Draw(im)
    d.text((70, 70), "校園植物觀察紀錄", font=font(58, "Bold"), fill="#1b1b1b")
    d.line((70, 165, 830, 165), fill="#1b1b1b", width=4)
    y = 195
    for t in ["地點：圖書館前草坪", "天氣：晴，氣溫 24 度", "時間：上午九點至十點"]:
        d.text((70, y), t, font=font(30), fill="#222"); y += 50
    y += 20
    rows = [("植物", "高度", "葉形"), ("榕樹", "約 8 公尺", "橢圓形"), ("樟樹", "約 12 公尺", "卵形"),
            ("杜鵑", "約 1 公尺", "長橢圓形"), ("台灣欒樹", "約 9 公尺", "羽狀複葉")]
    for i, r in enumerate(rows):
        if i == 0:
            d.rectangle((70, y, 830, y + 62), fill="#d9e6dd")
        for x, t in zip((90, 350, 610), r):
            d.text((x, y + 10), t, font=font(29, "Bold" if i == 0 else "Regular"), fill="#222")
        d.rectangle((70, y, 830, y + 62), outline="#555", width=2); y += 62
    y += 40
    for t in ["觀察重點", "榕樹的氣根從枝幹垂下，靠近地面處已經變粗。", "樟樹葉片搓揉後有明顯氣味，葉脈為離基三出脈。",
              "杜鵑目前沒有開花，枝條末端可以看到花苞。", "台灣欒樹的蒴果呈紅褐色，地面有許多落果。"]:
        d.text((70, y), t, font=font(33 if t == "觀察重點" else 28, "Bold" if t == "觀察重點" else "Regular"), fill="#222")
        y += 54
    d.ellipse((640, 1040, 820, 1220), outline="#c8322b", width=7)
    d.text((676, 1088), "已核閱", font=font(36, "Bold"), fill="#c8322b")
    d.text((70, 1150), "藍筆註記：下週再看一次花苞", font=font(30), fill="#2456b8")
    return cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)


def document_photo():
    """把平整的紀錄單透視變形後放到木紋桌面，再加上斜向陰影與雜訊，模擬手機拍攝"""
    W, H = 1200, 1100
    grain = cv2.GaussianBlur(rng.normal(0, 1, (H, W)).astype(np.float32), (0, 0), sigmaX=60, sigmaY=1.6)
    grain = grain / grain.std()
    desk = np.clip(np.array([52, 78, 112], np.float32) + grain[..., None] * 9, 0, 255)
    src = page()
    h, w = src.shape[:2]
    dst = np.float32([[338, 92], [905, 150], [1010, 985], [160, 925]])
    M = cv2.getPerspectiveTransform(np.float32([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]]), dst)
    warped = cv2.warpPerspective(src, M, (W, H), flags=cv2.INTER_AREA).astype(np.float32)
    mask = cv2.warpPerspective(np.full((h, w), 255, np.uint8), M, (W, H)).astype(np.float32)[..., None] / 255
    shadow = cv2.GaussianBlur(np.roll(mask[..., 0], (10, 12), (0, 1)), (0, 0), 9)[..., None]
    img = desk * (1 - 0.45 * shadow) * (1 - mask) + warped * mask
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    light = 1.0 - 0.42 / (1 + np.exp(-((xx * 0.8 + yy * 0.6) - 1150) / 90))  # 右下角的手影
    img = img * light[..., None] * np.array([0.93, 0.98, 1.0], np.float32) + rng.normal(0, 2.0, (H, W, 1))
    return np.clip(img, 0, 255).astype(np.uint8)


def colour_paper():
    """彩色色紙：示範 HSV 顏色分割，刻意加上明暗變化與白色雜點"""
    W, H = 900, 640
    img = np.full((H, W, 3), (225, 228, 230), np.uint8)
    items = [("c", 150, 160, 80, (40, 50, 215)), ("r", 390, 150, 75, (60, 165, 70)), ("c", 640, 170, 85, (30, 190, 245)),
             ("r", 160, 440, 80, (190, 110, 40)), ("c", 400, 450, 90, (45, 45, 190)), ("r", 640, 460, 70, (150, 70, 140)),
             ("c", 800, 340, 50, (70, 175, 80)), ("r", 790, 560, 45, (50, 60, 225))]
    for kind, x, y, r, c in items:
        if kind == "c":
            cv2.circle(img, (x, y), r, c, -1, cv2.LINE_AA)
        else:
            box = cv2.boxPoints(((x, y), (r * 2, r * 1.6), float(rng.uniform(-30, 30))))
            cv2.fillPoly(img, [np.int32(box)], c, cv2.LINE_AA)
    for _ in range(260):
        cv2.circle(img, tuple(int(v) for v in rng.integers(0, (W, H))), 2, (235, 235, 235), -1, cv2.LINE_AA)
    light = np.linspace(1.05, 0.62, W, dtype=np.float32)[None, :, None]
    return np.clip(img * light + rng.normal(0, 4, img.shape), 0, 255).astype(np.uint8)


def main():
    samples = [
        ("document", "拍歪的紀錄單", document_photo()),
        ("cat", "貓", cv2.cvtColor(data.chelsea(), cv2.COLOR_RGB2BGR)),
        ("coins", "古錢幣", data.coins()),
        ("paper", "彩色色紙", colour_paper()),
    ]
    out = []
    for key, name, img in samples:
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 88])
        (ROOT / "assets" / f"{key}.jpg").write_bytes(buf)
        out.append({"key": key, "name": name, "src": "data:image/jpeg;base64," + base64.b64encode(buf).decode()})
    text = "// 由 tools/make_samples.py 產生，請勿手動修改\nwindow.SAMPLES = " + json.dumps(out, ensure_ascii=False) + ";\n"
    (ROOT / "js/samples.js").write_text(text, encoding="utf-8")
    print({s[0]: s[2].shape for s in samples}, len(text) // 1024, "KB")


main()
