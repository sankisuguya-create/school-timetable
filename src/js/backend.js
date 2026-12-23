/* 置き場所の継ぎ目。**画面はどちらで動いているかを知らない。**

     手元（ブラウザで dist/index.html を開く）  … localStorage
     本番（Apps Script のウェブアプリ）        … シート

   画面は今までどおり、メモリの db を見て同期に描く。
   本番でも**週を1回読んでメモリに持ち、書き込みは差分を貯めてまとめて送る**。
   1コマ打つたびにサーバを待つ作りにすると、校内の回線では打鍵が止まる。

   時刻（勝ち負けを決める値）は**サーバが打ったものが正**。
   送ったあとに戻ってきた時刻で、手元の控えを直す。 */
const Backend = (function(){

  const onGas = typeof google !== "undefined" && google.script && google.script.run;

  /* **まだ送っていないコマの「場所」だけを覚える。中身は覚えない。**
     打鍵のたびに中身を積むと、1コマ書くだけで何十件も送ることになる。
     送る直前に、そのとき画面が持っている中身を読んで1件にまとめる。 */
  let dirty = {};        /* "層|対象|曜日|時程" → {layer,target,d,slot} */
  let dirtyN = 0;
  /* **いま送っている途中のぶん。** 成功が返るまで、ここに中身ごと置いておく。
     前は送り始めた時点で dirty から外していたので、返事が来る前に画面を
     閉じられると、そのぶんが控えにも残らないまま消えていた。
     控えは「まだシートに入っていないもの」を全部持っていなければ意味がない。 */
  let inflight = {};     /* 送った回ごとの id → [patch, …] */
  let flightId = 0;
  let timer = 0;
  let sending = false;
  let editEpoch = 0;
  let acknowledged = false;
  /* **この画面で1コマでも書いて、まだ入っていないか。**
     開いただけの人を「未保存」にしないために、acknowledged とは別に持つ
     （acknowledged は立ち上がりが false なので、開いた瞬間から未保存に見える）。
     手元でも本番でも同じに動く ── 未保存の数はシートへ送るぶんしか数えないので、
     手元では always 0 になり、画面の合図に使えない。 */
  let touched = false;
  const flushWaiters = [];
  let notify = () => {};
  let onDirty = () => {};   /* 未保存の数が変わったら画面に知らせる */
  let lastErr = "";

  /* **競合して書けなかったぶん。捨てない。**
     dirty へ戻すと、同じ expectedAt でいつまでも競合し続ける。
     窓の返事が出るまで、送ろうとした中身ごとここに置く。 */
  let held = [];
  let onConflict = () => {};

  /* ── 共通 ────────────────────────────────────── */

  const isGas = () => !!onGas;
  const setNotifier = fn => { notify = fn; };

  /* 1コマ変わった。**場所を覚えるだけで、まだ送らない。**
     手元（localStorage）はそのつど丸ごと書き出しているので、
     ここで覚えるのは本番のシートへ送るぶん。 */
  /* baseAt ＝ **直す前に、そのコマがサーバで持っていた時刻。**
     呼ぶ側（writecell.js の writeCell）が、書き替える前に読んで渡す。
     ここで読むのでは遅い。空にする操作では、もうコマが消えている。

     いちど覚えたら、同じコマを続けて直しても**上書きしない**。
     打鍵のたびに更新すると、物差しが自分の打鍵に追従して、競合を見逃す。 */
  /* where ＝ そのコマがある年度と週。**渡さなければ、いま開いている週。**
     競合したぶんを入れ直すときは、別の週のコマかもしれない。
     いまの週として覚えると、別の週のコマを書き替えてしまう。 */
  /* wasTitle ＝ 直す前に、その棚に入っていた題名。**たんぽぽの提出を覆すかを
     決めるのに要る**（→ store.js markTpEdited ・ tanpopo.js tpAffected）。
     渡さなかった呼び出しは、今までどおり層だけで決める（覆す側へ倒す）。 */
  function cellChanged(layer, target, d, slotId, baseAt, where, wasTitle){
    acknowledged = false;
    touched = true;
    editEpoch++;
    /* **どの年度のコマかで書き出す年度が決まる。** いま開いている週とは限らない
       （競合の入れ直し・行事取り込みは別の年度のコマを触りうる） */
    markYearDirty(where ? where.year : fy());
    if(typeof markTpEdited === "function")
      markTpEdited(layer, target, where, d, slotId, wasTitle);
    if(!onGas) return;
    const yr = where ? String(where.year) : fy();
    const mo = where ? where.monday : wkKey();
    const k = [layer, target || "", yr, mo, d, slotId].join("|");
    if(!dirty[k]){ dirty[k] = {layer, target:target || "", year:yr,
                               monday:mo, d, slot:slotId,
                               baseAt: +baseAt || 0}; dirtyN++; }
    onDirty(unsaved(), lastErr);
    persistSoon();
    schedule();
  }

  /* **打鍵では送らない。** 手が止まってしばらく経ってから、念のため送る。
     ふだんは「保存」を押したとき・週や画面を変えたとき・閉じるときに送る。 */
  function schedule(){ retry(180000); }        /* 3分。取りこぼしの受け皿 */
  function retry(ms){
    clearTimeout(timer);
    timer = setTimeout(() => flush(), ms);
  }

  /* ── 競合したぶん ───────────────────────────
     サーバは、古い状態からの保存をコマ単位で止めて conflicts で返す
     （→ gas/Store.gs writeCells）。**止まったことを画面に伝えないと、
     教師は書けたつもりで書けていないまま週を進める。** */
  const cfKey = q => [q.date, q.slot, q.layer, q.target || ""].join("|");

  /* その日付が、どの年度・どの週・週の何日目かを出す。
     競合は、いま開いている週のものとはかぎらない（週を移るときに送るため）。 */
  function locOf(dateISO){
    const dt = parseISO(dateISO);
    if(!dt) return null;
    const off = (dt.getDay() + 6) % 7;            /* 月曜を 0 にする */
    const monday = iso(addDays(dt, -off));
    /* 週をまたいでも、月曜の年度へまとめる。3月30日の週は4月1日も前年度の週案。 */
    const monYear = +monday.slice(0, 4), monMonth = +monday.slice(5, 7);
    return {year: monYear - (monMonth <= 3 ? 1 : 0), monday, d: off};
  }

  function takeConflicts(list, sent){
    if(!list || !list.length) return;
    for(const c of list){
      const loc = locOf(c.date);
      if(!loc) continue;                          /* 日付が読めない。捨てずに飛ばす */
      held.push({c, q: (sent || {})[cfKey(c)] || null, loc});
    }
    persistPending();
    onConflict(held.slice());
  }
  const heldCells = () => held.slice();
  const dropHeld = list => {
    held = list ? held.filter(h => !list.includes(h)) : [];
    persistPending(); onDirty(unsaved(), lastErr);
  };

  /* **競合したあとは、その週を必ず読み直す。**
     読み直さずに送り直すと、見ていない変更をもう一度潰しにいくことになる。 */
  function reloadWeek(list, after){
    if(!onGas) return after();
    for(const h of (list || []))
      for(const t of allTargets())
        delete loadedWeek[weekTag(t, String(h.loc.year), h.loc.monday)];
    for(const t of allTargets()) delete loadedWeek[weekTag(t)];
    ready(after);
  }

  /* 送る直前に、いま画面が持っている中身を読んで1コマ1件にする。 */
  function patchOf(m){
    const w = (db.years[String(m.year)] || {weeks:{}}).weeks[m.monday];
    const bank = !w ? null
               : m.layer === "school" ? w.school
               : m.layer === "grade"  ? (w.grade[m.target]   || {})
               : m.layer === "special"? (w.special[m.target] || {})
               :                        (w.home[m.target]    || {});
    const e = bank ? bank[ck(m.d, m.slot)] : null;
    const p = m.monday.split("-");
    const date = iso(new Date(+p[0], +p[1] - 1, +p[2] + m.d));
    return {date, slot:m.slot, layer:m.layer, target:m.target,
            title:   e ? e.title : "",
            note:    e ? e.note  : "",
            subject: e ? (e.subject || "") : "",
            sp:      e ? (e.sp || "")      : "",
            short:   e ? (e.short || "")   : "",
            u:       e ? (e.u || "")       : "",
            remove:  !e,
            /* **この編集を始めたとき、自分が知っていたサーバの更新時刻。**
               サーバは、いまシートに入っている時刻とこれを見比べる。
               違えば、そのあいだに誰かが書いている（競合）。

               手元で打った時刻（at）ではない。**打つたびに at は進むので、
               それを送ると必ず食い違い、全部が競合になる。**
               直す前に控えた値（baseAt）を使う。コマを空にしたときは
               もう中身が無いので、控えておかないと物差しが消える。 */
            expectedAt: +m.baseAt || 0};
  }

  /* 貯めたぶんを送る。after は送り終わってから呼ぶ（押した手ごたえを返すため）。 */
  function flush(after){
    if(after) flushWaiters.push(after);
    if(sending) return;
    const finishFlush = (ok, record = true) => {
      if(record){ acknowledged = ok; if(ok) touched = false; }
      onDirty(unsaved(), lastErr);
      for(const fn of flushWaiters.splice(0)) fn(ok);
    };
    if(!onGas || !dirtyN){
      lastErr = "";
      return finishFlush(!held.length, acknowledged || flushWaiters.length > 0);
    }
    const batch = dirty;
    dirty = {}; dirtyN = 0; sending = true;
    /* **どのコマを、どの中身で送ったかを覚えておく。**
       競合が返ってきたとき、返ってくるのは「いまシートに入っているもの」だけ。
       自分が入れようとした中身は、こちらで持っていないと出せない。 */
    const byYear = {}, sent = {};
    for(const k in batch){
      const m = batch[k];
      const q = patchOf(m);
      sent[cfKey(q)] = q;
      (byYear[m.year] || (byYear[m.year] = [])).push(q);
    }
    /* ふつうは1年度ぶん。年度をまたいで直したときだけ2回に分かれる */
    const years = Object.keys(byYear);
    let left = years.length, bad = false;
    const t0 = Date.now();
    for(const y of years){
      /* **送るぶんを、成功が返るまで控えの側にも置いておく。**
         返事が来る前に画面を閉じられても、次に開いたときに送り直せる */
      const id = ++flightId;
      inflight[id] = byYear[y];
      persistPending();
      google.script.run
        .withSuccessHandler(res => {
          editEpoch++;
          delete inflight[id];            /* シートに入った。控えから外してよい */
          noteTime(res, Date.now() - t0);
          applyServerTimes(res && res.at);
          takeConflicts(res && res.conflicts, sent);
          /* **シートが書き込めないと判断したコマは、黙って置かない。**
             時程表から外れた時程など、どの面にも出ないものは捨てられるが、
             何が起きたかは本人に知らせる（次に読み直したときに消える） */
          if(res && res.invalid && res.invalid.length)
            notify("<b>書き込めなかったコマが " + res.invalid.length
                 + " 個ある</b>（" + escText(String(res.invalid[0].why)) + "）");
          if(!--left){ sending = false; lastErr = bad ? lastErr : ""; }
          onDirty(unsaved(), lastErr);
          persistPending();
          if(!left){
            if(!bad && dirtyN) flush();
            else finishFlush(!bad && !unsaved());
          }
        })
        .withFailureHandler(err => {
          bad = true;
          delete inflight[id];
          /* 送れなかったぶんは捨てない。次の保存でもう一度送る */
          for(const k in batch) if(String(batch[k].year) === String(y)){
            if(!dirty[k]){ dirty[k] = batch[k]; dirtyN++; }
          }
          lastErr = err && err.message ? err.message : "通信できない";
          notify("<b>保存できていない</b>（" + escText(lastErr) + "）。もう一度「保存」を押す");
          if(!--left) sending = false;
          onDirty(unsaved(), lastErr);
          persistPending();
          if(!left) finishFlush(false);
        })
        .apiWriteCells(+y, byYear[y]);
    }
    /* **送り始めても、入っていない数は減らさない。** 減らすと、押した直後に
       「保存ずみ」と出て、そこで閉じた人は入ったと思ってしまう */
    onDirty(unsaved(), lastErr);
  }
  /* ── 送れないまま閉じられたぶんを持ち越す ────────
     送っている途中で画面を閉じられると、シートに入らないまま消える。
     手元（localStorage）には中身が残るが、次に開いたときシートの側を
     読み直すので、**シートに無いものは上書きされて消える。**

     だから、まだ送っていないコマは**中身ごと**この端末に控えておき、
     次に開いたときに送り直す。送れたら控えを捨てる。 */
  function tabId(){
    const k = KEY + "/pending-tab";
    try{
      let id = sessionStorage.getItem(k);
      if(!id){
        id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
        sessionStorage.setItem(k, id);
      }
      return id;
    }catch(e){ return "fallback"; }
  }
  const TAB = tabId();
  const PEND = KEY + "/pending/" + TAB;
  const HELD = KEY + "/conflicts/" + TAB;
  const LEGACY_PEND = KEY + "/pending";
  const LEGACY_HELD = KEY + "/conflicts";
  let pendT = 0;
  function savedList(key, legacy){
    try{
      const v = JSON.parse(localStorage.getItem(key) || "null");
      if(Array.isArray(v)) return v;
      const old = JSON.parse(localStorage.getItem(legacy) || "[]");
      if(Array.isArray(old) && old.length){
        localStorage.setItem(key, JSON.stringify(old));
        localStorage.removeItem(legacy);
        return old;
      }
    }catch(e){}
    return [];
  }

  /* 控えに書く中身。**まだ送っていないぶんと、送っている途中のぶんの両方。**
     同じコマが両方にあれば、いま画面が持っているほう（dirty）が正しい。 */
  function pendingNow(){
    const seen = {}, out = [];
    for(const k in dirty){
      const q = patchOf(dirty[k]);
      seen[[q.layer, q.target, q.date, q.slot].join("|")] = 1;
      out.push(q);
    }
    for(const id in inflight)
      for(const q of inflight[id])
        if(!seen[[q.layer, q.target, q.date, q.slot].join("|")]) out.push(q);
    return out;
  }
  function persistPending(){
    if(!onGas) return;
    try{
      const list = pendingNow();
      if(held.length) localStorage.setItem(HELD, JSON.stringify(held));
      else localStorage.removeItem(HELD);
      if(list.length) localStorage.setItem(PEND, JSON.stringify(list));
      else localStorage.removeItem(PEND);
    }catch(e){}                 /* 控えられなくても、いまの保存は止めない */
  }
  const persistSoon = () => { clearTimeout(pendT); pendT = setTimeout(persistPending, 900); };

  /* **まだシートに入っていないものの件数。** 送り待ち・送り途中・
     前に閉じたときの持ち越し・競合で止まっているものを、
     同じコマは1つとして数える（週案に小さく出す印に使う） */
  function pendingCount(){
    const seen = {};
    let n = 0;
    const add = q => {
      if(!q || q.date === undefined) return;
      const k = cfKey(q);
      if(seen[k]) return; seen[k] = 1; n++;
    };
    for(const q of pendingNow()) add(q);
    for(const q of savedList(PEND, LEGACY_PEND)) add(q);
    for(const q of savedList(HELD, LEGACY_HELD)) add(q && q.c ? q.c : q);
    for(const h of held) add(h.c);
    return n;
  }

  /* 前に閉じたときの持ち越しを送る。**週を読み直す前に送る。**
     あとから送ると、読み直しで消えた中身を送ることになる。 */
  function sendPending(after){
    if(!onGas) return after();
    const list = savedList(PEND, LEGACY_PEND);
    if(!list.length) return after();
    const byYear = {};
    for(const q of list){
      const loc = locOf(q.date);
      if(!loc) continue;
      (byYear[loc.year] || (byYear[loc.year] = [])).push(q);
    }
    if(!Object.keys(byYear).length) return after();
    let left = Object.keys(byYear).length;
    /* **送れなかったぶんは捨てない。** 前はここで控えを消していた。
       消したあとに週を読み直すので、閉じる直前に書いたコマが、
       翌朝の通信1回のつまずきで**永久に消えていた**。控えが要るのは
       まさにこの事故のためなので、送れたものだけを控えから外す。 */
    const leftOver = [];
    const done = () => {
      if(--left) return;
      try{
        if(leftOver.length) localStorage.setItem(PEND, JSON.stringify(leftOver));
        else localStorage.removeItem(PEND);
        if(held.length) localStorage.setItem(HELD, JSON.stringify(held));
      }catch(e){}
      onDirty(unsaved(), lastErr);   /* 持ち越しが減ったので、控えの知らせも直す */
      after();
    };
    for(const y in byYear)
      (function(y, list){
        google.script.run
          /* 持ち越しも競合しうる（閉じているあいだに誰かが直した）。
             **ここで黙って捨てると、閉じる前に書いたぶんが消える。** */
          .withSuccessHandler(res => {
            const sent = {};
            for(const q of list) sent[cfKey(q)] = q;
            takeConflicts(res && res.conflicts, sent);
            done();
          })
          .withFailureHandler(() => {
            /* 控えに残すだけでなく、いまの送り待ちにも積む。
               次に「保存」を押したときに、これも一緒に出ていく */
            for(const q of list){
              leftOver.push(q);
              const d = String(q.date).split("-");
              const mon = iso(mondayOf(new Date(+d[0], +d[1] - 1, +d[2])));
              const dd = Math.round((parseISO(q.date) - parseISO(mon)) / 86400000);
              const k = [q.layer, q.target || "", y, mon, dd, q.slot].join("|");
              if(!dirty[k]){
                dirty[k] = {layer:q.layer, target:q.target || "", year:+y,
                            monday:mon, d:dd, slot:q.slot,
                            baseAt: +q.expectedAt || 0};
                dirtyN++;
              }
            }
            onDirty(unsaved(), lastErr);
            notify("<b>前に閉じたときのぶんを送れなかった</b>（" + list.length
                 + " コマ）。もう一度「保存」を押す");
            done();
          })
          .apiWriteCells(+y, list);
      })(y, byYear[y]);
  }

  /* **まだシートに入っていないコマの数。** 送っている途中のぶんも数える。
     数えないと、押した直後に「保存ずみ」と出てしまい、
     そこで閉じた人は入ったと思ってしまう。 */
  const unsaved = () => {
    let n = dirtyN + held.length;
    for(const id in inflight) n += inflight[id].length;
    return n;
  };

  /* **「変更を破棄」。まだシートに入っていない自分のぶんを全部捨てて、
     触った週を読み直す**（マージでシートの中身に戻る ── 未送信のある対象は
     上書きしない決まりなので、捨てきったあと読むと必ずシート側になる）。
     送っている途中のぶんだけは届くことがある ── 届いたぶんはシートに
     入るので、読み直した紙には自分の中身が出る（捨てたと見えないが、
     他人の書き込みを潰すことはない）。
     手元（localStorage）では書いた時点で中身になっているので、
     捨てるべき「未送信ぶん」は無く、控えの掃除だけする。 */
  function discardChanges(after){
    const list = [], seen = {};
    const pushLoc = l => {
      const k = l.year + "|" + l.monday;
      if(!seen[k]){ seen[k] = 1; list.push({loc:l}); }
    };
    for(const k in dirty) pushLoc({year:dirty[k].year, monday:dirty[k].monday});
    for(const h of held) pushLoc(h.loc);
    for(const id in inflight)
      for(const q of inflight[id]){ const l = locOf(q.date); if(l) pushLoc(l); }
    const had = unsaved();
    dirty = {}; dirtyN = 0;
    held = [];
    for(const id in inflight) delete inflight[id];
    touched = false; lastErr = "";
    clearTimeout(timer);              /* 3分の見回しに残らせない */
    persistPending();                 /* 端末の控えも消える（PEND/HELD） */
    onDirty(unsaved(), lastErr);
    onConflict([]);
    const done = () => { if(after) after(had); };
    if(!onGas) return done();
    reloadWeek(list, done);
  }
  const setDirtyWatcher = fn => { onDirty = fn; fn(unsaved(), lastErr); };
  const setConflictWatcher = fn => { onConflict = fn; };

  /* サーバが打った時刻で手元の控えを直す。
     教師それぞれの PC の時計で勝ち負けを決めると、時計が進んでいる人が always 勝つ。 */
  function applyServerTimes(at){
    if(!at) return;
    for(const k in at){
      const p = k.split("|");            /* 日付|時程|層|対象 */
      for(const m of Object.values(dirty)){
        const q = patchOf(m);
        if(cfKey(q) === k) m.baseAt = at[k];
      }
      const loc = locOf(p[0]);
      const w = loc && ((db.years[String(loc.year)] || {}).weeks || {})[loc.monday];
      if(!w) continue;
      const key = ck(loc.d, p[1]);
      const bank = p[2] === "school" ? w.school
                 : p[2] === "grade"  ? w.grade[p[3]]
                 : p[2] === "special"? w.special[p[3]]
                 : w.home[p[3]];
      /* **サーバが打った時刻。** 次にこのコマを直すときの物差しになる */
      if(bank && bank[key]){ bank[key].at = at[k]; bank[key].sat = at[k]; }
    }
  }

  /* ── 読み込み ────────────────────────────────
     手元では何もしない（db がそのまま正本）。
     本番では、その年度と週をシートから引いてメモリに載せる。 */

  /* 立ち上がり。**設定と、いまの年度のぶんを1回でもらう。**
     別々に取りに行くと、入口が出るまでにその回数だけ待つことになる。 */
  let booted = false;
  const waiters = [];
  /* 立ち上がりでもらった、**自分と置き場所のこと**。管理画面に出す。
     手元で開いているときは空のまま（サーバに聞いていないので分からない）。 */
  /* isAdmin は**画面を隠すためだけ**。関門はサーバの checkAdmin が持つ。
     手元（GASでない）では隠さない ── 触れるものが無いと、直せているか確かめられない */
  let bootInfo = {me:"", file:"", archived:{}, isAdmin:!onGas};

  /* **保存にかかった時間を、最近のぶんだけ覚える。**
     長くなってきたことに、誰かが困る前に気づくため。
     溜め込まない（大きな監査ログは作らない。作れば作ったで誰も見ない）。 */
  const TIMES = 20;
  const times = [];
  let tpTime = null;       /* たんぽぽ時間割の書き出しにかかった時間（最後の1回） */
  function noteTime(res, roundMs){
    if(!res) return;
    times.push({ms: +res.ms || 0, wait: +res.waitMs || 0, round: roundMs,
                cells: +res.count || 0, sheets: +res.sheets || 0});
    while(times.length > TIMES) times.shift();
  }
  /* 遅いほうから見る。**平均は、たまに出る遅さを隠す。**
     困るのは「たまに10秒待たされる」ほうで、平均が速いことではない。 */
  function saveTimes(){
    if(!times.length) return null;
    const pick = f => times.map(f).sort((a, b) => a - b);
    const worst = a => a[a.length - 1];
    return {n: times.length,
            ms: worst(pick(x => x.ms)), wait: worst(pick(x => x.wait)),
            round: worst(pick(x => x.round)),
            cells: worst(pick(x => x.cells)), sheets: worst(pick(x => x.sheets))};
  }
  const info = () => ({me: bootInfo.me, file: bootInfo.file, gas: !!onGas,
                      isAdmin: !!bootInfo.isAdmin,
                      archived: bootInfo.archived || {}, times: saveTimes(), tpTime: tpTime});
  /* その年度は退避ずみか。**退避ずみの年度に、何も言わずに紙を出さない。**
     週案の行はもう本体に無いので、基本時間割だけの紙が出る。
     それを黙って出すと「週案が全部消えた」と言われる。 */
  const archivedYear = y => (bootInfo.archived || {})[String(y)] || null;
  function boot(after){
    /* 手元でも、立ち上がりを待っていた仕事は最後に流す。順番はGASと同じ */
    if(!onGas){ booted = true; after(); while(waiters.length) waiters.shift()(); return; }
    held = savedList(HELD, LEGACY_HELD);
    if(held.length){ onConflict(held.slice()); onDirty(unsaved(), lastErr); }
    let finished = false;
    const finish = () => {
      if(finished) return;
      finished = true;
      clearTimeout(timer);
      booted = true;
      after();
      while(waiters.length) waiters.shift()();
    };
    /* google.script.run は回線断で成功・失敗のどちらも返らないことがある。
       入口と週移動を永久に待たせず、端末の控えで開ける状態へ戻す。 */
    const timer = setTimeout(() => {
      notify("最初の読み込みに時間がかかっている。<b>端末内の控えデータで開いた</b>。回線を確かめて再読み込みしてください");
      finish();
    }, 15000);
    google.script.run
      .withSuccessHandler(b => {
        bootInfo = {me: b.me || "", file: b.file || "", archived: b.archived || {},
                    isAdmin: !!b.isAdmin};
        if(b.slots    && b.slots.length)    setSlots(b.slots);
        if(b.subjects && b.subjects.length) setSubjects(b.subjects);
        if(b.config)  applyConfig(b.config);
        if(b.year) applyYear(String(b.year), b);
        /* **週を読み直す前に、持ち越しを送る。** */
        sendPending(() => {
          finish();
        });
      })
      .withFailureHandler(e => {
        notify("開けなかった（" + escText(String(e && e.message)) + "）");
        finish();                   /* 開けなくても止めない。手元の控えで続ける */
      })
      .apiBoot(fy());
  }
  const whenBooted = fn => booted ? fn() : waiters.push(fn);

  const loadedYear = {}, loadedWeek = {};
  /* **いま往復している週×対象。** 先読み・後追い・本読みが重なると、
     同じシートを2枚・3枚と読みに行く。返事が来るまでの印 */
  const reading = {};
  const markRead = (ts, year, mon) => { for(const t of ts) reading[weekTag(t, year, mon)] = true; };
  const freeRead = (ts, year, mon) => { for(const t of ts) delete reading[weekTag(t, year, mon)]; };
  /* **一度読んだら二度と読み直さない、をやめる。**
     30人が同じ週を触る運用なのに、タブを開いたままの担任には
     その日ほかの誰が何を入れても映らなかった。「次に開いたときに知らせる」
     （docs/spec.md 3節）の"開いたとき"が、実際には再読み込みしか無かった。

     読んだ時刻を覚えておき、古くなっていたら画面を開くときに読み直す。
     すぐに読み直すのではなく間を置くのは、クラスを続けて見るときに
     1つずつ往復させないため。 */
  const FRESH_MS = 60000;          /* これより古い控えは、開くときに読み直す */
  const WATCH_MS = 180000;         /* 開きっぱなしの画面を、これごとにみに行く */
  const fresh_ = tag => (loadedWeek[tag] || 0) > Date.now() - FRESH_MS;

  function applyYear(y, r, prev){
    if(!prev && String(y) !== String(fy())) return;  /* いま開いている年度のぶんだけ */
    const Yr = prev ? (db.years[String(y)] || (db.years[String(y)] = newYear(+y))) : Y();
    if(r.roster){
      /* この年度の行がシートにあるか。無ければ、まだ誰も決めていない年度 */
      if(r.roster.own !== undefined) Yr.rosterOwn = !!r.roster.own;
      if(r.roster.classes && Object.keys(r.roster.classes).length) Yr.classes = r.roster.classes;
      if(r.roster.specials && r.roster.specials.length)            Yr.specials = r.roster.specials;
      if(r.roster.week1) Yr.week1 = r.roster.week1;
      /* 空も答えのうち（全部外した年度がある）。有無ではなく、返ってきたかで見る */
      if(r.roster.tanpopo !== undefined && r.roster.tanpopo !== null)
        Yr.tanpopo = tpNorm_(r.roster.tanpopo);
    }
    Yr.base = r.base || {};
    /* 年度の途中から使う版。**前の版のサーバは返さない**ので、無ければ空 */
    Yr.baseFrom = r.baseFrom || {};
    /* 年間行事。**空も答えのうち**（まだ貼っていない年度がある） */
    if(r.events !== undefined && r.events !== null) Yr.events = r.events;
    /* **読めなかった行は黙って捨てない。** 入っていないのか読めていないのかが
       分からないと、シートを見ながら何度も書き直すことになる */
    if(r.warn && r.warn.length)
      notify("<b>基本時間割シートに読めない行がある</b>（" + r.warn.length + "行）：<br>"
           + r.warn.slice(0, 3).map(escText).join("<br>")
           + (r.warn.length > 3 ? "<br>他 " + (r.warn.length - 3) + "行" : ""));
    /* 生の形を入れたので、形そろえの印を落とす（store.js の yearStale）。
       入れた中身は端末の控えにも残す */
    yearStale(Yr);
    markYearDirty(y);
    loadedYear[y] = Date.now();
  }

  function ensureYear(after){
    if(!onGas) return after();
    const y = String(fy());
    Y();                                   /* その年度の入れ物を用意しておく */
    /* **古い名簿は読み直す。** 入口の表（学級・専科のタイル）は年度の名簿で
       組むので、立ち上げてから読み直さないと、直した専科がいつまでも
       入口に出ないままになる（週の控えと同じ鮮度で見る） */
    if(loadedYear[y] && loadedYear[y] > Date.now() - FRESH_MS) return after();
    let finished = false;
    const finish = () => {
      if(finished) return;
      finished = true;
      clearTimeout(timer);
      after();
    };
    const timer = setTimeout(() => {
      notify("年度の設定の読み込みに時間がかかっている。端末内の控えデータで続ける");
      finish();
    }, 15000);
    google.script.run
      .withSuccessHandler(r => {
        /* たんぽぽ交流級は空も答えのうち（全部外した年度がある）。
           有無ではなく、配列が返ってきたかどうかで見る（applyYear の中） */
        applyYear(y, r);
        finish();
      })
      /* **読めなくても先へ進む。** 進まないと、開いたつもりの画面が出ないまま
         前の画面が残り、どこを見ているのか分からなくなる。
         中身は手元の控えのまま。読めなかったことは帯で言う。 */
      .withFailureHandler(e => {
        notify("年度の設定を読めなかった（" + escText(String(e && e.message)) + "）");
        finish();
      })
      .apiReadYear(+y);
  }

  /* 前の年度の編成と基本時間割を手元にそろえる（「前年度から写す」のもと）。
     **この端末で前の年度を開いたことが無くても写せるようにする。**
     返すのは年度の入れ物。シートに何も無ければ null */
  function ensurePrevYear(after){
    const y = String(fy() - 1);
    if(!onGas || loadedYear[y]) return after(db.years[y] || null);
    const w = Wait.begin("前の年度を読んでいます", false);
    google.script.run
      .withSuccessHandler(r => {
        Wait.end(w);
        if(!r || !r.roster || !Object.keys(r.roster.classes || {}).length) return after(null);
        applyYear(y, r, true);
        after(db.years[y]);
      })
      .withFailureHandler(e => { Wait.end(w);
        notify("前の年度を読めなかった（" + escText(String(e && e.message)) + "）");
        after(null); })
      .apiReadYear(+y);
  }
  /* 開いている年度を、控えを使わずに読み直す */
  function rereadYear(after){ delete loadedYear[String(fy())]; ensureYear(after); }

  /* **その画面に要るシートだけを読む。**
     週案はクラスごとに1枚あるので、全部読むと27枚ぶん待つことになる。
     3-3 を開くなら「週案 3-3」「週案 3年」「週案 全校」の3枚で足りる。 */
  function ensureWeek(after){
    if(!onGas) return after();
    const want = targetsForView().filter(t => !fresh_(weekTag(t)));
    if(!want.length) return after();
    /* **紙だけ先に出す。** 全学年の面は全校の層だけで紙が描ける。
       「どのクラスを潰すか」の印に全クラスのシートが要るので、そこは
       届き次第あとから追いかける。30枚ぶん待つと、開くだけで遅い */
    const first = view.kind === "school"
      ? want.filter(t => t.layer === "school") : want;
    const rest  = want.filter(t => first.indexOf(t) < 0);
    /* **どの年度・どの週に頼んだのかを覚えておく。**
       返事が来るころには、もう別の週を見ているかもしれない。
       いま見ている週へ入れてしまうと、その週の中身が消える。
       校内の回線では返事の順序が入れ替わる（古い週の返事があとから届く）。 */
    const year = fy(), mon = wkKey(), epoch = editEpoch;
    let finished = false;
    const finish = () => {
      if(finished) return;
      finished = true;
      clearTimeout(timer);
      after();
      fetchRest_(rest, year, mon, epoch);
    };
    const timer = setTimeout(() => {
      notify("この週の読み込みに時間がかかっている。<b>端末内の控えデータで開いた</b>");
      finish();
    }, 15000);
    if(!first.length) return finish();        /* 描くぶんはもう新しい */
    markRead(first, year, mon);
    google.script.run
      .withSuccessHandler(w => {
        freeRead(first, year, mon);
        mergeWeek(first, w, year, mon, epoch);
        finish();
      })
      .withFailureHandler(e => {
        freeRead(first, year, mon);
        notify("この週を読めなかった（" + escText(String(e && e.message))
             + "）。<b>この週はまだ書かない</b>");
        finish();
      })
      .apiReadWeek(year, mon, first);
  }
  /* 印に要るぶんは、紙が出てから追いかける。**先読みと取り合わない** ──
     既に往復している対象はそちらに任せる（届いたら先読みのほうで描き直す） */
  function fetchRest_(rest, year, mon, epoch){
    const want = (rest || []).filter(t => !reading[weekTag(t, year, mon)]);
    if(!want.length) return;
    markRead(want, year, mon);
    google.script.run
      .withSuccessHandler(w => {
        freeRead(want, year, mon);
        mergeWeek(want, w, year, mon, epoch);
        /* 「潰す」印はあとから届くぶん。届いたら紙を直す */
        if(typeof paintSheet === "function") paintSheet();
      })
      .withFailureHandler(() => freeRead(want, year, mon))
      .apiReadWeek(year, mon, want);
  }
  /* **いくつかの週を、まとめて読む。** 月の面は4週ぶんを一度に出す。
     1週ずつ開いて読ませると、4回待つことになる。
     いま見ている画面に要る対象だけ読む（27枚は読まない）。

     **週ごとに呼ばない。** apiReadWeek は呼ぶたびに対象シートを全部読むので、
     週数ぶんシートを読み直していた（3月の全クラス集計で1,300枚ぶん）。
     apiReadWeeks は各シートを1回だけ読んで週ごとに振り分ける。
     届いたら週ごとに mergeWeek するのは同じ。 */
  function readWeeksBatch_(mons, want, after){
    const year = fy(), epoch = editEpoch;
    const todo = (mons || []).filter(m => want.some(t => !fresh_(weekTag(t, year, m))));
    if(!todo.length || !want.length) return after();
    google.script.run
      .withSuccessHandler(res => {
        for(const m of todo)
          if(res && res[m]) mergeWeek(want, res[m], year, m, epoch);
        after();
      })
      /* **読めなくても先へ進む。** 進まないと、開いたつもりの面が出ない */
      .withFailureHandler(() => after())
      .apiReadWeeks(year, todo, want);
  }
  function readWeeks(mons, after, wantOverride){
    if(!onGas) return after();
    /* **画面と別の対象を読むときは渡す。** 連絡帳は開いている面とは別の
       クラスの週を読むので、読む対象を外から渡せるようにする */
    readWeeksBatch_(mons, wantOverride || targetsForView(), after);
  }
  /* **全クラスぶんの週を読む。** 時数集計は27クラス全部を数えるので、
     いま開いている面（3枚）だけでは足りない。
     時数集計のボタンからしか呼ばない ── ふだんの画面では読みすぎになる。 */
  function readWeeksAll(mons, after){
    if(!onGas) return after();
    readWeeksBatch_(mons, allTargets(), after);
  }

  /* 渡した月曜のうち、**まだ読んでいない週の数**。
     時数の集計は、読めていない週を「基本時間割どおり」として数えるので、
     出している数がどれだけ見込みなのかを、画面で言えるようにする。 */
  function unread(mons, year){
    if(!onGas) return 0;
    const want = targetsForView(), y = year === undefined ? fy() : year;
    if(!want.length) return 0;
    return (mons || []).filter(m => want.some(t => !fresh_(weekTag(t, y, m)))).length;
  }
  const weekTag = (t, year, mon) =>
    (year === undefined ? fy() : year) + "/" + (mon === undefined ? wkKey() : mon)
    + "/" + t.layer + "/" + (t.target || "");

  /* まだ送っていないコマがある対象は、読み直しで上書きしない。
     **上書きすると、書いたのに消えたように見える。** */
  function hasPending(layer, target, year, mon){
    const matches = m => m.layer === layer && m.target === (target || "")
      || layer === "home" && m.layer === "special" && m.target === target;
    for(const k in dirty){
      const m = dirty[k];
      if(String(m.year) === String(year) && m.monday === mon && matches(m)) return true;
    }
    for(const batch of Object.values(inflight)) for(const q of batch){
      const loc = locOf(q.date);
      if(loc && String(loc.year) === String(year) && loc.monday === mon && matches(q)) return true;
    }
    return false;
  }

  /* **次のクラスを待たせない。** 1つ開いたあと、手が空いているうちに
     この週の残りを読んでおく。開くたびに1往復待つのは、
     3クラス見るだけで3回待つということ。 */
  let preT = 0;
  function prefetchWeek(){
    if(!onGas) return;
    clearTimeout(preT);
    preT = setTimeout(() => {
      /* 先読みは**一度も読んでいないもの**だけ。古くなっただけのものまで
         先読みすると、開いてもいないクラスのために毎分読みに行くことになる */
      if(sending) return;
      const want = allTargets().filter(t => !loadedWeek[weekTag(t)] && !reading[weekTag(t)]);
      const year = fy(), mon = wkKey(), epoch = editEpoch;
      if(want.length){
        markRead(want, year, mon);
        google.script.run
          .withSuccessHandler(w => {
            freeRead(want, year, mon);
            mergeWeek(want, w, year, mon, epoch);
            /* 全学年の「潰す」印は、この届きで埋まることもある */
            if(typeof paintSheet === "function") paintSheet();
          })
          .withFailureHandler(() => freeRead(want, year, mon)) /* 開くときに読み直す */
          .apiReadWeek(year, mon, want);
      }
      prefetchNeighbors_(year, epoch);
    }, 1200);
  }
  /* **前後の週も待たせない。** 週案は翌週を書くことがいちばん多いので、
     「次の週」を押すたびに1往復待っていた。いま見ている面のぶんだけ、
     前後の週を apiReadWeeks の1往復で読んでおく（シートは1回しか走査しない
     ので、サーバの手間は1週ぶんとほぼ同じ）。**同じ年度の週だけ**
     （readWeeks は年度ごとに読む）。一度も読んでいない週だけ読む。 */
  let nbT = 0;
  function prefetchNeighbors(){
    if(!onGas) return;
    clearTimeout(nbT);
    nbT = setTimeout(() => { if(!sending) prefetchNeighbors_(fy(), editEpoch); }, 1200);
  }
  function prefetchNeighbors_(year, epoch){
    const vw = targetsForView();
    if(!vw.length) return;
    const mons = [-7, 7].map(d => addDays(monday, d))
      .filter(d => String(fyOf(d)) === String(year)).map(iso)
      .filter(m => vw.some(t => !loadedWeek[weekTag(t, year, m)] && !reading[weekTag(t, year, m)]));
    if(!mons.length) return;
    for(const m of mons) markRead(vw, year, m);
    google.script.run
      .withSuccessHandler(res => {
        for(const m of mons){ freeRead(vw, year, m); if(res && res[m]) mergeWeek(vw, res[m], year, m, epoch); }
      })
      .withFailureHandler(() => { for(const m of mons) freeRead(vw, year, m); })
      .apiReadWeeks(year, mons, vw);
  }
  function allTargets(){
    const out = [{layer:"school", target:""}];
    for(const g of grades()) out.push({layer:"grade", target:g});
    for(const c of allClasses()) out.push({layer:"home", target:c});
    return out;
  }

  /* year/mon は「頼んだときの年度と週」。渡されなければ、いまの年度と週。
     **頼んだ先の週へ入れる。** いま見ている週へ入れると、
     返事が遅れたぶんだけ別の週の中身が消える。 */
  function mergeWeek(want, w, year, mon, epoch){
    if(epoch !== undefined && epoch !== editEpoch) return;
    dataTick++;                      /* 数えたものの取り置きを古くする */
    const y = (year === undefined) ? fy() : year;
    const m = (mon  === undefined) ? wkKey() : mon;
    markYearDirty(y);                /* 届いた中身を端末の控えにも残す */
    const Yr = db.years[String(y)];
    if(!Yr || !Yr.weeks) return;      /* その年度がもう無い */
    const cur = Yr.weeks[m] || (Yr.weeks[m] =
      {school:{}, grade:{}, special:{}, home:{}, acked:[], variant:"A"});
    /* サーバから来たコマには、**その時刻を「知っていた時刻」として控える**。
       次にこのコマを直すとき、これを expectedAt として送る。
       サーバは sat（更新時刻が無い行は -1）を付けて返す。付いていないのは
       古い版のサーバなので、そのときだけ at で代える。 */
    const stamp = bank => {
      for(const k in (bank || {}))
        if(bank[k].sat === undefined) bank[k].sat = bank[k].at || 0;
      return bank || {};
    };
    for(const t of want){
      /* まだ送っていないコマがある対象は触らない */
      if(hasPending(t.layer, t.target, y, m)) continue;
      if(t.layer === "school")     cur.school = stamp(w.school);
      else if(t.layer === "grade") cur.grade[t.target]  = stamp((w.grade || {})[t.target]);
      else {
        cur.home[t.target]    = stamp((w.home    || {})[t.target]);
        cur.special[t.target] = stamp((w.special || {})[t.target]);
      }
      loadedWeek[weekTag(t, y, m)] = Date.now();
    }
    /* **提出の印は、対象にかかわらず載せ替える。**
       週ごとの持ちもので、どのクラスを読んだかとは関係しない */
    if(w && w.submits){
      for(const c of Object.keys(w.submits)){
        if(hasPending('home', c, y, m) || hasPending('grade', gradeOf(c), y, m)
           || hasPending('school', '', y, m)) w.submits[c].dirty = true;
        if(!w.submits[c].dirty && cur.tpEdited) delete cur.tpEdited[c];
      }
      cur.tpSub = w.submits;
      if(typeof paintTpSub === 'function') paintTpSub();
    }
  }
  /* **開きっぱなしの画面を、たまに読み直す。**
     木曜の夕方に30人が同じ週を触る運用で、開いたまま置いている担任に
     ほかの人の書き込みが1つも映らないのがいちばん困る。

     見ていないタブでは読まない（電池と回線を使わない）。
     まだ送っていないコマがある対象は、読み直しても触らない（hasPending）。 */
  let watchT = 0;
  function watch(){
    clearInterval(watchT);
    if(!onGas) return;
    watchT = setInterval(() => {
      if(document.hidden || sending) return;
      if(typeof view === "undefined" || view.kind === "gate") return;
      ensureWeek(() => {
        if(view.kind === 'tanpopo') drawTanpopoView();
        else if(typeof paintSheet === "function") paintSheet();
      });
    }, WATCH_MS);
  }
  /* いま開いている画面の控えを「古い」ことにする。次に読むときに読み直す。
     **タブへ戻ってきた人がいちばん古いものを見ている**ので、そこで必ず1回読む。 */
  function stale(){
    for(const t of targetsForView()) delete loadedWeek[weekTag(t)];
  }
  addEventListener("visibilitychange", () => {
    if(document.hidden || !onGas || !booted) return;
    if(typeof view === "undefined" || view.kind === "gate" || view.kind === "tanpopo") return;
    stale();
    ensureWeek(() => { if(typeof paintSheet === "function") paintSheet(); });
  });

  /* 週や年度を開くときの入口。手元では即その場で続く。
     立ち上がりの1回がまだ返っていなければ、それを待ってから読む
     （待たないと、シートの時程を知らないまま紙を組んでしまう）。 */
  const ready = after => whenBooted(() => ensureYear(() => ensureWeek(after)));
  const readyYear = after => whenBooted(() => ensureYear(after));

  /* ── 設定の書き込み ─────────────────────────── */

  /* **構造の書き込みは、ほかの保存と同じ表示にする。**
     名簿・基本時間割・教科の表し方は、週をまたいだ学校全体の形で、
     送っているあいだに閉じられると「端末にはある・シートには無い」が
     誰にも分からないまま残る。だから同じ全面表示と警告を出す */
  /* confirm ＝ 学級編成の窓で決めた（新年度の準備の「済み」になる） */
  function saveRoster(confirm){
    if(!onGas) return save();
    const Yr = Y();
    const w = Wait.begin("学級編成を保存しています", true);
    google.script.run
      .withSuccessHandler(() => { Wait.end(w); Yr.rosterOwn = true; nySaved(); })
      .withFailureHandler(e => { Wait.end(w);
        notify("学級編成を保存できなかった（" + escText(String(e && e.message)) + "）"); })
      .apiWriteRoster(fy(), Yr.classes, Yr.specials, Yr.week1, Yr.tanpopo || {}, !!confirm);
  }
  /* 教科の表し方。**クラスや年度に紐づかない**（学校で1つ）ので年度を送らない。
     手元では送る先が無いので、控えだけ書いて済にする */
  function saveSubjects(rows, then){
    if(!onGas){ save(); if(then) then(true); return; }
    const w = Wait.begin("教科の表し方を保存しています", true);
    google.script.run
      .withSuccessHandler(r => {
        Wait.end(w);
        if(r && r.subjects && r.subjects.length) setSubjects(r.subjects);
        if(then) then(true);
      })
      .withFailureHandler(e => {
        Wait.end(w);
        notify("教科の表し方を保存できなかった（" + escText(String(e && e.message)) + "）");
        if(then) then(false);
      })
      .apiWriteSubjects(rows);
  }
  /* 基本時間割を**クラスごとに丸ごと**送る（年度はじめの版と、途中からの版）。
     A週・B週を別々に送ると、版を足したときに片方だけ入った形が残る */
  function saveBase(cls){ saveBaseAll([cls]); }
  const baseTable_ = list => {
    const table = {}, B = Y().base, F = Y().baseFrom || {};
    for(const c of list)
      table[c] = {A:(B[c] || {}).A || {}, B:(B[c] || {}).B || {},
                  from:(F[c] || []).map(v => ({from:v.from, A:v.A || {}, B:v.B || {}}))};
    return table;
  };

  /* 固定時間割の取り込み。**20クラス×A週B週を1回で送る。**
     1クラスずつ送ると、途中で切れたときに半分だけ入った表が残る。 */
  function saveBaseAll(list, after){
    if(!onGas){ save(); return after && after(); }
    const table = baseTable_(list);
    const w = Wait.begin("基本時間割を保存しています", true);
    google.script.run
      .withSuccessHandler(r => { Wait.end(w); after && after(r); nySaved(); })
      .withFailureHandler(e => { Wait.end(w);
        notify("基本時間割を保存できなかった（" + escText(String(e && e.message)) + "）"); })
      .apiWriteBaseAll(fy(), table);
  }

  /* 年度の退避。**数える／照合する／消す の3つに分けてある。**
     1つにまとめると、確かめずに消せてしまう。 */
  function archiveCount(year, ok, ng){
    if(!onGas) return ng("手元ではシートにつながっていないので、保管できない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng("数えられなかった（" + (e && e.message) + "）"))
      .apiArchiveCount(+year);
  }
  function archiveVerify(year, url, ok, ng){
    if(!onGas) return ng("手元ではシートにつながっていないので、照合できない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng("照合できなかった（" + (e && e.message) + "）"))
      .apiArchiveVerify(+year, url);
  }
  function archivePurge(year, url, typed, ok, ng){
    if(!onGas) return ng("手元ではシートにつながっていないので、消せない");
    google.script.run
      .withSuccessHandler(r => {
        /* 消したら、その年度は退避ずみになる。**画面にもすぐ映す** */
        (bootInfo.archived || (bootInfo.archived = {}))[String(year)] =
          {url:r.url, at:r.at, by:r.by};
        ok(r);
      })
      .withFailureHandler(e => ng(String((e && e.message) || "消せなかった")))
      .apiArchivePurge(+year, url, typed);
  }

  /* 年度の検査。**4月に開けたとき、何が足りないかを1画面で言う。**
     手元ではみられない（シートを読まなければ、足りないものが分からない）。 */
  function checkYear(ok, ng){
    if(!onGas) return ng("手元ではシートにつながっていないので、検査できない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng("検査できなかった（" + (e && e.message) + "）"))
      .apiCheckYear(fy());
  }

  /* 貼り付け用シートを、そのままの形で読む。手元では使えない */
  function readPaste(ok, ng){
    if(!onGas) return ng("手元では、シートの代わりに貼り付け欄を使う");
    google.script.run
      .withSuccessHandler(g => ok(g || []))
      .withFailureHandler(e => ng("シートを読めなかった（" + (e && e.message) + "）"))
      .apiReadPaste();
  }

  /* たんぽぽ時間割へ、**1週ぶんを1枚のシートとして出す**。
     どのクラスのどの校時が何かを決めるのは画面（層の重ね方を知っている）。
     どんな形のシートを作るかを決めるのはシート側（実物の形を知っている）。
     cols = [{cls, group}] の並び。**並びと組をこちらで決めて渡す。** */
  /* 時数集計シートへ置く。**数えたのは画面のほう**（合成は1か所のまま）。
     手元だけで使っているときは置く先が無いので、そのまま済にする。 */
  function saveTally(year, head, rows, then){
    if(!onGas) return then && then({name:"（手元）", rows:rows.length, kept:0});
    google.script.run
      .withSuccessHandler(r => then && then(r))
      .withFailureHandler(e => {
        notify("時数集計を書けなかった（" + escText(String(e && e.message)) + "）");
        then && then(null);
      })
      .apiWriteTally(year, head, rows);
  }

  function exportWeek(titles, cols, slots, name, url, ok, ng){
    if(!onGas) return ng("手元ではたんぽぽ時間割につながっていない");
    const w = week(), year = fy(), mon = wkKey(), t0 = Date.now();
    google.script.run
      .withSuccessHandler(r => {
        tpTime = Object.assign({round: Date.now() - t0}, r.ms || {});
        if(r.submits) w.tpSub = r.submits; save(); ok(r); })
      .withFailureHandler(e => ng(String((e && e.message) || "書き込めなかった")))
      .apiExportWeek(year, mon, titles, cols, slots, name, url || "", w.tpSub || {});
  }

  /* ── たんぽぽへの提出 ────────────────────────
     **担任が「今週ぶんは書き終えた」と言った印。** 週ごとに立て直す。
     手元では、この端末の中だけに持つ（シートにつないでいない）。 */
  function tpSubmit(cls, on, ok, ng){
    const w = week();
    const seq = (w.tpEditSeq || {})[cls] || 0;
    if(!onGas){
      if(!w.tpSub) w.tpSub = {};
      if(on) w.tpSub[cls] = {at:String(Date.now()), by:"（手元）", dirty:false, exports:(w.tpSub[cls] || {}).exports || {}};
      else delete w.tpSub[cls];
      if(w.tpEdited) delete w.tpEdited[cls];
      save();
      return ok(w.tpSub);
    }
    google.script.run
      .withSuccessHandler(r => {
        w.tpSub = r || {};
        if(seq === ((w.tpEditSeq || {})[cls] || 0)){
          if(w.tpEdited) delete w.tpEdited[cls];
        }else if(w.tpSub[cls]) w.tpSub[cls].dirty = true;
        save();
        ok(w.tpSub);
      })
      .withFailureHandler(e => ng(String((e && e.message) || "立てられなかった")))
      .apiTpSubmit(fy(), wkKey(), cls, !!on);
  }

  /* ── たんぽぽの出す先 ────────────────────────
     **1本とはかぎらない。** 手元では設定を持たないので、空で返す
     （画面は「手元では出す先を持てない」と出す）。 */
  function tpTargets(ok, ng){
    if(!onGas) return ok([]);
    google.script.run
      .withSuccessHandler(r => ok(r || []))
      .withFailureHandler(e => ng("出す先を読めなかった（" + (e && e.message) + "）"))
      .apiTpTargets();
  }
  function saveTpTargets(list, ok, ng){
    if(!onGas) return ng("手元では出す先を持てない（シートにつないでいない）");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "書けなかった")))
      .apiWriteTpTargets(list);
  }
  function testTpTarget(url, ok, ng){
    if(!onGas) return ng("手元では試せない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "試せなかった")))
      .apiTestTpTarget(url);
  }

  /* ── 単元進捗 ────────────────────────────────
     管理画面を開いたときだけ読む。通常の週読み・打鍵保存には混ぜない。
     コマへの印（u）は週案の「単元」列なので writeCells に乗る ──
     ここにあるのは単元マスタと学期設定だけ。 */
  function localUnits_(){
    const y = Y();
    if(!Array.isArray(y.units)) y.units = [];
    if(!Array.isArray(y.unitTerms)) y.unitTerms = [];
    return y;
  }
  const unitSameOwner_ = (u, owner) =>
    u.layer === owner.layer && u.target === owner.target
    && (owner.layer !== "special" || u.sp === owner.sp);
  /* readUnits と同じく、空の引数は「絞らない」。学級の面は layer="" で
     担任分と専科枠分の両方を取る（対象=クラス名で一致するため） */
  const unitInOwner_ = (u, owner) =>
    (!owner.layer  || u.layer  === owner.layer)
    && (!owner.target || u.target === owner.target)
    && (!owner.sp    || u.sp     === owner.sp);
  function unitManager(owner, subject, ok, ng){
    if(!onGas){
      const y = localUnits_();
      return ok({
        terms: clone(y.unitTerms),
        termVersion: JSON.stringify(y.unitTerms),
        units: clone(y.units.filter(u =>
          unitInOwner_(u, owner) && (!subject || u.subject === subject)))
      });
    }
    google.script.run
      .withSuccessHandler(r => ok(r || {terms:[], termVersion:"[]", units:[]}))
      .withFailureHandler(e => ng(String((e && e.message) || "単元を読めなかった")))
      .apiUnitManager(fy(), owner.layer, owner.target, subject || "", owner.sp || "");
  }
  function saveUnit(input, ok, ng){
    if(!onGas){
      const y = localUnits_(), now = new Date().toISOString(), x = clone(input || {});
      let old = x.id && y.units.find(u => u.id === x.id);
      if(old && x.expectedUpdatedAt !== old.updatedAt)
        return ng("別の画面でこの単元が変更されています。開き直してください");
      if(old && (old.layer !== x.layer || old.target !== x.target
                 || old.sp !== (x.sp || "") || old.subject !== x.subject))
        return ng("単元のクラス・教科は作成後に変更できません");
      const nk = v => String(v || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
      if(y.units.some(u => u.id !== x.id && unitSameOwner_(u, x)
          && u.subject === x.subject && nk(u.name) === nk(x.name)))
        return ng("同じクラス・教科に「" + x.name + "」という単元がすでにあります");
      if(old){
        old.name = x.name; old.lessonCount = +x.lessonCount || 1; old.hasTest = !!x.hasTest;
        if("start" in x) old.start = clone(x.start || {date:"", slot:""});
        old.updatedAt = now; old.updatedBy = "（手元）";
      }else{
        old = {id:"unit-local-" + Date.now().toString(36) + Math.random().toString(36).slice(2,6),
               year:fy(), layer:x.layer || "home", target:x.target, sp:x.sp || "",
               subject:x.subject, name:x.name, lessonCount:+x.lessonCount || 1,
               hasTest:!!x.hasTest, start:clone(x.start || {date:"", slot:""}),
               updatedAt:now, updatedBy:"（手元）"};
        y.units.push(old);
      }
      save();
      return ok(clone(old));
    }
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "単元を保存できなかった")))
      .apiWriteUnit(fy(), input);
  }
  function clearUnitStart(id, expectedAt, ok, ng){
    if(!onGas){
      const y = localUnits_(), u = y.units.find(x => x.id === id);
      if(!u) return ng("この単元は見つかりません");
      if(expectedAt !== u.updatedAt) return ng("別の画面でこの単元が変更されています。開き直してください");
      u.start = {date:"", slot:""};
      u.updatedAt = new Date().toISOString(); u.updatedBy = "（手元）"; save();
      return ok(clone(u));
    }
    google.script.run
      .withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "配置をリセットできなかった")))
      .apiClearUnitStart(fy(), id, expectedAt);
  }
  function deleteUnit(id, expectedAt, ok, ng){
    if(!onGas){
      const y = localUnits_(), i = y.units.findIndex(x => x.id === id);
      if(i < 0) return ok({deleted:id, already:true});
      if(expectedAt !== y.units[i].updatedAt)
        return ng("別の画面でこの単元が変更されています。開き直してください");
      y.units.splice(i, 1); save(); return ok({deleted:id});
    }
    google.script.run
      .withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "単元を削除できなかった")))
      .apiDeleteUnit(fy(), id, expectedAt);
  }
  function saveUnitTerms(list, expectedVersion, ok, ng){
    if(!onGas){
      const y = localUnits_();
      if(expectedVersion !== JSON.stringify(y.unitTerms))
        return ng("別の画面で学期設定が変更されています。開き直してください");
      y.unitTerms = clone(list || []); save();
      return ok({terms:clone(y.unitTerms), version:JSON.stringify(y.unitTerms)});
    }
    google.script.run
      .withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "学期設定を保存できなかった")))
      .apiWriteTerms(fy(), list || [], expectedVersion);
  }
  /* 学期末までの同教科コマ数（警告用）。押したときだけ数える。 */
  function unitCapacity(cls, subject, fromDate, fromSlot, ok, ng){
    if(!onGas) return ok(null);
    google.script.run
      .withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "学期末までのコマ数を数えられなかった")))
      .apiUnitCandidates(fy(), cls, subject, fromDate, fromSlot, "");
  }

  /* ── 新年度の設定 ────────────────────────────
     手順と、いまどこまで済んでいるか。**シートを見ないと分からない。** */
  /* 新年度の準備の状態。**年度は開いている週からではなく、渡されたものを使う。**
     rows は前に数えた前年度の行数（渡すと数え直さない）。今日は端末の日付 */
  function yearSetup(year, rows, ok, ng){
    if(!onGas) return ng("手元では分からない（シートを見ないと判定できない）");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng("読めなかった（" + (e && e.message) + "）"))
      .apiYearSetup(+year, iso(new Date()), rows);
  }
  function tickYearSetup(year, key, on, rows, ok, ng){
    if(!onGas) return ng("手元では記録できない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "記録できなかった")))
      .apiTickYearSetup(+year, key, !!on, iso(new Date()), rows);
  }
  function setupPlanSheets(ok, ng){
    if(!onGas) return ng("手元ではシートを作れない");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "作れなかった")))
      .apiSetupPlanSheets(fy());
  }
  /* A週の起点の月曜。**設定シートのこの1行だけを画面から直す。** */
  function saveVariantOrigin(monday, ok, ng){
    if(!onGas){ db.settings.abAnchor = monday; save(); return ok({saved: monday}); }
    google.script.run
      .withSuccessHandler(r => { db.settings.abAnchor = monday; save(); ok(r); })
      .withFailureHandler(e => ng(String((e && e.message) || "書けなかった")))
      .apiWriteVariantOrigin(monday);
  }
  /* 年間行事計画表を貼り替える。rows は見出しを含む二次元配列 */
  function saveEvents(rows, ok, ng){
    if(!onGas) return ng("手元では貼り替えられない（シートにつないでいない）");
    google.script.run
      .withSuccessHandler(r => ok(r))
      .withFailureHandler(e => ng(String((e && e.message) || "貼り替えられなかった")))
      .apiWriteEvents(rows);
  }
  /* 週案を共有用の新しい Google Sheet にする。公開範囲は勝手に変えない。 */
  function exportPlanSheet(name, sheets, ok, ng){
    if(!onGas) return ng("手元ではGoogle Sheetを作れない");
    google.script.run.withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "Sheetを作れなかった")))
      .apiExportPlanSheet(name, sheets);
  }

  /* 連絡帳の画像を1枚のGoogle Slideにする。png は dataURL。 */
  function exportSlide(name, png, ok, ng){
    if(!onGas) return ng("手元ではGoogle Slideを作れない");
    google.script.run.withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "Slideを作れなかった")))
      .apiExportSlide(name, png);
  }

  /* 行事計画を貼る連携シート。**無ければ作って url と名前が返る** */
  function eventSheetEnsure(ok, ng){
    if(!onGas) return ng("手元では連携シートを作れない");
    google.script.run.withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "連携シートを作れなかった")))
      .apiEnsureEventImportSheet();
  }
  /* 連携シートに貼られた字を返す。{name,url,rows} ── rows は行ごとのセルの字 */
  function eventSheetRead(ok, ng){
    if(!onGas) return ng("手元では連携シートを読めない");
    google.script.run.withSuccessHandler(ok)
      .withFailureHandler(e => ng(String((e && e.message) || "連携シートを読めなかった")))
      .apiReadEventImportSheet();
  }

  /* 画面を閉じる前に、貯めたぶんを出し切る。
     出し切れないうちに閉じられそうなときは、引き止める。 */
  addEventListener("beforeunload", ev => {
    if(onGas && (unsaved() || sending || held.length)){
      persistPending();          /* 先に控える。送り切れなくても次に開いたときに送る */
      flush();
      ev.preventDefault();
      ev.returnValue = "";
    }
  });

  return {isGas, info, saved: () => acknowledged && !unsaved() && !sending,
          /* 書いたのに、まだシートに入っていない。画面の地の色はこれで決める */
          touched: () => touched || !!lastErr, setNotifier, setDirtyWatcher, setConflictWatcher,
          unsaved, prefetchWeek, prefetchNeighbors, readWeeks, readWeeksAll, unread, saveTally,
          watch, stale, heldCells, dropHeld, reloadWeek, discardChanges, pendingCount,
          cellChanged, flush, boot, ready, readyYear,
          saveRoster, saveSubjects, saveBase, saveBaseAll, readPaste, checkYear, archivedYear,
          archiveCount, archiveVerify, archivePurge, exportWeek,
          tpTargets, saveTpTargets, testTpTarget, tpSubmit,
          unitManager, saveUnit, clearUnitStart, deleteUnit, saveUnitTerms, unitCapacity,
          ensureYear, ensurePrevYear, rereadYear,
          yearSetup, tickYearSetup, setupPlanSheets, saveVariantOrigin, saveEvents,
          exportPlanSheet, exportSlide, eventSheetEnsure, eventSheetRead};
})();
