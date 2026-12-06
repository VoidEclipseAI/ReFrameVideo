// 视频 PS 前端 7i：「时间」分区的「播放与选区」「蒙版帧范围」两个面板（视频分段 2026-12-06 用户定删掉）。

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
