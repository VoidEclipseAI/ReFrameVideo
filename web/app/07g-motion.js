// ---------- 运动蒙版（2026-11-26 用户定）：沿关键帧移动的矩形空区，用来往视频里加会动的东西 ----------
// 图层字段 motion / track = [{f, x, y, w, h, ease}]（框中心、宽高，原视频像素）/ desc（物体描述，英文，写进 H3 提示词）。
// 画面上拖框 = 在播放头这一帧改关键帧（这一帧没有就加一个）；时间轴上的 ◆ 拖 = 改帧号、点 = 跳过去、右键 = 快慢 / 删除。
// 遮罩由服务端按 track 生成（app/motionmask.py），这里的插值只用来画框，和服务端是同一套算法（改一边要改另一边）。
const EASE_NAME = { linear: "匀速", in: "缓入", out: "缓出", inout: "缓入缓出" };
const EASE_TIP = { linear: "匀速", in: "缓入：快到这个关键帧时慢下来", out: "缓出：离开这个关键帧时慢慢起步", inout: "缓入缓出：到达和离开这个关键帧时都慢" };
const MOTION_MIN = 8;

function motionBox(tr, t) {                                        // 第 t 帧的框 [cx, cy, w, h]；不在关键帧范围里 = null（= motionmask.box_at）
  const L = tr ? tr.length : 0;
  if (!L || t < tr[0].f || t > tr[L - 1].f) return null;
  if (L === 1 || t === tr[L - 1].f) { const k = t === tr[L - 1].f ? tr[L - 1] : tr[0]; return [k.x, k.y, k.w, k.h]; }
  let i = 0;
  for (let j = 0; j < L - 1; j++) if (tr[j].f <= t) i = j;
  const a = tr[i], b = tr[i + 1];
  let u = (t - a.f) / (b.f - a.f);
  const ss = a.ease === "out" || a.ease === "inout", se = b.ease === "in" || b.ease === "inout";
  u = ss && se ? u * u * (3 - 2 * u) : ss ? u * u : se ? 1 - (1 - u) ** 2 : u;
  const P = [Math.max(i - 1, 0), i, i + 1, Math.min(i + 2, L - 1)].map((j) => [tr[j].x, tr[j].y]);
  const c = [0, 1].map((d) => 0.5 * (2 * P[1][d] + (-P[0][d] + P[2][d]) * u + (2 * P[0][d] - 5 * P[1][d] + 4 * P[2][d] - P[3][d]) * u * u
                                     + (-P[0][d] + 3 * P[1][d] - 3 * P[2][d] + P[3][d]) * u ** 3));
  return [c[0], c[1], a.w + (b.w - a.w) * u, a.h + (b.h - a.h) * u];
}
const motionClampF = (tr, t) => Math.min(Math.max(t, tr[0].f), tr[tr.length - 1].f);
function motionSync(o) {                                           // 帧范围 = 第一个到最后一个关键帧（服务端存的时候也这样算；撤销后先在本地对齐）
  if (o && o.motion && o.track && o.track.length) { o.start = o.track[0].f; o.end = o.track[o.track.length - 1].f; }
}
function motionSel() {                                             // 正在编辑的运动蒙版：只选中这一个、在视频编辑里
  const os = selected();
  return os.length === 1 && os[0].motion && os[0].track && os[0].track.length && !imgEditing() ? os[0] : null;
}
function motionEdit(o, fn, label) {                                // 改关键帧：拷贝一份 → fn 改 → 排序 → 存（一步撤销；服务端按新 track 重新生成遮罩）
  commit([o], (x) => {
    const tr = fn(JSON.parse(JSON.stringify(x.track || [])));
    if (!tr || !tr.length) return;
    x.track = tr.sort((a, b) => a.f - b.f);
    motionSync(x);
  }, label);
}
function motionSetKey(o, f, box, label) {
  const r = (v) => Math.round(v * 10) / 10;
  motionEdit(o, (tr) => {
    const i = tr.findIndex((q) => q.f === f);
    const k = { f, x: r(box[0]), y: r(box[1]), w: r(box[2]), h: r(box[3]), ease: i >= 0 ? tr[i].ease || "linear" : "linear" };
    if (i >= 0) tr[i] = k; else tr.push(k);
    return tr;
  }, label);
}

// 新建：在播放头这一帧、画面中间放一个框（1/6 画面大小），建好第 1 个关键帧
async function addMotion() {
  if (!S.pid || !S.d) return;
  try {
    const W = S.d.w, H = S.d.h;
    const d = await api(`/api/p/${S.pid}/motion`, { json: { f: S.i, x: W / 2, y: H / 2, w: Math.round(W / 6), h: Math.round(H / 6) } });
    setProject(d.project, true);
    S.zoneGen = (S.zoneGen || 0) + 1;
    zoneDecoded.clear(); zoneImgs.clear(); zoneRetry.clear();
    select(d.id);
    window.uiOpenGroup?.("mask");
    setLog(T("新建了运动蒙版：在画面上拖框 = 在这一帧加 / 改关键帧；移动播放头再拖 = 再加一个关键帧。在蒙版面板写物体描述（英文），首帧 / 关键帧参考图自己在图片编辑里做"));
  } catch (err) { setLog(err.message, true); }
}

// ---------- 画面：这一帧的框（拖动 / 改大小）、运动路径（虚线）、关键帧点 ----------
function motionSvg(k) {
  const o = motionSel();
  if (!o) return "";
  const tr = o.track, t = S.fi ?? S.i, f0 = tr[0].f, f1 = tr[tr.length - 1].f;
  let h = "";
  if (f1 > f0) {
    const pts = [];
    for (let f = f0; f <= f1; f++) { const b = motionBox(tr, f); pts.push(`${b[0] * k},${b[1] * k}`); }
    h += `<polyline class="mpath" points="${pts.join(" ")}"/>`;
  }
  tr.forEach((q, n) => {
    h += `<circle class="mkey ${q.f === t ? "on" : ""}" data-mk="${n}" cx="${q.x * k}" cy="${q.y * k}" r="4.5"><title>${FR(q.f)} · ${T(EASE_NAME[q.ease] || "匀速")}${T("（点一下跳到这一帧，右键改快慢 / 删除）")}</title></circle>`;
  });
  const D = S.mdrag, b = D ? D.box : motionBox(tr, motionClampF(tr, t));
  const inR = t >= f0 && t <= f1, isKey = tr.some((q) => q.f === t);
  const x0 = (b[0] - b[2] / 2) * k, y0 = (b[1] - b[3] / 2) * k, w = b[2] * k, hh = b[3] * k;
  const tip = isKey ? T("拖动：改这一帧的关键帧") : inR ? T("拖动：在这一帧加一个关键帧") : T("播放头在关键帧范围外：拖动 = 在这一帧加关键帧，范围跟着变长");
  h += `<rect class="mbox ${inR ? "" : "out"} ${isKey ? "key" : ""} ${o.off ? "off" : ""}" data-mb="move" x="${x0}" y="${y0}" width="${w}" height="${hh}"><title>${tip}</title></rect>`;
  for (const [name, [u, v]] of Object.entries(HANDLES))
    h += `<rect class="h mh" data-mb="${name}" x="${x0 + u * w - 4}" y="${y0 + v * hh - 4}" width="8" height="8" style="cursor:${handleCursor(name, 0)}"/>`;
  return h;
}

function motionDown(e) {                                           // 画面上按下：点到运动蒙版的框 / 把手 / 关键帧点就接管，返回 true
  const kind = e.target.dataset?.mb, mk = e.target.dataset?.mk, o = motionSel();
  if (!o || (!kind && mk === undefined)) return false;
  e.preventDefault();
  if (mk !== undefined) { S.i = o.track[+mk].f; draw(); return true; }
  const box = motionBox(o.track, motionClampF(o.track, S.i));
  S.mdrag = { o, kind, f: S.i, m0: toVideo(e), b0: box, box: [...box] };
  try { $("#gizmo").setPointerCapture(e.pointerId); } catch {}
  return true;
}
function motionMove(e) {
  const D = S.mdrag, m = toVideo(e), [cx, cy, w, h] = D.b0, dx = m[0] - D.m0[0], dy = m[1] - D.m0[1];
  if (D.kind === "move") D.box = [cx + dx, cy + dy, w, h];
  else {
    let x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
    if (D.kind.includes("w")) x0 = Math.min(x0 + dx, x1 - MOTION_MIN);
    if (D.kind.includes("e")) x1 = Math.max(x1 + dx, x0 + MOTION_MIN);
    if (D.kind.includes("n")) y0 = Math.min(y0 + dy, y1 - MOTION_MIN);
    if (D.kind.includes("s")) y1 = Math.max(y1 + dy, y0 + MOTION_MIN);
    D.box = [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0];
  }
  drawGizmo();
}
function motionUp() {
  const D = S.mdrag;
  S.mdrag = null;
  if (D.box.every((v, n) => Math.abs(v - D.b0[n]) < 0.05)) return draw();   // 只是点了一下：不加关键帧
  const o = obj(D.o.id);                                           // 拖的时候本地图层可能刚被重新取过：按 id 找现在的
  if (!o) return draw();
  const isKey = o.track.some((q) => q.f === D.f);
  motionSetKey(o, D.f, D.box, isKey ? (D.kind === "move" ? T("运动蒙版：移动关键帧") : T("运动蒙版：改关键帧大小")) : T("运动蒙版：加关键帧"));
}

// ---------- 关键帧右键菜单：快慢 / 删除（时间轴 ◆ 和画面上的关键帧点共用）----------
function motionKeyMenu(o, n, x, y) {
  const m = $("#layerMenu"), q = o.track[n];
  m.innerHTML = `<div class="note">${FR(q.f)}</div>` +
    Object.keys(EASE_NAME).map((k) => `<div data-ease="${k}" title="${esc(T(EASE_TIP[k]))}">${k === (q.ease || "linear") ? "✓ " : ""}${T(EASE_NAME[k])}</div>`).join("") +
    `<div class="sep"></div>` +
    (o.track.length > 1 ? `<div data-del class="danger">${T("删除关键帧")}</div>` : `<div class="note">${T("至少要留一个关键帧（删整个蒙版：删除图层）")}</div>`);
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - 230) + "px";
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + "px";
  m.onclick = (ev) => {
    const ea = ev.target.closest("[data-ease]"), del = ev.target.closest("[data-del]");
    if (!ea && !del) return;
    m.hidden = true;
    const f = q.f;
    if (del) return motionEdit(o, (tr) => tr.filter((v) => v.f !== f), T("运动蒙版：删除关键帧"));
    motionEdit(o, (tr) => tr.map((v) => (v.f === f ? { ...v, ease: ea.dataset.ease } : v)), T("运动蒙版：改快慢"));
  };
}
$("#stage").addEventListener("contextmenu", (e) => {
  const mk = e.target.dataset?.mk, o = motionSel();
  if (mk === undefined || !o) return;
  e.preventDefault();
  motionKeyMenu(o, +mk, e.clientX, e.clientY);
});

// ---------- 时间轴上的 ◆：拖 = 改帧号（不能落在别的关键帧上），点 = 播放头跳过去，右键 = 快慢 / 删除 ----------
$("#objBars").addEventListener("mousedown", (e) => {
  const d = e.target.closest(".mk"), bar = d && d.closest(".bar");
  if (!d || !bar || !S.d || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const o = obj(bar.dataset.oid), n = +d.dataset.mk, q = o && o.track[n];
  if (!q) return;
  const r = bar.getBoundingClientRect(), x0 = e.clientX;          // 先量：选中会重画时间轴，bar 就不在页面上了
  if (!S.sel.has(o.id) || S.sel.size > 1) select(o.id);
  const taken = new Set(o.track.filter((v, j) => j !== n).map((v) => v.f));
  let f = q.f, moved = false;
  const el = () => $(`#objBars .bar[data-oid="${o.id}"] .mk[data-mk="${n}"]`);
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    const g = Math.round(Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1) * (S.d.n - 1));
    if (taken.has(g)) return;
    f = g;
    const x = el(); if (x) x.style.left = fx(f) + "%";
    S.i = f; draw();
    setLog(`${o.name}${T("：")}${FR(q.f)} → ${FR(f)}`);
  };
  const up = () => {
    removeEventListener("mousemove", move); removeEventListener("mouseup", up);
    if (!moved) { S.i = q.f; return draw(); }
    const cur = obj(o.id);
    if (f === q.f || !cur) return;
    const from = q.f;
    motionEdit(cur, (tr) => tr.map((v) => (v.f === from ? { ...v, f } : v)), T("运动蒙版：改关键帧帧号"));
  };
  addEventListener("mousemove", move); addEventListener("mouseup", up);
});
$("#objBars").addEventListener("contextmenu", (e) => {
  const d = e.target.closest(".mk"), bar = d && d.closest(".bar");
  if (!d || !bar) return;
  e.preventDefault();
  const o = obj(bar.dataset.oid);
  if (o && o.track && o.track[+d.dataset.mk]) motionKeyMenu(o, +d.dataset.mk, e.clientX, e.clientY);
});
function motionBarKeys(o) {                                        // 时间轴色条上的 ◆（renderLayers 调）
  return o.track.map((q, n) => `<i class="mk ${q.ease && q.ease !== "linear" ? "eased" : ""}" data-mk="${n}" style="left:${fx(q.f)}%" title="${FR(q.f)} · ${T(EASE_NAME[q.ease] || "匀速")}${T("（拖动改帧，点一下跳过去，右键改快慢 / 删除）")}"></i>`).join("");
}

// ---------- 蒙版面板：物体描述 + 关键帧列表（renderProps 调）----------
function renderMotionPanel(o) {
  const on = !!(o && o.motion);
  $("#motionEdit").hidden = !on; $("#shapeFrRow").hidden = on;
  if (!on) return;
  if (document.activeElement !== $("#motionDesc")) $("#motionDesc").value = o.desc || "";
  if ($("#motionKeys").contains(document.activeElement)) return;
  $("#motionKeys").innerHTML = (o.track || []).map((q, n) =>
    `<div class="mkrow ${q.f === S.i ? "on" : ""}" data-mk="${n}"><button type="button" class="ghostbtn mkgo" title="${esc(T("跳到这一帧"))}">${FR(q.f)}</button>` +
    `<select class="mkease" aria-label="${esc(T("快慢"))}">${Object.keys(EASE_NAME).map((k) => `<option value="${k}" title="${esc(T(EASE_TIP[k]))}" ${k === (q.ease || "linear") ? "selected" : ""}>${T(EASE_NAME[k])}</option>`).join("")}</select>` +
    `<button type="button" class="ic mkdel" title="${esc(T("删除关键帧"))}" ${o.track.length > 1 ? "" : "disabled"}>${IC("x")}</button></div>`).join("");
}
$("#motionDesc").addEventListener("keydown", (e) => e.stopPropagation());
$("#motionDesc").addEventListener("change", () => {
  const o = motionSel();
  if (o) commit([o], (x) => { x.desc = $("#motionDesc").value.trim().slice(0, 300); }, T("运动蒙版：物体描述"));
});
$("#motionKeys").addEventListener("click", (e) => {
  const row = e.target.closest(".mkrow"), o = motionSel();
  if (!row || !o) return;
  const q = o.track[+row.dataset.mk];
  if (!q) return;
  if (e.target.closest(".mkdel")) return motionEdit(o, (tr) => tr.filter((v) => v.f !== q.f), T("运动蒙版：删除关键帧"));
  if (e.target.closest(".mkgo")) { S.i = q.f; draw(); renderProps(); }
});
$("#motionKeys").addEventListener("change", (e) => {
  const row = e.target.closest(".mkrow"), o = motionSel();
  if (!row || !o || !e.target.matches(".mkease")) return;
  const f = o.track[+row.dataset.mk].f, ease = e.target.value;
  e.target.blur();
  motionEdit(o, (tr) => tr.map((v) => (v.f === f ? { ...v, ease } : v)), T("运动蒙版：改快慢"));
});
