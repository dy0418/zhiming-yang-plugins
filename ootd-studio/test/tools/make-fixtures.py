# Regenerates the binary fixtures in test/fixtures with Pillow (libjpeg). Run once when a
# fixture has to change; the test suite itself never needs Pillow.
#   zcode-python.exe test/tools/make-fixtures.py
import json
import os

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "fixtures")


def pattern(w, h, channels=3):
    """Deterministic test picture: gradients, stripes, a disc and sharp edges."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    r = (x * 255 / max(1, w - 1)).astype(np.uint8)
    g = (y * 255 / max(1, h - 1)).astype(np.uint8)
    b = ((x + y) * 255 / max(1, w + h - 2)).astype(np.uint8)
    disc = (x - w * 0.3) ** 2 + (y - h * 0.5) ** 2 < (min(w, h) * 0.22) ** 2
    r[disc] = 255 - r[disc]
    g[:, ::7] = 255
    img = np.stack([r, g, b], axis=-1)
    return img if channels == 3 else img[..., 1]


def dump(im, name, sixteen=False):
    if sixteen:
        # Pillow's convert("RGB") clips 16-bit values; the meaningful 8-bit form is the high byte.
        rgb = np.repeat(((np.asarray(im).astype(np.uint16) >> 8).astype(np.uint8))[..., None], 3, axis=2)
    else:
        rgb = np.asarray(im.convert("RGB")).astype(np.uint8)
    rgb.tofile(os.path.join(OUT, name + ".rgb"))
    return [int(rgb.shape[1]), int(rgb.shape[0])]


def main():
    os.makedirs(OUT, exist_ok=True)
    index = {}
    base = Image.fromarray(pattern(40, 24))
    for name, kwargs in (("rgb444", {"subsampling": 0}), ("rgb422", {"subsampling": 1}), ("rgb420", {"subsampling": 2})):
        base.save(os.path.join(OUT, name + ".jpg"), quality=95, **kwargs)
        index[name] = dump(Image.open(os.path.join(OUT, name + ".jpg")), name)
    Image.fromarray(pattern(40, 24, 1)).save(os.path.join(OUT, "gray.jpg"), quality=95)
    index["gray"] = dump(Image.open(os.path.join(OUT, "gray.jpg")), "gray")
    Image.fromarray(pattern(48, 32)).save(os.path.join(OUT, "restart.jpg"), quality=90, subsampling=2, restart_marker_blocks=1)
    index["restart"] = dump(Image.open(os.path.join(OUT, "restart.jpg")), "restart")
    # Sizes that are not a whole number of MCUs: the encoder pads with blocks the decoder must read past.
    for name, (w, h), sub in (("odd444", (37, 23), 0), ("odd422", (45, 27), 1), ("odd420", (41, 25), 2)):
        Image.fromarray(pattern(w, h)).save(os.path.join(OUT, name + ".jpg"), quality=92, subsampling=sub)
        index[name] = dump(Image.open(os.path.join(OUT, name + ".jpg")), name)
    Image.fromarray(pattern(48, 32)).save(os.path.join(OUT, "even422.jpg"), quality=92, subsampling=1)
    index["even422"] = dump(Image.open(os.path.join(OUT, "even422.jpg")), "even422")
    Image.fromarray(pattern(9, 5)).save(os.path.join(OUT, "tiny-picture.jpg"), quality=92, subsampling=2)
    index["tiny-picture"] = dump(Image.open(os.path.join(OUT, "tiny-picture.jpg")), "tiny-picture")
    base.save(os.path.join(OUT, "progressive.jpg"), quality=90, progressive=True)
    data = open(os.path.join(OUT, "rgb444.jpg"), "rb").read()
    open(os.path.join(OUT, "truncated.jpg"), "wb").write(data[: int(len(data) * 0.62)])
    open(os.path.join(OUT, "tiny.jpg"), "wb").write(data[:40])

    rgba = np.dstack([pattern(32, 16), np.full((16, 32), 200, np.uint8)])
    Image.fromarray(rgba, "RGBA").save(os.path.join(OUT, "rgba.png"))
    index["rgba"] = dump(Image.open(os.path.join(OUT, "rgba.png")), "rgba")
    pal = Image.fromarray(pattern(32, 16)).convert("P", palette=Image.ADAPTIVE, colors=32)
    pal.save(os.path.join(OUT, "palette.png"))
    index["palette"] = dump(Image.open(os.path.join(OUT, "palette.png")), "palette")
    Image.fromarray(pattern(32, 16, 1).astype(np.uint16) * 257).save(os.path.join(OUT, "gray16.png"))
    index["gray16"] = dump(Image.open(os.path.join(OUT, "gray16.png")), "gray16", sixteen=True)
    Image.fromarray(pattern(32, 16)).save(os.path.join(OUT, "interlaced.png"), interlace=True)
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1)
    print("fixtures written:", sorted(os.listdir(OUT)))


if __name__ == "__main__":
    main()
