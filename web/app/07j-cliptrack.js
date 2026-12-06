// 视频 PS 前端 7j：时间轴上的片段轨道（2026-12-05 用户定，像剪映）。数据和计算在 07h-retime.js / 服务端 app/clips.py。
// 每个普通图层一条轨道，里面是它的片段；同一个图层的片段可以重叠，重叠的放在不同的行（行号小的盖在上面）。
// - 点片段 = 选中（图层也选中）；拖中间 = 挪时间（上下拖 = 换行）；拖两端 = 截取（留下的帧位置不变）。
// - Ctrl+B = 在播放头分割（选中了「原视频」轨就切原视频）；Delete = 删除选中的片段（焦点在时间轴上时）。
// - 「时间」面板：选中片段的开始帧 / 结束帧 / 原视频从第几帧 / 速度 / 倒放 / 第几行、分割、定格、删除片段。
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
const clIdentity = (o, c) => c.at === o.start && c.src === o.start && c.len === o.end - o.start + 1 && c.speed === 1 && !(c.ph || 0) && !c.rev && c.row === 0;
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
function clipBar(o) {
  const list = clList(o), rows = clRows(o), sel = clSel(o), en = uiLanguage === "en";
  const h = rows * CL_ROW_H + (rows - 1) * CL_ROW_GAP, sp = bodySpan(o);
  const blocks = list.map((c) => {
    const a = Math.max(0, c.at), b = Math.min(S.d.n - 1, c.at + c.len - 1);
    if (a > b) return "";
    const top = c.row * (CL_ROW_H + CL_ROW_GAP), lab = clLabel(c);
    const tip = en ? `${o.name}: frames ${c.at}–${c.at + c.len - 1}, source ${c.src}${c.speed ? "–" + clLast(c) : ""}${lab ? " · " + lab : ""}. Drag to move (up / down = row), drag the ends to trim, Ctrl+B splits at the playhead`
      : `${o.name}：第 ${c.at}–${c.at + c.len - 1} 帧，原视频 ${c.src}${c.speed ? "–" + clLast(c) : ""}${lab ? " · " + lab : ""}。拖动 = 挪时间（上下拖换行），拖两端 = 截取，Ctrl+B 在播放头分割`;
    return `<div class="seg clip${c.speed === 0 ? " hold" : ""}${sel && sel.id === c.id ? " csel" : ""}" data-cid="${esc(c.id)}" style="left:${fx(a)}%;width:${Math.max(fx(b) - fx(a), 0.5)}%;top:${top}px;height:${CL_ROW_H}px;background:${o.color}" title="${esc(tip)}">` +
      `<span class="bar-nm">${esc(o.name)}${lab ? ` · ${esc(lab)}` : ""}${clipOwn(c) ? " ✥" : ""}</span><i class="ch" data-e="start"></i><i class="ch" data-e="end"></i></div>`;
  }).join("");
  const tip = sp ? (en ? `${o.name}: frames ${sp[0]}–${sp[1]}` : `${o.name}：第 ${sp[0]}–${sp[1]} 帧`) : o.name;
  return `<div class="bar cbar${clIsBg(o) ? " bgbar" : ""} ${S.sel.has(o.id) ? "sel" : ""}" data-oid="${o.id}" style="height:${h}px" title="${esc(tip)}">${blocks}</div>`;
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
    blk.style.left = fx(a) + "%"; blk.style.width = Math.max(fx(b) - fx(a), 0.5) + "%";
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
// ---------- 吸附（像剪映）：拖片段 / 两端靠近播放头、别的片段的头尾、视频头尾、原视频切点时对齐 ----------
// 边界用「片段从第 at 帧开始、到第 at+len 帧之前结束」：吸到播放头 = 从播放头这一帧开始 / 在播放头之前结束
const CL_SNAP_PX = 10;
function clSnapTargets(oid, cid) {
  const t = [0, S.d.n, S.fi ?? S.i, ...(S.d.vseg ? S.d.vseg.cuts : [])];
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

// ---------- 右键片段：分割 / 定格 / 复制 / 倒放 / 速度 / 删除（都能撤销，和「时间」面板同一套） ----------
$("#objBars").addEventListener("contextmenu", (e) => {
  const el = e.target.closest(".clip"), bar = el && el.closest(".bar"), o = bar && clOwner(bar.dataset.oid);
  if (!el || !o || !S.d || e.target.closest(".mk, .rtcut")) return;    // ◆ 有自己的右键菜单（07g-motion.js）
  e.preventDefault();
  const c = clList(o).find((x) => x.id === el.dataset.cid);
  if (!c) return;
  const bg = clIsBg(o);                                              // 背景：没有复制 / 单独设置（单行、没有自己的位置）
  if (!bg && (!S.sel.has(o.id) || S.sel.size > 1)) select(o.id);
  S.clipSel = { oid: o.id, cid: c.id }; S.clipFocus = "clip";
  renderLayers();
  const t = S.fi ?? S.i, en = uiLanguage === "en", hold = c.speed === 0, on = t >= c.at && t < c.at + c.len;
  const it = (act, label, extra = "") => `<div data-act="${act}"${extra}>${label}</div>`;
  const m = $("#layerMenu");
  m.innerHTML = `<div class="note">${esc(o.name)} · ${en ? `frames ${c.at}–${c.at + c.len - 1}` : `第 ${c.at}–${c.at + c.len - 1} 帧`}</div>` +
    (t > c.at && t < c.at + c.len ? it("split", T("在播放头分割（Ctrl+B）")) : `<div class="note">${T("播放头不在这个片段中间：不能分割")}</div>`) +
    (!hold && on ? it("freeze", T("在播放头定格（先填秒数，默认 1 秒）")) : "") +
    (bg ? "" : it("dup", T("复制片段"))) +
    (hold ? "" : `<div class="sep"></div>` + it("rev", (c.rev ? "✓ " : "") + T("倒放")) +
      [0.5, 1, 2].map((v) => it("speed", (c.speed === v ? "✓ " : "") + `${v}×`, ` data-v="${v}"`)).join("")) +
    (clMergeNext(o, c) ? it("merge", T("与下一段合并")) : "") +
    (bg ? "" : `<div class="sep"></div>` + (clipOwn(c) ? it("follow", T("恢复跟随图层")) : it("own", T("单独设置（只改这个片段的位置 / 重绘范围）")))) +
    `<div class="sep"></div>` + it("reset", bg ? T("还原背景（照原时间）") : T("还原整个图层（照原时间）")) + it("del", T("删除片段（Delete）"), ' class="danger"');
  m.hidden = false;
  m.style.left = Math.min(e.clientX, innerWidth - 230) + "px";
  m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + "px";
  m.onclick = (ev) => {
    const a = ev.target.closest("[data-act]");
    if (!a) return;
    m.hidden = true;
    const act = a.dataset.act;
    if (act === "split") return clSplit(o);
    if (act === "freeze") return clFreeze(o);
    if (act === "del") return clDelete(o);
    if (act === "own" || act === "follow") return clSetOwn(o, c, act === "own");
    if (act === "reset") return clToLayer(o, c, T("片段：照原时间"));   // 去掉所有片段，这个片段的位置 / 重绘设置写回图层
    if (act === "merge") return clMerge(o, c);
    if (act === "dup") return clDup(o, c);
    if (act === "rev") return clSave(o, clReplace(o, clFitLen(o, { ...c, rev: !c.rev, src: clLast(c), ph: 0 })), T("片段：倒放"), c.id);
    if (act === "speed") {                                           // 同「时间」面板的速度：开始帧不变，长度跟着变
      const sp = +a.dataset.v;
      if (sp === c.speed) return;
      return clSave(o, clReplace(o, clFitLen(o, { ...c, speed: sp, ph: 0, len: Math.max(1, Math.round(c.len * c.speed / sp)) })), T("片段：速度"), c.id);
    }
  };
});

// 点时间轴 / 「时间」面板以外的地方：Delete 不再删片段（删图层照旧）
addEventListener("mousedown", (e) => {
  if (!e.target.closest?.("#objBars .clip, #vsegTrack, #timePanel, #vsegPanel, #splitBtn")) S.clipFocus = null;
}, true);

// ---------- 播放头竖线贯穿图层轨道；点轨道空白处 / 拖 = 换帧 ----------
// 竖线放在 #objBars 里（renderLayers 重写它的内容后再放回去），「原视频」轨里另有一条 .vseg-ph（renderVseg 画）
const PLAY_LINE = $("#playLine");
function placePlayLine() {
  if (!S.d) { PLAY_LINE.hidden = true; return; }
  const bars = $("#objBars"), k = fx(S.fi ?? S.i) / 100;
  if (PLAY_LINE.parentNode !== bars) bars.appendChild(PLAY_LINE);
  PLAY_LINE.hidden = false;
  PLAY_LINE.style.left = `calc(var(--tlhead) + (100% - var(--tlhead)) * ${k})`;
  const v = $("#vsegTrack .vseg-ph");
  if (v) v.style.left = k * 100 + "%";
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
  if (!S.d || e.button !== 0 || e.target.closest(".clip, .seg, .bh, .mk, .ch, .rtcut, .thead")) return;
  scrubFrom(e);
});
$("#splitBtn").onclick = () => clipKey({ key: "b", shiftKey: false, preventDefault() {} }, true);   // 和 Ctrl+B 一样

// ---------- 操作 ----------
function clSplit(o, t = S.fi ?? S.i) {                               // 在第 t 帧把（选中的 / 播放头上最上面的）片段切成两段
  const c = clSel(o) && t > clSel(o).at && t < clSel(o).at + clSel(o).len ? clSel(o) : clAtPlayhead(o, t);
  if (!c || t <= c.at) return setLog(T("播放头不在这个图层的片段中间：换一帧再分割"), true);
  const c2 = { ...clCutStart(c, t - c.at), id: clNewId() };
  if (c2.m) c2.m = clFreshM(c2.m);
  clSave(o, [...clReplace(o, { ...c, len: t - c.at }), c2], T("片段：分割"), c2.id);
}
async function clFreeze(o, t = S.fi ?? S.i) {                        // 在第 t 帧停住（先问秒数，默认 1 秒）：分割、插一个定格片段、后半段往后挪
  const c = clSel(o) && t >= clSel(o).at && t < clSel(o).at + clSel(o).len ? clSel(o) : clAtPlayhead(o, t);
  if (!c) return setLog(T("播放头不在这个图层的片段里：换一帧再定格"), true);
  if (c.speed === 0) return setLog(T("这已经是定格片段了"), true);
  const fps = Math.max(1, +(S.d.fps || 24)), n = Math.max(1, S.d.n || 1);   // 弹窗之前记下 fps / 总帧数（用点下去那一刻的项目）
  const d0 = S.d, pid0 = S.pid, oid0 = o.id;                        // 弹窗期间可能换项目 / 换图层：确认以后要对一下
  const raw = await uiPrompt(T("定格几秒？（默认 1，可以填 0.5 这样的小数）"), "1");
  if (S.d !== d0 || S.pid !== pid0 || (!clIsBg(o) && obj(oid0) !== o)) return;   // 已经不是点开时那个项目 / 图层：不提交（背景每次取都是新对象，只比项目）
  if (raw === null || !String(raw).trim()) return setLog(T("定格：没有填秒数，没有改动"));
  const sec = Number(String(raw).trim());
  if (!Number.isFinite(sec) || sec <= 0) return setLog(T("定格：秒数要填大于 0 的数字"), true);
  const L = Math.max(1, Math.round(sec * fps)), f = clipFrame(c, t);
  if (L > 4 * n || t + L >= 4 * n) return setLog(T("定格：秒数太长，存不下"), true);   // 服务端 clips.clean 的上限（4 倍视频长度），先拦下
  const hold = { id: clNewId(), at: t, len: L, src: f, speed: 0, ph: 0, rev: false, row: c.row, ...(c.tf ? { tf: c.tf } : {}) };
  let list = clReplace(o, { ...c, len: t - c.at }).filter((x) => x.len >= 1);
  if (t <= c.at) list = list.filter((x) => x.id !== c.id);
  list.push(hold);
  const rest = { ...clCutStart(c, t - c.at), id: clNewId() };
  if (rest.m) rest.m = clFreshM(rest.m);
  list.push({ ...rest, at: rest.at + L });
  clSave(o, list, T("片段：定格"), hold.id);
}
function clMergeNext(o, c) {                                         // 右边紧接着的那一段（同一行）和这段能不能合回一段：合并后每一帧都和原来一样才行
  const n = clList(o).find((x) => x.id !== c.id && x.row === c.row && x.at === c.at + c.len);
  if (!n || n.speed !== c.speed || !!n.rev !== !!c.rev || JSON.stringify(c.tf || null) !== JSON.stringify(n.tf || null)) return null;
  const mm = clMergeM(c, n);
  if (!mm) return null;
  const m = { ...c, len: c.len + n.len, ...(c.m || n.m ? { m: mm } : {}) };
  for (let t = n.at; t < n.at + n.len; t++) if (clipFrame(m, t) !== clipFrame(n, t)) return null;
  return clValid(o, m) ? { m, n } : null;
}
function clMerge(o, c) {                                              // 两段接得上（同一处切开的）：合回一段
  const r = clMergeNext(o, c);
  if (r) clSave(o, clReplace(o, r.m).filter((x) => x.id !== r.n.id), T("片段：合并"), c.id);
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
  clSave(o, clList(o).filter((x) => x.id !== c.id), T("片段：删除"), null);
}
function clipKey(e, ctrl) {                                          // 04-interact.js 的快捷键先问这里；处理了返回 true
  if (ctrl && !e.shiftKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    if (S.clipFocus === "vseg") { $("#vsegCut").click(); return true; }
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

// ---------- 「时间」面板：选中片段的属性（renderTimePanel 末尾调用） ----------
function renderClipProps(o) {
  const ok = o && canRetime(o) && S.d, c = ok ? clSel(o) || clAtPlayhead(o) : null;
  $("#clipProps").hidden = !c;
  if (!c) return;
  if (!clSel(o) && !(S.clipSel && S.clipSel.oid === "bg")) S.clipSel = { oid: o.id, cid: c.id };   // 选中的是背景片段：不改（Ctrl+B / Delete 照旧作用在背景上）              // 没点过片段：默认是播放头上的那个
  const en = uiLanguage === "en", L = clList(o), k = L.findIndex((x) => x.id === c.id);
  $("#timeName").innerHTML = `<span>${esc(o.name)}</span> · <span>${en ? `clip ${k + 1} / ${L.length}` : `片段 ${k + 1} / ${L.length}`}</span>`;   // 名字单独一段（图层名不翻译）
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  set("#clAt", c.at); set("#clEnd", c.at + c.len - 1); set("#clSrc", c.src); set("#clRow", c.row + 1);
  $("#clLen").textContent = en ? `(${c.len} frames)` : `（共 ${c.len} 帧）`;
  $("#clSrcEnd").textContent = clipFrame(c, c.at + c.len - 1);          // 原视频终点：由长度和速度算出来（只读）
  $("#clSrc").min = o.start; $("#clSrc").max = o.end;
  const hold = c.speed === 0;
  $("#clSpeedRow").style.display = hold ? "none" : "";
  $("#clRevRow").style.display = hold ? "none" : "";
  $("#clSrcTo").style.display = hold ? "none" : "";                   // 定格：只停在原视频一帧
  if (!hold) set("#clSpeed", c.speed);
  $("#clRev").checked = !!c.rev;
  const own = clipOwn(c);
  $$("#clOwnSw [data-own]").forEach((b) => { const on = (b.dataset.own === "1") === own; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  $("#clOwnNote").textContent = own ? T("改位置、主体重绘范围只影响这一段") : T("改位置、主体重绘范围 = 改整个图层，跟随的片段一起变");
  const t = S.fi ?? S.i;
  $("#clSplit").disabled = !(t > c.at && t < c.at + c.len);
  $("#clFreeze").disabled = hold || !(t >= c.at && t < c.at + c.len);
  $("#clMerge").disabled = !clMergeNext(o, c);
}
function clEditSel(fn, label) {
  const o = selected()[0], c = o && clSel(o);
  if (!c) return;
  const nc = fn(c);
  if (!nc) return renderTimePanel();
  clSave(o, clReplace(o, nc), label, nc.id);
}
const clNum = (id) => { const v = Math.round(+$(id).value); return Number.isFinite(v) ? v : null; };
$("#clAt").onchange = () => clEditSel((c) => { const v = clNum("#clAt"); return v === null ? null : { ...c, at: v }; }, T("片段：移动"));
$("#clEnd").onchange = () => { const o = selected()[0]; clEditSel((c) => { const v = clNum("#clEnd"); return v === null ? null : clFitLen(o, { ...c, len: Math.max(1, v - c.at + 1) }); }, T("片段：截取")); };
$("#clSrc").onchange = () => { const o = selected()[0]; clEditSel((c) => { const v = clNum("#clSrc"); if (v === null) return null;
  const nc = clFitLen(o, { ...c, src: Math.max(o.start, Math.min(o.end, v)), ph: 0 }); return clValid(o, nc) ? nc : null; }, T("片段：原视频起点")); };
$("#clSpeed").onchange = () => { const o = selected()[0]; clEditSel((c) => {
  const sp = Math.round(Math.min(4, Math.max(0.25, +$("#clSpeed").value || 1)) * 1000) / 1000;
  if (!c.speed || sp === c.speed) return null;
  return clFitLen(o, { ...c, speed: sp, ph: 0, len: Math.max(1, Math.round(c.len * c.speed / sp)) }); }, T("片段：速度")); };
$("#clOwnSw").addEventListener("click", (e) => {                     // 跟随图层 / 单独设置 ✥
  const b = e.target.closest("[data-own]"), o = selected()[0], c = o && clSel(o);
  if (!b || !c || (b.dataset.own === "1") === clipOwn(c)) return;
  clSetOwn(o, c, b.dataset.own === "1");
});
$("#clRev").onchange = () => { const o = selected()[0]; clEditSel((c) => clFitLen(o, { ...c, rev: !c.rev, src: clLast(c), ph: 0 }), T("片段：倒放")); };
$("#clRow").onchange = () => { const o = selected()[0]; clEditSel((c) => { const v = clNum("#clRow"); if (v === null) return null;
  const want = Math.max(0, Math.min(31, v - 1)); return { ...c, row: clFitRow(clList(o), c, want) }; }, T("片段：换行")); };
$("#clSplit").onclick = () => { const o = selected()[0]; if (o && canRetime(o)) clSplit(o); };
$("#clFreeze").onclick = () => { const o = selected()[0]; if (o && canRetime(o)) clFreeze(o); };
$("#clDel").onclick = () => { const o = selected()[0]; if (o) clDelete(o); };
$("#clDup").onclick = () => { const o = selected()[0], c = o && clSel(o); if (c && canRetime(o)) clDup(o, c); };
$("#clMerge").onclick = () => { const o = selected()[0], c = o && clSel(o); if (c && canRetime(o)) clMerge(o, c); };
$("#rtClips").addEventListener("click", (e) => {                     // 点片段列表里的一行 = 选中这个片段
  const row = e.target.closest("[data-cid]"), o = selected()[0];
  if (!row || !o) return;
  S.clipSel = { oid: o.id, cid: row.dataset.cid };
  S.clipFocus = "clip";
  renderLayers();
});

// ---------- 「原视频」轨（视频分段）：点一段 = 选中它（Ctrl+B 切原视频） ----------
$("#vsegTrack").addEventListener("mousedown", (e) => {
  if (!S.d || e.button !== 0 || e.target.closest(".vseg-cut")) return;
  const seg = e.target.closest(".vseg-seg");
  S.clipFocus = "vseg";
  S.vsegSel = seg ? +seg.dataset.k : null;
  S.clipSel = null;
  renderVseg();
}, true);
