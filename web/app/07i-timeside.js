// 视频 PS 前端 7i：「时间」分区的「播放与选区」面板、片段面板里选中主体的蒙版帧范围（视频分段 2026-12-06 用户定删掉）。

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

// ---------- 片段面板里的「<主体> · 蒙版帧范围」（2026-12-06 用户定：只列选中主体的主体扩绘区 / 主体局部保留） ----------
// 面板上这个片段单独设置了 = 列它自己的那份（片段的 m，帧范围按片段开头算），否则 = 图层的。全局的蒙版图层（空区蒙版等）在时间轴色条和蒙版分区里改。
function maskRangeItems() {
  const os = S.d ? selected() : [], o = os.length === 1 ? os[0] : null;
  if (!o || o.shape || o._clip) return [];
  const c = canRetime(o) ? clPanelClip(o) : null, own = !!(c && o.clips && clipOwn(c));
  const out = [];
  if (own) {
    const last = c.at + c.len - 1;
    for (const f of ["ext_masks", "keep_masks"]) for (const m of (c.m && c.m[f]) || [])
      out.push({ o, cid: c.id, field: f, id: m.id, name: m.name || "", s: m.start == null ? c.at : c.at + m.start, e: m.end == null ? last : c.at + m.end, off: !!m.off });
  } else {
    for (const m of extList(o)) out.push({ o, field: "ext_masks", id: m.id, name: m.name || "", s: m.start ?? 0, e: m.end ?? S.d.n - 1, off: !!m.off });
    for (const m of o.keep_masks || []) out.push({ o, field: "keep_masks", id: m.id, name: m.name || "", s: m.start ?? 0, e: m.end ?? S.d.n - 1, off: !!m.off });
  }
  return out;
}
function renderMaskRanges() {
  const items = maskRangeItems(), n = S.d ? S.d.n - 1 : 0, o = items[0] && items[0].o;
  $("#clMaskSec").hidden = !items.length;
  if (!items.length) { $("#mrList").innerHTML = ""; return; }
  $("#clMaskTitle").innerHTML = `<span>${esc(o.name)}</span> · <span>${T("蒙版帧范围")}</span>`;
  $("#mrList").innerHTML = items.map((x, k) =>
    `<div class="range-row${x.off ? " off" : ""}"><span class="rng-dot" style="background:${x.field === "ext_masks" ? "var(--cv-orange)" : "var(--cv-green)"}"></span>` +
    `<span class="rng-name" title="${esc(x.name)}">${esc(x.name)}${x.off ? ` <span>${T("（停用）")}</span>` : ""}</span>` +
    `<span class="rng-fr">${T("第")}<input type="number" class="mr-fr" data-k="${k}" data-e="start" min="0" max="${n}" step="1" value="${x.s}" title="${T("起始帧")}">–` +
    `<input type="number" class="mr-fr" data-k="${k}" data-e="end" min="0" max="${n}" step="1" value="${x.e}" title="${T("结束帧")}"></span></div>`).join("");
}
$("#mrList").addEventListener("change", (e) => {
  const inp = e.target.closest(".mr-fr");
  if (!inp || !S.d) return;
  const x = maskRangeItems()[+inp.dataset.k];
  if (!x) return renderMaskRanges();
  const row = inp.closest(".range-row");
  const v = (k) => Math.min(Math.max(Math.round(+row.querySelector(`.mr-fr[data-e="${k}"]`).value || 0), 0), S.d.n - 1);
  let s = v("start"), en = v("end");
  if (s > en) inp.dataset.e === "start" ? (en = s) : (s = en);
  const label = x.field === "ext_masks" ? T("主体扩绘区帧范围") : T("改主体局部保留帧范围");
  if (x.cid) {                                                       // 单独设置的片段自己的：写进片段的 m（按片段开头算）
    if (!(x.o.clips || []).some((c) => c.id === x.cid)) return renderMaskRanges();
    return commit([x.o], (o) => { o.clips = o.clips.map((c) => c.id !== x.cid ? c : { ...c, m: { ...c.m,
      [x.field]: (c.m[x.field] || []).map((m) => (m.id === x.id ? { ...m, start: s - c.at, end: en - c.at } : { ...m })) } }); }, label);
  }
  commit([x.o], (o) => {                                             // 图层自己的：直接改图层（不管播放头上是哪个片段）
    o[x.field] = (x.field === "ext_masks" ? extList(o) : o[x.field] || []).map((m) => (m.id === x.id ? { ...m, start: s, end: en } : { ...m }));
    if (x.field === "ext_masks") o.box_ext = null;
  }, label);
});
$("#mrList").addEventListener("keydown", (e) => { if (e.target.matches(".mr-fr")) { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); } });
