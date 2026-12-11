"""从 F 版图标出发，只重绘树干为直线棱角的漏斗，其余像素保持不变。"""

import colorsys
import statistics
from PIL import Image, ImageChops, ImageDraw

SOURCE = 'vibe_images/icon-concept-f-leaf-crown_1796970988267_6ce3fb23.png'
MASTER = 'assets/icon-master-1024.png'
REFERENCE_RED = (155, 0, 0)

# 漏斗轮廓：左上口 -> 右上口 -> 直边收口 -> 出料管 -> 管底
FUNNEL = [
    (398, 486),
    (630, 486),
    (558, 745),
    (558, 895),
    (468, 895),
    (468, 745),
]
SPOUT_TOP = 745
SPOUT_BOTTOM = 895
ERASE_BOTTOM = 891
MOUTH_LEFT, MOUTH_RIGHT = 398, 630
SPOUT_LEFT, SPOUT_RIGHT = 468, 558
TOP_ROW = 486


def funnel_span(row: int) -> tuple[float, float] | None:
    if row < TOP_ROW or row > SPOUT_BOTTOM:
        return None
    if row <= SPOUT_TOP:
        ratio = (row - TOP_ROW) / (SPOUT_TOP - TOP_ROW)
        left = MOUTH_LEFT + (SPOUT_LEFT - MOUTH_LEFT) * ratio
        right = MOUTH_RIGHT + (SPOUT_RIGHT - MOUTH_RIGHT) * ratio
    else:
        left, right = SPOUT_LEFT, SPOUT_RIGHT
    return left, right


def white_runs(px, row: int, x_from: int, x_to: int) -> list[tuple[int, int]]:
    runs = []
    start = None
    for x in range(x_from, x_to + 1):
        r, g, b = px[x, row]
        if r > 205 and g > 195 and b > 195:
            if start is None:
                start = x
        elif start is not None:
            runs.append((start, x - 1))
            start = None
    if start is not None:
        runs.append((start, x_to))
    return runs


def run_containing(runs: list[tuple[int, int]], x: int) -> tuple[int, int] | None:
    for start, end in runs:
        if start <= x <= end:
            return start, end
    return None


def match_reference_red(im: Image.Image) -> Image.Image:
    px = im.load()
    w, h = im.size
    values = []
    for y in range(0, h, 4):
        for x in range(0, w, 4):
            r, g, b = px[x, y]
            hue, sat, val = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if sat > 0.35 and (hue < 0.06 or hue > 0.95):
                values.append(val)
    base = statistics.median(values)
    target = REFERENCE_RED[0] / 255

    out = Image.new('RGB', (w, h))
    out_px = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            hue, sat, val = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if sat > 0.30 and (hue < 0.06 or hue > 0.95):
                scaled = min(1.0, val * (target / base))
                out_px[x, y] = tuple(
                    int(round(c * 255)) for c in colorsys.hsv_to_rgb(0.0, 1.0, scaled)
                )
            else:
                out_px[x, y] = (r, g, b)
    return out


def build() -> Image.Image:
    base = Image.open(SOURCE).convert('RGB')
    w, h = base.size
    px = base.load()

    mask = Image.new('L', (w, h), 0)
    ImageDraw.Draw(mask).polygon(FUNNEL, fill=255)

    # 1) 擦除旧树干在直线边缘之外的弧形外沿
    for row in range(TOP_ROW, ERASE_BOTTOM + 1):
        span = funnel_span(row)
        if span is None:
            continue
        left, right = span
        runs = white_runs(px, row, 330, 700)
        trunk = run_containing(runs, 512)
        if trunk is None:
            continue
        old_left, old_right = trunk
        erase = []
        if left > old_left:
            erase.append((old_left, int(left)))
        if right < old_right:
            erase.append((int(right) + 1, old_right))
        for start, end in erase:
            if start > end:
                continue
            sample = None
            for candidate in (start - 40, end + 40, start - 90, end + 90):
                if 0 <= candidate < w:
                    r, g, b = px[candidate, row]
                    if r < 200 and g < 120:
                        sample = (r, g, b)
                        break
            if sample is None:
                sample = px[20, row]
            for x in range(start, end + 1):
                px[x, row] = sample

    # 2) 用带纸纹的白色绘制直线漏斗
    grain = Image.effect_noise((w, h), 1.7).point(lambda v: v - 128)
    fill = ImageChops.add(Image.new('RGB', (w, h), (250, 250, 248)), grain.convert('RGB'))
    composed = Image.composite(fill, base, mask)
    composed_px = composed.load()
    for y in range(h):
        for x in range(w):
            if mask.getpixel((x, y)):
                r, g, b = composed_px[x, y]
                if r > 205 and g > 195 and b > 195:
                    composed_px[x, y] = (r, g, b)
    return composed


if __name__ == '__main__':
    result = build()
    result = match_reference_red(result)
    result.save(MASTER)
    for size in (128, 96, 48, 32, 16):
        result.resize((size, size), Image.LANCZOS).save(f'public/icons/{size}.png')
    print('master and icons written')
