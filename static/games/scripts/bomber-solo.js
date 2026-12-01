// bomber-solo —— 自包含单文件蜗牛脚本
// ============================================================
// 把 engine + skills + 编排三层内联进一个文件，用 bomber_snail_play 的
// act="runBot" name="bomber-solo.js" 单文件即可加载（不依赖 files 参数）。
//
// 三层结构照搬 scripts/ 下的成熟体系，只是从「三个文件 + window 全局中转」
// 压成「一个闭包」，消除加载顺序/时序的一切坑。
//
//   引擎（纯函数，无状态）  —— 爆区/寻路/逃生/扫描
//   技能（每个只做一件事）  —— flee/waitBomb/breakHere/goToBrick/pickup/door/wander
//   编排（只排优先级）      —— 顺序就是策略
//
// 蜗牛原则：脚本是手不是脑，决定由 AI 下；这里的「试错」靠每一局留痕。
// ============================================================

(function () {
  // ─────────── 引擎层（原 bm-engine.js，纯函数）───────────
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  // 火力：兼容两套字段名（fire / firepower），归一成一个数
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    if (typeof st.firepower === 'number' && st.firepower > 0) return st.firepower;
    if (typeof st.power === 'number' && st.power > 0) return st.power;
    return 1;
  }
  // 雷上限：兼容两套字段名（bombLimit / maxBombs）
  function maxBombs(st) {
    if (typeof st.bombLimit === 'number' && st.bombLimit > 0) return st.bombLimit;
    if (typeof st.maxBombs === 'number' && st.maxBombs > 0) return st.maxBombs;
    return 1;
  }

  function blast(st, c, r) {
    var p = fire(st);
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function danger(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blast(st, b.col, b.row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function inDanger(st, c, r) { return !!danger(st)[c + ',' + r]; }
  function myDanger(st) { return inDanger(st, st.col, st.row); }

  // 站在这格能炸到几块砖
  function bricksAt(st, c, r) {
    var n = 0, p = fire(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#') { n++; break; }
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return n;
  }

  // 从 (c,r) 放雷后，能不能撤到安全处；能返回第一步方向
  function escapeDir(st, c, r) {
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) {
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          if (stand(st, cc + DELTA[DIRS[i]][0], rr + DELTA[DIRS[i]][1])) exits++;
        }
        if (exits >= 1) return f;
      }
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function fleeDir(st) {
    var forbid = danger(st);
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  function pathStep(st, tc, tr, avoidDanger) {
    var forbid = (avoidDanger === false) ? {} : danger(st);
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key]) continue;
        if (!stand(st, nc, nr)) continue;
        if (forbid[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function pathLen(st, tc, tr) {
    var forbid = danger(st);
    if (st.col === tc && st.row === tr) return 0;
    var q = [[st.col, st.row, 0]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (cc === tc && rr === tr) return dd;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr) || forbid[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return Infinity;
  }

  function findBricks(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '#') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function findPickups(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function safeSteps(st) {
    var out = [], ds = danger(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (stand(st, nc, nr) && !ds[nc + ',' + nr]) out.push(DIRS[i]);
    }
    return out;
  }

  // ─────────── 技能层（原 bm-skills.js）───────────
  function skillFlee(st) {
    if (!myDanger(st)) return null;
    var d = fleeDir(st);
    return d ? { dir: d } : null;
  }
  function skillWaitBomb(st) {
    if (!(st.bombs && st.bombs.length)) return null;
    var safe = safeSteps(st);
    return safe.length ? { dir: safe[0] } : null;
  }
  function skillBreakHere(st) {
    if (st.bombs && st.bombs.length) return null;
    if (bricksAt(st, st.col, st.row) === 0) return null;
    var esc = escapeDir(st, st.col, st.row);
    if (!esc) return null;
    return { dir: esc, bomb: true };
  }
  function skillGoToBrick(st) {
    if (st.bombs && st.bombs.length) return null;
    var bricks = findBricks(st);
    if (!bricks.length) return null;
    var best = null, bestScore = -1e9;
    for (var i = 0; i < bricks.length; i++) {
      var bc = bricks[i].col, br = bricks[i].row;
      for (var a = 0; a < 4; a++) {
        var d = DELTA[DIRS[a]];
        var tc = bc + d[0], tr = br + d[1];
        if (!stand(st, tc, tr)) continue;
        if (!escapeDir(st, tc, tr)) continue;
        var len = pathLen(st, tc, tr);
        if (len === Infinity) continue;
        var score = -len * 10;
        if (score > bestScore) { bestScore = score; best = { col: tc, row: tr }; }
      }
    }
    if (!best) return null;
    if (best.col === st.col && best.row === st.row) return null;
    var dir = pathStep(st, best.col, best.row);
    return dir ? { dir: dir } : null;
  }
  function skillPickup(st) {
    if (st.bombs && st.bombs.length) return null;
    var ps = findPickups(st);
    if (!ps.length) return null;
    var best = null, bestLen = Infinity;
    for (var i = 0; i < ps.length; i++) {
      var len = pathLen(st, ps[i].col, ps[i].row);
      if (len < bestLen) { bestLen = len; best = ps[i]; }
    }
    if (!best) return null;
    var dir = pathStep(st, best.col, best.row);
    return dir ? { dir: dir } : null;
  }
  function skillDoor(st) {
    if (!st.door) return null;
    if (st.bombs && st.bombs.length) return null;
    var dir = pathStep(st, st.door.col, st.door.row);
    return dir ? { dir: dir } : null;
  }
  function skillWander(st) {
    var safe = safeSteps(st);
    if (!safe.length) return null;
    var best = safe[0], bestOpen = -1;
    for (var i = 0; i < safe.length; i++) {
      var d = DELTA[safe[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      var open = 0;
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(st, nc + dj[0], nr + dj[1])) open++;
      }
      if (open > bestOpen) { bestOpen = open; best = safe[i]; }
    }
    return { dir: best };
  }

  // ─────────── 编排层（原 bomber-main.js）───────────
  // stats 记「玩法进度」，不是无聊的调用次数 —— 这是蜗牛闭环比分的通道：
  //   fire      当前火力（来自 st，直接反映「吃道具变强」的程度）
  //   breakHere 脚下有砖、去炸的拍数（拆砖进度）
  //   pickup    吃道具的拍数（成长进度）
  //   bombs     放了几个雷
  var stats = { fire: 0, breakHere: 0, pickup: 0, bombs: 0, lastSkill: '' };

  var ORDER = [
    ['flee',      skillFlee],
    ['waitBomb',  skillWaitBomb],
    ['breakHere', skillBreakHere],
    ['pickup',    skillPickup],
    ['goToBrick', skillGoToBrick],
    ['wander',    skillWander]
  ];

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    // 每拍刷新火力（来自 st，反映吃道具变强）；没有就归 1
    stats.fire = (typeof st.fire === 'number' && st.fire > 0) ? st.fire : 1;

    for (var i = 0; i < ORDER.length; i++) {
      var name = ORDER[i][0];
      var fn = ORDER[i][1];
      var act = null;
      try { act = fn(st); } catch (e) { act = null; }
      if (act && act.dir) {
        stats.lastSkill = name;
        if (act.bomb) stats.bombs++;
        if (name === 'breakHere') stats.breakHere++;
        if (name === 'pickup') stats.pickup++;
        // 决策留痕：写给 state 末尾「决策: …」，同时动作上挂 plan 给 botLog
        act.plan = name;
        window.__bmDecision = '[' + name + '] ' + (PLAN_REASON[name] || '');
        window.__bmReason = '';   // 命中了就清掉上一拍的「无一技能」脏 reason
        return act;
      }
    }
    stats.lastSkill = 'none';
    window.__bmReason = '无一技能命中（位置 ' + st.col + ',' + st.row + '）';
    return null;
  };

  var PLAN_REASON = {
    'flee': '人在爆炸范围，先跑',
    'waitBomb': '场上已有雷，别添乱',
    'breakHere': '脚下能炸到砖，贴砖放雷后撤',
    'pickup': '捡道具滚雪球',
    'goToBrick': '朝最近的砖走，为放雷做准备',
    'wander': '没明确目标，走安全路',
  };

  window.__bomberStats = function () { return stats; };
})();
