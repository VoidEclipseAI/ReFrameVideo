// 视频 PS 前端 7j：时间轴上的片段轨道（2026-12-05 用户定，像剪映）。数据和计算在 07h-retime.js / 服务端 app/clips.py。
// 每个普通图层一条轨道，里面是它的片段；同一个图层的片段可以重叠，重叠的放在不同的行（行号小的盖在上面）。
// - 点片段 = 选中（图层也选中）；拖中间 = 挪时间（上下拖 = 换行）；拖两端 = 截取（留下的帧位置不变）。
// - Ctrl+B = 在播放头分割（选中了「原视频」轨就切原视频）；Delete = 删除选中的片段（焦点在时间轴上时）。
// - 片段前后的斜线块 = AI 延伸（往前 / 往后加几帧），拖动改帧数。
// - 「时间」面板：片段列表（图层时间轴拆分）、选中片段的时间位置 / 播放方式 / AI 延伸。
// 图层没有 clips 时当成一个照原时间的片段（id "c0"），第一次编辑时才写进图层。
// 片段自己的位置（tf）在画面上拖改是第三期；这里只显示「自己的位置」。

const CL_ROW_H = 20, CL_ROW_GAP = 2;   // 片段条高（canvas.css 的 .bar 也是 20）
const clNewId = () => Math.random().toString(16).slice(2, 8);
const clR9 = (x) => Math.round(x * 1e9) / 1e9;
function clList(o) {                                                 // 图层的片段（没有 = 一个照原时间的片段）
  return o.clips ? o.clips : [{ id: "c0", at: o.start, len: o.end - o.start + 1, src: o.start, speed: 1, ph: 0, rev: false, row: 0 }];
}
const clLast = (c) => clipFrame(c, c.at + c.len - 1);
const clOwner = (oid) => (oid === "bg" ? (S.d ? bgOwner() : null) : obj(oid));   // 背景轨道（07h-retime.js bgOwner）也走这一套：单行、不重叠、存到 /bg_clips
const clIsBg = (o) => !!o && o.id === "bg";
function clValid(o, c) {                                             // 用到的原视频帧都在图层里、长度至少 1 帧（同服务端 clips.clean）
  if (!(c.len >= 1)) return false;
  const a = c.src, b = clLast(c);
  return a >= o.start && a <= o.end && b >= o.start && b <= o.end;
}
function clCutStart(c, d) {                                          // 左端往右挪 d 帧（负数 = 往左拉长），留下的帧位置不变（片段自己的帧范围也不动）
  const p = (c.ph || 0) + d * c.speed, u = Math.floor(p + 1e-6);
  return { ...c, at: c.at + d, len: c.len - d, src: c.rev ? c.src - u : c.src + u, ph: c.speed ? clR9(Math.max(0, p - u)) : 0, ...(c.m ? { m: clShiftM(c.m, d) } : {}) };
}
// ---------- 片段自己的位置 / 主体重绘范围：默认跟随图层（没有 tf / m）；「单独设置」时把图层的拷进来，之后只改它自己（2026-12-06 用户定） ----------
function clShiftM(m, d) {                                            // 片段开头往后挪了 d 帧：按片段开头算的帧范围减 d（跟着内容，不跟着开头）
  if (!m || !d) return m;
  const out = { ...m };
  for (const k of CLIP_RANGED) if (m[k]) out[k] = m[k].map((x) => ({ ...x, start: x.start == null ? null : x.start - d, end: x.end == null ? null : x.end - d }));
  return out;
}
function clLayerM(o, c) {                                            // 图层现在的主体重绘范围 → 这个片段的（帧范围换成按片段开头算）
  const m = {};
  for (const k of CLIP_FIELDS) {
    if (o[k] == null) continue;
    if (!CLIP_RANGED.includes(k)) { m[k] = o[k]; continue; }
    if (!Array.isArray(o[k])) continue;                             // 旧项目的 box_ext：不拷，照旧用图层的
    m[k] = o[k].map((x) => ({ ...x, ...(k === "keep_masks" ? { file: x.file || x.id } : {}), start: x.start == null ? null : x.start - c.at, end: x.end == null ? null : x.end - c.at }));
  }
  return m;
}
function clFreshM(m) {                                               // 复制 / 分割出来的片段：扩绘区 / 局部保留换新 id（局部保留的形状文件共用，记在 file）
  if (!m) return m;
  const out = { ...m };
  if (m.ext_masks) out.ext_masks = m.ext_masks.map((x) => ({ ...x, id: "e" + clNewId() }));
  if (m.keep_masks) out.keep_masks = m.keep_masks.map((x) => ({ ...x, id: "k" + clNewId(), file: x.file || x.id }));
  return out;
}
function clTidyM(c) {                                                // 完全落在片段外的帧范围去掉（分割 / 截取以后）
  if (!c.m) return c;
  const m = { ...c.m };
  for (const k of CLIP_RANGED) if (m[k]) m[k] = m[k].filter((x) => (x.start ?? 0) <= c.len - 1 && (x.end ?? c.len - 1) >= 0);
  return { ...c, m };
}
function clMergeM(c, n) {                                            // 两段合回一段的重绘设置：别的字段要一样；帧范围的条目合在一起（同一处切开的两半算同一条）
  const a = c.m || {}, b = clShiftM(n.m || {}, c.at - n.at);
  for (const k of CLIP_FIELDS) if (!CLIP_RANGED.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k])) return null;
  const sig = (x) => { const y = { ...x, id: 0, file: x.file || x.id }; return JSON.stringify(y, Object.keys(y).sort()); };
  const out = { ...a };
  for (const k of CLIP_RANGED) {
    if (!a[k] && !b[k]) continue;
    const have = new Set((a[k] || []).map(sig));
    out[k] = [...(a[k] || []), ...(b[k] || []).filter((x) => !have.has(sig(x)))];
  }
  return out;
}
function clOwnCopy(o, c) {                                           // 「单独设置」：图层现在的位置和重绘设置拷进这个片段（扩绘区 / 局部保留换新 id）
  return { ...c, tf: { ...(o.tf || {}), ...(c.tf || {}) }, m: c.m || clFreshM(clLayerM(o, c)) };
}
function clSetOwn(o, c, own) {                                       // 单独设置 / 恢复跟随图层（去掉它自己的那份）
  const nc = own ? clOwnCopy(o, c) : (({ tf, m, ...rest }) => rest)(c);
  clSave(o, clReplace(o, nc), own ? T("片段：单独设置") : T("片段：恢复跟随图层"), c.id);
}
function clToLayer(o, c, label) {                                    // 只剩一个照原时间的片段 / 「照原时间」：这个片段的位置和重绘设置写回图层，去掉片段（同服务端 _set_fields）
  S.clipSel = null;
  if (clIsBg(o)) return bgSet(null, label);                          // 背景：去掉背景片段
  commit([o], (x) => { delete x.clips; if (c.tf) x.tf = { ...x.tf, ...c.tf }; Object.assign(x, clipInstFields(c)); }, label);
}
const clIdentity = (o, c) => c.at === o.start && c.src === o.start && c.len === o.end - o.start + 1 && c.speed === 1 && !(c.ph || 0) && !c.rev && c.row === 0 && !c.pre && !c.post;
function clFitLen(o, c) {                                            // 长度超出图层的帧：缩到刚好合法
  c = { ...c, len: Math.max(1, Math.round(c.len)) };
  while (c.len > 1 && !clValid(o, c)) c.len--;
  return c;
}
function clFitRow(list, c, want) {                                   // 想放的行有重叠：往下找第一行没有重叠的
  const hit = (r) => list.some((x) => x.id !== c.id && x.row === r && x.at < c.at + c.len && c.at < x.at + x.len);
  for (let r = Math.max(0, want); r < 32; r++) if (!hit(r)) return r;
  return Math.max(0, Math.min(31, want));
}
const clRows = (o) => Math.max(1, ...clList(o).map((c) => c.row + 1));
function clSel(o) {                                                  // 选中的片段（这个图层的）；没有 = null
  if (!o || !S.clipSel || S.clipSel.oid !== o.id) return null;
  return clList(o).find((c) => c.id === S.clipSel.cid) || null;
}
function clAtPlayhead(o, t = S.fi ?? S.i) {                          // 播放头这一帧最上面的那个片段
  return clList(o).filter((c) => t >= c.at && t < c.at + c.len).sort((a, b) => a.row - b.row)[0] || null;
}
function clSave(o, list, label, sel) {                               // 存（能撤销）；sel = 之后选中的片段 id
  if (list.some((c) => !clValid(o, c))) return setLog(T("片段用到的原视频帧超出了这个图层"), true);
  list = list.map(clTidyM);                                        // 单独设置的片段：完全落在片段外的帧范围去掉
  if (list.length === 1 && clIdentity(o, list[0])) return clToLayer(o, list[0], label);   // 合回了照原时间：写回图层
  if (sel !== undefined) S.clipSel = sel ? { oid: o.id, cid: sel } : null;
  if (clIsBg(o)) return bgSet(list.map(({ tf, m, ...c }) => ({ ...c })), label);   // 背景：没有自己的位置 / 重绘设置
  rtEdit({ clips: list.map((c) => ({ ...c })) }, label, o);
}
const clReplace = (o, c) => clList(o).map((x) => (x.id === c.id ? c : x));
function clLabel(c) {
  const en = uiLanguage === "en";
  if (c.speed === 0) return T("定格");
  return (c.speed !== 1 ? `${+c.speed.toFixed(3)}×` : "") + (c.rev ? (en ? " rev" : " 倒放") : "");
}

// ---------- 轨道 ----------
const clR = (b) => Math.min(100, fx(b + 1));                       // 片段 / 延伸块的右边画到下一帧开头：第 a–b 帧占 [a, b+1)，接着的块正好接上（同吸附的「到第 at+len 帧之前结束」）
const clPos = (a, b) => ({ left: fx(a), width: Math.max(clR(b) - fx(a), 0.5) });
function clipBar(o) {
  const list = clList(o), rows = clRows(o), sel = clSel(o), en = uiLanguage === "en";
  const h = rows * CL_ROW_H + (rows - 1) * CL_ROW_GAP, sp = bodySpan(o);
  const blocks = list.map((c) => {
    const a = Math.max(0, c.at), b = Math.min(S.d.n - 1, c.at + c.len - 1);
    if (a > b) return "";
    const top = c.row * (CL_ROW_H + CL_ROW_GAP), lab = clLabel(c);
    const tip = en ? `${o.name}: frames ${c.at}–${c.at + c.len - 1}, source ${c.src}${c.speed ? "–" + clLast(c) : ""}${lab ? " · " + lab : ""}. Drag to move (up / down = row), drag the ends to trim, Ctrl+B splits at the playhead`
      : `${o.name}：第 ${c.at}–${c.at + c.len - 1} 帧，原视频 ${c.src}${c.speed ? "–" + clLast(c) : ""}${lab ? " · " + lab : ""}。拖动 = 挪时间（上下拖换行），拖两端 = 截取，Ctrl+B 在播放头分割`;
    return `<div class="seg clip${c.speed === 0 ? " hold" : ""}${sel && sel.id === c.id ? " csel" : ""}" data-cid="${esc(c.id)}" style="left:${fx(a)}%;width:${clPos(a, b).width}%;top:${top}px;height:${CL_ROW_H}px;background:${o.color}" title="${esc(tip)}">` +
      `<span class="bar-nm">${esc(o.name)}${lab ? ` · ${esc(lab)}` : ""}${clipOwn(c) ? " ✥" : ""}</span><i class="ch" data-e="start"></i><i class="ch" data-e="end"></i></div>`;
  }).join("");
  const exts = clIsBg(o) ? "" : clipExtSpans(list, S.d.n).map((x) => {   // AI 延伸：片段前后的斜线块，拖 = 改往前 / 往后加几帧
    const c = list.find((y) => y.id === x.cid), top = c.row * (CL_ROW_H + CL_ROW_GAP);
    const tip = en ? `AI extension (${x.kind === "pre" ? "before" : "after"}): frames ${x.a}–${x.b}. Drag to change how many frames` : `AI 延伸（${x.kind === "pre" ? "往前加" : "往后加"}）：第 ${x.a}–${x.b} 帧。拖动改加几帧`;
    const on = sel && sel.id === x.cid && S.clipSel.ext === x.kind;
    return `<div class="cext ${x.kind}${on ? " csel" : ""}" data-cid="${esc(x.cid)}" data-kind="${x.kind}" style="left:${fx(x.a)}%;width:${clPos(x.a, x.b).width}%;top:${top}px;height:${CL_ROW_H}px;--c:${o.color}" title="${esc(tip)}"></div>`;
  }).join("");
  const tip = sp ? (en ? `${o.name}: frames ${sp[0]}–${sp[1]}` : `${o.name}：第 ${sp[0]}–${sp[1]} 帧`) : o.name;
  return `<div class="bar cbar${clIsBg(o) ? " bgbar" : ""} ${S.sel.has(o.id) ? "sel" : ""}" data-oid="${o.id}" style="height:${h}px" title="${esc(tip)}">${exts}${blocks}</div>`;
}

let clDragged = false;
$("#objBars").addEventListener("click", (e) => { if (clDragged) { clDragged = false; e.stopPropagation(); } }, true);
$("#objBars").addEventListener("mousedown", (e) => {
  const el = e.target.closest(".clip"), bar = el && el.closest(".bar"), o = bar && clOwner(bar.dataset.oid);
  if (!el || !o || !S.d || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const list = clList(o), c0 = list.find((c) => c.id === el.dataset.cid);
  if (!c0) return;
  S.clipFocus = "clip";
  if (!clIsBg(o) && (!S.sel.has(o.id) || S.sel.size > 1)) select(o.id);   // 背景不是图层：不改选中的图层
  S.clipSel = { oid: o.id, cid: c0.id };
  renderLayers(); draw();
  const bel = $(`#objBars .bar[data-oid="${o.id}"]`), blk = bel && bel.querySelector(`.clip[data-cid="${CSS.escape(c0.id)}"]`);
  if (!bel || !blk) return;
  const r = bel.getBoundingClientRect(), n = S.d.n, x0 = e.clientX, y0 = e.clientY;
  const edge = e.target.closest(".ch") ? e.target.closest(".ch").dataset.e : "move";
  const df = (ev) => Math.round((ev.clientX - x0) / r.width * (n - 1));
  const show = (c) => {
    const a = Math.max(0, c.at), b = Math.min(n - 1, c.at + c.len - 1);
    blk.style.left = fx(a) + "%"; blk.style.width = clPos(a, b).width + "%";
    blk.style.top = c.row * (CL_ROW_H + CL_ROW_GAP) + "px";
  };
  const say = (c) => setLog(uiLanguage === "en" ? `${o.name}: frames ${c.at}–${c.at + c.len - 1}, source ${c.src}–${clLast(c)}`
    : `${o.name}：第 ${c.at}–${c.at + c.len - 1} 帧，原视频 ${c.src}–${clLast(c)}`);
  let moved = false, cur = null;
  const targets = clSnapTargets(o.id, c0.id), thr = CL_SNAP_PX * (n - 1) / r.width;   // 吸附：7 像素以内（换算成帧，跟着缩放）
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 4) return;
    moved = true;
    let d = df(ev), snapT = null;
    if (!ev.altKey) {                                                // 按住 Alt = 不吸附
      const ed = edge === "move" ? [c0.at + d, c0.at + c0.len + d] : edge === "start" ? [c0.at + d] : [c0.at + c0.len + d];
      const s = clSnap(ed, targets, thr);
      if (s) { d += s.g; snapT = s.t; }
    }
    showSnap(snapT);
    if (edge === "move") {
      const row = clIsBg(o) ? 0 : Math.max(0, Math.min(31, c0.row + Math.round((ev.clientY - y0) / (CL_ROW_H + CL_ROW_GAP))));   // 背景只有一行
      cur = { ...c0, at: Math.max(-(n - 1), Math.min(n - 1, c0.at + d)), row };
    } else if (edge === "start") {
      let k = Math.min(d, c0.len - 1);                               // 往右最多留 1 帧；往左拉长到图层的头为止
      while (k < 0 && !clValid(o, clCutStart(c0, k))) k++;
      cur = clCutStart(c0, k);
    } else {
      cur = clFitLen(o, { ...c0, len: Math.max(1, c0.len + d) });
    }
    show(cur); say(cur);
  };
  const up = (ev) => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    showSnap(null);
    if (!moved) { S.i = frameAtX(ev.clientX); return draw(); }      // 只点了一下：选中，播放头跳到点的那一帧
    if (!cur) return;
    clDragged = true; setTimeout(() => { clDragged = false; }, 0);
    if (edge === "move" && !clIsBg(o)) cur.row = clFitRow(list, cur, cur.row);
    clSave(o, clReplace(o, cur), edge === "move" ? T("片段：移动") : T("片段：截取"), cur.id);
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
$("#objBars").addEventListener("mousedown", (e) => {                  // 拖 AI 延伸的斜线块：往后加 = 拖到哪一帧为止，往前加 = 从哪一帧开始
  const el = e.target.closest(".cext"), bar = el && el.closest(".bar"), o = bar && clOwner(bar.dataset.oid);
  if (!el || !o || clIsBg(o) || !S.d || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const c0 = clList(o).find((c) => c.id === el.dataset.cid), kind = el.dataset.kind;
  if (!c0) return;
  if (!S.sel.has(o.id) || S.sel.size > 1) select(o.id);
  S.clipSel = { oid: o.id, cid: c0.id, ext: kind }; S.clipFocus = "clip";   // 点斜线块 = 选中这段 AI 延伸（界面上当单独一段）
  const r = el.parentNode.getBoundingClientRect(), n = S.d.n, x0 = e.clientX;
  let moved = false, k = c0[kind] || 0;
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    const f = Math.round((ev.clientX - r.left) / r.width * (n - 1));
    k = Math.max(0, Math.min(4 * n, kind === "post" ? f - (c0.at + c0.len) + 1 : c0.at - f));
    const a = kind === "post" ? c0.at + c0.len : c0.at - k, b = kind === "post" ? c0.at + c0.len + k - 1 : c0.at - 1;
    el.style.left = fx(Math.max(0, a)) + "%"; el.style.width = clPos(Math.max(0, a), Math.min(n - 1, b)).width + "%";
    setLog(uiLanguage === "en" ? `${o.name}: AI extension ${kind === "pre" ? "before" : "after"} ${k} frames` : `${o.name}：${kind === "pre" ? "往前加" : "往后加"} ${k} 帧`);
  };
  const up = () => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    if (!moved) { renderLayers(); draw(); return clFocusDesc(kind); }   // 只是点了一下：直接去写描述
    clDragged = true; setTimeout(() => { clDragged = false; }, 0);
    const nc = { ...c0 };
    if (k) nc[kind] = k; else { delete nc[kind]; delete nc[kind + "_p"]; }
    clSave(o, clReplace(o, nc), T("片段：AI 延伸"), c0.id);
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
// ---------- 吸附（像剪映）：拖片段 / 两端靠近播放头、别的片段的头尾、视频头尾、原视频切点时对齐 ----------
// 边界用「片段从第 at 帧开始、到第 at+len 帧之前结束」：吸到播放头 = 从播放头这一帧开始 / 在播放头之前结束
const CL_SNAP_PX = 10;
function clSnapTargets(oid, cid) {
  const t = [0, S.d.n, S.fi ?? S.i];
  for (const o of [...objs().filter((x) => !x.parent_id && canRetime(x)), bgOwner()]) for (const c of clList(o)) if (!(o.id === oid && c.id === cid)) t.push(c.at, c.at + c.len);
  return t;
}
function clSnap(edges, targets, thr) {                               // 最近的那个吸附点：{g = 要补的帧数, t = 吸到哪一帧}；都太远 = null
  let best = null;
  for (const e of edges) for (const t of targets) {
    const g = t - e;
    if (Math.abs(g) <= thr && (!best || Math.abs(g) < Math.abs(best.g))) best = { g, t };
  }
  return best;
}
const SNAP_LINE = Object.assign(document.createElement("div"), { className: "snapline" });
function showSnap(t) {                                               // 吸到了：在那一帧画一条黄线
  if (t === null || !S.d) return SNAP_LINE.remove();
  $("#objBars").appendChild(SNAP_LINE);
  SNAP_LINE.style.left = `calc(var(--tlhead) + (100% - var(--tlhead)) * ${Math.min(1, Math.max(0, t / Math.max(S.d.n - 1, 1)))})`;
}

// ---------- 时间轴上面的工具栏（2026-12-08 用户定：时间轴不用右键，片段的常用操作都在这里） ----------
// 改的那一段：点过的背景片段；否则 = 选中图层在右栏「时间」面板上的那一段（点过的片段 / 播放头上的片段）
function tpTarget() {
  if (!S.d) return null;
  if (S.clipFocus === "clip" && S.clipSel && S.clipSel.oid === "bg") {
    const o = bgOwner(), c = clSel(o);
    return c ? { o, c, ext: null } : null;
  }
  const os = selected();
  if (os.length !== 1 || !canRetime(os[0])) return null;
  const it = clPanelItem(os[0]);
  return it ? { o: os[0], ...it } : null;
}
const TP_SPEEDS = [0.25, 0.5, 1, 2, 4], TP_HOLDS = [12, 24, 48];
const tpFmt = (v) => `${Math.round(v * 1000) / 1000}×`;
function renderTransport() {
  const g = tpTarget(), c = g && g.c, t = S.fi ?? S.i, en = uiLanguage === "en";
  const hold = !!c && c.speed === 0, edit = !!c && !g.ext;
  const at = edit && (t >= c.at && t < c.at + c.len ? c : clAtPlayhead(g.o, t));   // 分割 / 定格 / AI 填补：播放头不在点过的片段里 = 播放头上的那个（同 clSplit / clFreeze）
  const mid = !!at && t > at.at && t < at.at + at.len;
  const tg = c ? `<span>${esc(clIsBg(g.o) ? T("背景") : g.o.name)}</span> · <span>${clItemName(clItems(g.o).findIndex((x) => x.c.id === c.id && x.ext === g.ext), g.ext)}</span>` : "";   // 名字单独一段（图层名不翻译）
  if ($("#tpTarget").dataset.h !== tg) { $("#tpTarget").dataset.h = tg; $("#tpTarget").innerHTML = tg; }   // 播放时每帧都会调：没变就不重写
  $("#splitBtn").disabled = !mid;
  $("#tpMerge").disabled = !edit || !clMergeNext(g.o, c);
  $("#tpSpeed").disabled = !edit || hold;
  $("#tpSpeedV").textContent = edit && !hold ? tpFmt(c.speed) : en ? "Speed" : "变速";
  $("#tpFreeze").disabled = !at || at.speed === 0;
  $("#tpFreezeV").textContent = en ? `Freeze ${clHoldN()} frames` : `定格 ${clHoldN()} 帧`;
  $("#tpRev").disabled = !edit || hold;
  $("#tpRev").classList.toggle("on", edit && !!c.rev);
  $("#tpRev").setAttribute("aria-pressed", String(edit && !!c.rev));
  $("#tpFill").disabled = !edit || clIsBg(g.o);
  $("#tpReset").disabled = !g || !(clIsBg(g.o) ? S.d.bg_clips : g.o.clips);
  const ai = !!(g && g.ext);                                            // 选中的是 AI 延伸：中间换成描述框（12-09 用户定：只有点 AI 延伸才显示）
  $("#tpPrompt").hidden = !ai;
  ["#tpSpeed", "#tpFreeze", "#tpFreezeN", "#tpRev", "#tpFill"].forEach((id) => { $(id).style.display = ai ? "none" : ""; });
  if (ai && document.activeElement !== $("#tpPrompt")) $("#tpPrompt").value = c[g.ext + "_p"] || "";
  $("#tpZones").classList.toggle("on", !!S.zones);
  $("#tpAlpha").classList.toggle("on", !!S.maskView);
}
function tpEdit(fn, label) {                                          // 改工具栏上的那一段（背景片段也走这里）
  const g = tpTarget();
  if (!g) return;
  const nc = fn(g.c, g.o);
  if (nc) clSave(g.o, clReplace(g.o, nc), label, nc.id);
}
function tpSpeed(sp) {                                                // 同右栏「速度」：开始帧不变、长度跟着变；勾了结束帧同步 = 结尾不变
  tpEdit((c, o) => {
    sp = Math.round(Math.min(4, Math.max(0.25, +sp || 1)) * 1000) / 1000;
    if (!c.speed || sp === c.speed) return null;
    const len = Math.max(1, Math.round(c.len * c.speed / sp));
    if (clSyncOn(c, "b") && (c.speed !== 1 || c.rev)) {
      const end = c.at + c.len - 1, last = clLast(c), u = Math.floor((len - 1) * sp + 1e-6);
      return clOk(o, { ...c, speed: sp, ph: 0, at: end - len + 1, len, src: c.rev ? last + u : last - u });
    }
    return clFitLen(o, { ...c, speed: sp, ph: 0, len });
  }, T("片段：速度"));
}
function tpMenu(btn, html, onPick) {                                  // 工具栏的下拉：档位 + 最后一行自己填（回车生效）
  const m = $("#layerMenu"), r = btn.getBoundingClientRect();
  m.innerHTML = html;
  m.hidden = false;
  m.style.left = Math.min(r.left, innerWidth - 180) + "px";
  m.style.top = Math.max(8, r.top - m.offsetHeight - 4) + "px";      // 工具栏在画面下面：往上弹
  const inp = m.querySelector("input");
  m.onclick = (ev) => { const a = ev.target.closest("[data-v]"); if (a) { m.hidden = true; onPick(+a.dataset.v); } };
  if (inp) {
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();                                            // 别让数字键 / 空格触发快捷键
      if (e.key === "Enter") { const v = +inp.value; if (Number.isFinite(v) && v > 0) { m.hidden = true; onPick(v); } }
      if (e.key === "Escape") m.hidden = true;
    });
    inp.focus(); inp.select();
  }
}
const tpRow = (v, label, on) => `<div data-v="${v}">${on ? "✓ " : ""}${label}</div>`;
$("#tpSpeed").onclick = (e) => {
  const g = tpTarget(), c = g && g.c;
  if (!c || g.ext || !c.speed) return;
  const custom = !TP_SPEEDS.includes(c.speed);
  tpMenu(e.currentTarget, TP_SPEEDS.map((v) => tpRow(v, tpFmt(v), v === c.speed)).join("") +
    `<div class="sep"></div><label class="tp-inp">${T("自定义")} <input type="number" min="0.25" max="4" step="0.05" value="${custom ? c.speed : ""}" placeholder="1.5">×</label>`, tpSpeed);
};
$("#tpFreezeN").onclick = (e) => {
  const n = clHoldN(), custom = !TP_HOLDS.includes(n);
  tpMenu(e.currentTarget, TP_HOLDS.map((v) => tpRow(v, uiLanguage === "en" ? `${v} frames` : `${v} 帧`, v === n)).join("") +
    `<div class="sep"></div><label class="tp-inp">${T("自定义")} <input type="number" min="1" step="1" value="${custom ? n : ""}" placeholder="36">${uiLanguage === "en" ? "frames" : "帧"}</label>`,
  (v) => { $("#clHoldN").value = Math.max(1, Math.round(v)); renderTransport(); });   // 和右栏「定格 N 帧」同一个数
};
$("#tpFreeze").onclick = () => { const g = tpTarget(); if (g && !g.ext) clFreeze(g.o); };
$("#tpRev").onclick = () => tpEdit((c, o) => clFitLen(o, { ...c, rev: !c.rev, src: clLast(c), ph: 0 }), T("片段：倒放"));
$("#tpMerge").onclick = () => { const g = tpTarget(); if (g && !g.ext) clMerge(g.o, g.c); };
$("#tpFill").onclick = (e) => {                                        // 选向前 / 向后填补
  const g = tpTarget();
  if (!g || g.ext || clIsBg(g.o)) return;
  const en = uiLanguage === "en", row = (v, kind, label) => {
    const k = clFillRoom(g.o, g.c, kind);
    return k > 0 ? `<div data-v="${v}">${label} · ${en ? `${k} frames` : `${k} 帧`}${g.c[kind] ? " ✓" : ""}</div>` : `<div class="note">${label} · ${T("没有空档")}</div>`;
  };
  tpMenu(e.currentTarget, row(0, "pre", T("向前填补")) + row(1, "post", T("向后填补")), (v) => clFill(g.o, g.c, v ? "post" : "pre"));
};
$("#tpReset").onclick = () => {                                       // 复原：去掉所有片段，图层回到原来的时间（同右栏「还原整个图层」）
  const g = tpTarget();
  if (!g) return;
  if (clIsBg(g.o)) return bgSet(null, T("背景：复原"));
  $("#rtReset").click();
};
// 描述框在打字时记住是哪一段：失焦（change）时选中的可能已经换成别人（点了另一个斜线块 / 片段），不能再按当前选中的存
let tpPromptFor = null;
const tpPromptClip = () => {
  const f = tpPromptFor, o = f && obj(f.oid), c = o && clList(o).find((x) => x.id === f.cid);
  return c ? { o, c, kind: f.kind } : null;
};
$("#tpPrompt").addEventListener("focus", () => {
  const g = tpTarget();
  tpPromptFor = g && g.ext ? { oid: g.o.id, cid: g.c.id, kind: g.ext } : null;
});
$("#tpPrompt").addEventListener("keydown", (e) => {
  e.stopPropagation();                                                // 打字不触发快捷键
  if (e.key === "Enter") e.target.blur();
  if (e.key === "Escape") { const p = tpPromptClip(); e.target.value = (p && p.c[p.kind + "_p"]) || ""; e.target.blur(); }
});
$("#tpPrompt").onchange = () => {                                     // 存描述（同右栏「往前加 / 往后加」后面的描述框）
  const p = tpPromptClip();
  if (!p) return;
  const { o, c, kind } = p, txt = $("#tpPrompt").value.trim().slice(0, 300);
  if (txt === (c[kind + "_p"] || "")) return;
  const nc = { ...c };
  if (txt) nc[kind + "_p"] = txt; else delete nc[kind + "_p"];
  const keep = !S.clipSel || (S.clipSel.oid === o.id && S.clipSel.cid === c.id);   // 失焦是因为点了别的：别把选中抢回来
  clSave(o, clReplace(o, nc), T("片段：AI 延伸"), keep ? c.id : undefined);
  if (keep) S.clipSel = { oid: o.id, cid: c.id, ext: kind };          // 存完仍选中这段 AI 延伸
  renderTimePanel();
};
$("#tpPrompt").addEventListener("blur", () => { setTimeout(() => { tpPromptFor = null; }, 0); });   // change 先于 blur 触发：等它用完再清
$("#tpZones").onclick = () => toggleZones();
$("#tpAlpha").onclick = () => { toggleMaskView(); window.uiSyncTools?.(); };

// 点时间轴 / 「时间」面板以外的地方：Delete 不再删片段（删图层照旧）
addEventListener("mousedown", (e) => {
  if (!e.target.closest?.("#objBars .clip, #objBars .cext, #timePanel, #transport, #layerMenu")) S.clipFocus = null;
}, true);

// ---------- 播放头竖线贯穿图层轨道；点轨道空白处 / 拖 = 换帧 ----------
// 竖线放在 #objBars 里（renderLayers 重写它的内容后再放回去）
const PLAY_LINE = $("#playLine");
function placePlayLine() {
  if (!S.d) { PLAY_LINE.hidden = true; return; }
  const bars = $("#objBars"), k = fx(S.fi ?? S.i) / 100;
  if (PLAY_LINE.parentNode !== bars) bars.appendChild(PLAY_LINE);
  PLAY_LINE.hidden = false;
  PLAY_LINE.style.left = `calc(var(--tlhead) + (100% - var(--tlhead)) * ${k})`;
  renderTicks();
  const i = S.fi ?? S.i;
  if (i !== plLastI) { plLastI = i; if (tlZ > 1) followPlayhead(k); }   // 换帧了（播放 / 方向键 / 点）：播放头出了可见范围就滚过去
}
let plLastI = null;

// ---------- 缩放（Ctrl+滚轮、时间尺左边的滑杆）/ 横向滚动 / 时间尺上的帧号 ----------
let tlZ = 1;
const tlHeadW = () => parseFloat(getComputedStyle($("#timeline")).getPropertyValue("--tlhead")) || 112;
const tlZMax = () => S.d ? Math.max(1, 24 * (S.d.n - 1) / Math.max($("#tlScroll").clientWidth - tlHeadW(), 1)) : 1;   // 放到最大一帧约 24 像素
function setTlZoom(z, anchorX) {                                     // anchorX = 缩放时不动的屏幕横坐标（默认播放头）
  if (!S.d) return;
  const sc = $("#tlScroll"), zmax = tlZMax(), head = tlHeadW(), sr = sc.getBoundingClientRect(), tr = $("#track").getBoundingClientRect();
  z = Math.min(Math.max(z, 1), zmax);
  let p, ax;
  if (anchorX === undefined) {                                       // 播放头：在可见范围里就让它不动，不在就放到左边 30% 处
    p = fx(S.fi ?? S.i) / 100;
    ax = tr.left + p * tr.width;
    if (ax < sr.left + head || ax > sr.right) ax = sr.left + head + (sr.width - head) * 0.3;
  } else { ax = anchorX; p = Math.min(Math.max((ax - tr.left) / tr.width, 0), 1); }
  tlZ = z;
  $("#tlInner").style.setProperty("--tlz", z);
  $("#tlZoom").value = zmax > 1 ? Math.round(100 * Math.log(z) / Math.log(zmax)) : 0;
  sc.scrollLeft = head + p * $("#track").clientWidth - (ax - sr.left);
  renderTicks();
}
$("#tlScroll").addEventListener("wheel", (e) => {                    // Ctrl+滚轮 = 缩放（鼠标下的那一帧不动）；Shift+滚轮 = 横向滚动（浏览器自带）
  if (!(e.ctrlKey || e.metaKey) || !S.d) return;
  e.preventDefault();
  setTlZoom(tlZ * Math.exp(-e.deltaY * 0.002), e.clientX);
}, { passive: false });
$("#tlZoom").addEventListener("input", () => setTlZoom(tlZMax() ** (+$("#tlZoom").value / 100)));
function followPlayhead(k) {
  const sc = $("#tlScroll"), head = tlHeadW(), x = head + k * $("#track").clientWidth;   // 在 #tlInner 里的横坐标
  if (x < sc.scrollLeft + head + 8 || x > sc.scrollLeft + sc.clientWidth - 8) sc.scrollLeft = x - head - (sc.clientWidth - head) * 0.3;
}
let ticksKey = "";
function renderTicks() {                                             // 时间尺上的帧号：间隔按现在的宽度挑（字之间至少约 56 像素）
  const el = $("#tlTicks");
  if (!S.d) { el.innerHTML = ""; ticksKey = ""; return; }
  const W = $("#track").clientWidth, n = S.d.n, key = `${W}:${n}`;
  if (key === ticksKey) return;
  ticksKey = key;
  if (tlZ > tlZMax()) return setTlZoom(tlZMax());                    // 换了更短的视频：缩放超过上限就收回来
  const pxf = W / Math.max(n - 1, 1), steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  const step = steps.find((s) => s * pxf >= 56) || 10000, minor = steps.find((s) => s * pxf >= 8 && step % s === 0) || step;
  let h = "";
  for (let f = 0; f < n; f += minor) h += f % step ? `<i class="mn" style="left:${fx(f)}%"></i>` : `<i style="left:${fx(f)}%"></i><b style="left:${fx(f)}%">${f}</b>`;
  el.innerHTML = h;
}
new ResizeObserver(() => { ticksKey = ""; renderTicks(); }).observe($("#track"));

function scrubFrom(e) {                                              // 按住拖动 = 换帧（同上面的时间尺）
  S.i = frameAtX(e.clientX); draw();
  const move = (ev) => { S.i = frameAtX(ev.clientX); draw(); };
  const up = () => { removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
}
$("#objBars").addEventListener("mousedown", (e) => {
  if (!S.d || e.button !== 0 || e.target.closest(".clip, .cext, .seg, .bh, .mk, .ch, .rtcut, .thead")) return;
  scrubFrom(e);
});
$("#splitBtn").onclick = () => clipKey({ key: "b", shiftKey: false, preventDefault() {} }, true);   // 和 Ctrl+B 一样

// ---------- 操作 ----------
function clSplit(o, t = S.fi ?? S.i) {                               // 在第 t 帧把（选中的 / 播放头上最上面的）片段切成两段
  const c = clSel(o) && t > clSel(o).at && t < clSel(o).at + clSel(o).len ? clSel(o) : clAtPlayhead(o, t);
  if (!c || t <= c.at) return setLog(T("播放头不在这个图层的片段中间：换一帧再分割"), true);
  const { pre, pre_p, ...c2 } = { ...clCutStart(c, t - c.at), id: clNewId() };   // 往前加留在前半段，往后加跟着后半段
  if (c2.m) c2.m = clFreshM(c2.m);
  const { post, post_p, ...c1 } = { ...c, len: t - c.at };
  clSave(o, [...clReplace(o, c1), c2], T("片段：分割"), c2.id);
}
function clFillRoom(o, c, kind) {                                    // AI 填补能补多少帧：按服务端 clips.ext_spans 的规则真算一遍（别的行的片段、别的片段已有的延伸都占帧）
  const n = S.d.n, list = clList(o).map((x) => (x.id === c.id ? { ...x, [kind]: n } : x));
  const x = clipExtSpans(list, n).find((y) => y.cid === c.id && y.kind === kind);
  return x ? x.b - x.a + 1 : 0;
}
function clFill(o, c, kind) {                                         // AI 填补（12-08 用户定）：不切开片段，在它前面 / 后面补满空档，交给 AI 按描述演
  if (clIsBg(o)) return;
  const k = clFillRoom(o, c, kind);
  if (k < 1) return setLog(kind === "post" ? T("这个片段后面没有空档：没法向后填补") : T("这个片段前面没有空档：没法向前填补"), true);
  const nc = { ...c, [kind]: k, ...(c.pre || c.post ? {} : { ext_w: FILL_W }) };   // 框左右放宽：已经有延伸就沿用它的，否则 0.1（原地演）
  clSave(o, clReplace(o, nc), kind === "post" ? T("片段：AI 填补（向后）") : T("片段：AI 填补（向前）"), c.id);
  S.clipSel = { oid: o.id, cid: c.id, ext: kind };                    // 选中补出来的那段：右栏只显示它的帧数和描述
  clFocusDesc(kind);
}
function clFocusDesc() {                                             // 光标进时间轴工具栏的描述框（点斜线块 / AI 填补以后，12-09 用户定）；右栏也切到「时间」
  renderTimePanel();
  window.uiOpenGroup?.("time");
  setTimeout(() => { const i = $("#tpPrompt"); if (i && !i.disabled && i.offsetParent) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 200);   // 等右栏按新的延伸重画完；光标放在最后（已有的描述不被一打字就盖掉）
}
const FILL_W = 0.1;                                                  // AI 填补的框左右放宽（原地演；测试 12-08）
function clHoldN() {                                                 // 「定格 N 帧」的 N（面板上的数字，默认 24）
  const v = Math.round(+$("#clHoldN").value);
  return Number.isFinite(v) && v >= 1 ? v : 24;
}
function clFreeze(o, t = S.fi ?? S.i, L = clHoldN()) {               // 用第 t 帧（画面上现在这一帧）做一个 L 帧的定格片段：分割、插进去、后半段往后挪
  const c = clSel(o) && t >= clSel(o).at && t < clSel(o).at + clSel(o).len ? clSel(o) : clAtPlayhead(o, t);
  if (!c) return setLog(T("播放头不在这个图层的片段里：换一帧再定格"), true);
  if (c.speed === 0) return setLog(T("这已经是定格片段了"), true);
  const n = Math.max(1, S.d.n || 1);
  if (L > 4 * n || t + L >= 4 * n) return setLog(T("定格：帧数太长，存不下"), true);   // 服务端 clips.clean 的上限（4 倍视频长度），先拦下
  const f = clipFrame(c, t);
  const hold = { id: clNewId(), at: t, len: L, src: f, speed: 0, ph: 0, rev: false, row: c.row, ...(c.tf ? { tf: c.tf } : {}) };
  let list = clReplace(o, { ...c, len: t - c.at }).filter((x) => x.len >= 1);
  if (t <= c.at) list = list.filter((x) => x.id !== c.id);
  list.push(hold);
  const rest = { ...clCutStart(c, t - c.at), id: clNewId() };
  if (rest.m) rest.m = clFreshM(rest.m);
  delete rest.pre; delete rest.pre_p;                                // 往前加留在前半段，往后加跟着后半段
  list.push({ ...rest, at: rest.at + L });
  if (t > c.at) list = list.map((x) => (x.id === c.id ? (({ post, post_p, ...r }) => r)(x) : x));
  clSave(o, list, T("片段：定格"), hold.id);
}
function clMergeNext(o, c) {                                         // 右边紧接着的那一段（同一行）和这段能不能合回一段：合并后每一帧都和原来一样才行
  const n = clList(o).find((x) => x.id !== c.id && x.row === c.row && x.at === c.at + c.len);
  if (!n || n.speed !== c.speed || !!n.rev !== !!c.rev || JSON.stringify(c.tf || null) !== JSON.stringify(n.tf || null) || c.post || n.pre) return null;
  const mm = clMergeM(c, n);
  if (!mm) return null;
  const m = { ...c, len: c.len + n.len, ...(c.m || n.m ? { m: mm } : {}), ...(n.post ? { post: n.post, post_p: n.post_p } : {}) };
  for (let t = n.at; t < n.at + n.len; t++) if (clipFrame(m, t) !== clipFrame(n, t)) return null;
  return clValid(o, m) ? { m, n } : null;
}
function clMerge(o, c) {                                              // 接回下一段：两段接得上（同一处切开的）就合回一段
  const r = clMergeNext(o, c);
  if (r) clSave(o, clReplace(o, r.m).filter((x) => x.id !== r.n.id), T("片段：接回下一段"), c.id);
}
function clDup(o, c) {                                                // 副本放在同一时间，换到下面没有重叠的一行
  const d = { ...clOwnCopy(o, c), id: clNewId() };                    // 复制出来的默认单独设置（不然和原来那份叠在一起一起动）
  if (c.m) d.m = clFreshM(c.m);
  d.row = clFitRow([...clList(o), d], d, c.row + 1);
  clSave(o, [...clList(o), d], T("片段：复制"), d.id);
}
function clDelete(o) {
  const c = clSel(o);
  if (!c) return;
  const ext = S.clipSel.ext;
  if (ext && c[ext]) {                                               // 选中的是 AI 延伸：只去掉这段延伸
    const nc = { ...c }; delete nc[ext]; delete nc[ext + "_p"];
    if (!nc.pre && !nc.post) delete nc.ext_w;
    return clSave(o, clReplace(o, nc), T("片段：删除 AI 延伸"), c.id);
  }
  clSave(o, clList(o).filter((x) => x.id !== c.id), T("片段：删除"), null);
}
function clipKey(e, ctrl) {                                          // 04-interact.js 的快捷键先问这里；处理了返回 true
  if (ctrl && !e.shiftKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    if (S.clipFocus === "clip" && S.clipSel && S.clipSel.oid === "bg") { clSplit(bgOwner()); return true; }   // 选中了背景片段：切背景
    const os = selected();
    if (os.length === 1 && canRetime(os[0])) clSplit(os[0]);
    else setLog(T("先选中一个图层（或时间轴上的一个片段）再分割"), true);
    return true;
  }
  if (!ctrl && (e.key === "Delete" || e.key === "Backspace") && S.clipFocus === "clip") {
    const o = S.clipSel && clOwner(S.clipSel.oid);
    if (o && clSel(o)) { e.preventDefault(); clDelete(o); return true; }
  }
  return false;
}

// ---------- 「时间」面板：选中片段的时间位置 / 播放方式 / AI 延伸（renderTimePanel 末尾调用；2026-12-06 用户看样张定的排法） ----------
const clPanelClip = (o) => clPanelItem(o)?.c || null;               // 面板上改的那个片段（选中的是 AI 延伸时 = 它挂着的片段）
function clPanelItem(o, t = S.fi ?? S.i) {                           // 面板上的那一段：{c, ext}，ext = "pre" / "post" 表示选中的是这个片段的 AI 延伸（界面上当单独一段，存法不变）
  const c = clSel(o);
  if (c) return { c, ext: S.clipSel.ext && c[S.clipSel.ext] ? S.clipSel.ext : null };
  const b = clAtPlayhead(o, t);
  if (b) return { c: b, ext: null };
  const L = clList(o), x = clIsBg(o) ? null : clipExtSpans(L, S.d.n).find((y) => t >= y.a && t <= y.b);   // 播放头在 AI 延伸里
  return x ? { c: L.find((y) => y.id === x.cid), ext: x.kind } : null;
}
function clItems(o) {                                                // 列表里的各段：片段 + AI 延伸（各算一段），按开始帧排
  const L = clList(o), it = L.map((c) => ({ c, ext: null, a: c.at, b: c.at + c.len - 1 }));
  if (!clIsBg(o)) for (const x of clipExtSpans(L, S.d.n)) it.push({ c: L.find((y) => y.id === x.cid), ext: x.kind, a: x.a, b: x.b });
  return it.sort((p, q) => p.a - q.a || (p.ext ? 1 : 0) - (q.ext ? 1 : 0));
}
const clItemName = (k, ext) => (uiLanguage === "en" ? `Clip ${k + 1}${ext ? " · AI" : ""}` : `片段 ${k + 1}${ext ? " · AI" : ""}`);
// 同步（用户定）：同步原视频 = 成片第几帧就用原视频第几帧（1×、不倒放）；开始帧同步 = 原视频起点 = 成片开始帧；结束帧同步 = 原视频终点 = 成片结束帧。
// 勾不勾按数据算（对上了就是勾上的）；用户取消勾选的记在这次打开页面里（不存）。勾上 = 把原视频起点挪过去对上；勾着时改成片的开始 / 结束帧，保持对上。
const clUnsync = new Set();
const clSyncOn = (c, k) => !clUnsync.has(c.id + ":" + k) && (k === "all" ? c.speed === 1 && !c.rev && clipFrame(c, c.at) === c.at
  : k === "a" ? c.speed !== 0 && clipFrame(c, c.at) === c.at : c.speed !== 0 && clLast(c) === c.at + c.len - 1);
function clAlignA(c) { const u = Math.floor((c.ph || 0) + 1e-6); return { ...c, src: c.rev ? c.at + u : c.at - u }; }   // 开头对上：第 at 帧用原视频第 at 帧
function clAlignB(c) {                                                // 结尾对上：最后一帧用原视频第 at+len-1 帧
  const u = Math.floor((c.ph || 0) + (c.len - 1) * c.speed + 1e-6), e = c.at + c.len - 1;
  return { ...c, src: c.rev ? e + u : e - u };
}
function clMapHtml(c, n, ext, src) {                                  // 成片 / 原视频两条同比例的条，中间连线 = 原视频这一段放到成片这里
  const pc = (f) => (n > 1 ? (f / (n - 1)) * 100 : 0);
  const a = Math.max(0, c.at), b = Math.min(n - 1, c.at + c.len - 1);
  const lane = (k, inner) => `<div class="cl-lane"><span>${T(k)}</span><div class="cl-bar">${inner}</div></div>`;
  let h = lane("成片", `<i style="left:${pc(a)}%;width:${Math.max(pc(b) - pc(a), 1)}%"></i>` +
    ext.map((x) => `<i class="ai" style="left:${pc(x.a)}%;width:${Math.max(pc(x.b) - pc(x.a), 1)}%"></i>`).join(""));
  if (src) {
    const f0 = c.src, f1 = clLast(c), s0 = Math.min(f0, f1), s1 = Math.max(f0, f1);
    h += `<svg viewBox="0 0 100 10" preserveAspectRatio="none"><path d="M${pc(a)} 0 L${pc(b)} 0 L${pc(s1)} 10 L${pc(s0)} 10 Z" class="cl-link"/>` +
      `<path d="M${pc(a)} 0 L${pc(c.rev ? s1 : s0)} 10 M${pc(b)} 0 L${pc(c.rev ? s0 : s1)} 10" class="cl-link-l"/></svg>` +
      lane("原视频", `<i class="src" style="left:${pc(s0)}%;width:${Math.max(pc(s1) - pc(s0), 1)}%"></i>`);
  }
  return h;
}
function renderClipProps(o) {
  const ok = o && canRetime(o) && S.d, item = ok ? clPanelItem(o) : null, c = item ? item.c : null, xk = item ? item.ext : null;
  $("#clipProps").hidden = !c;
  const t = S.fi ?? S.i;
  if (S.d) $$("#rtClips .cl-mini em").forEach((em) => { em.style.left = fx(t) + "%"; });   // 迷你时间轴的播放头跟着换帧
  ["#clSplit", "#clDup", "#clMerge", "#clDel"].forEach((id) => { $(id).disabled = !c; });
  if (!c) return renderTransport();
  if (!clSel(o) && !(S.clipSel && S.clipSel.oid === "bg")) S.clipSel = { oid: o.id, cid: c.id, ...(xk ? { ext: xk } : {}) };   // 没点过片段：默认是播放头上的那段（选中的是背景片段：不改，Ctrl+B / Delete 照旧作用在背景上）
  const en = uiLanguage === "en", L = clList(o), n = S.d.n, items = clItems(o);
  const k = items.findIndex((x) => x.c.id === c.id && x.ext === xk), clipName = clItemName(k, xk);
  $("#timeName").innerHTML = `<span>${esc(o.name)}</span> · <span>${en ? `clip ${k + 1} / ${items.length}` : `片段 ${k + 1} / ${items.length}`}${xk ? " · AI" : ""}</span>`;   // 名字单独一段（图层名不翻译）
  const show = (id, on) => { $(id).style.display = on ? "" : "none"; };   // 这几行 CSS 有 display，hidden 盖不住
  show("#clPosSec", !xk); show("#clPlaySec", !xk);                   // 选中的是 AI 延伸：只显示它自己的帧数、描述、框左右放宽
  show("#clPreRow", xk !== "post"); show("#clPostRow", xk !== "pre");
  $("#clPosTitle").textContent = `${clipName} · ${T("时间位置")}`;
  $("#clExtTitle").textContent = `${xk ? clItemName(k, null) : clipName} · ${T("AI 延伸")}`;
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  const hold = c.speed === 0, ext = clipExtSpans(L, n).filter((x) => x.cid === c.id);
  set("#clAt", c.at); set("#clEnd", c.at + c.len - 1); set("#clSrc", c.src);
  $("#clLen").textContent = en ? `${c.len} frames` : `共 ${c.len} 帧`;
  $("#clSrcEnd").textContent = clLast(c);                              // 原视频终点：由长度和速度算出来（只读）
  $("#clSrc").min = o.start; $("#clSrc").max = o.end;
  $("#clSrcTo").style.display = hold ? "none" : "";                    // 定格：只停在原视频一帧
  const setHtml = (id, h) => { if ($(id).dataset.h !== h) { $(id).dataset.h = h; $(id).innerHTML = h; } };   // 播放时每帧都会调：没变就不重写
  setHtml("#clMap", clMapHtml(c, n, [], true));
  const one = c.speed === 1 && !c.rev;
  $("#clSync").disabled = hold || !one; $("#clSync").checked = one && clSyncOn(c, "all");
  $("#clSyncRow").classList.toggle("dis", hold || !one);
  for (const [id, kk] of [["#clSyncA", "a"], ["#clSyncB", "b"]]) {
    const el = $(id);
    el.disabled = hold || one;
    el.checked = !hold && !one && clSyncOn(c, kk);
    el.closest("label").classList.toggle("dis", el.disabled);
  }
  $("#clSpeedRow").classList.toggle("dis", hold);
  $$("#clSpeedSeg [data-v]").forEach((b) => { b.disabled = hold; b.classList.toggle("on", !hold && +b.dataset.v === c.speed); });
  $("#clSpeed").disabled = hold;
  set("#clSpeed", hold ? "" : c.speed);
  $("#clRev").disabled = hold; $("#clRev").checked = !!c.rev;
  $("#clFreeze").disabled = hold || !(t >= c.at && t < c.at + c.len);
  $("#clSlowNote").hidden = !(c.speed > 0 && c.speed < 1);
  set("#clPre", c.pre || 0); set("#clPost", c.post || 0);
  set("#clPreP", c.pre_p || ""); set("#clPostP", c.post_p || "");
  $("#clPreP").disabled = !c.pre; $("#clPostP").disabled = !c.post;
  set("#clExtW", c.ext_w ?? 1); $("#clExtW").disabled = !(c.pre || c.post);   // 框左右放宽 ×（没有 = 1，服务端 clips.EXT_PAD_X）
  setHtml("#clExtMap", clMapHtml(c, n, xk ? ext.filter((x) => x.kind === xk) : ext, false));
  const own = clipOwn(c);
  $$("#clOwnSw [data-own]").forEach((b) => { const on = (b.dataset.own === "1") === own; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  $("#clSplit").disabled = !!xk || !(t > c.at && t < c.at + c.len);
  $("#clMerge").disabled = !!xk || !clMergeNext(o, c);
  $("#clDup").disabled = !!xk;
  renderTransport();                                                  // 时间轴上面的工具栏跟着选中的片段 / 播放头
}
function clEditSel(fn, label) {
  const o = selected()[0], c = o && clPanelClip(o);
  if (!c || !canRetime(o)) return;
  const nc = fn(c, o);
  if (!nc) return renderTimePanel();
  clSave(o, clReplace(o, nc), label, nc.id);
}
const clNum = (id) => { const v = Math.round(+$(id).value); return Number.isFinite(v) ? v : null; };
const clOk = (o, c) => (clValid(o, c) ? c : (setLog(T("片段用到的原视频帧超出了这个图层"), true), null));
$("#clAt").onchange = () => clEditSel((c, o) => {                     // 成片开始帧：同步着 = 截取（开头对上），没同步 = 整段挪
  const v = clNum("#clAt"), end = c.at + c.len - 1;
  if (v === null || v === c.at) return null;
  if (c.speed !== 0 && clSyncOn(c, "all") && c.speed === 1 && !c.rev) return v > end ? null : clOk(o, clCutStart(c, v - c.at));
  if (c.speed !== 0 && c.speed !== 1 || c.rev) {
    if (clSyncOn(c, "a")) return v > end ? null : clOk(o, clAlignA({ ...c, at: v, len: end - v + 1, ph: 0 }));
    if (clSyncOn(c, "b")) return v > end ? null : clOk(o, clAlignB({ ...c, at: v, len: end - v + 1, ph: 0 }));
  }
  return { ...c, at: v };
}, T("片段：移动"));
$("#clEnd").onchange = () => clEditSel((c, o) => {                    // 成片结束帧：结束帧同步着 = 结尾对上，否则 = 截取 / 拉长
  const v = clNum("#clEnd");
  if (v === null || v < c.at) return null;
  const nc = { ...c, len: v - c.at + 1 };
  if (c.speed !== 0 && (c.speed !== 1 || c.rev) && clSyncOn(c, "b")) return clOk(o, clAlignB({ ...nc, ph: 0 }));
  return clFitLen(o, nc);
}, T("片段：截取"));
$("#clSrc").onchange = () => clEditSel((c, o) => {
  const v = clNum("#clSrc");
  if (v === null) return null;
  return clOk(o, clFitLen(o, { ...c, src: Math.max(o.start, Math.min(o.end, v)), ph: 0 }));
}, T("片段：原视频起点"));
function clSyncToggle(k, on) {                                        // 勾上 = 原视频起点挪过去对上；取消 = 只记住（之后改成片帧不再保持对上）
  const o = selected()[0], c = o && clPanelClip(o);
  if (!c) return;
  const key = c.id + ":" + k;
  if (!on) { clUnsync.add(key); return renderClipProps(o); }
  clUnsync.delete(key);
  if (k === "a") clUnsync.add(c.id + ":b"); else if (k === "b") clUnsync.add(c.id + ":a");   // 改了速度只能对上一头
  else clUnsync.delete(c.id + ":a"), clUnsync.delete(c.id + ":b");
  const nc = k === "b" ? clAlignB({ ...c, ph: 0 }) : clAlignA({ ...c, ph: 0 });
  if (nc.src === c.src) return renderClipProps(o);
  if (!clValid(o, nc)) { setLog(T("对不上：原视频里没有这几帧（超出了这个图层）"), true); return renderClipProps(o); }
  clSave(o, clReplace(o, nc), T("片段：同步原视频"), c.id);
}
$("#clSync").onchange = (e) => clSyncToggle("all", e.target.checked);
$("#clSyncA").onchange = (e) => clSyncToggle("a", e.target.checked);
$("#clSyncB").onchange = (e) => clSyncToggle("b", e.target.checked);
$("#clShift").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); });
$("#clShift").onchange = () => {                                       // 提前 / 延迟：整段挪 N 帧（原视频那一段不变），填完回到 0
  const v = clNum("#clShift");
  $("#clShift").value = 0;
  if (!v) return;
  clEditSel((c) => ({ ...c, at: c.at + v }), v < 0 ? T("片段：提前") : T("片段：延迟"));
};
function clSetSpeed(sp) {                                             // 改速度：开始帧不变、长度跟着变；勾了结束帧同步 = 结尾不变（开头跟着速度变）
  clEditSel((c, o) => {
    sp = Math.round(Math.min(4, Math.max(0.25, +sp || 1)) * 1000) / 1000;
    if (!c.speed || sp === c.speed) return null;
    const len = Math.max(1, Math.round(c.len * c.speed / sp));
    if (clSyncOn(c, "b") && (c.speed !== 1 || c.rev)) {
      const end = c.at + c.len - 1, last = clLast(c), u = Math.floor((len - 1) * sp + 1e-6);
      return clOk(o, { ...c, speed: sp, ph: 0, at: end - len + 1, len, src: c.rev ? last + u : last - u });
    }
    return clFitLen(o, { ...c, speed: sp, ph: 0, len });
  }, T("片段：速度"));
}
$("#clSpeedSeg").addEventListener("click", (e) => { const b = e.target.closest("[data-v]"); if (b) clSetSpeed(+b.dataset.v); });
$("#clSpeed").onchange = () => clSetSpeed($("#clSpeed").value);
$("#clOwnSw").addEventListener("click", (e) => {                     // 跟随图层 / 单独设置 ✥
  const b = e.target.closest("[data-own]"), o = selected()[0], c = o && clPanelClip(o);
  if (!b || !c || (b.dataset.own === "1") === clipOwn(c)) return;
  clSetOwn(o, c, b.dataset.own === "1");
});
$("#clRev").onchange = () => clEditSel((c, o) => clFitLen(o, { ...c, rev: !c.rev, src: clLast(c), ph: 0 }), T("片段：倒放"));
function clSetExt(kind) {                                             // AI 延伸：往前 / 往后加几帧（0 = 不加）+ 这几帧在做什么
  clEditSel((c) => {
    const v = Math.max(0, Math.min(4 * S.d.n, clNum(kind === "pre" ? "#clPre" : "#clPost") || 0));
    const txt = $(kind === "pre" ? "#clPreP" : "#clPostP").value.trim().slice(0, 300);
    if (v === (c[kind] || 0) && txt === (c[kind + "_p"] || "")) return null;
    const nc = { ...c };
    if (v) nc[kind] = v; else delete nc[kind];
    if (v && txt) nc[kind + "_p"] = txt; else delete nc[kind + "_p"];
    return nc;
  }, T("片段：AI 延伸"));
}
$("#clExtW").onchange = () => clEditSel((c) => {                      // 框左右放宽 ×：0–3，1 = 默认（不写）
  const v = Math.round(Math.max(0, Math.min(3, +$("#clExtW").value || 0)) * 1000) / 1000;
  if (v === (c.ext_w ?? 1)) return null;
  const nc = { ...c };
  if (v === 1) delete nc.ext_w; else nc.ext_w = v;
  return nc;
}, T("片段：框左右放宽"));
$("#clPre").onchange = () => clSetExt("pre");
$("#clPost").onchange = () => clSetExt("post");
$("#clPreP").onchange = () => clSetExt("pre");
$("#clPostP").onchange = () => clSetExt("post");
for (const id of ["#clPreP", "#clPostP", "#clHoldN"]) $(id).addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); });
$("#clSplit").onclick = () => { const o = selected()[0]; if (o && canRetime(o)) clSplit(o); };
$("#clFreeze").onclick = () => { const o = selected()[0]; if (o && canRetime(o)) clFreeze(o); };
$("#clDel").onclick = () => { const o = selected()[0], it = o && canRetime(o) && clPanelItem(o); if (it) { S.clipSel = { oid: o.id, cid: it.c.id, ...(it.ext ? { ext: it.ext } : {}) }; clDelete(o); } };
$("#clDup").onclick = () => { const o = selected()[0], c = o && clPanelClip(o); if (c && canRetime(o)) clDup(o, c); };
$("#clMerge").onclick = () => { const o = selected()[0], c = o && clPanelClip(o); if (c && canRetime(o)) clMerge(o, c); };
