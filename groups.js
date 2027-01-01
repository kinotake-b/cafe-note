/* groups.js — グループを作る・入る・抜ける画面と、店を見せる・やめる画面(Cafe Note だけで使う)
   - 統計の画面の「クラウド同期」の下に欄を出す。ログインしていない人と、サーバーに表がまだない間は、欄ごと出さない。
   - 友達が書いた文字(グループ名・表示名)は、必ず textContent で入れる。innerHTML には入れない。
     ログイン情報がこの端末の中にあるので、友達の文字がプログラムとして動くと、ログインを盗まれるため。
   - メンバーの名前は端末に保存しない。画面を開くたびに読みにいく。
   - どの店を見せているかは、サーバーの表(cafe_shared_shops)だけを正しい情報とする。
     記録には、店を見分ける番号(shareId)だけを付ける。番号が付いていても、表に行がなければ見せていない。
   - 送る項目は app.card() で1つずつ選ぶ。記録を丸ごと写さない(メモ・写真・値段・注文・訪問日を送らないため)。
   - 見せている店の記録を直した・消したときは、「あとで伝える一覧」に書いてから送る。通信できなければ、つながったときに送り直す。 */
(function () {
  'use strict';
  var box, sheet, toast = function () {};
  var uid = null, data = null, err = '', seq = 0;       // data: { groups, members }。null はまだ読んでいない
  var app = null, detail = null, readAt = 0;            // app: index.html から受け取る、記録の読み方 / detail: 開いている店の画面の欄
  var page = null, opener = null;                       // 開いている画面: { kind: 'join' | 'new' | 'group', id, code, … }

  var RED = '#b3261e';
  var SEEN = 'グループの人に見えるのは、あなたが「見せる」を選んだ店の、店名・場所・星・ひとこと・お店のリンクと、ここで決める名前です。メモ・写真・値段・注文・訪問日・メールアドレスは見えません。';

  function mk(tag, text, props, kids) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    for (var k in props) if (props.hasOwnProperty(k)) { if (k === 'onclick') el.addEventListener('click', props[k]); else el.setAttribute(k, props[k]); }
    (kids || []).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }
  function log(val) { if (window.Log) Log.ev('group', val); }   // 利用ログ。操作の種類だけで、グループ名や店名は送らない
  function me() { var a = window.Sync && Sync.account(); return a ? a.id : null; }
  function showCode(c) { return c.replace(/(.{4})(?=.)/g, '$1 '); }
  /* 打ち間違いを直してから送る。コードは 0〜9 と A〜F だけなので、O は 0、I と L は 1 とみなす */
  function readCode(s) { return String(s).normalize('NFKC').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-F]/g, ''); }
  function groupOf(id) { return data && data.groups.filter(function (g) { return g.id === id; })[0]; }
  function membersOf(id) { return data.members.filter(function (m) { return m.group_id === id; }); }
  function ignorable(e) { return e && (e.message === 'NOAUTH' || e.message === 'SWITCHED'); }
  function why(e) { return e && e.net ? '通信できませんでした。つながる場所で、もう一度押してください。' : e && e.code === '23514' ? '名前に使えない文字があるか、長すぎます。' : e && e.code === '42501' ? 'このグループには、もう入っていないようです。閉じて、開き直してください。' : (e && e.message) || 'できませんでした。'; }

  /* ---------- 読む ---------- */
  /* サーバーは1回に1000行までしか返さないので、続きがあれば読み足す */
  function every(path, got) {
    got = got || [];
    return Sync.api('GET', path + '&limit=1000&offset=' + got.length).then(function (r) { got = got.concat(r || []); return r && r.length === 1000 && got.length < 20000 ? every(path, got) : got; });
  }
  /* 地図に出す、グループの店(自分が見せた分も含む)。端末には保存しない。地図を開いたとき、1分より古ければ読み直す */
  var shops = null, shopsAt = 0, shopsErr = false, shopsBusy = null, onFriends = function () {};
  function friends() { return uid && uid === me() && data && data.groups.length ? { me: uid, groups: data.groups, members: data.members, shops: shops || [], ready: !!shops, err: shopsErr } : null; }
  function loadFriends(force) {
    var who = me(); if (!who || shopsBusy || (!force && who === uid && shops && Date.now() - shopsAt < 60000)) return;
    shopsBusy = load().then(function () {
      if (who !== uid || !data || !data.groups.length) { shops = []; shopsAt = Date.now(); return null; }
      return every('cafe_shared_shops?select=group_id,user_id,share_id,name,area,lat,lng,osm,rating,comment,insta,web,updated_at&order=group_id,user_id,share_id').then(function (r) { if (who === uid && who === me()) { shops = r; shopsAt = Date.now(); shopsErr = false; } });
    }).catch(function (e) { if (e && e.status === 404) { shops = []; shopsAt = Date.now(); } else shopsErr = true; })   // 404: 表がまだない
    .then(function () { shopsBusy = null; onFriends(); });
  }
  var latest = null;                                    // いちばん新しい読み込み。追いこされたほうは、こちらの結果を待つ(中身がないまま「読めた」と答えない)
  function load() {
    var who = me(), n = ++seq;
    if (!who) { reset(null); return latest = Promise.resolve(); }
    if (who !== uid) reset(who);
    return latest = Promise.all([
      Sync.api('GET', 'cafe_groups?select=id,name,created_by&order=created_at'),
      Sync.api('GET', 'cafe_group_members?select=group_id,user_id,display_name&order=joined_at'),
      every('cafe_shared_shops?select=group_id,share_id,comment,name,area,lat,lng,rating&user_id=eq.' + who + '&order=share_id,group_id')
    ]).then(function (r) {
      if (n !== seq) return latest;
      if (who !== me()) return;
      var was = data && JSON.stringify([data.groups, data.members]);
      data = { groups: r[0] || [], members: r[1] || [], mine: r[2] || [] };
      if (was !== JSON.stringify([data.groups, data.members])) shopsAt = 0;      // 入った・抜けた・人が変わった: 店も読み直す
      err = ''; readAt = Date.now();
      if (page && (page.kind === 'group' || page.kind === 'pick') && !groupOf(page.id)) { closeSheet(); toast('このグループは、もう見られません'); }
      drawBox(); drawDetail();
    }).catch(function (e) {
      if (n !== seq) return latest;
      if (ignorable(e)) return;
      if (e.status === 404) { data = null; err = ''; box.hidden = true; throw e; }     // 表がまだない: 欄を出さない
      err = e.net ? '通信できませんでした。' : why(e); drawBox(); drawDetail(); throw e;
    });
  }
  function reset(who) { uid = who; data = null; err = ''; shops = null; shopsErr = false; if (page) closeSheet(); drawBox(); drawDetail(); }
  function show() { load().catch(function () { /* 欄に出してある */ }); }

  /* ---------- 統計の画面の欄 ---------- */
  function drawBox() {
    box.textContent = '';
    box.hidden = !uid || (!data && !err);
    if (box.hidden) return;
    box.appendChild(mk('h2', 'グループ', { 'class': 'sec' }));
    if (err) {
      box.appendChild(mk('p', 'グループを読めませんでした。' + err, { 'class': 'sm', style: 'margin:0;color:' + RED }));
      box.appendChild(mk('div', '', { 'class': 'row' }, [mk('button', '読み直す', { 'class': 'btn line', type: 'button', onclick: show })]));
      if (!data) return;
    }
    if (!data.groups.length) box.appendChild(mk('p', '友達と、行った店を見せ合えます。見せる店は、1軒ずつ自分で選びます。', { style: 'margin:0' }));
    data.groups.forEach(function (g) {
      box.appendChild(mk('button', '', { 'class': 'grow', type: 'button', onclick: function (e) { openGroup(g.id, e.currentTarget); } }, [
        mk('span', g.name, { 'class': 'gname' }), mk('span', membersOf(g.id).length + '人 ›', { 'class': 'sm' })
      ]));
    });
    var gone = lostShops();
    if (gone.length) {
      box.appendChild(mk('p', '記録が見つからない店が' + gone.length + '軒、友達に見えています。', { style: 'margin:16px 0 0' }));
      box.appendChild(mk('div', '', { 'class': 'row' }, [mk('button', '店を確かめる', { 'class': 'btn line', type: 'button', onclick: function (e) { openSheet({ kind: 'lost' }, e.currentTarget); } })]));
    }
    box.appendChild(mk('div', '', { 'class': 'row' }, [
      mk('button', 'コードで入る', { 'class': 'btn line', type: 'button', onclick: function (e) { openForm('join', e.currentTarget); } }),
      mk('button', 'グループを作る', { 'class': 'btn', type: 'button', onclick: function (e) { openForm('new', e.currentTarget); } })
    ]));
  }

  /* ---------- 1枚の画面 ---------- */
  function openSheet(p, from) { page = p; opener = from || null; drawSheet(); sheet.hidden = false; sheet.scrollTop = 0; document.body.style.overflow = 'hidden'; sheet.querySelector('button').focus(); }
  function closeSheet() {
    dropMap(); page = null; sheet.hidden = true; sheet.textContent = ''; document.body.style.overflow = app.under() ? 'hidden' : '';   // 店の画面の上に開いていたら、後ろは動かさないまま
    var back = opener && opener.isConnected ? opener : box.querySelector('button');   // 欄を描き直していたら、欄の最初のボタンへ
    if (back) back.focus({ preventScroll: true });
    opener = null;
  }
  function closeByUser() {
    if (page && page.busy) return;
    var typed = page && (page.kind === 'share' || page.kind === 'pick' || page.kind === 'lost') ? page.touched : page && page.kind !== 'group' && Array.prototype.some.call(sheet.querySelectorAll('input'), function (i) { return i.value.trim(); });
    if (typed && !confirm('閉じます。' + (page.kind === 'pick' || page.kind === 'lost' ? '選んだ内容' : '入力した内容') + 'は消えます。')) return;
    var back = page && page.kind === 'pick' && groupOf(page.id) ? page.id : null;
    closeSheet(); if (back) openGroup(back, null);
  }
  function frame(title, kids) {
    sheet.textContent = '';
    sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', title);
    sheet.appendChild(mk('div', '', { 'class': 'bar' }, [mk('div', '', { 'class': 'in' }, [
      mk('button', '閉じる', { 'class': 'btn text', type: 'button', style: 'flex:none', onclick: closeByUser }), mk('span', title, { 'class': 'ttl gname' }), mk('span', '', { style: 'width:58px;flex:none' })])]));
    sheet.appendChild(mk('div', '', { 'class': 'page' }, kids));
  }
  function drawSheet() { ({ group: drawGroup, share: drawShare, pick: drawPick, lost: drawLost }[page.kind] || drawForm)(); }
  function field(id, label, hint, props) {
    props.id = id; props.type = 'text'; props.autocomplete = 'off';
    if (hint) props['aria-describedby'] = id + 'Hint';
    return [mk('label', label, { 'class': 'f', 'for': id }), mk('input', '', props), hint ? mk('p', hint, { 'class': 'sm', id: id + 'Hint', style: 'margin:6px 0 0' }) : null];
  }
  function say(text) { var m = document.getElementById('gMsg'); if (m) m.textContent = text || ''; }
  /* 押している間は、画面のボタンを全部止める(二重に送らない) */
  function busy(on) { if (page) page.busy = on; Array.prototype.forEach.call(sheet.querySelectorAll('button'), function (b) { b.disabled = on; }); }
  function act(fn) {
    var mine = page; if (mine.busy) return;
    say(''); busy(true);
    return fn().then(function () { if (page === mine) busy(false); }, function (e) { if (page === mine) { busy(false); if (!ignorable(e)) say(why(e)); } });
  }

  /* 作る・入る */
  function openForm(kind, from) { openSheet({ kind: kind }, from); }
  function drawForm() {
    var join = page.kind === 'join';
    var kids = (join ? field('gCode', 'グループのコード', 'グループを作った人に聞いてください。新規登録のときの招待コードとは別のものです。', { autocapitalize: 'characters', spellcheck: 'false', maxlength: '40' })
      : field('gName', 'グループの名前', '', { maxlength: '30' }))
      .concat(field('gMe', 'グループの中での、あなたの名前', '20文字まで。本名でなくてもかまいません。', { maxlength: '20' }));
    kids.push(mk('p', SEEN, { 'class': 'sm', style: 'margin:20px 0 0' }));
    kids.push(mk('p', '', { id: 'gMsg', role: 'alert', style: 'margin:12px 0 0;color:' + RED }));
    kids.push(mk('button', join ? 'グループに入る' : 'グループを作る', { 'class': 'btn primary block', type: 'submit', style: 'margin-top:12px' }));
    var form = mk('form', '', {}, kids);
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(join); });
    frame(join ? 'グループに入る' : 'グループを作る', [form]);
  }
  function nameProblem(s) { return !s ? 'あなたの名前を入れてください。' : /@/.test(s) ? '名前に「@」は使えません(メールアドレスを間違って見せないためです)。' : ''; }
  function submit(join) {
    var first = document.getElementById(join ? 'gCode' : 'gName'), mine = document.getElementById('gMe');
    var v = join ? readCode(first.value) : first.value.trim(), name = mine.value.trim();
    var bad = join ? (!first.value.trim() ? 'グループのコードを入れてください。' : v.length !== 12 ? 'コードは12文字です。もう一度見比べてください。' : '') : (v ? '' : 'グループの名前を入れてください。');
    if (bad) { say(bad); first.focus(); return; }
    bad = nameProblem(name); if (bad) { say(bad); mine.focus(); return; }
    var form = page, from = opener;
    act(function () {
      return Sync.api('POST', join ? 'rpc/join_cafe_group' : 'rpc/create_cafe_group', join ? { p_code: v, p_display: name } : { p_name: v, p_display: name }).catch(function (e) {
        if (join || !e || !e.net) throw e;
        show(); throw new Error('通信が途中で切れました。グループは、もうできているかもしれません。閉じて、「グループ」の欄を確かめてください。');   // 押し直すと、同じ名前のグループが2つできる
      }).then(function (r) {
        if (!r || !r.ok) {
          throw new Error({ bad_code: 'このコードのグループは見つかりませんでした。作った人に、今のコードを聞いてください。', try_tomorrow: 'コードを試せるのは、1日10回までです。明日また試してください。',
            full: 'このグループは20人で、もういっぱいです。', too_many_groups: '入れるグループは5つまでです。' }[r && r.reason] || 'できませんでした。');
        }
        log(join ? 'join' : 'create');
        return load().then(function () {
          if (page !== form) return;
          page = null; openGroup(r.group_id, from);
          toast(join ? 'グループに入りました' : 'グループを作りました');
        }, function () { if (page === form) { closeSheet(); toast(join ? 'グループに入りました' : 'グループを作りました'); } });   // 入れたが、読み直しだけ失敗: 欄に「読み直す」が出る
      });
    });
  }

  /* グループの中身 */
  function openGroup(id, from) {
    openSheet({ kind: 'group', id: id, code: null }, from);
    var mine = page;
    if (groupOf(id).created_by === uid) getCode(mine, false);
    load().then(function () { if (page === mine && !mine.busy) redrawGroup(); }, function (e) { if (page === mine && !ignorable(e)) say(why(e)); });
  }
  function getCode(mine, renew) {
    return Sync.api('POST', 'rpc/cafe_group_code', { p_group: mine.id, p_renew: renew }).then(function (c) { if (page === mine) { mine.code = c; redrawGroup(); } })
      .catch(function (e) { if (renew) throw e; if (page === mine && !ignorable(e)) { mine.codeErr = true; redrawGroup(); } });
  }
  function redrawGroup() { var top = sheet.scrollTop; drawGroup(); sheet.scrollTop = top; if (page.busy) busy(true); }
  function drawGroup() {
    var g = groupOf(page.id), ms = membersOf(g.id), owner = g.created_by === uid, mine = page;
    var boss = ms.filter(function (m) { return m.user_id === g.created_by; })[0];
    var kids = [mk('p', '', { id: 'gMsg', role: 'alert', style: 'margin:12px 0 0;color:' + RED })];
    kids.push(mk('h2', '友達を呼ぶ', { 'class': 'sec', style: 'margin-top:12px' }));
    if (owner) {
      kids.push(mk('p', mine.code ? showCode(mine.code) : mine.codeErr ? 'コードを読めませんでした。閉じて、もう一度開いてください。' : '…', { 'class': mine.code ? 'gcode' : 'sm' }));
      kids.push(mk('p', 'このコードを友達に送ると、このグループに入れます。知っている人はだれでも入れるので、公開の場所には書かないでください。', { 'class': 'sm', style: 'margin:0' }));
      if (mine.code) kids.push(mk('div', '', { 'class': 'row' }, [
        mk('button', 'コードをコピー', { 'class': 'btn line', type: 'button', onclick: function () { copy(mine.code); } }),
        mk('button', '作り直す', { 'class': 'btn', type: 'button', onclick: function () { if (confirm('コードを作り直します。前のコードでは入れなくなります。今のメンバーは、そのままです。')) act(function () { return getCode(mine, true).then(function () { toast('コードを作り直しました'); }); }); } })
      ]));
    } else kids.push(mk('p', 'コードは、グループを作った' + (boss ? '「' + boss.display_name + '」' : '人') + 'に聞いてください。', { style: 'margin:0' }));

    var n = data.mine.filter(function (x) { return x.group_id === g.id; }).length;
    kids.push(mk('h2', 'あなたが見せている店', { 'class': 'sec' }));
    kids.push(mk('p', n ? n + '軒' : 'まだありません。', { style: 'margin:0' }));
    kids.push(mk('div', '', { 'class': 'row' }, [mk('button', '見せる店を選ぶ', { 'class': 'btn line', type: 'button', onclick: function () { page = null; openSheet({ kind: 'pick', id: g.id }, null); } })]));
    kids.push(mk('h2', 'メンバー', { 'class': 'sec' }));
    ms.forEach(function (m) {
      var self = m.user_id === uid, note = [self ? 'あなた' : '', m.user_id === g.created_by ? '作った人' : ''].filter(Boolean).join('・');
      kids.push(mk('div', '', { 'class': 'gmem' }, [
        mk('span', '', { 'class': 'gname' }, [mk('span', m.display_name), note ? mk('span', note, { 'class': 'sm', style: 'margin-left:8px' }) : null]),
        self ? mk('button', '名前を変える', { 'class': 'btn small', type: 'button', onclick: function () { rename(m); } })
          : owner ? mk('button', '外す', { 'class': 'btn danger small', type: 'button', 'aria-label': m.display_name + 'を外す', onclick: function () { remove(m); } }) : null
      ]));
    });
    kids.push(mk('p', SEEN.replace('ここで決める名前', '上の名前'), { 'class': 'sm', style: 'margin:20px 0 0' }));
    kids.push(mk('div', '', { style: 'margin-top:28px' }, [
      owner ? mk('button', 'グループの名前を変える', { 'class': 'btn block', type: 'button', style: 'margin-bottom:8px', onclick: function () { renameGroup(g); } }) : null,
      mk('button', owner ? 'グループを消す' : 'グループを抜ける', { 'class': 'btn danger block', type: 'button', onclick: function () { leave(g, owner); } })
    ]));
    frame(g.name, kids);
  }
  function copy(c) {
    var ng = function () { say('コピーできませんでした。コードを長押しして選んでください。'); };
    if (!navigator.clipboard) return ng();
    navigator.clipboard.writeText(c).then(function () { say(''); toast('コピーしました'); }, ng);
  }
  /* 変えたあとは必ず読み直し、本当に変わったかを見てから「できました」と出す(サーバーは、変えられなくてもエラーを返さないことがある) */
  function change(send, done, msg) {
    var mine = page;
    act(function () {
      return send().then(load).then(function () {
        if (!done()) throw new Error('まだ変わっていません。もう一度押してください。');
        if (page === mine) redrawGroup();
        toast(msg);
      });
    });
  }
  function rename(m) {
    var v = prompt('グループの中での、あなたの名前(20文字まで)', m.display_name); if (v === null) return;
    v = v.trim(); if (v === m.display_name) return;
    var bad = nameProblem(v) || (v.length > 20 ? '名前は20文字までです。' : ''); if (bad) { say(bad); return; }
    change(function () { return Sync.api('PATCH', 'cafe_group_members?group_id=eq.' + m.group_id + '&user_id=eq.' + uid, { display_name: v }); },
      function () { return membersOf(m.group_id).some(function (x) { return x.user_id === uid && x.display_name === v; }); }, '名前を変えました');
  }
  function renameGroup(g) {
    var v = prompt('グループの名前(30文字まで)', g.name); if (v === null) return;
    v = v.trim(); if (v === g.name) return;
    if (!v || v.length > 30) { say(v ? 'グループの名前は30文字までです。' : 'グループの名前を入れてください。'); return; }
    change(function () { return Sync.api('PATCH', 'cafe_groups?id=eq.' + g.id, { name: v }); }, function () { var x = groupOf(g.id); return x && x.name === v; }, 'グループの名前を変えました');
  }
  function remove(m) {
    var mine = page;
    if (!confirm('「' + m.display_name + '」をグループから外します。この人が見せていた店は、グループから消えます。コードは新しいものに変わります。')) return;
    change(function () { return Sync.api('DELETE', 'cafe_group_members?group_id=eq.' + m.group_id + '&user_id=eq.' + m.user_id).then(function () { mine.code = null; return getCode(mine, false); }); },
      function () { return !membersOf(m.group_id).some(function (x) { return x.user_id === m.user_id; }); }, '「' + m.display_name + '」を外しました');
  }
  function leave(g, owner) {
    if (!confirm(owner ? '「' + g.name + '」を消します。全員が見せていた店が消え、元に戻せません。自分の記録は、それぞれに残ります。'
      : '「' + g.name + '」を抜けます。あなたが見せていた店は、このグループから消えます。自分の記録は残ります。')) return;
    act(function () {
      return Sync.api('DELETE', owner ? 'cafe_groups?id=eq.' + g.id : 'cafe_group_members?group_id=eq.' + g.id + '&user_id=eq.' + uid).then(load).then(function () {
        if (groupOf(g.id)) throw new Error(owner ? 'まだ消えていません。もう一度押してください。' : 'まだ抜けられていません。もう一度押してください。');
        log('leave');
        toast(owner ? 'グループを消しました' : 'グループを抜けました');
      });
    });
  }

  /* ---------- 店を見せる・やめる ---------- */
  function clip(s, n) { return Array.from(String(s || '').trim()).slice(0, n).join(''); }
  function rowsOf(ids) { return data ? data.mine.filter(function (x) { return ids.indexOf(x.share_id) >= 0; }) : []; }
  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    return Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  }
  function row(c, group, id, comment) {
    return { group_id: group, user_id: uid, share_id: id, name: c.name, area: c.area, lat: c.lat, lng: c.lng, osm: c.osm, rating: c.rating, insta: c.insta, web: c.web, comment: comment || null, updated_at: new Date().toISOString() };
  }
  function dropMap() { if (page && page.map) { try { page.map.remove(); } catch (e) { /* もう外れている */ } page.map = null; } }
  function putMap(el, cards, many) { dropMap(); var on = cards.filter(function (c) { return c.lat != null; }); el.hidden = !on.length; if (on.length) page.map = app.map(el, on, many); }

  /* 店の画面の欄。グループに入っていない人には何も出さない */
  function mountDetail(el, id) {
    detail = { el: el, id: id }; drawDetail();
    if (me() && (!data || uid !== me() || (data.groups.length && Date.now() - readAt > 10000))) show();
  }
  function drawDetail() {
    if (!detail || !detail.el.isConnected) return;
    var el = detail.el, id = detail.id; el.textContent = '';
    if (!uid || uid !== me() || !data || !data.groups.length) return;
    var shop = app.shop(id); if (!shop) return;
    var to = data.groups.filter(function (g) { return rowsOf(shop.ids).some(function (x) { return x.group_id === g.id; }); }).map(function (g) { return g.name; });
    el.appendChild(mk('div', '', { 'class': 'row' }, [mk('button', to.length ? '見せる相手・ひとことを変える' : 'グループに見せる', { 'class': 'btn line', type: 'button', onclick: function (e) { openSheet({ kind: 'share', rec: id }, e.currentTarget); } })]));
    if (err) el.appendChild(mk('p', '見せている相手が、今と違うかもしれません。' + err, { 'class': 'sm', style: 'margin:6px 0 0;color:' + RED }));
    if (pending() && shop.ids.some(function (x) { return waiting(uid).dirty.indexOf(x) >= 0; })) el.appendChild(mk('p', '直した内容は、まだ届いていません。友達には、前の内容で見えています。', { 'class': 'sm', style: 'margin:6px 0 0;color:' + RED }));
    if (to.length) el.appendChild(mk('p', to.map(function (n) { return '「' + n + '」'; }).join('') + 'に見せています。', { 'class': 'sm gname', style: 'margin:6px 0 0' }));
  }

  function check(label, sub, on, fn) {
    var i = mk('input', '', { type: 'checkbox' }); i.checked = on;
    i.addEventListener('change', function () { page.touched = true; fn(i.checked); });
    return mk('label', '', { 'class': 'gcheck' }, [i, mk('span', '', { 'class': 'gname' }, [mk('span', label), sub ? mk('span', sub, { 'class': 'sm', style: 'display:block' }) : null])]);
  }

  /* そのグループに今出ている、ひとこと。見せていなければ空 */
  function wordIn(rows, g) { var o = rows.filter(function (x) { return x.group_id === g && x.comment; })[0]; return o ? o.comment : ''; }
  /* 1軒分: 相手とひとことを選び、友達に見える形を確かめてから見せる */
  function drawShare() {
    var p = page, shop = app.shop(p.rec), c = shop.card, now = rowsOf(shop.ids);
    var had = data.groups.filter(function (g) { return now.some(function (x) { return x.group_id === g.id; }); }).map(function (g) { return g.id; });
    p.to = had.slice(); if (!had.length && data.groups.length === 1) p.to = [data.groups[0].id];
    var old = now.filter(function (x) { return x.comment; })[0], who = mk('span', '', { 'class': 'gname' }), said = mk('p', '', { 'class': 'gname', style: 'margin:8px 0 0' });
    var text = mk('textarea', '', { id: 'gWord', rows: '3', maxlength: '140', 'aria-describedby': 'gWordHint' }); text.value = old ? old.comment : '';
    var words = had.map(function (g) { return wordIn(now, g); }), mixed = words.some(function (w) { return w !== words[0]; });   // グループごとに違うひとことが入っている
    var go = mk('button', '', { 'class': 'btn primary block', type: 'button', style: 'margin-top:12px', onclick: function () { sendShare(p, had, text.value, old ? old.comment : ''); } });
    function redraw() {
      var names = []; data.members.forEach(function (m) { if (m.user_id === uid && p.to.indexOf(m.group_id) >= 0 && names.indexOf(m.display_name) < 0) names.push(m.display_name); });
      who.textContent = names.join('、'); view.hidden = !p.to.length; seen.hidden = !p.to.length;
      said.textContent = clip(text.value, 140); said.hidden = !said.textContent;
      go.textContent = !p.to.length && had.length ? '見せるのをやめる' : had.length ? '変更を保存' : '見せる';
      if (p.to.length && !p.map && place.clientWidth) putMap(place, [c], false);
    }
    text.addEventListener('input', function () { p.touched = true; redraw(); });
    var place = mk('div', '', { 'class': 'gmap' });
    var links = [c.insta ? 'Instagram' : '', c.web ? 'ホームページ' : ''].filter(Boolean).join('、');
    var view = mk('div', '', { 'class': 'gview' }, [
      mk('p', c.name, { 'class': 'gname', style: 'margin:0;font-weight:600;font-size:17px' }), c.area ? mk('p', c.area, { 'class': 'sm', style: 'margin:0' }) : null,
      mk('p', '', { style: 'margin:8px 0 0' }, [who, mk('span', c.rating ? '★' + c.rating.toFixed(1) : '評価なし', { style: 'margin-left:10px' })]), said,
      links ? mk('p', 'お店のリンク: ' + links, { 'class': 'sm', style: 'margin:8px 0 0' }) : null, place]);
    var seen = mk('p', (c.lat != null ? '印が、家など店ではない場所に付いていないか、確かめてください。' : '地図の位置が入っていないので、地図には出ず、一覧にだけ出ます。') + 'あとで店名や星などを直すと、友達に見える内容も変わります。', { 'class': 'sm', style: 'margin:8px 0 0' });
    var kids = [mk('h2', '見せる相手', { 'class': 'sec', style: 'margin-top:20px' })];
    data.groups.forEach(function (g) {
      kids.push(check(g.name, membersOf(g.id).length + '人', p.to.indexOf(g.id) >= 0, function (on) { p.to = p.to.filter(function (x) { return x !== g.id; }); if (on) p.to.push(g.id); redraw(); }));
    });
    kids.push(mk('label', 'ひとこと(なくてもかまいません)', { 'class': 'f', 'for': 'gWord' }), text, mk('p', '140文字まで。記録のメモは、友達には見えません。', { 'class': 'sm', id: 'gWordHint', style: 'margin:6px 0 0' }));
    if (mixed) kids.push(mk('p', '今のひとことは、グループごとに違います。' + had.map(function (g, i) { return '「' + groupOf(g).name + '」は' + (words[i] ? '「' + words[i] + '」' : 'なし'); }).join('、') + '。上の欄を書きかえると、選んだ相手すべてが同じ文になります。書きかえなければ、今のままです。', { 'class': 'sm gname', style: 'margin:6px 0 0' }));
    kids.push(mk('h2', '友達に見える形', { 'class': 'sec' }), view, seen, mk('p', '', { id: 'gMsg', role: 'alert', style: 'margin:12px 0 0;color:' + RED }), go);
    frame('グループに見せる', kids); redraw();
    setTimeout(function () { if (page === p) redraw(); }, 0);      // 地図は、画面に出て大きさが決まってから描く
  }
  function sendShare(p, had, word, first) {
    if (!p.to.length && !had.length) { say('見せる相手を選んでください。'); return; }
    var plan = [{ rec: p.rec, add: p.to.filter(function (g) { return had.indexOf(g) < 0; }), cut: had.filter(function (g) { return p.to.indexOf(g) < 0; }), none: !p.to.length,
      comment: function (rows, g) {                     // 書きかえていなければ、前から見せているグループの分は変えない。この画面で選んでいないグループの分も変えない
        return p.to.indexOf(g) < 0 || (word === first && rows.some(function (x) { return x.group_id === g; })) ? wordIn(rows, g) : clip(word, 140);
      } }];
    send(p, plan, function () { return !p.to.length ? '見せるのをやめました' : had.length ? '変更を保存しました' : 'グループに見せました'; });
  }

  /* まとめて選ぶ: 1つのグループについて、自分の店を並べる。最初は、見せている店だけに印が付いている */
  function drawPick() {
    var p = page, g = groupOf(p.id), shops = app.shops(), here = {}, place = mk('div', '', { 'class': 'gmap tall' });
    // 見せているのに、手元に記録がない店(古い版のアプリで記録を消した、など)。ここに出さないと、やめる方法がなくなる
    var known = {}; shops.forEach(function (s) { s.ids.forEach(function (id) { known[id] = 1; }); });
    data.mine.forEach(function (x) { if (x.group_id === g.id && !known[x.share_id]) shops.push({ rec: 'lost:' + x.share_id, lost: true, ids: [x.share_id], card: { name: x.name, area: x.area, lat: null } }); });
    p.on = {};
    shops.forEach(function (s) { if (rowsOf(s.ids).some(function (x) { return x.group_id === g.id; })) here[s.rec] = p.on[s.rec] = true; });
    var go = mk('button', '', { 'class': 'btn primary block', type: 'button', style: 'margin-top:12px' });
    var note = mk('p', '', { 'class': 'sm', style: 'margin:8px 0 0' }), h = mk('h2', '選んだ店の場所', { 'class': 'sec' });
    function diff() { return { add: shops.filter(function (s) { return p.on[s.rec] && !here[s.rec]; }), cut: shops.filter(function (s) { return !p.on[s.rec] && here[s.rec]; }) }; }
    function redraw() {
      var d = diff(), on = shops.filter(function (s) { return p.on[s.rec]; }), no = on.filter(function (s) { return !s.lost && s.card.lat == null; }).length;
      h.hidden = !on.some(function (s) { return s.card.lat != null; }); note.hidden = !on.length;
      note.textContent = (on.some(function (s) { return s.card.lat != null; }) ? '印が、家など店ではない場所に付いていないか、確かめてください。' : '') + (no ? no + '軒は位置が入っていないので、地図には出ません。' : '');
      go.textContent = [d.add.length ? d.add.length + '軒を新しく見せる' : '', d.cut.length ? d.cut.length + '軒をやめる' : ''].filter(Boolean).join('、') || '変更はありません';
      go.disabled = !d.add.length && !d.cut.length;
      putMap(place, on.map(function (s) { return s.card; }), true);
    }
    go.addEventListener('click', function () {
      var d = diff(), plan = d.add.concat(d.cut).map(function (s) {
        return { rec: s.rec, lost: s.lost && s.ids, add: p.on[s.rec] ? [g.id] : [], cut: p.on[s.rec] ? [] : [g.id], comment: wordIn };   // 新しく見せるグループには、ひとことを空で送る(この画面には出ていないので、黙って渡さない)
      });
      send(p, plan, function () { return d.cut.length && !d.add.length ? d.cut.length + '軒を見せるのをやめました' : '変更を保存しました'; });
    });
    var kids = [mk('p', '「' + g.name + '」に見せる店を選びます。ひとことは、あとで店の画面から書けます。', { 'class': 'gname', style: 'margin:20px 0 8px' })];
    if (!shops.length) kids.push(mk('p', '行った店の記録が、まだありません。', { 'class': 'sm' }));
    shops.forEach(function (s) {
      kids.push(check(s.card.name, s.lost ? '記録が見つからない店。友達には見えています' : [s.card.area, s.card.rating ? '★' + s.card.rating.toFixed(1) : '評価なし'].filter(Boolean).join(' ・ '), !!p.on[s.rec], function (on) { p.on[s.rec] = on; redraw(); }));
    });
    if (shops.length) kids.push(h, place, note, mk('p', '', { id: 'gMsg', role: 'alert', style: 'margin:12px 0 0;color:' + RED }), go);
    frame('見せる店を選ぶ', kids);
    if (shops.length) { redraw(); setTimeout(function () { if (page === p) redraw(); }, 0); }
  }

  /* 選んだとおりにする。plan: [{ rec, add: 足すグループ, cut: やめるグループ, none: 全部やめる, comment }]。やめるほうを先に送り、最後に読み直して確かめる。
     見せる相手の全部ではなく、変えた分だけを受け取る。画面を開いている間に、別の端末でやめた共有を、戻さないため */
  function send(p, plan, done) {
    act(function () {
      function shopOf(x) { return x.lost ? { ids: x.lost } : app.shop(x.rec); }
      var stop = plan.some(function (x) { var s = shopOf(x); return s && rowsOf(s.ids).some(function (o) { return x.none || x.cut.indexOf(o.group_id) >= 0; }); });   // やめる店があり、まだ消せていない
      return Promise.resolve(flushing).then(load).then(function () {      // 相手や中身が変わっているかもしれないので、読み直してから決める
        if (page !== p) return;
        var add = [], cut = [], fresh = {}, want = [], news = false, gone = false;
        plan.forEach(function (x) {                     // いま見せている相手に、変えた分を足し引きする
          var s = shopOf(x), now = s ? rowsOf(s.ids).map(function (o) { return o.group_id; }) : [];
          x.to = x.none ? [] : now.concat(x.add).filter(function (g, i, a) { return a.indexOf(g) === i && x.cut.indexOf(g) < 0; });
        });
        plan.forEach(function (x) { var s = shopOf(x); if (s && !s.ids.length && x.to.length) fresh[x.rec] = newId(); });
        if (Object.keys(fresh).length && !app.setIds(fresh)) throw new Error('この端末に保存できませんでした。');
        plan.forEach(function (x) {
          var s = shopOf(x); if (!s) return;
          var id = s.ids[0], rows = rowsOf(s.ids);
          if (!x.lost || x.to.length) s.ids.forEach(forget);
          if (x.to.some(function (g) { return !rows.some(function (o) { return o.group_id === g; }); })) news = true;
          if (rows.some(function (o) { return x.to.indexOf(o.group_id) < 0; })) gone = true;
          rows.forEach(function (o) { if (x.to.indexOf(o.group_id) < 0 || o.share_id !== id) cut.push(o); });
          if (!x.lost) x.to.forEach(function (g) { add.push(row(s.card, g, id, x.comment(rows, g))); });
          want.push({ ids: s.ids, to: x.to });
        });
        stop = cut.length > 0;
        return each(cut, function (o) { return Sync.api('DELETE', 'cafe_shared_shops?user_id=eq.' + uid + '&group_id=eq.' + o.group_id + '&share_id=eq.' + o.share_id); })
          .then(function () { stop = false; return add.length ? Sync.api('POST', 'cafe_shared_shops?on_conflict=group_id,user_id,share_id', add) : null; })
          .then(load).then(function () {
            var ok = want.every(function (w) { var got = rowsOf(w.ids).map(function (x) { return x.group_id; }).sort().join(); return got === w.to.slice().sort().join(); });
            if (!ok) throw new Error('まだ選んだとおりになっていません。もう一度押してください。');
            shopsAt = 0;                                  // 地図のほうも、次に開いたら読み直す
            flush();                                     // 残しておいた「直した内容を送る予定」を片づける
            if (news) log('share');
            if (gone) log('unshare');
            if (page === p) { var m = done(); closeSheet(); if (p.kind === 'pick') openGroup(p.id, null); toast(m); }
          });
      }).catch(function (e) {
        if (stop && !ignorable(e)) { var x = new Error('まだ消えていません。友達には見えたままです。' + (e.net ? 'つながる場所で、もう一度押してください。' : 'もう一度押してください。')); throw x; }
        throw e;
      });
    });
  }
  function each(list, fn) { return list.reduce(function (q, x) { return q.then(function () { return fn(x); }); }, Promise.resolve()); }

  /* ---------- あとで伝える一覧 ----------
     { アカウント: { gone: { 番号: 1 }, dirty: { 番号: 1 } } }。gone: 記録を消した店 / dirty: 中身を直した店 */
  var QKEY = 'cafe-note-share-queue', snap = {}, flushing = null, timer = null, told = false;
  /* memQ: 端末の空きがなくて書けなかったときの一覧。アプリを開いている間だけ、メモリに持つ / failed: 前の送信が失敗した */
  var memQ = null, failed = false;
  function storedQ() { try { return JSON.parse(localStorage.getItem(QKEY)) || {}; } catch (e) { return {}; } }
  function readQ() {                                    // 端末にある分(もう1つのタブが足した分も)と、メモリにある分を合わせる
    var q = storedQ();
    if (memQ) Object.keys(memQ).forEach(function (w) { var m = q[w] = q[w] || { gone: {}, dirty: {} }; Object.assign(m.gone, memQ[w].gone); Object.assign(m.dirty, memQ[w].dirty); });
    return q;
  }
  function writeQ(q) { try { if (Object.keys(q).length) localStorage.setItem(QKEY, JSON.stringify(q)); else localStorage.removeItem(QKEY); return true; } catch (e) { return false; } }
  function editQ(who, fn) {
    var q = readQ(), m = q[who] || { gone: {}, dirty: {} }; fn(m);
    if (Object.keys(m.gone).length || Object.keys(m.dirty).length) q[who] = m; else delete q[who];
    if (writeQ(q)) { memQ = null; return; }
    /* 書けなくても、済んだ分だけは端末から外す(外すだけなら、必ず小さくなるので書ける)。
       残すと、見せ直した店を、次に開いたとき「消した店」として消してしまう */
    var left = storedQ();
    Object.keys(left).forEach(function (w) {
      ['gone', 'dirty'].forEach(function (k) { Object.keys(left[w][k]).forEach(function (id) { if (!q[w] || !q[w][k][id]) delete left[w][k][id]; }); });
      if (!Object.keys(left[w].gone).length && !Object.keys(left[w].dirty).length) delete left[w];
    });
    writeQ(left);
    /* メモリに持つのは、端末に書けなかった分だけ。全部を写すと、もう1つのタブで済んだ分まで、あとで送ってしまう */
    Object.keys(q).forEach(function (w) { ['gone', 'dirty'].forEach(function (k) { Object.keys(q[w][k]).forEach(function (id) { if (left[w] && left[w][k][id]) delete q[w][k][id]; }); }); });
    memQ = q;
  }
  function waiting(who) { var q = who && readQ()[who]; return q ? { gone: Object.keys(q.gone), dirty: Object.keys(q.dirty).filter(function (id) { return snap[id]; }) } : { gone: [], dirty: [] }; }
  /* 同期の欄に出す説明。友達にまだ前の内容が見えている間は、「同期済み」の代わりにこれを出す */
  function pending() {
    var w = waiting(me()); if (!(failed || memQ) || !(w.gone.length + w.dirty.length)) return '';
    return (w.gone.length ? '消した店が' + w.gone.length + '軒、グループの友達にはまだ見えています。' : '') +
      (w.dirty.length ? '直した店が' + w.dirty.length + '軒、グループの友達には、まだ前の内容で見えています。' : '') +
      (memQ ? 'この端末の空きがないので、届くまでアプリを閉じないでください。' : 'つながったときに、自動で送り直します。');
  }
  /* 店を選び直したとき。「消す予定」は取り消すが、「直した内容を送る予定」は残す(このあとの送信に失敗しても、送り直せるように) */
  function forget(id) { editQ(uid, function (m) { if (m.gone[id]) { delete m.gone[id]; m.dirty[id] = 1; } }); }
  function takeSnap() { var o = {}; if (app.hasIds()) app.shops().forEach(function (s) { s.ids.forEach(function (id) { if (!o[id]) o[id] = JSON.stringify(s.card); }); }); return o; }
  /* 記録を保存したあとに呼ぶ。byUser が false(同期で届いた変更)のときは、消えた店だけ一覧に入れない(消した端末のほうが伝える)。
     中身の変更は、2台の記録がそろって初めて平均の星が決まることがあるので、届いた側からも伝える */
  function saved(byUser) {
    if (!app) return;
    var old = snap, who = Sync.owner(); snap = takeSnap();
    if (!who) return;
    var gone = byUser ? Object.keys(old).filter(function (id) { return !snap[id]; }) : [], dirty = Object.keys(snap).filter(function (id) { return old[id] && old[id] !== snap[id]; });
    if (!gone.length && !dirty.length) return;
    editQ(who, function (m) { gone.forEach(function (id) { m.gone[id] = 1; delete m.dirty[id]; }); dirty.forEach(function (id) { m.dirty[id] = 1; }); });
    told = false; clearTimeout(timer); timer = setTimeout(flush, 1000);
  }
  function flush() {
    var who = me(); if (!who || flushing) return flushing || Promise.resolve();
    if (memQ) editQ(who, function () {});               // 空きができていれば、ここで端末に書ける
    var w = waiting(who), gone = w.gone, dirty = w.dirty;
    if (!gone.length && !dirty.length) { failed = false; return Promise.resolve(); }
    flushing = each(gone, function (id) {
      return Sync.api('DELETE', 'cafe_shared_shops?user_id=eq.' + who + '&share_id=eq.' + id).then(function () { editQ(who, function (m) { delete m.gone[id]; }); });
    }).then(function () {
      return each(dirty, function (id) {
        var was = snap[id]; if (!was) return null;
        var c = JSON.parse(was); c.updated_at = new Date().toISOString();
        return Sync.api('PATCH', 'cafe_shared_shops?user_id=eq.' + who + '&share_id=eq.' + id, c).then(function () { if (snap[id] === was) editQ(who, function (m) { delete m.dirty[id]; }); });
      });
    }).then(function () {
      flushing = null; readAt = 0;
      var rest = waiting(who); failed = rest.gone.length + rest.dirty.length > 0;   // 送っている間に、また直した店がある
      if (failed) { clearTimeout(timer); timer = setTimeout(flush, 1000); }
      Sync.redraw(); if (data && data.groups.length) show();
    }, function (e) {
      flushing = null; if (ignorable(e) || e.status === 404) return;
      failed = true; Sync.redraw(); drawDetail();
      if (!told && pending()) { told = true; toast(waiting(who).gone.length ? '消した店が、グループの友達にはまだ見えています' : '直した内容は、グループの友達にまだ届いていません'); }
    });
    return flushing;
  }

  /* ---------- 見せている店と、自分の記録の照合 ----------
     送る予定が失われると(空きがないまま終了した、など)、友達には前の内容が見え続ける。そこで、起動のあと1回だけ見比べる。
     呼ばれるのは、同期が成功したときだけ。同期できていない端末では、まだ届いていない記録を「消した」と間違えるため */
  var checked = null, checking = false, lost = {};      // checked: 見比べ終わったアカウント / lost: 記録が見つからなかった店の番号
  function synced() {
    var who = me(); if (!who || !app || checking || checked === who) return;
    checking = true;
    Promise.resolve(flushing).then(load).then(function () {
      if (who !== uid || who !== me() || !data) return;
      snap = takeSnap(); lost = {};
      var q = waiting(who), late = {};
      data.mine.forEach(function (x) {
        if (q.gone.indexOf(x.share_id) >= 0) return;    // これから消す店
        if (!snap[x.share_id]) lost[x.share_id] = 1;
        else if (differs(x, JSON.parse(snap[x.share_id]))) late[x.share_id] = 1;
      });
      checked = who; drawBox();
      var n = lostShops().length; if (n) toast('記録が見つからない店が' + n + '軒、友達に見えています。統計の画面で確かめられます');
      if (Object.keys(late).length) { editQ(who, function (m) { Object.assign(m.dirty, late); }); return flush(); }
    }).catch(function () { /* 次に同期できたとき、もう一度見比べる */ }).then(function () { checking = false; });
  }
  function reread() { if (app) snap = takeSnap(); }     // もう1つのタブで保存された記録を読み直したとき
  function differs(x, c) {                              // 店名・位置・星。数字は、サーバーで丸まる分の差を見ない
    function far(a, b, d) { return a == null || b == null ? (a == null) !== (b == null) : Math.abs(a - b) > d; }
    return x.name !== c.name || far(x.lat, c.lat, 1e-6) || far(x.lng, c.lng, 1e-6) || far(x.rating, c.rating, 0.05);
  }
  /* 記録が見つからない店を、1軒ずつにまとめる。あとから記録が届いた店は外す */
  function lostShops() {
    var by = {}; if (!data || checked !== uid) return [];
    data.mine.forEach(function (x) { if (lost[x.share_id] && !snap[x.share_id]) (by[x.share_id] = by[x.share_id] || { id: x.share_id, name: x.name, area: x.area, to: [] }).to.push((groupOf(x.group_id) || {}).name || ''); });
    return Object.keys(by).map(function (k) { return by[k]; });
  }
  function drawLost() {
    var p = page, list = lostShops(), on = {};
    var go = mk('button', '', { 'class': 'btn primary block', type: 'button', style: 'margin-top:12px' });
    function redraw() { var n = Object.keys(on).filter(function (k) { return on[k]; }).length; go.textContent = n ? n + '軒の共有をやめる' : '共有をやめる店を選んでください'; go.disabled = !n; }
    go.addEventListener('click', function () {
      act(function () {
        return load().then(function () {
          if (page !== p) return;
          var still = lostShops().map(function (s) { return s.id; }), ids = Object.keys(on).filter(function (k) { return on[k] && still.indexOf(k) >= 0; });   // 画面を開いている間に記録が届いた店は、やめない
          return each(ids, function (id) { return Sync.api('DELETE', 'cafe_shared_shops?user_id=eq.' + uid + '&share_id=eq.' + id); }).then(load).then(function () {
            if (rowsOf(ids).length) throw new Error('まだ消えていません。友達には見えたままです。もう一度押してください。');
            shopsAt = 0; if (ids.length) log('unshare');
            if (page === p) { closeSheet(); toast(ids.length ? ids.length + '軒の共有をやめました' : '記録が見つかったので、共有はそのままです'); }
          });
        });
      });
    });
    var kids = [mk('p', '友達に見えているのに、この端末に記録がない店です。消した店なら、選んで共有をやめられます。', { style: 'margin:20px 0 8px' }),
      mk('p', '別の端末で書いて、まだ同期していない店かもしれません。その場合は選ばずに、その端末で同期してください。', { 'class': 'sm', style: 'margin:0 0 8px' })];
    list.forEach(function (s) { kids.push(check(s.name, [s.area, s.to.map(function (n) { return '「' + n + '」'; }).join('') + 'に見せています'].filter(Boolean).join(' ・ '), false, function (v) { on[s.id] = v; redraw(); })); });
    kids.push(mk('p', '', { id: 'gMsg', role: 'alert', style: 'margin:12px 0 0;color:' + RED }), go);
    frame('記録が見つからない店', kids); redraw();
  }

  window.Groups = {
    init: function (o) {
      box = o.box; sheet = o.sheet; toast = o.toast; app = o.app; onFriends = o.onFriends || onFriends; box.hidden = true; snap = takeSnap();
      failed = true;                   // 前に送れなかった分が残っていれば、送り終わるまで知らせる
      var seen = me();
      Sync.onChange(function () {                       // ログイン・ログアウトしたら、前の人のグループを画面に残さない
        var now = me(); if (now === seen) return; seen = now;
        if (now && o.visible()) show(); else reset(null);
        onFriends();
      });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && page) closeByUser(); });
      window.addEventListener('online', flush);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') flush(); });
      setInterval(function () { if (document.visibilityState === 'visible') flush(); }, 60000);
      setTimeout(flush, 3000);          // 前に送れなかった分。先に同期が済むように、少し待つ
    },
    show: show, friends: friends, loadFriends: loadFriends, saved: saved, mountDetail: mountDetail, pending: pending, retry: flush, synced: synced, reread: reread
  };
})();
