from pathlib import Path
from PIL import Image
import colorsys


def render_frame(master: Image.Image, size: int, inner: int) -> Image.Image:
    if inner == size:
        return master.resize((size, size), Image.Resampling.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    resized = master.resize((inner, inner), Image.Resampling.LANCZOS)
    pad = (size - inner) // 2
    canvas.paste(resized, (pad, pad))
    return canvas


root = Path(__file__).resolve().parent.parent
source = Image.open(root / 'build/icon.png').convert('RGBA').resize((256, 256), Image.Resampling.LANCZOS)
out = root / 'public/brands'
out.mkdir(exist_ok=True)
ico_plan = [(16, 16), (20, 20), (24, 24), (32, 30), (40, 38), (48, 46), (64, 60), (128, 120), (256, 240)]
for brand, hue in {'blue': 218, 'teal': 173, 'green': 136, 'purple': 264, 'orange': 34, 'red': 6}.items():
    result = source.copy()
    pixels = []
    for r, g, b, a in source.getdata():
        if a == 0:
            pixels.append((0, 0, 0, 0))
            continue
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if s > 0.12:
            r, g, b = [round(c * 255) for c in colorsys.hsv_to_rgb(((h * 360 + hue - 218) % 360) / 360, s, v)]
        pixels.append((r, g, b, a))
    result.putdata(pixels)
    result.save(out / (brand + '.png'))
    frames = [render_frame(result, size, inner) for size, inner in ico_plan]
    frames[-1].save(out / (brand + '.ico'), format='ICO', append_images=frames[:-1])
print('Generated six running application icons (PNG + multi-DPI ICO)')
