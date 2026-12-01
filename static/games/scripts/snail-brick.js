// snail-brick.js — 拆砖开路
// 核心逻辑：
//   1. 找身边有砖的方向
//   2. 确认有退路
//   3. 放雷，然后跑
//   4. 没砖可炸 → 游走

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];
  var bombCd = 0;

  function canWalk(st, dir) {
    return st.canGo && st.canGo.indexOf(dir) !== -1;
  }

  function blastSet(st, c, r) {
    var p = (typeof st.fire === 'number' && st.fire > 0) ? st.fire : 1;
    var s = {}; s[c+','+r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        s[(c+d[0]*k)+','+(r+d[1]*k)] = 1;
      }
    }
    return s;
  }

  function findFlee(st, c, r) {
    var mine = blastSet(st, c, r);
    var best = null, bestD = -1;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = c + DELTA[d][0], nr = r + DELTA[d][1];
      if (!mine[nc+','+nr] && canWalk(st, d)) {
        var dist = Math.abs(nc-c) + Math.abs(nr-r);
        if (dist > bestD) { bestD = dist; best = d; }
      }
    }
    return best;
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    // 找身边有砖的方向
    var brickDir = null;
    if (st.around) {
      for (var i = 0; i < 4; i++) {
        if (st.around[DIRS[i]] === '砖') { brickDir = DIRS[i]; break; }
      }
    }

    // 有砖 + 有退路 → 放雷
    if (brickDir && bombCd === 0) {
      var flee = findFlee(st, st.col, st.row);
      if (flee) {
        bombCd = 5;
        return { dir: flee, bomb: true };
      }
    }

    // 没砖或没退路 → 游走找机会
    for (var w = 0; w < 4; w++) {
      if (canWalk(st, DIRS[w])) return { dir: DIRS[w] };
    }
    return { dir: 'right' };
  };

  window.__bmStats = function() { return { mode: 'brick', cd: bombCd }; };
})();
