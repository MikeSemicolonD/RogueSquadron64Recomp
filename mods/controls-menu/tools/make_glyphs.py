# python -I tools/make_glyphs.py [preview dir]   (from mods/controls-menu)
# Draws the BINDINGS list's original-control glyphs (N64 buttons, 1999 PC keys and mouse) into glyphs/<name>.png, 32 px tall. With a
# preview dir, also writes preview_n64.png and preview_pc.png: each row's strip as the game draws it (RGBA5551), at 3x.
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "glyphs")
FONT = os.path.join(HERE, "..", "..", "..", "lib", "rt64", "src", "contrib", "imgui", "misc", "fonts", "Roboto-Medium.ttf")
SS = 4
H = 32

BLUE = (40, 90, 220)
GREEN = (20, 150, 70)
YELLOW = (240, 185, 30)
RED = (215, 35, 35)
GREY = (150, 155, 165)
DARK = (45, 45, 50)
BLACK = (15, 15, 18)
WHITE = (250, 250, 250)
HI = (70, 140, 255)
KEY_EDGE = (200, 202, 208)
KEY_TOP = (232, 233, 237)


def canvas(w):
    return Image.new("RGBA", (w * SS, H * SS), (0, 0, 0, 0))


def text_mid(d, cx, cy, s, size, fill):
    d.text((cx, cy), s, font=ImageFont.truetype(FONT, size * SS), fill=fill, anchor="mm")


def arrow(d, c, direction, a, fill):
    pts = {"up": [(c[0], c[1] - a), (c[0] - a, c[1]), (c[0] + a, c[1])],
           "down": [(c[0], c[1] + a), (c[0] - a, c[1]), (c[0] + a, c[1])],
           "left": [(c[0] - a, c[1]), (c[0], c[1] - a), (c[0], c[1] + a)],
           "right": [(c[0] + a, c[1]), (c[0], c[1] - a), (c[0], c[1] + a)]}[direction]
    d.polygon(pts, fill=fill)


def disc(d, color):
    c = 16 * SS
    d.ellipse((c - 14 * SS, c - 14 * SS, c + 14 * SS, c + 14 * SS), fill=BLACK)
    d.ellipse((c - 12 * SS, c - 12 * SS, c + 12 * SS, c + 12 * SS), fill=color)


def circle_button(label, color):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    disc(d, color)
    text_mid(d, 16 * SS, 16 * SS + SS // 2, label, 13, WHITE)
    return im


def start_button():
    im = canvas(32)
    d = ImageDraw.Draw(im)
    disc(d, RED)
    text_mid(d, 16 * SS, 16 * SS, "START", 7, WHITE)
    return im


def c_button(direction):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    disc(d, YELLOW)
    c = 16 * SS
    a = 7 * SS
    tri = {"up": [(c, c - a), (c - a, c + a * 0.7), (c + a, c + a * 0.7)],
           "down": [(c, c + a), (c - a, c - a * 0.7), (c + a, c - a * 0.7)],
           "left": [(c - a, c), (c + a * 0.7, c - a), (c + a * 0.7, c + a)],
           "right": [(c + a, c), (c - a * 0.7, c - a), (c - a * 0.7, c + a)]}[direction]
    d.polygon(tri, fill=BLACK)
    return im


def shoulder(label, side):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    x0, y0, x1, y1 = 2 * SS, 8 * SS, 30 * SS, 25 * SS
    r_out, r_in = 10 * SS, 2 * SS

    # The large rounded outer top corner of the N64 shoulder buttons.
    def shape(inset, fill):
        box = (x0 + inset, y0 + inset, x1 - inset, y1 - inset)
        cx = box[0] if side == "l" else box[2] - 2 * r_out
        d.rounded_rectangle(box, radius=r_in, fill=fill)
        d.rectangle((cx, box[1], cx + 2 * r_out, box[1] + r_out), fill=(0, 0, 0, 0))
        d.pieslice((cx, box[1], cx + 2 * r_out, box[1] + 2 * r_out), 180 if side == "l" else 270, 270 if side == "l" else 360, fill=fill)
        if side == "l":
            d.rectangle((cx + r_out, box[1], box[2] - r_in, box[1] + r_out), fill=fill)
        else:
            d.rectangle((box[0] + r_in, box[1], cx + r_out, box[1] + r_out), fill=fill)

    shape(0, BLACK)
    shape(2 * SS, GREY)
    text_mid(d, 16 * SS, 17 * SS, label, 13, DARK)
    return im


def z_button():
    im = canvas(32)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((9 * SS, 2 * SS, 23 * SS, 30 * SS), radius=3 * SS, fill=BLACK)
    d.rounded_rectangle((11 * SS, 4 * SS, 21 * SS, 28 * SS), radius=2 * SS, fill=DARK)
    text_mid(d, 16 * SS, 16 * SS, "Z", 13, WHITE)
    return im


def dpad(direction):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    c = 16 * SS
    w = 6 * SS
    L = 14 * SS
    d.rectangle((c - w - SS, c - L - SS, c + w + SS, c + L + SS), fill=BLACK)
    d.rectangle((c - L - SS, c - w - SS, c + L + SS, c + w + SS), fill=BLACK)
    d.rectangle((c - w + SS, c - L + SS, c + w - SS, c + L - SS), fill=DARK)
    d.rectangle((c - L + SS, c - w + SS, c + L - SS, c + w - SS), fill=DARK)
    off = {"up": (0, -6), "down": (0, 6), "left": (-6, 0), "right": (6, 0)}[direction]
    arrow(d, (c + off[0] * SS, c + off[1] * SS), direction, 5 * SS, HI)
    return im


def stick(direction):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    c = 16 * SS
    v = {"up": (0, -1), "down": (0, 1), "left": (-1, 0), "right": (1, 0)}[direction]

    # The N64 stick from above: its octagonal gate and the cap, with the blue arrow on the cap's rim.
    def octagon(r):
        return [(c + r * math.cos(math.radians(22.5 + 45 * i)), c + r * math.sin(math.radians(22.5 + 45 * i))) for i in range(8)]

    d.polygon(octagon(15.5 * SS), fill=BLACK)
    d.polygon(octagon(13.5 * SS), fill=(80, 82, 90))
    d.ellipse((c - 10 * SS, c - 10 * SS, c + 10 * SS, c + 10 * SS), fill=BLACK)
    d.ellipse((c - 9 * SS, c - 9 * SS, c + 9 * SS, c + 9 * SS), fill=GREY)
    d.ellipse((c - 6.5 * SS, c - 6.5 * SS, c + 6.5 * SS, c + 6.5 * SS), fill=(185, 188, 196))
    arrow(d, (c + v[0] * 7 * SS, c + v[1] * 7 * SS), direction, 6 * SS, HI)
    return im


def key(label, width=32, size=13, sub=None):
    im = canvas(width)
    d = ImageDraw.Draw(im)
    x1 = width * SS - SS
    d.rounded_rectangle((SS, 3 * SS, x1, 29 * SS), radius=3 * SS, fill=BLACK)
    d.rounded_rectangle((3 * SS, 5 * SS, x1 - 2 * SS, 27 * SS), radius=2 * SS, fill=KEY_EDGE)
    d.rounded_rectangle((5 * SS, 6 * SS, x1 - 4 * SS, 24 * SS), radius=2 * SS, fill=KEY_TOP)
    if sub:
        text_mid(d, (width * SS) // 2, 10 * SS, sub, 6, (70, 70, 80))
        text_mid(d, (width * SS) // 2, 18 * SS, label, 11, BLACK)
    else:
        text_mid(d, (width * SS) // 2, 15 * SS, label, size, BLACK)
    return im


def arrow_key(direction):
    im = key("")
    d = ImageDraw.Draw(im)
    # A solid arrow in the key text's black, drawn pointing right in (along, across) units, then turned.
    shape = [(-6, -1.6), (1, -1.6), (1, -4.5), (7, 0), (1, 4.5), (1, 1.6), (-6, 1.6)]
    turn = {"right": lambda a, b: (a, b), "left": lambda a, b: (-a, b), "down": lambda a, b: (b, a), "up": lambda a, b: (b, -a)}[direction]
    cx, cy = 16 * SS, 15 * SS
    d.polygon([(cx + turn(a, b)[0] * SS, cy + turn(a, b)[1] * SS) for a, b in shape], fill=BLACK)
    return im


def mouse(part):
    im = canvas(32)
    d = ImageDraw.Draw(im)
    x0, y0, x1, y1 = 8 * SS, 2 * SS, 24 * SS, 30 * SS
    d.rounded_rectangle((x0, y0, x1, y1), radius=8 * SS, fill=BLACK)
    d.rounded_rectangle((x0 + 2 * SS, y0 + 2 * SS, x1 - 2 * SS, y1 - 2 * SS), radius=6 * SS, fill=KEY_TOP)
    d.line((x0 + 2 * SS, 13 * SS, x1 - 2 * SS, 13 * SS), fill=BLACK, width=2 * SS)
    d.line((16 * SS, y0 + 2 * SS, 16 * SS, 13 * SS), fill=BLACK, width=2 * SS)
    if part == "b1":
        d.rounded_rectangle((x0 + 2 * SS, y0 + 2 * SS, 15 * SS, 12 * SS), radius=5 * SS, fill=HI)
    elif part == "b2":
        d.rounded_rectangle((17 * SS, y0 + 2 * SS, x1 - 2 * SS, 12 * SS), radius=5 * SS, fill=HI)
    else:
        c = (16 * SS, 21 * SS)
        a = 5 * SS
        if part == "y":
            d.rectangle((c[0] - SS, c[1] - a + SS, c[0] + SS, c[1] + a - SS), fill=HI)
            arrow(d, (c[0], c[1] - a + 2 * SS), "up", 3 * SS, HI)
            arrow(d, (c[0], c[1] + a - 2 * SS), "down", 3 * SS, HI)
        else:
            d.rectangle((c[0] - a + SS, c[1] - SS, c[0] + a - SS, c[1] + SS), fill=HI)
            arrow(d, (c[0] - a + 2 * SS, c[1]), "left", 3 * SS, HI)
            arrow(d, (c[0] + a - 2 * SS, c[1]), "right", 3 * SS, HI)
    return im


def sep_or():
    im = canvas(10)
    d = ImageDraw.Draw(im)
    d.polygon([(6.5 * SS, 7 * SS), (9.5 * SS, 7 * SS), (3.5 * SS, 25 * SS), (0.5 * SS, 25 * SS)], fill=WHITE)
    return im


def sep_and():
    im = canvas(12)
    d = ImageDraw.Draw(im)
    d.rectangle((2 * SS, 15 * SS, 10 * SS, 17 * SS), fill=WHITE)
    d.rectangle((5 * SS, 12 * SS, 7 * SS, 20 * SS), fill=WHITE)
    return im


def glyphs():
    g = {
        "n64_a": circle_button("A", BLUE), "n64_b": circle_button("B", GREEN), "n64_z": z_button(), "n64_start": start_button(),
        "n64_l": shoulder("L", "l"), "n64_r": shoulder("R", "r"),
        "key_w": key("W"), "key_s": key("S"), "key_e": key("E"), "key_x": key("X"), "key_f": key("F"), "key_z": key("Z"),
        "key_space": key("SPACE", 52, 10), "key_lalt": key("L ALT", 48, 10), "key_tab": key("TAB", 40, 10), "key_esc": key("ESC", 40, 10),
        "key_tilde": key("~", 32, 16), "key_f1": key("F1", 32, 11), "key_f2": key("F2", 32, 11), "key_f8": key("F8", 32, 11),
        "key_home": key("HOME", 44, 10), "key_end": key("END", 40, 10), "key_del": key("DEL", 40, 10), "key_pgdn": key("PG DN", 48, 10),
        "mouse_b1": mouse("b1"), "mouse_b2": mouse("b2"), "mouse_x": mouse("x"), "mouse_y": mouse("y"),
        "sep_or": sep_or(), "sep_and": sep_and(),
    }

    for d in ("up", "down", "left", "right"):
        g["n64_c_" + d] = c_button(d)
        g["n64_dpad_" + d] = dpad(d)
        g["n64_stick_" + d] = stick(d)
        g["key_" + d] = arrow_key(d)

    for n in "2468":
        g["key_num" + n] = key(n, sub="NUM")

    return {name: im.resize((im.width // SS, H), Image.LANCZOS) for name, im in g.items()}


# The rows the controls_menu.cpp tables give, for the preview: "+" joins with sep_and, otherwise sep_or.
PREVIEW_N64 = [
    ("THRUST", "n64_a"), ("FIRE BLASTERS", "n64_b"), ("BRAKE", "n64_z"), ("ROLL", "n64_r"), ("SWITCH VIEW", "n64_l"),
    ("LOOK AROUND", "n64_c_up"), ("FIRE MODE", "n64_c_down"), ("SECONDARY", "n64_c_left"), ("SPECIAL", "n64_c_right"),
    ("COCKPIT VIEW", "n64_dpad_up"), ("CLOSE VIEW", "n64_dpad_right"), ("STANDARD VIEW", "n64_dpad_down"), ("DROP CAMERA", "n64_dpad_left"),
    ("PITCH DOWN", "n64_stick_up"), ("PITCH UP", "n64_stick_down"), ("TURN LEFT", "n64_stick_left"), ("TURN RIGHT", "n64_stick_right"),
    ("LOOK UP", "n64_c_up + n64_stick_up"), ("LOOK DOWN", "n64_c_up + n64_stick_down"),
    ("LOOK LEFT", "n64_c_up + n64_stick_left"), ("LOOK RIGHT", "n64_c_up + n64_stick_right"),
]
PREVIEW_PC = [
    ("THRUST", "key_w"), ("FIRE BLASTERS", "key_space mouse_b1"), ("BRAKE", "key_s"), ("ROLL", "key_e"), ("SWITCH VIEW", "key_tilde"),
    ("LOOK AROUND", "key_tab"), ("FIRE MODE", "key_x"), ("SECONDARY", "key_lalt mouse_b2"), ("SPECIAL", "key_f"),
    ("COCKPIT VIEW", "key_f8"), ("CLOSE VIEW", "key_f2"), ("STANDARD VIEW", "key_f1"), ("DROP CAMERA", "key_z"),
    ("PITCH DOWN", "key_up key_num8 mouse_y"), ("PITCH UP", "key_down key_num2 mouse_y"),
    ("TURN LEFT", "key_left key_num4 mouse_x"), ("TURN RIGHT", "key_right key_num6 mouse_x"),
    ("LOOK UP", "key_home"), ("LOOK DOWN", "key_end"), ("LOOK LEFT", "key_del"), ("LOOK RIGHT", "key_pgdn"),
]


def strip(g, spec):
    ims = []
    join = "sep_or"

    for word in spec.split():
        if word == "+":
            join = "sep_and"
            continue
        if ims:
            ims.append(g[join])
            join = "sep_or"
        ims.append(g[word])

    s = Image.new("RGBA", (sum(i.width for i in ims), H), (0, 0, 0, 0))
    x = 0

    for i in ims:
        s.alpha_composite(i, (x, 0))
        x += i.width

    return quantize(s)


# As the game stores it: one bit of alpha, five bits of each color.
def quantize(im):
    out = im.copy()
    px = out.load()

    for y in range(out.height):
        for x in range(out.width):
            r, g, b, a = px[x, y]
            px[x, y] = (0, 0, 0, 0) if a < 128 else ((r >> 3) * 255 // 31, (g >> 3) * 255 // 31, (b >> 3) * 255 // 31, 255)

    return out


def sheet(g, rows, title, path, zoom=3):
    strips = [(name, strip(g, spec)) for name, spec in rows]
    label_w = 150
    pitch = H * zoom + 8
    im = Image.new("RGBA", (label_w + max(s.width for _, s in strips) * zoom + 20, 40 + pitch * len(strips)), (24, 26, 30, 255))
    d = ImageDraw.Draw(im)
    d.text((10, 10), title, font=ImageFont.truetype(FONT, 18), fill=(230, 230, 230))

    for i, (name, s) in enumerate(strips):
        y = 40 + i * pitch
        d.text((10, y + pitch // 2 - 8), name, font=ImageFont.truetype(FONT, 14), fill=(200, 210, 220))
        im.alpha_composite(s.resize((s.width * zoom, s.height * zoom), Image.NEAREST), (label_w, y))

    im.save(path)


def main():
    g = glyphs()
    os.makedirs(OUT, exist_ok=True)

    for name, im in g.items():
        im.save(os.path.join(OUT, name + ".png"), optimize=True)

    if len(sys.argv) > 1:
        os.makedirs(sys.argv[1], exist_ok=True)
        sheet(g, PREVIEW_N64, "N64 (gamepad, VR), shown 3x", os.path.join(sys.argv[1], "preview_n64.png"))
        sheet(g, PREVIEW_PC, "1999 PC (keyboard and mouse, joystick), shown 3x", os.path.join(sys.argv[1], "preview_pc.png"))

    print(f"{len(g)} glyphs in {os.path.normpath(OUT)}")


main()
