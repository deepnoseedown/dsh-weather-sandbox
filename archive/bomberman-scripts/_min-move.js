// 最小实验：只往一个方向走，直接读像素位移。
// 目的：隔离验证「劫持 scene.update 写 velocity」到底能不能让角色移动。
(function () {
  var n = 0;
  var startPx = null;

  window.__bomberDecide = function (st) {
    var sc = null;
    try { sc = window.__bomberGame.scene.getScene('Game'); } catch (e) {}
    var p = sc && sc._player;
    if (!p || !p.body) return null;

    n += 1;
    var px = Math.round(p.body.center.x);
    var py = Math.round(p.body.center.y);
    if (startPx === null) startPx = { x: px, y: py };

    var info = {
      n: n,
      patched: !!sc.__bmPatched,
      botDir: window.__bmBotDir,
      now: px + ',' + py,
      moved: (px - startPx.x) + ',' + (py - startPx.y),
      vel: Math.round(p.body.velocity.x) + ',' + Math.round(p.body.velocity.y),
      blocked: p.body.blocked.down ? 'D' : '-',
    };

    // 一直往下走
    return { dir: 'down' };
  };
  // 每拍打印（用不认的方向把信息带进日志）
  window.__bmProbe = function (st) { return null; };
})();
