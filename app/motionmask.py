"""运动蒙版（2026-11-26 用户定）：一个沿关键帧移动的矩形空区，用来往视频里加会动的东西（框里 H3 照物体描述画）。

图层字段：
- motion = True（蒙版图层：隐藏 + 锁定，同「空区蒙版」）
- track = [{f, x, y, w, h, ease}]：关键帧（帧号、框中心、宽高，原视频像素）。ease ∈ EASES，管从这个关键帧出去 / 进来那一段的快慢：
  linear = 匀速，in = 缓入（快到这个关键帧时慢下来），out = 缓出（离开这个关键帧时慢慢起步），inout = 两头都慢。
- desc：物体描述（英文），生成时写进 H3 提示词（repair_prompt），这一块不问 Qwen-VL。

插值：中心走 Catmull-Rom（经过每个关键帧），宽高线性，都用缓动后的时间。帧范围 = 第一个到最后一个关键帧，范围外没有框。
遮罩按 track 生成后存成普通图层遮罩（Project.save_masks），下游（分区、叠加层、粗剪、首帧底图、时间轴）都照常读 p.masks()。"""
import numpy as np

EASES = ("linear", "in", "out", "inout")
MIN_SIZE = 8


def clean_track(track, n, W, H):
    """校验 + 规整：帧号在 0..n-1、同一帧只留最后一个、按帧排序；框至少 MIN_SIZE。不合格抛 ValueError。"""
    if not isinstance(track, list) or not track:
        raise ValueError("运动蒙版至少要有一个关键帧")
    out = {}
    for k in track:
        try:
            f = int(round(float(k["f"])))
            x, y, w, h = (float(k[c]) for c in ("x", "y", "w", "h"))
        except (KeyError, TypeError, ValueError):
            raise ValueError("关键帧格式不对")
        if not 0 <= f < n:
            raise ValueError(f"关键帧的帧号要在 0–{n - 1} 之间")
        if not all(np.isfinite([x, y, w, h])):
            raise ValueError("关键帧格式不对")
        ease = k.get("ease") if k.get("ease") in EASES else "linear"
        out[f] = dict(f=f, x=round(x, 1), y=round(y, 1), w=round(max(MIN_SIZE, min(w, 4 * W)), 1),
                      h=round(max(MIN_SIZE, min(h, 4 * H)), 1), ease=ease)
    return [out[f] for f in sorted(out)]


def _eased(u, slow_start, slow_end):
    if slow_start and slow_end:
        return u * u * (3 - 2 * u)
    if slow_start:
        return u * u
    if slow_end:
        return 1 - (1 - u) ** 2
    return u


def box_at(track, t):
    """第 t 帧的框 (cx, cy, w, h)；不在关键帧范围里 = None。"""
    if not track or t < track[0]["f"] or t > track[-1]["f"]:
        return None
    if len(track) == 1 or t == track[-1]["f"]:
        k = track[-1] if t == track[-1]["f"] else track[0]
        return k["x"], k["y"], k["w"], k["h"]
    i = max(j for j in range(len(track) - 1) if track[j]["f"] <= t)
    a, b = track[i], track[i + 1]
    u = (t - a["f"]) / (b["f"] - a["f"])
    u = _eased(u, a["ease"] in ("out", "inout"), b["ease"] in ("in", "inout"))
    p = [np.array([track[j]["x"], track[j]["y"]]) for j in (max(i - 1, 0), i, i + 1, min(i + 2, len(track) - 1))]
    c = 0.5 * (2 * p[1] + (-p[0] + p[2]) * u + (2 * p[0] - 5 * p[1] + 4 * p[2] - p[3]) * u ** 2 + (-p[0] + 3 * p[1] - 3 * p[2] + p[3]) * u ** 3)
    return float(c[0]), float(c[1]), a["w"] + (b["w"] - a["w"]) * u, a["h"] + (b["h"] - a["h"]) * u


def rect_at(track, t, W, H):
    """第 t 帧框的像素范围 (x0, y0, x1, y1)（裁在画面里）；没有框或框整个在画面外 = None。"""
    b = box_at(track, t)
    if b is None:
        return None
    cx, cy, w, h = b
    x0, y0 = int(round(max(0, cx - w / 2))), int(round(max(0, cy - h / 2)))
    x1, y1 = int(round(min(W, cx + w / 2))), int(round(min(H, cy + h / 2)))
    return (x0, y0, x1, y1) if x1 > x0 and y1 > y0 else None


def masks(track, n, W, H):
    """整段遮罩 (n, H, W) bool。"""
    m = np.zeros((n, H, W), bool)
    for t in range(n):
        r = rect_at(track, t, W, H)
        if r:
            m[t, r[1]:r[3], r[0]:r[2]] = True
    return m


def apply(p, o, track):
    """改 track：规整后按它重新生成这个图层的遮罩（新 mask id，旧文件没人用就删），更新帧范围和外框。返回规整后的 track。"""
    from project import frame_bboxes
    n, W, H = p.data["n"], p.data["w"], p.data["h"]
    track = clean_track(track, n, W, H)
    m = masks(track, n, W, H)
    if not m.any():
        raise ValueError("运动蒙版的框都在画面外")
    old = o.get("mask")
    o["mask"] = p.save_masks(m)
    o["track"] = track
    idx = np.nonzero(m.reshape(n, -1).any(1))[0]
    ys, xs = np.nonzero(m.any(0))
    o.update(start=int(idx[0]), end=int(idx[-1]), bbox=[int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], bboxes=frame_bboxes(m))
    if old and not any(x.get("mask") == old for x in p.data["objects"]):
        try:
            (p.root / "masks" / f"{old}.npz").unlink(missing_ok=True)
        except OSError:
            pass
    return track
