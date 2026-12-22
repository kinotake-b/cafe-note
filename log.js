/* log.js — 利用ログ。「どの操作をしたか」と時刻だけを、Supabase の app_events 表に足す。
   送らないもの: 店名・メモ・写真・評価・値段・位置・打った文字・エラーの文章・メールアドレス。
   端末の番号はランダムで、ログインのアカウントとは結びつけない(ログインの鍵を付けずに送る)。
   表の作り方は supabase/利用ログ.sql。送れなくても、アプリの動きは変えない。 */
(function () {
  'use strict';
  var SUPABASE_URL = 'https://rolzxkweqhoqgrheybpl.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_c2OeVNgE3y_WolKC61fFrQ_g7h8CAMm';   // 公開用のキー(sync.js と同じ)
  var VER = '1.0';
  var OFF_KEY = 'cafe-note-nolog', DEV_KEY = 'cafe-note-device', CONF_KEY = 'kinotake-sync-config';
  var queue = [], timer = null, errors = 0;

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* 保存できない端末では何もしない */ } }
  function isOff() { return get(OFF_KEY) === '1'; }
  function setOff(off) { put(OFF_KEY, off ? '1' : null); if (off) queue = []; }
  function target() {
    try { var o = JSON.parse(get(CONF_KEY)); if (o && o.url && o.key) return { url: String(o.url).replace(/\/+$/, ''), key: o.key }; } catch (e) { /* 何もしない */ }
    if (/^(localhost|127\.|\[::1\])/.test(location.hostname) || location.protocol === 'file:') return null;   // 手元で試すときは、本物の表に混ぜない
    return { url: SUPABASE_URL, key: SUPABASE_KEY };
  }
  function device() {
    var d = get(DEV_KEY);
    if (!/^[a-f0-9]{16}$/.test(d || '')) {
      var a = new Uint8Array(8); crypto.getRandomValues(a);
      d = Array.prototype.map.call(a, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
      put(DEV_KEY, d);
    }
    return d;
  }
  function os() {
    var u = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1)) return 'ios';
    return /Android/.test(u) ? 'android' : 'other';
  }
  function standalone() { return !!(navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)); }

  function ev(name, val) {
    if (isOff() || !target()) return;
    queue.push({ device: device(), name: name, val: val == null ? null : String(val), ver: VER, os: os(), standalone: standalone() });
    if (queue.length > 50) queue.shift();
    clearTimeout(timer); timer = setTimeout(flush, 1500);
  }
  function flush() {
    clearTimeout(timer);
    var c = target();
    if (!queue.length || !c || isOff()) return;
    var rows = queue; queue = [];
    try {
      fetch(c.url + '/rest/v1/app_events', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: c.key, Prefer: 'return=minimal' },
        body: JSON.stringify(rows)
      }).catch(function () { /* 送れなかった分は捨てる */ });
    } catch (e) { /* 何もしない */ }
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);

  /* 画面のエラー: 種類の名前だけ(文章は送らない)。1回開くごとに5件まで */
  function oops(err) {
    if (errors >= 5) return;
    errors++;
    var n = String((err && err.name) || 'Unknown').replace(/[^A-Za-z]/g, '').slice(0, 30) || 'Unknown';
    ev('fail', 'error_' + n);
  }
  window.addEventListener('error', function (e) { if (e.error) oops(e.error); });
  window.addEventListener('unhandledrejection', function (e) { oops(e.reason); });

  /* 写真の読み取り: 呼び出しを包んで、成功・失敗だけを数える */
  if (window.Sync && Sync.callFn) {
    var call = Sync.callFn;
    Sync.callFn = function (name, body) {
      var p = call(name, body);
      if (name === 'read-photo') p.then(function () { ev('photo', 'ok'); }, function () { ev('photo', 'fail'); });
      return p;
    };
  }

  /* ログイン・新規登録: 同期の欄を見て、ボタンを押したあと成功したか失敗の文が出たかを数える */
  function watchAuth(box) {
    var waiting = null;
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !window.Sync || Sync.isLoggedIn()) return;
      var kind = b.textContent === '新規登録' ? 'signup' : b.textContent === 'ログイン' ? 'login' : '';
      if (kind) waiting = kind;
    }, true);
    new MutationObserver(function () {
      if (!waiting) return;
      if (Sync.isLoggedIn()) { ev('auth', waiting + '_ok'); waiting = null; return; }
      var busy = Array.prototype.some.call(box.querySelectorAll('button'), function (b) { return b.disabled; });
      var bad = Array.prototype.some.call(box.querySelectorAll('p'), function (p) { return p.style.color && p.style.color !== 'inherit'; });
      if (!busy && bad) { ev('auth', waiting + '_fail'); waiting = null; }
    }).observe(box, { childList: true, subtree: true });
  }

  window.Log = { ev: ev, flush: flush, isOff: isOff, setOff: setOff, watchAuth: watchAuth };
})();
