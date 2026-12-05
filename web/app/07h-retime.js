// 视频 PS 前端 7h：图层调速（慢放 / 加速 / 定格 / 倒放 / 延迟）和复制图层。
// 服务端 app/retime.py 同一套 retimeMap，改一边要改另一边（tests/refactor/test_retime.py 用 node 对比两边）。
// 图层字段 retime = {speed, delay, reverse, freeze: [a, b] | null, pad, trim: [a, b] | null, cuts: [[f, speed], ...] | null}；部位跟父图层走。
// cuts = 分段变速：原视频第 f 帧起按这段的速度放（speed = 第一个切点之前那段）；时间轴色条上的竖线 = 切点（拖动 / 双击删除）。
// trim = 截取原视频第 a–b 帧（不挪动留下的帧，范围外不显示）；时间轴色条：拖中间 = 延迟 / 提前，拖两端 = 截取（本文件最后）。
// 两套时钟：本体第 t 帧取原视频第 retimeMap(...)[t] 帧（-1 = 还没出现，-2 = 放完了）；原位置的洞照原时间（ghostFrames(o, true)）。
const RT_ABSENT = -1, RT_RUNOUT = -2;
const RT_SPEED = [0.25, 4];
function retimeMap(rt, s, e, n) {
  const out = [];
  if (!rt) { for (let t = 0; t < n; t++) out.push(t); return out; }
  const t0 = s + rt.delay, fr = rt.freeze, [lo, hi] = rtTrimRange(rt, s, e);
  const prog = rt.cuts && rt.cuts.length ? rtProgress(rt, s, e, n) : null;
  for (let t = 0; t < n; t++) {
    if (t < t0) { out.push(RT_ABSENT); continue; }
    let el = t - t0;
    if (fr) el -= Math.max(0, Math.min(t, fr[1]) - Math.max(fr[0], t0));
    const u = Math.floor((prog ? prog[el] : el * rt.speed) + 1e-6);
    const f = rt.reverse ? e - u : s + u;
    if (f >= lo && f <= hi) out.push(f);
    else out.push((rt.reverse ? f > hi : f < lo) ? RT_ABSENT : RT_RUNOUT);   // 截掉的开头 = 还没出现
  }
  return out;
}
function rtProgress(rt, s, e, n) {                                   // 分段变速：放了 k 帧后在原视频里前进了多少帧（服务端 retime._progress）
  const prog = [0];
  for (let k = 0; k < n; k++) {
    const u = Math.floor(prog[k] + 1e-6), f = rt.reverse ? e - u : s + u;
    let sp = rt.speed;
    for (const [cf, csp] of rt.cuts) if (f >= cf) sp = csp;
    prog.push(prog[k] + sp);
  }
  return prog;
}
function rtTrimRange(rt, s, e) { const tr = rt && rt.trim; return tr ? [Math.max(s, tr[0]), Math.min(e, tr[1])] : [s, e]; }

const rtRoot = (o) => (o && o.parent_id ? obj(o.parent_id) : o);
function retimeKey(o) { const r = rtRoot(o); return r && r.retime ? JSON.stringify([r.retime, r.start, r.end]) : ""; }
const rtMaps = new Map();
function timeMap(o) {                                                // 没调速 = null
  const r = rtRoot(o);
  if (!r || !r.retime || !S.d) return null;
  const k = retimeKey(o) + ":" + S.d.n;
  if (!rtMaps.has(k)) { if (rtMaps.size > 64) rtMaps.clear(); rtMaps.set(k, retimeMap(r.retime, r.start, r.end, S.d.n)); }
  return rtMaps.get(k);
}
function bodyFrame(o, i) { const m = timeMap(o); return m ? m[i] : i; }   // 第 i 帧显示原视频第几帧的这个图层（负数 = 没有）
function bodyOn(o, i) { const j = bodyFrame(o, i); return j >= o.start && j <= o.end; }
function bodySpan(o) {                                               // 调速后出现的帧范围 [第一帧, 最后一帧]；整段没有 = null
  const m = timeMap(o);
  if (!m) return [o.start, o.end];
  const a = m.findIndex((f) => f >= 0);
  if (a < 0) return null;
  let b = m.length - 1;
  while (m[b] < 0) b--;
  return [a, b];
}
function rtRunout(o) {                                               // 放完后接着画：从第几帧起（服务端 retime.runout）；不接着画 = null
  const r = rtRoot(o), m = timeMap(o);
  if (!m || r !== o) return null;
  if ((r.retime.reverse ? r.start : r.end) !== (r.retime.reverse ? 0 : S.d.n - 1)) return null;
  const t = m.indexOf(RT_RUNOUT);
  return t < 0 ? null : t;
}
const isDup = (o) => !!(o && (o.dup || (o.parent_id && obj(o.parent_id)?.dup)));
const canRetime = (o) => !!o && !o.parent_id && !o.shape && !o.motion && !o.prefill && !o.protect && !o.bgswap;

// ---------- 「时间」面板 ----------
function rtClean(rt, o) {                                            // 和服务端 retime.clean 一样：等于不调速 = null
  const n = S.d.n;
  const speed = Math.round(Math.min(RT_SPEED[1], Math.max(RT_SPEED[0], +rt.speed || 1)) * 1000) / 1000;
  const delay = Math.max(-(n - 1), Math.min(n - 1, Math.round(+rt.delay || 0)));
  const pad = Math.max(0, Math.min(2000, Math.round(+rt.pad || 0)));
  let fr = rt.freeze ? rt.freeze.map((v) => Math.max(0, Math.min(n - 1, Math.round(+v || 0)))) : null;
  if (fr && fr[1] < fr[0]) fr = [fr[1], fr[0]];
  let tr = rt.trim ? rt.trim.map((v) => Math.round(+v || 0)) : null;
  if (tr) {
    if (tr[1] < tr[0]) tr = [tr[1], tr[0]];
    tr = [Math.max(o.start, tr[0]), Math.min(o.end, tr[1])];
    if (tr[0] > tr[1]) tr = [o.start, o.start];
    if (tr[0] === o.start && tr[1] === o.end) tr = null;
  }
  const cuts = [];
  for (const [f0, sp0] of rt.cuts || []) {
    const f = Math.round(+f0), sp = Math.round(Math.min(RT_SPEED[1], Math.max(RT_SPEED[0], +sp0 || 1)) * 1000) / 1000;
    if (f > o.start && f <= o.end && !cuts.some((c) => c[0] === f)) cuts.push([f, sp]);
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const out = { speed, delay, reverse: !!rt.reverse, freeze: fr, pad, trim: tr, cuts: cuts.length ? cuts : null };
  return speed === 1 && !delay && !out.reverse && !fr && !tr && !cuts.length ? null : out;
}
const RT_DEFAULT = { speed: 1, delay: 0, reverse: false, freeze: null, pad: 0, trim: null, cuts: null };
function rtSegments(rt, s, e) {                                      // 分段 [[第一帧, 最后一帧, 速度]]（原视频帧号）
  const pts = [[s, rt.speed], ...(rt.cuts || [])];
  return pts.map(([f, sp], k) => [f, k + 1 < pts.length ? pts[k + 1][0] - 1 : e, sp]);
}
function rtSegAt(rt, f) { let k = 0; (rt.cuts || []).forEach((c, j) => { if (f >= c[0]) k = j + 1; }); return k; }
function rtSetSegSpeed(o, k, sp) {                                   // 第 k 段的速度（k = 0 = 第一个切点之前）
  const cur = { ...RT_DEFAULT, ...(o.retime || {}) };
  if (k === 0) return rtEdit({ speed: sp }, T("调速：速度"), o);
  rtEdit({ cuts: cur.cuts.map((c, j) => (j === k - 1 ? [c[0], sp] : c)) }, T("调速：分段速度"), o);
}
function rtEdit(patch, label, o = selected()[0]) {
  if (!canRetime(o)) return;
  const cur = { ...RT_DEFAULT, ...(o.retime || {}) };
  commit([o], (x) => { x.retime = patch === null ? null : rtClean({ ...cur, ...patch }, x); }, label);
}
function renderTimePanel() {
  const os = S.d ? selected() : [], o = os.length === 1 ? os[0] : null, ok = canRetime(o);
  $("#timePanel").hidden = !o;                                      // 「时间」组：选中一个图层时，视频分段下面才出现图层调速
  if (!S.d) { $("#timePanel").classList.add("disabled"); $("#rtNote").textContent = ""; return; }
  $("#timePanel").classList.toggle("disabled", !ok);
  $("#timeName").textContent = o ? o.name : "";
  const rt = { ...RT_DEFAULT, ...((ok && o.retime) || {}) };
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  set("#rtSpeed", rt.speed); set("#rtDelay", rt.delay); set("#rtPad", rt.pad);
  const segs = ok && rt.cuts ? rtSegments(rt, o.start, o.end) : null;
  $("#rtSpeedRow").style.display = segs ? "none" : "";                 // 有切点：速度改在下面每一段里设
  const cur = ok ? rtSegAt(rt, bodyFrame(o, S.i)) : -1, pick = S.rtSeg && S.rtSeg.oid === (o && o.id) ? S.rtSeg.k : cur;
  $("#rtSegs").innerHTML = !segs ? "" : segs.map(([a, b, sp], k) =>
    `<div class="rt-seg ${k === pick ? "on" : ""}" data-k="${k}"><span>${uiLanguage === "en" ? "Source " : "原视频第 "}${k ? `<input type="number" class="rt-seg-at" data-k="${k}" step="1" value="${a}" title="${T("这个切点在原视频第几帧（和拖时间轴色条上的竖线一样）")}">` : a}–${b}${uiLanguage === "en" ? "" : " 帧"}</span>` +
    `<label>× <input type="number" class="rt-seg-sp" data-k="${k}" min="0.25" max="4" step="0.25" value="${sp}"></label>` +
    (k ? `<button type="button" class="ghostbtn rt-seg-del" data-k="${k}" title="${T("删掉这个切点（和前一段合并）")}">✕</button>` : "<span></span>") + `</div>`).join("");
  $("#rtCutAdd").disabled = !ok;
  $("#rtReverse").checked = !!rt.reverse;
  $("#rtFreezeOn").checked = !!rt.freeze;
  const fr = rt.freeze || [S.i, Math.min(S.d.n - 1, S.i + Math.round(S.d.fps || 24))];
  set("#rtFreezeA", fr[0]); set("#rtFreezeB", fr[1]);
  $("#rtFreezeA").disabled = $("#rtFreezeB").disabled = !rt.freeze;
  const tr = ok ? rtTrimRange(rt, o.start, o.end) : ["", ""];
  set("#rtTrimA", tr[0]); set("#rtTrimB", tr[1]);
  if (ok) for (const id of ["#rtTrimA", "#rtTrimB"]) { $(id).min = o.start; $(id).max = o.end; }
  $("#rtReset").disabled = !(ok && o.retime);
  let note = "";
  const en = uiLanguage === "en";
  if (!o) note = T("选中一个图层");
  else if (!ok) note = o.parent_id ? T("部位跟着所在的图层调速") : T("蒙版图层不能调速");
  else if (o.retime) {
    const sp = bodySpan(o), ro = rtRunout(o);
    note = sp ? (en ? `Shows on frames ${sp[0]}–${sp[1]}` : `出现在第 ${sp[0]}–${sp[1]} 帧`) : T("整段都不出现");
    if (rt.trim) { const [a, b] = rtTrimRange(rt, o.start, o.end); note += en ? `, using source frames ${a}–${b}` : `，只用原视频第 ${a}–${b} 帧`; }
    if (ro !== null) note += en ? `; runs out at frame ${ro}, then keeps moving inside its last-frame box (redrawn)` : `；第 ${ro} 帧起放完了，之后在最后一帧的框里接着画`;
    else if (sp && sp[1] < S.d.n - 1) note += en ? "; gone after it runs out" : "；放完就没有了";
    if (rt.speed < 1 || (rt.cuts || []).some((c) => c[1] < 1)) note += en ? ". Slow motion repeats frames, so it looks choppy" : "。慢放是重复帧，画面会一卡一卡";
  }
  $("#rtNote").textContent = note;
}
$("#rtSpeed").onchange = () => rtEdit({ speed: +$("#rtSpeed").value }, T("调速：速度"));
$("#rtDelay").onchange = () => rtEdit({ delay: +$("#rtDelay").value }, T("调速：延迟 / 提前"));
$("#rtPad").onchange = () => rtEdit({ pad: +$("#rtPad").value }, T("调速：放完后重绘框外扩"));
$("#rtReverse").onchange = () => rtEdit({ reverse: $("#rtReverse").checked }, T("调速：倒放"));
$("#rtFreezeOn").onchange = () => rtEdit({ freeze: $("#rtFreezeOn").checked ? [+$("#rtFreezeA").value, +$("#rtFreezeB").value] : null }, T("调速：定格"));
$("#rtFreezeA").onchange = $("#rtFreezeB").onchange = () => rtEdit({ freeze: [+$("#rtFreezeA").value, +$("#rtFreezeB").value] }, T("调速：定格"));
$("#rtTrimA").onchange = $("#rtTrimB").onchange = () => rtEdit({ trim: [+$("#rtTrimA").value, +$("#rtTrimB").value] }, T("调速：截取"));
$("#rtReset").onclick = () => rtEdit(null, T("调速：重置"));
$("#rtSegs").addEventListener("change", (e) => {
  const at = e.target.closest(".rt-seg-at"), o0 = selected()[0];
  if (at && canRetime(o0) && o0.retime && o0.retime.cuts) {             // 切点改帧号：限制在相邻切点之间（和拖竖线一样）
    const cuts = o0.retime.cuts, j = +at.dataset.k - 1;
    const lo = (j ? cuts[j - 1][0] : o0.start) + 1, hi = j + 1 < cuts.length ? cuts[j + 1][0] - 1 : o0.end;
    const f = Math.max(lo, Math.min(hi, Math.round(+at.value)));
    if (!Number.isFinite(f) || f === cuts[j][0]) return renderTimePanel();
    return rtEdit({ cuts: cuts.map((x, k) => (k === j ? [f, x[1]] : x)) }, T("调速：移动切点"), o0);
  }
  const inp = e.target.closest(".rt-seg-sp"), o = selected()[0];
  if (inp && canRetime(o)) rtSetSegSpeed(o, +inp.dataset.k, +inp.value);
});
$("#rtSegs").addEventListener("click", (e) => {
  const del = e.target.closest(".rt-seg-del"), row = e.target.closest(".rt-seg"), o = selected()[0];
  if (!canRetime(o)) return;
  if (del) return rtDelCut(o, +del.dataset.k - 1);
  if (row && e.target.tagName !== "INPUT") { S.rtSeg = { oid: o.id, k: +row.dataset.k }; renderTimePanel(); }
});
function rtDelCut(o, j) {
  const cur = { ...RT_DEFAULT, ...(o.retime || {}) };
  S.rtSeg = null;
  rtEdit({ cuts: (cur.cuts || []).filter((_, x) => x !== j) }, T("调速：删除切点"), o);
}
$("#rtCutAdd").onclick = () => {                                     // 在播放头这一帧（这个图层正显示的原视频帧）加切点，新段先沿用原来的速度
  const o = selected()[0];
  if (!canRetime(o)) return;
  const cur = { ...RT_DEFAULT, ...(o.retime || {}) }, f = bodyFrame(o, S.i);
  if (!(f > o.start && f <= o.end)) return setLog(T("播放头这一帧没有这个图层（或是它的第一帧），换一帧再加切点"), true);
  if ((cur.cuts || []).some((c) => c[0] === f)) return setLog(T("这里已经有切点了"), true);
  const sp = rtSegments(cur, o.start, o.end)[rtSegAt(cur, f)][2];
  const cuts = [...(cur.cuts || []), [f, sp]].sort((a, b) => a[0] - b[0]);
  S.rtSeg = { oid: o.id, k: rtSegAt({ cuts }, f) };
  rtEdit({ cuts }, T("调速：加切点"), o);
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

// ---------- 时间轴色条（普通图层）：拖中间 = 延迟 / 提前，拖两端 = 截取（像剪映拖片段；留下的帧位置不变） ----------
let rtDragged = false;
$("#objBars").addEventListener("click", (e) => { if (rtDragged) { rtDragged = false; e.stopPropagation(); } }, true);   // 拖完不当点击
$("#objBars").addEventListener("mousedown", (e) => {
  const bar = e.target.closest(".bar"), h = e.target.closest(".bh");
  if (!bar || !S.d || e.button !== 0 || bar.dataset.ext || bar.dataset.keep) return;
  if (h ? !h.dataset.rt : !e.target.closest(".seg")) return;
  const o = obj(bar.dataset.oid), sp = o && canRetime(o) && bodySpan(o);
  if (!sp) return;
  e.preventDefault();
  const seg = bar.querySelector(".seg"), r = bar.getBoundingClientRect(), n = S.d.n, x0 = e.clientX, edge = h ? h.dataset.e : "move";
  const en = uiLanguage === "en";
  const cur = { ...RT_DEFAULT, ...(o.retime || {}) }, [lo, hi] = rtTrimRange(cur, o.start, o.end);
  const frameAt = (ev) => Math.round(Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1) * (n - 1));
  const show = (a, b) => { seg.style.left = fx(a) + "%"; seg.style.width = Math.max(fx(b) - fx(a), 0.5) + "%"; };
  // 拖到第 t 帧时这一端用原视频第几帧：按另一头不截取的映射表查（定格、倒放、速度都算进去）
  const srcAt = (t, trim, fallbackAbsent, fallbackRunout) => {
    const f = retimeMap({ ...cur, trim }, o.start, o.end, n)[t];
    return f >= 0 ? f : f === RT_ABSENT ? fallbackAbsent : fallbackRunout;
  };
  let moved = false, patch = null;
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    if (edge === "move") {
      const dt = Math.max(-(n - 1) - cur.delay, Math.min(n - 1 - cur.delay, Math.round((ev.clientX - x0) / r.width * (n - 1))));
      patch = { delay: cur.delay + dt };
      show(sp[0] + dt, sp[1] + dt);
      setLog(en ? `${o.name}: frames ${sp[0] + dt}–${sp[1] + dt} (delay ${cur.delay + dt})` : `${o.name}：第 ${sp[0] + dt}–${sp[1] + dt} 帧（延迟 ${cur.delay + dt}）`);
      return;
    }
    const t = frameAt(ev), first = edge === "start";
    let a = lo, b = hi;                                                // 截取范围（原视频帧号）
    if (first !== cur.reverse) {                                       // 动的是 a（正放拖左端 / 倒放拖右端）
      a = srcAt(t, [o.start, hi], first ? o.start : hi, first ? hi : o.start);
    } else {                                                           // 动的是 b
      b = srcAt(t, [lo, o.end], first ? o.end : lo, first ? lo : o.end);
    }
    patch = { trim: [a, b] };
    first ? show(Math.min(t, sp[1]), sp[1]) : show(sp[0], Math.max(t, sp[0]));
    setLog(en ? `${o.name}: uses source frames ${a}–${b}` : `${o.name}：只用原视频第 ${a}–${b} 帧`);
  };
  const up = () => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    if (!moved) {                                                     // 只是点了一下：有切点时在面板里选中点到的那一段
      if (cur.cuts && edge === "move") {
        const f = timeMap(o)[frameAt(e)];
        if (f >= 0) { S.rtSeg = { oid: o.id, k: rtSegAt(cur, f) }; renderTimePanel(); }
      }
      return;
    }
    rtDragged = true; setTimeout(() => { rtDragged = false; }, 0);
    if (patch) rtEdit(patch, edge === "move" ? T("调速：延迟 / 提前") : T("调速：截取"), o);
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});

// ---------- 时间轴上的切点（分段变速）：竖线 = 切点，拖动改位置，双击删除；点色条上某一段 = 在「时间」面板里选中这段 ----------
function rtCutT(o, f) {                                              // 原视频第 f 帧（切点）在输出里第一次出现的帧；没出现 = -1
  const m = timeMap(o);
  if (!m) return -1;
  return m.findIndex((x) => x >= 0 && (o.retime.reverse ? x < f : x >= f));
}
function rtCutMarks(o) {
  if (!canRetime(o) || !o.retime || !o.retime.cuts) return "";
  return o.retime.cuts.map(([f, sp], j) => { const t = rtCutT(o, f);
    return t < 0 ? "" : `<i class="rtcut" data-k="${j}" style="left:${fx(t)}%" title="${uiLanguage === "en" ? `Cut at source frame ${f} (${sp}× after it). Drag to move, double-click to delete` : `切点：原视频第 ${f} 帧（之后 ${sp}×）。拖动改位置，双击删除`}"></i>`; }).join("");
}
let rtCutDown = null;                                                // 双击删除：点一下色条就会重画，dblclick 收不到，自己按两次按下的间隔判断
$("#objBars").addEventListener("mousedown", (e) => {
  const c = e.target.closest(".rtcut"), bar = c && c.closest(".bar"), o = bar && obj(bar.dataset.oid);
  if (!c || !o || !canRetime(o) || e.button !== 0 || !S.d) return;
  e.preventDefault(); e.stopPropagation();
  const r = bar.getBoundingClientRect(), n = S.d.n, j = +c.dataset.k, x0 = e.clientX;
  const prev = rtCutDown;
  rtCutDown = { oid: o.id, j, t: Date.now() };
  if (prev && prev.oid === o.id && prev.j === j && rtCutDown.t - prev.t < 450) { rtCutDown = null; return rtDelCut(o, j); }
  const cur = { ...RT_DEFAULT, ...o.retime }, cuts = cur.cuts;
  const lo = (j ? cuts[j - 1][0] : o.start) + 1, hi = j + 1 < cuts.length ? cuts[j + 1][0] - 1 : o.end;
  const without = retimeMap({ ...cur, cuts: cuts.filter((_, x) => x !== j) }, o.start, o.end, n);   // 去掉这个切点后每帧放到原视频第几帧
  let f = null;
  const move = (ev) => {
    if (f === null && Math.abs(ev.clientX - x0) < 3) return;
    const t = Math.round(Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1) * (n - 1));
    if (without[t] < 0) return;
    f = Math.max(lo, Math.min(hi, without[t]));
    c.style.left = fx(t) + "%";
    setLog(uiLanguage === "en" ? `Cut at source frame ${f}` : `切点：原视频第 ${f} 帧`);
  };
  const up = () => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    if (f === null) return;
    if (f === cuts[j][0]) return renderLayers();
    rtDragged = true; setTimeout(() => { rtDragged = false; }, 0);
    rtEdit({ cuts: cuts.map((x, k) => (k === j ? [f, x[1]] : x)) }, T("调速：移动切点"), o);
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
