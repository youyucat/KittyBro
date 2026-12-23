"""
KittyBro v0.1.0-beta.1 宣传片渲染器（Vibe知识大赏 6 步法）
16:9 / 1920x1080 / 30fps / 44s
用法:
  python render_promo.py preview    # 渲染关键帧到 promo/_preview
  python render_promo.py hook       # 先出开头 10 秒
  python render_promo.py full       # 渲染整条并混入 BGM
"""
import os, sys, math, random, re, subprocess, shutil
from functools import lru_cache
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
ICON_PATH = os.path.join(REPO, 'public', 'icon.png')
BGM = r'F:\迅雷下载\耳朵驿站+-+We+Never.mp3'
BGM_START = 123.0
W, H, FPS, DUR = 1920, 1080, 30, 44.0

F_BOLD = r'C:\Windows\Fonts\msyhbd.ttc'
F_REG = r'C:\Windows\Fonts\msyh.ttc'
F_MONO = r'C:\Windows\Fonts\consolab.ttf'
F_MONOR = r'C:\Windows\Fonts\consola.ttf'
F_ENG = r'C:\Windows\Fonts\seguibl.ttf'

BG = (10, 11, 16)
CREAM = (246, 241, 231)
LIME = (214, 255, 75)
BLUE = (108, 140, 255)
CYAN = (94, 234, 212)
CORAL = (255, 107, 74)
PURPLE = (179, 136, 255)
GREEN = (72, 214, 120)
WHITE = (250, 250, 252)
INK = (16, 17, 22)
MUTED = (139, 143, 163)
CARD = (21, 23, 32)
CARD2 = (15, 18, 26)
LINE = (58, 64, 82)

SCENE_BOUNDS = [0.0, 4.06, 8.32, 13.11, 18.43, 23.76, 29.08, 34.40, 39.19, 44.0]
CAPTIONS = [
    '嵌入式开发，终于有了自己的 AI 工作台。',
    '报错复制给 AI？串口日志来回贴？编译烧录切窗口？',
    '认识一下 KittyBro 小猫工程师——能直接动手的嵌入式 AI Agent。',
    '它能读懂工程、直接改代码；红绿记录每一步改动，点开右侧就能预览。',
    '串口、示波器、内存、RTT 调试，全在同一个窗口。',
    '识别工程、编译、烧录，关键操作先确认，结果拿证据说话。',
    '长期记忆、子代理、技能和 MCP；GitHub 设备验证码登录，克隆推送拉取都能干。',
    'MIT 开源，插件可扩展，模型 Key 只存本地。',
    'KittyBro 已开源上线 GitHub，搜索 KittyBro，马上去试试。',
]

# ---------------- easing & helpers ----------------
def cl(x, a=0.0, b=1.0): return max(a, min(b, x))
def seg(t, a, b): return cl((t - a) / (b - a)) if b > a else (1.0 if t >= b else 0.0)
def eo(t): return 1 - (1 - cl(t)) ** 3
def eio(t):
    t = cl(t); return 3 * t * t - 2 * t * t * t
def eob(t, s=1.70158):
    if t <= 0: return 0.0
    if t >= 1: return 1.0
    t = t - 1
    return 1 + t * t * ((s + 1) * t + s)
def lerp(a, b, t): return a + (b - a) * t

@lru_cache(maxsize=None)
def font(path, size):
    return ImageFont.truetype(path, size)

def text_bbox(d, text, f):
    return d.textbbox((0, 0), text, font=f)

def tw(d, text, f):
    return d.textlength(text, font=f)

def wrap_cjk(text, f, maxw, d, max_lines=2):
    # keep ASCII words (KittyBro, GitHub...) whole, break between CJK chars
    toks = re.findall(r'[A-Za-z0-9_./:@+\-]+|\s+|.', text, re.S)
    lines, cur = [], ''
    for tk in toks:
        if tk == '\n':
            lines.append(cur.rstrip()); cur = ''; continue
        if cur and d.textlength(cur + tk, font=f) > maxw:
            lines.append(cur.rstrip()); cur = tk.lstrip()
        else:
            cur += tk
    if cur.strip(): lines.append(cur.rstrip())
    if len(lines) > max_lines:
        best, best_cost = None, None
        for i in range(1, len(toks)):
            a = ''.join(toks[:i]).strip(); b = ''.join(toks[i:]).strip()
            if not a or not b: continue
            wa, wb = d.textlength(a, font=f), d.textlength(b, font=f)
            over = max(0, wa - maxw) + max(0, wb - maxw)
            cost = abs(wa - wb) + over * 100
            if best_cost is None or cost < best_cost:
                best_cost = cost; best = [a, b]
        if best: lines = best
    return lines

# ---------------- background & effects ----------------
_BG_CACHE = {}
def make_bg(key, tint, glows, grid=True, grid_rgba=(255, 255, 255, 16), step=72):
    if key in _BG_CACHE:
        return _BG_CACHE[key]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    arr = np.zeros((H, W, 3), np.float32) + np.array(tint, np.float32)
    for (cx, cy, r, col, inten) in glows:
        dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        wgt = np.clip(1 - dist / r, 0, 1) ** 2 * inten
        arr += wgt[..., None] * np.array(col, np.float32)
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, 'RGB').convert('RGBA')
    if grid:
        layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        for x in range(0, W + 1, step):
            d.line((x, 0, x, H), fill=grid_rgba, width=1)
        for y in range(0, H + 1, step):
            d.line((0, y, W, y), fill=grid_rgba, width=1)
        img = Image.alpha_composite(img, layer)
    _BG_CACHE[key] = img
    return img

@lru_cache(maxsize=256)
def shadow_sprite(w, h, r, blur=22, alpha=120):
    pad = blur * 3
    layer = Image.new('RGBA', (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle((pad, pad, pad + w, pad + h), r, fill=(0, 0, 0, alpha))
    return layer.filter(ImageFilter.GaussianBlur(blur))

def paste_shadow(base, x, y, w, h, r, blur=22, alpha=120, dy=16):
    sh = shadow_sprite(int(w), int(h), int(r), blur, alpha)
    pad = blur * 3
    base.alpha_composite(sh, (int(x - pad), int(y - pad + dy)))

@lru_cache(maxsize=128)
def icon_sprite(size):
    im = Image.open(ICON_PATH).convert('RGBA')
    return im.resize((size, size), Image.LANCZOS)

def paste_icon(base, cx, cy, size, alpha=1.0, shadow=True):
    if shadow:
        r = int(size * 0.22)
        paste_shadow(base, cx - size / 2, cy - size / 2, size, size, r, blur=max(10, size // 12), alpha=130, dy=max(8, size // 12))
    sp = icon_sprite(size)
    if alpha < 1:
        sp = sp.copy()
        sp.putalpha(sp.getchannel('A').point(lambda v: int(v * alpha)))
    base.alpha_composite(sp, (int(cx - size / 2), int(cy - size / 2)))

def blend_round(base, box, r, fill, outline=None, width=1):
    x0, y0, x1, y1 = [int(round(v)) for v in box]
    w, h = max(1, x1 - x0), max(1, y1 - y0)
    layer = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle((0, 0, w - 1, h - 1), r, fill=fill, outline=outline, width=width)
    base.alpha_composite(layer, (x0, y0))

def card(base, x, y, w, h, r=24, fill=CARD, outline=None, width=1, shadow=True, shadow_alpha=130):
    if shadow:
        paste_shadow(base, x, y, w, h, r, blur=20, alpha=shadow_alpha, dy=14)
    d = ImageDraw.Draw(base)
    d.rounded_rectangle((int(x), int(y), int(x + w), int(y + h)), r, fill=fill, outline=outline, width=width)

def pill(base, cx, cy, text, f, bg, fg, padx=26, pady=13, r=999, outline=None, width=1, shadow=False):
    d = ImageDraw.Draw(base)
    tb = d.textbbox((0, 0), text, font=f)
    w = (tb[2] - tb[0]) + padx * 2
    h = (tb[3] - tb[1]) + pady * 2
    x0, y0 = cx - w / 2, cy - h / 2
    if shadow:
        paste_shadow(base, x0, y0, w, h, min(r, h // 2), blur=12, alpha=80, dy=8)
    if isinstance(bg, tuple) and len(bg) == 4:
        blend_round(base, (x0, y0, x0 + w, y0 + h), min(r, int(h // 2)), bg, outline, width)
    else:
        d.rounded_rectangle((int(x0), int(y0), int(x0 + w), int(y0 + h)), min(r, int(h // 2)), fill=bg, outline=outline, width=width)
    d = ImageDraw.Draw(base)
    d.text((cx, cy - 1), text, font=f, fill=fg, anchor='mm')
    return (x0, y0, x0 + w, y0 + h)

STICKERS = {}
def sticker(text, f_path, size, fg, bg, padx=30, pady=18, r=20, angle=-5, border=None, width=0):
    key = (text, f_path, size, fg, bg, padx, pady, r, angle, border, width)
    if key in STICKERS: return STICKERS[key]
    f = font(f_path, size)
    tmp = Image.new('RGBA', (10, 10)); d = ImageDraw.Draw(tmp)
    tb = d.textbbox((0, 0), text, font=f)
    twd, thd = tb[2] - tb[0], tb[3] - tb[1]
    w, h = int(twd + padx * 2), int(thd + pady * 2)
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, h - 1), r, fill=bg, outline=border, width=width)
    d.text((w / 2, h / 2 - 1), text, font=f, fill=fg, anchor='mm')
    if angle:
        img = img.rotate(angle, expand=True, resample=Image.BICUBIC)
    STICKERS[key] = img
    return img

def paste_center(base, sp, cx, cy, scale=1.0, angle=0.0, alpha=1.0):
    im = sp
    if scale != 1.0:
        im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))), Image.LANCZOS)
    if angle:
        im = im.rotate(angle, expand=True, resample=Image.BICUBIC)
    if alpha < 1.0:
        im = im.copy()
        im.putalpha(im.getchannel('A').point(lambda v: int(v * alpha)))
    base.alpha_composite(im, (int(cx - im.width / 2), int(cy - im.height / 2)))

def check_icon(d, cx, cy, r, bg=GREEN, fg=INK):
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=bg)
    d.line((cx - r * 0.42, cy + r * 0.02, cx - r * 0.1, cy + r * 0.36, cx + r * 0.46, cy - r * 0.34), fill=fg, width=max(3, int(r * 0.22)), joint='curve')

def cross_stamp(d, cx, cy, r, col=CORAL):
    d.line((cx - r, cy - r, cx + r, cy + r), fill=col, width=max(6, int(r * 0.28)))
    d.line((cx + r, cy - r, cx - r, cy + r), fill=col, width=max(6, int(r * 0.28)))

def draw_chip_icon(d, cx, cy, s, col=INK):
    d.rounded_rectangle((cx - s * 0.45, cy - s * 0.45, cx + s * 0.45, cy + s * 0.45), max(3, int(s * 0.14)), outline=col, width=max(3, int(s * 0.08)))
    d.rectangle((cx - s * 0.2, cy - s * 0.2, cx + s * 0.2, cy + s * 0.2), outline=col, width=max(2, int(s * 0.07)))
    for i in range(-2, 3):
        off = i * s * 0.18
        d.line((cx + off, cy - s * 0.65, cx + off, cy - s * 0.45), fill=col, width=max(3, int(s * 0.06)))
        d.line((cx + off, cy + s * 0.45, cx + off, cy + s * 0.65), fill=col, width=max(3, int(s * 0.06)))
        d.line((cx - s * 0.65, cy + off, cx - s * 0.45, cy + off), fill=col, width=max(3, int(s * 0.06)))
        d.line((cx + s * 0.45, cy + off, cx + s * 0.65, cy + off), fill=col, width=max(3, int(s * 0.06)))

# ---------------- global chrome ----------------
def draw_topbar(base, idx, light_bg):
    fg = INK if light_bg else WHITE
    sub = (80, 82, 92) if light_bg else (170, 174, 190)
    paste_icon(base, 70, 58, 34, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((96, 46), 'KittyBro', font=font(F_BOLD, 27), fill=fg)
    d.text((224, 50), '小猫工程师', font=font(F_REG, 20), fill=sub)
    fill = (0, 0, 0, 20) if light_bg else (255, 255, 255, 22)
    outline = (0, 0, 0, 36) if light_bg else (255, 255, 255, 40)
    blend_round(base, (W - 96 - 136, 38, W - 96, 78), 20, fill, outline, 1)
    d = ImageDraw.Draw(base)
    d.text((W - 96 - 68, 58), f'{idx + 1:02d} / 09', font=font(F_MONO, 21), fill=fg, anchor='mm')

def draw_progress(base, idx, local, dur, light_bg):
    y = 1048; h = 6; margin = 96; gap = 10; n = len(SCENE_BOUNDS) - 1
    segw = (W - margin * 2 - gap * (n - 1)) / n
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    track = (0, 0, 0, 40) if light_bg else (255, 255, 255, 38)
    active = (16, 17, 22, 235) if light_bg else (214, 255, 75, 245)
    done = (16, 17, 22, 130) if light_bg else (246, 241, 231, 130)
    for i in range(n):
        x0 = margin + i * (segw + gap)
        d.rounded_rectangle((x0, y, x0 + segw, y + h), 3, fill=track)
        if i < idx:
            d.rounded_rectangle((x0, y, x0 + segw, y + h), 3, fill=done)
        if i == idx:
            p = cl(local / dur)
            d.rounded_rectangle((x0, y, x0 + max(6, segw * p), y + h), 3, fill=active)
    base.alpha_composite(layer)

def draw_caption(base, text, local):
    if local < 0.12: return
    p = eo(seg(local, 0.12, 0.48))
    f = font(F_BOLD, 36)
    d = ImageDraw.Draw(base)
    lines = wrap_cjk(text, f, 1640, d, max_lines=2)
    lh = 48; pady = 18; padx = 34
    widths = [d.textlength(l, font=f) for l in lines]
    bw = max(widths) + padx * 2
    bh = len(lines) * lh + pady * 2
    x0 = (W - bw) / 2
    y0 = 1006 - bh + (1 - p) * 30
    blend_round(base, (x0, y0, x0 + bw, y0 + bh), 24, (8, 9, 13, 192), (255, 255, 255, 28), 1)
    d = ImageDraw.Draw(base)
    for i, line in enumerate(lines):
        d.text((W / 2, y0 + pady + i * lh + lh / 2 - 2), line, font=f, fill=(252, 252, 254), anchor='mm')

# ---------------- Scene 1: Hook ----------------
def scene1(t, idx):
    base = make_bg('s1', (9, 10, 15), [(1500, 380, 820, LIME, 0.13), (300, 1000, 780, BLUE, 0.10), (1100, 600, 820, PURPLE, 0.05)]).copy()
    # kicker
    a = eo(seg(t, 0.2, 0.55))
    kick = sticker('● 嵌入式开发 · 新物种', F_BOLD, 25, INK, CREAM, padx=22, pady=11, r=22, angle=-2)
    paste_center(base, kick, 320 - (1 - a) * 50, 168)
    # headline line 1
    p1 = eo(seg(t, 0.28, 0.72))
    if p1 > 0:
        d = ImageDraw.Draw(base)
        d.text((96, 236 + (1 - p1) * 70), '嵌入式', font=font(F_BOLD, 132), fill=CREAM)
    # line 2: AI + 工作台 highlighted
    p2 = eo(seg(t, 0.8, 1.24))
    if p2 > 0:
        d = ImageDraw.Draw(base)
        y = 386 + (1 - p2) * 70
        f2 = font(F_BOLD, 128)
        d.text((98, y + 4), 'AI', font=font(F_ENG, 124), fill=WHITE)
        bx = 98 + max(d.textlength('AI  ', font=f2), 190)
        bw = d.textlength('工作台', font=f2) + 32
        d.rounded_rectangle((bx, y + 8, bx + bw, y + 166), 22, fill=LIME)
        d.text((bx + 16, y - 9), '工作台', font=f2, fill=INK)
    # line 3 开源了
    p3 = eob(seg(t, 1.46, 1.94))
    if p3 > 0:
        f3 = font(F_BOLD, 156)
        yy = 556 + (1 - p3) * 60
        d = ImageDraw.Draw(base)
        d.text((102, yy + 8), '开源了！', font=f3, fill=(4, 5, 8))
        d.text((96, yy), '开源了！', font=f3, fill=LIME)
    # subtitle card
    p4 = eo(seg(t, 2.35, 2.85))
    if p4 > 0:
        y = 748 + (1 - p4) * 60
        card(base, 96, y, 860, 146, 28, CREAM, shadow=True, shadow_alpha=140)
        d = ImageDraw.Draw(base)
        d.text((132, y + 24), '嵌入式 AI Agent 工作台', font=font(F_BOLD, 42), fill=INK)
        d.text((134, y + 86), '免费开源  ·  Windows x64  ·  MIT License', font=font(F_BOLD, 24), fill=(75, 77, 86))
        d.ellipse((842, y + 42, 908, y + 108), fill=LIME)
        d.text((875, y + 74), '→', font=font(F_BOLD, 42), fill=INK, anchor='mm')
    # right visual: icon + ring + capability chips
    s = eob(seg(t, 0.38, 0.86))
    cx, cy = 1470, 468
    if s > 0:
        d = ImageDraw.Draw(base)
        rr = int(228 * s)
        d.ellipse((cx - rr - 34, cy - rr - 34, cx + rr + 34, cy + rr + 34), outline=(72, 86, 38), width=3)
        for k in range(24):
            ang = k * math.pi / 12 + t * 0.35
            x = cx + math.cos(ang) * (288 * s + 8)
            y = cy + math.sin(ang) * (288 * s + 8)
            d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(120, 120, 116))
        paste_icon(base, cx, cy, int(320 * (0.5 + 0.5 * s)))
        if t > 0.9:
            pill(base, cx, cy + 216, 'v0.1.0-beta.1', font(F_MONO, 22), (255, 255, 255, 22), CREAM, padx=18, pady=8, outline=(255, 255, 255, 40))
    chips = [
        ('串口', 1176, 270, LIME, 0.95), ('示波器', 1766, 300, CYAN, 1.15),
        ('构建', 1146, 620, CORAL, 1.35), ('烧录', 1776, 620, BLUE, 1.55),
        ('改代码', 1236, 786, PURPLE, 1.75), ('GitHub', 1706, 792, CREAM, 1.95),
    ]
    for label, x, y, col, ts in chips:
        pr = eob(seg(t, ts, ts + 0.32))
        if pr <= 0: continue
        xx = x + (cx - x) * 0.16 * (1 - pr)
        yy = y + (cy - y) * 0.16 * (1 - pr)
        pill(base, xx, yy, f'● {label}', font(F_BOLD, 27), (255, 255, 255, 20), col, padx=18, pady=9, outline=(255, 255, 255, 44))
    return base

# ---------------- Scene 2: Pain ----------------
def scene2(t, idx):
    base = make_bg('s2', (243, 238, 227), [(200, 180, 700, (255, 255, 255), 0.32), (1700, 900, 780, (255, 200, 170), 0.20)], grid=True, grid_rgba=(16, 17, 22, 13), step=72).copy()
    # kicker
    pill(base, 246, 166, '痛点 · 真实日常', font(F_BOLD, 25), INK, LIME, padx=24, pady=11)
    # headline
    p = eo(seg(t, 0.08, 0.48))
    d = ImageDraw.Draw(base)
    yh = 238 + (1 - p) * 44
    d.text((96, yh), '还在这样写嵌入式？', font=font(F_BOLD, 78), fill=INK)
    d.line((98, yh + 100, 806, yh + 100), fill=CORAL, width=7)
    # three "window" cards on the right
    cards = [
        ('>_', '复制报错给 AI', 'Error: L6218E: Undefined symbol ...', '来回解释上下文', 0.35, BLUE),
        ('Rx', '串口日志来回贴', '[17:42:03] UART1 rx timeout ...', '复制 → 描述 → 猜', 0.85, LIME),
        ('//', '编译 / 烧录切窗口', 'IDE -> build -> flash -> UART', '4 个窗口轮流转', 1.35, CORAL),
    ]
    for i, (ico, title, sub, tag, ts, acc) in enumerate(cards):
        pr = eo(seg(t, ts, ts + 0.42))
        if pr <= 0: continue
        y = 190 + i * 206 + (1 - pr) * 70
        x = 900 + (1 - pr) * (70 if i % 2 == 0 else -70)
        card(base, x, y, 924, 180, 24, CARD, outline=LINE, shadow=True, shadow_alpha=95)
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((x, y + 22, x + 8, y + 158), 4, fill=acc)
        blend_round(base, (x + 28, y + 28, x + 96, y + 96), 16, (255, 255, 255, 20), (255, 255, 255, 34), 1)
        d = ImageDraw.Draw(base)
        d.text((x + 62, y + 62), ico, font=font(F_MONO, 30), fill=acc, anchor='mm')
        d.text((x + 116, y + 22), title, font=font(F_BOLD, 38), fill=CREAM)
        d.text((x + 116, y + 82), sub, font=font(F_MONO, 23), fill=(166, 172, 190))
        f_tag = font(F_BOLD, 21)
        tagw = d.textlength(tag, font=f_tag) + 32
        pill(base, x + 116 + tagw / 2, y + 134, tag, f_tag, (255, 255, 255, 16), (205, 209, 222), padx=16, pady=9, outline=(255, 255, 255, 26))
        # red cross stamp
        if t > 1.75 + i * 0.08:
            sc = eob(seg(t, 1.75 + i * 0.08, 2.07 + i * 0.08))
            cx = x + 846; cy = y + 90
            rr = int(40 * (0.5 + 0.5 * sc))
            d = ImageDraw.Draw(base)
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=CORAL, width=6)
            cross_stamp(d, cx, cy, int(rr * 0.5))
    # giant stamp on the left
    p5 = eob(seg(t, 2.5, 2.95))
    if p5 > 0:
        st = sticker('太碎了！', F_BOLD, 100, CREAM, CORAL, padx=44, pady=24, r=28, angle=-7, border=INK, width=5)
        paste_center(base, st, 400, 620, scale=0.6 + 0.4 * p5)
    return base

# ---------------- Scene 3: Reveal ----------------
def scene3(t, idx):
    base = make_bg('s3', (9, 10, 15), [(420, 470, 760, BLUE, 0.15), (1400, 800, 760, PURPLE, 0.11), (1600, 200, 600, LIME, 0.08)]).copy()
    d = ImageDraw.Draw(base)
    cx, cy = 420, 470
    p_icon = eob(seg(t, 0.16, 0.62))
    if p_icon > 0:
        rr = int(188 * p_icon)
        d.ellipse((cx - rr - 34, cy - rr - 34, cx + rr + 34, cy + rr + 34), outline=(72, 86, 38), width=3)
        for k in range(24):
            ang = k * math.pi / 12 + t * 0.25
            x = cx + math.cos(ang) * 252; y = cy + math.sin(ang) * 252
            d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(120, 120, 116))
        paste_icon(base, cx, cy, int(260 * (0.5 + 0.5 * p_icon)))
    # capability chips around the icon
    chips = [
        ('串口', 118, 300, LIME, 1.25), ('示波器', 724, 290, CYAN, 1.45),
        ('构建', 108, 606, CORAL, 1.65), ('烧录', 736, 580, BLUE, 1.85),
        ('改代码', 152, 784, PURPLE, 2.05), ('GitHub', 700, 780, CREAM, 2.25),
    ]
    for label, x, y, col, ts in chips:
        pr = eob(seg(t, ts, ts + 0.32))
        if pr <= 0: continue
        xx = x + (cx - x) * 0.16 * (1 - pr)
        yy = y + (cy - y) * 0.16 * (1 - pr)
        pill(base, xx, yy, f'● {label}', font(F_BOLD, 27), (255, 255, 255, 20), col, padx=18, pady=9, outline=(255, 255, 255, 44))
    # right column: brand
    pill(base, 1002, 168, '这就是 · KittyBro', font(F_BOLD, 25), (255, 255, 255, 20), CREAM, padx=24, pady=11, outline=(255, 255, 255, 34))
    p_b = eo(seg(t, 0.65, 1.05))
    if p_b > 0:
        d = ImageDraw.Draw(base)
        yy = 238 + (1 - p_b) * 40
        d.text((876, yy), 'KittyBro', font=font(F_ENG, 140), fill=WHITE)
        d.text((880, yy + 172), '小猫工程师', font=font(F_BOLD, 66), fill=LIME)
    # positioning card
    p_c = eo(seg(t, 2.4, 2.85))
    if p_c > 0:
        y = 530 + (1 - p_c) * 60
        card(base, 876, y, 928, 164, 28, CREAM, shadow=True, shadow_alpha=130)
        d = ImageDraw.Draw(base)
        d.text((912, y + 24), '不是聊天框，', font=font(F_BOLD, 40), fill=INK)
        f = font(F_BOLD, 42); x2 = 912; y2 = y + 82
        d.text((x2, y2), '是', font=f, fill=INK)
        w1 = d.textlength('是 ', font=f)
        d.rounded_rectangle((x2 + w1, y2 + 2, x2 + w1 + d.textlength('能动手', font=f) + 16, y2 + 58), 10, fill=LIME)
        d.text((x2 + w1 + 8, y2), '能动手', font=f, fill=INK)
        d.text((x2 + w1 + d.textlength('能动手', font=f) + 24, y2), '的嵌入式 Agent', font=f, fill=INK)
    # footer badges
    if t > 3.1:
        labels = [('Rust 原生引擎', 1010), ('本地存 Key', 1205), ('MIT 开源', 1375)]
        for lab, px in labels:
            pill(base, px, 752, lab, font(F_BOLD, 23), (255, 255, 255, 16), (190, 195, 212), padx=18, pady=9, outline=(255, 255, 255, 26))
    return base

# ---------------- Scene 4: Read / Edit / Preview ----------------
def scene4(t, idx):
    base = make_bg('s4', (9, 10, 15), [(1520, 300, 820, BLUE, 0.12), (200, 900, 780, LIME, 0.06), (900, 1060, 700, PURPLE, 0.05)]).copy()
    d = ImageDraw.Draw(base)
    pill(base, 236, 132, '01 · 读懂工程', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48))
    d = ImageDraw.Draw(base)
    yh = 180 + (1 - p) * 40
    fH = font(F_BOLD, 80)
    d.text((96, yh), '看得懂，', font=fH, fill=CREAM)
    d.text((96 + d.textlength('看得懂，', font=fH), yh), '也改得动', font=fH, fill=LIME)
    # editor card
    pe = eo(seg(t, 0.28, 0.75))
    ex, ey, ew, eh = 96, 300 + (1 - pe) * 70, 980, 480
    card(base, ex, ey, ew, eh, 26, CARD2, outline=LINE, shadow=True, shadow_alpha=150)
    d = ImageDraw.Draw(base)
    d.line((ex, ey + 56, ex + ew, ey + 56), fill=(40, 46, 62), width=1)
    for i, col in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse((ex + 26 + i * 24, ey + 21, ex + 38 + i * 24, ey + 33), fill=col)
    d.text((ex + 104, ey + 14), 'src/main.c', font=font(F_MONO, 24), fill=(212, 216, 230))
    pill(base, ex + 286, ey + 28, 'C', font(F_MONO, 20), (255, 107, 74, 40), CORAL, padx=11, pady=4, r=8)
    d = ImageDraw.Draw(base)
    d.text((ex + ew - 24, ey + 28), '● 已保存', font=font(F_BOLD, 21), fill=GREEN, anchor='rm')
    # code lines
    code = [
        ('01', '/* CAN1 pin init */', (120, 128, 150)),
        ('02', 'GPIO_InitTypeDef gpio = {0};', (222, 226, 240)),
        ('03', '// F407: CAN1 remap -> PD0 / PD1', (120, 128, 150)),
        ('04', 'gpio.Pin = GPIO_PIN_11 | GPIO_PIN_12;', (222, 226, 240)),
        ('05', 'gpio.Mode = GPIO_MODE_AF_PP;', (222, 226, 240)),
        ('06', 'HAL_GPIO_Init(GPIOD, &gpio);', (140, 170, 255)),
        ('07', 'CAN_FilterConfig(&hcan1, 0);', (222, 226, 240)),
        ('08', '// build: OK | 0 error', (120, 128, 150)),
    ]
    fix_p = seg(t, 1.05, 1.55)
    fcode = font(F_MONO, 24)
    y0 = ey + 74
    for i, (ln, text, col) in enumerate(code):
        yy = y0 + i * 45
        if i == 3 and fix_p > 0:
            hcol = (255, 107, 74, 32) if fix_p < 0.55 else (72, 214, 120, 36)
            blend_round(base, (ex + 16, yy - 4, ex + ew - 16, yy + 38), 8, hcol)
            d = ImageDraw.Draw(base)
            d.text((ex + 88, yy), ln, font=font(F_MONO, 21), fill=(110, 118, 140))
            if fix_p < 0.55:
                d.text((ex + 144, yy), 'gpio.Pin = GPIO_PIN_11 | GPIO_PIN_12;', font=fcode, fill=(255, 132, 106))
                d.line((ex + 140, yy + 19, ex + 144 + tw(d, 'gpio.Pin = GPIO_PIN_11 | GPIO_PIN_12;', fcode), yy + 19), fill=CORAL, width=2)
            else:
                newline = 'gpio.Pin = GPIO_PIN_0 | GPIO_PIN_1;  // ok'
                d.text((ex + 144, yy), newline, font=fcode, fill=(120, 232, 150))
                if int(t * 3) % 2 == 0:
                    cxp = ex + 148 + tw(d, newline, fcode)
                    d.rectangle((cxp, yy + 2, cxp + 12, yy + 30), fill=LIME)
            continue
        d.text((ex + 88, yy), ln, font=font(F_MONO, 21), fill=(95, 102, 124))
        d.text((ex + 144, yy), text, font=fcode, fill=col)
    # change record card
    p_ch = eo(seg(t, 3.2, 3.6))
    if p_ch > 0:
        y = 794 + (1 - p_ch) * 40
        card(base, 96, y, 480, 100, 22, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((124, y + 14), '已编辑 2 个文件', font=font(F_BOLD, 30), fill=CREAM)
        d.text((124, y + 56), '+42', font=font(F_MONO, 25), fill=GREEN)
        d.text((206, y + 56), '-18', font=font(F_MONO, 25), fill=CORAL)
        d.text((300, y + 58), '可点击预览', font=font(F_BOLD, 21), fill=(150, 156, 175))
    # preview card sliding in from right
    pv = eo(seg(t, 2.0, 2.5))
    if pv > 0:
        px = 1130 + (1 - pv) * 280; py = 300; pw, ph = 694, 520
        card(base, px, py, pw, ph, 26, CREAM, shadow=True, shadow_alpha=130)
        d = ImageDraw.Draw(base)
        d.line((px, py + 56, px + pw, py + 56), fill=(222, 218, 208), width=2)
        d.ellipse((px + 26, py + 22, px + 38, py + 34), fill=(120, 116, 108))
        d.text((px + 50, py + 14), 'docs/DEVLOG.md', font=font(F_MONO, 21), fill=(70, 72, 82))
        pill(base, px + pw - 54, py + 28, 'MD', font(F_MONO, 18), BLUE, WHITE, padx=10, pady=4, r=8)
        d = ImageDraw.Draw(base)
        d.text((px + 34, py + 76), 'CAN 引脚修复', font=font(F_BOLD, 36), fill=INK)
        d.line((px + 34, py + 124, px + 170, py + 124), fill=INK, width=4)
        d.rounded_rectangle((px + 30, py + 144, px + pw - 30, py + 282), 12, fill=(255, 255, 255), outline=(225, 221, 212))
        rows = [('项', '结果'), ('构建', '0 error'), ('烧录', '校验通过')]
        for ri, (a1, b1) in enumerate(rows):
            yy = py + 156 + ri * 40
            d.text((px + 52, yy), a1, font=font(F_BOLD if ri == 0 else F_REG, 22), fill=INK)
            d.text((px + 308, yy), b1, font=font(F_BOLD if ri == 0 else F_REG, 22), fill=INK if ri == 0 else (30, 120, 60))
            if ri < 2: d.line((px + 46, yy + 30, px + pw - 46, yy + 30), fill=(232, 228, 220), width=1)
        d.text((px + 34, py + 306), '- CAN1 重映射到 PD0 / PD1', font=font(F_REG, 22), fill=(55, 57, 66))
        d.text((px + 34, py + 342), '- 构建通过，0 error / 0 warning', font=font(F_REG, 22), fill=(55, 57, 66))
        d.text((px + 34, py + 378), '- 保留自动备份，可一键恢复', font=font(F_REG, 22), fill=(55, 57, 66))
        pill(base, px + 200, py + 454, '预览已同步', font(F_BOLD, 23), (72, 214, 120, 46), (24, 110, 56), padx=16, pady=8)
        d = ImageDraw.Draw(base)
        check_icon(d, px + 104, py + 454, 13, bg=(36, 140, 74), fg=WHITE)
    return base

# ---------------- Scene 5: Serial / Scope ----------------
def scene5(t, idx):
    base = make_bg('s5', (5, 12, 17), [(1500, 500, 820, CYAN, 0.11), (240, 300, 650, LIME, 0.06), (900, 1050, 760, BLUE, 0.07)]).copy()
    d = ImageDraw.Draw(base)
    pill(base, 258, 132, '02 · 板子说话，它听得见', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48))
    d = ImageDraw.Draw(base)
    yh = 176 + (1 - p) * 40
    d.text((96, yh), '串口 · 示波器 · 内存 · RTT', font=font(F_BOLD, 72), fill=CREAM)
    # oscilloscope card (left)
    po = eo(seg(t, 0.22, 0.66))
    if po > 0:
        ox, oy, ow, oh = 96, 292 + (1 - po) * 60, 1050, 420
        card(base, ox, oy, ow, oh, 26, (9, 15, 21), outline=LINE, shadow=True, shadow_alpha=150)
        d = ImageDraw.Draw(base)
        d.text((ox + 26, oy + 16), '示波器', font=font(F_BOLD, 31), fill=CREAM)
        pill(base, ox + 170, oy + 36, 'CH1 / CH2', font(F_MONO, 19), (255, 255, 255, 16), (190, 196, 214), padx=12, pady=5)
        pill(base, ox + ow - 82, oy + 36, '● RUN', font(F_MONO, 19), (72, 214, 120, 34), GREEN, padx=13, pady=5)
        # grid
        gx0, gy0, gx1, gy1 = ox + 24, oy + 76, ox + ow - 24, oy + oh - 86
        d.rectangle((gx0, gy0, gx1, gy1), outline=(46, 56, 66), width=1)
        for k in range(1, 10):
            xx = gx0 + (gx1 - gx0) * k / 10
            d.line((xx, gy0, xx, gy1), fill=(32, 42, 52), width=1)
        for k in range(1, 4):
            yy = gy0 + (gy1 - gy0) * k / 4
            d.line((gx0, yy, gx1, yy), fill=(32, 42, 52), width=1)
        midy = (gy0 + gy1) / 2
        # animated waveforms on overlay layer for glow
        wave_layer = Image.new('RGBA', (W, H), (0, 0, 0, 0)); wd = ImageDraw.Draw(wave_layer)
        pts1, pts2 = [], []
        for x in range(gx0 + 2, gx1 - 1, 4):
            u = (x - gx0) / (gx1 - gx0)
            y1 = midy - math.sin(u * math.pi * 8 + t * 5.0) * 62 - math.sin(u * math.pi * 18 + t * 9) * 12
            y2 = midy + math.sin(u * math.pi * 5 - t * 3.0) * 42 + math.sin(u * math.pi * 13 + t * 6) * 8 - 40
            pts1.append((x, y1)); pts2.append((x, y2))
        wd.line(pts2, fill=(94, 234, 212, 105), width=10, joint='curve')
        wd.line(pts2, fill=(94, 234, 212, 255), width=4, joint='curve')
        wd.line(pts1, fill=(214, 255, 75, 95), width=12, joint='curve')
        wd.line(pts1, fill=(214, 255, 75, 255), width=5, joint='curve')
        sx = gx0 + ((t * 0.55) % 1.0) * (gx1 - gx0)
        wd.line((sx, gy0 + 2, sx, gy1 - 2), fill=(214, 255, 75, 60), width=3)
        base.alpha_composite(wave_layer)
        d = ImageDraw.Draw(base)
        d.text((ox + 28, oy + oh - 60), 'CH1 3.31 V', font=font(F_MONO, 29), fill=LIME)
        d.text((ox + 280, oy + oh - 60), 'CH2 1.67 V', font=font(F_MONO, 29), fill=CYAN)
        d.text((ox + ow - 28, oy + oh - 60), 'F 50.0 Hz', font=font(F_MONO, 27), fill=(190, 196, 214), anchor='ra')
    # serial card (bottom-left)
    ps = eo(seg(t, 0.32, 0.76))
    if ps > 0:
        y = 740 + (1 - ps) * 50
        card(base, 96, y, 1050, 166, 24, CARD2, outline=LINE, shadow=False)
        d = ImageDraw.Draw(base)
        d.text((124, y + 16), '串口终端', font=font(F_BOLD, 22), fill=(140, 150, 170))
        d.text((232, y + 17), '·  115200 8N1', font=font(F_MONO, 22), fill=(130, 140, 160))
        nshow = min(2, 1 + int(max(0, t - 0.8) * 2.2))
        if nshow >= 1:
            d.text((124, y + 62), '[RX] 0x55 AA 01 0C 00 7A', font=font(F_MONO, 24), fill=LIME)
            check_icon(d, 514, y + 76, 11, bg=GREEN, fg=INK)
            d.text((534, y + 62), '校验通过', font=font(F_BOLD, 22), fill=GREEN)
        if nshow >= 2:
            d.text((124, y + 108), '[TX] 0xAA 55 02 01 01 3F', font=font(F_MONO, 24), fill=CYAN)
            d.text((508, y + 108), '→ 电机使能', font=font(F_BOLD, 22), fill=CYAN)
        if nshow == 2 and int(t * 3) % 2 == 0:
            d.rectangle((1080, y + 106, 1092, y + 132), fill=LIME)
    # memory card (right top)
    pm = eo(seg(t, 2.1, 2.55))
    if pm > 0:
        y = 292 + (1 - pm) * 50
        card(base, 1180, y, 644, 286, 24, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((1210, y + 20), '内存 HEX', font=font(F_BOLD, 33), fill=CREAM)
        d.text((1210, y + 72), '0x20000000', font=font(F_MONO, 22), fill=(140, 148, 168))
        hexs = ['A5 5A 00 3F', 'F0 12 80 FF', '00 00 7A 3C']
        for i, hx in enumerate(hexs):
            d.text((1216, y + 110 + i * 40), hx, font=font(F_MONO, 27), fill=LIME if i == 1 else (190, 196, 214))
        blend_round(base, (1464, y + 116, 1794, y + 152), 8, (214, 255, 75, 30))
    # RTT card (right bottom)
    pr = eo(seg(t, 2.45, 2.9))
    if pr > 0:
        y = 606 + (1 - pr) * 50
        card(base, 1180, y, 644, 300, 24, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((1210, y + 20), 'RTT 日志', font=font(F_BOLD, 33), fill=CREAM)
        d.text((1212, y + 84), 'SYS: tick = 1000 ms', font=font(F_MONO, 25), fill=CYAN)
        d.text((1212, y + 132), 'ADC: raw = 2048', font=font(F_MONO, 25), fill=(190, 196, 214))
        d.text((1212, y + 180), 'CAN: rx = 0x7A', font=font(F_MONO, 25), fill=LIME)
        check_icon(d, 1438, y + 194, 12, bg=GREEN, fg=INK)
        d.text((1462, y + 180), '帧校验 OK', font=font(F_BOLD, 22), fill=LIME)
    return base

# ---------------- Scene 6: Build / Flash ----------------
def scene6(t, idx):
    base = make_bg('s6', (11, 10, 14), [(1550, 340, 780, CORAL, 0.09), (260, 820, 780, LIME, 0.07), (960, 1050, 700, BLUE, 0.05)]).copy()
    d = ImageDraw.Draw(base)
    pill(base, 248, 132, '03 · 从源码到板子', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48))
    d = ImageDraw.Draw(base)
    d.text((96, 176 + (1 - p) * 40), '识别 → 构建 → 烧录', font=font(F_BOLD, 76), fill=CREAM)
    x1, x2, x3, cw, ch = 96, 684, 1272, 552, 580
    # arrows between columns
    d = ImageDraw.Draw(base)
    d.text((666, 590), '→', font=font(F_BOLD, 42), fill=LIME, anchor='mm')
    d.text((1254, 590), '→', font=font(F_BOLD, 42), fill=LIME, anchor='mm')
    # card 1: detect
    p1 = eo(seg(t, 0.2, 0.62))
    if p1 > 0:
        y = 300 + (1 - p1) * 60
        card(base, x1, y, cw, ch, 26, CARD, outline=LINE)
        blend_round(base, (x1 + 28, y + 28, x1 + 124, y + 124), 22, (108, 140, 255, 34), (108, 140, 255, 110), 2)
        d = ImageDraw.Draw(base)
        draw_chip_icon(d, x1 + 76, y + 76, 66, BLUE)
        d.text((x1 + 28, y + 152), '识别工程', font=font(F_BOLD, 42), fill=CREAM)
        d.text((x1 + 30, y + 214), 'STM32F407 · CMake', font=font(F_MONO, 27), fill=BLUE)
        pill(base, x1 + cw - 86, y + 172, '● 已识别', font(F_BOLD, 22), (72, 214, 120, 28), GREEN, padx=15, pady=8, outline=(72, 214, 120, 80))
        px = x1 + 28
        for lab in ['CMakeLists.txt', 'Keil', 'Flash 512KB']:
            ff = font(F_MONO, 19)
            pw2 = d.textlength(lab, font=ff) + 28
            pill(base, px + pw2 / 2, y + 302, lab, ff, (255, 255, 255, 16), (205, 210, 224), padx=14, pady=7)
            px += pw2 + 12
        d = ImageDraw.Draw(base)
        d.line((x1 + 28, y + 344, x1 + cw - 28, y + 344), fill=(46, 52, 68), width=1)
        feats = ['自动识别芯片与构建系统', '列出可编译目标与产物', '烧录前确认，不盲操作']
        for i, ft in enumerate(feats):
            check_icon(d, x1 + 40, y + 388 + i * 52, 12, bg=(72, 214, 120), fg=INK)
            d.text((x1 + 64, y + 374 + i * 52), ft, font=font(F_REG, 25), fill=(208, 212, 224))
    # card 2: build
    p2 = eo(seg(t, 0.78, 1.2))
    if p2 > 0:
        y = 300 + (1 - p2) * 60
        card(base, x2, y, cw, ch, 26, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((x2 + 28, y + 24), '构建', font=font(F_BOLD, 42), fill=CREAM)
        d.text((x2 + 128, y + 38), 'build_project', font=font(F_MONO, 22), fill=(140, 148, 168))
        lines = ['[1/3] CC  src/main.c', '[2/3] CC  src/can.c', '[3/3] LD  firmware.elf']
        for i, ln in enumerate(lines):
            yy = y + 108 + i * 48
            done = t > 1.28 + i * 0.34
            d.text((x2 + 28, yy), ln, font=font(F_MONO, 24), fill=(190, 196, 214) if done else (100, 106, 124))
            if done:
                check_icon(d, x2 + cw - 54, yy + 14, 13, bg=GREEN, fg=INK)
        prog = eio(seg(t, 1.3, 2.1))
        d.rounded_rectangle((x2 + 28, y + 280, x2 + cw - 28, y + 300), 10, fill=(36, 40, 52))
        if prog > 0:
            d.rounded_rectangle((x2 + 28, y + 280, x2 + 28 + (cw - 56) * prog, y + 300), 10, fill=LIME)
        d.text((x2 + 28, y + 316), f'{int(prog * 100):3d}%', font=font(F_MONO, 23), fill=LIME)
        if prog >= 1:
            pill(base, x2 + cw - 170, y + 328, '0 error · 0 warning', font(F_BOLD, 21), (72, 214, 120, 34), GREEN, padx=16, pady=9, outline=(72, 214, 120, 80))
            d = ImageDraw.Draw(base)
            d.line((x2 + 28, y + 390, x2 + cw - 28, y + 390), fill=(46, 52, 68), width=1)
            d.text((x2 + 28, y + 414), '构建通过 · 产物 firmware.elf', font=font(F_BOLD, 24), fill=CREAM)
            d.text((x2 + 28, y + 462), '0 error · 0 warning · 可进入烧录', font=font(F_BOLD, 22), fill=GREEN)
    # card 3: flash
    p3 = eo(seg(t, 2.1, 2.52))
    if p3 > 0:
        y = 300 + (1 - p3) * 60
        card(base, x3, y, cw, ch, 26, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((x3 + 28, y + 24), '烧录', font=font(F_BOLD, 42), fill=CREAM)
        d.text((x3 + 128, y + 38), 'flash_firmware', font=font(F_MONO, 22), fill=(140, 148, 168))
        # confirmation dialog
        dx, dy, dw, dh = x3 + 24, y + 92, cw - 48, 232
        card(base, dx, dy, dw, dh, 18, (32, 24, 22), outline=(180, 86, 68), width=2, shadow=True, shadow_alpha=100)
        d = ImageDraw.Draw(base)
        tx, ty = dx + 30, dy + 38
        d.polygon([(tx, ty + 20), (tx + 13, ty - 2), (tx + 26, ty + 20)], fill=CORAL)
        d.text((tx + 13, ty + 15), '!', font=font(F_BOLD, 18), fill=INK, anchor='mm')
        d.text((dx + 70, dy + 20), '高风险操作需确认', font=font(F_BOLD, 27), fill=CORAL)
        d.text((dx + 28, dy + 70), '将固件写入目标芯片', font=font(F_REG, 23), fill=(220, 218, 224))
        d.text((dx + 28, dy + 106), 'STM32F407 · 512KB', font=font(F_MONO, 20), fill=(170, 170, 180))
        clicked = t > 2.85
        pill(base, dx + 112, dy + 184, '取消', font(F_BOLD, 24), (255, 255, 255, 18), (200, 200, 210), padx=34, pady=9, outline=(255, 255, 255, 30))
        pill(base, dx + dw - 130, dy + 184, '确认烧录', font(F_BOLD, 24), LIME if clicked else (255, 107, 74, 60), INK if clicked else CREAM, padx=34, pady=9)
        if 2.65 < t < 3.25:
            d = ImageDraw.Draw(base)
            cxp, cyp = dx + dw - 128, dy + 190
            d.polygon([(cxp, cyp), (cxp + 20, cyp + 20), (cxp + 12, cyp + 21), (cxp + 17, cyp + 36), (cxp + 9, cyp + 38), (cxp + 4, cyp + 24), (cxp, cyp + 31)], fill=WHITE, outline=INK)
        if t > 2.95:
            pf = eio(seg(t, 2.95, 3.75))
            d = ImageDraw.Draw(base)
            d.rounded_rectangle((x3 + 28, y + 366, x3 + cw - 28, y + 386), 10, fill=(36, 40, 52))
            if pf > 0:
                d.rounded_rectangle((x3 + 28, y + 366, x3 + 28 + (cw - 56) * pf, y + 386), 10, fill=LIME)
            d.text((x3 + 28, y + 402), f'Write {int(pf * 100):3d}%  ·  Verify {"OK" if pf >= 1 else "..."}', font=font(F_MONO, 22), fill=LIME if pf >= 1 else (170, 176, 194))
            if pf >= 1:
                check_icon(d, x3 + cw - 166, y + 404, 15)
                d.text((x3 + cw - 144, y + 404), '校验通过', font=font(F_BOLD, 22), fill=GREEN, anchor='lm')
                d.text((x3 + 28, y + 456), '写前已自动备份，可一键恢复', font=font(F_REG, 22), fill=(150, 156, 175))
    return base

# ---------------- Scene 7: Agent / GitHub ----------------
def scene7(t, idx):
    base = make_bg('s7', (11, 9, 16), [(1500, 360, 820, PURPLE, 0.12), (260, 820, 780, BLUE, 0.09), (960, 1040, 700, LIME, 0.04)]).copy()
    d = ImageDraw.Draw(base)
    pill(base, 254, 132, '04 · 不止会写代码', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48))
    d = ImageDraw.Draw(base)
    yh = 176 + (1 - p) * 40
    fH = font(F_BOLD, 72)
    d.text((96, yh), '有记忆 · 会分工 ', font=fH, fill=CREAM)
    d.text((96 + d.textlength('有记忆 · 会分工 ', font=fH), yh), '连着 GitHub', font=fH, fill=LIME)
    # card A: memory
    pa = eo(seg(t, 0.22, 0.64))
    if pa > 0:
        y = 290 + (1 - pa) * 50
        card(base, 96, y, 510, 280, 24, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.ellipse((124, y + 24, 184, y + 84), fill=(46, 36, 68), outline=PURPLE, width=2)
        d.text((154, y + 53), 'M', font=font(F_ENG, 30), fill=PURPLE, anchor='mm')
        d.text((124, y + 102), '长期记忆', font=font(F_BOLD, 38), fill=CREAM)
        d.text((124, y + 164), '● 用户偏好', font=font(F_BOLD, 25), fill=(220, 216, 236))
        d.text((280, y + 164), '● 工程事实', font=font(F_BOLD, 25), fill=(220, 216, 236))
        d.text((124, y + 214), '跨会话保留 · 不用反复说', font=font(F_REG, 22), fill=(150, 156, 175))
    # card B: subagents / skills / mcp
    pb = eo(seg(t, 0.62, 1.04))
    if pb > 0:
        y = 290 + (1 - pb) * 50
        card(base, 636, y, 640, 280, 24, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((664, y + 24), '子代理 · Skills · MCP', font=font(F_BOLD, 32), fill=CREAM)
        rows = [('只读子代理', BLUE), ('技能 / Hooks', LIME), ('MCP 工具', CORAL)]
        for i, (lab, col) in enumerate(rows):
            yy = y + 82 + i * 54
            blend_round(base, (664, yy, 1248, yy + 44), 12, (255, 255, 255, 14), (255, 255, 255, 28), 1)
            d = ImageDraw.Draw(base)
            d.ellipse((682, yy + 16, 696, yy + 30), fill=col)
            d.text((714, yy + 8), lab, font=font(F_BOLD, 24), fill=(225, 228, 238))
    # card C: rust engine
    pc = eo(seg(t, 1.02, 1.44))
    if pc > 0:
        y = 290 + (1 - pc) * 50
        card(base, 1306, y, 518, 280, 24, CARD, outline=LINE)
        d = ImageDraw.Draw(base)
        d.text((1334, y + 26), 'Rust 原生引擎', font=font(F_BOLD, 36), fill=LIME)
        pill(base, 1742, y + 46, '更快定位', font(F_BOLD, 21), (214, 255, 75, 28), LIME, padx=15, pady=7, outline=(214, 255, 75, 70))
        d = ImageDraw.Draw(base)
        d.text((1334, y + 94), '并行搜索 · 代码地图', font=font(F_BOLD, 27), fill=CREAM)
        d.text((1334, y + 146), 'ea-engine · search + repo-map', font=font(F_MONO, 21), fill=(150, 156, 175))
        d.line((1334, y + 192, 1796, y + 192), fill=(46, 52, 68), width=1)
        d.text((1334, y + 212), '并行检索 + 代码地图，定位更快', font=font(F_REG, 22), fill=(170, 176, 194))
    # card D: GitHub device flow
    pd = eo(seg(t, 1.55, 2.0))
    if pd > 0:
        y = 600 + (1 - pd) * 50
        card(base, 96, y, 1728, 290, 26, CREAM, shadow=True, shadow_alpha=130)
        d = ImageDraw.Draw(base)
        d.text((132, y + 24), 'GitHub 登录', font=font(F_BOLD, 38), fill=INK)
        d.text((134, y + 78), '设备验证码 · 无需配置 OAuth App', font=font(F_BOLD, 25), fill=(60, 62, 72))
        d.rounded_rectangle((132, y + 130, 552, y + 242), 18, fill=INK)
        d.text((342, y + 186), 'ABCD-1234', font=font(F_MONO, 56), fill=LIME, anchor='mm')
        if int(t * 3) % 2 == 0:
            d.rectangle((506, y + 160, 518, y + 214), fill=LIME)
        d.text((604, y + 30), 'github.com/login/device', font=font(F_MONO, 26), fill=(70, 72, 82))
        ops = ['克隆仓库', '推送 / 拉取', '分支 / worktree']
        px = 604
        for lab in ops:
            ff = font(F_BOLD, 23)
            ww = d.textlength(lab, font=ff) + 40
            pill(base, px + ww / 2, y + 108, lab, ff, (16, 17, 22, 232), CREAM, padx=20, pady=10)
            px += ww + 14
        d = ImageDraw.Draw(base)
        d.text((604, y + 166), '登录一次，仓库管理、提交署名、远程同步全部打通', font=font(F_REG, 24), fill=(70, 72, 82))
        d.text((604, y + 212), 'Device Flow 默认登录 · Token 只存本机', font=font(F_REG, 22), fill=(120, 122, 132))
        check_icon(d, 1778, y + 228, 21, bg=(36, 160, 80), fg=WHITE)
    return base

# ---------------- Scene 8: Open Source ----------------
def scene8(t, idx):
    base = make_bg('s8', (214, 255, 75), [(240, 220, 700, (255, 255, 255), 0.22), (1700, 900, 800, (120, 180, 0), 0.15)], grid=True, grid_rgba=(16, 17, 22, 14), step=72).copy()
    # subtle diagonal lines (blended overlay, not opaque strokes)
    deco = Image.new('RGBA', (W, H), (0, 0, 0, 0)); dd = ImageDraw.Draw(deco)
    for k in range(-2, 12):
        dd.line((k * 190, 0, k * 190 + 460, 460), fill=(16, 17, 22, 18), width=16)
    base.alpha_composite(deco)
    d = ImageDraw.Draw(base)
    pill(base, 250, 132, '05 · 开放与可控', font(F_BOLD, 25), INK, LIME, padx=24, pady=11)
    p = eo(seg(t, 0.1, 0.55))
    d = ImageDraw.Draw(base)
    yh = 220 + (1 - p) * 50
    d.text((96, yh), 'MIT 开源', font=font(F_BOLD, 150), fill=INK)
    d.text((100, yh + 188), '插件可扩展', font=font(F_BOLD, 100), fill=INK)
    d.rounded_rectangle((100, yh + 316, 620, yh + 332), 8, fill=CORAL)
    # tagline + icon + version sticker on the left
    p_t = eo(seg(t, 2.3, 2.7))
    if p_t > 0:
        d = ImageDraw.Draw(base)
        d.text((100, 588 + (1 - p_t) * 30), '把嵌入式开发，装进一个窗口。', font=font(F_BOLD, 34), fill=INK)
        paste_icon(base, 188, 744, 132, shadow=True)
        st = sticker('v0.1.0-beta.1 · Windows x64', F_MONO, 26, LIME, INK, padx=24, pady=13, r=16, angle=-2)
        paste_center(base, st, 540, 748, alpha=min(1.0, p_t))
    # three cards on the right
    cards = [
        ('MIT License', '永久免费 · 可商用 · 可二开', 'MIT', 0.9, 180),
        ('模型 Key 只存本地', '系统安全存储加密 · 无遥测上传', 'KEY', 1.4, 410),
        ('本地插件系统', '自定义插件 · 壁纸主题 · 玻璃 UI', 'PLUG', 1.9, 640),
    ]
    for title, sub, badge, ts, y in cards:
        pr = eo(seg(t, ts, ts + 0.4))
        if pr <= 0: continue
        yy = y + (1 - pr) * 50
        card(base, 880, yy, 944, 190, 24, INK, shadow=True, shadow_alpha=90)
        blend_round(base, (906, yy + 36, 1046, yy + 156), 20, (214, 255, 75, 34), (214, 255, 75, 120), 2)
        d = ImageDraw.Draw(base)
        d.text((976, yy + 96), badge, font=font(F_MONO, 28 if len(badge) < 5 else 23), fill=LIME, anchor='mm')
        d.text((1076, yy + 34), title, font=font(F_BOLD, 40), fill=CREAM)
        d.text((1078, yy + 102), sub, font=font(F_BOLD, 25), fill=(170, 176, 194))
        check_icon(d, 1768, yy + 95, 21, bg=LIME, fg=INK)
    return base

# ---------------- Scene 9: CTA ----------------
def scene9(t, idx):
    base = make_bg('s9', (9, 10, 15), [(960, 260, 820, LIME, 0.10), (260, 880, 780, BLUE, 0.11), (1600, 700, 740, PURPLE, 0.07)]).copy()
    d = ImageDraw.Draw(base)
    pill(base, 262, 132, '现在，去试试', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    pi = eob(seg(t, 0.16, 0.58))
    if pi > 0:
        paste_icon(base, 960, 240, int(172 * (0.6 + 0.4 * pi)))
    d = ImageDraw.Draw(base)
    for k in range(11):
        ang = math.pi + k * math.pi / 10 + math.sin(t * 0.6) * 0.05
        x = 960 + math.cos(ang) * 176; y = 240 + math.sin(ang) * 176
        d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(120, 120, 116))
    pb = eo(seg(t, 0.5, 0.9))
    if pb > 0:
        d = ImageDraw.Draw(base)
        d.text((960, 400), 'KittyBro', font=font(F_ENG, 118), fill=WHITE, anchor='mm')
        d.text((960, 496), '小猫工程师', font=font(F_BOLD, 56), fill=LIME, anchor='mm')
    # URL card
    pu = eo(seg(t, 0.95, 1.4))
    if pu > 0:
        y = 552 + (1 - pu) * 60
        card(base, 440, y, 1040, 132, 28, CREAM, shadow=True, shadow_alpha=140)
        d = ImageDraw.Draw(base)
        d.text((474, y + 18), 'GITHUB 仓库', font=font(F_BOLD, 22), fill=(92, 94, 106))
        d.text((474, y + 58), 'github.com/youyucat/KittyBro', font=font(F_MONO, 42), fill=INK)
        d.ellipse((1392, y + 34, 1456, y + 98), fill=INK)
        d.text((1424, y + 64), '→', font=font(F_BOLD, 38), fill=LIME, anchor='mm')
    # release pill
    prel = eo(seg(t, 1.35, 1.75))
    if prel > 0:
        pill(base, 960, 728, 'Release v0.1.0-beta.1 · Windows x64 · MIT', font(F_MONO, 25), (255, 255, 255, 20), CREAM, padx=24, pady=12, outline=(255, 255, 255, 36))
    # CTA buttons
    pcta = eo(seg(t, 1.8, 2.2))
    if pcta > 0:
        f = font(F_BOLD, 29); cy = 796
        pill(base, 760, cy, '★ Star', f, LIME, INK, padx=30, pady=14, shadow=False)
        pill(base, 960, cy, '报 Issue', f, (255, 255, 255, 18), CREAM, padx=30, pady=14, outline=(255, 255, 255, 36))
        pill(base, 1160, cy, '提 PR', f, (255, 255, 255, 18), CREAM, padx=30, pady=14, outline=(255, 255, 255, 36))
        d = ImageDraw.Draw(base)
        d.text((960, 858), 'Beta 测试中 · 欢迎反馈与贡献', font=font(F_BOLD, 26), fill=(165, 170, 188), anchor='mm')
    return base

SCENES = [scene1, scene2, scene3, scene4, scene5, scene6, scene7, scene8, scene9]
LIGHT = [False, True, False, False, False, False, False, True, False]

def render_frame(t):
    idx = 0
    for i in range(len(SCENE_BOUNDS) - 1):
        if SCENE_BOUNDS[i] <= t < SCENE_BOUNDS[i + 1]:
            idx = i; break
    else:
        idx = len(SCENES) - 1
    start = SCENE_BOUNDS[idx]; end = SCENE_BOUNDS[idx + 1]
    local = t - start
    base = SCENES[idx](local, idx)
    draw_topbar(base, idx, LIGHT[idx])
    draw_progress(base, idx, local, end - start, LIGHT[idx])
    draw_caption(base, CAPTIONS[idx], local)
    # beat flash at scene cut
    if idx > 0 and local < 0.11:
        a = int(70 * (1 - local / 0.11))
        fl = Image.new('RGBA', (W, H), (255, 255, 255, a))
        base.alpha_composite(fl)
    # global fade in / out
    if t < 0.22:
        a = int(255 * (1 - t / 0.22))
        base.alpha_composite(Image.new('RGBA', (W, H), (0, 0, 0, a)))
    if t > DUR - 0.95:
        a = int(255 * cl((t - (DUR - 0.95)) / 0.95))
        base.alpha_composite(Image.new('RGBA', (W, H), (0, 0, 0, a)))
    return base.convert('RGB')

def render_preview(times=None):
    outdir = os.path.join(ROOT, '_preview')
    os.makedirs(outdir, exist_ok=True)
    if times is None:
        times = [0.7, 2.6, 3.8, 5.2, 7.1, 8.9, 11.8, 14.7, 16.9, 20.4, 22.8, 25.8, 28.2, 30.8, 33.2, 36.2, 38.2, 41.3, 42.9]
    imgs = []
    for t in times:
        im = render_frame(t)
        p = os.path.join(outdir, f'frame_{t:05.2f}.png')
        im.save(p)
        imgs.append((t, im))
    cols = 4; thw, thh = 480, 270; lab = 26
    rows = (len(imgs) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * thw, rows * (thh + lab)), (20, 20, 20))
    for i, (t, im) in enumerate(imgs):
        thumb = im.resize((thw - 8, thh - 6), Image.LANCZOS)
        sheet.paste(thumb, ((i % cols) * thw + 4, (i // cols) * (thh + lab) + lab))
        ImageDraw.Draw(sheet).text(((i % cols) * thw + 8, (i // cols) * (thh + lab) + 5), f'{t:.2f}s', fill=(220, 220, 220))
    sp = os.path.join(outdir, 'contact_sheet.jpg')
    sheet.save(sp, quality=88)
    print('preview saved', sp)

def encode_video(out_mp4, duration, with_audio=True):
    import imageio_ffmpeg
    tmp_video = os.path.join(ROOT, '_tmp_video.mp4')
    frames = int(round(duration * FPS))
    writer = imageio_ffmpeg.write_frames(
        tmp_video, size=(W, H), fps=FPS, codec='libx264', pix_fmt_in='rgb24', pix_fmt_out='yuv420p',
        quality=8, macro_block_size=1,
        output_params=['-movflags', '+faststart', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-level', '4.1']
    )
    writer.send(None)
    for i in range(frames):
        t = i / FPS
        im = render_frame(t)
        writer.send(np.asarray(im, dtype=np.uint8))
        if i % 60 == 0:
            print(f'  render {i}/{frames} ({t:.1f}s)', flush=True)
    writer.close()
    print('silent video done', tmp_video)
    if not with_audio:
        shutil.move(tmp_video, out_mp4)
        print('saved', out_mp4)
        return
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    af = f'afade=t=in:st=0:d=0.35,afade=t=out:st={max(0, duration - 1.2):.2f}:d=1.2,volume=0.88'
    cmd = [ff, '-y', '-i', tmp_video, '-ss', str(BGM_START), '-t', f'{duration:.2f}', '-i', BGM,
           '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100',
           '-af', af, '-t', f'{duration:.2f}', '-movflags', '+faststart', out_mp4]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='ignore')
    print('mux rc', r.returncode, (r.stderr or '')[-400:])
    if r.returncode != 0:
        raise RuntimeError('ffmpeg mux failed')
    os.remove(tmp_video)
    print('saved', out_mp4)

if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else 'preview'
    if mode == 'preview':
        render_preview()
    elif mode == 'hook':
        encode_video(os.path.join(ROOT, 'KittyBro-promo-hook-10s.mp4'), 10.0, with_audio=True)
    elif mode == 'full':
        encode_video(os.path.join(ROOT, 'KittyBro-v0.1.0-beta.1-promo-16x9.mp4'), DUR, with_audio=True)
    else:
        print('unknown mode', mode)
