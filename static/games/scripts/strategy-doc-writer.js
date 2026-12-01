// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// 占位文件：STRATEGY.md 的实际内容由外部写入，
// 这里只是提醒脚本包里有一份攻略文档，位置在 scripts/STRATEGY.md。

(function () {
  window.__bomberStrategyDoc = 'scripts/STRATEGY.md';
})();
