/* ── 取り込みの取り消し（年間行事からコマを作る）──────────────

   **1回の取り込みを、1回で戻す。**
   取り込みは全校・学年の層へ数十〜数百コマを一度に書く。間違えたとき
   1コマずつ直して回るのでは、試すこと自体がこわくてできない。

   *持ち方*：**専用の入れ物を作らない。** 希望（wish:）・校外行事（trip:）と
   同じく、全校層のコマとして持つ。送る・読む・競合・年度の退避が、
   そのまま全部効く。週案シートに列を足さない。

     imp:h:<番号>        見出し。**その年度の最初の月曜**の月曜（0）に1つ。
                          いつ・誰が・何件・どの週に入れたか・取り消したか。
     imp:b:<番号>:<k>    中身。**入れた週の、入れた日**に置く。
                          その日に入れたコマの「入れる前」と「入れたものの指紋」。
                          1マスに入りきらないときは k を進めて分ける。

   *軽く持つ*：記録の行は全校層にあるので、**その週を開く全員が毎回読む。**
   だから「入れたもの」は中身を持たず、指紋（短い要約の字）だけを持つ。
   戻すか残すかを決めるのに要るのは「いまも入れたときのままか」だけで、
   入れたものの字そのものは、いまのコマを見れば分かる。
   「入れる前」は戻す先なので中身ごと持つ（空だったコマは 0）。
   中身が変わらなかったコマ（同じ行事を入れ直した）は記録しない。

   *字の持ち方*：JSON を encodeURIComponent した字にする。
   題名は HTML として持つ欄で、記号を入れると escape の往復で字が変わる
   （→ spmonth.js の希望と同じ理由）。英数字と % だけなら変わらない。

   *戻すもの*：**入れたときのままのコマだけ。** 入れたあとで誰かが
   手で直したコマは戻さずに残し、名指しする ── 最後に書いた人の意図を
   取り消しで消さない（「勝つのは最後に書かれたもの」と同じ考え）。
   すでに入れる前の中身に戻っているコマは、何もしない（数にも入れない）。

   書き込みはふだんのコマと同じ1本道（Backend.cellChanged）を通す。
   競合の止め・上書きの知らせ・たんぽぽの覆りが、そのまま効く。 */

const IMP_HEAD = "imp:h:";
const IMP_BODY = "imp:b:";
/* 1マスに入れる字の上限。シートの上限は 50,000 字。余裕を持たせる */
const IMP_CHUNK = 40000;
/* コマの中身のうち、保存で送るもの（→ backend.js patchOf） */
const IMP_FIELDS = ["title", "note", "subject", "sp", "short", "u"];
/* 層は1字で持つ（記録の行は全員が読むので、1字でも軽くする） */
const IMP_LAYER = {school: "s", grade: "g"};
const IMP_LAYER_OF = {s: "school", g: "grade"};

const impEnc = x => encodeURIComponent(JSON.stringify(x)).replace(/'/g, "%27");
function impUnpack(s){
  try{ return JSON.parse(decodeURIComponent(plain(s))); }
  catch(e){ return null; }
}
/* コマの中身を控える。**空のコマは 0。** 戻すときは空に戻す（行を消す） */
function impSnap(e){
  if(!e || isEmptyCell(e)) return 0;
  const o = {};
  for(const f of IMP_FIELDS) if(e[f]) o[f] = e[f];
  return o;
}
/* 中身の指紋。**空は "0"。** FNV-1a（32ビット）を36進の字にする。
   見分けたいのは「入れたときのままか」だけで、偶然の一致は約43億分の1 */
function impPrint(e){
  const s = impSnap(e);
  if(!s) return "0";
  const str = IMP_FIELDS.map(f => String(s[f] || "")).join("\u0001");
  let h = 0x811c9dc5;
  for(let i = 0; i < str.length; i++){
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
/* その週の、その層の棚。**学年の棚は無ければ作る**（戻す先が空のことがある） */
function impBank(w, layer, target){
  if(layer === "school") return w.school;
  return w.grade[target] || (w.grade[target] = {});
}

/* ── 記録をとる（impEvWrite から呼ぶ）──────────────────── */

function impRecStart(){
  return {id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          cells: {}, order: []};
}
/* 書き替える**直前**に呼ぶ。同じコマに2回当たったら、入れる前は1回目のものを残す */
function impRecBefore(rec, mon, layer, target, d, slot, e){
  const k = [iso(mon), layer, target || "", d, slot].join("|");
  if(!rec.cells[k]){
    rec.cells[k] = {m: iso(mon), l: layer, t: target || "", d, s: slot,
                    b: impSnap(e), p: impPrint(e), a: ""};
    rec.order.push(k);
  }
  return k;
}
function impRecAfter(rec, k, e){ rec.cells[k].a = impPrint(e); }

/* 1日ぶんの記録を、1マス IMP_CHUNK 字以内に分ける。
   **字数は足し算で数える**（encodeURIComponent は1字ずつ置き換えるので、
   全体の長さ＝前後の囲み＋各項目＋区切りの「,」の %2C）。
   1つ足すたびに全体を作り直すと、件数の2乗の手間になる */
function impChunks(items){
  const wrap = impEnc({v:1, c:[]}).length;      /* {"v":1,"c":[]} の長さ */
  const out = [];
  let part = [], len = wrap;
  for(const x of items){
    const one = impEnc(x).length;
    if(part.length && len + 3 + one > IMP_CHUNK){ out.push(part); part = []; len = wrap; }
    len += one + (part.length ? 3 : 0);
    part.push(x);
  }
  if(part.length) out.push(part);
  return out.map(c => impEnc({v:1, c}));
}

/* 書き終えたら呼ぶ。中身を日ごとに置き、見出しを最初の月曜に置く。
   **中身が変わらなかったコマは記録しない**（戻すものが無い） */
/* more ＝ 見出しに足すもの（長期休みは kind:"vac" と期間 → vacation.js） */
function impRecFinish(rec, more){
  const keep = monday;
  const byDay = {}, weeks = {};
  let n = 0;
  for(const k of rec.order){
    const c = rec.cells[k];
    if(c.p === c.a) continue;
    n++;
    const dk = c.m + "|" + c.d;
    (byDay[dk] || (byDay[dk] = [])).push([IMP_LAYER[c.l] || c.l, c.t, c.s, c.a, c.b]);
  }
  if(!n) return null;
  try{
    for(const dk in byDay){
      const [m, d] = dk.split("|");
      weeks[m] = true;
      impChunks(byDay[dk]).forEach((text, i) =>
        impPut_(parseISO(m), +d, IMP_BODY + rec.id + ":" + i, text));
    }
    const head = {v:1, id: rec.id, at: Date.now(), by: myEmail(),
                  n, weeks: Object.keys(weeks).sort(), undone: null, ...more};
    impPutHead_(head);
    return head;
  } finally { monday = keep; }
}

/* 全校層の1コマに字を置く。**書き替える前にサーバの時刻を控える**（writeCell と同じ決まり）。
   字が空なら消す */
function impPut_(mon, d, slot, text){
  const keep = monday;
  monday = mon;
  try{
    const st = week().school, key = ck(d, slot);
    const was  = (st[key] || {}).sat || 0;
    const wasT = plain((st[key] || {}).title);
    if(!text) delete st[key];
    else st[key] = {title: text, note: "", subject: null,
                    sat: was, by: myEmail(), at: Date.now()};
    Backend.cellChanged("school", "", d, slot, was,
                        {year: fyOf(mon), monday: iso(mon)}, wasT);
  } finally { monday = keep; }
}
/* 見出しの置き場所。**開いている年度の最初の月曜。**
   4/1 を含む週の月曜は3月（前の年度）に落ちることがあるので使わない */
const impHeadMon = y => parseISO(firstMonday(y));
const impPutHead_ = head => impPut_(impHeadMon(fy()), 0, IMP_HEAD + head.id, impEnc(head));

/* ── 履歴を読む ─────────────────────────────── */

/* 見出しの週を読んでから、その年度の取り込みを新しい順に返す。
   kind を渡すと、その種類だけ（長期休み "vac"）。渡さなければ行事の取り込みだけ */
function impHistory(then, kind){
  const mon = impHeadMon(fy());
  readByFy({[fyOf(mon)]: {[iso(mon)]: true}}, () => {
    const keep = monday;
    monday = mon;
    const out = [];
    try{
      const st = week().school;
      for(const k in st){
        if(k.indexOf("0|" + IMP_HEAD) !== 0) continue;
        const h = impUnpack(st[k].title);
        if(h && h.id && (h.kind || "") === (kind || "")) out.push(h);
      }
    } finally { monday = keep; }
    out.sort((a, b) => b.at - a.at);
    then(out);
  });
}

/* ── 取り消しの段取り ─────────────────────────────
   **入れた週を読み直してから**、コマを3つに分ける。
   古い控えで見比べると、他の先生が直したばかりのコマを戻してしまう。

     back  いまも入れたときのまま            → 入れる前に戻す
     done  もう入れる前の中身になっている    → 何もしない（数にも出さない）
     left  入れたあとで別の中身に直された    → 戻さず、名指しする */
function impUndoPlan(head, then){
  const byFy = {};
  for(const m of head.weeks || []){
    const mon = parseISO(m);
    if(mon) (byFy[fyOf(mon)] || (byFy[fyOf(mon)] = {}))[m] = true;
  }
  const w = Wait.begin("取り込んだ週を読んでいます");
  readByFy(byFy, () => {
    Wait.end(w);
    then(impUndoPlan_(head));
  });
}
function impUndoPlan_(head){
  const keep = monday;
  const back = [], left = [], done = [], bodies = [];
  try{
    for(const m of head.weeks || []){
      const mon = parseISO(m);
      if(!mon) continue;
      monday = mon;
      const wk = week();
      const tag = "|" + IMP_BODY + head.id + ":";
      for(const k of Object.keys(wk.school)){
        const at = k.indexOf(tag);
        if(at < 0) continue;
        const d = +k.slice(0, at);
        bodies.push({m, d, slot: k.slice(at + 1)});
        const body = impUnpack(wk.school[k].title);
        for(const [lc, t, s, a, b] of (body && body.c) || []){
          const l = IMP_LAYER_OF[lc] || lc;
          const cur = impBank(wk, l, t)[ck(d, s)];
          const now = impPrint(cur);
          const x = {m, d, l, t, s, b, cur: impSnap(cur)};
          (now === a ? back : now === impPrint(b) ? done : left).push(x);
        }
      }
    }
  } finally { monday = keep; }
  /* 日付・校時の順に並べる（一覧で探しやすく） */
  const rank = id => { const i = SLOTS.findIndex(x => x.id === id); return i < 0 ? 99 : i; };
  const order = (p, q) => (p.m + p.d).localeCompare(q.m + q.d) || rank(p.s) - rank(q.s);
  back.sort(order); left.sort(order);
  return {head, back, left, done, bodies};
}

/* 戻す。戻したコマの数を返す */
function impUndoApply(plan){
  const keep = monday;
  try{
    for(const x of plan.back){
      const mon = parseISO(x.m);
      monday = mon;
      const bank = impBank(week(), x.l, x.t), key = ck(x.d, x.s);
      const was  = (bank[key] || {}).sat || 0;
      const wasT = plain((bank[key] || {}).title);
      if(!x.b) delete bank[key];
      else bank[key] = Object.assign({}, x.b, {sat: was, by: myEmail(), at: Date.now()});
      Backend.cellChanged(x.l, x.t, x.d, x.s, was,
                          {year: fyOf(mon), monday: x.m}, wasT);
    }
    /* 中身の記録は消す。見出しは「取り消し済み」として残す（誰がいつ戻したか） */
    for(const b of plan.bodies) impPut_(parseISO(b.m), b.d, b.slot, "");
    const head = Object.assign({}, plan.head, {
      undone: {by: myEmail(), at: Date.now(), n: plan.back.length, left: plan.left.length}});
    impPutHead_(head);
  } finally { monday = keep; }
  save();
  return plan.back.length;
}

/* ── 窓 ───────────────────────────────────────── */

const impWhen = t => { const d = new Date(t);
  return (d.getMonth() + 1) + "/" + d.getDate() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const impLayerName = (l, t) => l === "school" ? "全校" : t + "年";
const impCellText = e => e ? plain(e.title) || "（題名なし）" : "（空）";

/* 取り込みの窓の下に、この年度の取り込みを並べる */
function impHistPaint(){
  const box = $("ipHist");
  if(!box) return;
  setMsg(box, "取り込みの履歴を読んでいます…");
  const f = impFlow;
  impHistory(list => {
    if(f && impFlow === f){ f.hist = list; impFlowPaint(); }
    const lk = isLocked();
    if(!list.length){
      box.innerHTML = "<p class='hint'>この年度の取り込みはまだありません。</p>";
      return;
    }
    box.innerHTML = "<table class='tp'><tr><th>入れた日時</th><th>入れた人</th>"
      + "<th>件数</th><th></th></tr>"
      + list.map(h => "<tr><td>"
          + escText(impWhen(h.at)) + "</td>"
          + "<td>" + escText(whoName(h.by) || "（手元）") + "</td>"
          + "<td>" + h.n + "件</td><td>"
          + (h.undone
              ? "取り消し済み（" + escText(whoName(h.undone.by) || "手元") + "・"
                + escText(impWhen(h.undone.at)) + "）"
              : "<button class='btn'" + (lk ? " disabled" : "")
                + " data-imp='" + escText(h.id) + "'>取り消す…</button>")
          + "</td></tr>").join("")
      + "</table>";
    box.onclick = ev => {
      const btn = ev.target.closest("button[data-imp]");
      if(!btn) return;
      const h = list.find(x => x.id === btn.dataset.imp);
      if(h) impUndoAsk(h);
    };
  });
}

/* 押す前に、戻すコマと残すコマを全部見せる */
function impUndoAsk(head){
  if(typeof isLocked === "function" && isLocked())
    return toast("この面はロックしてある。<b>直すには、上のロックを押す</b>");
  impUndoPlan(head, plan => {
    const row = x => "<tr><td>"
      + escText((dd => (dd.getMonth() + 1) + "/" + dd.getDate())(addDays(parseISO(x.m), x.d))) + "</td>"
      + "<td>" + escText((SLOT_BY_ID[x.s] || {}).name || x.s) + "</td>"
      + "<td>" + escText(impLayerName(x.l, x.t)) + "</td>"
      + "<td>" + escText(impCellText(x.cur)) + "</td>"
      + "<td>" + escText(impCellText(x.b)) + "</td></tr>";
    const table = (rows, h) => !rows.length ? "" :
      "<div class='tpwrap impundo'><table class='tp'><tr><th>日付</th><th>校時</th><th>対象</th>"
      + "<th>" + h[0] + "</th><th>" + h[1] + "</th></tr>" + rows.map(row).join("") + "</table></div>";
    const leftNote = !plan.left.length ? "" :
      "<b>入れたあとで直されている " + plan.left.length + "件は戻しません。</b>"
      + "直した人の予定を消さないためです。必要なら手で直してください。"
      + table(plan.left, ["いま（直されたもの）", "取り込む前"]);
    /* **戻すものが1つも無いなら、「戻す」を出さない。**
       0件の「戻す」は、押しても何も起きないボタンになる */
    if(!plan.back.length){
      if(!plan.left.length)
        return toast("この取り込みで入れたコマは、もう全部、入れる前に戻っています");
      return askOk({
        title: "戻せるコマがありません",
        lines: [leftNote],
        goLabel: null, noLabel: "閉じる"
      });
    }
    askOk({
      title: plan.back.length + "件を取り込む前に戻しますか",
      lines: [
        escText(impWhen(head.at)) + " に " + escText(whoName(head.by) || "手元") + " が入れた "
          + head.n + "件 のうち、<b>入れたときのままの " + plan.back.length + "件</b>を戻します。"
          + "<br>戻ったものは、当たるクラス全部の紙に出ます（保存で届きます）。",
        table(plan.back, ["いま", "戻したあと"]),
        leftNote
      ].filter(Boolean),
      goLabel: "戻す",
      onYes: () => {
        const n = impUndoApply(plan);
        toast("<b>" + n + "件</b>を取り込む前に戻した"
            + (plan.left.length ? "（直されていた " + plan.left.length + "件は残した）" : "")
            + "。<b>保存</b>で全員の紙に届きます");
        if(typeof redrawCenter === "function") redrawCenter(true);
        if(impFlow) impFlow.just = null;
        impHistPaint();
      }
    });
  });
}
