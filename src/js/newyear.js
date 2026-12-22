/* ==================================================================
   newyear.js — 「新年度の準備」の、段階の入口と状態

   前年度の保管／クラス・専科／基本時間割／行事・A/B週／確かめる の5段。
   年に1回、手順を知らない人が開く。だから
     ・入口を5つとも初めから並べ、それぞれに今の状態（残り2・済み）を出す
     ・中の項目は、選んでいる段のぶんだけを出す
     ・強い塗りのボタンは、どの状態でも0か1。次の一手だけに付ける
     ・まだ始められないものは押せない形にし、始められる条件を状態に書く
     ・段どうしは止め合わない（本当に前が要る項目だけを止める）
   考え方は `-` リポジトリの principles/self-evident-flow.md。

   **判定はサーバが持つ**（gas/Store.gs yearSetup）。画面が判定すると、
   片方だけ直したときに食い違う。状態は覚えず、窓を閉じるたびに読み直す。

   **年度は、今日の日付で決める。** 開いている週の月曜から決めていた頃は、
   4/1 が木曜の年に、4/4 まで前の年度の画面が出ていた。3月からは次の年度を出す。
   **使い始める前の年度（off）は済んだ扱い**なので、3月を待たずに次の年度を出す。
================================================================== */

let nySt = null;         /* サーバが返した状態 */
let nyY = 0;             /* 準備している年度 */
let nyStage = "";        /* 開いている段 */
let nyBack = null;       /* 窓を閉じたら戻る週。null なら戻らない */
let nyRows = null;       /* 前年度の行数。数えるのが遅いので、窓を開いているあいだ使い回す */
let nyFrom = 0;          /* この画面を使い始める年度（サーバの設定）。0 ならまだ知らない */
let nySeq = 0;           /* 追い越した返事を捨てるための番号 */

const nyThis = () => { const d = new Date(); return d.getMonth() >= 2 ? d.getFullYear() : d.getFullYear() - 1; };

/* 未了かどうかだけを、静かに見に行く。**立ち上がりで1回。** 4/1 から出す */
function pollNewYear(){
  if(!Backend.isGas()) return;
  const y = fyOf(new Date());
  Backend.yearSetup(y, null, r => paintNewYear(r), () => {});
}
/* off ＝ この画面を使い始める前の年度。**知らせを出さない**
   （やることは無いのに橙色だけが消えない） */
function paintNewYear(r){
  nyFrom = +r.from || 0;
  if(r.year !== fyOf(new Date())) return;      /* 3月に次の年度を見ているだけ */
  $("navNewYear").hidden = r.done || r.off;
  $("nyHint").textContent = r.off ? r.year + "年度は済んだ扱い。" + (r.year + 1) + "年度の準備を始められる"
    : r.done ? r.year + "年度は済み" : r.year + "年度は残り " + r.left;
}

function openNewYearDlg(){
  nyY = nyYears()[0];
  nyPaintYears();
  nyBack = monday;
  $("nyDlg").showModal();
  nyStart();
}
/* 選べる年度。先頭が初めに出す年度。3月と、今の年度が使い始める前の年度の間は、
   次の年度と今の年度の2つ。**ほかの月は選ばせない** */
function nyYears(){
  const now = fyOf(new Date());
  return nyThis() > now || nyFrom > now ? [now + 1, now] : [now];
}
function nyPaintYears(){
  const ys = nyYears();
  $("nyYear").innerHTML = ys.map(y => "<option value='" + y + "'>" + y + "年度</option>").join("");
  $("nyYear").value = String(nyY);
  $("nyYear").disabled = ys.length < 2;
}
function nyPickYear(y){ nyY = y; nyStart(); }
function nyStart(){
  nySt = null; nyStage = ""; nyRows = null;
  nyPaint();
  if(!Backend.isGas()){
    $("nyStat").textContent = "手元では判定できない（シートを見ないと分からない）";
    return;
  }
  /* **開く窓はどれも「開いている週の年度」を直す。** 準備する年度の第1週へ
     移しておき、窓を閉じたら元の週へ戻す */
  const to = parseISO(firstMonday(nyY));
  if(iso(to) !== wkKey()) gotoMonday(to);
  loadNewYear();
}
function nyClosed(){
  const back = nyBack;
  nyBack = null; nySeq++;
  if(back && iso(back) !== wkKey()) gotoMonday(back);
}

function loadNewYear(){
  const me = ++nySeq;
  Backend.yearSetup(nyY, nyRows, r => { if(me === nySeq) nyGot(r); },
    why => { if(me === nySeq) $("nyStat").textContent = why; });
}
function nyGot(r){
  nySt = r;
  const arc = r.items.find(x => x.key === "arc");
  if(arc && arc.act && arc.level !== "wait") nyRows = arc.rows;
  /* 後で入れると決めたものしか残っていなければ、その段から開く（入れに来た人） */
  if(!nyStage) nyStage = (r.items.find(x => x.key === r.next)
                       || r.items.find(x => x.level === "later") || {stage:"open"}).stage;
  nyPaint();
  const from = nyFrom;
  paintNewYear(r);
  /* 立ち上がりの問い合わせが届いていなかった時は、ここで初めて次の年度を選べると分かる */
  if(nyFrom !== from) nyPaintYears();
}
/* どこかの窓が閉じた・保存が終わった。**準備の画面を開いているときだけ見直す** */
function nySaved(){ if($("nyDlg").open && nySt) loadNewYear(); }

/* 押す先。**どの窓も、準備の画面の上に開く。** 準備の画面は閉じない
   （閉じると、どこまでやったかを見失う） */
const NY_ACT = {
  arc:     ["保管を進める",       () => { nyRows = null; openArcDlg(nyY - 1); }],
  roster:  ["クラス・専科を開く", () => openRosterDlg()],
  tanpopo: ["組分けを開く",       () => openTpGroupDlg()],
  target:  ["出す先を決める",     () => openTgDlg()],
  base:    ["基本時間割を開く",   () => openBaseDlg()],
  events:  ["行事表を貼る",       () => openEventsDlg()],
  ab:      ["起点を直す",         () => openAbDlg()],
  plan:    ["週案シートを作る",   () => makePlanSheets()]
};
const NY_MARK = {ok:"✓", ng:"・", wait:"－", later:"－", skip:"✓"};

function nyPaint(){
  const r = nySt, st = r ? r.stages : [];
  /* 入口。**中身だけを替え、作り直さない**（位置も焦点も動かさない） */
  const box = $("nySteps");
  if(!box.children.length)
    box.innerHTML = [1, 2, 3, 4, 5].map(i =>
      "<button class='ipstep' data-i='" + (i - 1) + "'><b></b><span></span></button>").join("");
  [...box.children].forEach((b, i) => {
    const s = st[i];
    b.disabled = !s;
    b.firstChild.textContent = s ? (i + 1) + " " + s.label : "";
    b.lastChild.textContent = s ? s.state : "見ています";
    if(s && s.key === nyStage) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
    b.onclick = () => { nyStage = s.key; nyPaint(); };
  });
  $("nyStat").textContent = !r ? ""
    : r.off ? "済んだ扱い（この画面を使い始める前の年度）"
    : r.done ? "全部済んだ" : "残り " + r.left;
  const mine = r ? r.items.filter(x => x.stage === nyStage) : [];
  const now = mine.find(x => x.level === "ng");       /* 強く塗るのは、この項目だけ */
  $("nyOut").innerHTML = mine.map(x => nyItem(x, x === now)).join("");
  wireHelp();
  for(const b of $("nyOut").querySelectorAll("[data-a]"))
    b.onclick = () => { if(Wait.guard()) Backend.readyYear(NY_ACT[b.dataset.a][1]); };
  for(const b of $("nyOut").querySelectorAll("[data-skip]"))
    b.onclick = () => nyTick("skip." + b.dataset.skip, b.dataset.on === "1");
  for(const b of $("nyOut").querySelectorAll("[data-later]"))
    b.onclick = () => nyTick("later." + b.dataset.later, true);
  nyPaintNext(!!now);
}
function nyItem(x, now){
  const off = x.level === "wait", act = NY_ACT[x.act];
  /* 合っているかを人が見るだけの項目は、「合っている」のほうを次の一手にする */
  const look = now && x.key === "variant" && x.skip;
  /* wait は「処理中」のかぶせ（.wait）と同じ名前。そのまま付けると項目が浮いて重なる */
  return "<div class='nyit " + (x.level === "wait" ? "notyet" : x.level) + "'>"
    + "<span class='nymk' aria-hidden='true'>" + NY_MARK[x.level] + "</span>"
    + "<div class='nytx'><b data-help='ny_" + x.key + "'>" + escText(x.label) + "</b>"
    + "<p>" + escText(x.state)
    + (x.level === "skip" ? "（「" + escText(x.skip) + "」と決めた" + (x.by ? "・" + escText(whoName(x.by)) : "") + "）" : "")
    + (x.level === "later" ? "（後で入れる" + (x.by ? "・" + escText(whoName(x.by)) : "") + "）" : "")
    + "</p>" + (x.detail && x.level !== "skip" ? "<p class='hint'>" + escText(x.detail) + "</p>" : "") + "</div>"
    + (x.skip && x.level !== "wait" && x.level !== "ok"
       ? "<button class='btn" + (look ? " go" : "") + "' data-skip='" + x.key + "' data-on='" + (x.level === "skip" ? 0 : 1) + "'>"
         + (x.level === "skip" ? "決め直す" : escText(x.skip)) + "</button>" : "")
    + (x.canLater && x.level === "ng"
       ? "<button class='btn' data-later='" + x.key + "'>後で入れる</button>" : "")
    + "<button class='btn" + (now && !look ? " go" : "") + "' data-a='" + x.act + "'"
    + (off ? " disabled" : "") + ">" + act[0] + "</button></div>";
}

/* 右下の次の一手。**いつも同じ場所。** この段に残りがあるあいだは塗らない */
function nyNextStage(){
  const s = nySt.stages, i = s.findIndex(x => x.key === nyStage);
  if(nySt.items.some(x => x.stage === nyStage && x.level === "ng")) return s[i + 1] || null;
  /* **先へ進むほうを先に探す。** 飛ばしてきた段へは、先に残りが無くなってから戻る */
  const has = x => nySt.items.some(y => y.stage === x.key && y.level === "ng");
  return s.slice(i + 1).find(has) || s.slice(0, i).find(has) || (nyStage === "open" ? null : s[4]);
}
function nyPaintNext(busy){
  const b = $("nyNext");
  b.hidden = !nySt;
  if(!nySt) return;
  const to = nyNextStage();
  b.textContent = to ? "次へ：" + (nySt.stages.indexOf(to) + 1) + " " + to.label
                     : md(parseISO(nySt.start)) + "の週を開いて見る";
  b.classList.toggle("go", !busy);
}
function nyGoNext(){
  const to = nyNextStage();
  if(to){ nyStage = to.key; return nyPaint(); }
  nyBack = null;                       /* 準備した週に、そのまま残る */
  $("nyDlg").close();
  openView({kind:"class", cls:allClasses()[0]});
}

function nyTick(key, on){
  if(!Wait.guard()) return;
  const w = Wait.begin("記録しています", true), me = ++nySeq;
  Backend.tickYearSetup(nyY, key, on, nyRows,
    r => { Wait.end(w); if(me === nySeq) nyGot(r); },
    why => { Wait.end(w); toast(why); });
}

/* 週案シートを作る。**これまではエディタからしか走らせられなかった。** */
function makePlanSheets(){
  if(!Wait.guard()) return;
  const w = Wait.begin("週案シートを作っています", true);
  Backend.setupPlanSheets(r => {
    Wait.end(w);
    toast("週案シートを " + ((r && r.made && r.made.length) || 0) + " 枚作った");
    nySaved();
  }, why => { Wait.end(w); toast(why); });
}

/* ── たんぽぽ時間割の出す先（既定の1本だけ）────────────
   2本以上を持つ・名前を変えるのは、たんぽぽの面の「出す先を直す」で。 */
let tgList = [];
function openTgDlg(){
  $("tgWhy").innerHTML = "";
  Backend.tpTargets(list => {
    tgList = list;
    const now = list.find(x => x.def);
    $("tgNow").textContent = now ? "今は「" + now.name + "」" : "まだ無い";
    $("tgUrl").value = now ? now.url : "";
    $("tgDlg").showModal();
  }, why => toast(why));
}
function saveTgDlg(){
  const url = $("tgUrl").value.trim();
  const bad = why => { $("tgWhy").innerHTML = "<div class='box'>" + escText(why) + "</div>"; };
  if(!url) return bad("URLを貼る");
  if(!Wait.guard()) return;
  const w = Wait.begin("出す先を確かめています", true, $("tgSave"));
  const ng = why => { Wait.end(w); bad(why); };
  /* **開けることを確かめてから入れる。** 開けないURLを入れても、出すときまで気づけない */
  Backend.testTpTarget(url, r => {
    if(!r.ok) return ng(r.why || "このURLのファイルを開けない");
    const list = tgList.map(x => Object.assign({}, x));
    const now = list.find(x => x.def);
    if(now){ now.url = url; if(r.file) now.name = r.file; }
    else list.push({name: r.file || "たんぽぽ時間割", url, def: true});
    Backend.saveTpTargets(list, () => {
      Wait.end(w);
      tpTargets = null;                /* たんぽぽの面は、次に開いたとき読み直す */
      $("tgDlg").close();
      toast("出す先を「" + (r.file || "たんぽぽ時間割") + "」にした");
    }, ng);
  }, ng);
}
