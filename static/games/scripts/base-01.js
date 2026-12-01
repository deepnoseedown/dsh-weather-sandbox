// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  实验 01：只给两个碱基，能活吗
// ============================================================
//  假设：动作层只需要 MOVE(dir) 和 BOMB 两个。
//  这一版不做任何决策，只验证：
//    a) 这两个动作能不能驱动
//    b) 加上"不能站爆区"这一条约束，能不能不死
//
//  策略故意极简：能炸就炸（身边有砖），否则往安全格走。
//  目的不是打好，是看这个底座站不站得住。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function walk(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }

  // 火力：读不到就按 1
  function fire(st) {
    var v = st.fire;
    if (typeof v === 'number' && v > 0) return v;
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
      var m = blast(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }

  // ============ 只有两个动作 ============
  function MOVE(dir) { return { dir: dir }; }
  function BOMB(dir) { return { dir: dir, bomb: true }; }

  // ============ 约束 1：这格能不能站 ============
  function okStand(st, c, r) {
    if (!walk(st, c, r)) return false;
    var ds = danger(st);
    if (ds[c + ',' + r]) return false;
    return true;
  }

  // ============ 约束 2：炸完能不能走掉 ============
  //  必须真的离开爆区（不是"终点安全"，是"每一步都安全"）
  function canEscape(st) {
    var ds = danger(st);
    var mine = blast(st, st.col, st.row);
    for (var k in mine) ds[k] = 1;

    // 一步就能出去？
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (walk(st, nc, nr) && !ds[nc + ',' + nr]) return DIRS[i];
    }
    // 两步？（雷 3 秒，一格 533ms，两步来得及）
    for (var j = 0; j < 4; j++) {
      var d2 = DELTA[DIRS[j]];
      var c1 = st.col + d2[0], r1 = st.row + d2[1];
      if (!walk(st, c1, r1)) continue;
      for (var m = 0; m < 4; m++) {
        var d3 = DELTA[DIRS[m]];
        var c2 = c1 + d3[0], r2 = r1 + d3[1];
        if (!walk(st, c2, r2)) continue;
        if (!ds[c2 + ',' + r2]) return DIRS[j];
      }
    }
    return null;
  }

  // ============ 约束 3：身边有砖吗 ============
  function brickNear(st) {
    var p = fire(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, st.col + d[0] * k, st.row + d[1] * k);
        if (ch === '#') return true;
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return false;
  }

  var bombCd = 0;

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    // 我在爆区里 → 立刻走
    var ds = danger(st);
    if (ds[st.col + ',' + st.row]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (okStand(st, nc, nr)) return MOVE(DIRS[i]);
      }
      // 没安全格也得动
      for (var j = 0; j < 4; j++) {
        var d2 = DELTA[DIRS[j]];
        if (walk(st, st.col + d2[0], st.row + d2[1])) return MOVE(DIRS[j]);
      }
    }

    // 场上还有雷 → 只走，不炸
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        if (okStand(st, st.col + da[0], st.row + da[1])) return MOVE(DIRS[a]);
      }
      return null;
    }

    // 身边有砖 + 炸得掉 → 炸
    if (bombCd === 0 && brickNear(st)) {
      var esc = canEscape(st);
      if (esc) { bombCd = 5; return BOMB(esc); }
    }

    // 否则走
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      if (okStand(st, st.col + dz[0], st.row + dz[1])) return MOVE(DIRS[z]);
    }
    return null;
  };
})();
