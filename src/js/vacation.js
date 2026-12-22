/* ==================================================================
   vacation.js — 長期休みを、期間でまとめて「休み」にする

   夏休みを1日ずつ「休み」にすると30回押すことになる。始まりと終わりの日を
   入れて、1回で入れる。**全学年の面からだけ開く**（効く範囲が全クラス）。

   *書くもの*：1日ずつ入れる「休み」と同じ、全校層の `day` の1コマ（→ compose.js
     setDayForm）。専用の持ち方を作らないので、紙・時数・たんぽぽ・カレンダーに
     そのまま効き、入れたあとで1日だけ「ふつう」に戻すこともできる。
   *対象*：平日だけ。土曜はもともと授業が無い。もう休みの日には書かない。
   *年度*：開いている年度の中だけ。またぐ休み（春休み）は年度ごとに入れる。
   *戻す*：年間行事の取り込みと同じ記録（→ impundo.js）を残し、1回で戻す。
     見出しに kind:"vac" を付け、取り込みの履歴とは混ぜない。
================================================================== */

let vacTurn = 0;            /* 読んでいるあいだに日を変えたら、前の返事は捨てる */
let vacNow = null;          /* いま入れられる中身 {from, to, days} */

const vacDay = dt => md(dt) + "（" + DOW[(dt.getDay() + 6) % 7] + "）";
/* 選べる範囲。**その年度のシートがある週の、月曜から土曜まで** */
const vacMin = () => parseISO(firstMonday(fy()));
const vacMax = () => addDays(parseISO(firstMonday(fy() + 1)), -2);

/* 期間の平日を {dt, form, evs} にする。evs ＝ 休みにすると紙に出なくなる予定（全校・学年） */
function vacDays(from, to){
  const keep = monday, out = [];
  try{
    for(let dt = from; dt <= to; dt = addDays(dt, 1)){
      const d = (dt.getDay() + 6) % 7;
      if(d >= WEEKDAYS) continue;
      monday = mondayOf(dt);
      const w = week(), evs = [];
      const seen = (bank, who) => {
        for(const s of lessonSlots()){
          const e = (bank || {})[ck(d, s.id)], t = e ? plain(e.title).trim() : "";
          /* 校外行事が覆うコマは、休みの日にも出る */
          if(!t || (bank || {})[ck(d, TRIP_SLOT + s.id)] || w.school[ck(d, TRIP_SLOT + s.id)]) continue;
          if(!evs.some(x => x.t === t && x.who === who)) evs.push({t, who});
        }
      };
      seen(w.school, "全校");
      for(const g of Object.keys(w.grade || {}).sort()) seen(w.grade[g], g + "年");
      out.push({dt, form: dayForm(d), evs});
    }
  } finally{ monday = keep; }
  return out;
}

function openVacDlg(){
  for(const id of ["vacFrom", "vacTo"]){
    $(id).value = "";
    $(id).min = iso(vacMin()); $(id).max = iso(vacMax());
  }
  $("vacFy").textContent = fy() + "年度";
  vacLook();
  vacHist();
  $("vacDlg").showModal();
}
function vacPaint(html){
  const n = vacNow ? vacNow.days.filter(x => x.form !== "off").length : 0;
  $("vacStat").innerHTML = html;
  $("vacGo").disabled = !n || isLocked();
  $("vacGo").textContent = n ? n + "日を休みにする" : "休みにする";
}
/* 日を変えた。**入れる前に、何日ぶんで何が隠れるかを見せる** */
function vacLook(){
  const turn = ++vacTurn, from = parseISO($("vacFrom").value), to = parseISO($("vacTo").value);
  vacNow = null;
  $("vacStat").style.minHeight = "";
  if(archivedYearNow()) return vacPaint(ARCHIVED_WHY);
  if(!from || !to) return vacPaint("始まりの日と終わりの日を入れる。");
  if(from > to) return vacPaint("<b>終わりの日が、始まりの日より前です。</b>");
  if(from < vacMin() || to > vacMax())
    return vacPaint("<b>" + fy() + "年度で選べるのは、" + vacDay(vacMin()) + "から" + vacDay(vacMax()) + "までです。</b>"
      + "年度をまたぐ休みは、年度ごとに入れる。");
  const weeks = {};
  for(let m = mondayOf(from); m <= to; m = addDays(m, 7)) weeks[iso(m)] = true;
  vacPaint("その週を読んでいます…");
  readByFy({[fy()]: weeks}, () => {
    if(turn !== vacTurn) return;
    const days = vacDays(from, to), n = days.filter(x => x.form !== "off").length;
    vacNow = {from, to, days};
    const off = days.length - n, sp = days.filter(x => x.form === "special");
    const evs = days.filter(x => x.form !== "off" && x.evs.length);
    vacPaint([
      !days.length ? "<b>この期間に平日はありません。</b>"
        : !n ? "<b>この期間の平日は、もう全部休みです。</b>"
        : "<b>" + vacDay(from) + "から" + vacDay(to) + "までの平日 " + n + "日</b>を休みにします。"
          + (off ? "ほかの " + off + "日は、もう休みです。" : ""),
      sp.length ? "特別校時の日も休みになります：" + sp.map(x => vacDay(x.dt)).join("、") : "",
      evs.length ? "<b>⚠ 1〜6校時に予定が入っている日があります。</b>休みにすると紙に出なくなります（消えはしません）。"
        + "<br>" + evs.slice(0, 6).map(x => vacDay(x.dt) + "　"
            + x.evs.slice(0, 3).map(e => escText(e.t) + "（" + e.who + "）").join("・")
            + (x.evs.length > 3 ? " ほか" + (x.evs.length - 3) + "件" : "")).join("<br>")
        + (evs.length > 6 ? "<br>ほか " + (evs.length - 6) + "日" : "") : "",
      n && isLocked() ? "<b>この面はロックしてある。</b>閉じて、上のロックを外すと押せる。" : ""
    ].filter(Boolean).join("<br>"));
  });
}
/* 入れる。書く前に読んであるので、サーバ側の時刻（sat）は手元にある */
function vacGo(){
  if(!vacNow || isLocked() || archivedYearNow()) return;
  const {from, to} = vacNow, keep = monday, rec = impRecStart();
  let n = 0;
  try{
    for(const x of vacDays(from, to)){
      if(x.form === "off") continue;
      monday = mondayOf(x.dt);
      const d = Math.round((x.dt - monday) / 86400000), st = week().school, key = ck(d, DAY_SLOT);
      const was = (st[key] || {}).sat || 0, wasT = plain((st[key] || {}).title);
      const rk = impRecBefore(rec, monday, "school", "", d, DAY_SLOT, st[key]);
      st[key] = {title: escText(DAY_FORM.off.label), note:"", subject:null,
                 sat: was, by: myEmail(), at: Date.now()};
      impRecAfter(rec, rk, st[key]);
      Backend.cellChanged("school", "", d, DAY_SLOT, was, {year:fy(), monday:wkKey()}, wasT);
      n++;
    }
  } finally{ monday = keep; }
  impRecFinish(rec, {kind:"vac", from: iso(from), to: iso(to)});
  save();
  vacDone("✓ <b>" + n + "日を休みにした。まだ全員には届いていない。</b>「保存・反映」を押すと届く。");
}
/* 書いたあと。窓は閉じない ── 取り消す口が、そのまま下にある */
function vacDone(html){
  vacNow = null; vacTurn++;
  /* 文が短くなっても、下のボタンと一覧を動かさない */
  $("vacStat").style.minHeight = $("vacStat").offsetHeight + "px";
  vacPaint(html);
  redrawCenter(true);
  drawDayPanel();
  vacHist();
}

/* この年度にまとめて入れた休み。1つも無ければ出さない */
function vacHist(){
  impHistory(list => {
    $("vacHistWrap").hidden = !list.length;
    $("vacHist").innerHTML = list.map(h => "<div class='row'><span><b>" + vacDay(parseISO(h.from)) + "〜"
      + vacDay(parseISO(h.to)) + "　" + h.n + "日</b>　" + escText(whoName(h.by) || "手元") + "・" + escText(impWhen(h.at)) + "</span>"
      + (h.undone ? "<span>取り消し済み</span>"
                  : "<button class='btn' data-vac='" + escText(h.id) + "'>取り消す…</button>") + "</div>").join("");
    for(const b of $("vacHist").querySelectorAll("button"))
      b.onclick = () => vacUndo(list.find(h => h.id === b.dataset.vac));
  }, "vac");
}
function vacUndo(head){
  if(isLocked()) return vacPaint("<b>この面はロックしてある。</b>閉じて、上のロックを外すと取り消せる。");
  impUndoPlan(head, plan => {
    const n = plan.back.length, day = x => vacDay(addDays(parseISO(x.m), x.d));
    const sp = plan.back.filter(x => x.b);
    const left = plan.left.length ? "あとから形を変えた " + plan.left.map(day).join("、") + " は、そのまま残します。" : "";
    if(!n) return askOk({title:"戻す日がありません", lines:[left || "この期間は、もう休みではなくなっています。"],
                         goLabel:null, noLabel:"閉じる"});
    askOk({title: n + "日の休みを取り消しますか",
      lines: ["休みにする前の形に戻します。書いてあった予定は、そのまま出てきます。",
              sp.length ? sp.map(day).join("、") + " は特別校時に戻ります。" : "", left].filter(Boolean),
      goLabel: "取り消す",
      onYes: () => { impUndoApply(plan);
        vacDone("✓ <b>" + n + "日の休みを取り消した。まだ全員には届いていない。</b>「保存・反映」を押すと届く。"); }});
  });
}
