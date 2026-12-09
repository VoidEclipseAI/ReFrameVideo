// 视频 PS 前端 7h：图层片段（像剪映：一个图层的时间由几个片段组成）和复制图层。
// 服务端 app/clips.py 同一套计算（clipFrame / clipsCombined / clipExtSpans），改一边要改另一边（tests/refactor/test_clips.py 用 node 对比两边）。
// 图层字段 clips = [{id, at, len, src, speed, ph, rev, row, tf?, m?, pre?, post?, pre_p?, post_p?}]（没有 = 照原时间；[] = 整段不出现）；部位跟父图层走。
// pre / post = AI 延伸：片段前面 / 后面加几帧（只延伸到空档），这几帧在片段第一帧 / 最后一帧放宽后的框里由 AI 画这个人（-2）。
// 第 t 帧（at ≤ t < at + len）片段显示原视频第 src ± floor(ph + (t − at) × speed) 帧；speed 0 = 定格；片段可以重叠，row 小的盖在上面。
// 两套时钟：本体第 t 帧取原视频第 timeMap(o)[t] 帧（-1 = 这一帧没有，-2 = AI 延伸）；原位置的洞照原时间（ghostFrames(o, true)）。
// 片段的编辑（时间轴轨道、分割 / 定格 / 删除、选中片段的属性）在 07j-cliptrack.js。
const RT_ABSENT = -1, RT_RUNOUT = -2;
function clipFrame(c, t) {                                           // 片段 c 在第 t 帧显示原视频第几帧；不在片段里 = null
  const k = t - c.at;
  if (k < 0 || k >= c.len) return null;
  const u = Math.floor((c.ph || 0) + k * c.speed + 1e-6);
  return c.rev ? c.src - u : c.src + u;
}
// 片段自己的主体重绘范围（字段 m，2026-12-05 用户定「跟片段走」；同服务端 clips.CLIP_FIELDS / inst_fields）：
// 没写的用图层的；主体扩绘区 / 局部保留的帧范围按片段开头算（没有 = 不限）。
const CLIP_FIELDS = ["ring_redraw", "box_redraw", "edge_fill", "ext_masks", "keep_masks"], CLIP_RANGED = ["ext_masks", "keep_masks"];
function clipInstFields(c) {                                         // 分身要盖在图层字段上的那些（帧范围换成视频帧号）
  const out = {};
  for (const [k, v] of Object.entries(c.m || {}))
    out[k] = CLIP_RANGED.includes(k) ? v.map((x) => ({ ...x, start: x.start == null ? null : c.at + x.start, end: x.end == null ? null : c.at + x.end })) : v;
  return out;
}
function clipExtSpans(cl, n) {                                       // AI 延伸实际占的帧（同服务端 clips.ext_spans）：[{cid, kind, a, b, src, text}]
  const used = new Array(n).fill(false);
  for (const c of cl) for (let t = Math.max(0, c.at); t < Math.min(n, c.at + c.len); t++) used[t] = true;
  const out = [];
  for (const kind of ["post", "pre"]) {
    const order = [...cl].sort(kind === "post" ? (a, b) => (a.at + a.len) - (b.at + b.len) || a.row - b.row : (a, b) => b.at - a.at || a.row - b.row);
    for (const c of order) {
      const k = Math.round(c[kind] || 0);
      if (!k) continue;
      const step = kind === "post" ? 1 : -1, ts = [];
      for (let t = kind === "post" ? c.at + c.len : c.at - 1; ts.length < k && t >= 0 && t < n && !used[t]; t += step) ts.push(t);
      if (!ts.length) continue;
      for (const t of ts) used[t] = true;
      out.push({ cid: c.id, kind, a: Math.min(...ts), b: Math.max(...ts), src: kind === "post" ? clipFrame(c, c.at + c.len - 1) : c.src, text: c[kind + "_p"] || "",
                 pad: c.ext_w ?? 1 });                                // 框左右放宽 ×（同服务端 clips.EXT_PAD_X）
    }
  }
  return out;
}
function clipsCombined(cl, s, e, n) {                                // 整个图层一张表：每帧取最上面那一行的片段；AI 延伸的帧 = -2
  const m = new Array(n).fill(RT_ABSENT);
  for (const c of [...cl].sort((a, b) => b.row - a.row))
    for (let t = Math.max(0, c.at); t < Math.min(n, c.at + c.len); t++) m[t] = clipFrame(c, t);
  for (const x of clipExtSpans(cl, n)) for (let t = x.a; t <= x.b; t++) if (m[t] === RT_ABSENT) m[t] = RT_RUNOUT;
  return m;
}

const rtRoot = (o) => (o && o.parent_id ? obj(o.parent_id) : o);
function retimeKey(o) {
  if (o && o._clip) return JSON.stringify([o._clip, o.start, o.end]);   // 片段分身：只看它自己那个片段
  const r = rtRoot(o); return r && r.clips ? JSON.stringify([r.clips, r.start, r.end]) : "";
}
const rtMaps = new Map();
function timeMap(o) {                                                // 没有片段 = null
  if (o && o._clip && S.d) {                                         // 片段分身：只有它自己那个片段（同服务端 clips.tmaps）
    const k = "v" + retimeKey(o) + ":" + S.d.n;
    if (!rtMaps.has(k)) {
      if (rtMaps.size > 64) rtMaps.clear();
      const c = o._clip, m = new Array(S.d.n).fill(RT_ABSENT);
      for (let t = Math.max(0, c.at); t < Math.min(S.d.n, c.at + c.len); t++) m[t] = clipFrame(c, t);
      rtMaps.set(k, m);
    }
    return rtMaps.get(k);
  }
  const r = rtRoot(o);
  if (!r || !r.clips || !S.d) return null;
  const k = retimeKey(o) + ":" + S.d.n;
  if (!rtMaps.has(k)) { if (rtMaps.size > 64) rtMaps.clear(); rtMaps.set(k, clipsCombined(r.clips, r.start, r.end, S.d.n)); }
  return rtMaps.get(k);
}
function bodyFrame(o, i) { const m = timeMap(o); return m ? m[i] : i; }   // 第 i 帧显示原视频第几帧的这个图层（负数 = 没有）
function bodyOn(o, i) { const j = bodyFrame(o, i); return j >= o.start && j <= o.end; }
function bodySpan(o) {                                               // 片段出现的帧范围 [第一帧, 最后一帧]；整段没有 = null
  const m = timeMap(o);
  if (!m) return [o.start, o.end];
  const a = m.findIndex((f) => f >= 0);
  if (a < 0) return null;
  let b = m.length - 1;
  while (m[b] < 0) b--;
  return [a, b];
}
// ---------- 片段分身（第三期）：画面上每个片段各画一份（同服务端 regions._Layout 的 <图层 id>@<片段 id>） ----------
// 分身 = 图层的浅拷贝：id <图层 id>@<片段 id>、_base（图层）、_clip（片段）、自己的变换（片段的 tf，没有 = 跟着图层的 tf）、dup（不留洞）。
// 同一个 id 一直是同一个对象（拖动时改的就是它），每次取都按图层 / 片段刷新（拖动中的变换不刷新）。
// 部位还按整个图层显示（跟着最上面那个片段、图层的变换），生成时每个片段都有自己的部位。
const clipViewCache = new Map();
function clipView(o, c) {
  const id = `${o.id}@${c.id}`;
  let v = clipViewCache.get(id);
  if (!v) { v = {}; clipViewCache.set(id, v); if (clipViewCache.size > 400) clipViewCache.delete(clipViewCache.keys().next().value); }
  const tf = S.drag && S.drag.os.includes(v) ? v.tf : c.tf ? { ...o.tf, ...c.tf } : o.tf;
  for (const k of CLIP_FIELDS) delete v[k];                          // 上次的片段设置先清掉（这次 m 里可能没有）
  Object.assign(v, o, { id, _base: o, _clip: c, _inst_of: o.id, dup: true, parts: [], tf }, clipInstFields(c));
  delete v.clips;
  return v;
}
function clipViews(o) {                                              // 分了片段的普通图层：分身，从后往前（下面的行先画）；别的 = null
  if (!o || o.parent_id || !o.clips || !canRetime(o)) return null;
  return [...o.clips].sort((a, b) => b.row - a.row || a.at - b.at).map((c) => clipView(o, c));
}
function activeView(o, i = S.fi ?? S.i) {                            // 画面上要编辑的那一份：选中的片段（这一帧在）> 这一帧最上面的片段；没有片段 = 图层自己
  const vs = clipViews(o);
  if (!vs) return o;
  const on = vs.filter((v) => bodyOn(v, i));
  return (S.clipSel && S.clipSel.oid === o.id && on.find((v) => v._clip.id === S.clipSel.cid)) || on[on.length - 1] || null;
}
const editTargets = (list, i) => list.map((o) => activeView(o, i)).filter(Boolean);
function viewOf(id) {                                                // id（可以是分身的）→ 对象
  if (!id || !String(id).includes("@")) return obj(id);
  const [b, cid] = String(id).split("@"), o = obj(b), c = o && o.clips && o.clips.find((x) => x.id === cid);
  return c ? clipView(o, c) : null;
}
const clipOwn = (c) => !!(c && (c.tf || c.m));                      // 片段「单独设置」（有自己的位置 / 重绘设置）；没有 = 跟随图层
function withClipTf(o, fn) {                                         // 改变换（fn 改 o.tf）：画面上那个片段单独设置了 = 改它自己的（clip.tf），跟随图层 = 改图层的
  const v = clipViews(o) && activeView(o);
  if (!v || !clipOwn(v._clip)) return fn(o);
  const tmp = { ...v, tf: { ...v.tf } };
  fn(tmp);
  const t = tmp.tf;
  o.clips = o.clips.map((c) => (c.id === v._clip.id ? { ...c, tf: { x: t.x, y: t.y, sx: t.sx, sy: t.sy, rot: t.rot } } : c));
}
// 主体重绘范围（CLIP_FIELDS）现在改的是谁（第二期，2026-12-06）：画面上那个片段（选中的 / 播放头上最上面的）单独设置了 = 它自己的那份，
// 否则 = 图层的（跟随的片段一起变）。图片编辑页不管片段（首帧 / 尾帧有自己的单图覆盖）。
function rdView(o) {
  if (!o || o._clip || !o.clips || (typeof imgEditing === "function" && imgEditing())) return null;
  const v = clipViews(o) && activeView(o);
  return v && clipOwn(v._clip) ? v : null;
}
function rdObj(o) {                                                  // 读：图层 + 那个片段自己的那份（帧范围换成视频帧号）；id 照旧是图层的
  const v = rdView(o);
  return v ? { ...o, ...clipInstFields(v._clip) } : o;
}
function withClipFields(o, fn) {                                     // 写：fn 改一份图层的拷贝；CLIP_FIELDS 改了的写进片段的 m（帧范围换回按片段开头算），别的照旧写图层
  const v = rdView(o);
  if (!v) return fn(o);
  const c = v._clip, tmp = JSON.parse(JSON.stringify({ ...o, ...clipInstFields(c), clips: undefined }));
  const was = JSON.parse(JSON.stringify(tmp));
  fn(tmp);
  const m = { ...(c.m || {}) };
  for (const k of Object.keys({ ...was, ...tmp })) {
    if (k === "clips" || JSON.stringify(tmp[k]) === JSON.stringify(was[k])) continue;
    if (!CLIP_FIELDS.includes(k)) { o[k] = tmp[k]; continue; }
    m[k] = CLIP_RANGED.includes(k) && Array.isArray(tmp[k])
      ? tmp[k].map((x) => ({ ...x, start: x.start == null ? null : x.start - c.at, end: x.end == null ? null : x.end - c.at })) : tmp[k];
  }
  o.clips = o.clips.map((x) => (x.id === c.id ? { ...x, m } : x));
}
function rdWho(o) {                                                  // 蒙版面板「主体重绘范围」标题旁：现在改的是谁（没分片段 = 空）
  if (!o || !o.clips || o._clip || (typeof imgEditing === "function" && imgEditing())) return "";
  const v = rdView(o), en = uiLanguage === "en";
  if (!v) return en ? "Whole layer (all following clips)" : "整个图层（所有跟随的片段）";
  const c = v._clip, k = o.clips.findIndex((x) => x.id === c.id) + 1;
  return en ? `Clip ${k} / ${o.clips.length} only · frames ${c.at}–${c.at + c.len - 1}` : `只这个片段 ${k} / ${o.clips.length} · 第 ${c.at}–${c.at + c.len - 1} 帧`;
}
const activeTf = (o) => { const v = o && clipViews(o) && activeView(o); return v ? v.tf : o && o.tf; };
const baseId = (id) => (id ? String(id).split("@")[0] : id);

const isDup = (o) => !!(o && (o.dup || (o.parent_id && obj(o.parent_id)?.dup)));
const canRetime = (o) => !!o && !o.parent_id && !o.shape && !o.motion && !o.prefill && !o.protect && !o.bgswap;

// ---------- 「时间」面板（2026-12-06 用户看样张定的排法）：最上面「图层时间轴拆分」= 片段一块一块，块里一条迷你时间轴 ----------
// 选中片段的「时间位置 / 播放方式 / AI 延伸」在 07j-cliptrack.js renderClipProps；选中主体的蒙版帧范围在 07i-timeside.js。
function rtEdit(patch, label, o = selected()[0]) {
  if (!canRetime(o)) return;
  commit([o], (x) => { if ("clips" in patch) { if (patch.clips === null) delete x.clips; else x.clips = patch.clips; } }, label);
}
function clMiniBar(c, n, ext) {                                      // 迷你时间轴：色块 = 片段在整段视频里的位置，斜线 = AI 延伸，竖线 = 播放头
  const pc = (f) => (n > 1 ? (f / (n - 1)) * 100 : 0);
  const a = Math.max(0, c.at), b = Math.min(n - 1, c.at + c.len - 1);
  const blk = a <= b ? `<i class="${c.speed === 0 ? "hold" : ""}" style="left:${pc(a)}%;width:${Math.max(pc(b) - pc(a), 1)}%"></i>` : "";
  return blk + ext.map((x) => `<i class="ai" style="left:${pc(x.a)}%;width:${Math.max(pc(x.b) - pc(x.a), 1)}%"></i>`).join("");
}
function clTags(c) {                                                 // 片段块右边的小标签：速度 / 定格 / 倒放 / 单独设置
  const t = [];
  if (c.speed === 0) t.push(T("定格"));
  else if (c.speed !== 1) t.push(`${+c.speed.toFixed(3)}×`);
  if (c.rev && c.speed !== 0) t.push(T("倒放"));
  if (c.pre || c.post) t.push("AI");
  if (clipOwn(c)) t.push("✥");
  return t.map((x) => `<span class="cl-tag">${esc(x)}</span>`).join("");
}
function renderTimePanel() {
  const os = S.d ? selected() : [], o = os.length === 1 ? os[0] : null, ok = canRetime(o);
  $("#timePanel").hidden = !o;
  if (!S.d) { $("#timePanel").classList.add("disabled"); $("#rtNote").textContent = ""; return; }
  $("#timePanel").classList.toggle("disabled", !ok);
  $("#timeName").textContent = o ? o.name : "";
  const en = uiLanguage === "en";
  $("#clListSec").hidden = !ok;
  const L = ok ? clList(o) : [], item = ok ? clPanelItem(o) : null, n = S.d.n, ext = ok ? clipExtSpans(L, n) : [], items = ok ? clItems(o) : [];
  $("#clCount").textContent = !ok ? "" : en ? `${items.length} clip${items.length > 1 ? "s" : ""}` : `${items.length} 段`;
  const pc = (f) => (n > 1 ? (f / (n - 1)) * 100 : 0);
  $("#rtClips").innerHTML = items.map((x, k) => {                    // AI 延伸也单独算一段（存法不变，挂在它前 / 后那个片段上）
    const on = item && item.c.id === x.c.id && item.ext === x.ext;
    const mini = x.ext ? `<i class="ai" style="left:${pc(x.a)}%;width:${Math.max(pc(x.b) - pc(x.a), 1)}%"></i>` : clMiniBar(x.c, n, []);
    return `<div class="cl-blk${on ? " on" : ""}" data-cid="${esc(x.c.id)}"${x.ext ? ` data-ext="${x.ext}"` : ""} title="${T("点一下选中这个片段")}">` +
      `<b>${clItemName(k, x.ext)}</b><div class="cl-mini">${mini}<em style="left:${pc(S.fi ?? S.i)}%"></em></div>` +
      `<span class="cl-fr">${x.a}–${x.b} ${x.ext ? "" : clTags({ ...x.c, pre: 0, post: 0 })}</span></div>`;
  }).join("");
  $("#rtReset").disabled = !(ok && o.clips);
  let note = "";
  if (!o) note = T("选中一个图层");
  else if (!ok) note = o.parent_id ? T("部位跟着所在的图层走") : T("蒙版图层不能分片段");
  else if (!o.clips) note = T("照原时间（一个片段）。在时间轴上拖片段 = 挪时间，拖两端 = 截取，Ctrl+B = 在播放头分割");
  else if (!o.clips.length) note = T("片段都删了：这个图层整段都不出现，原位置照旧是空区");
  else {
    const sp = bodySpan(o);
    note = sp ? (en ? `Shows on frames ${sp[0]}–${sp[1]}` : `出现在第 ${sp[0]}–${sp[1]} 帧`) : T("整段都不出现");
    if (ext.length) note += en ? `; ${ext.reduce((a, x) => a + x.b - x.a + 1, 0)} frames are drawn by AI (extension)` : `；其中 ${ext.reduce((a, x) => a + x.b - x.a + 1, 0)} 帧由 AI 延伸画出来`;
  }
  $("#rtNote").textContent = note;
  if (typeof renderClipProps === "function") renderClipProps(ok ? o : null);   // 选中片段的属性（07j-cliptrack.js）
}
$("#rtClips").addEventListener("click", (e) => {                     // 点一块 = 选中这个片段
  const row = e.target.closest("[data-cid]"), o = selected()[0];
  if (!row || !o) return;
  S.clipSel = { oid: o.id, cid: row.dataset.cid, ...(row.dataset.ext ? { ext: row.dataset.ext } : {}) };
  S.clipFocus = "clip";
  renderLayers(); draw();
});
$("#rtReset").onclick = () => {                                      // 去掉所有片段：画面上选中的片段（没有 = 第一个）的位置 / 重绘设置写回图层
  const o = selected()[0];
  if (!o || !o.clips) return;
  const v = activeView(o), c = (v && v._clip) || o.clips[0];
  if (c) clToLayer(o, c, T("片段：照原时间")); else rtEdit({ clips: null }, T("片段：照原时间"));
};

// ---------- 复制图层（右键菜单 / Ctrl+D） ----------
async function duplicateLayer(o) {
  o = o || selected()[0];
  if (!o) return;
  if (o.parent_id || o.shape) return setLog(o.parent_id ? T("部位不能单独复制：复制它所在的图层") : T("蒙版图层不能复制"), true);
  await flushLayerSaves();
  try {
    const d = await api(`/api/p/${S.pid}/obj/${o.id}/duplicate`, { method: "POST" });
    setProject(d.project, true);
    S.zoneGen = (S.zoneGen || 0) + 1;
    zoneDecoded.clear(); zoneImgs.clear(); zoneRetry.clear();
    select(d.id);
    setLog(uiLanguage === "en" ? `Duplicated “${o.name}”: the copy leaves no empty area behind and can be moved or retimed on its own`
      : `已复制「${o.name}」：副本原位置不留空区，可以单独移动 / 调速`);
  } catch (e) { setLog(e.message, true); }
}

// ---------- 背景片段（2026-12-06 用户定「背景也能切片段」；同服务端 clips.clean_bg / bg_map） ----------
// 项目字段 bg_clips（没有 = 照原时间）：背景（原视频里图层以外的整幅画面）第 i 帧取原视频第 bgFrame(i) 帧，-1 = 这一帧没有背景（棋盘格，生成时整幅重绘）。
// 背景只有一行、片段不重叠，没有自己的位置 / 重绘设置。图层照自己的时间；原视频里的图层原位置的洞按背景的时间（ghostFrames(o, true)）。
// 时间轴上背景轨道用同一套片段编辑（07j-cliptrack.js 的 clOwner("bg") = bgOwner()），存到 /bg_clips（bgSet，能撤销）。
let bgMapKey = "", bgMapVal = null;
function bgMap() {                                                    // 每帧取原视频第几帧；照原时间 = null
  const cl = S.d && S.d.bg_clips;
  if (!cl) return null;
  const k = JSON.stringify(cl) + ":" + S.d.n;
  if (k !== bgMapKey) {
    bgMapKey = k;
    bgMapVal = new Array(S.d.n).fill(RT_ABSENT);
    for (const c of cl) for (let t = Math.max(0, c.at); t < Math.min(S.d.n, c.at + c.len); t++) bgMapVal[t] = clipFrame(c, t);
  }
  return bgMapVal;
}
function bgFrame(i) {                                                 // 第 i 帧的背景取原视频第几帧（-1 = 没有背景）
  const m = bgMap();
  return !m ? i : m[i];
}
const plateLayer = (o) => !!o && !o.shape && !o.motion && !o.prefill && !o.protect && !o.bgswap && !layerSrc(o) && !isDup(o);   // 原视频里有它（洞跟着背景走）
function bgOwner() {                                                  // 背景轨道当成一个「图层」交给片段编辑：整段原视频都能用
  return { id: "bg", name: T("背景"), start: 0, end: S.d.n - 1, clips: S.d.bg_clips, color: "var(--cv-gray-3)" };
}
let bgTimer = null;
function applyBg(v) {                                                 // 本地先改，存到服务端后分区叠加层按新背景重取
  if (v) S.d.bg_clips = v; else delete S.d.bg_clips;
  dropZoneCache();
  clearTimeout(bgTimer);
  const pid = S.pid;
  bgTimer = setTimeout(() => api(`/api/p/${pid}/bg_clips`, { json: { clips: v || null } }).then(() => {
    if (S.pid !== pid) return;
    dropZoneCache();
    draw();
  }).catch((e) => setLog(e.message, true)), 150);
  $("#undoBtn").disabled = !S.undo.length;
  $("#redoBtn").disabled = !S.redo.length;
  renderLayers();
  draw();
}
function bgSet(list, label) {                                         // 改背景片段：能撤销（03-layers.js undo / redo 认 e.bg）；照原时间 = null
  const n = S.d.n;
  let after = list ? list.map((c) => ({ ...c, row: 0 })).sort((a, b) => a.at - b.at) : null;
  if (after) for (let k = 1; k < after.length; k++)
    if (after[k].at < after[k - 1].at + after[k - 1].len) return setLog(T("背景片段不能重叠"), true);
  if (after && after.length === 1) { const c = after[0]; if (c.at === 0 && c.src === 0 && c.len === n && c.speed === 1 && !(c.ph || 0) && !c.rev) after = null; }
  const before = (S.d.bg_clips && JSON.parse(JSON.stringify(S.d.bg_clips))) || null;
  if (JSON.stringify(before) === JSON.stringify(after)) return renderLayers();
  S.undo.push({ bg: true, before, after, label });
  S.redo = [];
  applyBg(after);
  setLog(label);
}
