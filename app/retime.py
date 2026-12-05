"""图层调速（2026-12-02 用户定）：某个图层单独慢放 / 加速 / 定格 / 倒放 / 延迟出现。

图层字段 retime = {speed, delay, reverse, freeze, pad, trim, cuts}（只放在根图层上；部位跟父图层走）：
- speed：速度倍数 SPEED_MIN–SPEED_MAX（慢放 = 重复帧，不插帧）。有切点时 = 第一个切点之前那一段的速度。
- cuts：分段变速（2026-12-03 用户定）：[[f, speed], ...]，f = 原视频帧号（start < f ≤ end，从小到大、不重复）。
  原视频第 f 帧起（到下一个切点前）按这段的速度放；不管正放倒放，段都按原视频帧号划分。
  有切点时一帧一帧累加：每输出一帧，进度加上「现在放到的那一帧」所在段的速度。没有切点时和以前一样（el × speed）。
- delay：延迟几帧出现（整数，可为负 = 提前）。图层第一帧（o.start）原来在第 start 帧，现在在第 start + delay 帧。
  提前时一开始就在的图层从它自己的第 -delay 帧开始放（同一条公式）。
- trim：[a, b] 原视频帧号（2026-12-03 用户定「截取」）：只用这个图层原视频第 a–b 帧，范围外的帧不显示。
  截取不挪动留下的帧（像剪映拖片段两端）：第 f 帧照旧出现在没截取时的位置；正放 f < a 算还没出现、f > b 算放完了（倒放反过来）。
  None = 整段（a ≤ start 且 b ≥ end 时也存成 None）。
- reverse：倒放（在图层自己的 start..end 里从后往前放）。
- freeze：[a, b] 输出帧号，这几帧停在第 a 帧那个画面，b 之后接着放（后面整体顺延）。None = 不定格。
- pad：放完后重绘框往外扩几像素（原视频像素，默认 0）。

两套时钟：
- 原位置的洞照原视频的时间：第 t 帧的洞 = 这个图层原来第 t 帧的遮罩（原来的人还在原视频里）。
- 本体按调速后的时间：第 t 帧贴原视频第 f(t) 帧的这个图层（遮罩 + 颜色）。

tmap(...) 给每个输出帧一个原视频帧号；ABSENT = 还没出现（延迟 / 截掉的开头），RUNOUT = 放完了。
原来这个人到视频结束都还在（正放 end = 最后一帧、倒放 start = 第 0 帧）时，
放完后的帧在最后放到的那一帧（截取过的 = 截取的最后一帧）的外接框（+ pad，跟着图层变换）里当空区，提示词里写成这个主体接着动（repair_prompt.retime_holes）；
否则（人本来就走出了画面 / 从外面进来）放完就没有了。

前端 web/app/07h-retime.js 里有同一套 tmap（预览用），改一边要改另一边（tests/refactor/test_retime.py 对比两边）。"""
import math

SPEED_MIN, SPEED_MAX = 0.25, 4.0
ABSENT, RUNOUT = -1, -2
RUNOUT_SUFFIX = "#放完后"                              # 补瑕疵分块里放完后重绘框那一块的键：<图层 id>#放完后


def clean(rt, n, s=0, e=None):
    """校验 + 规整；等于不调速时返回 None（字段删掉）。不合格抛 ValueError。s / e = 图层自己的帧范围（截取按它规整）。"""
    e = n - 1 if e is None else e
    if rt is None:
        return None
    if not isinstance(rt, dict):
        raise ValueError("调速设置格式不对")
    try:
        speed = float(rt.get("speed", 1) or 1)
        delay = int(round(float(rt.get("delay", 0) or 0)))
        pad = int(round(float(rt.get("pad", 0) or 0)))
    except (TypeError, ValueError):
        raise ValueError("调速设置格式不对")
    if not math.isfinite(speed) or not SPEED_MIN <= speed <= SPEED_MAX:
        raise ValueError(f"速度要在 {SPEED_MIN:g}–{SPEED_MAX:g} 倍之间")
    if not -n < delay < n:
        raise ValueError(f"延迟要在 {-(n - 1)}–{n - 1} 帧之间")
    if not 0 <= pad <= 2000:
        raise ValueError("重绘框外扩要在 0–2000 像素之间")
    fr = rt.get("freeze")
    if fr is not None:
        try:
            a, b = (int(round(float(v))) for v in fr)
        except (TypeError, ValueError):
            raise ValueError("定格要写成 [开始帧, 结束帧]")
        if not 0 <= a <= b < n:
            raise ValueError(f"定格的帧要在 0–{n - 1} 之间，开始不晚于结束")
        fr = [a, b]
    tr = rt.get("trim")
    if tr is not None:
        try:
            a, b = (int(round(float(v))) for v in tr)
        except (TypeError, ValueError):
            raise ValueError("截取要写成 [开始帧, 结束帧]")
        a, b = max(a, s), min(b, e)
        if a > b:
            raise ValueError(f"截取的帧要在这个图层出现的第 {s}–{e} 帧里，开始不晚于结束")
        tr = None if (a, b) == (s, e) else [a, b]
    cuts = []
    for c in rt.get("cuts") or []:
        try:
            f, sp = int(round(float(c[0]))), float(c[1])
        except (TypeError, ValueError, IndexError):
            raise ValueError("切点要写成 [原视频帧号, 速度]")
        if not math.isfinite(sp) or not SPEED_MIN <= sp <= SPEED_MAX:
            raise ValueError(f"速度要在 {SPEED_MIN:g}–{SPEED_MAX:g} 倍之间")
        if s < f <= e and all(f != x[0] for x in cuts):  # 图层范围外的切点（图层帧范围变了）不要
            cuts.append([f, round(sp, 3)])
    cuts.sort()
    out = dict(speed=round(speed, 3), delay=delay, reverse=bool(rt.get("reverse")), freeze=fr, pad=pad, trim=tr, cuts=cuts or None)
    if out["speed"] == 1 and not delay and not out["reverse"] and fr is None and tr is None and not cuts:
        return None
    return out


def tmap(rt, s, e, n):
    """每个输出帧 t（0..n-1）取原视频第几帧：s..e 里的帧号、ABSENT（还没出现）或 RUNOUT（放完了）。"""
    if not rt:
        return list(range(n))
    speed, t0 = rt["speed"], s + rt["delay"]
    a, b = rt["freeze"] or (None, None)
    lo, hi = trim_range(rt, s, e)
    prog = _progress(rt, s, e, n) if rt.get("cuts") else None
    out = []
    for t in range(n):
        if t < t0:
            out.append(ABSENT)
            continue
        el = t - t0
        if a is not None:                                # 第 a+1..b 帧停住（只算图层出现之后的）
            el -= max(0, min(t, b) - max(a, t0))
        u = int(math.floor((prog[el] if prog else el * speed) + 1e-6))
        f = e - u if rt["reverse"] else s + u
        if lo <= f <= hi:
            out.append(f)
        else:                                            # 截掉的开头 = 还没出现；放过了截取的结尾 / 图层的结尾 = 放完了
            out.append(ABSENT if (f > hi if rt["reverse"] else f < lo) else RUNOUT)
    return out


def _progress(rt, s, e, n):
    """分段变速：放了 k 帧之后在原视频里前进了多少帧（k = 0..n）。每一步加上当前那一帧所在段的速度。"""
    cuts = rt["cuts"]
    prog = [0.0]
    for _ in range(n):
        u = int(math.floor(prog[-1] + 1e-6))
        f = e - u if rt["reverse"] else s + u
        sp = rt["speed"]
        for cf, csp in cuts:
            if f >= cf:
                sp = csp
        prog.append(prog[-1] + sp)
    return prog


def segments(rt, s, e):
    """分段：[(第一帧, 最后一帧, 速度)]（原视频帧号，从小到大）。"""
    pts = [(s, rt["speed"] if rt else 1)] + [tuple(c) for c in (rt or {}).get("cuts") or []]
    return [(f, (pts[k + 1][0] - 1 if k + 1 < len(pts) else e), sp) for k, (f, sp) in enumerate(pts)]


def trim_range(rt, s, e):
    """截取后实际用到的原视频帧范围 (lo, hi)（没截取 = (s, e)）。"""
    tr = rt.get("trim") if rt else None
    return (max(s, tr[0]), min(e, tr[1])) if tr else (s, e)


def runout(rt, s, e, n):
    """放完后要接着画吗：(最后放到的原视频帧号, 从第几帧起) 或 None。图层原来的最后一帧贴着视频头 / 尾才接着画。"""
    if not rt:
        return None
    if (s if rt["reverse"] else e) != (0 if rt["reverse"] else n - 1):   # 原来这个人到视频结束还在
        return None
    lo, hi = trim_range(rt, s, e)
    last = lo if rt["reverse"] else hi
    m = tmap(rt, s, e, n)
    t = next((t for t in range(n) if m[t] == RUNOUT), None)
    return (last, t) if t is not None else None


def span(rt, s, e, n):
    """调速后这个图层在输出里出现的帧范围 (第一帧, 最后一帧)；整段都没有 = None。"""
    idx = [t for t, f in enumerate(tmap(rt, s, e, n)) if f >= 0]
    return (idx[0], idx[-1]) if idx else None


# ── 视频分段（2026-12-04 用户定）：整段视频按帧号切成几段，每段「生效」或「保持原视频」 ──
# 项目字段 vseg = {"cuts": [f, ...], "keep": [段起点, ...]}：cuts = 切点（第 f 帧起是新的一段，0 < f < n，从小到大）；
# keep = 保持原视频的段（用段的第一帧表示，0 或某个切点）。保持原视频的帧：编辑都不生效（不移动、不隐藏、不调速、
# 没有空区），分区全是保留区（不重绘）；画框扩到原片外的部分照样补画（regions._Layout.kept）。
# 前端 web/app/07i-vseg.js 有同一套规整，改一边要改另一边。

def vseg_clean(v, n):
    """校验 + 规整视频分段；没有切点也没有保持原视频的段时返回 None（字段删掉）。不合格抛 ValueError。"""
    if v is None:
        return None
    if not isinstance(v, dict):
        raise ValueError("视频分段格式不对")
    try:
        cuts = sorted({int(f) for f in v.get("cuts") or [] if 0 < int(f) < n})
        starts = [0] + cuts
        keep = sorted({int(f) for f in v.get("keep") or [] if int(f) in starts})
    except (TypeError, ValueError):
        raise ValueError("视频分段格式不对")
    if not cuts and not keep:
        return None
    return {"cuts": cuts, "keep": keep}


def vseg_segments(v, n):
    """各段 [(第一帧, 最后一帧, 是否保持原视频)]。"""
    v = v or {}
    starts = [0] + list(v.get("cuts") or [])
    ends = [f - 1 for f in starts[1:]] + [n - 1]
    keep = set(v.get("keep") or [])
    return [(a, b, a in keep) for a, b in zip(starts, ends)]


def vseg_kept(v, n):
    """保持原视频的帧号集合（没有 = 空集合）。"""
    return {i for a, b, k in vseg_segments(v, n) if k for i in range(a, b + 1)}
