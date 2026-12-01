// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-skills —— 技能层（每个技能只回答一个问题，无状态）
// ============================================================
//  依赖 window.BM（bm-engine.js 必须先加载）
//  每个技能都是 (st) => { dir, bomb } 或 null
//  bot 只负责按优先级排列这些技能。
// ============================================================

(function () {
  function BM() { return window.BM; }

  // ---- 技能 1：保命。在爆区里就跑，最高优先级 ----
  function skillFlee(st) {
    var B = BM();
    if (!B.myDanger(st)) return null;
    var d = B.fleeDir(st);
    if (d) return { dir: d };
    // 逃不掉就站着（别乱动，乱动只会死得更快）
    return null;
  }

  // ---- 技能 2：等雷。场上已有雷时不要添乱 ----
  function skillWaitBomb(st) {
    var B = BM();
    if (!(st.bombs && st.bombs.length)) return null;
    var safe = B.safeSteps(st);
    if (safe.length) return { dir: safe[0] };
    return null;
  }

  // ---- 技能 3：炸砖。脚下四邻有砖就炸，并给出撤退方向 ----
  function skillBreakHere(st) {
    var B = BM();
    if (st.bombs && st.bombs.length) return null;
    var n = B.bricksAt(st, st.col, st.row);
    if (n === 0) return null;
    var esc = B.escapeDir(st, st.col, st.row);
    if (!esc) return null;         // 退不了就别炸（第四条原则）
    return { dir: esc, bomb: true };
  }

  // ---- 技能 4：去有砖的地方。挑一个「能炸开、能退开、离得近」的点 ----
  function skillGoToBrick(st) {
    var B = BM();
    if (st.bombs && st.bombs.length) return null;
    var bricks = B.findBricks(st);
    if (!bricks.length) return null;

    var best = null, bestScore = -1e9;
    for (var i = 0; i < bricks.length; i++) {
      var bc = bricks[i].col, br = bricks[i].row;
      for (var a = 0; a < 4; a++) {
        var d = B.DELTA[B.DIRS[a]];
        var tc = bc + d[0], tr = br + d[1];
        if (!B.stand(st, tc, tr)) continue;
        if (!B.escapeDir(st, tc, tr)) continue;   // 站那儿炸完能跑吗
        var len = B.pathLen(st, tc, tr);
        if (len === Infinity) continue;
        var score = -len * 10;
        if (score > bestScore) { bestScore = score; best = { col: tc, row: tr }; }
      }
    }
    if (!best) return null;
    if (best.col === st.col && best.row === st.row) return null;
    var dir = B.pathStep(st, best.col, best.row);
    if (dir) return { dir: dir };
    return null;
  }

  // ---- 技能 5：吃道具 ----
  function skillPickup(st) {
    var B = BM();
    if (st.bombs && st.bombs.length) return null;
    var ps = B.findPickups(st);
    if (!ps.length) return null;
    var best = null, bestLen = Infinity;
    for (var i = 0; i < ps.length; i++) {
      var len = B.pathLen(st, ps[i].col, ps[i].row);
      if (len < bestLen) { bestLen = len; best = ps[i]; }
    }
    if (!best) return null;
    var dir = B.pathStep(st, best.col, best.row);
    if (dir) return { dir: dir };
    return null;
  }

  // ---- 技能 6：去门口 ----
  function skillDoor(st) {
    var B = BM();
    if (!st.door) return null;
    if (st.bombs && st.bombs.length) return null;
    var dir = B.pathStep(st, st.door.col, st.door.row);
    if (dir) return { dir: dir };
    return null;
  }

  // ---- 技能 7：兜底，往安全方向挪 ----
  function skillWander(st) {
    var B = BM();
    var safe = B.safeSteps(st);
    if (!safe.length) return null;
    // 优先走「周围开阔」的方向，少钻死胡同
    var best = safe[0], bestOpen = -1;
    for (var i = 0; i < safe.length; i++) {
      var d = B.DELTA[safe[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      var open = 0;
      for (var j = 0; j < 4; j++) {
        var dj = B.DELTA[B.DIRS[j]];
        if (B.stand(st, nc + dj[0], nr + dj[1])) open++;
      }
      if (open > bestOpen) { bestOpen = open; best = safe[i]; }
    }
    return { dir: best };
  }

  window.SKILLS = {
    flee: skillFlee,
    waitBomb: skillWaitBomb,
    breakHere: skillBreakHere,
    goToBrick: skillGoToBrick,
    pickup: skillPickup,
    door: skillDoor,
    wander: skillWander
  };
})();
