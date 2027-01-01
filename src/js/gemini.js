/* ==================================================================
   gemini.js — Gemini に丸投げするための「頼み文」と、その返事の読み方

   **表を読み取る仕事を、担当者ではなく Gemini にさせる。**
   固定時間割や行事計画は学校ごとに形が違い、アプリの読み方に合わせて
   貼り直すのは、年に数回しか触らない担当者には重い。
   担当者がするのは3つだけ：
     ① アプリの「Gemini に頼む文をコピー」を押す
     ② Gemini に貼り、学校の PDF を添えて送る
     ③ 返ってきたデータ（コードの枠の右上のコピー）をアプリに貼る

   *頼み文はそのつど作る*：クラス・教科・校時・学年は年度と学校で変わる。
   決め打ちの文を配ると、編成が変わった年に Gemini が古いクラスで答える。

   *返させる形は、アプリが字数と形で確かめられるものにする*：
   Gemini が正しく読んだかはアプリには分からない。分かるのは形だけなので、
   ずれたら「どのクラスの何曜日か」「何行目か」を名指しできる形にする。
   中身は、入れる前の一覧で人が見比べる。

   *個人情報*：固定時間割と行事計画に児童の情報は無い
   （`-` リポジトリ principles/learning-app-foundation.md §8）。
================================================================== */

/* 頼み文の終わりに付ける、返し方の決まり。2つの頼み文で同じにする */
const GEMINI_REPLY_RULES = [
  "返事は、下の形のデータだけを、コードブロック1つに入れて返してください。",
  "説明・前置き・まとめ・注意書きは書かないでください（コードブロックの外にも書かない）。",
  "読み取れない所は推測で埋めず、その所に全角の「？」を入れてください。"
];

/* ── 固定時間割 ─────────────────────────────── */

/* 1字 → 教科名。**アプリが読める字だけ**を出す（教科シートに無い教科は出さない） */
function geminiBaseMarks(){
  const out = [];
  for(const ch in FIXED_MARK){
    const sub = SUB_BY_CODE[FIXED_MARK[ch]];
    if(sub) out.push(ch + "＝" + sub.name);
  }
  return out;
}

function geminiBaseAsk(){
  const n = lessonSlots().length, cls = allClasses();
  const ex = ".".repeat(n);
  const sample = ["国算音国生", "国体算生国", "国道図図", "算国体国学", "体算と生音"]
    .map(s => (s + ex).slice(0, n)).join("/");
  return [
    "添付したPDFは、小学校の固定時間割（基本時間割）です。",
    "これを、週案アプリに貼り付けるデータに書き直してください。",
    "",
    ...GEMINI_REPLY_RULES,
    "",
    "【データの形】",
    "・1行が「1クラスの1つの週」。項目はタブで区切る：クラス　週　時間割",
    "・クラスは「3-2」の形（3年2組）。この学校のクラス：" + cls.join("、"),
    "・週は A か B。A週とB週の区別が無い表なら、同じ時間割で A の行と B の行を両方書く",
    "・時間割は、月火水木金の5日を「/」で区切る。1日は1校時から" + n + "校時まで、"
      + "1校時＝1字で、ちょうど" + n + "字にする",
    "・授業の無い校時は半角の「.」。読み取れない校時は「？」",
    "・字は次のどれか：" + geminiBaseMarks().join("、"),
    "・この中に無い教科は、表に書いてある字をそのまま1字で書く",
    "・1つのクラスにつき A と B の2行。クラスの順は上の一覧のとおり",
    "",
    "【例】（タブで区切る）",
    cls[0] + "\tA\t" + sample,
    cls[0] + "\tB\t" + sample
  ].join("\n");
}

/* 返ってきたデータを読む。**この形でなければ null**（学校の表として読み直す）。
   形だけを確かめ、ずれはクラス・週・曜日を名指しする。
   戻り値は parseFixed と同じ形（→ basedlg.js drawImp がそのまま見せる） */
function parseGeminiBase(text){
  const lines = String(text || "").replace(/\r/g, "").split("\n")
    .map(x => x.trim()).filter(x => x && !/^```/.test(x));
  const re = /^([1-9]\s*[-－ー‐―−]\s*[1-9])[\t ]+([ABＡＢ])[\t ]+(\S.*)$/;
  const rows = lines.map(x => x.match(re));
  if(!rows.length || rows.some(m => !m)) return null;

  const slots = lessonSlots(), n = slots.length, DOW = "月火水木金";
  const classes = {}, order = [], unknown = [], notes = [], bad = [];
  for(const m of rows){
    const cls = fixCls(m[1]), wk = fixNorm(m[2]) === "B" ? "B" : "A";
    const days = m[3].replace(/[\t 　]+/g, "").normalize("NFKC").split("/");
    if(!classes[cls]){ classes[cls] = {A:{}, B:{}, has:{}}; order.push(cls); }
    const c = classes[cls];
    if(c.has[wk]) notes.push(cls + " の" + wk + "週の行が2つあった。下の行を使った");
    c.has[wk] = true;
    c[wk] = {};
    if(days.length !== 5)
      bad.push(cls + " の" + wk + "週：曜日が" + days.length + "つある（5つのはず）");
    days.slice(0, 5).forEach((day, d) => {
      const chars = [...day];
      if(chars.length !== n)
        bad.push(cls + " の" + wk + "週 " + DOW[d] + "曜：" + chars.length + "字ある（" + n + "字のはず）");
      chars.slice(0, n).forEach((ch, i) => {
        if(ch === "." || ch === "．") return;
        if(ch === "?" || ch === "？"){
          bad.push(cls + " の" + wk + "週 " + DOW[d] + "曜 " + (i + 1) + "校時：Gemini が読めなかった");
          return;
        }
        const v = fixCell(ch, unknown);
        if(v) c[wk][ck(d, slots[i].id)] = v;
      });
    });
  }
  for(const cls of order){
    const c = classes[cls];
    /* **片方の週しか無いクラスは、もう片方も同じ**（A/B の区別が無い学校） */
    if(!c.has.A) c.A = clone(c.B);
    if(!c.has.B) c.B = clone(c.A);
    if(!c.has.A || !c.has.B)
      notes.push(cls + " は" + (c.has.A ? "A" : "B") + "週の行だけだった。もう片方の週も同じにした");
    delete c.has;
  }
  /* 形のずれは先に出す。**入れる前に直すもの** */
  if(bad.length)
    notes.unshift("形が合わない所が " + bad.length + " か所ある（その所は空のまま）："
      + bad.slice(0, 6).join("／") + (bad.length > 6 ? "／ほか" + (bad.length - 6) + "か所" : "")
      + "。PDF と見比べて、Gemini の返事を直してから貼り直す");
  return {classes, order, unknown, notes, days:5, periods: 5 * n, name:"Gemini の返事"};
}

/* ── 年間行事計画 ─────────────────────────────
   返させるのは、取り込みの雛形と同じ5列（→ impevent.js IMP_EV_HEAD）。
   連携シートの A1 にそのまま貼れば、いつもの読み方で読める */
function geminiEventAsk(){
  const les = impTallySlots();
  const brk = SLOTS.filter(s => s.kind === "brk").map(s => s.name);
  const times = les.map((s, i) => (i + 1) + "校時 " + (s.time || "").replace("〜", "-")).join("、");
  const y = fy();
  return [
    "添付したPDFは、小学校の行事計画です。",
    "これを、週案アプリに貼り付けるデータに書き直してください。",
    "",
    ...GEMINI_REPLY_RULES,
    "",
    "【データの形】",
    "・1行目は見出しで、次の5つをタブで区切る：" + IMP_EV_HEAD.join("　"),
    "・2行目から、1行に「1日の1つの校時」を書く。2つ以上の校時にまたがる行事は、校時ごとに行を分ける",
    "・日付は 2027-01-12 の形で、年まで書く（この年度は " + y + "年4月〜" + (y + 1) + "年3月）",
    "・校時は 1〜" + les.length + " の数字1つ。授業以外の時間は次の名前で書く：" + brk.join("、"),
    "・対象は「全校」か「3年」の形（学年は " + gradesAll().join("・") + "）。学年が書いていなければ「全校」",
    "・行事名は、表の言葉のまま短く書く。場所などの補足は備考に書く",
    "",
    "【入れる予定・入れない予定】",
    "・入れるのは、児童の予定のうち、校時が分かるものだけ（「3h」「34h」「AM」「特4h」「13:30下校」など）",
    "・「AM」は1〜4校時",
    "・下校の時刻や「特4h」で授業が無くなる校時は、行事名を「授業なし」にして、その校時ごとに1行書く",
    "　校時の始まる時刻：" + times + "。下校の時刻より後に始まる校時が授業なし",
    "・「特4h」は5校時から後が授業なし、「5校時後下校」は6校時から後が授業なし",
    "・校時が分からない予定（始業式・身体測定・校外学習など）と、職員の予定は入れない",
    "・日曜は入れない",
    "",
    "【例】（タブで区切る）",
    IMP_EV_HEAD.join("\t"),
    (y + 1) + "-01-15\t1\t全校\t避難訓練\t",
    (y + 1) + "-01-19\t5\t4年\tマンホール出前授業\tアリーナ",
    (y + 1) + "-01-19\t6\t4年\tマンホール出前授業\tアリーナ",
    (y + 1) + "-01-12\t6\t全校\t授業なし\t13:30下校"
  ].join("\n");
}

function copyGeminiBase(){ copyText(geminiBaseAsk(), "<b>Gemini に頼む文をコピーした。</b>Gemini に貼り、固定時間割の PDF を添えて送る"); }
function copyGeminiEvent(){ copyText(geminiEventAsk(), "<b>Gemini に頼む文をコピーした。</b>Gemini に貼り、行事計画の PDF を添えて送る"); }
