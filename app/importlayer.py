"""导入素材（2026-11-25 用户定）：把外部的视频 / 图片序列 / 单张图做成一个图层，和 SAM 识别出来的图层一样用
（移动、缩放、前后顺序、主体轮廓重绘、扩绘区…），区别只是：颜色来自它自己的视频，原片里没有它（不留原位置空洞）。

两种素材：
  - 带透明通道（ProRes 4444、带 alpha 的 webm、PNG 序列 / PNG）：直接用透明通道当遮罩和柔边。
  - 普通视频 / 绿幕：先换算好，再在它上面跑 SAM（文字提示），可选 MatAnyone2 柔边；颜色匹配（线性 RGB 每通道增益）默认开。

导入时一次换算成项目的样子，之后的代码都不用管素材原来多大多长：
  - 帧率换成项目的；按比例缩放、放在画面中间（去了黑边就放在黑边里面那块）。
  - 时间：项目第 start 帧出现；素材播完后 hide = 消失（默认）/ hold = 停在最后一帧 / loop = 循环。
  - 存成 masks/src_<sid>.mp4（项目大小、项目帧数，没出现的帧涂灰）+ 普通的遮罩 npz + 柔边 alpha npz。
"""
import json
import re
import subprocess
import uuid
from pathlib import Path

import cv2
import numpy as np

from project import FFMPEG, FFPROBE, frame_at, write_video

TAILS = ("hide", "hold", "loop")
GAIN = (0.5, 2.0)                                       # 颜色匹配每个通道的增益上下限
IMAGE_EXT = {".png", ".webp", ".tif", ".tiff", ".jpg", ".jpeg", ".bmp", ".exr"}
ALPHA_FMT = re.compile(r"^(yuva|rgba|bgra|argb|abgr|gbrap|ya\d|pal8)")


def _run(cmd):
    return subprocess.run(cmd, capture_output=True, check=True)


def _sequence(path):
    """选了 xxx_0001.png 这种文件：同一文件夹里同前缀、同位数的编号文件 ≥ 2 个 = 图片序列。返回 (ffmpeg 输入模式, 起始编号, 张数) 或 None。"""
    m = re.fullmatch(r"(.*?)(\d+)", path.stem)
    if not m:
        return None
    pre, digits = m.group(1), m.group(2)
    pat = re.compile(re.escape(pre) + r"(\d{%d})" % len(digits) + re.escape(path.suffix) + "$", re.I)
    nums = sorted(int(mm.group(1)) for f in path.parent.iterdir() for mm in [pat.match(f.name)] if mm)
    if len(nums) < 2:
        return None
    a = nums[0]
    k = 0
    while k < len(nums) and nums[k] == a + k:            # 只要从第一个开始连续的那一段
        k += 1
    return str(path.parent / f"{pre}%0{len(digits)}d{path.suffix}"), a, k


def probe(path):
    """素材信息：kind（video / seq / image）、宽、高、fps（图片 = None）、帧数、有没有透明通道。"""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(str(path))
    seq = _sequence(path) if path.suffix.lower() in IMAGE_EXT else None
    src = seq[0] if seq else str(path)
    pre = ["-start_number", str(seq[1])] if seq else []
    out = _run([FFPROBE, "-v", "error", *pre, "-select_streams", "v:0", "-count_packets",
                "-show_entries", "stream=width,height,r_frame_rate,nb_read_packets,pix_fmt,codec_name:stream_tags=alpha_mode",
                "-of", "json", src]).stdout
    s = json.loads(out.decode("utf-8", "replace"))["streams"][0]
    codec, fmt = s.get("codec_name", ""), s.get("pix_fmt", "")
    webm_alpha = str((s.get("tags") or {}).get("alpha_mode", "")) == "1"   # vp8 / vp9 的透明通道：pix_fmt 写 yuv420p，要看这个标记
    if path.suffix.lower() in IMAGE_EXT:
        kind, fps, n = ("seq", None, seq[2]) if seq else ("image", None, 1)
    else:
        num, den = s["r_frame_rate"].split("/")
        kind, fps, n = "video", float(num) / float(den), int(s.get("nb_read_packets") or 0)
    info = dict(kind=kind, w=int(s["width"]), h=int(s["height"]), fps=fps, n=n, codec=codec, pix_fmt=fmt,
                alpha=bool(ALPHA_FMT.match(fmt)) or webm_alpha, webm_alpha=webm_alpha,
                input=src, start_number=seq[1] if seq else None, name=path.name)
    info["crop"] = (0, 0)
    if info["alpha"]:                                    # 格式带 alpha 不等于真有透明的地方（普通 PNG 截图、GIF 常是整张不透明）：看前几帧
        frames, _ = decode(info, fps or 24, (0, 0, min(info["w"], 320), min(info["h"], 320)), 3)
        info["alpha"] = any((f[..., 3] < 250).any() for f in frames)
    if not info["alpha"] and kind == "video" and n > 0:  # 电影的上下黑边不算素材画面（不然黑边也跟着缩放，人变小）
        from plate import detect_letterbox
        info["crop"] = detect_letterbox([frame_at(path, round(k * (n - 1) / 7)) for k in range(8)])
    return info


def fit_box(p):
    """素材默认放在哪：画面（去了黑边就是黑边里面那块）。返回 (x, y, w, h)。"""
    W, H = p.data["w"], p.data["h"]
    cr = p.crop_rows()
    return (0, cr[0], W, cr[1] - cr[0]) if cr else (0, 0, W, H)


def decode(info, fps, box, max_frames):
    """解码成 RGBA，帧率换成项目的，按比例缩放进 box（不裁）。返回 (帧列表 (sh, sw, 4) uint8, 缩放后的宽高)。"""
    bw, bh = box[2], box[3]
    t, b = info.get("crop") or (0, 0)
    ih = info["h"] - t - b
    k = min(bw / info["w"], bh / ih)
    sw, sh = max(2, int(round(info["w"] * k)) // 2 * 2), max(2, int(round(ih * k)) // 2 * 2)
    cmd = [FFMPEG, "-v", "error"]
    if info["webm_alpha"]:                               # ffmpeg 自带的 vp9 解码器会丢掉透明通道
        cmd += ["-c:v", "libvpx-vp9" if info["codec"] == "vp9" else "libvpx"]
    if info["kind"] == "seq":
        cmd += ["-framerate", str(fps), "-start_number", str(info["start_number"])]
    cmd += ["-i", info["input"]]
    vf = f"scale={sw}:{sh}:flags=lanczos"
    if t or b:
        vf = f"crop=iw:{ih}:0:{t}," + vf
    if info["kind"] == "video":
        vf = f"fps={fps}," + vf
    cmd += ["-vf", vf, "-frames:v", str(max(1, int(max_frames))), "-f", "rawvideo", "-pix_fmt", "rgba", "-"]
    raw = _run(cmd).stdout
    a = np.frombuffer(raw, np.uint8)
    m = len(a) // (sw * sh * 4)
    if not m:
        raise ValueError("读不出这个素材的画面")
    a = a[:m * sw * sh * 4].reshape(m, sh, sw, 4)
    return [a[i] for i in range(m)], (sw, sh)


def bleed(rgb, a):
    """透明的地方填上旁边的颜色（贴图层时边缘模糊 5×5、h264 的色度也会往外渗：不填就是一圈黑边）。"""
    m = (a > 127).astype(np.float32)
    if m.all() or not m.any():
        return rgb
    num = cv2.GaussianBlur(rgb.astype(np.float32) * m[..., None], (0, 0), 6)
    den = cv2.GaussianBlur(m, (0, 0), 6)[..., None]
    fill = np.where(den > 1e-3, num / np.maximum(den, 1e-3), rgb.astype(np.float32))
    return np.where(m[..., None] > 0, rgb, fill.clip(0, 255).astype(np.uint8)).astype(np.uint8)


def _lin(x):
    x = x.astype(np.float32) / 255.0
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def _srgb(x):
    x = np.clip(x, 0, 1)
    return (np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055) * 255 + 0.5).astype(np.uint8)


def _lin_mean(frames):
    return np.mean([_lin(cv2.resize(f, (max(1, f.shape[1] // 4), max(1, f.shape[0] // 4)), interpolation=cv2.INTER_AREA))
                    .reshape(-1, 3).mean(0) for f in frames], 0) + 1e-6


def color_matcher(src_frames, dst_frames):
    """线性 RGB 每通道增益（灰世界：像改曝光 + 白平衡），把素材整段的平均颜色换成项目视频整段的（整段同一个变换，不闪）。
    2026-11-26 用户定，代替 Reinhard LAB：Reinhard 按整段的均值 / 反差平移缩放，暖光室内 → 雪地街道时黑狗 L 25 → 0
    成剪影；增益是乘法，黑的还是黑、细节留着（对比 temp/importtest2/cm_compare.jpg）。增益限在 GAIN 里。"""
    gain = np.clip(_lin_mean(dst_frames) / _lin_mean(src_frames), *GAIN).astype(np.float32)

    def apply(rgb):
        return _srgb(_lin(rgb) * gain)
    return apply, gain


def time_map(n, m, start, tail):
    """项目第 i 帧用素材第几帧（None = 这一帧没有它）。"""
    out = []
    for i in range(n):
        j = i - start
        if j < 0:
            out.append(None)
        elif j < m:
            out.append(j)
        elif tail == "hold":
            out.append(m - 1)
        elif tail == "loop":
            out.append(j % m)
        else:
            out.append(None)
    return out


def build(p, path, opts, engine, log=print):
    """导入一个素材，建成图层。opts：start（项目第几帧出现）、tail、text（普通视频要抠的东西）、matte、color_match、name。"""
    n, W, H, fps = p.data["n"], p.data["w"], p.data["h"], p.data["fps"]
    vid = p.data["current"]
    info = probe(path)
    start = min(max(int(opts.get("start") or 0), 0), n - 1)
    tail = opts.get("tail") if opts.get("tail") in TAILS else ("hold" if info["kind"] == "image" else "hide")
    text = str(opts.get("text") or "").strip()
    if not info["alpha"] and not text:
        raise ValueError("这个素材没有透明通道：要写要抠的东西（比如 person / cat），用 SAM 识别出来")
    size = f"{info['fps']:.3g} fps、{info['n']} 帧" if info["fps"] else f"{info['n']} 张"
    log(f"导入素材「{info['name']}」：{info['w']}×{info['h']}，{size}，{'有透明通道' if info['alpha'] else '没有透明通道（用 SAM 抠）'}")
    box = fit_box(p)
    frames, (sw, sh) = decode(info, fps, box, n - start)
    m = len(frames)
    ox, oy = box[0] + (box[2] - sw) // 2, box[1] + (box[3] - sh) // 2
    after = {"hide": "播完消失", "hold": "播完停在最后一帧", "loop": "播完循环"}[tail]
    if any(info["crop"]):
        log(f"  去掉素材上下黑边 {info['crop'][0]} / {info['crop'][1]} 行")
    log(f"  换算成项目的样子：{m} 帧（{fps:.3g} fps），缩放到 {sw}×{sh}，放在画面中间；项目第 {start} 帧出现，{after}")

    def canvas(img, fill):
        c = np.full((H, W) + img.shape[2:], fill, np.uint8)
        c[oy:oy + sh, ox:ox + sw] = img
        return c
    work = p.new_pass_dir()
    if info["alpha"]:
        rgb = [canvas(f[..., :3], 128) for f in frames]
        alpha = [canvas(f[..., 3], 0) for f in frames]
        soft = True
        if opts.get("color_match", True):
            log("  有透明通道的素材没有自己的场景，不做颜色匹配")
    else:
        rgb = [canvas(f[..., :3], 128) for f in frames]
        clip = work / "import_source.mp4"
        write_video(clip, rgb, fps)
        meta = dict(n=m, h=H, w=W, fps=fps)
        log(f"  SAM 识别「{text}」…")
        insts = engine.segment(clip, text, 0, m - 1, meta, work, log)
        mask = np.zeros((m, H, W), bool)
        if insts:                                        # 一次导入 = 一个主体：SAM 找到好几个时只留最大的（单帧面积最大），别的多半是认错的
            mask = max(insts, key=lambda x: int(x[:m].reshape(len(x[:m]), -1).sum(1).max()))[:m].copy()
            if len(insts) > 1:
                log(f"  SAM 找到 {len(insts)} 个，只留最大的那个（要好几个就分开导入）")
        if not mask.any():
            raise ValueError(f"素材里没有识别到「{text}」：换个说法试试")
        idx = np.nonzero(mask.reshape(m, -1).any(1))[0]
        soft = False
        alpha = [x.astype(np.uint8) * 255 for x in mask]
        if opts.get("matte", True) and hasattr(engine, "matte") and (not hasattr(engine, "has_node") or engine.has_node("MatAnyone2")):
            log("  MatAnyone2 抠出半透明边缘…")
            a = engine.matte(clip, mask, int(idx[0]), int(idx[-1]), meta, work, log)
            alpha = [a[i] for i in range(m)]
            soft = True
        if opts.get("color_match", True):
            dst = [frame_at(p.video(vid), round(k * (n - 1) / 7)) for k in range(8)]
            apply, gain = color_matcher(rgb, dst)
            rgb = [apply(f) for f in rgb]
            log(f"  颜色匹配（RGB 增益 {np.round(gain, 2).tolist()}）")
    rgb = [bleed(c, a) for c, a in zip(rgb, alpha)]
    tm = time_map(n, m, start, tail)
    gray = np.full((H, W, 3), 128, np.uint8)
    empty = np.zeros((H, W), np.uint8)
    sid = uuid.uuid4().hex[:10]
    (p.root / "masks").mkdir(exist_ok=True)
    out = p.src_video(sid)
    write_video(out, [gray if j is None else rgb[j] for j in tm], fps)
    mask = np.stack([empty > 0 if j is None else alpha[j] > 127 for j in tm])
    name = str(opts.get("name") or "").strip()[:60] or Path(info["name"]).stem[:60]
    o = p.add_object(name, mask, vid, prompt=text or None)   # prompt 会进给模型的英文句子（obj_word）：SAM 的词；没有就用图层名
    if o is None:
        out.unlink(missing_ok=True)
        raise ValueError("素材是空的（完全透明，或者出现的时候视频已经结束）")
    o["src"] = sid
    o["src_info"] = dict(file=info["name"], kind=info["kind"], start=start, tail=tail, frames=m,
                         alpha="source" if info["alpha"] else "sam", text=text or None)
    if soft:
        p.save_alpha(o["id"], (empty if j is None else alpha[j] for j in tm))
        o["edge"] = "matte"                              # 有柔边：直接用（和 MatAnyone2 识别的一样）
    p.save()
    log(f"导入完成：图层「{name}」（第 {o['start']}–{o['end']} 帧），在最上层。和识别出来的图层一样移动、改前后顺序、设重绘范围")
    return o
