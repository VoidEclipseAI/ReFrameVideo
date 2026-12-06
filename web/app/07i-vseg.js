// 视频分段（2026-12-04 用户定）：整段视频按帧号切成几段，每段「生效」或「保持原视频」。
// 项目字段 vseg = {cuts: [f...], keep: [段起点...]}（服务端 app/retime.py vseg_*，规整规则两边一样，改一边要改另一边）。
// 保持原视频的帧：编辑都不生效（不移动、不隐藏、不调速、没有空区），生成时不重绘；画幅扩到原视频外的部分照样补画。
// 「时间」面板最上面是分段列表，时间轴上「分段」一行：保持原视频的段是斜线，竖线 = 切点（拖动改位置，双击删除）。

function vsegClean(v) {                                              // 和 retime.vseg_clean 一样：没有切点也没有保持原视频 = null
  if (!v || !S.d) return null;
  const n = S.d.n;
  const cuts = [...new Set((v.cuts || []).map((f) => Math.round(+f)).filter((f) => f > 0 && f < n))].sort((a, b) => a - b);
  const starts = [0, ...cuts];
  const keep = [...new Set((v.keep || []).map((f) => Math.round(+f)).filter((f) => starts.includes(f)))].sort((a, b) => a - b);
  return cuts.length || keep.length ? { cuts, keep } : null;
}
function vsegSegs(v = S.d && S.d.vseg) {                             // [[第一帧, 最后一帧, 保持原视频]]
  if (!S.d) return [];
  const starts = [0, ...((v && v.cuts) || [])], keep = new Set((v && v.keep) || []);
  return starts.map((a, k) => [a, k + 1 < starts.length ? starts[k + 1] - 1 : S.d.n - 1, keep.has(a)]);
}
const vsegAt = (i, v = S.d && S.d.vseg) => { let k = 0; ((v && v.cuts) || []).forEach((c, j) => { if (i >= c) k = j + 1; }); return k; };
function vsegKept(i) {                                               // 第 i 帧保持原视频（画面上只显示原视频）
  const v = S.d && S.d.vseg;
  if (!v || !v.keep || !v.keep.length) return false;
  return vsegSegs(v)[vsegAt(i, v)][2];
}

let vsegTimer = null;
function applyVseg(v) {                                              // 本地先改，存到服务端后分区叠加层按新分段重取
  S.d.vseg = v;
  if (!v) delete S.d.vseg;
  dropZoneCache();
  clearTimeout(vsegTimer);
  const pid = S.pid;
  vsegTimer = setTimeout(() => api(`/api/p/${pid}/vseg`, { json: v || {} }).then(() => {
    if (S.pid !== pid) return;
    dropZoneCache();                                                 // 存之前取到的那份是旧分段的
    draw();
  }).catch((e) => setLog(e.message, true)), 150);
  $("#undoBtn").disabled = !S.undo.length;
  $("#redoBtn").disabled = !S.redo.length;
  renderVseg();
  draw();
}
function vsegSet(v, label) {                                         // 改分段：能撤销（03-layers.js undo / redo 认 e.vseg）
  const before = (S.d.vseg && JSON.parse(JSON.stringify(S.d.vseg))) || null, after = vsegClean(v);
  if (JSON.stringify(before) === JSON.stringify(after)) return renderVseg();
  S.undo.push({ vseg: true, before, after, label });
  S.redo = [];
  applyVseg(after);
  setLog(label);
}
function vsegDelCut(j) {                                             // 删第 j 个切点：后一段并进前一段（用前一段的设置）
  const v = S.d.vseg || { cuts: [], keep: [] };
  vsegSet({ cuts: v.cuts.filter((_, x) => x !== j), keep: v.keep }, T("整段分段：删除切点"));
}

function renderVseg() {
  renderMaskRanges();                                                // 「时间」组的蒙版帧范围（下面）跟着图层一起刷新
  const on = !!S.d;
  $("#vsegPanel").classList.toggle("disabled", !on);
  $("#vsegCut").disabled = !on;
  if (!on) { $("#vsegList").innerHTML = ""; $("#vsegNote").textContent = ""; $("#vsegTrack").hidden = true; return; }
  const segs = vsegSegs(), cur = vsegAt(S.fi ?? S.i), en = uiLanguage === "en";
  $("#vsegList").innerHTML = S.d.vseg ? segs.map(([a, b, keep], k) =>
    `<div class="vseg-row ${k === cur ? "on" : ""}" data-k="${k}"><span>${k ? (en ? "Frames " : "第 ") + `<input type="number" class="vseg-at" data-k="${k}" min="1" max="${S.d.n - 1}" step="1" value="${a}" title="${T("这个切点在第几帧（和拖时间轴「分段」一行的竖线一样）")}">` : (en ? "Frames " : "第 ") + a}–${b}${en ? "" : " 帧"}</span>` +
    `<select class="vseg-mode" data-k="${k}" title="${T("编辑：这段编辑照常；不编辑：这段显示原片、不重绘，编辑都不生效")}">` +
    `<option value="on"${keep ? "" : " selected"}>${T("编辑")}</option><option value="keep"${keep ? " selected" : ""}>${T("不编辑（显示原片）")}</option></select>` +
    (k ? `<button type="button" class="ghostbtn vseg-del" data-k="${k}" title="${T("删掉这个切点（和前一段合并）")}">✕</button>` : "<span></span>") + `</div>`).join("") : "";
  const kept = segs.filter((s) => s[2]);
  $("#vsegNote").textContent = !S.d.vseg ? T("整段视频是一段。在播放头切开后，每段可以单独设成「不编辑」（显示原片）")
    : kept.length ? (en ? "Unedited segments show the original and are not redrawn; segment edges blend over about ±2 frames" : "不编辑的段显示原片、不重绘；分段交界处前后约 2 帧会过渡")
    : "";
  const tr = $("#vsegTrack");                                        // 「原视频」轨（2026-12-05）：一直显示；点一段 = 选中（Ctrl+B 切原视频，07j-cliptrack.js）
  tr.hidden = false;
  tr.innerHTML = `<i class="vseg-ph"></i>` + segs.map(([a, b, keep], k) =>
    `<div class="vseg-seg ${keep ? "kept" : ""} ${k === cur ? "on" : ""} ${S.clipFocus === "vseg" && S.vsegSel === k ? "vsel" : ""}" data-k="${k}" style="left:${fx(a)}%;width:${Math.max(fx(b) - fx(a), 0.5)}%" title="${en ? `Frames ${a}–${b}: ${keep ? "not edited (original)" : "edited"}. Click to select, Ctrl+B cuts at the playhead` : `第 ${a}–${b} 帧：${keep ? "不编辑（显示原片）" : "编辑"}。点一下选中，Ctrl+B 在播放头切开`}"></div>`).join("") +
    (S.d.vseg ? S.d.vseg.cuts : []).map((f, j) => `<i class="vseg-cut" data-j="${j}" style="left:${fx(f)}%" title="${en ? `Cut at frame ${f}. Drag to move, double-click to delete` : `切点：第 ${f} 帧。拖动改位置，双击删除`}"></i>`).join("");
  if (typeof placePlayLine === "function") placePlayLine();        // 新画的竖线摆到播放头
}
function vsegMarkCur() {                                             // 换帧时只改「当前段」的描边
  if (!S.d || !S.d.vseg) return;
  const cur = String(vsegAt(S.fi ?? S.i));
  document.querySelectorAll("#vsegList .vseg-row, #vsegTrack .vseg-seg").forEach((el) => el.classList.toggle("on", el.dataset.k === cur));
}

$("#vsegCut").onclick = () => {
  if (!S.d) return;
  const f = S.fi ?? S.i, v = S.d.vseg || { cuts: [], keep: [] };
  if (f <= 0) return setLog(T("第 0 帧不能切：换一帧再切"), true);
  if (v.cuts.includes(f)) return setLog(T("这里已经有切点了"), true);
  const keepPrev = vsegKept(f);                                      // 新的一段先沿用原来那段的设置
  vsegSet({ cuts: [...v.cuts, f], keep: keepPrev ? [...v.keep, f] : v.keep }, T("整段分段：切开"));
};
$("#vsegList").addEventListener("change", (e) => {
  const at = e.target.closest(".vseg-at");
  if (at && S.d && S.d.vseg) return vsegMoveCut(+at.dataset.k - 1, +at.value);
  const sel = e.target.closest(".vseg-mode");
  if (!sel || !S.d) return;
  const a = vsegSegs()[+sel.dataset.k][0], v = S.d.vseg || { cuts: [], keep: [] };
  const keep = sel.value === "keep" ? [...v.keep, a] : v.keep.filter((x) => x !== a);
  vsegSet({ cuts: v.cuts, keep }, sel.value === "keep" ? T("整段分段：不编辑") : T("整段分段：编辑"));
});
$("#vsegList").addEventListener("click", (e) => {
  const del = e.target.closest(".vseg-del");
  if (del) return vsegDelCut(+del.dataset.k - 1);
  const row = e.target.closest(".vseg-row");
  if (row && !e.target.closest("select, input")) { S.i = vsegSegs()[+row.dataset.k][0]; draw(); }   // 点一行 = 跳到这段开头
});

// 时间轴「分段」一行：拖竖线 = 改切点位置（限制在相邻切点之间），双击删除；点某一段 = 播放头到点的那一帧
let vsegDown = null;                                                 // 双击：拖的时候会重画，dblclick 不可靠，按两次按下的间隔判断
$("#vsegTrack").addEventListener("mousedown", (e) => {
  if (!S.d || e.button !== 0) return;                               // 没分段时也有一整段（点了换帧）
  const c = S.d.vseg && e.target.closest(".vseg-cut"), seg = e.target.closest(".vseg-seg");
  if (!c) {
    if (seg) { S.i = frameAtX(e.clientX); draw(); }                // 点哪里播放头就到哪里
    return;
  }
  e.preventDefault(); e.stopPropagation();
  const j = +c.dataset.j, prev = vsegDown, now = Date.now();
  vsegDown = { j, t: now };
  if (prev && prev.j === j && now - prev.t < 450) { vsegDown = null; return vsegDelCut(j); }
  const tr = $("#vsegTrack"), r = tr.getBoundingClientRect(), n = S.d.n, x0 = e.clientX;
  const v = S.d.vseg, cuts = v.cuts, lo = (j ? cuts[j - 1] : 0) + 1, hi = (j + 1 < cuts.length ? cuts[j + 1] : n) - 1;
  let f = null;
  const move = (ev) => {
    if (f === null && Math.abs(ev.clientX - x0) < 3) return;
    f = Math.max(lo, Math.min(hi, frameAtX(ev.clientX)));
    c.style.left = fx(f) + "%";
    setLog(uiLanguage === "en" ? `Cut at frame ${f}` : `切点：第 ${f} 帧`);
  };
  const up = () => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    if (f === null || f === cuts[j]) return renderVseg();
    vsegMoveCut(j, f);
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});

// ---------- 「播放与选区」面板（2026-12-04 加，12-06 收成一行放最下面）：当前帧、帧范围、切出选区；播放 / 缓存在底部工具栏 ----------
// 都是底部时间轴同一个操作（同一份 S.i / S.start / S.end、同一个按钮的处理），换帧时 drawTimeline 调 renderTlPanel 跟着刷新
function renderTlPanel() {
  const on = !!S.d;
  $("#tlPanel").classList.toggle("disabled", !on);
  if (!on) return;
  const set = (id, v) => { const el = $(id); el.max = S.d.n - 1; if (document.activeElement !== el) el.value = v; };
  set("#tlFrame", S.fi ?? S.i); set("#tlStart", S.start); set("#tlEnd", S.end);
  const k = S.end - S.start + 1;
  $("#tlInfo").textContent = uiLanguage === "en" ? `${S.d.n} frames · range ${k} frames, ${(k / S.d.fps).toFixed(2)} s` : `共 ${S.d.n} 帧 · 选区 ${k} 帧 ${(k / S.d.fps).toFixed(2)} 秒`;
}
const tlNum = (id) => { const v = Math.round(+$(id).value); return Math.max(0, Math.min(S.d.n - 1, Number.isFinite(v) ? v : 0)); };
$("#tlFrame").onchange = () => { if (!S.d) return; S.i = tlNum("#tlFrame"); draw(); };
$("#tlStart").onchange = () => { if (!S.d) return; S.start = Math.min(tlNum("#tlStart"), S.end); draw(); renderTlPanel(); };
$("#tlEnd").onchange = () => { if (!S.d) return; S.end = Math.max(tlNum("#tlEnd"), S.start); draw(); renderTlPanel(); };
$("#tlTrim").onclick = () => $("#trimBtn").click();

// 切点改帧号（和拖时间轴上的竖线一样）：视频分段第 k 段的第一帧
function vsegMoveCut(j, f) {
  const v = S.d.vseg, cuts = v.cuts, lo = (j ? cuts[j - 1] : 0) + 1, hi = (j + 1 < cuts.length ? cuts[j + 1] : S.d.n) - 1;
  f = Math.max(lo, Math.min(hi, Math.round(f)));
  if (!Number.isFinite(f) || f === cuts[j]) return renderVseg();
  vsegSet({ cuts: cuts.map((x, k) => (k === j ? f : x)), keep: v.keep.map((x) => (x === cuts[j] ? f : x)) }, T("整段分段：移动切点"));
}

// ---------- 「蒙版帧范围」面板（2026-12-04 用户要「蒙版的帧范围也放进时间分区」）：所有蒙版的帧范围列在一起 ----------
// 固定蒙版类图层（空区蒙版 / 背景预填 / 保护蒙版 / 替换背景）、各图层的跟随蒙版（主体扩绘区）、主体局部保留；改数字 = 拖时间轴色条两端 = 图层行的数字框（同一个 setMaskRange）。
// 运动蒙版的帧范围由关键帧决定，只显示不能改。
function maskRangeItems() {
  if (!S.d) return [];
  const out = [];
  for (const o of layersFrontToBack()) {
    if (o.shape) out.push({ o, name: o.name, s: o.start ?? 0, e: o.end ?? S.d.n - 1, off: !!o.off, motion: !!o.motion });
    if (o.shape) continue;
    // 图层自己的（没分片段 / 有跟随的片段时才用得上）+ 每个单独设置的片段自己的；不跟播放头变（2026-12-06 审查第 3 条）
    if (!o.clips || o.clips.some((c) => !clipOwn(c))) {
      for (const m of extList(o)) out.push({ o, ext: m.id, sub: m.name || "", name: `${o.name} · ${m.name || ""}`, s: m.start ?? 0, e: m.end ?? S.d.n - 1, off: !!m.off });
      for (const m of o.keep_masks || []) out.push({ o, keep: m.id, sub: m.name || "", name: `${o.name} · ${m.name || ""}`, s: m.start ?? 0, e: m.end ?? S.d.n - 1, off: !!m.off });
    }
    (o.clips || []).forEach((c, k) => {
      if (!clipOwn(c) || !c.m) return;
      const cl = uiLanguage === "en" ? `clip ${k + 1}` : `片段 ${k + 1}`, last = c.at + c.len - 1;
      for (const f of ["ext_masks", "keep_masks"]) for (const m of c.m[f] || []) {
        out.push({ o, cid: c.id, field: f, [f === "ext_masks" ? "ext" : "keep"]: m.id, clip: cl, sub: m.name || "", name: `${o.name} · ${cl} · ${m.name || ""}`,
          s: m.start == null ? c.at : c.at + m.start, e: m.end == null ? last : c.at + m.end, off: !!m.off });
      }
    });
  }
  return out;
}
function renderMaskRanges() {
  const items = maskRangeItems(), n = S.d ? S.d.n - 1 : 0;
  $("#mrList").innerHTML = items.map((x, k) =>
    `<div class="mr-row ${x.off ? "off" : ""}" data-k="${k}"><span class="sw" style="background:${x.o.color}"></span><span class="mr-nm" title="${esc(x.name)}">${x.sub ? `<span>${esc(x.o.name)}</span> · ${x.clip ? `<span>${esc(x.clip)}</span> · ` : ""}<span>${esc(x.sub)}</span>` : esc(x.name)}</span>` +
    (x.motion ? `<span class="sub" title="${T("运动蒙版的帧范围由关键帧决定：拖时间轴上的关键帧")}">${x.s}–${x.e}</span>`
      : `<span><input type="number" class="mr-fr" data-k="${k}" data-e="start" min="0" max="${n}" step="1" value="${x.s}" title="${T("起始帧")}">–<input type="number" class="mr-fr" data-k="${k}" data-e="end" min="0" max="${n}" step="1" value="${x.e}" title="${T("结束帧")}"></span>`) + `</div>`).join("");
  $("#mrNote").textContent = !S.d ? "" : items.length ? T("和拖时间轴上色条两端一样；停用的蒙版显示成灰色") : T("还没有蒙版：在「蒙版」组里画空区蒙版、背景预填、保护蒙版，或给主体加扩绘区 / 局部保留");
}
$("#mrList").addEventListener("change", (e) => {
  const inp = e.target.closest(".mr-fr");
  if (!inp || !S.d) return;
  const x = maskRangeItems()[+inp.dataset.k];
  if (!x) return renderMaskRanges();
  const row = inp.closest(".mr-row");
  const v = (k) => Math.min(Math.max(Math.round(+row.querySelector(`.mr-fr[data-e="${k}"]`).value || 0), 0), S.d.n - 1);
  let s = v("start"), en = v("end");
  if (s > en) inp.dataset.e === "start" ? (en = s) : (s = en);
  if (x.cid) {                                                       // 单独设置的片段自己的：写进片段的 m（按片段开头算）
    const c = (x.o.clips || []).find((v) => v.id === x.cid);
    if (!c) return renderMaskRanges();
    return commit([x.o], (o) => { o.clips = o.clips.map((v) => v.id !== x.cid ? v : { ...v, m: { ...v.m,
      [x.field]: (v.m[x.field] || []).map((m) => (m.id === (x.ext || x.keep) ? { ...m, start: s - v.at, end: en - v.at } : { ...m })) } }); },
      x.ext ? T("主体扩绘区帧范围") : T("改主体局部保留帧范围"));
  }
  if (x.ext || x.keep) {                                            // 图层自己的：直接改图层（不管播放头上是哪个片段）
    const f = x.ext ? "ext_masks" : "keep_masks";
    return commit([x.o], (o) => {
      o[f] = (f === "ext_masks" ? extList(o) : o[f] || []).map((m) => (m.id === (x.ext || x.keep) ? { ...m, start: s, end: en } : { ...m }));
      if (f === "ext_masks") o.box_ext = null;
    }, x.ext ? T("主体扩绘区帧范围") : T("改主体局部保留帧范围"));
  }
  setMaskRange(x.o, {}, s, en);
});
$("#mrList").addEventListener("keydown", (e) => { if (e.target.matches(".mr-fr")) { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); } });
