/* photos.js — 写真を、記録とは別の広い保存場所(IndexedDB)にしまう
   考え方
   - 記録の保存場所(localStorage)は5MBしかなく、レシピ帳と分け合っている。写真はここから外し、記録には「idb:番号」という札だけを残す。
   - 番号は写真の中身から作る。同じ写真は同じ番号になり、中身が違えば番号も違う。
   - しまったあと読み直して、同じ中身だと確かめられたものだけを「しまった」とみなす(has が true になる)。
     確かめられない間は、アプリ側が今までどおり記録と一緒に保存する。
   - 使われなくなった写真は、すぐには消さず、7日たってから片づける。 */
(function () {
  'use strict';
  var DB = 'cafe-note', PH = 'photos', ST = 'stash', WAIT = 6000, DAY = 86400000;
  var opening = null, have = {}, ver;            // ver: ふだんは空(いまある版のまま開く)

  function open() {
    if (opening) return opening;
    var p = opening = new Promise(function (ok, ng) {
      if (!window.indexedDB) { ng(new Error('no indexedDB')); return; }
      var late = false, t = setTimeout(function () { late = true; ng(new Error('open timeout')); }, WAIT), r = ver ? indexedDB.open(DB, ver) : indexedDB.open(DB);   // まれに返事が来ないことがあるので、待つのは6秒まで
      r.onupgradeneeded = function () {
        [PH, ST].forEach(function (n) { if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'k' }); });
      };
      r.onerror = r.onblocked = function () { clearTimeout(t); ng(r.error || new Error('open blocked')); };
      r.onsuccess = function () {
        clearTimeout(t);
        var db = r.result;
        if (late) { db.close(); return; }
        if (!db.objectStoreNames.contains(PH) || !db.objectStoreNames.contains(ST)) {   // 入れ物が欠けていたら、番号を上げて作り直す
          var up = db.version + 1; db.close(); ver = up; ng(new Error('no store')); return;
        }
        db.onclose = function () { if (opening === p) opening = null; };
        db.onversionchange = function () { db.close(); if (opening === p) opening = null; };
        ok(db);
      };
    });
    p.catch(function () { if (opening === p) opening = null; });   // 次に使うとき、開き直す
    return p;
  }
  /* 1回分の読み書き。iPhone では裏に回したあと接続が切れることがあるので、失敗したら開き直して1回だけやり直す */
  function once(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (ok, ng) {
        var out, tx, t = setTimeout(function () { opening = null; ng(new Error('timeout')); }, WAIT * 5);
        var bad = function () { clearTimeout(t); ng((tx && tx.error) || new Error('aborted')); };
        try { tx = db.transaction(store, mode, { durability: 'strict' }); } catch (e) { clearTimeout(t); opening = null; ng(e); return; }
        tx.oncomplete = function () { clearTimeout(t); ok(out); };
        tx.onerror = tx.onabort = bad;
        out = fn(tx.objectStore(store));
      });
    });
  }
  function run(store, mode, fn) { return once(store, mode, fn).catch(function (e) { if (e && e.name === 'QuotaExceededError') throw e; opening = null; return once(store, mode, fn); }); }

  var memo = new Map();                        // 同じ写真の番号を、保存のたびに計算し直さない
  function keyOf(s) {
    var k = memo.get(s);
    if (!k) { if (memo.size > 3000) memo.clear(); k = calc(s); memo.set(s, k); }
    return k;
  }
  function calc(s) {                           // cyrb53(sync.js の指紋と同じ作り)+長さ
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57, i, ch;
    for (i = 0; i < s.length; i++) { ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '-' + s.length.toString(36);
  }
  var isRef = function (u) { return typeof u === 'string' && u.indexOf('idb:') === 0; };
  var isPhoto = function (u) { return typeof u === 'string' && u.indexOf('data:') === 0; };

  /* 番号の一覧 → { 番号: 写真 }。ない番号は入らない。保存場所が開けないときは失敗を返す(「ない」と区別する) */
  function get(keys) {
    var out = {};
    if (!keys.length) return Promise.resolve(out);
    return run(PH, 'readonly', function (s) {
      keys.forEach(function (k) { var r = s.get(k); r.onsuccess = function () { if (r.result && keyOf(r.result.d) === k) out[k] = r.result.d; }; });
    }).then(function () { Object.keys(out).forEach(function (k) { have[k] = true; }); return out; });
  }
  function put(urls) {
    var want = {};
    urls.forEach(function (u) { if (isPhoto(u)) { var k = keyOf(u); if (!have[k]) want[k] = u; } });
    var keys = Object.keys(want);
    if (!keys.length) return Promise.resolve();
    return run(PH, 'readwrite', function (s) { keys.forEach(function (k) { s.put({ k: k, d: want[k], u: 0 }); }); })
      .then(function () {
        var back = {};
        return run(PH, 'readonly', function (s) { keys.forEach(function (k) { var r = s.get(k); r.onsuccess = function () { back[k] = r.result && r.result.d; }; }); }).then(function () { return back; });
      })
      .then(function (back) {
        keys.forEach(function (k) { if (back[k] === want[k]) have[k] = true; });
        if (keys.some(function (k) { return !have[k]; })) throw new Error('verify failed');
      });
  }
  /* 使われていない写真に日付の印を付け、7日たったものだけ消す。used: いま使っている番号 */
  function sweep(used) {
    var now = Date.now();
    return run(PH, 'readwrite', function (s) {
      s.openCursor().onsuccess = function (e) {
        var c = e.target.result, v; if (!c) return;
        v = c.value;
        if (used[v.k]) { if (v.u) { v.u = 0; c.update(v); } }
        else if (!v.u) { v.u = now; c.update(v); }
        else if (now - v.u > 7 * DAY) { delete have[v.k]; c.delete(); }
        c.continue();
      };
    }).then(function () {
      return run(ST, 'readwrite', function (s) { s.openCursor().onsuccess = function (e) { var c = e.target.result; if (!c) return; if (now - c.value.t > 30 * DAY) c.delete(); c.continue(); }; });
    });
  }
  /* 移す前の記録の控え(30日で片づける) */
  function stash(k, o) { return run(ST, 'readwrite', function (s) { s.put({ k: k, t: Date.now(), o: o }); }); }
  function stashed(k) { var r; return run(ST, 'readonly', function (s) { r = s.get(k); }).then(function () { return r.result ? r.result.o : null; }); }

  window.Photos = { keyOf: keyOf, isRef: isRef, isPhoto: isPhoto, has: function (k) { return !!have[k]; }, get: get, put: put, sweep: sweep, stash: stash, stashed: stashed };
})();
