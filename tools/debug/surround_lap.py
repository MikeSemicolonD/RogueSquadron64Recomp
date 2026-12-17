"""Where a sound sits on the 4.0 speakers over time, from a 4-channel --dump-pcm capture (front left, front right, rear left, rear right).

python -I tools/debug/surround_lap.py <capture.wav> <start s> <end s> [window s]

Prints each channel's level, the front share and the apparent bearing (0 ahead, 90 right, -90 left, 180 behind) per window.
Exits 1 if the bearing jumps more than 60 degrees between loud windows: a source moving round the listener (the SOUND TEST TIE)
should sweep smoothly, and a mirrored rear pair shows as 90 to 180 degree jumps where it crosses the sides.
"""
import math
import struct
import sys
import wave

MAX_JUMP = 60.0
MIN_LEVEL = 500.0


def windows(path, start, end, step):
    with wave.open(path, 'rb') as w:
        if w.getnchannels() != 4:
            sys.exit('%s has %d channels; capture with SURROUND on' % (path, w.getnchannels()))

        rate = w.getframerate()
        w.setpos(int(start * rate))
        count = min(int((end - start) * rate), w.getnframes() - int(start * rate))
        samples = struct.unpack('<%dh' % (count * 4), w.readframes(count))

    size = int(step * rate)

    for first in range(0, count - size, size):
        levels = []

        for channel in range(4):
            part = samples[first * 4 + channel:(first + size) * 4:4]
            levels.append(math.sqrt(sum(x * x for x in part) / len(part)))

        yield start + first / rate, levels


def measure(path, start, end, step=0.25):
    """Rows (time, FL, FR, RL, RR, front %, bearing), the largest bearing jump between loud windows, and the front share's range over them."""

    rows = []
    last = None
    worst = 0.0
    fronts = []

    for t, (fl, fr, rl, rr) in windows(path, start, end, step):
        power = fl * fl + fr * fr + rl * rl + rr * rr
        front = (fl * fl + fr * fr) / power * 100 if power else 0.0
        bearing = math.degrees(math.atan2((fr * fr + rr * rr) - (fl * fl + rl * rl), (fl * fl + fr * fr) - (rl * rl + rr * rr)))

        rows.append((t, fl, fr, rl, rr, front, bearing))

        if math.sqrt(power) < MIN_LEVEL:
            continue

        if last is not None:
            worst = max(worst, abs((bearing - last + 180) % 360 - 180))

        last = bearing
        fronts.append(front)

    return rows, worst, (min(fronts), max(fronts)) if fronts else (0.0, 0.0)


def after_last_silence(path, step=0.25):
    """The time just after the capture's last quiet window: where the sound test starts once the menus have gone silent."""

    with wave.open(path, 'rb') as w:
        end = w.getnframes() / w.getframerate()

    quiet = [row[0] for row in measure(path, 0.0, end, step)[0] if math.sqrt(sum(v * v for v in row[1:5])) < MIN_LEVEL]

    return quiet[-1] + step if quiet else 0.0


def right_side(rows):
    """The window start where the front right and rear right both carry the most sound: the source at the listener's right."""

    return max(rows, key=lambda row: min(row[2], row[4]))[0]


def rear_lag(path, start, end, step=48, reach=384):
    """How many samples the rear pair trails the front pair, at the best match of the right-hand pair (front right against rear right) over a second
    from start: 0 when they line up. The ear places a sound at the speaker it hears first, so a rear that trails pulls everything to the front."""

    with wave.open(path, 'rb') as w:
        rate = w.getframerate()
        w.setpos(int(start * rate))
        count = min(int(min(end - start, 1.0) * rate), w.getnframes() - int(start * rate))
        samples = struct.unpack('<%dh' % (count * 4), w.readframes(count))

    front = samples[1::4]
    rear = samples[3::4]

    def match(lag):
        a = front[max(0, -lag):len(front) - max(0, lag)]
        b = rear[max(0, lag):len(rear) - max(0, -lag)]
        return sum(x * y for x, y in zip(a, b))

    return max(range(-reach, reach + 1, step), key=match)


def main():
    path, start, end = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
    rows, worst, _ = measure(path, start, end, float(sys.argv[4]) if len(sys.argv) > 4 else 0.25)

    print(' time     FL     FR     RL     RR  front%  bearing')

    for row in rows:
        print('%5.2f %6d %6d %6d %6d  %5.1f  %7.1f' % row)

    lag = rear_lag(path, right_side(rows), end)

    print('largest bearing jump %.1f degrees, rear trails front by %d samples' % (worst, lag))
    sys.exit(1 if worst > MAX_JUMP or lag != 0 else 0)


if __name__ == '__main__':
    main()
