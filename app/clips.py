"""图层片段（2026-12-05 用户定，像剪映）：一个图层的时间由几个「片段」组成，能切开、拖动、拖两端截取、删除、定格。

图层字段 clips = [片段, ...]（只放在根图层上；部位跟父图层走），没有 = 照原时间（和以前一样）。片段：
- id：片段编号（图层里唯一）。
- at：从输出第几帧开始（可以是负数 / 超出视频，超出的部分不显示）。
- len：占几帧（输出帧数，≥ 1）。
- src：开头那一帧是原视频第几帧（倒放时是最晚的那一帧）。
- speed：速度倍数 SPEED_MIN–SPEED_MAX；0 = 定格（整段都是 src 那一帧）。慢放 = 重复帧，不插帧。
- ph：开头的小数进度（0 ≤ ph < 1），只给旧项目转换用（让转换前后逐帧一样）；界面上新建的片段都是 0。
- rev：倒放（从 src 往前放）。
- row：同一个图层里的第几行（0 = 最上面）。片段可以重叠（同一时刻出现两次），重叠时靠上的行盖在上面。
- tf：这个片段自己的位置 / 缩放 / 旋转（同图层的 tf 格式）；没有 = 用图层的 tf。
- m：这个片段自己的主体重绘范围：CLIP_FIELDS 里的字段，没写的 = 用图层的。
  m 里主体扩绘区 / 主体局部保留的帧范围按片段开头算（0 = 片段第一帧；没有 = 不限，分身只在片段里有本体 = 整个片段），片段挪到哪它们跟到哪。
  「跟随图层 / 单独设置」（2026-12-06 用户定）：片段默认没有 tf / m = 跟随图层（在任何一段里移动 / 放大，跟随的片段一起变）；
  用户点「单独设置」时前端把图层当时的 tf 和这些字段拷进这个片段，之后只改它自己；「复制片段」出来的默认单独设置。
  原位置的设置（hole_*）留在图层上：洞只有一个，跟着原视频走。
第 t 帧（at ≤ t < at + len）这个片段显示原视频第 src ± floor(ph + (t − at) × speed) 帧，要在图层自己的 start..end 里。

- pre / post：AI 延伸（2026-12-06 用户定，代替以前自动的「放完后接着画」）：在片段前面 / 后面加几帧（输出帧数，没有 = 0 = 不加，
  这几帧这个人不出现），pre_p / post_p 是这几帧他在做什么（英文，写进 H3 提示词；空 = 接着动）。
  加出来的帧只延伸到同一个图层别的片段之间的空档（不会同时出现两个这个人；往后加先占，往前加占剩下的）、不超出视频。
  这几帧在片段第一帧（往前加）/ 最后一帧（往后加）的外接框（左右各放宽 ext_w 倍宽（没有 = EXT_PAD_X）、上下各放宽 EXT_PAD_Y，跟着这个片段的变换）里当空区，
  ext_w（2026-12-08 用户定「框左右放宽 ×」，每个片段一个，往前 / 往后共用，0–3）：原地改表演用小的（0.1 只罩住这个人），要走一段用大的。
  提示词里写成这个主体（ext_spans、regions._Layout.exts、repair_prompt.ext_holes）。

两套时钟（和以前的调速一样）：
- 原位置的洞照原视频的时间：图层有片段时，原来那个人整段都被拿走（第 t 帧的洞 = 原来第 t 帧的遮罩）。
- 每个片段是一个「分身」（regions._Layout 里展开成 <图层 id>@<片段 id>，像复制的图层：自己的本体，不留洞）。
片段之间的空档：这个人不在，原位置照旧是空区（涂灰；用户可以勾「空区预填背景」）。

旧项目里自动的「放完后接着画」（原来这个人到视频结束都还在、最后一个片段放完以后）打开时转成最后那个片段的 post（project._migrate，
old_runout），之后只有 pre / post 才延伸；图层字段 clip_pad（放完后重绘框外扩）去掉了。

旧项目的 retime（速度 / 延迟 / 截取 / 定格 / 倒放 / 分段变速）打开时用 from_retime 转成片段，逐帧一样（tests/refactor/test_clips.py）。
前端 web/app/07h-retime.js 有同一套片段计算，改一边要改另一边。"""
import math
import uuid

SPEED_MIN, SPEED_MAX = 0.25, 4.0
ABSENT, RUNOUT = -1, -2                                # RUNOUT = 这一帧是 AI 延伸（combined 里用）
EXT_SUFFIX = {"pre": "#往前加", "post": "#往后加"}       # 补瑕疵分块里 AI 延伸那一块的键：<片段分身 id>#往前加 / #往后加
EXT_PAD_X = 1.0                                        # AI 延伸框左右各放宽外接框宽度的几倍，片段没写 ext_w 时用（人能在框里走一段）
EXT_W_MAX = 3.0
EXT_PAD_Y = 0.15                                       # AI 延伸框上下各放宽外接框高度的几成
EXT_TEXT_MAX = 300
INST = "@"                                             # 片段分身的 id：<图层 id>@<片段 id>
MAX_CLIPS, MAX_ROWS = 200, 32
TF_KEYS = ("x", "y", "sx", "sy", "rot")
CLIP_FIELDS = ("ring_redraw", "box_redraw", "edge_fill", "ext_masks", "keep_masks")   # 主体重绘范围：每个片段可以有自己的一份（字段 m）
RANGED = ("ext_masks", "keep_masks")                    # m 里带帧范围（按片段开头算）的那几个


def new_id():
    return uuid.uuid4().hex[:6]


def frame_of(c, t):
    """片段 c 在输出第 t 帧显示原视频第几帧；这一帧不在片段里 = None。"""
    k = t - c["at"]
    if not 0 <= k < c["len"]:
        return None
    u = int(math.floor(c.get("ph", 0) + k * c["speed"] + 1e-6))
    return c["src"] - u if c.get("rev") else c["src"] + u


def last_frame(c):
    """片段最后一帧显示原视频第几帧。"""
    return frame_of(c, c["at"] + c["len"] - 1)


def _clean_tf(tf):
    if tf is None:
        return None
    if not isinstance(tf, dict):
        raise ValueError("片段的变换格式不对")
    out = {}
    for k in TF_KEYS:
        if k in tf:
            v = float(tf[k])
            if not math.isfinite(v):
                raise ValueError("片段的变换格式不对")
            out[k] = v
    return out


def _clean_m(m):
    """片段自己的主体重绘范围（字段 m）：只收 CLIP_FIELDS；空 = None。不合格抛 ValueError。"""
    if m is None:
        return None
    if not isinstance(m, dict):
        raise ValueError("片段的重绘设置格式不对")
    out = {}
    for k, v in m.items():
        if k not in CLIP_FIELDS:
            continue
        if k in RANGED:
            if not isinstance(v, list) or not all(isinstance(x, dict) and str(x.get("id") or "").isalnum() for x in v):
                raise ValueError("片段的重绘设置格式不对")
            if k == "keep_masks" and not all(str(x.get("file") or x["id"]).isalnum() for x in v):
                raise ValueError("片段的重绘设置格式不对")
        elif v is not None and not isinstance(v, (bool, int, float)):
            raise ValueError("片段的重绘设置格式不对")
        out[k] = v
    return out or None


def inst_fields(c):
    """片段分身要盖在图层字段上的主体重绘范围（m）：帧范围从「按片段开头算」换成视频帧号（没有 = 照旧没有）。
    前端 07h-retime.js clipInstFields 同一套。"""
    a = c["at"]
    out = {}
    for k, v in (c.get("m") or {}).items():
        if k in RANGED:
            v = [dict(x, start=None if x.get("start") is None else a + x["start"],
                      end=None if x.get("end") is None else a + x["end"]) for x in v]
        out[k] = v
    return out


def is_identity_timing(c, s, e):
    """这个片段的时间是不是照原时间（从图层第一帧开始、原速、不倒放、第一行）。"""
    return (c["at"], c["src"], c["len"], c["speed"], c.get("ph", 0), bool(c.get("rev")), c["row"]) == (s, s, e - s + 1, 1, 0, False, 0)


def clean(clips, n, s, e):
    """校验 + 规整；等于照原时间（一个片段、从图层第一帧开始、原速、不倒放、没有自己的变换）时返回 None（字段删掉）。
    不合格抛 ValueError。s / e = 图层自己的帧范围：片段用到的原视频帧都要在里面。"""
    if clips is None:
        return None
    if not isinstance(clips, list):
        raise ValueError("片段格式不对")
    if len(clips) > MAX_CLIPS:
        raise ValueError(f"片段太多（最多 {MAX_CLIPS} 个）")
    out, ids = [], set()
    for c in clips:
        if not isinstance(c, dict):
            raise ValueError("片段格式不对")
        try:
            at, ln, src = (int(round(float(c[k]))) for k in ("at", "len", "src"))
            speed, ph = float(c.get("speed", 1)), float(c.get("ph", 0) or 0)
            row = int(c.get("row", 0) or 0)
        except (TypeError, ValueError, KeyError):
            raise ValueError("片段要写成 at / len / src / speed")
        if not math.isfinite(speed) or not (speed == 0 or SPEED_MIN <= speed <= SPEED_MAX):
            raise ValueError(f"片段速度要在 {SPEED_MIN:g}–{SPEED_MAX:g} 倍之间（0 = 定格）")
        if not math.isfinite(ph) or not -1e-6 <= ph < 1:
            raise ValueError("片段格式不对（ph）")
        if not 1 <= ln <= 4 * n or not -4 * n < at < 4 * n:
            raise ValueError("片段的长度 / 位置超出范围")
        if not 0 <= row < MAX_ROWS:
            raise ValueError(f"片段的行要在 0–{MAX_ROWS - 1} 之间")
        cid = str(c.get("id") or new_id())[:16]
        if cid in ids or INST in cid or "#" in cid:
            cid = new_id()
        ids.add(cid)
        d = dict(id=cid, at=at, len=ln, src=src, speed=round(speed, 4), ph=round(max(ph, 0.0), 9), rev=bool(c.get("rev")), row=row)
        for k in ("pre", "post"):                       # AI 延伸：0 = 不加（字段不写）
            try:
                v = int(round(float(c.get(k) or 0)))
            except (TypeError, ValueError):
                raise ValueError("片段的往前 / 往后加帧数要是整数")
            if not 0 <= v <= 4 * n:
                raise ValueError("片段的往前 / 往后加帧数超出范围")
            if v:
                d[k] = v
            t = c.get(k + "_p")
            if t is not None and not isinstance(t, str):
                raise ValueError("片段的延伸描述要是文字")
            t = (t or "").strip()[:EXT_TEXT_MAX]
            if v and t:
                d[k + "_p"] = t
        if c.get("ext_w") is not None:                  # 框左右放宽 ×（没有 = EXT_PAD_X）
            try:
                w = float(c["ext_w"])
            except (TypeError, ValueError):
                raise ValueError("片段的框左右放宽要是数字")
            if not (math.isfinite(w) and 0 <= w <= EXT_W_MAX):
                raise ValueError(f"片段的框左右放宽要在 0–{EXT_W_MAX:g} 倍之间")
            if round(w, 3) != EXT_PAD_X:
                d["ext_w"] = round(w, 3)
        tf = _clean_tf(c.get("tf"))
        if tf is not None:
            d["tf"] = tf
        m = _clean_m(c.get("m"))
        if m is not None:
            d["m"] = m
        if not (s <= d["src"] <= e and s <= last_frame(d) <= e):
            raise ValueError(f"片段用到的原视频帧要在这个图层出现的第 {s}–{e} 帧里")
        out.append(d)
    if not out:
        return []                                      # 片段全删了 = 这个人整段都不出现（和 None 不一样）
    out.sort(key=lambda c: (c["row"], c["at"]))
    if len(out) == 1:
        c = out[0]
        if is_identity_timing(c, s, e) and not any(k in c for k in ("tf", "m", "pre", "post")):   # ext_w 只跟着 pre / post 才有用
            return None
    return out


def tmaps(clips, n):
    """每个片段一张表：输出第 t 帧（0..n-1）取原视频第几帧（不在片段里 = ABSENT）。"""
    out = {}
    for c in clips:
        m = [ABSENT] * n
        for t in range(max(0, c["at"]), min(n, c["at"] + c["len"])):
            m[t] = frame_of(c, t)
        out[c["id"]] = m
    return out


def combined(clips, s, e, n):
    """整个图层一张表（界面、叠加层用）：每帧取最上面那一行的片段；没有片段的帧 = ABSENT，AI 延伸的帧 = RUNOUT。"""
    m = [ABSENT] * n
    for c in sorted(clips, key=lambda c: -c["row"]):   # 下面的行先写，上面的行盖上去
        for t in range(max(0, c["at"]), min(n, c["at"] + c["len"])):
            m[t] = frame_of(c, t)
    for x in ext_spans(clips, n):
        for t in range(x["a"], x["b"] + 1):
            if m[t] == ABSENT:
                m[t] = RUNOUT
    return m


def ext_spans(clips, n):
    """AI 延伸实际占的帧：[{cid, kind（pre / post）, a, b（输出帧，含两头）, src（框取原视频第几帧的外接框）, text}]。
    只延伸到同一个图层所有片段本体之外的空档、不超出视频；往后加先占（按片段结束的先后），往前加占剩下的。
    前端 07h-retime.js clipExtSpans 同一套。"""
    used = [False] * n
    for c in clips:
        for t in range(max(0, c["at"]), min(n, c["at"] + c["len"])):
            used[t] = True
    out = []
    for kind in ("post", "pre"):
        order = sorted(clips, key=lambda c: (c["at"] + c["len"], c["row"])) if kind == "post" else sorted(clips, key=lambda c: (-c["at"], c["row"]))
        for c in order:
            k = int(c.get(kind) or 0)
            if not k:
                continue
            step, t0 = (1, c["at"] + c["len"]) if kind == "post" else (-1, c["at"] - 1)
            ts = []
            t = t0
            while len(ts) < k and 0 <= t < n and not used[t]:
                ts.append(t)
                t += step
            if not ts:
                continue
            for t in ts:
                used[t] = True
            out.append(dict(cid=c["id"], kind=kind, a=min(ts), b=max(ts),
                            src=last_frame(c) if kind == "post" else c["src"], text=c.get(kind + "_p") or "",
                            pad=float(c.get("ext_w", EXT_PAD_X))))
    return out


def old_runout(clips, s, e, n):
    """旧版自动的「放完后接着画」（2026-12-06 以前）：(片段 id, 从输出第几帧起) 或 None。只给旧项目转换用（project._migrate）。
    原来这个人到视频结束都还在（正放：图层 end = 最后一帧；最后一个片段倒放：start = 第 0 帧），结束得最晚的那个片段放完以后到视频结束。"""
    if not clips:
        return None
    last = max(clips, key=lambda c: (c["at"] + c["len"], -c["row"]))
    t1 = last["at"] + last["len"]
    if not 0 < t1 < n:
        return None
    if (s if last.get("rev") else e) != (0 if last.get("rev") else n - 1):
        return None
    return last["id"], t1


def span(clips, n):
    """片段在输出里出现的帧范围 (第一帧, 最后一帧)；整段都没有 = None。"""
    ts = [t for c in clips for t in (max(0, c["at"]), min(n, c["at"] + c["len"]) - 1) if c["at"] < n and c["at"] + c["len"] > 0]
    return (min(ts), max(ts)) if ts else None


def split_id(oid):
    """片段分身 id → (图层 id, 片段 id)；不是分身 = (oid, None)。"""
    if isinstance(oid, str) and INST in oid:
        a, b = oid.split(INST, 1)
        return a, b
    return oid, None


# ── 旧项目：retime → 片段（逐帧一样） ──

def from_retime(rt, s, e, n):
    """旧的 retime（retime.legacy_tmap 那套）转成片段。按旧算法一帧一帧走：速度 / 定格 / 方向变了或接不上就开一个新片段，
    开头的小数进度记在 ph 里，所以转换前后每一帧取的原视频帧完全一样（截取、分段变速、定格都算进去）。"""
    import retime as RT
    info = RT.legacy_trace(rt, s, e, n)                 # 每帧 (原视频帧号或负数, 进度小数, 这一帧的速度, 是否定格)
    clips, cur = [], None
    for t, (f, prog, sp, frozen) in enumerate(info):
        if f < 0:
            cur = None
            continue
        if cur is not None and frame_of(dict(cur, len=cur["len"] + 1), t) == f and \
                (cur["speed"] == 0) == frozen and (frozen or cur["speed"] == sp):
            cur["len"] += 1
            continue
        if frozen:
            cur = dict(id=new_id(), at=t, len=1, src=f, speed=0, ph=0.0, rev=bool(rt.get("reverse")), row=0)
        else:
            u = int(math.floor(prog + 1e-6))
            cur = dict(id=new_id(), at=t, len=1, src=f, speed=sp, ph=prog - u, rev=bool(rt.get("reverse")), row=0)
        clips.append(cur)
    for c in clips:
        c["ph"] = round(max(0.0, c["ph"]), 9)
    return clips


# ── 背景片段（2026-12-06 用户定「背景也能切片段」）：项目字段 bg_clips，同一套片段格式 ──
# 背景 = 原视频里图层以外的整幅画面。第 t 帧的背景（粗剪的底）取原视频第 bg_map[t] 帧；没有片段的帧 = 背景整幅是空区（涂灰、重绘）。
# 背景只有一行、片段不重叠（用户定），没有自己的位置 / 重绘设置（tf / m），没有 AI 延伸。
# 图层照自己的时间：原位置的洞按背景的时间（第 t 帧的洞 = 原视频第 bg_map[t] 帧的遮罩），所以背景调过速时，
# 没动过的图层在本体时间和背景时间不一样的帧也留洞（regions._Layout.lifted_i）。视频分段「不编辑」的帧照旧显示原片。
# 前端 07h-retime.js bgMap 同一套。

def clean_bg(clips, n):
    """背景片段校验 + 规整：同 clean（原视频第 0..n-1 帧），去掉 tf / m、都放第 0 行、不能重叠。
    照原时间 = None（字段删掉）；[] = 整段没有背景（全是空区）。不合格抛 ValueError。"""
    if clips is None:
        return None
    if not isinstance(clips, list):
        raise ValueError("片段格式不对")
    clips = [{k: v for k, v in c.items() if k not in ("tf", "m", "pre", "post", "pre_p", "post_p", "ext_w")} if isinstance(c, dict) else c for c in clips]
    out = clean(clips, n, 0, n - 1)
    if not out:
        return out
    out = sorted((dict(c, row=0) for c in out), key=lambda c: c["at"])
    for a, b in zip(out, out[1:]):
        if b["at"] < a["at"] + a["len"]:
            raise ValueError("背景片段不能重叠")
    if len(out) == 1 and is_identity_timing(out[0], 0, n - 1):
        return None
    return out


def bg_map(clips, n):
    """背景每帧取原视频第几帧（没有片段的帧 = ABSENT）；没有背景片段（照原时间）= None。"""
    if clips is None:
        return None
    m = [ABSENT] * n
    for c in clips:
        for t in range(max(0, c["at"]), min(n, c["at"] + c["len"])):
            m[t] = frame_of(c, t)
    return m
