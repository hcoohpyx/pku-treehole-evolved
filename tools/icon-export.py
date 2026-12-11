"""把主图导出为扩展所需的各尺寸图标。

小尺寸下线稿会糊成一片，所以 32/48 使用二值化渲染保持线条利落，
16 与大尺寸直接使用缩放结果。
"""

from PIL import Image

MASTER = 'assets/icon-master-1024.png'
RED = (134, 0, 4)
WHITE = (255, 255, 255)
BINARY_SIZES = (32, 48)


def render(im: Image.Image, size: int) -> Image.Image:
    small = im.resize((size, size), Image.LANCZOS)
    if size not in BINARY_SIZES:
        return small
    mask = small.convert('L').point(lambda value: 255 if value > 128 else 0)
    return Image.composite(
        Image.new('RGB', (size, size), WHITE),
        Image.new('RGB', (size, size), RED),
        mask,
    )


if __name__ == '__main__':
    master = Image.open(MASTER).convert('RGB')
    for size in (128, 96, 48, 32, 16):
        render(master, size).save(f'public/icons/{size}.png')
    print('icons written')
