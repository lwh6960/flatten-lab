"""用無頭瀏覽器實際操作介面。執行：python tests/test_ui.py [網址]（需要 playwright）
不給網址時會在本機開一個靜態伺服器；部署後可以把 GitHub Pages 網址當參數，測線上版本。
"""
import functools, http.server, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


if len(sys.argv) > 1:
    url = sys.argv[1]
else:
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_port}/"

passed = 0


def check(name, ok, info=""):
    global passed
    print("通過" if ok else "失敗", name, info)
    if not ok:
        sys.exit(1)
    passed += 1


HASH = "id => { const c = document.getElementById(id); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h = c.width; for (let i = 0; i < d.length; i += 7) h = (h * 31 + d[i]) >>> 0; return h; }"

with sync_playwright() as p, tempfile.TemporaryDirectory() as t:
    t = pathlib.Path(t)
    b = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    ctx = b.new_context(viewport={"width": 1440, "height": 860}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(url)
    settle = lambda: page.wait_for_timeout(450)
    toast = lambda: page.inner_text("#toast") if page.is_visible("#toast") else ""
    status = lambda: page.inner_text("#status")

    page.click("#save"); check("沒有圖片就下載會提示", "請先上傳" in toast())
    page.click("#chain"); check("沒有圖片就繼續處理會提示", "請先上傳" in toast())
    (t / "note.txt").write_text("hello")
    page.set_input_files("#file", t / "note.txt"); settle()
    check("非圖片檔會提示", "不是圖片檔" in toast())
    (t / "bad.png").write_bytes(b"not a real png")
    page.set_input_files("#file", t / "bad.png"); settle()
    check("損壞圖片會提示", "打不開" in toast())

    page.click("#samples button:nth-of-type(1)"); settle()
    check("範例文件自動找到四角", "已自動找到" in status(), status())
    old = page.evaluate(HASH, "after")
    box = page.locator("#corners circle").nth(0).bounding_box()
    page.mouse.move(box["x"] + 5, box["y"] + 5); page.mouse.down(); page.mouse.move(box["x"] + 60, box["y"] + 60, steps=4); page.mouse.up(); settle()
    check("拖曳角點會更新結果", page.evaluate(HASH, "after") != old)
    page.locator("#corners circle").nth(0).focus(); old = page.evaluate(HASH, "after")
    page.keyboard.press("Shift+ArrowLeft"); settle()
    check("方向鍵可微調角點", page.evaluate(HASH, "after") != old)
    page.click("#reset"); settle()

    page.set_input_files("#file", ROOT / "assets/cat.jpg"); settle()
    check("可以上傳圖片", "451×300" in page.evaluate("document.getElementById('before').width + '×' + document.getElementById('before').height"))
    page.click("[data-tool=scan]"); settle()
    check("找不到紙張時請使用者自己拖曳", "請拖曳" in status(), status())

    n = 0
    for k in range(1, 5):
        page.click(f"#samples button:nth-of-type({k})"); settle()
        for tool in page.locator("#tools button").all():
            tool.click(); settle()
            for i in range(page.locator("#params select").count()):
                sel = page.locator("#params select").nth(i)
                if not sel.is_visible(): continue
                for v in sel.locator("option").evaluate_all("o => o.map(x => x.value)"):
                    sel.select_option(v); page.wait_for_timeout(60); n += 1
            for i in range(page.locator("#params input[type=range]").count()):
                r = page.locator("#params input[type=range]").nth(i)
                if not r.is_visible(): continue
                before = page.evaluate(HASH, "after")
                for key in ("Home", "End"):
                    r.focus(); page.keyboard.press(key); settle(); n += 1
            page.click("#reset"); settle()
    check("4 張圖 × 8 功能 × 所有選項與滑桿極值都沒有出錯", not errors and not toast(), f"共 {n} 組設定")

    # 每一支滑桿都要真的影響結果
    page.click("#samples button:nth-of-type(4)"); settle()
    cases = {"scan": ["c"], "tone": ["brightness", "contrast", "gamma"], "blur": ["size"], "sharpen": ["amount", "size"],
             "edge": ["pre", "low", "high"], "binary": ["t", "block", "c"], "morph": ["size"], "color": ["hue", "range", "s", "v", "clean"]}
    method = {("scan", "c"): ("look", "bw"), ("binary", "t"): ("type", "manual"), ("binary", "block"): ("type", "adaptive"), ("binary", "c"): ("type", "adaptive")}
    dead = []
    for tool, keys in cases.items():
        for key in keys:
            page.click(f"[data-tool={tool}]"); page.click("#reset")
            if (tool, key) in method:
                page.select_option(f"#p-{method[tool, key][0]}", method[tool, key][1])
            settle(); a = page.evaluate(HASH, "after")
            page.focus(f"#p-{key}"); page.keyboard.press("PageUp" if key == "hue" else "End"); settle()  # 色相轉一圈會回到原色，所以只移一段
            if page.evaluate(HASH, "after") == a: dead.append((tool, key))
    check("每支滑桿都會改變結果", not dead, str(dead))

    page.click("[data-tool=color]"); page.click("#reset"); settle()
    bb = page.locator("#before").bounding_box()
    page.mouse.click(bb["x"] + bb["width"] * 390 / 900, bb["y"] + bb["height"] * 150 / 640); settle()
    hue = int(page.input_value("#p-hue")); check("點圖片可以選色（綠色紙）", 90 < hue < 150, f"色相 {hue}")

    src = page.evaluate(HASH, "before"); res = page.evaluate(HASH, "after")
    page.click("#chain"); settle(); check("用結果繼續處理", page.evaluate(HASH, "before") == res)
    page.click("#undo"); settle(); check("上一步可還原", page.evaluate(HASH, "before") == src and page.is_disabled("#undo"))
    with page.expect_download() as d: page.click("#save")
    d.value.save_as(t / "out.png")
    check("可以下載 PNG", (t / "out.png").read_bytes()[:4] == b"\x89PNG", d.value.suggested_filename)

    page.click("#camera"); page.wait_for_timeout(1500)
    a = page.evaluate(HASH, "before"); page.wait_for_timeout(700)
    check("攝影機畫面持續更新", a != page.evaluate(HASH, "before"), status())
    page.click("#shoot"); settle(); check("拍下這張會停止攝影機", not page.is_visible("#shoot"), status())
    check("全程沒有 JavaScript 錯誤", not errors, str(errors))

    page.set_viewport_size({"width": 390, "height": 844}); settle()
    check("手機寬度沒有水平捲動", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    no = b.new_context().new_page()
    no.add_init_script("navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('x', 'NotAllowedError'))")
    no.goto(url); no.click("#camera"); no.wait_for_timeout(300)
    check("拒絕攝影機權限會提示", "權限" in no.inner_text("#toast"))
    b.close()
print(f"共 {passed} 項全部通過")
