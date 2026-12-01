// 策略：在页面里每 120ms 跑一拍，直接控制移动方向。
//
// 输出格式（不是「按一下键」，而是「持续往哪走」）：
//   { dir: 'right' }             一直往右
//   { dir: 'down', bomb: true }  往下走并放炸弹
//   null                          停下
//
// 这样角色是连续移动的，和按住方向键一样。

window.__bomberDecide = function (st) {
  if (!st || !st.grid || !st.grid.length) return null;

  var R = 4;
  var DIRS = ['up', 'down', 'left', 'right'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  // 取格子图上某格的字符
  function cell(c, r) {
    var dy = r - (st.row - R);
    var dx = c - (st.col - R);
    if (dy < 0 || dy >= st.grid.length) return ' ';
    var rowText = st.grid[dy];
    if (dx < 0 || dx >= rowText.length) return ' ';
    return rowText[dx];
  }

  function passable(ch) {
    return ch === '.' || ch === '*' || ch === '+' || ch === 'D' || ch === ' ';
  }

  // 1) 敌人贴到 2 格内：往反方向跑
  var nearest = null, nd = 999;
  for (var i = 0; i < st.enemies.length; i++) {
    var e = st.enemies[i];
    var d = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
    if (d < nd) { nd = d; nearest = e; }
  }
  if (nearest && nd <= 2) {
    var best = null, bestGain = -999;
    for (var k = 0; k < DIRS.length; k++) {
      var dv = DELTA[DIRS[k]];
      var nc = st.col + dv[0], nr = st.row + dv[1];
      if (!passable(cell(nc, nr))) continue;
      var gain = (Math.abs(nc - nearest.col) + Math.abs(nr - nearest.row)) - nd;
      if (gain > bestGain) { bestGain = gain; best = DIRS[k]; }
    }
    if (best && bestGain > 0) return { dir: best };
  }

  // 2) 身边有砖，且有一条能退的路：放炸弹并往那边退
  var brickDir = null;
  for (var b = 0; b < DIRS.length; b++) {
    var bd = DELTA[DIRS[b]];
    if (cell(st.col + bd[0], st.row + bd[1]) === '#') { brickDir = DIRS[b]; break; }
  }
  if (brickDir) {
    for (var r2 = 0; r2 < DIRS.length; r2++) {
      if (DIRS[r2] === brickDir) continue;
      var rd = DELTA[DIRS[r2]];
      if (passable(cell(st.col + rd[0], st.row + rd[1]))) {
        return { dir: DIRS[r2], bomb: true };
      }
    }
  }

  // 3) 朝最近的砖走
  var target = null, bestD = 999;
  for (var gy = 0; gy < st.grid.length; gy++) {
    for (var gx = 0; gx < st.grid[gy].length; gx++) {
      if (st.grid[gy][gx] !== '#') continue;
      var wx = st.col - R + gx, wy = st.row - R + gy;
      var dist = Math.abs(wx - st.col) + Math.abs(wy - st.row);
      if (dist < bestD) { bestD = dist; target = [wx, wy]; }
    }
  }
  if (!target) return null;

  var dx = target[0] - st.col, dy = target[1] - st.row;
  var order = [];
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx) order.push(dx > 0 ? 'right' : 'left');
    if (dy) order.push(dy > 0 ? 'down' : 'up');
  } else {
    if (dy) order.push(dy > 0 ? 'down' : 'up');
    if (dx) order.push(dx > 0 ? 'right' : 'left');
  }
  for (var o = 0; o < order.length; o++) {
    var od = DELTA[order[o]];
    if (passable(cell(st.col + od[0], st.row + od[1]))) return { dir: order[o] };
  }
  return null;
};
