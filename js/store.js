/* ===== 生长记录 growth-tracker · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步单分区：growth.data（成员 + 测量记录，整体读写）。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   member = { id, name(≤10字), gender:'male'|'female', birthDate:'YYYY-MM-DD', ts }
 *   record = { id, memberId, date:'YYYY-MM-DD', height(cm), weight(kg), ts }
 * 多端合并：members 与 records 各自按 id 并集（本地优先，XJSync.unionById）；
 *   并发删除可能被旧端"复活"（无墓碑，可接受）。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.GT = window.GT || {};
window.GT.version = '1.1.0';

(function () {
  'use strict';

  var SEC = 'growth.data';
  var KEY_DATA = 'gt_data_v1';
  var KEY_META = 'gt_meta_v1';

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }
  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId() {
    return 'g' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }
  // 'YYYY-MM-DD' 合法性校验
  function isDateStr(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var d = new Date(s + 'T00:00:00');
    return !isNaN(d.getTime());
  }

  /* ---------- 规范化 ---------- */
  function normMember(m) {
    m = m || {};
    return {
      id: String(m.id || ''),
      name: String(m.name || '').trim().slice(0, 10),
      gender: m.gender === 'female' ? 'female' : 'male',
      birthDate: isDateStr(m.birthDate) ? m.birthDate : '',
      ts: +m.ts || 0
    };
  }
  function normRecord(r) {
    r = r || {};
    var h = parseFloat(r.height), w = parseFloat(r.weight);
    return {
      id: String(r.id || ''),
      memberId: String(r.memberId || ''),
      date: isDateStr(r.date) ? r.date : '',
      height: isFinite(h) ? h : 0,
      weight: isFinite(w) ? w : 0,
      ts: +r.ts || 0
    };
  }
  function normData(d) {
    d = (d && typeof d === 'object') ? d : {};
    var members = (Array.isArray(d.members) ? d.members : []).map(normMember)
      .filter(function (r) { return r.id && r.name; });
    var records = (Array.isArray(d.records) ? d.records : []).map(normRecord)
      .filter(function (r) { return r.id && r.memberId && r.date && r.height > 0 && r.weight > 0; });
    return { members: members, records: records, ts: +d.ts || 0 };
  }

  /* ---------- 主体 ---------- */
  var store = {
    members: [],
    records: [],
    meta: emptyMeta(),
    onChange: null,
    onQuota: null,
    todayStr: todayStr,
    genVer: genVer,
    newId: newId
  };
  window.GT.store = store;

  function persist() {
    saveJSON(KEY_DATA, { members: store.members, records: store.records, ts: store.meta.ts });
    saveJSON(KEY_META, store.meta);
  }

  // 远端数据落地（seq 分区协议 write）
  store.adoptData = function (data, ts, ver) {
    var d = normData(data);
    store.members = d.members;
    store.records = d.records;
    store.meta = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persist();
    if (store.onChange) store.onChange();
  };

  store.load = function () {
    var raw = normData(loadJSON(KEY_DATA, {}));
    store.members = raw.members;
    store.records = raw.records;
    var m = loadJSON(KEY_META, null);
    store.meta = (m && typeof m.ts === 'number') ? m : emptyMeta();
    if (store.meta.dirty === undefined) store.meta.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.meta.ver) {
      store.meta = { ver: genVer(), ts: Date.now(), dirty: !!(store.members.length || store.records.length) };
      saveJSON(KEY_META, store.meta);
    }
  };

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump() {
    store.meta = { ver: genVer(), ts: Date.now(), dirty: true };
    persist();
    if (window.XJSync) window.XJSync.markDirty(SEC);
    if (store.onChange) store.onChange(); // 本地写操作即时刷新 UI
  }

  /* ---------- 冲突合并 ---------- */
  // growth.data 分区合并：members 与 records 各自按 id 并集（本地字段优先，远端新增追加末尾）
  function mergeData(remote) {
    var R = normData(remote);
    var outMembers, outRecords;
    if (window.XJSync) {
      outMembers = window.XJSync.unionById(store.members, R.members);
      outRecords = window.XJSync.unionById(store.records, R.records);
    } else {
      function union(L, Rr) {
        var seen = {}, arr = L.slice();
        L.forEach(function (x) { seen[x.id] = 1; });
        Rr.forEach(function (x) { if (!seen[x.id]) { arr.push(x); seen[x.id] = 1; } });
        return arr;
      }
      outMembers = union(store.members, R.members);
      outRecords = union(store.records, R.records);
    }
    return { members: outMembers, records: outRecords, ts: Date.now() };
  }

  /* ---------- 成员 CRUD ---------- */
  store.member = function (id) {
    for (var i = 0; i < store.members.length; i++) if (store.members[i].id === id) return store.members[i];
    return null;
  };
  store.memberAdd = function (data) {
    var m = normMember({
      id: newId(), name: data.name, gender: data.gender,
      birthDate: data.birthDate, ts: Date.now()
    });
    if (!m.name) return null;
    store.members.push(m);
    bump();
    return m.id;
  };
  store.memberUpdate = function (id, patch) {
    var m = store.member(id);
    if (!m) return;
    if (patch.name !== undefined) m.name = normMember({ name: patch.name }).name;
    if (patch.gender !== undefined) m.gender = patch.gender === 'female' ? 'female' : 'male';
    if (patch.birthDate !== undefined && isDateStr(patch.birthDate)) m.birthDate = patch.birthDate;
    bump();
  };
  // 删除成员并级联删除其全部测量记录
  store.memberRemove = function (id) {
    store.members = store.members.filter(function (m) { return m.id !== id; });
    store.records = store.records.filter(function (r) { return r.memberId !== id; });
    bump();
  };

  /* ---------- 记录 CRUD ---------- */
  store.recordsOf = function (memberId) {
    var out = store.records.filter(function (r) { return r.memberId === memberId; });
    out.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : b.ts - a.ts); });
    return out; // 时间倒序
  };
  store.recordAdd = function (memberId, date, height, weight) {
    var m = store.member(memberId);
    if (!m) return null;
    var r = normRecord({
      id: newId(), memberId: memberId, date: date,
      height: parseFloat(height), weight: parseFloat(weight), ts: Date.now()
    });
    if (!r.date || r.height <= 0 || r.weight <= 0) return null;
    store.records.push(r);
    bump();
    return r.id;
  };
  store.recordRemove = function (id) {
    store.records = store.records.filter(function (r) { return r.id !== id; });
    bump();
  };

  /* ---------- 统计 ---------- */
  store.stats = function () {
    return { members: store.members.length, records: store.records.length };
  };

  /* ---------- 备份 ---------- */
  store.exportJSON = function () {
    return {
      app: 'mini-family',
      module: 'growth-tracker',
      version: window.GT.version,
      exportedAt: new Date().toISOString(),
      members: store.members,
      records: store.records
    };
  };
  // 导入按 id 并集合并（同 id 本地优先），不覆盖现有数据
  store.importJSON = function (obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (!Array.isArray(obj.members) && !Array.isArray(obj.records)) return false;
    store.members = mergeData({ members: obj.members, records: [] }).members;
    store.records = mergeData({ members: [], records: obj.records }).records;
    bump();
    return true;
  };
  store.clearAll = function () {
    store.members = [];
    store.records = [];
    bump();
  };

  /* ---------- 同步接入 ---------- */
  if (window.XJSync) {
    window.XJSync.register(SEC, {
      read: function () {
        return {
          ver: store.meta.ver, ts: store.meta.ts,
          data: { members: store.members, records: store.records, ts: store.meta.ts }
        };
      },
      write: function (data, ts, ver) { store.adoptData(data, ts, ver); },
      isDirty: function () { return store.meta.dirty === true; },
      setDirty: function (v) {
        store.meta.dirty = !!v;
        saveJSON(KEY_META, store.meta);
      },
      isEmpty: function (d) {
        d = normData(d);
        return d.members.length === 0 && d.records.length === 0;
      },
      merge: function (remote) { return mergeData(remote); }
    });
  }

  store.load();
})();
