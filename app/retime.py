"""旧的图层调速（2026-12-02～03）和视频分段。

图层调速已经换成片段（clips.py，2026-12-05）。这里只留旧字段 retime 的算法，给打开旧项目时转换用（clips.from_retime）：
retime = {speed, delay, reverse, freeze, pad, trim, cuts}：
- speed：速度倍数；有切点时 = 第一个切点之前那一段的速度。
- cuts：[[f, speed], ...]，原视频第 f 帧起按这段的速度放（一帧一帧累加进度）。
- delay：延迟几帧出现（负数 = 提前）。图层第一帧（start）现在在第 start + delay 帧。
- trim：[a, b] 只用原视频第 a–b 帧（不挪动留下的帧）；正放 f < a 算还没出现、f > b 算放完了（倒放反过来）。
- reverse：倒放（在图层自己的 start..end 里从后往前放）。
- freeze：[a, b] 输出帧号，这几帧停在第 a 帧那个画面，b 之后接着放。
- pad：放完后重绘框外扩（转成图层字段 clip_pad）。

视频分段（vseg_*）见下面。"""
import math

ABSENT, RUNOUT = -1, -2


def legacy_tmap(rt, s, e, n):
    """每个输出帧 t（0..n-1）取原视频第几帧：s..e 里的帧号、ABSENT（还没出现）或 RUNOUT（放完了）。"""
    if not rt:
        return list(range(n))
    speed, t0 = rt["speed"], s + rt["delay"]
    a, b = rt["freeze"] or (None, None)
    lo, hi = trim_range(rt, s, e)
    prog = _progress(rt, s, e, 2 * n + abs(rt["delay"])) if rt.get("cuts") else None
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


def trim_range(rt, s, e):
    """截取后实际用到的原视频帧范围 (lo, hi)（没截取 = (s, e)）。"""
    tr = rt.get("trim") if rt else None
    return (max(s, tr[0]), min(e, tr[1])) if tr else (s, e)


def legacy_trace(rt, s, e, n):
    """legacy_tmap 每一帧的细节：(原视频帧号或 ABSENT / RUNOUT, 进度（原视频里从图层第一帧（倒放：最后一帧）前进了多少帧，带小数）,
    这一帧所在段的速度, 是否定格)。clips.from_retime 用它把旧调速逐帧一样地转成片段。"""
    m = legacy_tmap(rt, s, e, n)
    speed, t0 = rt["speed"], s + rt["delay"]
    a, b = rt["freeze"] or (None, None)
    prog = _progress(rt, s, e, 2 * n + abs(rt["delay"])) if rt.get("cuts") else None
    out = []
    for t in range(n):
        if m[t] < 0:
            out.append((m[t], 0.0, 0.0, False))
            continue
        el = t - t0
        frozen = False
        if a is not None:
            d = max(0, min(t, b) - max(a, t0))
            frozen = d > 0 and t <= b
            el -= d
        p = prog[el] if prog else el * speed
        sp = speed
        for cf, csp in rt.get("cuts") or []:
            if m[t] >= cf if not rt["reverse"] else m[t] >= cf:
                sp = csp
        out.append((m[t], p, sp, frozen))
    return out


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
