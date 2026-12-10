#!/usr/bin/env python3
"""Re-tone the blue artwork to the writer's palette: beige, ivory and gold (2026-12-10).

    python scripts/warm-art.py

Each picture is gradient-mapped on its own luminance -- its darks to one colour, its middle to
another, its lights to a third -- so every shape, light and shadow survives and only the
temperature changes. NIGHT goes to espresso, amber, gold and ivory: dark, but warm. DAY's blue sky
goes to a sepia-and-ivory daytime, lighter all through. (Sunset was always warm and is left alone.)
The originals are kept as they are; the warm copies sit beside them as *-warm.webp, and those are
what the apps name.

Writes
  mobile/assets/env/bg-night-warm.webp        the sign-in / landing night scene (phone)
  assets/auth-bg-env-night-warm.webp           the same, for the web
  mobile/assets/drawer-night-city-warm.webp    the drawer's night city plate (phone)
  assets/drawer-night-city-warm.webp           the same, for the web
  mobile/assets/env/bg-day-warm.webp           the sign-in / landing day scene (phone)
  assets/auth-bg-env-day-warm.webp             the same, for the web
"""

import numpy as np
from PIL import Image

NIGHT = [
    (0.00, (14, 9, 5)),       # espresso black
    (0.22, (46, 32, 18)),     # leather
    (0.45, (112, 80, 40)),    # bronze
    (0.70, (198, 154, 72)),   # gold
    (1.00, (250, 238, 210)),  # ivory
]
DAY = [
    (0.00, (58, 40, 22)),     # umber
    (0.30, (138, 104, 62)),   # tan
    (0.55, (204, 172, 118)),  # beige-gold
    (0.80, (236, 218, 180)),  # beige
    (1.00, (252, 246, 230)),  # ivory
]


def warm(src, outs, stops):
    im = Image.open(src).convert('RGBA')
    a = np.asarray(im).astype(float)
    lum = (0.2126 * a[:, :, 0] + 0.7152 * a[:, :, 1] + 0.0722 * a[:, :, 2]) / 255.0
    out = np.zeros(a.shape[:2] + (3,))
    for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
        m = (lum >= t0) & (lum <= t1)
        k = ((lum - t0) / (t1 - t0))[m]
        for i in range(3):
            out[:, :, i][m] = c0[i] + (c1[i] - c0[i]) * k
    res = Image.fromarray(np.dstack([out, a[:, :, 3]]).astype('uint8'), 'RGBA')
    for o in outs:
        res.save(o, 'WEBP', quality=88)
        print('wrote', o, res.size)
    return res


if __name__ == '__main__':
    warm('mobile/assets/env/bg-night.webp', ['mobile/assets/env/bg-night-warm.webp', 'assets/auth-bg-env-night-warm.webp'], NIGHT)
    warm('mobile/assets/drawer-night-city.webp', ['mobile/assets/drawer-night-city-warm.webp', 'assets/drawer-night-city-warm.webp'], NIGHT)
    day = warm('mobile/assets/env/bg-day.webp', ['mobile/assets/env/bg-day-warm.webp', 'assets/auth-bg-env-day-warm.webp'], DAY)
    w, h = day.size
    print('day sky (for the browser bar):', '#%02x%02x%02x' % day.convert('RGB').crop((0, 0, w, h // 8)).resize((1, 1), Image.LANCZOS).getpixel((0, 0)))
