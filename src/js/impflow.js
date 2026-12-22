/* ==================================================================
   impflow.js — 「年間行事からコマを作る」の、段階の入口と状態

   貼る → 確かめて入れる → 入れた後（取り消す）の3段。
   年に数回しか開かないので、**手順を覚えていない人が開く**前提で作る。
   入口を3つとも初めから並べ、それぞれに「今の状態」を1行で出す。
   中の操作は、選んでいる段のぶんだけを出す。

   決まり（`-` リポジトリ principles/self-evident-flow.md）
     ・入口と下の段（やめる・次の一手）の位置を、どの段でも動かさない
       （窓の高さを固定し、中身だけを送る → css .evflow）
     ・強い塗りのボタンは、どの状態でも0か1
     ・「先に◯◯してください」を文で出さない。進めない入口は押せない形にし、
       開く条件を状態の1行に書く

   *状態は覚えず、そのつど確かめる*：窓を開いたとき・連携シートの
   タブから戻ったときに、シートと取り込みの履歴を読み直す。
   画面に覚えさせると、ほかの人が貼った・取り消したことが出ない。

   時数表の取り込み（同じ窓を使う）には、ここは働かない。
================================================================== */

let impFlow = null;      /* 行事計画の窓を開いているあいだだけ持つ */

const impFlowOn = () => !!impFlow && impPlanKind === "events";

function impFlowStart(){
  impFlow = {step: 1,
             sheet: {st: "wait", n: 0, text: ""},   /* wait none empty has err */
             read: null,                            /* 読んだときの字（貼り直しを見分ける） */
             hist: null,                            /* 取り込みの履歴。null は読んでいる途中 */
             just: null};                           /* この窓で入れたもの {n, skip, off} */
  impFlowPaint();
  impSheetPeek();
}
function impFlowEnd(){ impFlow = null; }

/* 連携シートの今を見る。**無いときに作らない**（作るのは「開く」を押したとき） */
function impSheetPeek(){
  const f = impFlow;
  if(!f) return;
  Backend.eventSheetRead(r => {
    if(impFlow !== f) return;                /* 閉じて開き直した後に届いた返事 */
    impFlowSheet(impSheetText(r));
  }, e => {
    if(impFlow !== f) return;
    const why = String(e);
    f.sheet = {st: /まだ連携シートがありません/.test(why) ? "none" : "err", n: 0, text: "", why};
    impFlowPaint();
  });
}
/* 返ってきた行を、読み取りに渡す1本の字にする */
const impSheetText = r => ((r && r.rows) || []).map(line => line.join("\t")).join("\n");
function impFlowSheet(text){
  const n = text.split("\n").filter(x => x.trim()).length;
  impFlow.sheet = {st: n ? "has" : "empty", n, text};
  impFlowPaint();
}
/* 連携シートのタブから戻ってきた。**貼ってきたはずなので、見直す** */
function impFlowBack(){
  if(impFlowOn() && $("impPlanDlg").open && impFlow.step === 1) impSheetPeek();
}

/* 読み終えた（impPlanRead_ から）。**入れるものがある時だけ、次の段へ進む。**
   1件も無ければ貼る段に残り、理由をその場に出す */
function impFlowRead(text){
  impFlow.read = text;
  impFlow.just = null;
  impFlow.step = impPlanRows && impPlanRows.length ? 2 : 1;
  impFlowPaint();
}
/* 入れ終えた。窓は閉じない ── 取り消す口が、そのまま目の前にある */
function impFlowDone(r, off){
  impFlow.just = {n: r.n, skip: r.skip, off};
  impFlow.step = 3;
  impFlow.hist = null;
  impFlowPaint();
  impHistPaint();
}

/* 入口を押した。**②は、読んだ後に貼り直されていれば読み直す** */
function impFlowGo(step){
  if(!impFlowOn()) return;
  if(step === 2 && (!impPlanRows || !impPlanRows.length
                    || impFlow.read !== impFlow.sheet.text)) return impSheetRead();
  impFlow.step = step;
  impFlowPaint();
}

/* ── 状態の1行 ──────────────────────────────
   **どれも1行で切れずに読める長さにする**（狭い幅で折り返すと、下の物が動く） */
function impFlowState(){
  const f = impFlow, s = f.sheet, rows = impPlanRows || [];
  const n = rows.length - impSkip.size;
  const over = rows.filter((x, i) => x.over && !impSkip.has(i)).length;
  const last = f.hist && f.hist[0];
  return [
    s.st === "wait"  ? "シートを見ています"
    : s.st === "none"  ? "シートはまだ無い"
    : s.st === "empty" ? "まだ貼っていない"
    : s.st === "err"   ? "シートを読めない"
    : "貼ってある " + s.n + "行",
    f.just ? f.just.n + "件を入れた"
    : rows.length && f.read !== s.text ? "貼り直しを未読"
    : rows.length ? "入れる " + n + "件" + (over ? "・上書き " + over : "")
    : s.st === "has" ? "まだ読んでいない" : "貼ると開く",
    f.hist === null ? "履歴を見ています"
    : !last ? "まだ入れていない"
    : last.undone ? "前回分は取消済み"
    /* 履歴の件数は、中身の変わったコマだけ（同じ予定は戻すものが無い） */
    : f.just ? "取り消せる " + last.n + "件"
    : "前回 " + impWhen(last.at).split(" ")[0] + "・" + last.n + "件"
  ];
}

function impFlowPaint(){
  if(!impFlowOn()) return;
  const f = impFlow, s = f.sheet, st = impFlowState();
  const rows = impPlanRows || [];
  const can = [true, s.st === "has" || rows.length > 0, !!(f.hist && f.hist.length) || f.step === 3];
  for(let i = 1; i <= 3; i++){
    const b = $("ipStep" + i);
    b.disabled = !can[i - 1];
    if(i === f.step) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
    $("ipStep" + i + "St").textContent = st[i - 1];
  }
  const locked = isLocked();
  $("ipSheetRow").hidden = f.step !== 1;
  $("ipGrid").hidden     = f.step !== 2;
  $("ipHistWrap").hidden = f.step !== 3;
  /* 読んだ結果の知らせ。**読んだ後にだけ意味がある** */
  $("ipWarn").hidden     = f.step === 3 || (f.step === 1 && rows.length > 0);
  if(f.step === 1)
    $("ipStat").textContent = s.st === "err" ? s.why
      : f.read !== null && !rows.length && f.read === s.text && s.st === "has"
        ? "入れられる予定が 0件でした" : "";
  else if(f.step === 2)
    $("ipStat").textContent = impSkip.size ? "チェックを外した " + impSkip.size + "件は入れない" : "";

  $("ipReadRow").hidden = f.step === 3 || !$("ipStat").textContent;
  /* 次の一手は右下の同じ場所。**貼る前だけは、シートを開くほう** */
  const open = s.st === "none" || s.st === "empty" || s.st === "err";
  $("ipSheetOpen").classList.toggle("go", f.step === 1 && open);
  $("ipSheetRead").hidden = f.step !== 1;
  $("ipSheetRead").classList.toggle("go", s.st === "has");
  $("ipSheetRead").disabled = s.st === "none";      /* 読むシートがまだ無い */
  $("ipGo").hidden = f.step !== 2;
  $("ipGo").disabled = !!f.just || locked || rows.length <= impSkip.size;
  if(f.step === 2) $("ipGo").textContent = f.just ? "入れた"
    : (rows.length - impSkip.size) + "件を入れる";
  $("ipClose").textContent = f.step === 3 || f.just ? "閉じる" : "やめる";
  $("ipClose").classList.toggle("go", f.step === 3 && !!f.just);
  $("ipJust").hidden = !f.just;
  if(f.just) $("ipJust").innerHTML = "<b>" + f.just.n + "件を入れた。まだ全員には届いていない。</b>"
    + "閉じて紙を確かめ、「保存・反映」を押すと届く。"
    + (f.just.skip ? "<br>" + f.just.skip + "件は紙に入る場所が無く、入れていない。" : "");
  $("ipLock").hidden = !(locked && f.step > 1);
}

/* チェックを付け外しした（impPlanCount_ から） */
const impFlowCount_ = () => impFlowPaint();

/* ── 上書きになる行 ───────────────────────────
   入れる先に、もう別の予定がある行に印を付ける。**確かめるのはまずここ。**
   当たる週を読んでから見比べる（読んでいない週は空に見える） */
function impWeeksOf(rows){
  const byFy = {};
  for(const r of rows){
    const mon = mondayOf(r.dt);
    (byFy[fyOf(mon)] || (byFy[fyOf(mon)] = {}))[iso(mon)] = true;
  }
  return byFy;
}
function impMarkOver(rows, then){
  const w = Wait.begin("入れる先の週を読んでいます");
  readByFy(impWeeksOf(rows), () => {
    Wait.end(w);
    const keep = monday;
    try{
      for(const r of rows){
        monday = mondayOf(r.dt);
        const d = Math.round((r.dt - monday) / 86400000);
        const cur = impBank(week(), r.to.layer, r.to.target)[ck(d, r.slot)];
        const t = cur && !isEmptyCell(cur) ? impCellText(cur) : "";
        /* **備考も見比べる。** 行事名が同じでも、備考を書いた行は今の備考を
           書き替える（impEvWrite）。題名だけ比べると「同じ」と出てしまう */
        const was = cur ? plain(cur.note).trim() : "";
        const memo = !!r.note && !!was && was !== plain(escText(r.note)).trim();
        r.now  = t + (memo ? "（備考：" + was + "）" : "");
        r.next = r.title + (memo ? "（備考：" + r.note + "）" : "");
        r.over = !!t && (t !== r.title || memo);
      }
    } finally { monday = keep; }
    then();
  });
}
