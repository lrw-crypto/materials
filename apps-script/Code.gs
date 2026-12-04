/**
 * 機械科 物料管理系統 — Google 試算表後端
 *
 * 試算表工作表（中文欄位，可直接在試算表裡看、統計）：
 *   物料清單 / 庫存異動 / 器材借還 / 教師名單 / 班級 / 說明
 * 第一次使用：在 Apps Script 編輯器選 setup → 執行。部署方式見 README.md
 */

const TABLES = {
  items:    { sheet: "物料清單", cols: { id: "料號", type: "類型", group: "大類", kind: "種類", name: "品名", spec: "規格", unit: "單位",
              stock: "庫存量", safety: "安全量", loc: "存放地點", shelf: "架位", active: "啟用", orderQty: "已請購量", orderAt: "請購時間", checkedAt: "盤點時間", note: "備註" } },
  moves:    { sheet: "庫存異動", cols: { id: "代碼", at: "時間", kind: "類別", itemId: "料號", name: "品名", spec: "規格", qty: "數量", unit: "單位", balance: "異動後庫存",
              teacher: "教師", receiver: "領取人", className: "班級", purpose: "用途", vendor: "廠商", price: "單價", by: "經手人", note: "備註", batch: "單號" } },
  loans:    { sheet: "器材借還", cols: { id: "代碼", outAt: "借出時間", itemId: "料號", name: "品名", spec: "規格", qty: "借出數量", unit: "單位",
              teacher: "教師", receiver: "領取人", className: "班級", purpose: "用途", dueAt: "預計歸還", backQty: "已歸還", lostQty: "損壞遺失",
              inAt: "歸還完成時間", returnedBy: "歸還人", note: "備註", batch: "單號" } },
  teachers: { sheet: "教師名單", cols: { name: "姓名", dept: "科別", shift: "日夜間", active: "啟用" } },
  classes:  { sheet: "班級",     cols: { name: "班級" } }
};
const NUMERIC = { stock: 1, safety: 1, orderQty: 1, qty: 1, balance: 1, backQty: 1, lostQty: 1 };
const MOVES_LIMIT = 4000;   // 網頁一次載入最近幾筆異動（試算表內全部保留）

/* ===== 共用規則（網頁單機模式與 Apps Script 後端使用同一段程式） =====
 * d：全部資料 {items, moves, loans, teachers, classes}
 * p：動作與參數；role：teacher / student；isAdmin：管理密碼是否正確
 * 回傳 {save:[要整張重寫的表], append:{表:[新增列]}}
 */
function num_(x) { const n = Number(x); return isFinite(n) ? n : 0; }
function loanLeft_(l) { return num_(l.qty) - num_(l.backQty) - num_(l.lostQty); }
function outQty_(d, itemId) { return d.loans.filter(l => l.itemId === itemId && !l.inAt).reduce((s, l) => s + loanLeft_(l), 0); }
function uid_(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function coreApply(d, p, role, isAdmin) {
  const a = p.action, at = p.at, R = { save: [], append: { moves: [], loans: [] } };
  const item = id => { const it = d.items.find(x => x.id === id); if (!it) throw new Error("找不到料號 " + id); return it; };
  const label = it => it.name + (it.spec ? " " + it.spec : "");
  const move = (it, kind, qty, extra) => {
    const m = Object.assign({ id: uid_("M"), at: at, kind: kind, itemId: it.id, name: it.name, spec: it.spec || "", qty: qty, unit: it.unit || "",
      balance: num_(it.stock), teacher: "", receiver: "", className: "", purpose: "", vendor: "", price: "", by: "", note: "", batch: "" }, extra || {});
    d.moves.push(m); R.append.moves.push(m); return m;
  };
  const teacherOnly = () => { if (role !== "teacher") throw new Error("需要教師通行碼"); };

  if (a === "checkout") {
    // 一張領用／借用單：耗材扣庫存，器材產生借出紀錄
    const h = p.head || {};
    if (!h.teacher) throw new Error("請選擇教師");
    if (!h.receiver) throw new Error("請填領取人");
    if (!p.lines || !p.lines.length) throw new Error("沒有選任何物料");
    const batch = uid_("B");
    const need = {};
    p.lines.forEach(ln => { need[ln.itemId] = (need[ln.itemId] || 0) + num_(ln.qty); });
    Object.keys(need).forEach(id => {
      const it = item(id), q = need[id];
      if (!(q > 0) || Math.floor(q) !== q) throw new Error(label(it) + " 數量要是正整數");
      if (it.active === false) throw new Error(label(it) + " 已停用");
      const left = it.type === "器材" ? num_(it.stock) - outQty_(d, id) : num_(it.stock);
      if (q > left) throw new Error(label(it) + (it.type === "器材" ? " 可借 " : " 只剩 ") + left + " " + (it.unit || ""));
    });
    Object.keys(need).forEach(id => {
      const it = item(id), q = need[id];
      const who = { teacher: h.teacher, receiver: h.receiver, className: h.className || "", purpose: h.purpose || "", note: h.note || "", batch: batch, by: h.receiver };
      if (it.type === "器材") {
        const l = { id: uid_("L"), batch: batch, outAt: at, itemId: it.id, name: it.name, spec: it.spec || "", qty: q, unit: it.unit || "",
          teacher: h.teacher, receiver: h.receiver, className: h.className || "", purpose: h.purpose || "", dueAt: h.dueAt || "",
          backQty: 0, lostQty: 0, inAt: "", returnedBy: "", note: h.note || "" };
        d.loans.push(l); R.append.loans.push(l);
      } else {
        it.stock = num_(it.stock) - q;
        move(it, "領用", -q, who);
      }
    });
    if (Object.keys(need).some(id => item(id).type !== "器材")) R.save.push("items");
    R.batch = batch;
  }
  else if (a === "return") {
    // p.rows = [{loanId, back, lost}]
    (p.rows || []).forEach(r => {
      const l = d.loans.find(x => x.id === r.loanId);
      if (!l) throw new Error("找不到借用紀錄");
      if (l.inAt) throw new Error(l.name + " 已經歸還");
      const back = num_(r.back), lost = num_(r.lost), left = loanLeft_(l);
      if (back < 0 || lost < 0 || back + lost > left) throw new Error(l.name + " 歸還＋損壞遺失不能超過未還的 " + left);
      if (back + lost === 0) return;
      l.backQty = num_(l.backQty) + back; l.lostQty = num_(l.lostQty) + lost;
      if (r.note) l.note = (l.note ? l.note + "；" : "") + r.note;
      if (lost > 0) {
        const it = item(l.itemId); it.stock = num_(it.stock) - lost;
        move(it, "損壞遺失", -lost, { teacher: l.teacher, receiver: l.receiver, className: l.className, by: p.by || "", note: r.note || "", batch: l.batch });
        if (R.save.indexOf("items") < 0) R.save.push("items");
      }
      if (loanLeft_(l) <= 0) { l.inAt = at; l.returnedBy = p.by || ""; }
      else l.note = (l.note ? l.note + "；" : "") + "部分歸還 " + at.replace("T", " ");
    });
    R.save.push("loans");
  }
  else if (a === "stockin") {
    teacherOnly();
    (p.lines || []).forEach(ln => {
      const it = item(ln.itemId), q = num_(ln.qty);
      if (!(q > 0)) throw new Error(label(it) + " 入庫數量要大於 0");
      it.stock = num_(it.stock) + q;
      it.orderQty = 0; it.orderAt = "";
      move(it, "入庫", q, { vendor: p.vendor || "", price: ln.price || "", by: p.by || "", note: p.note || "" });
    });
    R.save.push("items");
  }
  else if (a === "order") {
    teacherOnly();
    (p.lines || []).forEach(ln => { const it = item(ln.itemId); it.orderQty = num_(ln.qty); it.orderAt = ln.qty ? at : ""; });
    R.save.push("items");
  }
  else if (a === "stocktake") {
    if (!isAdmin) throw new Error("管理密碼錯誤");
    (p.counts || []).forEach(c => {
      const it = item(c.itemId), n = num_(c.count);
      if (n < 0) throw new Error(label(it) + " 數量不能小於 0");
      const diff = n - num_(it.stock);
      if (it.type === "器材" && n < outQty_(d, it.id)) throw new Error(label(it) + " 還有 " + outQty_(d, it.id) + " 借出中，總數不能小於借出數");
      it.stock = n; it.checkedAt = at;
      if (diff !== 0 || c.force) move(it, "盤點", diff, { by: p.by || "", note: p.note || "" });
    });
    R.save.push("items");
  }
  else if (a === "saveItems") {
    if (!isAdmin) throw new Error("管理密碼錯誤");
    const ids = {};
    const rows = (p.rows || []).map(r => {
      if (!r.id) throw new Error("料號不能空白");
      if (ids[r.id]) throw new Error("料號重複：" + r.id);
      ids[r.id] = 1;
      const old = d.items.find(x => x.id === r.id);
      const o = { id: r.id, type: r.type === "器材" ? "器材" : "耗材", group: r.group || "", kind: r.kind || "", name: r.name || "", spec: r.spec || "",
        unit: r.unit || "", stock: old ? num_(old.stock) : num_(r.stock), safety: num_(r.safety), loc: r.loc || "", shelf: r.shelf || "",
        active: r.active !== false, orderQty: old ? num_(old.orderQty) : 0, orderAt: old ? old.orderAt || "" : "", checkedAt: old ? old.checkedAt || "" : "", note: r.note || "" };
      if (!o.name) throw new Error(r.id + " 品名不能空白");
      if (!old) { o.checkedAt = num_(r.stock) ? at : ""; if (num_(r.stock)) move(o, "盤點", num_(r.stock), { by: p.by || "", note: "新增品項" }); }
      return o;
    });
    d.items.forEach(x => { if (!ids[x.id]) { if (x.type === "器材" && outQty_(d, x.id) > 0) throw new Error(x.name + " 還有借出中，不能刪除（可改成停用）"); } });
    d.items = rows; R.save.push("items");
  }
  else if (a === "saveList") {
    if (!isAdmin) throw new Error("管理密碼錯誤");
    if (p.table !== "teachers" && p.table !== "classes") throw new Error("未知資料表");
    d[p.table] = p.rows; R.save.push(p.table);
  }
  else throw new Error("未知動作 " + a);
  return R;
}


/* ---------- 網頁入口 ---------- */
function doPost(e) {
  if (!e || !e.postData) throw new Error("doPost 是給網站呼叫的，不能在編輯器直接執行。第一次使用請在上方函式選單改選「setup」再按執行。");
  return json(handleObj(JSON.parse(e.postData.contents)));
}
function doGet() {
  try {
    return HtmlService.createHtmlOutputFromFile("index")
      .setTitle("機械科｜物料管理系統")
      .addMetaTag("viewport", "width=device-width, initial-scale=1")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } catch (err) {
    return json({ ok: true, data: "物料管理 API 運作中" });
  }
}
function handle(body) { return JSON.stringify(handleObj(JSON.parse(body))); }

function handleObj(p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const P = PropertiesService.getScriptProperties();
    const code = String(p.code || "");
    const role = code && code === P.getProperty("TEACHER_CODE") ? "teacher"
               : code && code === P.getProperty("STUDENT_CODE") ? "student" : "";
    if (!role) throw new Error("通行碼錯誤");
    if (p.action === "auth") return { ok: true, data: { role: role } };
    const isAdmin = p.pin !== undefined && String(p.pin) === (P.getProperty("ADMIN_PIN") || "0000");
    if (p.action === "checkPin") { if (!isAdmin) throw new Error("管理密碼錯誤"); return { ok: true, data: true }; }
    if (p.action === "setCodes") {
      if (!isAdmin) throw new Error("管理密碼錯誤");
      const t = p.teacher || P.getProperty("TEACHER_CODE"), s = p.student || P.getProperty("STUDENT_CODE");
      if (t === s) throw new Error("兩個通行碼不能相同");
      P.setProperty("TEACHER_CODE", t); P.setProperty("STUDENT_CODE", s);
      return { ok: true, data: loadAll(true) };
    }
    const d = loadAll(false);
    if (p.action !== "load") {
      p.at = p.at || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm");
      const R = coreApply(d, p, role, isAdmin);
      Object.keys(R.append).forEach(t => { if (R.append[t].length && R.save.indexOf(t) < 0) appendRows(t, R.append[t]); });
      R.save.forEach(t => writeTable(t, t === "classes" ? d.classes.map(c => ({ name: c })) : d[t]));
    }
    if (d.moves.length > MOVES_LIMIT) d.moves = d.moves.slice(-MOVES_LIMIT);
    return { ok: true, data: d };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- 試算表讀寫 ---------- */
function sheet(t) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const def = TABLES[t];
  let sh = ss.getSheetByName(def.sheet);
  if (!sh) {
    sh = ss.insertSheet(def.sheet);
    const head = Object.values(def.cols);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight("bold").setBackground("#123a7a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
  }
  return sh;
}
function readTable(t) {
  const def = TABLES[t], sh = sheet(t);
  const v = sh.getDataRange().getDisplayValues();
  const head = v[0], idx = {};
  Object.keys(def.cols).forEach(f => idx[f] = head.indexOf(def.cols[f]));
  return v.slice(1).filter(r => r.join("") !== "").map(r => {
    const o = {};
    Object.keys(def.cols).forEach(f => {
      if (idx[f] < 0) return;
      const x = r[idx[f]];
      o[f] = NUMERIC[f] ? (x === "" ? 0 : Number(String(x).replace(/,/g, "")) || 0) : x;
    });
    if ("active" in def.cols) o.active = String(o.active).toUpperCase() !== "FALSE";
    return o;
  });
}
function rowsToValues_(t, rows) {
  const fields = Object.keys(TABLES[t].cols);
  return rows.map(o => fields.map(f => {
    const x = o[f];
    if (f === "active") return !(x === false || String(x).toUpperCase() === "FALSE");
    if (NUMERIC[f]) return x === "" || x === undefined || x === null ? 0 : Number(x);
    return x === undefined || x === null ? "" : String(x);
  }));
}
function formatCols_(t, sh, row, n) {
  const fields = Object.keys(TABLES[t].cols);
  fields.forEach((f, i) => {
    if (f === "active") sh.getRange(row, i + 1, n, 1).insertCheckboxes();
    else sh.getRange(row, i + 1, n, 1).setNumberFormat(NUMERIC[f] ? "0" : "@");
  });
}
function writeTable(t, rows) {
  const def = TABLES[t], sh = sheet(t), fields = Object.keys(def.cols);
  const head = Object.values(def.cols);
  sh.getRange(1, 1, 1, head.length).setValues([head]);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, Math.max(sh.getLastColumn(), fields.length)).clearContent();
  if (!rows.length) return;
  formatCols_(t, sh, 2, rows.length);
  sh.getRange(2, 1, rows.length, fields.length).setValues(rowsToValues_(t, rows));
}
function appendRows(t, rows) {
  const sh = sheet(t), n = Object.keys(TABLES[t].cols).length, start = sh.getLastRow() + 1;
  formatCols_(t, sh, start, rows.length);
  sh.getRange(start, 1, rows.length, n).setValues(rowsToValues_(t, rows));
}
function loadAll(trim) {
  const d = {};
  Object.keys(TABLES).forEach(t => d[t] = readTable(t));
  d.classes = d.classes.map(c => c.name);
  if (trim && d.moves.length > MOVES_LIMIT) d.moves = d.moves.slice(-MOVES_LIMIT);
  return d;
}
function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- 第一次使用：執行 setup（只會寫入空白的工作表，不會覆蓋已有資料） ---------- */
function setup() {
  const SEED = {"items":[{"id":"M13","type":"耗材","group":"實習材料","kind":"扁鐵","name":"扁鐵","spec":"75 x 75 x 9","unit":"塊","stock":786,"safety":300,"loc":"材料室","shelf":"2-2 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M21","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"25 x 25 x 50","unit":"塊","stock":0,"safety":3,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M22","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"25 x 25 x 75","unit":"塊","stock":693,"safety":190,"loc":"材料室","shelf":"1-3 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M24","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"38 x 38 x 60","unit":"塊","stock":697,"safety":21,"loc":"材料室","shelf":"2-3 第4層、2-4 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M25","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"38 x 38 x 75","unit":"塊","stock":175,"safety":0,"loc":"材料室","shelf":"2-4 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M26","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"45 x 45 x 25","unit":"塊","stock":324,"safety":16,"loc":"材料室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M27","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"50 x 50 x 25","unit":"塊","stock":487,"safety":60,"loc":"材料室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M31","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø25 x 75","unit":"塊","stock":387,"safety":1050,"loc":"材料室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M32","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø25 x 80","unit":"塊","stock":234,"safety":70,"loc":"材料室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M33","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø32 x 150","unit":"塊","stock":144,"safety":37,"loc":"材料室","shelf":"1-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M34","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø35 x 150","unit":"塊","stock":0,"safety":10,"loc":"材料室","shelf":"1-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M35","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø36 x 150","unit":"塊","stock":3,"safety":7,"loc":"材料室","shelf":"1-4 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M36","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø38 x 150","unit":"塊","stock":445,"safety":33,"loc":"材料室","shelf":"2-3 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M37","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø45 x 150","unit":"塊","stock":350,"safety":220,"loc":"材料室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M39","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø50 x 100","unit":"塊","stock":177,"safety":5,"loc":"材料室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M310","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø50 x 150","unit":"塊","stock":278,"safety":19,"loc":"材料室","shelf":"2-5 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M311","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø65 x 95","unit":"塊","stock":241,"safety":42,"loc":"材料室","shelf":"2-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M312","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø70 x 90","unit":"塊","stock":8,"safety":0,"loc":"材料室","shelf":"1-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M313","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø75 x 150","unit":"塊","stock":0,"safety":3,"loc":"材料室","shelf":"1-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M41","type":"耗材","group":"實習材料","kind":"代木","name":"代木","spec":"100 x 100 x 30","unit":"塊","stock":128,"safety":30,"loc":"材料室","shelf":"2-5 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M42","type":"耗材","group":"實習材料","kind":"代木","name":"代木","spec":"100 x 100 x 50","unit":"塊","stock":44,"safety":3,"loc":"材料室","shelf":"2-5 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M51","type":"耗材","group":"實習材料","kind":"鋁塊","name":"鋁塊","spec":"60 x 60 x 40","unit":"塊","stock":236,"safety":8,"loc":"材料室","shelf":"1-3 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M61","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"60 x 60 x 25","unit":"塊","stock":618,"safety":11,"loc":"材料室","shelf":"1-3 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M62","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"60 x 60 x 30","unit":"塊","stock":240,"safety":3,"loc":"材料室","shelf":"1-3 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M63","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 40 x 30","unit":"塊","stock":87,"safety":1,"loc":"材料室","shelf":"1-3 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M64","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"120 x 40 x 26","unit":"塊","stock":109,"safety":3,"loc":"材料室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M65","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"124 x 64 x 12","unit":"塊","stock":247,"safety":0,"loc":"材料室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M67","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"150 x 80 x 40","unit":"塊","stock":0,"safety":1,"loc":"材料室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M68","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"150 x 100 x 40","unit":"塊","stock":31,"safety":1,"loc":"材料室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M71","type":"耗材","group":"實習材料","kind":"砂輪","name":"砂輪","spec":"白色","unit":"片","stock":10,"safety":0,"loc":"材料室","shelf":"1-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M72","type":"耗材","group":"實習材料","kind":"砂輪","name":"砂輪","spec":"綠色","unit":"片","stock":34,"safety":0,"loc":"材料室","shelf":"1-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M81","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"白色 A4","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"3-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M82","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"白色 A3","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"3-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M83","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"白色 B4","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"3-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M84","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"紅色 A4","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M85","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"紅色 A3","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M86","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"黃色 A4","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M87","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"黃色 A3","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M88","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"藍色 A4","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M89","type":"耗材","group":"實習材料","kind":"空白紙","name":"空白紙","spec":"藍色 A3","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M91","type":"耗材","group":"實習材料","kind":"擦拭布","name":"擦拭布","spec":"裁切","unit":"包","stock":173,"safety":1,"loc":"材料室","shelf":"1-4 第5層、2-5 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M92","type":"耗材","group":"實習材料","kind":"擦拭布","name":"擦拭布","spec":"圓筒","unit":"包","stock":0,"safety":0,"loc":"材料室","shelf":"1-3 第5層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M14","type":"耗材","group":"實習材料","kind":"扁鐵","name":"扁鐵","spec":"75 x 75 x 12","unit":"塊","stock":1420,"safety":890,"loc":"材料室","shelf":"2-2 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M23","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"32 x 32 x 50","unit":"塊","stock":397,"safety":35,"loc":"材料室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M28","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"50 x 50 x 70","unit":"塊","stock":400,"safety":22,"loc":"材料室","shelf":"1-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M38","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø50 x 75","unit":"塊","stock":498,"safety":49,"loc":"材料室","shelf":"2-5 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M66","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"150 x 62 x 12","unit":"塊","stock":52,"safety":0,"loc":"材料室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M69","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 60 x 8","unit":"塊","stock":50,"safety":0,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M610","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 100 x 10","unit":"塊","stock":32,"safety":7,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M611","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 100 x 15","unit":"塊","stock":88,"safety":2,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M612","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 130 x 10","unit":"塊","stock":48,"safety":1,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M613","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"150 x 40 x 40","unit":"塊","stock":0,"safety":1,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M52","type":"耗材","group":"實習材料","kind":"鋁塊","name":"鋁塊","spec":"70 x 70 x 40","unit":"塊","stock":273,"safety":20,"loc":"材料室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M73","type":"耗材","group":"實習材料","kind":"砂輪","name":"砂輪","spec":"褐色","unit":"片","stock":0,"safety":0,"loc":"材料室","shelf":"1-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M911","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5550碳粉匣(科辦)","spec":"黑色","unit":"支","stock":3,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M912","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5550碳粉匣(科辦)","spec":"藍色","unit":"支","stock":1,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M913","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5550碳粉匣(科辦)","spec":"黃色","unit":"支","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M914","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5550碳粉匣(科辦)","spec":"紅色","unit":"支","stock":1,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M915","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5225碳粉匣(電繪教室)","spec":"黑","unit":"支","stock":2,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M916","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5225碳粉匣(電繪教室)","spec":"藍","unit":"支","stock":3,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M917","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5225碳粉匣(電繪教室)","spec":"黃","unit":"支","stock":2,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M918","type":"耗材","group":"實習材料","kind":"碳粉匣","name":"CP5225碳粉匣(電繪教室)","spec":"紅","unit":"支","stock":1,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M53","type":"耗材","group":"實習材料","kind":"鋁塊","name":"鋁塊","spec":"150 x 150 x 50","unit":"塊","stock":27,"safety":1,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M29","type":"耗材","group":"實習材料","kind":"方鐵","name":"鐵塊","spec":"38 x 50 x 100","unit":"塊","stock":85,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M314","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø45 x 75","unit":"塊","stock":4,"safety":3,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M614","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"100 x 100 x 5","unit":"塊","stock":50,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M615","type":"耗材","group":"實習材料","kind":"壓克力","name":"壓克力","spec":"60 x 150 x 40","unit":"塊","stock":30,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M43","type":"耗材","group":"實習材料","kind":"代木","name":"代木","spec":"35 x 35 x 150","unit":"塊","stock":157,"safety":10,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M315","type":"耗材","group":"實習材料","kind":"圓光鐵","name":"圓光鐵","spec":"Ø38 x 110","unit":"塊","stock":662,"safety":44,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M210","type":"耗材","group":"實習材料","kind":"方鐵","name":"方鐵","spec":"32 x 32 x 110","unit":"塊","stock":267,"safety":39,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"M15","type":"耗材","group":"實習材料","kind":"扁鐵","name":"扁鐵","spec":"100 x 75 x 16","unit":"塊","stock":201,"safety":37,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T11-1","type":"器材","group":"實習工具","kind":"手工具類","name":"刀柄","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T11-2","type":"器材","group":"實習工具","kind":"手工具類","name":"方銼","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T11-3","type":"器材","group":"實習工具","kind":"手工具類","name":"平銼","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T11-4","type":"器材","group":"實習工具","kind":"手工具類","name":"圓銼","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T12-1","type":"器材","group":"實習工具","kind":"手工具類","name":"刮花刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T13-1","type":"器材","group":"實習工具","kind":"手工具類","name":"尖嘴鉗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T13-2","type":"器材","group":"實習工具","kind":"手工具類","name":"斜口鉗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T13-3","type":"器材","group":"實習工具","kind":"手工具類","name":"平口鉗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T13-4","type":"器材","group":"實習工具","kind":"手工具類","name":"鯉魚鉗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T13-5","type":"器材","group":"實習工具","kind":"手工具類","name":"萬能鉗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T14-1","type":"器材","group":"實習工具","kind":"手工具類","name":"手弓鋸","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T15-3","type":"器材","group":"實習工具","kind":"手工具類","name":"鐵鎚","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T15-2","type":"器材","group":"實習工具","kind":"手工具類","name":"銅鎚","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T15-1","type":"器材","group":"實習工具","kind":"手工具類","name":"榔頭柄","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T16-1","type":"器材","group":"實習工具","kind":"手工具類","name":"鑿子","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T17-1","type":"器材","group":"實習工具","kind":"手工具類","name":"套筒板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T17-2","type":"器材","group":"實習工具","kind":"手工具類","name":"開口板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T17-3","type":"器材","group":"實習工具","kind":"手工具類","name":"梅花板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T17-4","type":"器材","group":"實習工具","kind":"手工具類","name":"六角板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T17-5","type":"器材","group":"實習工具","kind":"手工具類","name":"活動板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T18-1","type":"器材","group":"實習工具","kind":"手工具類","name":"起子","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T19-1","type":"器材","group":"實習工具","kind":"手工具類","name":"中心沖","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T110-1","type":"器材","group":"實習工具","kind":"手工具類","name":"鉗工角規","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T21-1","type":"器材","group":"實習工具","kind":"鑽削類","name":"螺絲攻板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T21-3","type":"器材","group":"實習工具","kind":"鑽削類","name":"螺絲模板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T21-4","type":"器材","group":"實習工具","kind":"鑽削類","name":"鑽床用傘型板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T21-5","type":"器材","group":"實習工具","kind":"鑽削類","name":"C型板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T22-1","type":"器材","group":"實習工具","kind":"鑽削類","name":"鑽頭","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T23-1","type":"器材","group":"實習工具","kind":"鑽削類","name":"絞刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T24-1","type":"器材","group":"實習工具","kind":"鑽削類","name":"螺絲攻","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T25-1","type":"器材","group":"實習工具","kind":"鑽削類","name":"螺絲模","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T31-1","type":"器材","group":"實習工具","kind":"銑削類","name":"OZ套筒","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T32-1","type":"器材","group":"實習工具","kind":"銑削類","name":"捨棄式銑刀座","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T33-1","type":"器材","group":"實習工具","kind":"銑削類","name":"平行塊","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T41-1","type":"器材","group":"實習工具","kind":"車銷類","name":"一般車刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T42-1","type":"器材","group":"實習工具","kind":"車銷類","name":"外徑刀座","spec":"","unit":"組","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T42-2","type":"器材","group":"實習工具","kind":"車銷類","name":"切槽刀座","spec":"","unit":"組","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T42-3","type":"器材","group":"實習工具","kind":"車銷類","name":"螺紋刀座","spec":"","unit":"組","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T42-4","type":"器材","group":"實習工具","kind":"車銷類","name":"鳩尾刀座","spec":"","unit":"組","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T43-1","type":"器材","group":"實習工具","kind":"車銷類","name":"頂心","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T44-1","type":"器材","group":"實習工具","kind":"車銷類","name":"尾鑽","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T45-1","type":"器材","group":"實習工具","kind":"車銷類","name":"退柄銷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T46-1","type":"器材","group":"實習工具","kind":"車銷類","name":"壓花刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T51-1","type":"器材","group":"實習工具","kind":"量具類","name":"花崗岩平板","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T51-2","type":"器材","group":"實習工具","kind":"量具類","name":"劃線台","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T52-1","type":"器材","group":"實習工具","kind":"量具類","name":"一般高度規","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T52-2","type":"器材","group":"實習工具","kind":"量具類","name":"大型高度規","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"3-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T52-3","type":"器材","group":"實習工具","kind":"量具類","name":"液晶高度規","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"3-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T53-1","type":"器材","group":"實習工具","kind":"量具類","name":"水平尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T54-1","type":"器材","group":"實習工具","kind":"量具類","name":"角度尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"3-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T54-2","type":"器材","group":"實習工具","kind":"量具類","name":"萬能角度規","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"3-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T54-3","type":"器材","group":"實習工具","kind":"量具類","name":"鐵圓規","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T55-1","type":"器材","group":"實習工具","kind":"量具類","name":"一般卡尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"3-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T55-2","type":"器材","group":"實習工具","kind":"量具類","name":"一般卡尺(大尺寸)","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"3-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T55-3","type":"器材","group":"實習工具","kind":"量具類","name":"附錶卡尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T55-4","type":"器材","group":"實習工具","kind":"量具類","name":"液晶卡尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T55-5","type":"器材","group":"實習工具","kind":"量具類","name":"太陽能卡尺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"3-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-1","type":"器材","group":"實習工具","kind":"量具類","name":"內徑分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-2","type":"器材","group":"實習工具","kind":"量具類","name":"外徑分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-3","type":"器材","group":"實習工具","kind":"量具類","name":"萬能分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-4","type":"器材","group":"實習工具","kind":"量具類","name":"盤式分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-5","type":"器材","group":"實習工具","kind":"量具類","name":"深度分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"5-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T57-1","type":"器材","group":"實習工具","kind":"量具類","name":"大型量錶","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"4-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T57-2","type":"器材","group":"實習工具","kind":"量具類","name":"10mm量錶","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"4-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T21-2","type":"器材","group":"實習工具","kind":"鑽削類","name":"大型螺絲攻板手","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T58-1","type":"器材","group":"實習工具","kind":"量具類","name":"螺紋量具","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"5-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T58-2","type":"器材","group":"實習工具","kind":"量具類","name":"三點式內徑量具","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"5-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T61-1","type":"器材","group":"實習工具","kind":"夾具類","name":"鑽床虎鉗","spec":"","unit":"台","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T61-2","type":"器材","group":"實習工具","kind":"夾具類","name":"銑床虎鉗","spec":"","unit":"台","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T61-3","type":"器材","group":"實習工具","kind":"夾具類","name":"特殊精密手輪虎鉗","spec":"","unit":"台","stock":0,"safety":0,"loc":"工具室","shelf":"3-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T61-4","type":"器材","group":"實習工具","kind":"夾具類","name":"特殊虎鉗","spec":"","unit":"台","stock":0,"safety":0,"loc":"工具室","shelf":"3-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T62-1","type":"器材","group":"實習工具","kind":"夾具類","name":"C型夾","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T63-1","type":"器材","group":"實習工具","kind":"夾具類","name":"鉗口罩","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T64-1","type":"器材","group":"實習工具","kind":"夾具類","name":"車床尾鑽夾頭","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T71-1","type":"器材","group":"實習工具","kind":"刷子","name":"鋼刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T72-1","type":"器材","group":"實習工具","kind":"刷子","name":"銅刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T73-1","type":"耗材","group":"實習工具","kind":"刷子","name":"毛刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T74-1","type":"耗材","group":"實習工具","kind":"刷子","name":"油漆刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T75-1","type":"器材","group":"實習工具","kind":"刷子","name":"塑膠刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T76-1","type":"器材","group":"實習工具","kind":"刷子","name":"棕刷","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T81-1","type":"器材","group":"實習工具","kind":"油品","name":"漏斗","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T82-1","type":"器材","group":"實習工具","kind":"油品","name":"油壺","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T83-1","type":"耗材","group":"實習工具","kind":"油品","name":"牛油","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T84-1","type":"耗材","group":"實習工具","kind":"油品","name":"攻牙油","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T85-1","type":"耗材","group":"實習工具","kind":"油品","name":"去漬油","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T86-1","type":"耗材","group":"實習工具","kind":"油品","name":"防鏽油","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T87-1","type":"器材","group":"實習工具","kind":"油品","name":"吹塵器","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T88-1","type":"耗材","group":"實習工具","kind":"油品","name":"分模劑","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T89-1","type":"耗材","group":"實習工具","kind":"油品","name":"其他油品","spec":"","unit":"罐","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T91-1","type":"器材","group":"實習工具","kind":"其它","name":"噴槍","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T91-2","type":"器材","group":"實習工具","kind":"其它","name":"噴燈","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第4層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T91-3","type":"器材","group":"實習工具","kind":"其它","name":"焊槍","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T91-4","type":"器材","group":"實習工具","kind":"其它","name":"熱熔槍","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T92-1","type":"器材","group":"實習工具","kind":"其它","name":"空氣壓縮管","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T51-3","type":"器材","group":"實習工具","kind":"量具類","name":"V型枕","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"2-2 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T51-4","type":"器材","group":"實習工具","kind":"量具類","name":"特殊V型枕","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"3-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T93-1","type":"器材","group":"實習工具","kind":"其它","name":"砂輪修整器","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T94-1","type":"器材","group":"實習工具","kind":"其它","name":"鐵剪刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T95-1","type":"耗材","group":"實習工具","kind":"其它","name":"油石","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-1","type":"耗材","group":"實習工具","kind":"其它","name":"工場使用登記簿","spec":"","unit":"本","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-2","type":"耗材","group":"實習工具","kind":"其它","name":"實習日誌","spec":"","unit":"本","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-3","type":"耗材","group":"實習工具","kind":"其它","name":"維修紀錄表","spec":"","unit":"本","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T97-1","type":"耗材","group":"實習工具","kind":"其它","name":"帶鋸條","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T97-2","type":"耗材","group":"實習工具","kind":"其它","name":"手鋸條","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"4-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T98-1","type":"耗材","group":"實習工具","kind":"其它","name":"砂紙","spec":"","unit":"張","stock":0,"safety":0,"loc":"工具室","shelf":"4-1 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T99-1","type":"耗材","group":"實習工具","kind":"其它","name":"垃圾袋","spec":"","unit":"包","stock":0,"safety":0,"loc":"工具室","shelf":"1-3 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T99-2","type":"耗材","group":"實習工具","kind":"其它","name":"棉手套","spec":"","unit":"雙","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T99-3","type":"耗材","group":"實習工具","kind":"其它","name":"抹布","spec":"","unit":"條","stock":0,"safety":0,"loc":"工具室","shelf":"1-4 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T53-2","type":"器材","group":"實習工具","kind":"量具類","name":"水平儀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"1-2 第2層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T15-4","type":"器材","group":"實習工具","kind":"手工具類","name":"香檳錘","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T56-6","type":"器材","group":"實習工具","kind":"量具類","name":"特殊分釐卡","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"5-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-4","type":"耗材","group":"實習工具","kind":"其它","name":"落樣圖紙","spec":"","unit":"張","stock":0,"safety":0,"loc":"工具室","shelf":"2-3 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-5","type":"器材","group":"實習工具","kind":"其它","name":"手繪製圖用具","spec":"","unit":"本","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-6","type":"耗材","group":"實習工具","kind":"其它","name":"美工刀","spec":"","unit":"支","stock":0,"safety":0,"loc":"工具室","shelf":"2-4 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T96-7","type":"耗材","group":"實習工具","kind":"其它","name":"膠帶","spec":"","unit":"捲","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第3層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T57-3","type":"器材","group":"實習工具","kind":"量具類","name":"磁性座","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"1-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"T57-4","type":"器材","group":"實習工具","kind":"量具類","name":"特殊磁性座","spec":"","unit":"個","stock":0,"safety":0,"loc":"工具室","shelf":"4-1 第1層","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E01","type":"器材","group":"教學設備","kind":"教具","name":"游標卡尺(教具)","spec":"","unit":"支","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E02","type":"器材","group":"教學設備","kind":"教具","name":"分釐卡(教具)","spec":"","unit":"支","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E03","type":"器材","group":"教學設備","kind":"教具","name":"塊規","spec":"","unit":"組","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E04","type":"器材","group":"教學設備","kind":"教具","name":"手提電鑽","spec":"","unit":"台","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E05","type":"器材","group":"教學設備","kind":"教具","name":"切割機","spec":"","unit":"台","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E06","type":"器材","group":"教學設備","kind":"教具","name":"繪圖板","spec":"","unit":"片","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E07","type":"器材","group":"教學設備","kind":"教具","name":"筆記型電腦","spec":"","unit":"台","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E08","type":"器材","group":"教學設備","kind":"教具","name":"鍵盤","spec":"","unit":"個","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E09","type":"器材","group":"教學設備","kind":"教具","name":"無線麥克風","spec":"","unit":"支","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""},{"id":"E10","type":"器材","group":"教學設備","kind":"教具","name":"MasterCAM KEY","spec":"","unit":"個","stock":0,"safety":0,"loc":"","shelf":"","active":true,"orderQty":0,"orderAt":"","checkedAt":"","note":""}],"teachers":[{"name":"魏聰賢","dept":"機械科","shift":"日間","active":true},{"name":"張見賓","dept":"機械科","shift":"日間","active":true},{"name":"黃俊仁","dept":"機械科","shift":"日間","active":true},{"name":"倪永寬","dept":"機械科","shift":"日間","active":true},{"name":"陳孟漢","dept":"機械科","shift":"日間","active":true},{"name":"藍文祥","dept":"機械科","shift":"日間","active":true},{"name":"王俊傑","dept":"機械科","shift":"日間","active":true},{"name":"江各明","dept":"機械科","shift":"日間","active":true},{"name":"陳永正","dept":"機械科","shift":"日間","active":true},{"name":"徐芷緣","dept":"機械科","shift":"日間","active":true},{"name":"陳敬文","dept":"機械科","shift":"日間","active":true},{"name":"陳世斌","dept":"機械科","shift":"夜間","active":true},{"name":"彭賢義","dept":"機械科","shift":"夜間","active":true},{"name":"楊辰文","dept":"機械科","shift":"夜間","active":true},{"name":"花翊豪","dept":"配管科","shift":"日間","active":true},{"name":"柯岳利","dept":"機械科","shift":"日間","active":true},{"name":"吳坤霖","dept":"機械科","shift":"日間","active":true},{"name":"曾玟淵","dept":"機械科","shift":"夜間","active":true},{"name":"倪祥維","dept":"配管科","shift":"日間","active":true},{"name":"張祐菘","dept":"機械科","shift":"日間","active":true}],"classes":["機一1","機一2","機二1","機二2","機三1","機三2","配管科","機械科(進修部)","教職員","無人機足球社團"]};
  const done = [];
  const put = (t, rows) => {
    if (readTable(t).length) { done.push(TABLES[t].sheet + "：已有資料，略過"); return; }
    writeTable(t, rows); done.push(TABLES[t].sheet + "：已寫入 " + rows.length + " 筆");
  };
  put("items", SEED.items);
  put("teachers", SEED.teachers);
  put("classes", SEED.classes.map(c => ({ name: c })));
  sheet("moves"); sheet("loans");

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const h = ss.getSheetByName("說明") || ss.insertSheet("說明", 0);
  h.clear();
  const lines = [
    "機械科 物料管理系統｜資料後台",
    "・物料清單：品名、規格、單位、安全量、存放地點、架位、啟用 可直接在這裡改；網站重新整理即生效。",
    "・「類型」只有兩種：耗材（領用後不必歸還，扣庫存）、器材（借出後要歸還）。",
    "・「庫存量」請不要直接改：耗材用網站的「入庫」或「盤點」調整，才會留下異動紀錄。器材的庫存量＝本科擁有的總數。",
    "・庫存量 ≤ 安全量 時，網站「補貨」頁會列出來。安全量填 0 表示不提醒。",
    "・「啟用」取消勾選＝不出現在網站，但保留歷史紀錄（不要整列刪除）。",
    "・庫存異動：領用、入庫、盤點、損壞遺失，每次一列，由網站自動寫入，只看不改。",
    "・器材借還：每次借出一列；歸還時補上已歸還數量與歸還完成時間。",
    "・統計：資料 → 建立篩選器，或 插入 → 樞紐分析表（例如依班級、教師加總領用數量）。",
    "・管理密碼 ADMIN_PIN、教師通行碼 TEACHER_CODE、學生通行碼 STUDENT_CODE：擴充功能 → Apps Script → 專案設定 → 指令碼屬性。",
    "・檔案 → 版本記錄 可還原任何時間點的資料。"
  ];
  h.getRange(1, 1, lines.length, 1).setValues(lines.map(x => [x]));
  h.getRange(1, 1).setFontSize(14).setFontWeight("bold");
  h.setColumnWidth(1, 760);
  const s1 = ss.getSheetByName("工作表1") || ss.getSheetByName("Sheet1");
  if (s1 && ss.getSheets().length > 1 && s1.getLastRow() === 0) ss.deleteSheet(s1);

  const P = PropertiesService.getScriptProperties();
  if (!P.getProperty("ADMIN_PIN")) P.setProperty("ADMIN_PIN", "0000");
  if (!P.getProperty("TEACHER_CODE")) P.setProperty("TEACHER_CODE", "mech1234");
  if (!P.getProperty("STUDENT_CODE")) P.setProperty("STUDENT_CODE", "stu1234");
  Logger.log(done.join("\n"));
}
