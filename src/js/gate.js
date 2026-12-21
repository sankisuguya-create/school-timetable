/* 入口と行き来。**この表がそのまま層になっている。**
     全学年 → 学校全体のマスター ／ ◯年 → 学年のマスター
     ◯-◯   → そのクラスの週案     ／ 音楽… → 専科の自分の週
   開いたものが「どこに入るか」を決めるので、
   「だれとして書くか」を別に選ばせない。 */

let lastTarget = null;   /* 直前に開いていたもの。「今週の週案」で戻る先 */

/* **次に開いたときも、直前の面から始める。**
   毎回入口へ戻すと、自分のクラスを開く1クリックが毎日起きる。
   控えと同じく端末にだけ覚えさせる（人ではなく端末が覚える）。 */
const LASTKEY = KEY + "/last";
/* 起動時に読む。**いなくなった面には戻さない**
   （学級編成・専科の枠が変わっているかもしれない）。 */
function loadLastTarget(){
  let v = null;
  try{ v = JSON.parse(localStorage.getItem(LASTKEY) || "null"); }catch(_){}
  if(!v || typeof v !== "object") return null;
  if(v.kind === "class"   && allClasses().indexOf(v.cls) >= 0)              return v;
  if(v.kind === "grade"   && grades().indexOf(String(v.grade)) >= 0)        return v;
  if(v.kind === "special" && specials().some(s => s.code === v.sp))         return v;
  if(v.kind === "school" || v.kind === "tanpopo")                         return v;
  return null;
}

/* 出力操作の表示はここだけで管理する。HTML側は同じ data-plan-output を持つ。 */
function showPlanOutputs(on){
  for(const button of document.querySelectorAll('[data-plan-output]')) button.hidden = !on;
}

/* 同期で返った読み込みが、他の操作の待機数を減らさないよう所有権を閉じ込める。 */
function loadAndDraw(draw, message, after){
  let drawn = false, landed = false, waiting = false;
  const finish = () => {
    landed = true;
    if(!drawn) return;
    if(waiting){ setBusy(false); waiting = false; }
    draw();
    if(after) after();
  };
  Backend.ready(finish);
  if(!landed){ setBusy(true, message); waiting = true; }
  try{ draw(); }catch(e){
    if(waiting){ setBusy(false); waiting = false; }
    throw e;
  }
  drawn = true;
  if(landed && after) after();
}

function drawGate(){
  /* 途中で例外が起きても「閉じる」だけが中央に残らないよう、先に初期状態を作る。 */
  $("gClose").hidden = !lastTarget;
  paintWeekLabel();
  const n = weekNo();
  $("weekNo").textContent = (n ? "第" + n + "週　" : "") + fy() + "年度";
  const cols = Math.max.apply(null,
    grades().map(g => classesOfGrade(g).length).concat([specials().length, 1]));
  const g = $("grid");
  g.style.setProperty("--cols", cols);

  const out = [];
  for(const gr of grades()){
    const cs = classesOfGrade(gr);
    out.push("<button class='master' data-go='grade' data-g='" + escText(gr) + "'>"
           + "<i></i>" + escText(gr) + "年</button>");
    for(let i = 0; i < cols; i++)
      out.push(cs[i]
        ? "<button class='tile cls' data-go='class' data-c='" + escText(cs[i]) + "'>"
          + escText(cs[i]) + "</button>"
        : "<span class='tile none'></span>");
  }
  out.push("<button class='master all' data-go='school'><i></i>全学年</button>");
  const sp = specials();
  for(let i = 0; i < cols; i++)
    out.push(sp[i]
      ? "<button class='tile sp' data-go='special' data-s='" + escText(sp[i].code) + "'>"
        + "<i></i>" + escText(spLabel(sp[i])) + "</button>"
      : "<span class='tile none'></span>");
  /* いちばん下にたんぽぽ。ここで交流級を選び、ここからだけ出す */
  out.push("<button class='master tp' data-go='tanpopo'><i></i>たんぽぽ</button>");
  let tpCs = [];
  try{ tpCs = tpChosen().filter(c => allClasses().indexOf(c) >= 0); }
  catch(_){ /* 交流級の旧キャッシュだけが壊れていても、学級の入口は表示する */ }
  const tpP  = tpCs.reduce((a, c) => a + tpCount(c), 0);
  out.push("<span class='tile note' style='grid-column:span " + cols + "'>"
    + (tpCs.length ? "交流級 " + tpCs.length + " クラス・児童 " + tpP + " 人"
                   : "交流級をまだ選んでいない")
    + "</span>");
  g.innerHTML = out.join("");

  for(const b of g.querySelectorAll("[data-go]")){
    b.onclick = () => {
      const k = b.dataset.go;
      markOpening(b);            /* 押したタイルにすぐ手ごたえを出す */
      openView(k === "class"   ? {kind:"class",   cls:b.dataset.c}
             : k === "grade"   ? {kind:"grade",   grade:b.dataset.g}
             : k === "special" ? {kind:"special", sp:b.dataset.s}
             : k === "tanpopo" ? {kind:"tanpopo"}
             : {kind:"school"});
    };
  }
  /* 週・年度・A週B週は**左のメニューだけが持つ。** ここには出さない */
  syncVariant();
}

/* **待たせない。** シートが届くのを待ってから描くと、押してから紙が出るまで
   何も起きない時間ができる。先にこの端末の控えで描いて、届いたら描き直す。
   届くまでは「読み込み中」を出しておく（古いものを見ているかもしれないため）。 */
function openView(v){
  saveNow();                      /* 出る前に、この端末の控えを書き切る */
  Backend.flush();                /* いまの画面を出る前に、書いたぶんを送る */
  /* **どこを開くかを先に決める。** そのあとで、その画面に要るシートだけを読む
     （読むものは view から決まるので、読む前に決まっていないといけない） */
  view = v;
  lastTarget = v;
  try{ localStorage.setItem(LASTKEY, JSON.stringify(v)); }catch(_){}
  selCell = null;
  pickSub = "";          /* 持っていた教科チップは、面を出ると手放す */
  /* 単元は「どの面の単元か」で読むものが変わる。面が決まった時点で読みに行く */
  if(typeof upViewChanged_ === "function") upViewChanged_();

  const tp = v.kind === "tanpopo";
  const draw = () => {
    if(view !== v) return;        /* もう別のところを開いている */
    $("gate").hidden = true;
    /* たんぽぽの面は週案の紙ではない。紙と入力パネルを引っこめて入れ替える */
    $("tpView").hidden = !tp;
    if(tp){
      $("stage").hidden = true;
      $("weekBar").hidden = true;
      $("monthBar").hidden = true;
      $("gradeBar").hidden = true;
      $("calBar").hidden = true;
      $("monthView").hidden = true;
      $("gradeView").hidden = true;
      document.querySelector(".panel").hidden = true;
      document.querySelector(".work").classList.add("no-panel");
    }
    /* たんぽぽの面には紙が無い。紙から出す操作（印刷・時数）は伏せる */
    showPlanOutputs(!tp);
    paintHeader();
    if(!tp) drawPalette();
    /* **行き先を変えたら、週の紙（教務必携用）に戻す。** 4週や学年の面の
       まま別のところへ飛ぶと、どこを見ているか分からなくなる ──
       入口からもセレクトからも、開いたものはまず週で出す */
    if(!tp) applyCenter("week");
    refreshWeek();
    if(!tp) fillPanel();
    applyLock();                  /* 画面ごとにロックを持つ */
    paintArchive();               /* 退避ずみの年度なら、そう言う */
  };

  loadAndDraw(draw, viewName() + " を開いています", () => {
    markOpening(null);
    Backend.prefetchWeek();       /* 次のクラスは待たせない */
  });
}
function showGate(){
  saveNow();
  Backend.flush();
  view = {kind:"gate"};
  selCell = null;
  $("gate").hidden = false;
  showPlanOutputs(true);
  drawGate();
  paintHeader();
  paintArchive();
  /* **届いた名簿で描き直す。** 控えで先に出しておき、年度の設定が
     古ければ届き次第タイルを組み直す（直した専科が入口に映る） */
  Backend.readyYear(() => {
    if(view.kind !== "gate") return;
    drawGate();
    paintHeader();
    paintArchive();
  });
}

/* 上の帯・左の並び・中央のセレクトの「いま」を合わせる。
   **「いま：◯年◯組」の行は置かない。** すぐ上の行き先の欄が同じことを
   言っていて、同じものを2か所に置くと、どちらを見ればよいかを毎回考える。 */
function paintHeader(){
  document.body.dataset.scope = view.kind === 'class' ? scope : view.kind;
  /* 面と入れる先が変わると、保存が「保存・反映」に変わる。**ここで一緒に塗る**
     （面を開いたときと、入れる先を選び直したときの両方がここを通る） */
  if(typeof paintSave === "function") paintSave();
  const open = view.kind !== "gate";
  for(const b of document.querySelectorAll(".nav[data-screen]"))
    b.setAttribute("aria-current", String(b.dataset.screen === (open ? "plan" : "gate")));
  /* 面を切り替えるものは、週案を開くまで押せない形にする。**押してから断らない。**
     disabled にはしない ── 中の「？」まで押せなくなる（押しても動かないのは main.js） */
  for(const b of document.querySelectorAll(".nav[data-center]"))
    b.setAttribute("aria-disabled", String(!open));
  $("outWhen").hidden = open;
  drawTargetSelect();
}

/* 中央のセレクト。入口へ戻らずに行き先を変えられる。
   並びは入口の表と同じ順（学級 → 学年 → 専科 → 全学年）。 */
function drawTargetSelect(){
  const sel = $("target");
  const groups = [
    ["学級",  allClasses().map(c => ["class:" + c, c])],
    ["学年",  grades().map(g => ["grade:" + g, g + "年"])],
    ["専科",  specials().map(s => ["special:" + s.code, spLabel(s)])],
    ["学校",  [["school:", "全学年"], ["tanpopo:", "たんぽぽ"]]]
  ];
  const cur = view.kind === "class"   ? "class:" + view.cls
            : view.kind === "grade"   ? "grade:" + view.grade
            : view.kind === "special" ? "special:" + view.sp
            : view.kind === "school"  ? "school:"
            : view.kind === "tanpopo" ? "tanpopo:" : "";
  sel.innerHTML = groups.map(([label, items]) =>
    "<optgroup label='" + label + "'>" + items.map(([v, t]) =>
      "<option value='" + escText(v) + "'" + (v === cur ? " selected" : "") + ">"
      + escText(t) + "</option>").join("") + "</optgroup>").join("");
  sel.disabled = !cur;
}
function onTargetChange(v){
  const [kind, rest] = String(v).split(":");
  openView(kind === "class"   ? {kind:"class",   cls:rest}
         : kind === "grade"   ? {kind:"grade",   grade:rest}
         : kind === "special" ? {kind:"special", sp:rest}
         : kind === "tanpopo" ? {kind:"tanpopo"}
         : {kind:"school"});
}
