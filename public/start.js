// Starts the game. Kept in a file rather than inline in index.html so the Content-Security-Policy can refuse inline scripts.
requirejs.config({
  waitSeconds: 20,
});
requirejs(["main"], function (Main) {
  var socket = new Main.default();
});
