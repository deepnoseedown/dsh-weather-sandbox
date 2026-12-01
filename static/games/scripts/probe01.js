// 探针：把 headless 环境下的 st 结构打出来，看它到底给了什么。
// 只在前 3 拍打印，之后不动。

(function () {
  var n = 0;

  window.__bomberDecide = function (st) {
    n++;
    if (n <= 3) {
      var keys = [];
      for (var k in st) keys.push(k);
      var g = st.grid;
      var info = 'K=' + keys.join(',') +
        ' | col=' + st.col + ' row=' + st.row +
        ' | gridType=' + Object.prototype.toString.call(g) +
        ' | gridLen=' + (g && g.length) +
        ' | row0=' + (g && g[0] ? String(g[0]) : 'NA') +
        ' | fire=' + st.fire + ' fp=' + st.firepower +
        ' | bombs=' + (st.bombs ? st.bombs.length : 'NA') +
        ' | canGo=' + JSON.stringify(st.canGo);
      // 用一个假方向把信息带到 trace 里
      return { dir: info };
    }
    return { dir: 'down' };
  };
})();
