"""
Vibe知识大赏 · 嵌入式 GPIO 科普片渲染器
16:9 / 1920x1080 / 30fps / 85.12s（160 拍，12 幕）
用法:
  python render_promo.py preview    # 关键帧 + contact sheet
  python render_promo.py hook       # 先出开头 10 秒
  python render_promo.py full       # 整条 + vibe小曲
"""
import os, sys, math, re, subprocess, shutil
from functools import lru_cache
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.abspath(__file__))
_BGM_CANDS = [
    os.path.join(os.path.dirname(os.path.dirname(ROOT)), 'vibe-knowledge-awards', 'assets', 'vibe小曲.mp3'),
    os.path.join(ROOT, 'assets', 'vibe小曲.mp3'),
]
BGM = os.environ.get('VIBE_BGM') or next((p for p in _BGM_CANDS if os.path.exists(p)), _BGM_CANDS[0])
BGM_START = 98.228
W, H, FPS, DUR = 1920, 1080, 30, 85.12

F_BOLD = r'C:\Windows\Fonts\msyhbd.ttc'
F_REG = r'C:\Windows\Fonts\msyh.ttc'
F_MONO = r'C:\Windows\Fonts\consolab.ttf'
F_ENG = r'C:\Windows\Fonts\seguibl.ttf'

CREAM = (246, 241, 231)
LIME = (214, 255, 75)
BLUE = (108, 140, 255)
CYAN = (94, 234, 212)
CORAL = (255, 107, 74)
PURPLE = (179, 136, 255)
GREEN = (72, 214, 120)
WHITE = (250, 250, 252)
INK = (16, 17, 22)
MUTED = (140, 146, 164)
CARD = (21, 23, 32)
LINE = (58, 64, 82)
RAIL = (208, 214, 226)

BEAT = 0.532
BEATS = [10, 15, 15, 16, 16, 10, 12, 18, 16, 12, 12, 8]
SCENE_BOUNDS = [round(sum(BEATS[:i]) * BEAT, 3) for i in range(len(BEATS) + 1)]
SCENE_BOUNDS[-1] = DUR

CAPTIONS = [
    [(0.15, 5.32, '一个引脚，为什么既能点亮 LED，又能读懂按键？')],
    [(0.15, 4.10, '很多人点亮了 LED，就以为学会了 GPIO。'),
     (4.10, 7.98, '但模式、时钟、上下拉和输出结构，才是它真正的脾气。')],
    [(0.15, 3.90, 'GPIO = General Purpose Input / Output，通用输入输出。'),
     (3.90, 7.98, '软件写 1 位，引脚就变；外部电平变，软件也能读。')],
    [(0.15, 2.85, '输入最怕悬空：电平像天线，随机跳 0 和 1。'),
     (2.85, 5.40, '上拉默认 1；按键接地，按下读 0。'),
     (5.40, 7.98, '下拉默认 0；按键接 VCC，按下读 1。')],
    [(0.15, 4.15, '推挽：上下两个管子轮流导通，高低电平都能主动输出。'),
     (4.15, 8.512, '开漏：只能主动拉低；高电平，得靠外部上拉电阻。')],
    [(0.15, 5.32, '多个开漏接在同一根上拉线上：谁拉低，总线就低——这就是 I²C 的线与。')],
    [(0.15, 3.30, '复用：把引脚交给 UART、SPI、PWM。'),
     (3.30, 6.384, '模拟：关闭数字输入缓冲，让 ADC 直接读连续电压。')],
    [(0.15, 1.90, '先开时钟，否则写了也不生效。'),
     (1.90, 4.20, '再选模式：MODER 两位管一个引脚。'),
     (4.20, 6.80, 'OTYPER 定推挽或开漏，PUPDR 定上下拉。'),
     (6.80, 9.576, '输出用 BSRR：低 16 位置高，高 16 位清低。')],
    [(0.15, 2.85, '按键接 GND + 内部上拉：松开 1，按下 0。'),
     (2.85, 5.75, '机械按键会抖动几到十几毫秒，直接读易误触发。'),
     (5.75, 8.512, '消抖 10–20 ms 再确认，再用 BSRR 原子翻转。')],
    [(0.15, 6.384, '悬空、忘开时钟、电压不匹配、电流超限——四个坑，先查再做。')],
    [(0.15, 6.384, '先定方向，再定默认电平，最后问高电平谁来拉——GPIO 就通了。')],
    [(0.15, 4.256, '下次点亮 LED 前，先问自己：它现在是输入、输出，还是复用？')],
]

# ---------------- easing & text ----------------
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

@lru_cache(maxsize=None)
def font(path, size):
    return ImageFont.truetype(path, size)

def tw(d, text, f): return d.textlength(text, font=f)

def wrap_cjk(text, f, maxw, d, max_lines=2):
    toks = re.findall(r'[A-Za-z0-9_./:@+\-]+|\s+|.', text, re.S)
    lines, cur = [], ''
    for tk in toks:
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
            cost = abs(wa - wb) + 100 * (max(0, wa - maxw) + max(0, wb - maxw))
            if best_cost is None or cost < best_cost:
                best_cost = cost; best = [a, b]
        if best: lines = best
    return lines

# ---------------- background / sprites ----------------
_BG_CACHE = {}
def make_bg(key, tint, glows, grid=True, grid_rgba=(255, 255, 255, 14), step=72):
    if key in _BG_CACHE: return _BG_CACHE[key]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    arr = np.zeros((H, W, 3), np.float32) + np.array(tint, np.float32)
    for (cx, cy, r, col, inten) in glows:
        dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        wgt = np.clip(1 - dist / r, 0, 1) ** 2 * inten
        arr += wgt[..., None] * np.array(col, np.float32)
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, 'RGB').convert('RGBA')
    if grid:
        layer = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
        for x in range(0, W + 1, step): d.line((x, 0, x, H), fill=grid_rgba, width=1)
        for y in range(0, H + 1, step): d.line((0, y, W, y), fill=grid_rgba, width=1)
        img = Image.alpha_composite(img, layer)
    _BG_CACHE[key] = img
    return img

@lru_cache(maxsize=256)
def shadow_sprite(w, h, r, blur=20, alpha=120):
    pad = blur * 3
    layer = Image.new('RGBA', (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.rounded_rectangle((pad, pad, pad + w, pad + h), r, fill=(0, 0, 0, alpha))
    return layer.filter(ImageFilter.GaussianBlur(blur))

def paste_shadow(base, x, y, w, h, r, blur=20, alpha=120, dy=14):
    sh = shadow_sprite(int(w), int(h), int(r), blur, alpha)
    pad = blur * 3
    base.alpha_composite(sh, (int(x - pad), int(y - pad + dy)))

@lru_cache(maxsize=64)
def glow_sprite(r, col):
    yy, xx = np.mgrid[-r:r, -r:r].astype(np.float32)
    dist = np.sqrt(xx * xx + yy * yy) / r
    a = np.clip(1 - dist, 0, 1) ** 2 * 135
    arr = np.zeros((2 * r, 2 * r, 4), np.uint8)
    arr[..., 0] = col[0]; arr[..., 1] = col[1]; arr[..., 2] = col[2]; arr[..., 3] = a.astype(np.uint8)
    return Image.fromarray(arr, 'RGBA')

def paste_glow(base, cx, cy, r, col):
    sp = glow_sprite(int(r), col)
    base.alpha_composite(sp, (int(cx - r), int(cy - r)))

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
    rr = min(r, int(h // 2))
    if isinstance(bg, tuple) and len(bg) == 4:
        blend_round(base, (x0, y0, x0 + w, y0 + h), rr, bg, outline, width)
    else:
        d.rounded_rectangle((int(x0), int(y0), int(x0 + w), int(y0 + h)), rr, fill=bg, outline=outline, width=width)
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
    w, h = int(tb[2] - tb[0] + padx * 2), int(tb[3] - tb[1] + pady * 2)
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, h - 1), r, fill=bg, outline=border, width=width)
    d.text((w / 2, h / 2 - 1), text, font=f, fill=fg, anchor='mm')
    if angle: img = img.rotate(angle, expand=True, resample=Image.BICUBIC)
    STICKERS[key] = img
    return img

def paste_center(base, sp, cx, cy, scale=1.0, alpha=1.0):
    im = sp
    if scale != 1.0:
        im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))), Image.LANCZOS)
    if alpha < 1.0:
        im = im.copy(); im.putalpha(im.getchannel('A').point(lambda v: int(v * alpha)))
    base.alpha_composite(im, (int(cx - im.width / 2), int(cy - im.height / 2)))

def check_icon(d, cx, cy, r, bg=GREEN, fg=INK):
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=bg)
    d.line((cx - r * 0.42, cy + r * 0.02, cx - r * 0.1, cy + r * 0.36, cx + r * 0.46, cy - r * 0.34), fill=fg, width=max(3, int(r * 0.22)), joint='curve')

def cross_stamp(d, cx, cy, r, col=CORAL):
    d.line((cx - r, cy - r, cx + r, cy + r), fill=col, width=max(6, int(r * 0.28)))
    d.line((cx + r, cy - r, cx - r, cy + r), fill=col, width=max(6, int(r * 0.28)))

# ---------------- circuit primitives ----------------
def wire(d, pts, col=CREAM, w=3):
    d.line(pts, fill=col, width=w, joint='curve')

def dot(d, x, y, col=CREAM, r=6):
    d.ellipse((x - r, y - r, x + r, y + r), fill=col)

def arrow(d, x0, y0, x1, y1, col=CREAM, w=3, head=11):
    d.line((x0, y0, x1, y1), fill=col, width=w)
    ang = math.atan2(y1 - y0, x1 - x0)
    p1 = (x1 - head * math.cos(ang - 0.42), y1 - head * math.sin(ang - 0.42))
    p2 = (x1 - head * math.cos(ang + 0.42), y1 - head * math.sin(ang + 0.42))
    d.polygon([(x1, y1), p1, p2], fill=col)

def gnd(d, x, y, col=(140, 146, 164)):
    d.line((x - 18, y, x + 18, y), fill=col, width=3)
    d.line((x - 11, y + 8, x + 11, y + 8), fill=col, width=3)
    d.line((x - 5, y + 16, x + 5, y + 16), fill=col, width=3)

def resistor_v(base, x, y0, y1, col=CREAM, lw=3, amp=11, n=6):
    d = ImageDraw.Draw(base)
    a = y0 + (y1 - y0) * 0.22; b = y0 + (y1 - y0) * 0.78
    d.line((x, y0, x, a), fill=col, width=lw)
    pts = [(x, a)]
    for i in range(n):
        pts.append((x + (amp if i % 2 == 0 else -amp), a + (b - a) * (i + 0.5) / n))
    pts.append((x, b))
    d.line(pts, fill=col, width=lw, joint='curve')
    d.line((x, b, x, y1), fill=col, width=lw)

def resistor_h(base, x0, x1, y, col=CREAM, lw=3, amp=11, n=6):
    d = ImageDraw.Draw(base)
    a = x0 + (x1 - x0) * 0.22; b = x0 + (x1 - x0) * 0.78
    d.line((x0, y, a, y), fill=col, width=lw)
    pts = [(a, y)]
    for i in range(n):
        pts.append((a + (b - a) * (i + 0.5) / n, y + (amp if i % 2 == 0 else -amp)))
    pts.append((b, y))
    d.line(pts, fill=col, width=lw, joint='curve')
    d.line((b, y, x1, y), fill=col, width=lw)

def switch_box(base, cx, cy, pressed, label='按键', col=BLUE, w=104, h=58):
    if pressed:
        blend_round(base, (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), 14, (col[0], col[1], col[2], 120), (col[0], col[1], col[2], 255), 3)
    else:
        card(base, cx - w / 2, cy - h / 2, w, h, 14, fill=(24, 28, 40), outline=(84, 92, 112), shadow=False)
    d = ImageDraw.Draw(base)
    d.text((cx, cy - 1), label, font=font(F_BOLD, 22), fill=WHITE if pressed else (200, 204, 218), anchor='mm')

def mos_block(base, cx, cy, w, h, label, on, col=LIME):
    if on:
        blend_round(base, (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), 14, (col[0], col[1], col[2], 56), (col[0], col[1], col[2], 235), 2)
    else:
        card(base, cx - w / 2, cy - h / 2, w, h, 14, fill=(24, 28, 40), outline=(70, 78, 96), shadow=False)
    d = ImageDraw.Draw(base)
    d.text((cx, cy - 1), label, font=font(F_BOLD, 22), fill=col if on else (160, 166, 184), anchor='mm')

def led_icon(base, cx, cy, on, col=LIME, r=28, label=None):
    if on:
        paste_glow(base, cx, cy, int(r * 2.8), col)
    d = ImageDraw.Draw(base)
    if on:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=col, outline=(255, 255, 255), width=3)
        for k in range(8):
            ang = k * math.pi / 4
            d.line((cx + math.cos(ang) * (r + 7), cy + math.sin(ang) * (r + 7), cx + math.cos(ang) * (r + 18), cy + math.sin(ang) * (r + 18)), fill=col, width=3)
    else:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(28, 32, 44), outline=(110, 118, 136), width=3)
        d.line((cx - r * 0.45, cy - r * 0.25, cx + r * 0.15, cy + r * 0.35), fill=(110, 118, 136), width=3)
    if label:
        d.text((cx, cy + r + 26), label, font=font(F_BOLD, 21), fill=(150, 156, 175) if not on else col, anchor='mm')

def path_point(pts, u):
    segs = []
    total = 0.0
    for i in range(len(pts) - 1):
        l = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
        segs.append(l); total += l
    target = cl(u) * total
    for i, l in enumerate(segs):
        if target <= l or i == len(segs) - 1:
            f = target / l if l > 0 else 0
            return (pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f)
        target -= l
    return pts[-1]

def moving_dots(base, pts, col, t, n=3, speed=190, r=5):
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
    lens = [0.0]
    for i in range(len(pts) - 1):
        lens.append(lens[-1] + math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]))
    total = lens[-1]
    if total <= 0: return
    for k in range(n):
        pos = ((t * speed + k * total / n) % total)
        for i in range(len(pts) - 1):
            if pos <= lens[i + 1] or i == len(pts) - 2:
                f = (pos - lens[i]) / max(1e-6, lens[i + 1] - lens[i])
                f = cl(f)
                x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f
                y = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f
                d.ellipse((x - r, y - r, x + r, y + r), fill=(col[0], col[1], col[2], 235))
                break
    base.alpha_composite(layer)

def small_wave(d, kind, x0, y0, x1, y1, col, t, w=3):
    cy = (y0 + y1) / 2; amp = (y1 - y0) / 2
    pts = []
    n = 80
    for i in range(n + 1):
        u = i / n; x = x0 + (x1 - x0) * u
        if kind == 'gpio':
            v = 1 if (int(u * 4 + t * 1.2) % 2 == 0) else 0
            y = cy + (amp if v else -amp) * 0.8
        elif kind == 'uart':
            pattern = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1]
            idx = int(u * len(pattern) + t * 2.0) % len(pattern)
            y = cy + (amp if pattern[idx] else -amp) * 0.8
        elif kind == 'pwm':
            ph = (u * 2 + t * 0.8) % 1.0
            y = cy + (amp if ph < 0.32 else -amp) * 0.8
        else:
            y = cy + math.sin(u * math.pi * 3 + t * 3.0) * amp * 0.9
        pts.append((x, y))
    d.line(pts, fill=col, width=w, joint='curve')

def vlogo(base, cx, cy, size, fill=LIME, fg=INK):
    x0, y0 = cx - size / 2, cy - size / 2
    d = ImageDraw.Draw(base)
    d.rounded_rectangle((x0, y0, x0 + size, y0 + size), int(size * 0.24), fill=fill)
    d.text((cx, cy - size * 0.04), 'V', font=font(F_ENG, int(size * 0.64)), fill=fg, anchor='mm')

# ---------------- global chrome ----------------
def draw_topbar(base, idx, n, light_bg):
    fg = INK if light_bg else WHITE
    sub = (86, 88, 98) if light_bg else (170, 174, 190)
    if light_bg:
        vlogo(base, 66, 58, 36, INK, LIME)
    else:
        vlogo(base, 66, 58, 36, LIME, INK)
    d = ImageDraw.Draw(base)
    d.text((96, 42), 'Vibe知识大赏', font=font(F_BOLD, 27), fill=fg)
    d.text((316, 48), '嵌入式 GPIO', font=font(F_REG, 20), fill=sub)
    fill = (0, 0, 0, 22) if light_bg else (255, 255, 255, 22)
    outline = (0, 0, 0, 38) if light_bg else (255, 255, 255, 40)
    blend_round(base, (W - 96 - 140, 38, W - 96, 78), 20, fill, outline, 1)
    d = ImageDraw.Draw(base)
    d.text((W - 96 - 70, 58), f'{idx + 1:02d} / {n:02d}', font=font(F_MONO, 21), fill=fg, anchor='mm')

def draw_progress(base, idx, local, dur, light_bg):
    y = 1048; h = 6; margin = 96; gap = 8; n = len(SCENE_BOUNDS) - 1
    segw = (W - margin * 2 - gap * (n - 1)) / n
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(layer)
    track = (0, 0, 0, 40) if light_bg else (255, 255, 255, 38)
    active = (16, 17, 22, 235) if light_bg else (214, 255, 75, 245)
    done = (16, 17, 22, 135) if light_bg else (246, 241, 231, 130)
    for i in range(n):
        x0 = margin + i * (segw + gap)
        d.rounded_rectangle((x0, y, x0 + segw, y + h), 3, fill=track)
        if i < idx: d.rounded_rectangle((x0, y, x0 + segw, y + h), 3, fill=done)
        if i == idx:
            p = cl(local / dur)
            d.rounded_rectangle((x0, y, x0 + max(5, segw * p), y + h), 3, fill=active)
    base.alpha_composite(layer)

def draw_caption(base, idx, local):
    active = None
    for (t0, t1, txt) in CAPTIONS[idx]:
        if t0 <= local < t1:
            active = (t0, t1, txt); break
    if not active: return
    t0, t1, text = active
    p = eo(seg(local, t0, t0 + 0.26))
    f = font(F_BOLD, 35)
    d = ImageDraw.Draw(base)
    lines = wrap_cjk(text, f, 1660, d, max_lines=2)
    lh = 46; pady = 18; padx = 34
    bw = max(d.textlength(l, font=f) for l in lines) + padx * 2
    bh = len(lines) * lh + pady * 2
    x0 = (W - bw) / 2
    y0 = 1006 - bh + (1 - p) * 26
    blend_round(base, (x0, y0, x0 + bw, y0 + bh), 24, (8, 9, 13, 196), (255, 255, 255, 28), 1)
    d = ImageDraw.Draw(base)
    for i, line in enumerate(lines):
        d.text((W / 2, y0 + pady + i * lh + lh / 2 - 2), line, font=f, fill=(252, 252, 254), anchor='mm')

# ---------------- Scene 1: Hook ----------------
def scene1(t, idx):
    base = make_bg('g1', (9, 10, 15), [(1450, 420, 820, LIME, 0.10), (260, 950, 780, BLUE, 0.10), (1650, 820, 600, CORAL, 0.05)]).copy()
    a = eo(seg(t, 0.15, 0.5))
    paste_center(base, sticker('Vibe知识大赏 · 嵌入式基础', F_BOLD, 25, INK, CREAM, padx=22, pady=11, r=22, angle=-2), 330 - (1 - a) * 50, 158)
    p0 = eob(seg(t, 0.22, 0.7))
    if p0 > 0:
        d = ImageDraw.Draw(base); f = font(F_ENG, 206); yy = 200 + (1 - p0) * 70
        d.text((102, yy + 10), 'GPIO', font=f, fill=(4, 5, 8))
        d.text((96, yy), 'GPIO', font=f, fill=LIME)
        d.rounded_rectangle((100, yy + 214, 660, yy + 230), 8, fill=CORAL)
    p1 = eo(seg(t, 0.85, 1.25))
    if p1 > 0:
        d = ImageDraw.Draw(base)
        d.text((100, 495 + (1 - p1) * 50), '一个引脚，', font=font(F_BOLD, 102), fill=CREAM)
    p2 = eo(seg(t, 1.4, 1.82))
    if p2 > 0:
        d = ImageDraw.Draw(base); yy = 620 + (1 - p2) * 50; f2 = font(F_BOLD, 102)
        d.text((100, yy), '凭什么', font=f2, fill=CREAM)
        x2 = 100 + tw(d, '凭什么', f2) + 6
        d.text((x2, yy), '既听又看？', font=f2, fill=LIME)
    # right visual card
    card(base, 1040, 170, 784, 650, 30, (14, 17, 25), outline=LINE, shadow=True, shadow_alpha=150)
    d = ImageDraw.Draw(base)
    d.text((1082, 198), '输入  Input', font=font(F_BOLD, 25), fill=BLUE)
    d.text((1782, 198), '输出  Output', font=font(F_BOLD, 25), fill=LIME, anchor='ra')
    # MCU chip
    card(base, 1210, 350, 220, 220, 32, (28, 32, 45), outline=(120, 150, 90), width=2, shadow=True, shadow_alpha=100)
    d = ImageDraw.Draw(base)
    d.text((1320, 436), 'MCU', font=font(F_ENG, 46), fill=WHITE, anchor='mm')
    d.text((1320, 490), 'GPIO', font=font(F_MONO, 28), fill=LIME, anchor='mm')
    for k in range(4):
        yy = 382 + k * 36
        d.line((1210, yy, 1190, yy), fill=(84, 92, 112), width=4)
        d.line((1430, yy, 1450, yy), fill=(84, 92, 112), width=4)
    pin_y = 454
    pressed = 3.05 < t < 4.05
    idr = 0 if pressed else 1
    led_on = t > 0.85 and (int((t - 0.85) / 0.7) % 2 == 0)
    odr = 1 if led_on else 0
    # input branch
    wire(d, [(1210, pin_y), (1118, pin_y), (1118, 521)], BLUE, 3)
    dot(d, 1118, pin_y, BLUE)
    switch_box(base, 1118, 550, pressed, '按键', BLUE)
    d = ImageDraw.Draw(base)
    wire(d, [(1118, 579), (1118, 625)], BLUE, 3)
    gnd(d, 1118, 625)
    d.text((1150, 420), 'PA0', font=font(F_MONO, 20), fill=BLUE)
    d.text((1118, 672), '读按键', font=font(F_BOLD, 23), fill=BLUE, anchor='mm')
    if pressed:
        moving_dots(base, [(1118, 585), (1118, pin_y), (1210, pin_y)], BLUE, t, n=2, speed=190)
    # output branch
    d = ImageDraw.Draw(base)
    wire(d, [(1430, pin_y), (1510, pin_y)], LIME, 3)
    resistor_h(base, 1510, 1610, pin_y, (222, 228, 238))
    d = ImageDraw.Draw(base)
    wire(d, [(1610, pin_y), (1740, pin_y), (1740, 462)], LIME, 3)
    dot(d, 1740, pin_y, LIME)
    led_icon(base, 1740, 490, led_on, LIME, 26)
    d = ImageDraw.Draw(base)
    wire(d, [(1740, 518), (1740, 610)], LIME if led_on else (120, 130, 150), 3)
    gnd(d, 1740, 610)
    d.text((1560, 420), '330Ω', font=font(F_MONO, 20), fill=(210, 214, 226), anchor='mm')
    d.text((1472, 420), 'PD12', font=font(F_MONO, 20), fill=LIME)
    d.text((1740, 672), '点 LED', font=font(F_BOLD, 23), fill=LIME, anchor='mm')
    if led_on:
        moving_dots(base, [(1430, pin_y), (1740, pin_y)], LIME, t, n=2, speed=180)
    # readout pills
    pill(base, 1240, 748, f'PA0 · IDR = {idr}', font(F_MONO, 22), (108, 140, 255, 26), BLUE, padx=17, pady=10, outline=(108, 140, 255, 80))
    pill(base, 1610, 748, f'PD12 · ODR = {odr}', font(F_MONO, 22), (214, 255, 75, 22), LIME, padx=17, pady=10, outline=(214, 255, 75, 80))
    return base

# ---------------- Scene 2: Misconceptions ----------------
def scene2(t, idx):
    base = make_bg('g2', (243, 238, 227), [(200, 180, 700, (255, 255, 255), 0.32), (1700, 900, 780, (255, 200, 170), 0.20)], grid=True, grid_rgba=(16, 17, 22, 13)).copy()
    pill(base, 250, 142, '先避坑 · 三个常见误解', font(F_BOLD, 25), INK, LIME, padx=24, pady=11)
    p = eo(seg(t, 0.12, 0.5)); d = ImageDraw.Draw(base); yh = 195 + (1 - p) * 40
    d.text((96, yh), '别把 GPIO', font=font(F_BOLD, 78), fill=INK)
    d.text((96, yh + 105), '当普通开关', font=font(F_BOLD, 78), fill=INK)
    d.rounded_rectangle((98, yh + 214, 740, yh + 222), 8, fill=CORAL)
    mis = [
        ('LED', '“能点亮 LED 就算会 GPIO”', '模式、时钟、上下拉，一个都不能少', BLUE),
        ('IN', '“输入脚随便接，反正读得到”', '悬空会乱跳 → 必须加上拉 / 下拉', LIME),
        ('OUT', '“推挽和开漏差不多”', '开漏只能拉低，高电平靠外部上拉', CORAL),
    ]
    for i, (ico, wrong, truth, acc) in enumerate(mis):
        ts = 0.35 + i * 0.42; pr = eo(seg(t, ts, ts + 0.42))
        if pr <= 0: continue
        x = 860 + (1 - pr) * (60 if i % 2 == 0 else -60); y = 175 + i * 218 + (1 - pr) * 60
        card(base, x, y, 964, 180, 24, CARD, outline=LINE, shadow=True, shadow_alpha=95)
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((x, y + 22, x + 8, y + 158), 4, fill=acc)
        blend_round(base, (x + 28, y + 28, x + 100, y + 100), 16, (255, 255, 255, 20), (255, 255, 255, 34), 1)
        d = ImageDraw.Draw(base)
        d.text((x + 64, y + 64), ico, font=font(F_MONO, 22), fill=acc, anchor='mm')
        fw = font(F_BOLD, 31)
        d.text((x + 120, y + 24), wrong, font=fw, fill=CREAM)
        tc = 2.15 + i * 0.58; tr = eo(seg(t, tc, tc + 0.32))
        if t < tc + 0.12:
            pill(base, x + 896, y + 90, '误解', font(F_BOLD, 22), (255, 107, 74, 34), CORAL, padx=16, pady=8, outline=(255, 107, 74, 80))
            d = ImageDraw.Draw(base)
        if tr > 0:
            d.line((x + 120, y + 48, x + 120 + tw(d, wrong, fw), y + 48), fill=(150, 154, 170), width=3)
            cx = x + 896; cy = y + 90; rr = int(37 * (0.6 + 0.4 * tr))
            d.ellipse((cx - rr - 8, cy - rr - 8, cx + rr + 8, cy + rr + 8), fill=CARD)
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=CORAL, width=6)
            cross_stamp(d, cx, cy, int(rr * 0.48))
        pc = eo(seg(t, tc + 0.22, tc + 0.58))
        if pc > 0:
            yt = y + 96 + (1 - pc) * 22
            check_icon(d, x + 134, yt + 17, 13, bg=GREEN, fg=INK)
            d.text((x + 160, yt), truth, font=font(F_BOLD, 27), fill=GREEN)
    p5 = eob(seg(t, 4.35, 4.8))
    if p5 > 0:
        st = sticker('会翻车！', F_BOLD, 104, CREAM, CORAL, padx=44, pady=24, r=28, angle=-7, border=INK, width=5)
        paste_center(base, st, 360, 660, scale=0.6 + 0.4 * p5)
    return base

# ---------------- Scene 3: Definition ----------------
def scene3(t, idx):
    base = make_bg('g3', (9, 10, 15), [(1450, 380, 820, PURPLE, 0.12), (300, 900, 780, BLUE, 0.10), (1500, 760, 700, LIME, 0.06)]).copy()
    pill(base, 252, 142, '01 · GPIO 是什么', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.1, 0.5)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    fH = font(F_BOLD, 80)
    d.text((96, yh), 'GPIO = ', font=fH, fill=CREAM)
    d.text((96 + tw(d, 'GPIO = ', fH), yh), '通用输入输出', font=fH, fill=LIME)
    d = ImageDraw.Draw(base)
    d.text((98, yh + 98), 'General Purpose Input / Output', font=font(F_MONO, 27), fill=MUTED)
    # left diagram card
    pc = eo(seg(t, 0.3, 0.75))
    x, y, w, h = 96, 360 + (1 - pc) * 50, 1060, 500
    card(base, x, y, w, h, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((124, y + 18), '芯片内部', font=font(F_BOLD, 22), fill=MUTED)
    d.text((936, y + 18), '外部世界', font=font(F_BOLD, 22), fill=BLUE)
    for yy in range(int(y + 48), int(y + 476), 18):
        d.line((870, yy, 870, yy + 9), fill=(50, 56, 72), width=2)
    # ODR box
    card(base, x + 28, y + 110, 132, 92, 16, (24, 28, 40), outline=BLUE, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 94, y + 132), 'ODR', font=font(F_MONO, 22), fill=BLUE, anchor='mm')
    d.text((x + 94, y + 170), '1', font=font(F_BOLD, 42), fill=CREAM, anchor='mm')
    # output driver
    card(base, x + 204, y + 106, 240, 100, 18, (25, 30, 40), outline=(110, 140, 80), shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 324, y + 140), '输出驱动', font=font(F_BOLD, 27), fill=CREAM, anchor='mm')
    d.text((x + 324, y + 176), '推挽 / 开漏', font=font(F_BOLD, 19), fill=MUTED, anchor='mm')
    arrow(d, x + 160, y + 156, x + 200, y + 156, LIME, 3)
    wire(d, [(x + 444, y + 156), (x + 726, y + 156)], LIME, 4)
    # pin pad
    d.rounded_rectangle((x + 722, y + 112, x + 748, y + 200), 10, fill=LIME)
    d.text((x + 735, y + 82), '引脚', font=font(F_BOLD, 24), fill=CREAM, anchor='mm')
    dot(d, x + 748, y + 156, LIME, 7)
    # output load branch
    wire(d, [(x + 748, y + 156), (x + 830, y + 156)], LIME, 3)
    resistor_h(base, x + 830, x + 916, y + 156, RAIL)
    d = ImageDraw.Draw(base)
    wire(d, [(x + 916, y + 156), (x + 1030, y + 156)], LIME, 3)
    led_on = (2.15 < t < 3.5)
    led_icon(base, x + 1000, y + 156, led_on, LIME, 22)
    d = ImageDraw.Draw(base)
    wire(d, [(x + 1022, y + 156), (x + 1052, y + 156), (x + 1052, y + 238)], LIME if led_on else (110, 118, 136), 3)
    gnd(d, x + 1052, y + 238)
    d.text((x + 968, y + 238), 'LED / 负载', font=font(F_BOLD, 21), fill=MUTED, anchor='mm')
    # input path
    wire(d, [(x + 748, y + 156), (x + 748, y + 352), (x + 444, y + 352)], BLUE, 4)
    dot(d, x + 748, y + 352, BLUE, 7)
    card(base, x + 204, y + 304, 240, 96, 18, (24, 28, 40), outline=BLUE, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 324, y + 336), '输入缓冲', font=font(F_BOLD, 27), fill=CREAM, anchor='mm')
    d.text((x + 324, y + 372), '读电平', font=font(F_BOLD, 19), fill=MUTED, anchor='mm')
    arrow(d, x + 196, y + 352, x + 160, y + 352, BLUE, 3)
    card(base, x + 28, y + 304, 132, 96, 16, (24, 28, 40), outline=BLUE, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 94, y + 328), 'IDR', font=font(F_MONO, 22), fill=BLUE, anchor='mm')
    d.text((x + 94, y + 368), '0 / 1', font=font(F_MONO, 32), fill=CREAM, anchor='mm')
    # external sensor box
    card(base, x + 900, y + 316, 136, 76, 16, (24, 28, 40), outline=BLUE, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 968, y + 354), '按键 / 传感器', font=font(F_BOLD, 22), fill=BLUE, anchor='mm')
    wire(d, [(x + 900, y + 352), (x + 748, y + 352)], BLUE, 3)
    # moving output bubble
    if 0.9 < t < 3.55:
        u = eio(seg(t, 0.9, 3.55))
        bx, by = path_point([(x + 192, y + 156), (x + 444, y + 156), (x + 735, y + 156), (x + 1000, y + 156)], u)
        d.ellipse((bx - 17, by - 17, bx + 17, by + 17), fill=LIME)
        d.text((bx, by - 1), '1', font=font(F_BOLD, 24), fill=INK, anchor='mm')
    # moving input bubble
    if 3.9 < t < 6.5:
        u = eio(seg(t, 3.9, 6.5))
        bx, by = path_point([(x + 968, y + 352), (x + 748, y + 352), (x + 444, y + 352), (x + 192, y + 352)], u)
        val = '1' if int(t * 4) % 2 == 0 else '0'
        d.ellipse((bx - 18, by - 18, bx + 18, by + 18), fill=BLUE)
        d.text((bx, by - 1), val, font=font(F_BOLD, 24), fill=WHITE, anchor='mm')
    # right 2x2 mode tiles
    tiles = [
        ('输入', 'Input', '按键、传感器', BLUE, 'in', 0.45),
        ('输出', 'Output', 'LED、继电器', LIME, 'out', 0.95),
        ('复用', 'AF', 'UART / SPI / PWM', CORAL, 'af', 1.45),
        ('模拟', 'Analog', 'ADC / DAC', PURPLE, 'adc', 1.95),
    ]
    for i, (zh, en, eg, col, ic, ts) in enumerate(tiles):
        pr = eob(seg(t, ts, ts + 0.42))
        if pr <= 0: continue
        tx = 1220 + (i % 2) * 312; ty = 360 + (i // 2) * 222 + (1 - pr) * 40
        card(base, tx, ty, 292, 204, 22, CARD, outline=LINE, shadow=True, shadow_alpha=100)
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((tx, ty + 22, tx + 7, ty + 182), 4, fill=col)
        d.text((tx + 26, ty + 24), zh, font=font(F_BOLD, 36), fill=CREAM)
        d.text((tx + 26, ty + 78), en, font=font(F_MONO, 19), fill=col)
        d.text((tx + 26, ty + 122), eg, font=font(F_BOLD, 22), fill=(190, 195, 212))
        if ic == 'in':
            arrow(d, tx + 252, ty + 48, tx + 208, ty + 48, col, 3)
        elif ic == 'out':
            arrow(d, tx + 208, ty + 48, tx + 252, ty + 48, col, 3)
        elif ic == 'af':
            arrow(d, tx + 206, ty + 42, tx + 252, ty + 42, col, 3)
            arrow(d, tx + 252, ty + 58, tx + 206, ty + 58, col, 3)
        else:
            small_wave(d, 'sine', tx + 200, ty + 32, tx + 264, ty + 64, col, t, 3)
    if t > 2.3:
        d = ImageDraw.Draw(base)
        d.text((1522, 836), '再叠加：推挽 / 开漏 · 上拉 / 下拉', font=font(F_BOLD, 22), fill=(165, 170, 188), anchor='mm')
    return base

# ---------------- Scene 4: Input ----------------
def input_card(base, x, y, kind, t):
    w, h = 540, 590
    accent = CORAL if kind == 0 else (BLUE if kind == 1 else PURPLE)
    card(base, x, y, w, h, 26, (17, 19, 28), outline=(122, 76, 64) if kind == 0 else LINE, width=2 if kind == 0 else 1, shadow=True, shadow_alpha=125)
    d = ImageDraw.Draw(base)
    titles = ['悬空输入', '上拉输入', '下拉输入']
    subs = ['Floating · 无默认电平', 'Pull-Up · 默认高电平', 'Pull-Down · 默认低电平']
    d.text((x + 28, y + 22), titles[kind], font=font(F_BOLD, 36), fill=CREAM)
    d.text((x + 30, y + 74), subs[kind], font=font(F_BOLD, 20), fill=MUTED)
    wire_y = y + 262
    bx0, bx1, by0, by1 = x + 330, x + 500, y + 227, y + 297
    card(base, bx0, by0, bx1 - bx0, by1 - by0, 14, (24, 28, 40), outline=(96, 112, 150), shadow=False)
    d = ImageDraw.Draw(base)
    d.text(((bx0 + bx1) / 2, by0 + 24), '输入缓冲', font=font(F_BOLD, 22), fill=CREAM, anchor='mm')
    d.text(((bx0 + bx1) / 2, by0 + 51), '→ IDR', font=font(F_MONO, 18), fill=(150, 160, 184), anchor='mm')
    if kind == 0:
        wire(d, [(x + 72, wire_y), (bx0, wire_y)], (160, 166, 182), 3)
        dot(d, x + 72, wire_y, (170, 176, 190), 6)
        d.line((x + 180, wire_y, x + 180, wire_y - 86), fill=CORAL, width=3)
        d.ellipse((x + 174, wire_y - 98, x + 186, wire_y - 86), fill=CORAL)
        for rr in (28, 46):
            d.arc((x + 180 - rr, wire_y - 94 - rr, x + 180 + rr, wire_y - 94 + rr), 200, 340, fill=(170, 86, 68), width=3)
        d.text((x + 108, wire_y - 58), '?', font=font(F_BOLD, 76), fill=CORAL, anchor='mm')
        d.text((x + 82, wire_y + 42), '无连接', font=font(F_BOLD, 21), fill=(165, 170, 188))
        for dx2, dy2 in ((x + 230, wire_y - 18), (x + 260, wire_y + 22), (x + 222, wire_y + 26)):
            d.line((dx2, dy2, dx2 + 14, dy2 - 12), fill=(150, 82, 68), width=2)
    else:
        # 3.3V rail
        d.line((x + 90, y + 132, x + 300, y + 132), fill=RAIL, width=3)
        d.text((x + 90, y + 108), '3.3V', font=font(F_MONO, 21), fill=RAIL)
        rx = x + 180
        if kind == 1:
            wire(d, [(rx, y + 132), (rx, y + 160)], RAIL, 3)
            resistor_v(base, rx, y + 160, y + 250, RAIL)
            d = ImageDraw.Draw(base)
            wire(d, [(rx, y + 250), (rx, wire_y)], RAIL, 3)
            d.text((rx + 20, y + 190), '上拉 R', font=font(F_BOLD, 20), fill=CYAN)
            dot(d, rx, wire_y, BLUE, 7)
            wire(d, [(rx, wire_y), (bx0, wire_y)], BLUE, 3)
            wire(d, [(rx, wire_y), (rx, y + 315)], BLUE, 3)
            pressed = 3.2 < t < 4.3
            switch_box(base, rx, y + 345, pressed, '按键', BLUE)
            d = ImageDraw.Draw(base)
            wire(d, [(rx, y + 375), (rx, y + 415)], BLUE, 3)
            gnd(d, rx, y + 415)
        else:
            wire(d, [(rx, y + 132), (rx, y + 168)], RAIL, 3)
            pressed = 5.95 < t < 7.0
            switch_box(base, rx, y + 198, pressed, '按键', BLUE)
            d = ImageDraw.Draw(base)
            wire(d, [(rx, y + 228), (rx, wire_y)], BLUE, 3)
            dot(d, rx, wire_y, PURPLE, 7)
            wire(d, [(rx, wire_y), (bx0, wire_y)], BLUE, 3)
            resistor_v(base, rx, wire_y, y + 408, RAIL)
            d = ImageDraw.Draw(base)
            d.text((rx + 20, y + 324), '下拉 R', font=font(F_BOLD, 20), fill=CYAN)
            gnd(d, rx, y + 410)
    # readout + note
    if kind == 0:
        val = '0/1?' if int(t * 8) % 2 == 0 else '1/0?'
        pill(base, x + 270, y + 505, f'IDR = {val}', font(F_MONO, 30), (255, 107, 74, 28), CORAL, padx=22, pady=12, outline=(255, 107, 74, 90))
        note = '电平不确定 · 怕干扰'
    elif kind == 1:
        pressed = 3.2 < t < 4.3
        val = 0 if pressed else 1
        if val:
            pill(base, x + 270, y + 505, f'IDR = {val}', font(F_MONO, 30), (214, 255, 75, 24), LIME, padx=22, pady=12, outline=(214, 255, 75, 85))
        else:
            pill(base, x + 270, y + 505, f'IDR = {val}', font(F_MONO, 30), (108, 140, 255, 26), BLUE, padx=22, pady=12, outline=(108, 140, 255, 85))
        note = '默认高 · 按下变 0'
    else:
        pressed = 5.95 < t < 7.0
        val = 1 if pressed else 0
        if val:
            pill(base, x + 270, y + 505, f'IDR = {val}', font(F_MONO, 30), (214, 255, 75, 24), LIME, padx=22, pady=12, outline=(214, 255, 75, 85))
        else:
            pill(base, x + 270, y + 505, f'IDR = {val}', font(F_MONO, 30), (179, 136, 255, 26), PURPLE, padx=22, pady=12, outline=(179, 136, 255, 85))
        note = '默认低 · 按下变 1'
    d = ImageDraw.Draw(base)
    d.text((x + 270, y + 556), note, font=font(F_BOLD, 22), fill=(160, 166, 184), anchor='mm')

def scene4(t, idx):
    base = make_bg('g4', (7, 12, 18), [(300, 360, 720, BLUE, 0.11), (1500, 800, 780, PURPLE, 0.09), (960, 1020, 700, CYAN, 0.04)]).copy()
    pill(base, 252, 142, '02 · 输入怎么接', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    d.text((96, yh), '输入：先给电平一个默认值', font=font(F_BOLD, 76), fill=CREAM)
    for i, (cx, kind, ts) in enumerate([(96, 0, 0.25), (690, 1, 0.6), (1284, 2, 0.95)]):
        pr = eo(seg(t, ts, ts + 0.45))
        if pr <= 0: continue
        input_card(base, cx, 300 + (1 - pr) * 55, kind, t)
    return base

# ---------------- Scene 5: Output ----------------
def out_card(base, x, y, w, h, kind, t, active):
    accent = LIME if kind == 'pp' else CORAL
    card(base, x, y, w, h, 26, CARD, outline=LIME if active else LINE, width=2 if active else 1, shadow=True, shadow_alpha=135)
    d = ImageDraw.Draw(base)
    d.text((x + 30, y + 22), '推挽 Push-Pull' if kind == 'pp' else '开漏 Open-Drain', font=font(F_BOLD, 38), fill=CREAM)
    d.text((x + w - 28, y + 34), 'OTYPER = 0' if kind == 'pp' else 'OTYPER = 1', font=font(F_MONO, 21), fill=MUTED, anchor='ra')
    sub = '上下两个管子轮流导通，高低都主动驱动' if kind == 'pp' else '只保留下拉管，高电平靠外部上拉'
    d.text((x + 30, y + 78), sub, font=font(F_BOLD, 22), fill=(170, 176, 194))
    high = (t < 1.0) or (int((t - 1.0) / 1.55) % 2 == 0)
    rx = x + 240
    vdd_y = y + 142; pin_y = y + 278; gnd_y = y + 424
    # rail
    if kind == 'pp':
        d.line((rx - 130, vdd_y, rx + 130, vdd_y), fill=RAIL, width=3)
        d.text((rx - 130, vdd_y - 26), '3.3V', font=font(F_MONO, 20), fill=RAIL)
        p_on, n_on = high, (not high)
        wire(d, [(rx, vdd_y), (rx, y + 171)], RAIL if p_on else (90, 96, 112), 3)
        mos_block(base, rx, y + 202, 200, 62, '上管 P-MOS', p_on, LIME)
        d = ImageDraw.Draw(base)
        wire(d, [(rx, y + 233), (rx, pin_y)], RAIL if p_on else (90, 96, 112), 3)
        wire(d, [(rx, pin_y), (rx, y + 333)], RAIL if n_on else (90, 96, 112), 3)
        dot(d, rx, pin_y, LIME if high else BLUE, 8)
        mos_block(base, rx, y + 364, 200, 62, '下管 N-MOS', n_on, BLUE)
        d = ImageDraw.Draw(base)
        wire(d, [(rx, y + 395), (rx, gnd_y)], BLUE if n_on else (90, 96, 112), 3)
        gnd(d, rx, gnd_y, BLUE if n_on else (110, 118, 136))
        # load branch
        wire(d, [(rx, pin_y), (x + 480, pin_y)], RAIL, 3)
        resistor_h(base, x + 480, x + 570, pin_y, RAIL)
        d = ImageDraw.Draw(base)
        wire(d, [(x + 570, pin_y), (x + 680, pin_y)], RAIL, 3)
        led_icon(base, x + 704, pin_y, high, LIME, 24)
        d = ImageDraw.Draw(base)
        wire(d, [(x + 728, pin_y), (x + 768, pin_y), (x + 768, gnd_y)], LIME if high else (110, 118, 136), 3)
        gnd(d, x + 768, gnd_y, LIME if high else (110, 118, 136))
        d.text((x + 525, pin_y - 34), '330Ω', font=font(F_MONO, 20), fill=(210, 214, 226), anchor='mm')
        d.text((x + 704, pin_y - 44), 'LED', font=font(F_BOLD, 20), fill=LIME if high else MUTED, anchor='mm')
        if high:
            moving_dots(base, [(rx, vdd_y), (rx, pin_y), (x + 704, pin_y)], LIME, t, n=3, speed=200)
    else:
        rxx = x + 600
        d.line((rx - 130, vdd_y, rxx + 40, vdd_y), fill=RAIL, width=3)
        d.text((rx - 130, vdd_y - 26), '3.3V', font=font(F_MONO, 20), fill=RAIL)
        if high:
            pill(base, rx, y + 212, 'Hi-Z', font(F_MONO, 26), (255, 255, 255, 14), (180, 186, 204), padx=22, pady=10, outline=(255, 255, 255, 26))
        else:
            pill(base, rx, y + 212, 'LOW', font(F_MONO, 26), (108, 140, 255, 28), BLUE, padx=22, pady=10, outline=(108, 140, 255, 90))
        # pull-up branch
        wire(d, [(rxx, vdd_y), (rxx, y + 164)], RAIL, 3)
        resistor_v(base, rxx, y + 164, y + 248, CYAN if high else (120, 130, 150))
        d = ImageDraw.Draw(base)
        wire(d, [(rxx, y + 248), (rxx, pin_y)], CYAN if high else (120, 130, 150), 3)
        d.text((rxx + 20, y + 192), '外部上拉 R', font=font(F_BOLD, 20), fill=CYAN)
        wire(d, [(rxx, pin_y), (rx, pin_y)], RAIL, 3)
        dot(d, rx, pin_y, LIME if high else BLUE, 8)
        # N-MOS
        wire(d, [(rx, pin_y), (rx, y + 333)], RAIL if (not high) else (90, 96, 112), 3)
        mos_block(base, rx, y + 364, 210, 62, '下拉管 N-MOS', not high, BLUE)
        d = ImageDraw.Draw(base)
        wire(d, [(rx, y + 395), (rx, gnd_y)], BLUE if (not high) else (90, 96, 112), 3)
        gnd(d, rx, gnd_y, BLUE if (not high) else (110, 118, 136))
        if high:
            paste_glow(base, rx, pin_y, 60, alias_col := LIME)
        else:
            moving_dots(base, [(rxx, vdd_y), (rxx, pin_y), (rx, pin_y), (rx, y + 364), (rx, gnd_y)], CYAN, t, n=3, speed=190)
    if kind == 'pp':
        if high: txt, col, bg, out = '高 3.3V · 主动拉高', LIME, (214, 255, 75, 24), (214, 255, 75, 85)
        else: txt, col, bg, out = '低 0V · 主动拉低', BLUE, (108, 140, 255, 26), (108, 140, 255, 85)
        note = '上下管轮流导通，不直通'
    else:
        if high: txt, col, bg, out = 'Hi-Z → 上拉为高', LIME, (214, 255, 75, 24), (214, 255, 75, 85)
        else: txt, col, bg, out = '0V · 主动拉低', BLUE, (108, 140, 255, 26), (108, 140, 255, 85)
        note = '高电平由外部上拉电阻提供'
    pill(base, x + w / 2, y + 506, txt, font(F_BOLD, 26), bg, col, padx=22, pady=11, outline=out)
    d = ImageDraw.Draw(base)
    d.text((x + w / 2, y + 552), note, font=font(F_BOLD, 22), fill=(150, 156, 175), anchor='mm')

def scene5(t, idx):
    base = make_bg('g5', (11, 11, 16), [(1560, 340, 780, LIME, 0.07), (260, 840, 780, CORAL, 0.07), (960, 1050, 700, BLUE, 0.05)]).copy()
    pill(base, 252, 142, '03 · 输出怎么选', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    fH = font(F_BOLD, 78)
    d.text((96, yh), '输出：', font=fH, fill=CREAM)
    x2 = 96 + tw(d, '输出：', fH)
    d.text((x2, yh), '推挽', font=fH, fill=LIME)
    x3 = x2 + tw(d, '推挽', fH)
    d.text((x3, yh), ' vs ', font=font(F_ENG, 70), fill=MUTED)
    x4 = x3 + d.textlength(' vs ', font=font(F_ENG, 70))
    d.text((x4, yh), '开漏', font=fH, fill=CORAL)
    p1 = eo(seg(t, 0.2, 0.62))
    if p1 > 0:
        out_card(base, 96, 300 + (1 - p1) * 55, 828, 590, 'pp', t, t < 4.15)
        out_card(base, 996, 300 + (1 - p1) * 55, 828, 590, 'od', t, t >= 4.15)
    return base

# ---------------- Scene 6: Wired-AND ----------------
def scene6(t, idx):
    base = make_bg('g6', (7, 13, 17), [(1450, 420, 780, CYAN, 0.10), (300, 840, 780, BLUE, 0.07), (960, 1040, 680, LIME, 0.04)]).copy()
    pill(base, 252, 142, '04 · 开漏的杀手锏', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    fH = font(F_BOLD, 76)
    d.text((96, yh), '线与：一根线，多个设备', font=fH, fill=CREAM)
    # state
    states = [(1, 1), (0, 1), (1, 0), (0, 0)]
    if t < 0.8: idx_s = 0
    else: idx_s = min(3, int((t - 0.8) / 1.0))
    a, b = states[idx_s]
    bus = a & b
    bus_col = CYAN if bus else CORAL
    # left diagram
    x, y, w, h = 96, 300, 1100, 590
    card(base, x, y, w, h, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    cx = x + 550; vdd_y = y + 92; bus_y = y + 190
    d.line((cx - 330, vdd_y, cx + 330, vdd_y), fill=RAIL, width=3)
    d.text((cx - 330, vdd_y - 26), '3.3V', font=font(F_MONO, 21), fill=RAIL)
    wire(d, [(cx, vdd_y), (cx, y + 118)], RAIL, 3)
    resistor_v(base, cx, y + 118, bus_y, RAIL)
    d = ImageDraw.Draw(base)
    d.text((cx + 20, y + 124), '上拉电阻', font=font(F_BOLD, 21), fill=CYAN)
    wire(d, [(x + 150, bus_y), (x + w - 140, bus_y)], bus_col, 5)
    dot(d, cx, bus_y, bus_col, 8)
    d.text((x + w - 190, bus_y - 42), 'SDA', font=font(F_MONO, 26), fill=bus_col)
    # devices
    devs = [('A', x + 405, a), ('B', x + 835, b)]
    for nm, xc, out in devs:
        d = ImageDraw.Draw(base)
        bx0 = xc - 155; by0 = y + 380; bw = 310; bh = 126
        col = CORAL if out == 0 else (110, 118, 136)
        card(base, bx0, by0, bw, bh, 18, (24, 28, 40), outline=CORAL if out == 0 else LINE, width=2 if out == 0 else 1, shadow=False)
        d = ImageDraw.Draw(base)
        d.text((bx0 + 22, by0 + 18), f'设备 {nm}', font=font(F_BOLD, 27), fill=CREAM)
        d.text((bx0 + 22, by0 + 60), '开漏输出', font=font(F_BOLD, 20), fill=MUTED)
        if out == 0:
            pill(base, bx0 + bw - 74, by0 + 78, '0 · 拉低', font(F_BOLD, 20), (255, 107, 74, 34), CORAL, padx=13, pady=7, outline=(255, 107, 74, 90))
        else:
            pill(base, bx0 + bw - 74, by0 + 78, '1 · 高阻', font(F_BOLD, 20), (255, 255, 255, 16), (190, 196, 214), padx=13, pady=7, outline=(255, 255, 255, 26))
        d = ImageDraw.Draw(base)
        wire(d, [(xc, bus_y), (xc, by0)], col, 4 if out == 0 else 3)
        dot(d, xc, bus_y, bus_col if out == 0 else CYAN, 7)
        wire(d, [(xc, by0 + bh), (xc, y + 552)], col, 4 if out == 0 else 3)
        gnd(d, xc, y + 552, col)
        if out == 0:
            moving_dots(base, [(xc, bus_y), (xc, by0), (xc, by0 + bh), (xc, y + 552)], CORAL, t, n=2, speed=180)
    # bus readout
    pill(base, x + w - 210, y + 250, f'SDA = {bus}', font(F_MONO, 25), (214, 255, 75, 22) if bus else (255, 107, 74, 26), LIME if bus else CORAL, padx=18, pady=10, outline=(214, 255, 75, 80) if bus else (255, 107, 74, 85))
    # right panel
    px, py, pw, ph = 1224, 300, 600, 590
    card(base, px, py, pw, ph, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((px + 30, py + 22), '线与 AND', font=font(F_BOLD, 38), fill=CREAM)
    d.text((px + 32, py + 76), '开漏 + 上拉 = 线与', font=font(F_BOLD, 22), fill=MUTED)
    cols = [px + 130, px + 280, px + 460]
    d.text((cols[0], py + 128), 'A', font=font(F_MONO, 22), fill=MUTED, anchor='mm')
    d.text((cols[1], py + 128), 'B', font=font(F_MONO, 22), fill=MUTED, anchor='mm')
    d.text((cols[2], py + 128), 'SDA', font=font(F_MONO, 22), fill=MUTED, anchor='mm')
    for i, (aa, bb) in enumerate(states):
        yy = py + 178 + i * 54
        if i == idx_s:
            blend_round(base, (px + 40, yy - 24, px + 560, yy + 24), 12, (214, 255, 75, 22), (214, 255, 75, 90), 1)
            d = ImageDraw.Draw(base)
        d.text((cols[0], yy), str(aa), font=font(F_MONO, 32), fill=CREAM, anchor='mm')
        d.text((cols[1], yy), str(bb), font=font(F_MONO, 32), fill=CREAM, anchor='mm')
        s = aa & bb
        d.text((cols[2], yy), str(s), font=font(F_MONO, 34), fill=LIME if s else CORAL, anchor='mm')
    blend_round(base, (px + 36, py + 402, px + pw - 36, py + 466), 14, (12, 14, 20, 240), (60, 68, 86, 220), 1)
    d = ImageDraw.Draw(base)
    d.text((px + pw / 2, py + 433), 'SDA = A · B', font=font(F_MONO, 34), fill=LIME, anchor='mm')
    d.text((px + pw / 2, py + 506), 'I²C 的 SDA / SCL 都用开漏 + 上拉', font=font(F_BOLD, 23), fill=CREAM, anchor='mm')
    d.text((px + pw / 2, py + 542), '空闲为高；任一设备拉低，总线就低', font=font(F_BOLD, 21), fill=MUTED, anchor='mm')
    return base

# ---------------- Scene 7: AF & Analog ----------------
def scene7(t, idx):
    base = make_bg('g7', (10, 10, 17), [(300, 360, 760, BLUE, 0.10), (1600, 420, 780, PURPLE, 0.12), (960, 1040, 680, LIME, 0.04)]).copy()
    pill(base, 252, 142, '05 · 引脚不止 GPIO', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    d.text((96, yh), '复用与模拟：交给外设', font=font(F_BOLD, 74), fill=CREAM)
    mode = 0 if t < 1.0 else (1 if t < 2.1 else (2 if t < 3.3 else 3))
    # left card
    x, y, w, h = 96, 300, 1000, 590
    card(base, x, y, w, h, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((x + 30, y + 20), '一个引脚的多重身份', font=font(F_BOLD, 29), fill=CREAM)
    # chip pin pad PA9
    card(base, x + 44, y + 250, 104, 76, 18, (24, 28, 44), outline=BLUE, width=2, shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 96, y + 288), 'PA9', font=font(F_MONO, 28), fill=BLUE, anchor='mm')
    d.text((x + 96, y + 226), '引脚', font=font(F_BOLD, 20), fill=MUTED, anchor='mm')
    wire(d, [(x + 148, y + 288), (x + 220, y + 288)], RAIL, 4)
    card(base, x + 220, y + 186, 210, 212, 22, (24, 28, 42), outline=(96, 106, 136), shadow=False)
    d = ImageDraw.Draw(base)
    d.text((x + 325, y + 256), '复用选择', font=font(F_BOLD, 28), fill=CREAM, anchor='mm')
    d.text((x + 325, y + 296), 'MODER / AFR', font=font(F_MONO, 18), fill=MUTED, anchor='mm')
    d.text((x + 325, y + 342), '1 → 4', font=font(F_MONO, 26), fill=LIME, anchor='mm')
    targets = [
        ('GPIO', '软件读写 0 / 1', BLUE, 'gpio', y + 120),
        ('UART_TX', 'AF7 复用 · 串口发送', LIME, 'uart', y + 218),
        ('PWM', 'AF 复用 · 占空比可调', CORAL, 'pwm', y + 316),
        ('ADC 模拟', 'MODER=11 · 12-bit', PURPLE, 'sine', y + 414),
    ]
    tx0, tx1 = x + 520, x + 960
    for i, (name, sub, col, kind, ty) in enumerate(targets):
        act = (mode == i)
        card(base, tx0, ty, tx1 - tx0, 86, 16, (27, 31, 46) if act else (22, 25, 36), outline=col if act else LINE, width=2 if act else 1, shadow=False)
        d = ImageDraw.Draw(base)
        d.text((tx0 + 22, ty + 16), name, font=font(F_BOLD, 27), fill=col if act else CREAM)
        d.text((tx0 + 22, ty + 50), sub, font=font(F_BOLD, 19), fill=(180, 186, 204) if act else (120, 126, 146))
        small_wave(d, kind, tx0 + 286, ty + 22, tx0 + 416, ty + 64, col if act else (96, 104, 124), t, 3)
        if act:
            arrow(d, x + 430, y + 288, tx0 - 6, ty + 43, col, 4, 13)
            dot(d, x + 430, y + 288, col, 6)
            dot(d, tx0, ty + 43, col, 6)
    d = ImageDraw.Draw(base)
    d.text((x + 500, y + 536), '同一时刻，一个引脚只能选一种功能', font=font(F_BOLD, 22), fill=(150, 156, 175), anchor='mm')
    # right: AF card
    rx, rw = 1140, 684
    af_active = mode < 3
    card(base, rx, 300, rw, 280, 26, CARD, outline=LIME if af_active else LINE, width=2 if af_active else 1, shadow=True, shadow_alpha=130)
    d = ImageDraw.Draw(base)
    d.text((rx + 30, 322), '复用 AF', font=font(F_BOLD, 36), fill=CREAM)
    d.text((rx + rw - 28, 338), 'MODER = 10', font=font(F_MONO, 21), fill=LIME if af_active else MUTED, anchor='ra')
    d.text((rx + 32, 374), '把引脚交给片上外设，而不是软件直接读写', font=font(F_BOLD, 22), fill=(170, 176, 194))
    blend_round(base, (rx + 28, 412, rx + rw - 28, 508), 14, (12, 14, 20, 240), (60, 68, 86, 220), 1)
    d = ImageDraw.Draw(base)
    code_comment(d, rx + 48, 428, 'GPIOA->MODER |= 2u << 18;', 'PA9 复用', 20)
    code_comment(d, rx + 48, 466, 'GPIOA->AFR[1] |= 7u << 4;', 'AF7 = USART1_TX', 20)
    d.text((rx + 32, 530), '例：PA9 → USART1_TX（AF7）', font=font(F_BOLD, 22), fill=LIME if af_active else MUTED)
    # right: ADC card
    adc_active = (mode == 3)
    card(base, rx, 610, rw, 280, 26, CARD, outline=PURPLE if adc_active else LINE, width=2 if adc_active else 1, shadow=True, shadow_alpha=130)
    d = ImageDraw.Draw(base)
    d.text((rx + 30, 632), '模拟 Analog', font=font(F_BOLD, 36), fill=CREAM)
    d.text((rx + rw - 28, 648), 'MODER = 11', font=font(F_MONO, 21), fill=PURPLE if adc_active else MUTED, anchor='ra')
    d.text((rx + 32, 684), '关闭数字输入缓冲，让 ADC 直接读连续电压', font=font(F_BOLD, 22), fill=(170, 176, 194))
    blend_round(base, (rx + 28, 722, rx + rw - 28, 822), 14, (12, 14, 20, 240), (60, 68, 86, 220), 1)
    d = ImageDraw.Draw(base)
    pts = []
    for i in range(80):
        u = i / 79
        px = rx + 92 + u * (rw - 160)
        py2 = 774 + math.sin(u * math.pi * 4 + t * 3.0) * 24
        pts.append((px, py2))
    d.line(pts, fill=PURPLE if adc_active else (120, 104, 150), width=3, joint='curve')
    d.text((rx + 42, 748), '3.3V', font=font(F_MONO, 17), fill=MUTED, anchor='lm')
    d.text((rx + 42, 798), '0V', font=font(F_MONO, 17), fill=MUTED, anchor='lm')
    d.text((rx + 32, 842), '12-bit ADC：0–3.3V → 0–4095', font=font(F_BOLD, 20), fill=PURPLE if adc_active else MUTED)
    return base

# ---------------- Scene 8: Registers ----------------
def code_comment(d, x, y, code, comment='', size=22, code_col=(222, 226, 240), com_col=(140, 148, 168)):
    fc = font(F_MONO, size); fb = font(F_BOLD, max(16, size - 3))
    d.text((x, y), code, font=fc, fill=code_col)
    if comment:
        x2 = x + d.textlength(code, font=fc) + 14
        d.text((x2, y + 2), '// ' + comment, font=fb, fill=com_col)

def reg_panel(base, x, y, w, h, step, t):
    card(base, x, y, w, h, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    same = (150, 156, 175)
    if step == 0:
        d.text((x + 28, y + 24), '开时钟：RCC → GPIO', font=font(F_BOLD, 28), fill=CREAM)
        d.text((x + w - 28, y + 34), 'STEP 1', font=font(F_MONO, 19), fill=LIME, anchor='ra')
        card(base, x + 36, y + 106, 214, 112, 18, (24, 28, 42), outline=CYAN, shadow=False)
        d = ImageDraw.Draw(base)
        d.text((x + 143, y + 140), 'RCC', font=font(F_ENG, 34), fill=CYAN, anchor='mm')
        d.text((x + 143, y + 182), 'AHB1ENR', font=font(F_MONO, 18), fill=MUTED, anchor='mm')
        arrow(d, x + 268, y + 162, x + 340, y + 162, LIME, 4)
        card(base, x + 358, y + 106, 214, 112, 18, (24, 28, 42), outline=LIME, shadow=False)
        d = ImageDraw.Draw(base)
        d.text((x + 465, y + 140), 'GPIOD', font=font(F_MONO, 28), fill=LIME, anchor='mm')
        d.text((x + 465, y + 182), '时钟使能', font=font(F_BOLD, 20), fill=CREAM, anchor='mm')
        blend_round(base, (x + 170, y + 286, x + 438, y + 366), 40, (214, 255, 75, 40), (214, 255, 75, 220), 2)
        d = ImageDraw.Draw(base)
        d.ellipse((x + 372, y + 298, x + 424, y + 350), fill=LIME)
        d.text((x + 244, y + 326), 'CLK ON', font=font(F_MONO, 26), fill=LIME, anchor='mm')
        d.text((x + 28, y + 408), '没时钟：寄存器写了也不生效', font=font(F_BOLD, 25), fill=CREAM)
        d.text((x + 28, y + 462), 'RCC->AHB1ENR |= 1u << 3;', font=font(F_MONO, 21), fill=(210, 214, 228))
        d.text((x + 28, y + 502), '// bit 3 = GPIODEN（GPIOA 用 bit 0）', font=font(F_BOLD, 19), fill=MUTED)
        moving_dots(base, [(x + 250, y + 162), (x + 356, y + 162)], LIME, t, n=2, speed=110)
    elif step == 1:
        d.text((x + 28, y + 24), 'MODER：2 bit 决定方向', font=font(F_BOLD, 28), fill=CREAM)
        d.text((x + w - 28, y + 34), 'STEP 2', font=font(F_MONO, 19), fill=LIME, anchor='ra')
        items = [('00', '输入', '按键 / 传感器'), ('01', '输出', '驱动 LED / 负载'),
                 ('10', '复用', '交给 UART / SPI'), ('11', '模拟', 'ADC / DAC')]
        for i, (bits, zh, eg) in enumerate(items):
            tx = x + 28 + (i % 2) * 284; ty = y + 96 + (i // 2) * 152
            act = (bits == '01')
            if act:
                card(base, tx, ty, 268, 136, 16, LIME, shadow=False)
            else:
                card(base, tx, ty, 268, 136, 16, (24, 28, 42), outline=LINE, shadow=False)
            d = ImageDraw.Draw(base)
            d.text((tx + 18, ty + 14), bits, font=font(F_MONO, 32), fill=INK if act else CYAN)
            d.text((tx + 96, ty + 16), zh, font=font(F_BOLD, 30), fill=INK if act else CREAM)
            d.text((tx + 20, ty + 82), eg, font=font(F_BOLD, 20), fill=INK if act else (160, 166, 184))
            if act:
                check_icon(d, tx + 234, ty + 42, 15, bg=INK, fg=LIME)
        d = ImageDraw.Draw(base)
        d.text((x + 28, y + 422), 'PD12 设为 01 → 通用输出', font=font(F_BOLD, 24), fill=LIME)
        d.text((x + 28, y + 472), 'GPIOD->MODER |= 1u << 24;', font=font(F_MONO, 21), fill=(210, 214, 228))
        d.text((x + 28, y + 512), '// 每引脚 2 bit；PD12 对应 bit 25:24', font=font(F_BOLD, 19), fill=MUTED)
    elif step == 2:
        d.text((x + 28, y + 24), 'OTYPER / PUPDR：定电气', font=font(F_BOLD, 28), fill=CREAM)
        d.text((x + w - 28, y + 34), 'STEP 3', font=font(F_MONO, 19), fill=LIME, anchor='ra')
        d.text((x + 28, y + 96), 'OTYPER · 输出类型（1 bit / 引脚）', font=font(F_BOLD, 22), fill=MUTED)
        opts1 = [('0 · 推挽', True), ('1 · 开漏', False)]
        for i, (lab, act) in enumerate(opts1):
            tx = x + 28 + i * 284
            if act: card(base, tx, y + 132, 268, 80, 14, LIME, shadow=False)
            else: card(base, tx, y + 132, 268, 80, 14, (24, 28, 42), outline=LINE, shadow=False)
            d = ImageDraw.Draw(base)
            d.text((tx + 134, y + 171), lab, font=font(F_BOLD, 26), fill=INK if act else CREAM, anchor='mm')
        d = ImageDraw.Draw(base)
        d.text((x + 28, y + 238), 'PUPDR · 上下拉（2 bit / 引脚）', font=font(F_BOLD, 22), fill=MUTED)
        opts2 = [('00 无', True), ('01 上拉', False), ('10 下拉', False)]
        for i, (lab, act) in enumerate(opts2):
            tx = x + 28 + i * 190
            if act: card(base, tx, y + 274, 174, 76, 14, LIME, shadow=False)
            else: card(base, tx, y + 274, 174, 76, 14, (24, 28, 42), outline=LINE, shadow=False)
            d = ImageDraw.Draw(base)
            d.text((tx + 87, y + 311), lab, font=font(F_BOLD, 23), fill=INK if act else CREAM, anchor='mm')
        d = ImageDraw.Draw(base)
        d.text((x + 28, y + 390), '本示例：OTYPER=0 推挽，PUPDR=00 无上下拉', font=font(F_BOLD, 21), fill=(170, 176, 194))
        code_comment(d, x + 28, y + 430, 'GPIOD->OTYPER &= ~(1u << 12);', '推挽', 19)
        code_comment(d, x + 28, y + 470, 'GPIOD->PUPDR &= ~(3u << 24);', '无上下拉', 19)
        d.text((x + 28, y + 512), '// 推挽/开漏决定“谁能拉高”', font=font(F_BOLD, 19), fill=MUTED)
    else:
        d.text((x + 28, y + 24), 'BSRR：原子置位 / 复位', font=font(F_BOLD, 28), fill=CREAM)
        d.text((x + w - 28, y + 34), 'STEP 4', font=font(F_MONO, 19), fill=LIME, anchor='ra')
        blend_round(base, (x + 28, y + 100, x + 304, y + 168), 14, (214, 255, 75, 50), (214, 255, 75, 220), 2)
        blend_round(base, (x + 304, y + 100, x + w - 28, y + 168), 14, (255, 107, 74, 40), (255, 107, 74, 210), 2)
        d = ImageDraw.Draw(base)
        d.text((x + 166, y + 134), '低 16 位 · 置高 SET', font=font(F_BOLD, 22), fill=LIME, anchor='mm')
        d.text((x + 444, y + 134), '高 16 位 · 清低 RESET', font=font(F_BOLD, 22), fill=CORAL, anchor='mm')
        rows = [('1u << 12', '置高 PD12（bit 12）', LIME), ('1u << 28', '清低 PD12（12 + 16）', CORAL)]
        for i, (code, desc, col) in enumerate(rows):
            ry = y + 200 + i * 84
            card(base, x + 28, ry, w - 56, 66, 14, (12, 14, 20), outline=LINE, shadow=False)
            d = ImageDraw.Draw(base)
            d.text((x + 48, ry + 18), code, font=font(F_MONO, 25), fill=col)
            d.text((x + 230, ry + 19), desc, font=font(F_BOLD, 23), fill=CREAM)
        d.text((x + 28, y + 394), '写 1 生效，写 0 不影响；单次写入原子完成', font=font(F_BOLD, 22), fill=CREAM)
        code_comment(d, x + 28, y + 444, 'GPIOD->BSRR = 1u << 12;', '置高', 19)
        code_comment(d, x + 28, y + 484, 'GPIOD->BSRR = 1u << 28;', '清低', 19)
        d.text((x + 28, y + 526), '输入数据则读 IDR；输出数据在 ODR', font=font(F_BOLD, 19), fill=MUTED)

def scene8(t, idx):
    base = make_bg('g8', (11, 9, 16), [(1500, 360, 820, PURPLE, 0.11), (260, 840, 780, BLUE, 0.09), (960, 1040, 700, LIME, 0.04)]).copy()
    pill(base, 252, 142, '06 · 寄存器配置四步', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    d.text((96, yh), '配好一个 GPIO，只需四步', font=font(F_BOLD, 76), fill=CREAM)
    active = 0 if t < 1.9 else (1 if t < 4.2 else (2 if t < 6.8 else 3))
    rows = [
        ('1', '开时钟', '第一步，必须先做', [
            ('RCC->AHB1ENR |= 1u << 3;', '打开 GPIOD 时钟')], LIME, 0.2),
        ('2', '选模式 MODER', '2 bit / 引脚', [
            ('GPIOD->MODER |= 1u << 24;', 'PD12 = 输出 (01)')], CYAN, 1.95),
        ('3', '定电气 OTYPER / PUPDR', '推挽·开漏 · 上拉/下拉', [
            ('GPIOD->OTYPER &= ~(1u << 12);', '推挽'),
            ('GPIOD->PUPDR &= ~(3u << 24);', '无上下拉')], CORAL, 4.25),
        ('4', '读写数据 BSRR / IDR', '原子操作', [
            ('GPIOD->BSRR = 1u << 12;', '置高 PD12'),
            ('GPIOD->BSRR = 1u << 28;', '清低 (12+16)')], PURPLE, 6.85),
    ]
    for i, (num, title, tag, codes, col, ts) in enumerate(rows):
        pr = eo(seg(t, ts, ts + 0.42))
        if pr <= 0: continue
        rx = 96; ry = 310 + i * 148 + (1 - pr) * 28; rw, rh = 1080, 132
        act = (i == active)
        card(base, rx, ry, rw, rh, 22, CARD, outline=LIME if act else LINE, width=2 if act else 1, shadow=True, shadow_alpha=110)
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((rx + 22, ry + 22, rx + 76, ry + 76), 14, fill=col)
        d.text((rx + 49, ry + 48), num, font=font(F_BOLD, 28), fill=INK, anchor='mm')
        d.text((rx + 98, ry + 16), title, font=font(F_BOLD, 30), fill=CREAM)
        d.text((rx + rw - 24, ry + 26), tag, font=font(F_BOLD, 20), fill=(150, 156, 175), anchor='ra')
        if len(codes) == 1:
            code_comment(d, rx + 98, ry + 68, codes[0][0], codes[0][1], 22)
        else:
            code_comment(d, rx + 98, ry + 62, codes[0][0], codes[0][1], 21)
            code_comment(d, rx + 98, ry + 94, codes[1][0], codes[1][1], 21)
    reg_panel(base, 1216, 310, 608, 576, active, t)
    return base

# ---------------- Scene 9: Button + LED + Debounce ----------------
def scene9(t, idx):
    base = make_bg('g9', (6, 12, 15), [(300, 420, 760, BLUE, 0.09), (1600, 500, 780, LIME, 0.08), (960, 1040, 680, CYAN, 0.04)]).copy()
    pill(base, 252, 142, '07 · 上手实战', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    fH = font(F_BOLD, 74)
    d.text((96, yh), '按键读入，', font=fH, fill=CREAM)
    x2 = 96 + tw(d, '按键读入，', fH)
    d.text((x2, yh), 'LED 输出', font=fH, fill=LIME)
    pressed = 3.0 < t < 7.4
    idr = 0 if pressed else 1
    debounced_on = 4.25 < t < 7.95
    odr = 1 if debounced_on else 0
    # left wiring card
    x, y, w, h = 96, 310, 840, 580
    card(base, x, y, w, h, 28, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((x + 28, y + 20), '接线：PA0 按键 + PD12 LED', font=font(F_BOLD, 29), fill=CREAM)
    d.text((x + w - 26, y + 30), 'STM32F407 示例', font=font(F_BOLD, 20), fill=MUTED, anchor='ra')
    rail_y = y + 108
    d.line((x + 64, rail_y, x + 730, rail_y), fill=RAIL, width=3)
    d.text((x + 64, rail_y - 26), '3.3V', font=font(F_MONO, 21), fill=RAIL)
    # PA0 branch
    bx = x + 170
    wire(d, [(bx, rail_y), (bx, y + 158)], RAIL, 3)
    resistor_v(base, bx, y + 158, y + 248, RAIL)
    d = ImageDraw.Draw(base)
    d.text((bx + 18, y + 190), '内部上拉', font=font(F_BOLD, 20), fill=CYAN)
    wire(d, [(bx, y + 248), (bx, y + 272)], BLUE, 3)
    dot(d, bx, y + 272, BLUE, 7)
    d.text((bx + 18, y + 254), 'PA0', font=font(F_MONO, 22), fill=BLUE)
    wire(d, [(bx, y + 272), (bx, y + 310)], BLUE, 3)
    switch_box(base, bx, y + 340, pressed, '按键', BLUE)
    d = ImageDraw.Draw(base)
    wire(d, [(bx, y + 370), (bx, y + 405)], BLUE, 3)
    gnd(d, bx, y + 405)
    # PD12 branch
    px = x + 500; py_node = y + 272
    d.text((px, py_node - 48), 'PD12', font=font(F_MONO, 22), fill=LIME, anchor='mm')
    card(base, px - 42, py_node - 28, 84, 56, 14, (24, 28, 40), outline=(120, 150, 90), shadow=False)
    d = ImageDraw.Draw(base)
    d.text((px, py_node), 'OUT', font=font(F_MONO, 20), fill=LIME, anchor='mm')
    wire(d, [(px + 42, py_node), (px + 96, py_node)], RAIL, 3)
    resistor_h(base, px + 96, px + 186, py_node, RAIL)
    d = ImageDraw.Draw(base)
    wire(d, [(px + 186, py_node), (px + 286, py_node)], RAIL, 3)
    d.text((px + 141, py_node - 32), '330Ω', font=font(F_MONO, 20), fill=(210, 214, 226), anchor='mm')
    dot(d, px + 286, py_node, LIME if odr else (120, 130, 150), 7)
    wire(d, [(px + 286, py_node), (px + 286, py_node + 34)], LIME if odr else (110, 118, 136), 3)
    led_icon(base, px + 286, py_node + 62, bool(odr), LIME, 28)
    d = ImageDraw.Draw(base)
    wire(d, [(px + 286, py_node + 90), (px + 286, y + 405)], LIME if odr else (110, 118, 136), 3)
    gnd(d, px + 286, y + 405, LIME if odr else (110, 118, 136))
    d.text((px + 334, py_node + 62), 'LED', font=font(F_BOLD, 22), fill=LIME if odr else MUTED, anchor='lm')
    if odr:
        moving_dots(base, [(px + 42, py_node), (px + 286, py_node), (px + 286, py_node + 62)], LIME, t, n=2, speed=170)
    # dynamic pills
    pill(base, x + 196, y + 480, f'PA0（上拉）= {idr}', font(F_BOLD, 22), (108, 140, 255, 24), BLUE, padx=18, pady=10, outline=(108, 140, 255, 80))
    pill(base, x + 540, y + 480, f'PD12（LED）= {odr}', font(F_BOLD, 22), (214, 255, 75, 22) if odr else (255, 255, 255, 14), LIME if odr else (190, 196, 214), padx=18, pady=10, outline=(214, 255, 75, 80) if odr else (255, 255, 255, 26))
    # code card
    cx0, cy0, cw, ch = 976, 310, 848, 286
    card(base, cx0, cy0, cw, ch, 26, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((cx0 + 28, cy0 + 20), '核心代码', font=font(F_BOLD, 29), fill=CREAM)
    d.text((cx0 + cw - 26, cy0 + 30), '轮询 + 消抖', font=font(F_BOLD, 20), fill=MUTED, anchor='ra')
    code = [
        ('if ((GPIOA->IDR & 1u) == 0) {', '按下 = 0'),
        ('    GPIOD->BSRR = 1u << 12;', '置高，LED 亮'),
        ('} else {', ''),
        ('    GPIOD->BSRR = 1u << 28;', '清低，LED 灭'),
        ('}', ''),
    ]
    for i, (cd, cm) in enumerate(code):
        code_comment(d, cx0 + 30, cy0 + 76 + i * 38, cd, cm, 22)
    # waveform card
    wx, wy, ww, wh = 976, 612, 848, 278
    card(base, wx, wy, ww, wh, 26, CARD, outline=LINE, shadow=True, shadow_alpha=140)
    d = ImageDraw.Draw(base)
    d.text((wx + 28, wy + 20), '按键抖动：先消抖再确认', font=font(F_BOLD, 29), fill=CREAM)
    # traces
    tx0, tx1 = wx + 104, wx + ww - 40
    raw_hi, raw_lo = wy + 104, wy + 132
    deb_hi, deb_lo = wy + 162, wy + 190

    def x_at(u): return tx0 + (tx1 - tx0) * u

    def bounce_state(u, fall_u, rise_u):
        if u < fall_u or u >= rise_u: return 1
        width = 0.10
        if u < fall_u - width / 2: return 1
        if u < fall_u + width / 2:
            return int((u - (fall_u - width / 2)) / (width / 10)) % 2 == 0
        if u < rise_u - width / 2: return 0
        if u < rise_u + width / 2:
            return int((u - (rise_u - width / 2)) / (width / 10)) % 2 == 0
        return 1
    # highlight band for press bounce
    if t > 2.95:
        blend_round(base, (x_at(0.26), wy + 88, x_at(0.48), wy + 206), 10, (255, 107, 74, 18), (255, 107, 74, 70), 1)
        d = ImageDraw.Draw(base)
        d.text((x_at(0.37), wy + 78), '按下瞬间 · 约 10–20ms 抖动', font=font(F_BOLD, 17), fill=CORAL, anchor='mm')
    d.text((wx + 28, (raw_hi + raw_lo) / 2), '原始', font=font(F_BOLD, 20), fill=MUTED, anchor='lm')
    d.text((wx + 28, (deb_hi + deb_lo) / 2), '消抖', font=font(F_BOLD, 20), fill=MUTED, anchor='lm')
    # grid ticks
    for u in (0.0, 0.5, 1.0):
        d.line((x_at(u), wy + 86, x_at(u), wy + 204), fill=(42, 48, 62), width=1)
    pts_raw, pts_deb = [], []
    n = 300
    for i in range(n + 1):
        u = i / n
        st = 1 if bounce_state(u, 0.36, 0.80) else 0
        pts_raw.append((x_at(u), raw_hi if st else raw_lo))
        sde = 0 if (0.42 < u < 0.86) else 1
        pts_deb.append((x_at(u), deb_hi if sde else deb_lo))
    d.line(pts_raw, fill=CORAL, width=3)
    d.line(pts_deb, fill=LIME, width=4)
    # debounce marker
    d.line((x_at(0.42), wy + 86, x_at(0.42), wy + 206), fill=(214, 255, 75, 140), width=2)
    d.text((x_at(0.58), wy + 222), '原始读数会抖 → 延时 10–20ms 再确认', font=font(F_BOLD, 21), fill=(200, 204, 218), anchor='mm')
    d.text((x_at(0.58), wy + 250), '确认后才写 BSRR，LED 才翻转', font=font(F_BOLD, 20), fill=MUTED, anchor='mm')
    return base

# ---------------- Scene 10: Pitfalls ----------------
def scene10(t, idx):
    base = make_bg('g10', (214, 255, 75), [(240, 220, 700, (255, 255, 255), 0.22), (1700, 900, 800, (120, 180, 0), 0.15)], grid=True, grid_rgba=(16, 17, 22, 14)).copy()
    deco = Image.new('RGBA', (W, H), (0, 0, 0, 0)); dd = ImageDraw.Draw(deco)
    for k in range(-2, 12):
        dd.line((k * 190, 0, k * 190 + 460, 460), fill=(16, 17, 22, 18), width=16)
    base.alpha_composite(deco)
    pill(base, 250, 142, '08 · 避坑清单', font(F_BOLD, 25), INK, LIME, padx=24, pady=11)
    p = eo(seg(t, 0.1, 0.55)); d = ImageDraw.Draw(base); yh = 200 + (1 - p) * 50
    d.text((96, yh), 'GPIO 四个坑，一次避开', font=font(F_BOLD, 80), fill=INK)
    d.rounded_rectangle((100, yh + 108, 1000, yh + 124), 8, fill=CORAL)
    pits = [
        ('?', '悬空输入', '电平随机跳 0/1，\n像天线一样收干扰', '加上拉 / 下拉电阻', CORAL),
        ('CLK', '忘记时钟', '外设时钟没开，\n寄存器写了也没反应', '先使能 RCC 时钟', CYAN),
        ('V', '电压不匹配', '3.3V 引脚别乱接 5V，\n除非手册标明 FT', '查数据手册耐压', PURPLE),
        ('I', '电流超限', '单脚拉不动大负载，\n还可能损伤引脚', '用三极管 / MOS 驱动', LIME),
    ]
    for i, (glyph, title, prob, ans, col) in enumerate(pits):
        pr = eo(seg(t, 0.25 + i * 0.4, 0.67 + i * 0.4))
        if pr <= 0: continue
        x = 96 + i * 440; y = 360 + (1 - pr) * 55; w, h = 398, 480
        card(base, x, y, w, h, 26, INK, shadow=True, shadow_alpha=90)
        d = ImageDraw.Draw(base)
        d.text((x + 28, y + 22), f'0{i + 1}', font=font(F_MONO, 26), fill=LIME)
        blend_round(base, (x + w - 98, y + 22, x + w - 26, y + 94), 16, (col[0], col[1], col[2], 30), (col[0], col[1], col[2], 150), 2)
        d = ImageDraw.Draw(base)
        d.text((x + w - 62, y + 57), glyph, font=font(F_MONO if len(glyph) <= 3 else F_BOLD, 25), fill=col, anchor='mm')
        d.text((x + 26, y + 104), title, font=font(F_BOLD, 34), fill=CREAM)
        for li, line in enumerate(prob.split('\n')):
            d.text((x + 26, y + 166 + li * 38), line, font=font(F_BOLD, 23), fill=(196, 200, 216))
        d.line((x + 26, y + 264, x + w - 26, y + 264), fill=(48, 54, 70), width=1)
        pill(base, x + 64, y + 300, '对策', font(F_BOLD, 21), LIME, INK, padx=14, pady=6)
        d = ImageDraw.Draw(base)
        d.text((x + 26, y + 330), ans, font=font(F_BOLD, 28), fill=LIME)
    return base

# ---------------- Scene 11: Recap ----------------
def scene11(t, idx):
    base = make_bg('g11', (10, 10, 16), [(320, 380, 760, BLUE, 0.10), (1600, 720, 780, LIME, 0.07), (960, 1040, 680, PURPLE, 0.04)]).copy()
    pill(base, 250, 142, '09 · 一张图记住', font(F_BOLD, 25), LIME, INK, padx=24, pady=11)
    p = eo(seg(t, 0.08, 0.48)); d = ImageDraw.Draw(base); yh = 190 + (1 - p) * 40
    fH = font(F_BOLD, 74)
    d.text((96, yh), '配 GPIO，先问', font=fH, fill=CREAM)
    x2 = 96 + tw(d, '配 GPIO，先问', fH)
    d.text((x2, yh), '三个问题', font=fH, fill=LIME)
    cards = [
        ('1', '方向：信号往哪走？', BLUE, [
            '读信号 → 输入 Input',
            '驱负载 → 输出 Output',
            '交给外设 → 复用 AF',
            '读电压 → 模拟 ADC'], '先判断信号方向'),
        ('2', '默认电平谁定？', LIME, [
            '上拉 → 空闲为 1',
            '下拉 → 空闲为 0',
            '悬空 → 乱跳，禁止'], 'PUPDR：01 上拉 / 10 下拉'),
        ('3', '高电平谁来拉？', CORAL, [
            '推挽 → 自己拉高、拉低',
            '开漏 → 只拉低，靠外部上拉',
            '线与 / I²C → 开漏 + 上拉'], 'OTYPER：0 推挽 / 1 开漏'),
    ]
    for i, (num, title, col, rows, foot) in enumerate(cards):
        pr = eo(seg(t, 0.2 + i * 0.25, 0.62 + i * 0.25))
        if pr <= 0: continue
        x = 96 + i * 584; y = 300 + (1 - pr) * 50; w, h = 560, 440
        card(base, x, y, w, h, 26, CARD, outline=LINE, shadow=True, shadow_alpha=130)
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((x + 26, y + 24, x + 76, y + 74), 14, fill=col)
        d.text((x + 51, y + 48), num, font=font(F_BOLD, 28), fill=INK, anchor='mm')
        d.text((x + 92, y + 30), title, font=font(F_BOLD, 31), fill=CREAM)
        d.line((x + 26, y + 100, x + w - 26, y + 100), fill=(48, 54, 70), width=1)
        for ri, row in enumerate(rows):
            ry = y + 128 + ri * 58
            d.ellipse((x + 30, ry + 12, x + 44, ry + 26), fill=col)
            d.text((x + 60, ry), row, font=font(F_BOLD, 26), fill=(226, 230, 240))
        d.text((x + 28, y + 390), foot, font=font(F_BOLD, 21), fill=(150, 156, 175))
    # bottom flow
    if t > 1.75:
        fp = eo(seg(t, 1.75, 2.15))
        labels = ['1 开时钟', '2 MODER', '3 OTYPER / PUPDR', '4 IDR / BSRR']
        xs = [210, 600, 990, 1380]
        for i, (lab, bx) in enumerate(zip(labels, xs)):
            by = 780 + (1 - fp) * 24
            card(base, bx, by, 330, 80, 18, (24, 28, 42), outline=(72, 80, 100), shadow=False)
            d = ImageDraw.Draw(base)
            d.text((bx + 165, by + 39), lab, font=font(F_BOLD, 25), fill=CREAM, anchor='mm')
            if i < 3:
                d.text((bx + 360, by + 39), '→', font=font(F_BOLD, 32), fill=LIME, anchor='mm')
    return base

# ---------------- Scene 12: End Card ----------------
def scene12(t, idx):
    base = make_bg('g12', (9, 10, 15), [(960, 300, 820, LIME, 0.10), (280, 860, 780, BLUE, 0.10), (1600, 700, 740, PURPLE, 0.07)]).copy()
    d = ImageDraw.Draw(base)
    # upper arc dots around logo
    for k in range(9):
        ang = math.pi + k * math.pi / 8 + math.sin(t * 0.6) * 0.04
        x = 960 + math.cos(ang) * 160; y = 236 + math.sin(ang) * 160
        d.ellipse((x - 4, y - 4, x + 4, y + 4), fill=(120, 120, 116))
    pl = eob(seg(t, 0.12, 0.55))
    if pl > 0:
        paste_glow(base, 960, 236, 150, LIME)
        vlogo(base, 960, 236, int(124 * (0.7 + 0.3 * pl)), LIME, INK)
    pt = eo(seg(t, 0.28, 0.68))
    if pt > 0:
        d = ImageDraw.Draw(base)
        d.text((960, 400 + (1 - pt) * 30), 'Vibe知识大赏', font=font(F_BOLD, 92), fill=WHITE, anchor='mm')
    ps = eo(seg(t, 0.6, 1.0))
    if ps > 0:
        d = ImageDraw.Draw(base)
        d.text((960, 496 + (1 - ps) * 24), '嵌入式 GPIO · 从 0 和 1 到真实世界', font=font(F_BOLD, 42), fill=LIME, anchor='mm')
    labels = ['模式', '上下拉', '推挽 / 开漏', 'BSRR']
    f = font(F_BOLD, 24)
    d = ImageDraw.Draw(base)
    widths = [d.textlength(l, font=f) + 40 for l in labels]
    gap = 16; total = sum(widths) + gap * (len(labels) - 1)
    cx0 = 960 - total / 2
    for i, (lab, ww) in enumerate(zip(labels, widths)):
        pbadge = eob(seg(t, 0.95 + i * 0.12, 1.3 + i * 0.12))
        if pbadge <= 0: continue
        pill(base, cx0 + ww / 2, 594 + (1 - pbadge) * 20, lab, f, (255, 255, 255, 18), CREAM, padx=20, pady=10, outline=(255, 255, 255, 34))
        cx0 += ww + gap
    pc = eo(seg(t, 1.45, 1.8))
    if pc > 0:
        d = ImageDraw.Draw(base)
        d.text((960, 700), '配乐：vibe小曲 · 下期见', font=font(F_REG, 26), fill=(155, 160, 178), anchor='mm')
    return base

SCENES = [scene1, scene2, scene3, scene4, scene5, scene6, scene7, scene8, scene9, scene10, scene11, scene12]
LIGHT = [False, True, False, False, False, False, False, False, False, True, False, False]

def render_frame(t):
    idx = len(SCENES) - 1
    for i in range(len(SCENE_BOUNDS) - 1):
        if SCENE_BOUNDS[i] <= t < SCENE_BOUNDS[i + 1]:
            idx = i; break
    start = SCENE_BOUNDS[idx]; end = SCENE_BOUNDS[idx + 1]
    local = t - start
    base = SCENES[idx](local, idx)
    draw_topbar(base, idx, len(SCENES), LIGHT[idx])
    draw_progress(base, idx, local, end - start, LIGHT[idx])
    draw_caption(base, idx, local)
    if idx > 0 and local < 0.11:
        a = int(62 * (1 - local / 0.11))
        base.alpha_composite(Image.new('RGBA', (W, H), (255, 255, 255, a)))
    if t < 0.22:
        a = int(255 * (1 - t / 0.22))
        base.alpha_composite(Image.new('RGBA', (W, H), (0, 0, 0, a)))
    if t > DUR - 1.3:
        a = int(255 * cl((t - (DUR - 1.3)) / 1.3))
        base.alpha_composite(Image.new('RGBA', (W, H), (0, 0, 0, a)))
    return base.convert('RGB')

def render_preview(times=None):
    outdir = os.path.join(ROOT, '_preview')
    os.makedirs(outdir, exist_ok=True)
    if times is None:
        times = [2.8, 4.6, 7.4, 11.6, 15.4, 19.8, 24.6, 27.6, 31.6, 36.2, 41.0, 46.0, 48.9, 52.4, 55.8, 58.6, 62.6, 65.4, 70.6, 77.6, 82.0, 84.1]
    imgs = []
    for t in times:
        im = render_frame(t)
        im.save(os.path.join(outdir, f'frame_{t:05.2f}.png'))
        imgs.append((t, im))
    cols = 4; thw, thh, lab = 480, 270, 26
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
        output_params=['-movflags', '+faststart', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-level', '4.1'])
    writer.send(None)
    for i in range(frames):
        t = i / FPS
        writer.send(np.asarray(render_frame(t), dtype=np.uint8))
        if i % 150 == 0:
            print(f'  render {i}/{frames} ({t:.1f}s)', flush=True)
    writer.close()
    print('silent video done', tmp_video)
    if not with_audio:
        shutil.move(tmp_video, out_mp4)
        print('saved', out_mp4); return
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    af = f'afade=t=in:st=0:d=0.35,afade=t=out:st={max(0, duration - 2.2):.2f}:d=2.2,volume=0.82'
    cmd = [ff, '-y', '-i', tmp_video, '-ss', str(BGM_START), '-t', f'{duration:.2f}', '-i', BGM,
           '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100',
           '-af', af, '-t', f'{duration:.2f}', '-movflags', '+faststart', out_mp4]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='ignore')
    print('mux rc', r.returncode, (r.stderr or '')[-400:])
    if r.returncode != 0: raise RuntimeError('ffmpeg mux failed')
    os.remove(tmp_video)
    print('saved', out_mp4)

if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else 'preview'
    if mode == 'preview':
        render_preview()
    elif mode == 'hook':
        encode_video(os.path.join(ROOT, 'GPIO-vibe-promo-hook-10s.mp4'), 10.0, with_audio=True)
    elif mode == 'full':
        encode_video(os.path.join(ROOT, 'GPIO-vibe-promo-16x9.mp4'), DUR, with_audio=True)
    else:
        print('unknown mode', mode)
