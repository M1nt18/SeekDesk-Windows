from pathlib import Path
from PIL import Image


def prepare_square_squircle(source_path: Path) -> Image.Image:
    image = Image.open(source_path).convert('RGBA')
    pixels = image.load()
    width, height = image.size
    min_x, min_y, max_x, max_y = width, height, -1, -1
    for y in range(height):
        for x in range(width):
            r, g, b, a = pixels[x, y]
            if a <= 32:
                pixels[x, y] = (0, 0, 0, 0)
            else:
                na = 255 if a >= 245 else round(((a - 32) / (245 - 32)) * 255)
                pixels[x, y] = (r, g, b, na)
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y
    cropped = image.crop((min_x, min_y, max_x + 1, max_y + 1))
    side = max(cropped.size)
    square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    square.paste(cropped, ((side - cropped.width) // 2, (side - cropped.height) // 2))
    return square


def render_frame(master: Image.Image, size: int, inner: int) -> Image.Image:
    if inner == size:
        return master.resize((size, size), Image.Resampling.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    resized = master.resize((inner, inner), Image.Resampling.LANCZOS)
    pad = (size - inner) // 2
    canvas.paste(resized, (pad, pad))
    return canvas


project = Path(__file__).resolve().parent.parent
target = project / 'build'
target.mkdir(exist_ok=True)
master = prepare_square_squircle(project.parent / 'assets' / 'app-icon.png')
ico_plan = [(16, 16), (20, 20), (24, 24), (32, 30), (40, 38), (48, 46), (64, 60), (128, 120), (256, 240)]
frames = [render_frame(master, size, inner) for size, inner in ico_plan]
frames[-1].save(target / 'icon.ico', format='ICO', append_images=frames[:-1])
frames[-1].save(target / 'icon.png')
print(target / 'icon.ico')
