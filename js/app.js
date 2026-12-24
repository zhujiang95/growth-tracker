/* ===== 生长记录 growth-tracker · 页面交互 =====
 * 三个标签页：成员（成员卡片+测量记录视图）/ 曲线（SVG 折线图+WHO 参考线）/ 我的（同步与备份）。
 * 成员卡片点击进入该成员记录视图（页面内切换，不独立 tab）。
 * 曲线：身高/体重切换；儿童（<18 岁）身高图叠加 WHO 0-6 岁简化参考线（线性插值）。
 */
(function () {
  'use strict';

  var VERSION = window.GT.version;
  var S = window.GT.store;

  var state = {
    tab: 'members',        // members | chart | me
    memberView: null,      // 记录视图的成员 id（null=成员列表）
    chartMemberId: null,   // 曲线页当前成员
    metric: 'height'       // height | weight
  };

  /* ---------- WHO 0-6 岁身高百分位（简化版，月龄关键点，线性插值） ---------- */
  // 月龄锚点：0/6/12/24/36/48/60/72
  var WHO_AGE = [0, 6, 12, 24, 36, 48, 60, 72];
  var WHO_HEIGHT = {
    male: {
      p3:  [46.9, 63.3, 71.0, 81.7, 89.3, 95.4, 100.7, 106.1],
      p50: [50.0, 67.8, 76.2, 88.5, 96.8, 104.1, 110.2, 117.7],
      p97: [53.2, 71.9, 80.7, 95.6, 104.1, 113.7, 119.1, 128.7]
    },
    female: {
      p3:  [45.7, 62.0, 69.7, 80.0, 88.4, 95.6, 99.9, 105.9],
      p50: [49.1, 66.2, 74.7, 87.2, 95.6, 103.3, 109.4, 117.2],
      p97: [52.9, 70.3, 79.2, 94.1, 102.7, 111.3, 118.7, 128.2]
    }
  };
  // WHO 0-6 岁体重百分位（简化版，锚点/插值同身高，单位 kg；取整到 0.1 量级的常用值）
  var WHO_WEIGHT = {
    male: {
      p3:  [2.5, 6.4, 7.8, 9.7, 11.3, 12.7, 14.1, 15.5],
      p50: [3.3, 7.9, 9.6, 12.2, 14.3, 16.3, 18.3, 20.7],
      p97: [4.4, 9.8, 12.0, 15.3, 18.3, 21.2, 23.4, 25.4]
    },
    female: {
      p3:  [2.4, 5.7, 7.0, 9.0, 10.8, 12.2, 13.5, 14.6],
      p50: [3.2, 7.3, 8.9, 11.5, 13.9, 16.1, 18.2, 20.2],
      p97: [4.2, 9.3, 11.2, 14.8, 18.1, 21.5, 24.9, 28.4]
    }
  };
  // 月龄 m（0~72）→ 表值线性插值；超出锚点范围返回 null
  function whoRef(tables, gender, p, m) {
    var tbl = tables[gender === 'female' ? 'female' : 'male'][p];
    if (!tbl || m < WHO_AGE[0] || m > WHO_AGE[WHO_AGE.length - 1]) return null;
    for (var i = 0; i < WHO_AGE.length - 1; i++) {
      var a = WHO_AGE[i], b = WHO_AGE[i + 1];
      if (m >= a && m <= b) {
        var t = (m - a) / (b - a);
        return tbl[i] + (tbl[i + 1] - tbl[i]) * t;
      }
    }
    return null;
  }
  function whoHeight(gender, p, m) { return whoRef(WHO_HEIGHT, gender, p, m); }
  function whoWeight(gender, p, m) { return whoRef(WHO_WEIGHT, gender, p, m); }

  /* ---------- 工具 ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmt1(x) {
    var v = Math.round(x * 10) / 10;
    return String(v);
  }
  function parseYmd(s) {
    var p = s.split('-');
    return { y: +p[0], m: +p[1], d: +p[2] };
  }
  // 出生日期 → 月龄（按日界修正，负数钳 0）
  function monthsAt(birthDate, dateStr) {
    var b = parseYmd(birthDate), d = parseYmd(dateStr);
    var m = (d.y * 12 + d.m) - (b.y * 12 + b.m) - (d.d < b.d ? 1 : 0);
    return m < 0 ? 0 : m;
  }
  // 成员年龄信息（按今天）
  function ageInfo(m) {
    var today = S.todayStr();
    if (!m.birthDate) return { isChild: false, months: null, text: '生日未填' };
    var months = monthsAt(m.birthDate, today);
    var y = Math.floor(months / 12), r = months % 12;
    var text = y > 0 ? (r > 0 ? y + '岁' + r + '个月' : y + '岁') : (months + '个月');
    return { isChild: months < 12 * 18, months: months, text: text };
  }
  function genderLabel(m) { return m.gender === 'female' ? '女' : '男'; }
  function avatarFor(m) {
    var child = m.birthDate ? ageInfo(m).isChild : false;
    if (m.gender === 'female') return child ? '👧' : '👩';
    return child ? '👦' : '👨';
  }
  function bmiOf(rec) {
    if (!rec || !rec.height || !rec.weight) return null;
    return rec.weight / (rec.height / 100 * rec.height / 100);
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  /* ---------- 弹层 / 确认框 ---------- */
  function openSheet(html) {
    // 换新 sheetBody 节点：丢弃上一次弹层遗留的监听器
    var old = $('sheetBody');
    var fresh = old.cloneNode(false);
    fresh.innerHTML = html;
    old.parentNode.replaceChild(fresh, old);
    $('sheetMask').classList.add('show');
  }
  function closeSheet() {
    $('sheetMask').classList.remove('show');
    $('sheetBody').innerHTML = '';
  }
  var confirmCb = null;
  function confirmDo(title, msg, danger, cb) {
    $('modalTitle').textContent = title;
    $('modalMsg').textContent = msg;
    var ok = $('modalOk');
    ok.classList.toggle('danger', !!danger);
    confirmCb = cb;
    $('modalMask').classList.add('show');
  }
  function closeModal() {
    $('modalMask').classList.remove('show');
    confirmCb = null;
  }

  /* ---------- 渲染：成员列表 ---------- */
  function deltaHtml(cur, prev, unit) {
    if (!prev) return '';
    var d = Math.round((cur - prev) * 10) / 10;
    if (!d) return '';
    var up = d > 0;
    return '<span class="delta ' + (up ? 'up' : 'down') + '">' + (up ? '▲' : '▼') + Math.abs(d) + unit + '</span>';
  }
  function renderMembers() {
    var st = S.stats();
    var childN = S.members.filter(function (m) { return ageInfo(m).isChild; }).length;
    $('statMembers').textContent = st.members;
    $('statRecords').textContent = st.records;
    $('statChild').textContent = childN;

    var wrap = $('membersWrap');
    if (!S.members.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🌱</div>' +
        '还没有成员<br>点右下角「＋ 成员」开始记录</div>';
      return;
    }
    var html = '';
    S.members.forEach(function (m) {
      var recs = S.recordsOf(m.id); // 时间倒序
      var cur = recs[0], prev = recs[1];
      var ai = ageInfo(m);
      var hHtml = cur ? fmt1(cur.height) + '<span>cm</span>' + deltaHtml(cur.height, prev && prev.height, 'cm')
        : '<span class="mc-empty-val">暂无</span>';
      var wHtml = cur ? fmt1(cur.weight) + '<span>kg</span>' + deltaHtml(cur.weight, prev && prev.weight, 'kg')
        : '<span class="mc-empty-val">暂无</span>';
      var bmi = bmiOf(cur);
      html += '<div class="member-card" data-mid="' + m.id + '">' +
        '<div class="mc-top">' +
        '<span class="mc-avatar">' + avatarFor(m) + '</span>' +
        '<span class="mc-main"><b>' + esc(m.name) + '</b><span>' +
        genderLabel(m) + ' · ' + ai.text + (cur ? ' · 最近测量 ' + esc(cur.date) : '') + '</span></span>' +
        '<button class="mc-more" data-act="more">⋯</button></div>' +
        '<div class="mc-stats">' +
        '<div class="mc-stat"><b>' + hHtml + '</b><span>身高</span></div>' +
        '<div class="mc-stat"><b>' + wHtml + '</b><span>体重</span></div></div>' +
        (bmi ? '<div class="mc-bmi">BMI <b>' + fmt1(bmi) + '</b></div>' : '') +
        '</div>';
    });
    wrap.innerHTML = html;
  }

  /* ---------- 渲染：成员记录视图 ---------- */
  function renderMemberView() {
    var m = S.member(state.memberView);
    if (!m) { state.memberView = null; state.tab = 'members'; return; }
    $('mAvatar').textContent = avatarFor(m);
    $('mTitle').textContent = m.name;
    var ai = ageInfo(m);
    var recs = S.recordsOf(m.id);
    var cur = recs[0];
    var sub = genderLabel(m) + ' · ' + ai.text + (cur ? ' · 最近 ' + esc(cur.date) : '');
    if (cur) {
      var bmi = bmiOf(cur);
      if (bmi) sub += ' · BMI ' + fmt1(bmi);
    }
    $('mSub').textContent = sub;

    var wrap = $('recWrap');
    if (!recs.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">📏</div>' +
        '还没有测量记录<br>点右下角「＋ 记录」添加一条</div>';
      return;
    }
    var html = '<div class="chart-hint">共 ' + recs.length + ' 条记录，按时间倒序</div>';
    recs.forEach(function (r) {
      html += '<div class="rec-row" data-rid="' + r.id + '">' +
        '<span class="rec-date">' + esc(r.date) + '</span>' +
        '<span class="rec-vals">' +
        '<span class="rec-v">' + fmt1(r.height) + '<span>cm</span></span>' +
        '<span class="rec-v">' + fmt1(r.weight) + '<span>kg</span></span></span>' +
        '<button class="rec-del" data-act="delRec">✕</button></div>';
    });
    wrap.innerHTML = html;
  }

  /* ---------- 成员 sheet ---------- */
  function genderChips(sel) {
    return '<div class="gender-chips">' +
      '<button type="button" data-g="male" class="gchip' + (sel !== 'female' ? ' on' : '') + '">👦 男孩</button>' +
      '<button type="button" data-g="female" class="gchip' + (sel === 'female' ? ' on' : '') + '">👧 女孩</button>' +
      '</div>';
  }
  function sheetNewMember() {
    openSheet(
      '<div class="f-title">添加成员</div>' +
      '<div class="f-sub">先记录家庭成员，再按成员记录身高体重</div>' +
      '<div class="f-field"><label>称呼（≤10 字）</label><input id="fName" class="f-input" maxlength="10" placeholder="如：小明 / 爸爸"></div>' +
      '<div class="f-field"><label>性别</label>' + genderChips('male') + '</div>' +
      '<div class="f-field"><label>出生日期</label><input id="fBirth" class="f-input" type="date" value="' + S.todayStr() + '"></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = 'male';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-g]');
      if (!b) return;
      picked = b.dataset.g;
      $('sheetBody').querySelectorAll('[data-g]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fName').focus();
    $('fSave').addEventListener('click', function () {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入称呼'); return; }
      var birth = $('fBirth').value;
      if (!birth) { toast('请选择出生日期'); return; }
      S.memberAdd({ name: name, gender: picked, birthDate: birth });
      closeSheet();
      toast('已添加「' + name + '」');
    });
  }
  function sheetEditMember(mid) {
    var m = S.member(mid);
    if (!m) return;
    var recs = S.recordsOf(m.id);
    openSheet(
      '<div class="f-title">编辑成员</div>' +
      '<div class="f-sub">' + esc(m.name) + ' · ' + recs.length + ' 条测量记录</div>' +
      '<div class="f-field"><label>称呼（≤10 字）</label><input id="fName" class="f-input" maxlength="10" value="' + esc(m.name) + '"></div>' +
      '<div class="f-field"><label>性别</label>' + genderChips(m.gender) + '</div>' +
      '<div class="f-field"><label>出生日期</label><input id="fBirth" class="f-input" type="date" value="' + esc(m.birthDate) + '"></div>' +
      '<div class="f-acts2"><button id="fDel" class="btn danger">删除成员</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    var picked = m.gender;
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-g]');
      if (!b) return;
      picked = b.dataset.g;
      $('sheetBody').querySelectorAll('[data-g]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fSave').addEventListener('click', function () {
      var name = $('fName').value.trim();
      if (!name) { toast('请输入称呼'); return; }
      var birth = $('fBirth').value;
      if (!birth) { toast('请选择出生日期'); return; }
      S.memberUpdate(mid, { name: name, gender: picked, birthDate: birth });
      closeSheet();
      toast('已保存');
    });
    $('fDel').addEventListener('click', function () {
      confirmDo('删除成员', '将删除「' + m.name + '」及其全部 ' + recs.length + ' 条测量记录，并同步到其他设备，确定？', true, function () {
        S.memberRemove(mid);
        closeSheet();
        toast('已删除');
      });
    });
    $('fName').focus();
  }

  /* ---------- 渲染：曲线页（纯手写 SVG） ---------- */
  var CH_W = 320, CH_H = 200;          // viewBox 尺寸
  var M_L = 34, M_R = 12, M_T = 16, M_B = 24; // 内边距（Y 轴刻度区/日期轴区）
  var PLOT_W = CH_W - M_L - M_R, PLOT_H = CH_H - M_T - M_B;

  // 好看的刻度步长（候选 1/2/5/10/20/25/50/100）
  function niceStep(raw) {
    var cands = [1, 2, 5, 10, 20, 25, 50, 100];
    for (var i = 0; i < cands.length; i++) if (cands[i] >= raw) return cands[i];
    return 100;
  }
  function svgText(x, y, s, anchor, size, color) {
    return '<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" font-size="' + (size || 8) +
      '" fill="' + (color || '#a49684') + '">' + esc(s) + '</text>';
  }
  function svgLine(x1, y1, x2, y2, color, w, dash) {
    return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 +
      '" stroke="' + color + '" stroke-width="' + (w || 1) + '"' +
      (dash ? ' stroke-dasharray="' + dash + '"' : '') + ' />';
  }

  function buildChart(member, metric) {
    var recs = S.recordsOf(member.id).slice().reverse(); // 时间正序
    if (!recs.length) {
      return '<div class="empty-tip" style="padding:40px 0"><div class="empty-art">📈</div>暂无测量记录，先去成员页添加</div>';
    }
    var ai = ageInfo(member);
    var isChild = ai.isChild; // 儿童 X 轴=月龄
    var gender = member.gender;

    // 数据点 → { x 原始值, v 指标值 }
    var pts = recs.map(function (r) {
      return {
        x: isChild ? monthsAt(member.birthDate, r.date) : new Date(r.date + 'T00:00:00').getTime(),
        v: metric === 'weight' ? r.weight : r.height,
        date: r.date
      };
    });

    // X 轴范围
    var xMin = 0, xMax;
    if (isChild) {
      xMax = WHO_AGE[WHO_AGE.length - 1]; // 72 个月
      for (var i = 0; i < pts.length; i++) if (pts[i].x > xMax) xMax = pts[i].x;
    } else {
      xMin = pts[0].x;
      xMax = pts[pts.length - 1].x;
      if (xMax === xMin) xMax = xMin + 86400000; // 单点兜底
    }
    function sx(v) { return M_L + (v - xMin) / (xMax - xMin) * PLOT_W; }

    // Y 轴范围：数据 + （儿童图）WHO P3/P97 全范围
    var whoFn = metric === 'weight' ? whoWeight : whoHeight; // 儿童参考线取值函数
    var yMin = Infinity, yMax = -Infinity;
    pts.forEach(function (p) {
      if (p.v < yMin) yMin = p.v;
      if (p.v > yMax) yMax = p.v;
    });
    if (isChild) {
      yMin = Math.min(yMin, whoFn(gender, 'p3', 0));
      yMax = Math.max(yMax, whoFn(gender, 'p97', WHO_AGE[WHO_AGE.length - 1]));
    }
    var padY = (yMax - yMin) * 0.06;
    if (padY <= 0) padY = Math.max(yMax * 0.05, 1); // 单点/平线兜底
    var step = niceStep((yMax - yMin + padY * 2) / 4);
    yMin = Math.floor((yMin - padY) / step) * step;
    yMax = Math.ceil((yMax + padY) / step) * step;
    function sy(v) { return M_T + (1 - (v - yMin) / (yMax - yMin)) * PLOT_H; }

    var svg = '<svg viewBox="0 0 ' + CH_W + ' ' + CH_H + '" xmlns="http://www.w3.org/2000/svg">';
    // Y 轴刻度与网格
    var yv;
    for (yv = yMin; yv <= yMax + 1e-9; yv += step) {
      var yy = sy(yv);
      svg += svgLine(M_L, yy, CH_W - M_R, yy, '#eee3cf', 1);
      svg += svgText(M_L - 4, yy + 2.6, fmt1(yv), 'end', 8);
    }
    svg += svgLine(M_L, M_T, M_L, CH_H - M_B, '#c9b892', 1);   // Y 轴
    svg += svgLine(M_L, CH_H - M_B, CH_W - M_R, CH_H - M_B, '#c9b892', 1); // X 轴

    // X 轴刻度
    if (isChild) {
      var xStep = xMax > 120 ? 24 : 12;
      for (var mv = 0; mv <= xMax; mv += xStep) {
        var xxp = sx(Math.min(mv, xMax));
        svg += svgLine(xxp, CH_H - M_B, xxp, CH_H - M_B + 3, '#c9b892', 1);
        svg += svgText(xxp, CH_H - M_B + 12, mv / 12 + '岁', 'middle', 8);
      }
    } else {
      var ticks = [pts[0].x, (pts[0].x + pts[pts.length - 1].x) / 2, pts[pts.length - 1].x];
      ticks.forEach(function (t) {
        var d = new Date(t);
        var lbl = (d.getMonth() + 1) + '/' + d.getDate();
        svg += svgLine(sx(t), CH_H - M_B, sx(t), CH_H - M_B + 3, '#c9b892', 1);
        svg += svgText(sx(t), CH_H - M_B + 12, lbl, 'middle', 8);
      });
    }

    // WHO 参考线（儿童，身高/体重通用）
    if (isChild) {
      [['p3', '#b9a68c'], ['p50', '#4a8c5c'], ['p97', '#b9a68c']].forEach(function (row) {
        var pName = row[0], color = row[1], seg = '';
        for (var m2 = 0; m2 <= Math.min(xMax, 72); m2 += 2) {
          var hv = whoFn(gender, pName, m2);
          if (hv == null) continue;
          seg += (seg ? ' ' : '') + sx(m2).toFixed(1) + ',' + sy(hv).toFixed(1);
        }
        svg += '<polyline points="' + seg + '" fill="none" stroke="' + color +
          '" stroke-width="1.2" stroke-dasharray="3,3" opacity="0.9" />';
      });
    }

    // 本人折线 + 数据点
    if (pts.length > 1) {
      var seg = '';
      pts.forEach(function (p) {
        seg += (seg ? ' ' : '') + sx(p.x).toFixed(1) + ',' + sy(p.v).toFixed(1);
      });
      svg += '<polyline points="' + seg + '" fill="none" stroke="#c97b3d" stroke-width="2" stroke-linejoin="round" />';
    }
    pts.forEach(function (p, idx) {
      svg += '<circle cx="' + sx(p.x).toFixed(1) + '" cy="' + sy(p.v).toFixed(1) +
        '" r="2.6" fill="#c97b3d" stroke="#fffdf7" stroke-width="1" />';
      // 首末值标注
      if (idx === 0 || idx === pts.length - 1) {
        var anchor = idx === 0 ? 'start' : 'end';
        var dx = idx === 0 ? 5 : -5;
        svg += svgText(sx(p.x) + dx, sy(p.v) - 5, fmt1(p.v), anchor, 8.5, '#a35f2a');
      }
    });
    svg += '</svg>';

    // 图例 + 指标单位
    var unit = metric === 'weight' ? 'kg' : 'cm';
    var legend = '<div class="chart-legend"><span><span class="lg-dot" style="background:#c97b3d"></span>' +
      esc(member.name) + '（' + (metric === 'weight' ? '体重' : '身高') + unit + '）</span>';
    if (isChild) {
      legend += '<span><span class="lg-line" style="border-color:#b9a68c"></span>P3</span>' +
        '<span><span class="lg-line" style="border-color:#4a8c5c"></span>P50</span>' +
        '<span><span class="lg-line" style="border-color:#b9a68c"></span>P97</span>';
    }
    legend += '</div>';

    return svg + legend;
  }

  function renderChart() {
    var wrap = $('chartWrap');
    var note = $('chartNote');
    var hint = $('chartHint');
    if (!S.members.length) {
      wrap.innerHTML = '<div class="empty-tip" style="padding:40px 0"><div class="empty-art">📈</div>先在成员页添加成员</div>';
      note.style.display = 'none';
      hint.innerHTML = '';
      return;
    }
    // 下拉选项（保持当前选择，缺省第一个成员）
    if (!S.member(state.chartMemberId)) {
      state.chartMemberId = S.members[0].id;
    }
    var sel = $('chartMember');
    var html = '';
    S.members.forEach(function (m) {
      html += '<option value="' + m.id + '"' + (m.id === state.chartMemberId ? ' selected' : '') + '>' +
        esc(m.name) + '</option>';
    });
    sel.innerHTML = html;

    var m = S.member(state.chartMemberId);
    var ai = ageInfo(m);
    var chartHtml = buildChart(m, state.metric);
    wrap.innerHTML = chartHtml;
    // 图下注：仅儿童图显示 WHO 说明
    var showNote = ai.isChild && S.recordsOf(m.id).length > 0;
    note.style.display = showNote ? '' : 'none';
    note.textContent = '参考：WHO 0-6 岁' + (state.metric === 'weight' ? '体重' : '身高') + '百分位（简化版）';

    // 图表说明（儿童显示月龄说明 / 大人显示 BMI）
    var recs = S.recordsOf(m.id);
    if (recs.length) {
      var cur = recs[0];
      if (ai.isChild) {
        hint.innerHTML = '<div class="chart-hint">' + esc(m.name) + '：' + ai.text + '，最新 ' +
          fmt1(cur.height) + 'cm / ' + fmt1(cur.weight) + 'kg（' + esc(cur.date) + '）。</div>';
      } else {
        var bmi = bmiOf(cur);
        hint.innerHTML = '<div class="chart-hint">' + esc(m.name) + '：最新 ' +
          fmt1(cur.height) + 'cm / ' + fmt1(cur.weight) + 'kg，BMI ' + (bmi ? fmt1(bmi) : '—') +
          '（成人不叠加 WHO 儿童参考线）。</div>';
      }
    } else {
      hint.innerHTML = '';
    }
  }

  /* ---------- 记录 sheet ---------- */
  function memberOptions(selId) {
    var html = '';
    S.members.forEach(function (m) {
      html += '<option value="' + m.id + '"' + (m.id === selId ? ' selected' : '') + '>' + esc(m.name) + '</option>';
    });
    return html;
  }
  function sheetAddRecord(presetMid) {
    if (!S.members.length) { sheetNewMember(); toast('先添加一个成员'); return; }
    var sel = S.member(presetMid) ? presetMid : S.members[0].id;
    openSheet(
      '<div class="f-title">添加测量记录</div>' +
      '<div class="f-sub">身高 cm / 体重 kg，填当次测量值</div>' +
      '<div class="f-field"><label>成员</label><select id="fMember" class="f-input">' + memberOptions(sel) + '</select></div>' +
      '<div class="f-field"><label>测量日期</label><input id="fDate" class="f-input" type="date" value="' + S.todayStr() + '"></div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label>身高（cm）</label><input id="fHeight" class="f-input" type="number" inputmode="decimal" step="0.1" min="0" placeholder="如 105.5"></div>' +
      '<div class="f-field"><label>体重（kg）</label><input id="fWeight" class="f-input" type="number" inputmode="decimal" step="0.1" min="0" placeholder="如 18.2"></div></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    $('fHeight').focus();
    $('fSave').addEventListener('click', function () {
      var mid = $('fMember').value;
      var date = $('fDate').value;
      var h = parseFloat($('fHeight').value);
      var w = parseFloat($('fWeight').value);
      if (!mid) { toast('请选择成员'); return; }
      if (!date) { toast('请选择测量日期'); return; }
      if (!(h > 0)) { toast('请输入有效身高'); return; }
      if (!(w > 0)) { toast('请输入有效体重'); return; }
      S.recordAdd(mid, date, h, w);
      closeSheet();
      toast('已添加记录');
    });
  }

  /* ---------- 渲染：我的 ---------- */
  function renderMe() {
    var server = window.XJ ? window.XJ.getServer() : '';
    var syncOn = window.XJSync && window.XJSync.state.on;
    $('meServer').textContent = server || '（本机模式）';
    $('meSyncState').textContent = syncOn ? '已连接，自动同步中' : '本地模式（未连接数据中心）';
    $('meVer').textContent = VERSION;
    $('dataVer').textContent = S.meta.ver || '';
  }

  function render() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tab === (state.tab === 'members' || state.tab === 'member' ? 'members' : state.tab));
    });
    document.querySelectorAll('.view').forEach(function (v) {
      var active = v.id === 'view-' + state.tab;
      v.classList.toggle('active', active);
    });
    var fab = $('fab');
    if (state.tab === 'members') { fab.style.display = ''; fab.textContent = '＋ 成员'; }
    else if (state.tab === 'member') { fab.style.display = ''; fab.textContent = '＋ 记录'; }
    else fab.style.display = 'none';
    if (state.tab === 'members') renderMembers();
    else if (state.tab === 'member') renderMemberView();
    else if (state.tab === 'chart') renderChart();
    else renderMe();
    $('dataVer').textContent = S.meta.ver || '';
  }

  /* ---------- 备份 ---------- */
  function exportBackup() {
    var name = 'growth-tracker_' + S.todayStr().replace(/-/g, '') + '_v' + VERSION + '.json';
    var json = JSON.stringify(S.exportJSON(), null, 2);
    if (window.AndroidBridge && window.AndroidBridge.saveBackup) {
      try {
        window.AndroidBridge.saveBackup(json, name);
        toast('已保存到 bak 目录：' + name);
        return;
      } catch (e) { /* 回退浏览器下载 */ }
    }
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('已下载备份文件');
  }

  function bindImport() {
    $('importInput').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var obj = null;
        try { obj = JSON.parse(reader.result); } catch (e) { /* 忽略 */ }
        if (!obj || (!Array.isArray(obj.members) && !Array.isArray(obj.records))) {
          toast('备份文件格式不对');
          return;
        }
        confirmDo('导入备份', '将按 id 并集合并到现有数据（不覆盖已有内容），确定？', false, function () {
          S.importJSON(obj);
          toast('导入完成');
        });
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.addEventListener('click', function () {
        var t = b.dataset.tab;
        state.tab = t;
        if (t === 'members') state.memberView = null; // 回列表
        render();
      });
    });

    $('fab').addEventListener('click', function () {
      if (state.tab === 'members') sheetNewMember();
      else if (state.tab === 'member') sheetAddRecord(state.memberView);
    });

    $('btnHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });

    // 成员列表：点卡片进记录视图，⋯ 编辑成员
    $('membersWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.member-card');
      if (!card) return;
      var mid = card.dataset.mid;
      if (e.target.closest('[data-act="more"]')) sheetEditMember(mid);
      else { state.memberView = mid; state.tab = 'member'; render(); }
    });

    // 记录视图：返回 / 编辑成员 / 删除单条记录
    $('btnBackMember').addEventListener('click', function () {
      state.memberView = null;
      state.tab = 'members';
      render();
    });
    $('mEditBtn').addEventListener('click', function () { sheetEditMember(state.memberView); });
    $('recWrap').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act="delRec"]');
      if (!btn) return;
      var row = btn.closest('.rec-row');
      var rid = row.dataset.rid;
      confirmDo('删除记录', '删除这条测量记录并同步到其他设备，确定？', true, function () {
        S.recordRemove(rid);
        toast('已删除');
      });
    });

    // 曲线页
    $('chartMember').addEventListener('change', function () {
      state.chartMemberId = this.value;
      renderChart();
    });
    $('metricChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-metric]');
      if (!b) return;
      state.metric = b.dataset.metric;
      $('metricChips').querySelectorAll('[data-metric]').forEach(function (x) {
        x.classList.toggle('on', x === b);
      });
      renderChart();
    });

    // 我的页
    $('opHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });
    $('opExport').addEventListener('click', exportBackup);
    $('opImport').addEventListener('click', function () { $('importInput').click(); });
    $('opClear').addEventListener('click', function () {
      confirmDo('清空数据', '将删除全部成员与测量记录并同步到其他设备，确定？', true, function () {
        S.clearAll();
        state.memberView = null;
        toast('已清空');
      });
    });

    bindImport();

    // 弹层关闭
    $('sheetMask').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      var cb = confirmCb;
      closeModal();
      if (cb) cb();
    });
  }

  function init() {
    bind();
    render();
    S.onChange = function () {
      // 当前记录视图成员被删除时自动退回列表
      if (state.memberView && !S.member(state.memberView)) {
        state.memberView = null;
        if (state.tab === 'member') state.tab = 'members';
      }
      render();
    };
    if (window.XJSync) {
      window.XJSync.onChange = function () { render(); };
      window.XJSync.init();
    }
    window.addEventListener('focus', render);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
