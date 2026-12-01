// ═══════════════════════════════════════════════════════════
// 策略 v5：正确读地图 + 技能状态机
// ═══════════════════════════════════════════════════════════
//
// 之前所有失败策略的共同问题：读 grid 的坐标换算错了。
//
// grid 是以「我」为中心的 9x9 字符图，中心是 (st.col, st.row)：
//   grid[0] 的第 0 个字符  = (col-4, row-4)
//   grid[4][4]            = (col, row) = 我
//
// 关键字义：
//   '*' 我   '.' 空地   '#' 砖   '+' 道具
//   'D' 门   b/o/E 敌人   X 炸弹   ' ' 越界
//
// ⚠ 两个致命坑：
//   1. ' ' 是越界，**不可通行**（之前当空地，导致一直往地图外撞）
//   2. 'D' 门没露出时其实是砖，**不可通行**（之前当通路，撞墙震荡）
//
// tick 必须 > 533ms（走一格的时间），否则每拍走不满一格。
// ═══════════════════════════════════════════════════════════

window.__bomberDecide = (function () {
  var R = 4;
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var G = {
    mode: 'idle',     // idle | walk | bomb
    target: null,     // 当前目标砖 {col,row}
    lastPos: '',
    stuck: 0,
    bombCooldown: 0,  // 刚放完雷的冷却拍数，期间不找砖
    lastBombAt: null, // 上次放雷的格子 'col,row'
    hist: [],         // 最近 4 拍位置，用来检测来回摆
  };

  // grid 坐标 → 世界格坐标
  function worldOf(st, gx, gy) {
    return { col: st.col - R + gx, row: st.row - R + gy };
  }

  // 世界格坐标 → grid 下标
  function gridIndex(st, col, row) {
    return { gx: col - (st.col - R), gy: row - (st.row - R) };
  }

  function chAt(st, col, row) {
    var g = gridIndex(st, col, row);
    if (g.gy < 0 || g.gy >= st.grid.length) return ' ';
    var rowText = st.grid[g.gy];
    if (!rowText || g.gx < 0 || g.gx >= rowText.length) return ' ';
    return rowText[g.gx];
  }

  // 能不能走：null 表示「不知道」（敌人、炸弹等，另判）
  function walkable(st, col, row) {
    var ch = chAt(st, col, row);
    if (ch === '.' || ch === '*' || ch === '+' || ch === 'X') return true;
    // 门：露出才可走
    if (ch === 'D') return !!(st.door && st.door.revealed && col === st.door.col && row === st.door.row);
    return false;   // '#' 砖  ' ' 越界  敌人都不可走
  }

  // 炸弹爆炸格（火力 2 格，遇砖停）
  function blastCells(st, bc, br) {
    var set = {};
    set[bc + ',' + br] = true;
    for (var i = 0; i < DIRS.length; i++) {
      var dv = DELTA[DIRS[i]];
      for (var s = 1; s <= 2; s++) {
        var c = bc + dv[0] * s, r = br + dv[1] * s;
        var ch = chAt(st, c, r);
        if (ch === '#') break;
        set[c + ',' + r] = true;
      }
    }
    return set;
  }

  function dangerous(st, col, row) {
    for (var i = 0; i < st.bombs.length; i++) {
      var b = st.bombs[i];
      var bs = blastCells(st, b.col, b.row);
      if (bs[col + ',' + row]) return true;
    }
    return false;
  }

  // 朝目标走一格：BFS 找最短路径的第一步
  // 目标不可达时返回 null（不做兜底乱走）
  function stepTo(st, target) {
    if (!target) return null;
    var startKey = st.col + ',' + st.row;
    var targetKey = target.col + ',' + target.row;
    if (startKey === targetKey) return null;

    var q = [[st.col, st.row, null]];
    var seen = {};
    seen[startKey] = true;
    var head = 0;

    while (head < q.length && head < 400) {
      var cur = q[head++];
      var c = cur[0], r = cur[1], first = cur[2];

      if (c === target.col && r === target.row) return first;

      for (var i = 0; i < DIRS.length; i++) {
        var d = DIRS[i];
        var dv = DELTA[d];
        var nc = c + dv[0], nr = r + dv[1];
        var key = nc + ',' + nr;
        if (seen[key]) continue;
        if (!walkable(st, nc, nr)) continue;
        if (dangerous(st, nc, nr)) continue;
        seen[key] = true;
        q.push([nc, nr, first || d]);
      }
    }
    return null;
  }

  // 找最近的砖（大地图格子）
  function nearestBrick(st) {
    var best = null, bd = 1e9;
    for (var gy = 0; gy < st.grid.length; gy++) {
      var rowText = st.grid[gy];
      for (var gx = 0; gx < rowText.length; gx++) {
        if (rowText[gx] !== '#') continue;
        var w = worldOf(st, gx, gy);
        var d = Math.abs(w.col - st.col) + Math.abs(w.row - st.row);
        if (d < bd) { bd = d; best = w; }
      }
    }
    return best;
  }

  // 砖的四个邻格中，能站且可达的那个
  function brickApproach(st, brick) {
    var cands = [];
    for (var i = 0; i < DIRS.length; i++) {
      var dv = DELTA[DIRS[i]];
      var c = brick.col + dv[0], r = brick.row + dv[1];
      if (!walkable(st, c, r)) continue;
      if (dangerous(st, c, r)) continue;
      cands.push({ col: c, row: r, d: Math.abs(c - st.col) + Math.abs(r - st.row) });
    }
    cands.sort(function (a, b) { return a.d - b.d; });
    return cands.length ? cands[0] : null;
  }

  // 放炸弹后有没有活路：从当前格出发，能不能走到不受这颗雷影响的格子
  // 返回「第一步方向」，走不出去返回 null。
  //
  // 用 BFS 找多步逃路，而不是只看一步：
  //   单片爆炸区可能把紧邻格全盖住（比如站在走廊口），
  //   但走到更远一格就安全。只看一步会误判成「无路可逃」而不放雷。
  function escapeStep(st, bc, br) {
    var bs = blastCells(st, bc, br);
    var q = [[bc, br, null]];
    var seen = {};
    seen[bc + ',' + br] = true;
    var head = 0;

    while (head < q.length && head < 200) {
      var cur = q[head++];
      var c = cur[0], r = cur[1], first = cur[2];

      // 走到安全格（已迈出第一步）→ 这条路可行
      if (first && !bs[c + ',' + r]) return first;

      for (var i = 0; i < DIRS.length; i++) {
        var dv = DELTA[DIRS[i]];
        var nc = c + dv[0], nr = r + dv[1];
        var key = nc + ',' + nr;
        if (seen[key]) continue;
        if (!walkable(st, nc, nr)) continue;
        if (dangerous(st, nc, nr)) continue;   // 别的雷的范围也别踩
        seen[key] = true;
        q.push([nc, nr, first || DIRS[i]]);
      }
    }
    return null;
  }

  return function decide(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    var me = st.col + ',' + st.row;
    if (G.lastPos === me) G.stuck += 1;
    else { G.stuck = 0; }

    // 来回摆检测：位置在两格之间交替，不算「没动」，但也是卡住。
    // 实测 (0,0)↔(1,0) 摆 24 拍 —— 位置每拍都在变，stuck 永远不涨。
    // 判据：连续 4 拍里只有 2 个不同位置。
    if (G.lastPos !== me) {
      G.hist.push(me);
      if (G.hist.length > 4) G.hist.shift();
      if (G.hist.length === 4) {
        var uniq = {};
        for (var hi = 0; hi < G.hist.length; hi++) uniq[G.hist[hi]] = 1;
        if (Object.keys(uniq).length <= 2) G.stuck = 2;   // 触发脱困
      }
    }
    G.lastPos = me;

    // ── 0.5 卡住脱困：连续两拍没动，就换一个可走的方向
    //
    // 试过的错误做法：按 dx/dy 朝格中心走。
    // 结果是在 (0,0)↔(1,0) 之间摆 24 拍 —— 因为走到下一格后 round() 变了，
    // 新格又"未对齐"，于是又往回修，越修越偏。
    //
    // 正确认识：dx/dy 是「到当前 round 格中心」的距离，不是「到目标格」的距离。
    // 它只能用来**判断**是否卡住，不能用来**决定方向**。
    //
    // 所以这里只做一件事：卡住了就随机换一条能走的路。
    if (G.stuck >= 2) {
      for (var sk = 0; sk < DIRS.length; sk++) {
        var skd = DIRS[sk];
        var skdv = DELTA[skd];
        var skc = st.col + skdv[0], skr = st.row + skdv[1];
        if (!walkable(st, skc, skr)) continue;
        if (dangerous(st, skc, skr)) continue;
        G.stuck = 0;
        G.target = null;          // 弃掉当前目标，避免又走回原地
        return { dir: skd };
      }
    }

    // ── 1. 逃跑锁定：场上有雷且脚下危险 → 先跑，别接活
    //
    // 炸弹引信 3 秒、火力 2 格。角色 533ms 走一格，跑完 2 格要 1 秒出头。
    // 之前放完雷只跑一拍就去干别的，结果第二拍已经在爆区里站着 —— 自爆。
    // 这里加一道锁：只要还没跑到安全格，就一直往安全方向跑。
    if (st.bombs.length > 0) {
      var hereDanger = dangerous(st, st.col, st.row);
      if (hereDanger) {
        var fleeDir = escapeStep(st, st.col, st.row);
        if (fleeDir) return { dir: fleeDir };
        // 实在跑不出去，至少往能走的方向挪
        for (var f = 0; f < DIRS.length; f++) {
          var fdv = DELTA[DIRS[f]];
          if (walkable(st, st.col + fdv[0], st.row + fdv[1])) return { dir: DIRS[f] };
        }
      }
    }

    // ── 1. 脚下危险：立刻离开
    if (dangerous(st, st.col, st.row)) {
      var bestDir = null, bestSafe = -1;
      for (var i = 0; i < DIRS.length; i++) {
        var d = DIRS[i];
        var dv = DELTA[d];
        var nc = st.col + dv[0], nr = st.row + dv[1];
        if (!walkable(st, nc, nr)) continue;
        if (dangerous(st, nc, nr)) continue;
        var safe = 0;
        for (var j = 0; j < DIRS.length; j++) {
          var dv2 = DELTA[DIRS[j]];
          if (walkable(st, nc + dv2[0], nr + dv2[1]) && !dangerous(st, nc + dv2[0], nr + dv2[1])) safe += 1;
        }
        if (safe > bestSafe) { bestSafe = safe; bestDir = d; }
      }
      if (bestDir) return { dir: bestDir };
    }

    // ── 2. 旁边有砖 + 有活路 → 放炸弹（只在没雷时）
    if (st.bombs.length === 0) {
      var adjBrick = false;
      for (var k = 0; k < DIRS.length; k++) {
        var kdv = DELTA[DIRS[k]];
        if (chAt(st, st.col + kdv[0], st.row + kdv[1]) === '#') { adjBrick = true; break; }
      }
      if (adjBrick) {
        // ⚠ 逃生方向必须用「多步 BFS」，不能只看一步：
        //   站在 (1,0)，雷的爆炸覆盖 (1,0)(0,0)(2,0)(3,0)，
        //   一步之内全是危险格，但走到 (4,0) 就安全了。
        //   之前这里只查一步 → fleeDir 永远 null → 明明旁边有砖却从不放雷。
        var escapeDir = escapeStep(st, st.col, st.row);
        if (escapeDir) {
          G.bombCooldown = 6;                        // 引信 3s + 冷却 1s，tick 600ms 约 6 拍
          G.lastBombAt = st.col + ',' + st.row;      // 记住放雷位置，冷却期朝反方向走
          G.target = null;
          return { dir: escapeDir, bomb: true };
        }
      }
    }

    // ── 2.5 刚放完雷的冷却期：别急着回去再放
    //
    // 实测问题：放完雷跑到安全格，下一拍又走回原地想再放一颗，
    // 但炸弹冷却没结束，putBomb 被拒 → 走回去、被拒、再走开、再走回去。
    // 表现就是 (1,1)↔(2,1) 来回摆，日志刷满"炸弹被拒"。
    //
    // 原版引信 3 秒 + 冷却 1 秒，tick 600ms 下约 6 拍。
    // 这里给 6 拍，并且冷却期**不去找砖**，只朝门/道具走，
    // 这样它能真的离开原地，而不是在砖旁边打转。
    if (G.bombCooldown > 0) {
      G.bombCooldown -= 1;
      // 冷却期：优先朝门/道具走，都不要就地找个方向，但**绝不回原地找砖**
      if (st.door) {
        var cdDoor = stepTo(st, st.door);
        if (cdDoor) return { dir: cdDoor };
      }
      if (st.powerUp) {
        var cdPu = stepTo(st, st.powerUp);
        if (cdPu) return { dir: cdPu };
      }
      // 兜底：朝离「上次放雷位置」最远的方向走
      var lastKey = G.lastBombAt;
      var bestZ = null, bestDist = -1;
      for (var cz = 0; cz < DIRS.length; cz++) {
        var czd = DIRS[cz];
        var czdv = DELTA[czd];
        var ncx = st.col + czdv[0], ncy = st.row + czdv[1];
        if (!walkable(st, ncx, ncy)) continue;
        if (dangerous(st, ncx, ncy)) continue;
        var dist = 0;
        if (lastKey) {
          var lc = +lastKey.split(',')[0], lr = +lastKey.split(',')[1];
          dist = Math.abs(ncx - lc) + Math.abs(ncy - lr);
        }
        if (dist > bestDist) { bestDist = dist; bestZ = czd; }
      }
      if (bestZ) return { dir: bestZ };
    }

    // ── 3. 朝最近的砖走
    if (!G.target) {
      var brick = nearestBrick(st);
      if (brick) G.target = brickApproach(st, brick);
    }
    if (G.target) {
      if (st.col === G.target.col && st.row === G.target.row) {
        G.target = null;   // 到了，下一拍会触发放雷
      } else {
        var step = stepTo(st, G.target);
        if (step) return { dir: step };
        G.target = null;   // 走不到，换目标
      }
    }

    // ── 4. 兜底：朝门走 / 随便走一条能走的路
    if (st.door) {
      var ds = stepTo(st, st.door);
      if (ds) return { dir: ds };
    }
    for (var z = 0; z < DIRS.length; z++) {
      var zd = DIRS[z];
      var zdv = DELTA[zd];
      var zc = st.col + zdv[0], zr = st.row + zdv[1];
      if (walkable(st, zc, zr) && !dangerous(st, zc, zr)) return { dir: zd };
    }

    return null;
  };
})();
