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
                          その日に入れたコマの「入れる前」と「入れたもの」。
                          1マスに入りきらないときは k を進めて分ける。

   *日ごとに分ける理由*：1年ぶんを1マスに入れると、シートの1マスの上限
   （5万字）を超える。日ごとなら、多い日でも数十コマで収まる。

   *字の持ち方*：中身は JSON を encodeURIComponent した字にする。
   題名は HTML として持つ欄で、記号を入れると escape の往復で字が変わる
   （→ spmonth.js の希望と同じ理由）。英数字と % だけなら変わらない。

   *戻すもの*：**入れたときのままのコマだけ。** 入れたあとで誰かが
   手で直したコマは戻さずに残し、名指しする ── 最後に書いた人の意図を
   取り消しで消さない（「勝つのは最後に書かれたもの」と同じ考え）。

   書き込みはふだんのコマと同じ1本道（Backend.cellChanged）を通す。
   競合の止め・上書きの知らせ・たんぽぽの覆りが、そのまま効く。 */

const IMP_HEAD = "imp:h:";
const IMP_BODY = "imp:b:";
/* 1マスに入れる字の上限。シートの上限は 50,000 字。余裕を持たせる */
const IMP_CHUNK = 40000;
/* コマの中身のうち、保存で送るもの（→ backend.js patchOf） */
const IMP_FIELDS = ["title", "note", "subject", "sp", "short", "u"];

const impPack = x => encodeURIComponent(JSON.stringify(x)).replace(/'/g, "%27");
function impUnpack(s){
  try{ return JSON.parse(decodeURIComponent(plain(s))); }
  catch(e){ return null; }
}
/* コマの中身を控える。**空のコマは null。** 戻すときは空に戻す（行を消す） */
function impSnap(e){
  if(!e || isEmptyCell(e)) return null;
  const o = {};
  for(const f of IMP_FIELDS) if(e[f]) o[f] = e[f];
  return o;
}
function impSame(a, b){
  if(!a || !b) return !a && !b;
  return IMP_FIELDS.every(f => (a[f] || "") === (b[f] || ""));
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
  if(rec.cells[k]) return k;
  rec.cells[k] = {m: iso(mon), l: layer, t: target || "", d, s: slot,
                  b: impSnap(e), a: null};
  rec.order.push(k);
  return k;
}
function impRecAfter(rec, k, e){ rec.cells[k].a = impSnap(e); }

/* 書き終えたら呼ぶ。中身を日ごとに置き、見出しを最初の月曜に置く */
function impRecFinish(rec){
  if(!rec.order.length) return null;
  const keep = monday;
  const byDay = {};
  for(const k of rec.order){
    const c = rec.cells[k], dk = c.m + "|" + c.d;
    (byDay[dk] || (byDay[dk] = [])).push({l:c.l, t:c.t, s:c.s, b:c.b, a:c.a});
  }
  const weeks = {};
  try{
    for(const dk in byDay){
      const [m, d] = dk.split("|");
      weeks[m] = true;
      let part = [], n = 0;
      const put = () => {
        if(!part.length) return;
        impPut_(parseISO(m), +d, IMP_BODY + rec.id + ":" + n, impPack({v:1, c:part}));
        part = []; n++;
      };
      for(const x of byDay[dk]){
        part.push(x);
        if(impPack({v:1, c:part}).length > IMP_CHUNK && part.length > 1){
          part.pop(); put(); part.push(x);
        }
      }
      put();
    }
    const head = {v:1, id: rec.id, at: Date.now(), by: myEmail(),
                  n: rec.order.length, weeks: Object.keys(weeks).sort(), undone: null};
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
const impPutHead_ = head => impPut_(impHeadMon(fy()), 0, IMP_HEAD + head.id, impPack(head));

/* ── 履歴を読む ─────────────────────────────── */

/* 見出しの週を読んでから、その年度の取り込みを新しい順に返す */
function impHistory(then){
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
        if(h && h.id) out.push(h);
      }
    } finally { monday = keep; }
    out.sort((a, b) => b.at - a.at);
    then(out);
  });
}

/* ── 取り消しの段取り ─────────────────────────────
   **入れた週を読み直してから**、戻すコマと残すコマを分ける。
   古い控えで見比べると、他の先生が直したばかりのコマを戻してしまう。 */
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
  const back = [], left = [], bodies = [];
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
        for(const c of (body && body.c) || []){
          const cur = (impBank(wk, c.l, c.t))[ck(d, c.s)];
          const x = {m, d, l: c.l, t: c.t, s: c.s, b: c.b, a: c.a, cur: impSnap(cur)};
          (impSame(x.cur, c.a) ? back : left).push(x);
        }
      }
    }
  } finally { monday = keep; }
  return {head, back, left, bodies};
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
  impHistory(list => {
    if(!list.length){
      box.innerHTML = "<p class='hint'>この年度の取り込みはまだありません。</p>";
      return;
    }
    box.innerHTML = "<table class='tp'><tr><th>入れた日時</th><th>入れた人</th>"
      + "<th>件数</th><th></th></tr>"
      + list.map(h => "<tr><td>" + escText(impWhen(h.at)) + "</td>"
          + "<td>" + escText(whoName(h.by) || "（手元）") + "</td>"
          + "<td>" + h.n + "件</td><td>"
          + (h.undone
              ? "取り消し済み（" + escText(whoName(h.undone.by) || "手元") + "・"
                + escText(impWhen(h.undone.at)) + "）"
              : "<button class='btn' data-imp='" + escText(h.id) + "'>取り消す</button>")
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
    if(!plan.back.length && !plan.left.length)
      return toast("この取り込みで入れたコマが見つかりません");
    askOk({
      title: plan.back.length + "件を取り込む前に戻しますか",
      lines: [
        escText(impWhen(head.at)) + " に " + escText(whoName(head.by) || "手元") + " が入れた "
          + head.n + "件 のうち、<b>入れたときのままの " + plan.back.length + "件</b>を戻します。"
          + "<br>戻ったものは、当たるクラス全部の紙に出ます（保存で届きます）。",
        table(plan.back, ["いま", "戻したあと"]),
        plan.left.length
          ? "<b>入れたあとで直されている " + plan.left.length + "件は戻しません。</b>"
            + "直した人の予定を消さないためです。必要なら手で直してください。"
            + table(plan.left, ["いま（直されたもの）", "取り込む前"])
          : ""
      ].filter(Boolean),
      goLabel: "戻す",
      onYes: () => {
        const n = impUndoApply(plan);
        toast("<b>" + n + "件</b>を取り込む前に戻した"
            + (plan.left.length ? "（直されていた " + plan.left.length + "件は残した）" : ""));
        if(typeof redrawCenter === "function") redrawCenter(true);
        impHistPaint();
      }
    });
  });
}
