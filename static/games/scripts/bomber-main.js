// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bomber-main —— 编排层（只有这一层能"决定"，而且只决定顺序）
// ============================================================
//  依赖：bm-engine.js（window.BM）、bm-skills.js（window.SKILLS）
//  自己不写任何几何计算，只按优先级调技能。
//
//  优先级（顺序就是策略）：
//    1 保命        在爆区里 → 跑
//    2 等雷        场上已有雷 → 别添乱
//    3 炸砖        脚下能炸到砖 → 炸 + 退
//    4 吃道具      看得见 → 去吃
//    5 找砖        没砖可炸 → 走过去
//    6 兜底        随便挪
//
//  要改策略就改这个顺序，别动 engine / skills。
// ============================================================

(function () {
  // 如果 engine 或 skills 没加载，先救急提示
  function ready() {
    return window.BM && window.SKILLS;
  }

  var stats = { calls: 0, bombs: 0, lastSkill: '' };

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    stats.calls++;

    if (!ready()) {
      // 没加载依赖 → 不做任何危险动作，只往安全方向挪
      return null;
    }

    var ORDER = [
      ['flee',      window.SKILLS.flee],
      ['waitBomb',  window.SKILLS.waitBomb],
      ['breakHere', window.SKILLS.breakHere],
      ['pickup',    window.SKILLS.pickup],
      ['goToBrick', window.SKILLS.goToBrick],
      ['wander',    window.SKILLS.wander]
    ];

    for (var i = 0; i < ORDER.length; i++) {
      var name = ORDER[i][0];
      var fn = ORDER[i][1];
      if (!fn) continue;
      var act;
      try { act = fn(st); } catch (e) { act = null; }
      if (act && act.dir) {
        stats.lastSkill = name;
        if (act.bomb) stats.bombs++;
        return act;
      }
    }

    stats.lastSkill = 'none';
    return null;
  };

  window.__bomberStats = function () { return stats; };
})();
