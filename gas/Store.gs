/* ==================================================================
   Store.gs — 週案の読み書き。

   **画面から呼べる関数は、すべて1行目で Gate.check() を呼ぶ。**
   URL を開ける人は google.script.run で直接叩ける。
   画面を出さないのは目隠しであって関門ではない。

   勝ち負けは「最新の状態を見たうえで、最後に書いたもの」で決まる
   （docs/spec.md 3節）。その時刻は **サーバが打つ**。教師それぞれの PC の
   時計を信じると、時計が進んでいる人がいつも勝つ。
   最新を見ていない保存は writeCells がコマ単位で止める（expectedAt）。
================================================================== */
const Store = (function(){

  const TZ  = "Asia/Tokyo";
  /* 日の形を置く時程のIDと、休みの題名。**画面の config.js と同じ字。**
     ここを変えるときは向こうも変える（たんぽぽ提出の判定が食い違う） */
  const DAY_SLOT_ = "day";
  const DAY_OFF_  = "休み";
  /* 校外行事を置く時程のIDの頭。画面の config.js の TRIP_SLOT と同じ字 */
  const TRIP_SLOT_ = "trip:";
  /* 校外行事の、たんぽぽに出す既定の字。画面の tanpopo.js の TP_TRIP と同じ字。
     **行事ごとに変えられる**ので、実際に出るのは trip: の行の「詳細」。
     空なら、この字が出る（→ src/js/compose.js tripTpIn_） */
  const TRIP_TP_ = "校外";
  const DOW_ = ["日", "月", "火", "水", "木", "金", "土"];
  const ymd = d => Utilities.formatDate(
    Sheets.isDate(d) ? d : new Date(String(d)), TZ, "yyyy-MM-dd");

  /* ── どのシートを見るか ────────────────────────
     週案はクラスごとに1枚（Sheets.planName）。
     **その画面に要るシートだけを読む。** 27枚を毎回読むと、
     開くたびに数秒待つことになる。 */
  function planKey(layer, target){ return layer + "|" + (target || ""); }

  /* 時程の並び。日付順に並べたあと、同じ日の中はこの順で並べる。
     p1 p2 … の字で並べると、朝学習や中休みが授業の間に混じる。 */
  function slotRank(){
    const out = {};
    Sheets.readAll("時程").rows.forEach((r, i) => { out[String(r["ID"]).trim()] = i; });
    return out;
  }

  /* ── 読む ────────────────────────────────────
     targets = [{layer, target}]。渡されなければ、いまあるシートを全部読む。 */
  /* 何日目か。**画面は「月曜から数えて何日目か」でコマを持っている。**
     シートは日付で持っているので、返すときにここで直す。
     ここを日付のまま返すと、書いたものは正しくシートに入るのに、
     次に開いたときに画面が見つけられず、基本時間割に戻って見える。 */
  function dayOffset_(dateISO, mondayISO){
    const a = String(dateISO).split("-"), b = String(mondayISO).split("-");
    const x = Date.UTC(+a[0], +a[1] - 1, +a[2]), y = Date.UTC(+b[0], +b[1] - 1, +b[2]);
    return Math.round((x - y) / 86400000);
  }

  /* 行をコマにする。週の読み（readWeek/readWeeks）が分かち持つ形。 */
  function weekCellFromRow_(r){
    return {
      title:   String(r["題名"] || ""),
      note:    String(r["詳細"] || ""),
      subject: String(r["教科コード"] || "") || null,
      /* 時数名。**手で決めた1文字の控え。** 空なら画面側が教科の1文字か
         題名の頭文字を出す（→ src/js/compose.js shortOf）。 */
      short:   String(r["時数名"] || ""),
      /* **単元進捗の印。** "u12"＝所属、"-"＝外す、空＝規定
         （同じ教科で起点より後ろなら所属）。番号は画面が数える。 */
      u:       String(r["単元"] || ""),
      at:      Sheets.isDate(r["更新時刻"]) ? r["更新時刻"].getTime() : 0,
      /* **競合を見るための物差し。** at とは別に持つ。
         at は層の重ね順（あとから書いたものが上に出る）にも使うので、
         更新時刻の無い行を負の値にすると、その行が基本時間割より
         下に沈んで画面から消える。だから at は 0 のままにする。

         sat の 0 は「その行がまだ無い」の意味に使う。
         行はあるのに更新時刻が無い（1.3.0 より前に書かれた行、
         人が手で足した行）を 0 と同じ扱いにすると、
         画面が「新しいコマだ」と思って送ってくる 0 と一致してしまい、
         見えないまま上書きできてしまう。だから -1 で区別する。 */
      sat:     Sheets.isDate(r["更新時刻"]) ? r["更新時刻"].getTime() : -1,
      by:      String(r["更新者"] || "")
    };
  }

  function weekBankPut_(w, off, slot, r, cell){
    const k = off + "|" + slot;             /* **画面は 何日目|時程 で持つ** */
    const layer = String(r["層"]), target = Sheets.asClass(r["対象"]);
    if(layer === "school")       w.school[k] = cell;
    else if(layer === "grade")   (w.grade[target]   || (w.grade[target]   = {}))[k] = cell;
    else if(layer === "special"){ cell.sp = String(r["担当"] || "");
                                  (w.special[target] || (w.special[target] = {}))[k] = cell; }
    else if(layer === "home")    (w.home[target]    || (w.home[target]    = {}))[k] = cell;
  }

  function readWeek(year, mondayISO, targets){
    /* 本文を読む前の提出版を返す。読込中に再提出されても、古い本文に新しい版を付けない。 */
    const submits = tpSubmits(year, mondayISO);
    const start = mondayISO, end = ymd(addDays_(mondayISO, 6));
    const w = {school:{}, grade:{}, special:{}, home:{}};
    const names = {};
    if(targets && targets.length){
      for(const t of targets) names[Sheets.planName(t.layer, t.target)] = true;
    } else {
      for(const n of Sheets.planNames()) names[n] = true;
    }
    const all = Sheets.planMap();          /* シートを1枚ずつ探しに行かない */
    for(const name in names){
      if(!all[name]) continue;             /* まだ1度も書いていないクラス */
      for(const r of Sheets.readPlan(name, ymd, all)){
        if(String(r["年度"]) !== String(year)) continue;
        const date = r["日付"];
        if(date < start || date > end) continue;
        const off = dayOffset_(date, mondayISO);
        if(off < 0 || off > 6) continue;
        weekBankPut_(w, off, r["時程"], r, weekCellFromRow_(r));
      }
    }
    /* **提出の印も一緒に返す。** 別に取りに行くと、その回数だけ待つ。
       週の読みは週ごとに1回来るので、ここに載せるのがいちばん安い */
    w.submits = submits;
    return w;
  }

  /* **いくつかの週をまとめて読む。** 各シートを1回だけ読んで、行をその週へ
     振り分ける。時数集計は年度はじめからの週を全部読むので、週ごとに
     apiReadWeek を繰り返すと 週数×シート数 の全件走査になる（3月の
     全クラス集計で1,300回ぶん）。こちらはシート数ぶんだけ読む。
     返すのは {月曜: 週のかたち}（readWeek と同じかたちが週ごとに入る） */
  function readWeeks(year, mondayISOs, targets){
    const weeks = {};
    for(const m of (mondayISOs || [])){
      const mon = ymd(m);
      if(mon && !weeks[mon]) weeks[mon] = {school:{}, grade:{}, special:{}, home:{}};
    }
    /* **提出版は2枚のシートを1回ずつ読んで週ごとに振り分ける。**
       tpSubmits を週ごとに呼ぶと、また 週数×2枚 の読み直しになる */
    const stateRows = Sheets.readAllSoft("たんぽぽ状態").rows;
    const submitRows = Sheets.readAllSoft("たんぽぽ提出").rows;
    for(const mon in weeks){
      const states = {}, out = {};
      for(const r of stateRows)
        if(String(r["年度"]) === String(year) && ymd(r["月曜"]) === mon)
          states[Sheets.asClass(r["クラス"])] = r;
      for(const r of submitRows){
        if(String(r["年度"]).trim() !== String(year)) continue;
        if(ymd(r["月曜"]) !== mon) continue;
        const c = Sheets.asClass(r["クラス"]);
        if(c) out[c] = TimetableDomain.submissionView(r, states[c] || {});
      }
      weeks[mon].submits = out;
    }
    const names = {};
    if(targets && targets.length){
      for(const t of targets) names[Sheets.planName(t.layer, t.target)] = true;
    } else {
      for(const n of Sheets.planNames()) names[n] = true;
    }
    const all = Sheets.planMap();
    for(const name in names){
      if(!all[name]) continue;
      for(const r of Sheets.readPlan(name, ymd, all)){
        if(String(r["年度"]) !== String(year)) continue;
        /* **その日が入る週の月曜。** 行がどの週のものかは日付が決める
           （日曜も同じ週の月曜へ入る） */
        const w = weeks[mondayISO_(r["日付"])];
        if(!w) continue;
        weekBankPut_(w, dayOffset_(r["日付"], mondayISO_(r["日付"])),
                     r["時程"], r, weekCellFromRow_(r));
      }
    }
    return weeks;
  }

  /* ── 人が手で書いた行も読む ────────────────────
     基本時間割シートは**人が直接書く場所**でもある。
     機械が書いた形しか読めないと、手で書き足した行が黙って無視される。
     入っていないのか読めていないのかが画面から分からず、いちばん困る。

     曜日は「月」でも 0 でも読む。時程は「p1」でも「1」でも読む。 */
  const DOW_JP = ["月", "火", "水", "木", "金"];
  function dayIndex(v){
    if(v === 0) return 0;
    const t = String(v == null ? "" : v).normalize("NFKC").trim();
    if(/^[0-4]$/.test(t)) return +t;
    for(let i = 0; i < DOW_JP.length; i++)
      if(t.charAt(0) === DOW_JP[i]) return i;     /* 月・月曜・月曜日 */
    return -1;
  }
  /* 時程。IDそのままが基本。数字だけなら、授業の行の上から数える */
  function slotId(v, lessons){
    const t = String(v == null ? "" : v).normalize("NFKC").trim();
    if(!t) return "";
    if(lessons.indexOf(t) >= 0) return t;
    if(/^[1-9]$/.test(t) && lessons[+t - 1]) return lessons[+t - 1];
    return t;                                     /* 休み時間などはそのまま */
  }

  function readBase(year, warn){
    return readBaseAll_(year, warn).base;
  }
  /* 年度の途中から使う版。{クラス: [{from:"2026-09-14", A:{…}, B:{…}}, …]}（from の順）。
     **版は A・B の両方を持つ。** A だけ改めた版でも B はその前の版の写しが入る
     （画面が版を作るときに写す）ので、ここは読むだけ */
  function readBaseFrom(year){
    return readBaseAll_(year).from;
  }
  /* 「適用開始」の欄。空＝年度はじめ（""）、読めない字は null */
  function baseFromOf_(v){
    if(v === "" || v == null) return "";
    const t = isoDate_(v);
    return t || null;
  }
  function readBaseAll_(year, warn){
    const rows = Sheets.readAll("基本時間割").rows;
    const ids = Sheets.readAll("時程").rows
      .filter(r => String(r["種別"]).indexOf("授業") >= 0)
      .map(r => String(r["ID"]).trim());
    const out = {}, vers = {};
    for(const r of rows){
      if(String(r["年度"]) !== String(year)) continue;
      const cls = Sheets.asClass(r["クラス"]), v = String(r["週"] || "A").trim() || "A";
      const d = dayIndex(r["曜日"]), sl = slotId(r["時程"], ids);
      const from = baseFromOf_(r["適用開始"]);
      if(d < 0 || !sl || !cls || from === null){
        if(warn) warn.push(r.__row + "行目：" + (!cls ? "クラス" : d < 0 ? "曜日" : !sl ? "時程" : "適用開始")
                         + "「" + String(!cls ? r["クラス"] : d < 0 ? r["曜日"] : !sl ? r["時程"] : r["適用開始"])
                         + "」が読めない");
        continue;
      }
      let bank;
      if(!from) bank = out[cls] || (out[cls] = {});
      else{
        const byFrom = vers[cls] || (vers[cls] = {});
        bank = byFrom[from] || (byFrom[from] = {from: from, A: {}, B: {}});
      }
      (bank[v] || (bank[v] = {}))[d + "|" + sl] = {
        title: String(r["表示名"] || ""), subject: String(r["教科コード"] || "") || null
      };
    }
    const from = {};
    for(const cls in vers)
      from[cls] = Object.keys(vers[cls]).sort().map(k => vers[cls][k]);
    return {base: out, from: from};
  }
  /* その週に使う版。**月曜より前に始まった版のうち、いちばん新しいもの。**
     無ければ年度はじめの版。画面の store.js baseSetAt と同じ決まり */
  function baseSetAt_(base, from, mondayISO){
    let set = base || null;
    for(const v of (from || [])) if(v.from <= mondayISO) set = v;
    return set || {};
  }

  /* そのクラスのたんぽぽ児童が、**どのたんぽぽ組にいるか**。
     たんぽぽ時間割は児童ごとに1列で、たんぽぽ担当は組ごとに見るので、
     出す列も 1組の全員 → 2組の全員 … の順に並べる。

       ""        いない
       "1"       たんぽぽ1組に1人
       "1,2"     1組に1人・2組に1人（合わせて2人＝2列）
       "1,1"     1組に2人
       "○"       組が分からない。1組として読む（前は○で持っていた）

     **前の版では、この欄は「人数」だった。** 「2」は2人の意味だったが、
     いまは「2組に1人」として読む。版を上げたあと、たんぽぽの画面で
     並べ直す（→ docs/setup.md Step 8）。 */
  function tpGroupsOf_(v){
    const t = String(v == null ? "" : v).trim().toLowerCase();
    if(t === "" || t === "false" || t === "0" || t === "×" || t === "x" || t === "-") return [];
    const out = [];
    for(const part of t.split(/[,、\s]+/)){
      const m = part.match(/^(\d+)/);
      if(m && +m[1] > 0) out.push(Math.min(99, +m[1]));
      else if(part) out.push(1);        /* ○ や「あり」。組が分からないので1組 */
    }
    return out.length ? out : [1];
  }

  /* 年度の欄が空の行は「どの年度でも使う既定」。年度を書いた行があれば、そちらが勝つ。 */
  function readRoster(year){
    const tanpopo = {};                 /* たんぽぽ組の番号 → 交流級の並び */
    const classes = pickYear_("クラス", year).reduce((a, r) => {
      const g = Sheets.asClass(r["学年"]), c = Sheets.asClass(r["クラス"]);
      if(g && c){
        (a[g] || (a[g] = [])).push(c);
        for(const n of tpGroupsOf_(r["たんぽぽ交流級"]))
          (tanpopo[String(n)] || (tanpopo[String(n)] = [])).push(c);
      }
      return a;
    }, {});
    /* 組の中はクラス順（1-1〜6-4）。**字の順で並べない**（10 が 2 の前に来る） */
    const rank = c => { const m = String(c).match(/^(\d+)-(\d+)$/);
                        return m ? (+m[1]) * 100 + (+m[2]) : 9999; };
    for(const k in tanpopo) tanpopo[k].sort(function(x, y){ return rank(x) - rank(y); });
    /* **身元（教科コード）と教科は別の列。** 同じ教科に専科が2人いる学校では
       身元が zuko_2 のような字になる。教科の列が空なら古いファイルなので、
       身元をそのまま教科として渡す（画面側がさらに表示名からも引く）。
       表示名は**そのまま渡す** ── 身元で埋めない。埋めると、画面に
       「zuko_2」という教科名が出る（画面は教科コードから名前を作れる）。 */
    const specials = pickYear_("専科", year)
      .map(r => ({code:    String(r["教科コード"] || "").trim(),
                  subject: String(r["教科"] || "").trim(),
                  label:   String(r["表示名"] || "").trim(),
                  grades:  gradeList_(r["担当学年"])}))
      .filter(s => s.code)
      .map(s => ({code: s.code, subject: s.subject || s.code,
                  label: s.label, grades: s.grades}));
    let week1 = "";
    for(const r of Sheets.readAll("年設定").rows)
      if(String(r["年度"]) === String(year) && r["第1週の月曜"]) week1 = ymd(r["第1週の月曜"]);
    /* own ＝ この年度の行があるか。**年度が空の既定の行で補っているだけなら false。**
       画面はこれを見て、前年度の形から始める（→ src/js/dialogs.js openRosterDlg） */
    const own = Sheets.readAll("クラス").rows
      .some(r => String(r["年度"] || "").trim() === String(year));
    return {classes, specials, week1, tanpopo, own};
  }
  /* 「担当学年」の書き方をそろえる。`3,4,5,6` `3・4` `3〜6` `3年〜6年` を通す。
     **画面側にも同じものがある**（src/js/store.js の spGrades_）。GAS と画面は
     別のランタイムなので1本にできない。**片方を直したら、もう片方も直す。**
     **空なら空の配列を返す＝全学年を受け持つ。** 書いていない学校を、
     どの学年も受け持たない専科にしてしまわない。 */
  function gradeList_(v){
    const s0 = String(v == null ? "" : v).trim();
    if(!s0) return [];
    /* **全角の３・ー・，も決まった形で読む**（画面の spGrades_ と同じ）。
       シートに直に「３〜６」と打つと全部落ちて、空＝全学年の専科になっていた */
    const s = s0.normalize ? s0.normalize("NFKC") : s0;
    const out = {}, put = g => { if(g >= 1 && g <= 9) out[String(g)] = true; };
    /* まず範囲（3〜6）を開く。開いてから1つずつを拾う */
    const rest = s.replace(/([1-9])\s*年?\s*[〜～~\-ー‐‒–—―−ｰ➖]\s*([1-9])/g, function(_, a, b){
      const lo = Math.min(+a, +b), hi = Math.max(+a, +b);
      for(let g = lo; g <= hi; g++) put(g);
      return " ";
    });
    const m = rest.match(/[1-9]/g);
    if(m) m.forEach(x => put(+x));
    return Object.keys(out).sort();
  }

  function pickYear_(name, year){
    const rows = Sheets.readAll(name).rows;
    const mine = rows.filter(r => String(r["年度"] || "").trim() === String(year));
    if(mine.length) return mine;
    return rows.filter(r => String(r["年度"] || "").trim() === "");
  }

  /* **日付に化けた値は「2026-09-07」の字に戻して渡す。**
     「値」の列は書式なしテキストではないので、起点の月曜を人が打つと日付になる。
     日付のまま渡すと、画面は起点を読めずに全部の週をA週にし、
     google.script.run は日付を含む返り値を運べない */
  function readConfig(){
    const out = {};
    for(const r of Sheets.readAll("設定").rows){
      const v = r["値"];
      out[String(r["キー"]).trim()] = Sheets.isDate(v) ? ymd(v) : v;
    }
    return out;
  }
  const truthy = v => v === true || String(v).trim().toLowerCase() === "true";

  function readSlots(){
    return Sheets.readAll("時程").rows.map(r => ({
      id:    String(r["ID"]).trim(),
      name:  String(r["表示名"]),
      /* 授業＝題名と備考／備考＝備考だけ／それ以外＝題名だけ */
      kind:  String(r["種別"]).indexOf("授業") >= 0 ? "lesson"
           : String(r["種別"]).indexOf("備考") >= 0 ? "note" : "brk",
      time:  String(r["時刻"] || ""),
      tally: String(r["時数表の列"] || "") || undefined,
      chips: truthy(r["教科を選べる"])
    })).filter(s => s.id);
  }
  function readSubjects(){
    return Sheets.readAll("教科").rows.map(r => ({
      code:  String(r["コード"]).trim(),
      name:  String(r["表示名"]),
      short: String(r["時数表の1文字"] || ""),
      count: truthy(r["時数に数える"]),
      /* **後ろに足した2列。見出しが無い古いファイルでは空になる。**
         空のときの既定は「表示名をそのまま出す」「どの面にも出す」なので、
         列を足していない学校でも、いままでどおり動く */
      tp:    String(r["たんぽぽ表記"] || ""),
      only:  String(r["出す面"] || "").trim()
    })).filter(s => s.code);
  }

  /* 教科の表し方を書き戻す。**直せるのは「表し方」の3列だけ。**
     コードは行の身元なので触らない ── 直せると、週案のコマが指す先が
     どの行にも当たらなくなり、既に書いた予定の教科が消える。
     時数に数えるか・出す面も、ここからは触らない（別の決まりごと）。 */
  function writeSubjects(rows){
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      /* **あとから足した列が無い古いシートでは、先に列を足す。**
         無い見出しは patchRow が黙って飛ばすので、足さないと
         たんぽぽ表記・出す面の直しが、保存ずみの顔をして消える */
      Sheets.ensureCols("教科");
      const cur = Sheets.readAll("教科");
      const by = {};
      for(const r of (rows || [])) if(r && r.code) by[String(r.code).trim()] = r;
      let n = 0;
      for(const r of cur.rows){
        const want = by[String(r["コード"]).trim()];
        if(!want) continue;
        /* **無いものは書かない。** 送られてこなかった欄をここで空にすると、
           古い画面から1列ぶん送られただけで、ほかの列が消える */
        const patch = {};
        if(want.name  !== undefined) patch["表示名"]         = String(want.name);
        if(want.short !== undefined) patch["時数表の1文字"]   = String(want.short);
        if(want.tp    !== undefined) patch["たんぽぽ表記"]     = String(want.tp);
        if(Object.keys(patch).length){ Sheets.patchRow("教科", r.__row, patch); n++; }
      }
      SpreadsheetApp.flush();
      return {n: n, subjects: readSubjects()};
    } finally {
      lock.releaseLock();
    }
  }


  /* ── 単元進捗 ────────────────────────────────
     通常の週表示では呼ばない。単元管理を開いたとき・学期末の警告を
     数えるときだけ使う。週ごとの保存経路（writeCells）とは別に持つ。

     **番号は保存しない**（派生値）。コマの印は週案の「単元」列に入り、
     ふつうのコマ保存（writeCells）に乗ってくる。ここが読み書きするのは
     単元マスタ（「単元」シート）と学期設定だけ。 */

  function isoDate_(v){
    if(Sheets.isDate(v)) return ymd(v);
    const t = String(v == null ? "" : v).trim();
    if(/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    if(!t) return "";
    const d = new Date(t);
    return isNaN(d.getTime()) ? "" : ymd(d);
  }

  function readTerms(year){
    const out = [];
    for(const r of Sheets.readAllSoft("学期設定").rows){
      if(String(r["年度"]).trim() !== String(year)) continue;
      const start = isoDate_(r["開始日"]), end = isoDate_(r["終了日"]);
      if(!start || !end || end < start) continue;
      out.push({
        name: String(r["学期"] || "").trim() || "（名称なし）",
        start: start, end: end, row: r.__row
      });
    }
    out.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    return out;
  }

  function termForDate_(year, date){
    const d = isoDate_(date);
    return readTerms(year).filter(t => t.start <= d && d <= t.end)[0] || null;
  }

  function publicTerms_(list){
    return (list || []).map(t => ({name:t.name, start:t.start, end:t.end}));
  }
  function termVersion_(list){
    return JSON.stringify(publicTerms_(list));
  }

  function readUnits(year, layer, target, subject, sp){
    const t = String(target || "").trim(), l = String(layer || "").trim(),
          sub = String(subject || "").trim(), s2 = String(sp || "").trim(), out = [];
    for(const r of Sheets.readAllSoft("単元").rows){
      if(String(r["年度"]).trim() !== String(year)) continue;
      const u = TimetableDomain.normalizeUnit({
        id: String(r["単元ID"] || "").trim(),
        year: +year,
        layer: String(r["対象層"] || ""),
        target: Sheets.asClass(r["対象"]),
        sp: String(r["担当"] || ""),
        subject: String(r["教科コード"] || ""),
        name: String(r["単元名"] || ""),
        lessonCount: +r["授業数"] || 0,
        hasTest: r["テスト"],
        start: {date: isoDate_(r["起点日付"]), slot: String(r["起点時程"] || "").trim()},
        updatedBy: String(r["更新者"] || ""),
        updatedAt: Sheets.isDate(r["更新時刻"])
          ? r["更新時刻"].toISOString() : String(r["更新時刻"] || "")
      });
      if(!u.id) continue;
      if(t && u.target !== t) continue;
      if(l && u.layer !== l) continue;
      if(sub && u.subject !== sub) continue;
      if(s2 && u.sp !== s2) continue;
      u.row = r.__row;
      out.push(u);
    }
    return out;
  }

  const unitUpdatedAt_ = u => String((u && u.updatedAt) || "");

  function validateUnitInput_(year, input){
    const x = input || {};
    const layer = String(x.layer || "") === "special" ? "special" : "home";
    const target = Sheets.asClass(x.target), sub = String(x.subject || "").trim(),
          sp = String(x.sp || "").trim();
    const name = String(x.name || "").trim();
    const n = Math.floor(+x.lessonCount || 0);
    if(!target) throw new Error("対象クラスを選んでください");
    if(!sub) throw new Error("教科を選んでください");
    if(!name) throw new Error("単元名を入れてください");
    if(name.length > 40) throw new Error("単元名は40文字以内にしてください");
    if(n < 1 || n > 99) throw new Error("授業数は1〜99時間で入れてください");
    if(layer === "special" && !sp)
      throw new Error("専科の単元には担当の枠が要ります");

    const roster = readRoster(year).classes || {};
    let hasClass = false;
    for(const g in roster) if((roster[g] || []).map(Sheets.asClass).indexOf(target) >= 0) hasClass = true;
    if(!hasClass) throw new Error("クラス「" + target + "」が今年度の学級編成にありません");

    const subject = readSubjects().filter(s => s.code === sub && s.count && !s.only)[0];
    /* 専科の教科は「時数に数える」から外れていることがある。単元はその教科の
       進み具合を数えるので、数えない教科には付けない ── 付けると全部が
       「0/5」のまま進まない画面になる */
    if(!subject && layer !== "special")
      throw new Error("単元進捗に使えない教科です（" + sub + "）");

    return {layer:layer, target:target, sp:sp, subject:sub,
            name:name, lessonCount:n, hasTest:!!x.hasTest};
  }

  function unitRowObject_(u, me, when){
    return {
      "年度":+u.year, "単元ID":u.id, "対象層":u.layer, "対象":u.target,
      "担当":u.sp || "", "教科コード":u.subject, "単元名":u.name,
      "授業数":u.lessonCount, "テスト":!!u.hasTest,
      "起点日付":(u.start || {}).date || "", "起点時程":(u.start || {}).slot || "",
      "更新者":me, "更新時刻":when
    };
  }

  /* 起点の日付・校時の形だけ確かめる（その日が実在するかは週案が決める）。
     起点を動かせるのは「置く」操作だけで、ここでは値をそのまま通す。 */
  function unitStartIn_(x){
    const s = (x && x.start) || {};
    return {date: isoDate_(s.date), slot: String(s.slot || "").trim()};
  }

  function writeUnit(year, input){
    const y = +year, clean = validateUnitInput_(y, input);
    const id = String((input && input.id) || "").trim();
    const expected = String((input && input.expectedUpdatedAt) || "");
    const startIn = unitStartIn_(input);

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      Sheets.setup();
      const all = readUnits(y);
      const before = id ? all.filter(u => u.id === id)[0] : null;
      if(id && !before) throw new Error("この単元は、別の画面ですでに削除されています");
      if(before && expected !== unitUpdatedAt_(before))
        throw new Error("別の先生がこの単元を変更しました。開き直して確認してください");
      if(before && (before.layer !== clean.layer || before.target !== clean.target
                    || before.sp !== clean.sp || before.subject !== clean.subject))
        throw new Error("単元のクラス・教科は作成後に変更できません");
      const nameKey = s => String(s || "").normalize("NFKC")
        .replace(/\s+/g, " ").trim().toLowerCase();
      if(all.some(u => u.id !== id && u.layer === clean.layer && u.target === clean.target
          && u.sp === clean.sp && u.subject === clean.subject
          && nameKey(u.name) === nameKey(clean.name)))
        throw new Error("同じクラス・教科に「" + clean.name + "」という単元がすでにあります");

      /* 起点は「置く」ときだけ変わる。単元名や授業数の直しでは、
         いまある起点を消さない（画面が input.start を省略したときは before を引き継ぐ） */
      const keepStart = !(input && input.start !== undefined);
      const planned = TimetableDomain.normalizeUnit(Object.assign({}, before || {}, {
        id: id || ("u" + Utilities.getUuid().slice(0, 8)),
        year: y,
        layer: clean.layer, target: clean.target, sp: clean.sp, subject: clean.subject,
        name: clean.name, lessonCount: clean.lessonCount, hasTest: clean.hasTest,
        start: keepStart ? (before && before.start) : startIn
      }));

      const me = (function(){ try{ return Gate.activeEmail(); }catch(e){ return ""; } })();
      const obj = unitRowObject_(planned, me, new Date());
      if(before) Sheets.setRow("単元", before.row, obj);
      else Sheets.appendObjs("単元", [obj]);
      SpreadsheetApp.flush();
      return readUnits(y, planned.layer, planned.target, planned.subject)
        .filter(x => x.id === planned.id)[0];
    }finally{ lock.releaseLock(); }
  }

  /* 配置を消すのはクライアント側 ── コマの印（週案の「単元」列）を
     expectedAt つきの writeCells で1コマずつ外すので、ここでは
     単元マスタの起点だけを消す。 */
  function clearUnitStart(year, id, expectedUpdatedAt){
    const y = +year, unitId = String(id || "").trim();
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      Sheets.setup();
      const old = readUnits(y).filter(u => u.id === unitId)[0];
      if(!old) throw new Error("この単元は、別の画面ですでに削除されています");
      if(String(expectedUpdatedAt || "") !== unitUpdatedAt_(old))
        throw new Error("別の先生がこの単元を変更しました。開き直して確認してください");
      const u = TimetableDomain.normalizeUnit(Object.assign({}, old, {
        start: {date:"", slot:""}
      }));
      const me = (function(){ try{ return Gate.activeEmail(); }catch(e){ return ""; } })();
      Sheets.setRow("単元", old.row, unitRowObject_(u, me, new Date()));
      SpreadsheetApp.flush();
      return readUnits(y, u.layer, u.target, u.subject).filter(x => x.id === u.id)[0];
    }finally{ lock.releaseLock(); }
  }

  function deleteUnit(year, id, expectedUpdatedAt){
    const y = +year, unitId = String(id || "").trim();
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const old = readUnits(y).filter(u => u.id === unitId)[0];
      if(!old) return {deleted:unitId, already:true};
      if(String(expectedUpdatedAt || "") !== unitUpdatedAt_(old))
        throw new Error("別の先生がこの単元を変更しました。開き直して確認してください");
      Sheets.blankRow("単元", old.row);
      SpreadsheetApp.flush();
      return {deleted:unitId};
    }finally{ lock.releaseLock(); }
  }

  function writeTerms(year, list, expectedVersion){
    const y = +year;
    const normalized = [];
    for(const x of (list || [])){
      const name = String((x && x.name) || "").trim();
      const start = isoDate_(x && x.start), end = isoDate_(x && x.end);
      if(!name && !start && !end) continue;
      if(!name) throw new Error("学期名が空です");
      if(!start || !end) throw new Error("「" + name + "」の開始日・終了日を入れてください");
      if(end < start) throw new Error("「" + name + "」の終了日が開始日より前です");
      const fyStart = y + "-04-01", fyEnd = (y + 1) + "-03-31";
      if(start < fyStart || end > fyEnd)
        throw new Error("「" + name + "」は " + y + "年度（" + fyStart + "〜" + fyEnd + "）の範囲で設定してください");
      normalized.push({name, start, end});
    }
    normalized.sort((a,b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    for(let i = 1; i < normalized.length; i++)
      if(normalized[i].start <= normalized[i - 1].end)
        throw new Error("学期の期間が重なっています（" + normalized[i - 1].name
                      + "／" + normalized[i].name + "）");

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      Sheets.setup();
      const before = readTerms(y);
      if(expectedVersion !== undefined && expectedVersion !== null
         && String(expectedVersion) !== termVersion_(before))
        throw new Error("別の先生が学期設定を変更しました。開き直して確認してください");

      for(const r of Sheets.readAllSoft("学期設定").rows)
        if(String(r["年度"]).trim() === String(y)) Sheets.blankRow("学期設定", r.__row);

      if(normalized.length)
        Sheets.appendObjs("学期設定", normalized.map(t => ({
          "年度":y, "学期":t.name, "開始日":t.start, "終了日":t.end
        })));
      SpreadsheetApp.flush();
      const out = readTerms(y);
      return {terms:publicTerms_(out), version:termVersion_(out)};
    }finally{ lock.releaseLock(); }
  }

  function unitManager(year, layer, target, subject, sp){
    const terms = readTerms(year);
    return {
      terms: publicTerms_(terms),
      termVersion: termVersion_(terms),
      units: readUnits(year, layer, target, subject, sp)
    };
  }

  /* ── 学期末までに入るか（警告のための候補探索） ──────────
     class × subject の候補を、開始日から学期末までまとめて返す。
     週ごとに apiReadWeek を繰り返さず、
       全校 / 学年 / 対象クラス の3枚を各1回
       基本時間割を1回
     だけ読む。返すのは "日付|時程" の小さい配列だけ。 */

  function gradeOfClass_(year, cls){
    const c = Sheets.asClass(cls), classes = readRoster(year).classes || {};
    for(const g in classes)
      if((classes[g] || []).map(Sheets.asClass).indexOf(c) >= 0) return String(g);
    return "";
  }

  function mondayISO_(dateISO){
    const p = String(dateISO).split("-");
    const d = new Date(+p[0], +p[1] - 1, +p[2]);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return ymd(d);
  }

  function variantForDate_(dateISO, anchor){
    const a = isoDate_(anchor);
    if(!a) return "A";
    const m = mondayISO_(dateISO), am = mondayISO_(a);
    const x = new Date(m + "T00:00:00"), y = new Date(am + "T00:00:00");
    const n = Math.round((x.getTime() - y.getTime()) / (7 * 86400000));
    return (((n % 2) + 2) % 2) === 0 ? "A" : "B";
  }

  function unitRowAt_(r){
    return Sheets.isDate(r["更新時刻"]) ? r["更新時刻"].getTime() : 0;
  }

  function unitTitleText_(v){
    /* 題名にはリンクHTMLを入れられる。教科コードの無い手入力コマも、
       画面の countSub() と同じく「見えている字」で教科へ戻す。 */
    return String(v == null ? "" : v)
      .replace(/<br\s*\/?\s*>/gi, " ")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .trim();
  }

  function unitSubject_(cell, byName){
    const code = String((cell && cell.subject) || "").trim();
    if(code) return code;
    return byName[unitTitleText_(cell && cell.title)] || "";
  }

  function unitCandidates(year, cls, subject, fromDate, fromSlot, termEnd){
    const c = Sheets.asClass(cls), sub = String(subject || "").trim();
    const from = isoDate_(fromDate), startSlot = String(fromSlot || "").trim();
    if(!c) throw new Error("単元進捗の対象クラスが分かりません");
    if(!sub) throw new Error("単元進捗の教科が分かりません");
    if(!from) throw new Error("単元の開始日が分かりません");

    const term = termForDate_(year, from);
    const askedEnd = isoDate_(termEnd);
    /* 学期設定があるときは、呼び出し側がそれより後の日を渡しても越境させない。
       学期末警告の境界をクライアント任せにしない。 */
    const to = term ? (!askedEnd || askedEnd > term.end ? term.end : askedEnd) : askedEnd;
    if(!to) throw new Error("この日を含む学期の終了日がありません。「学期設定」を入れてください");
    if(to < from) throw new Error("学期末が単元開始日より前になっています");

    const grade = gradeOfClass_(year, c);
    if(!grade) throw new Error("クラス「" + c + "」の学年が分かりません");

    const slots = readSlots().filter(s => s.kind === "lesson");
    const lessonIds = slots.map(s => s.id), rank = {};
    lessonIds.forEach((id, i) => { rank[id] = i; });
    if(startSlot && !(startSlot in rank))
      throw new Error("単元の開始校時が分かりません（" + startSlot + "）");

    const subjects = readSubjects(), byName = {};
    subjects.forEach(s => { if(s.name) byName[String(s.name).trim()] = s.code; });

    /* 基本時間割は1回だけ読む。対象クラス以外も含むが、1,200行程度で、
       学期中の各週を30回読むより安い。 */
    const baseAll = readBaseAll_(year);
    const base0 = baseAll.base[c] || {}, baseVers = baseAll.from[c] || [];
    const anchor = String(readConfig()["A週の起点の月曜"] || "").trim();

    /* 必要な3枚だけ読む。同じクラスの専科行も「週案 c」に入っている。 */
    const all = Sheets.planMap();
    const names = [
      Sheets.planName("school", ""),
      Sheets.planName("grade", grade),
      Sheets.planName("home", c)
    ];
    const rowsBy = {};
    let readSheets = 0;
    for(const name of names){
      if(!all[name]) continue;
      readSheets++;
      for(const r of Sheets.readPlan(name, ymd, all)){
        if(String(r["年度"]).trim() !== String(year)) continue;
        const date = String(r["日付"] || "");
        if(date < from || date > to) continue;
        const slot = String(r["時程"] || "").trim();
        if(slot !== DAY_SLOT_ && !(slot in rank)) continue;
        const k = date + "|" + slot;
        (rowsBy[k] || (rowsBy[k] = [])).push(r);
      }
    }

    /* **層の重ね順は画面と同じ**（config.js の RANK: base < home < special < grade < school）。
       同じ更新時刻なら上の層が勝つ。 */
    const R = {base:0, home:1, special:2, grade:3, school:4};
    function effective_(date, slot, dow){
      let cur = null, curAt = -1, curRank = -1;
      const variant = variantForDate_(date, anchor);
      /* **その週に使う版で見る。** 年度の途中で改めた時間割を、改める前の週へ持ち込まない */
      const base = baseSetAt_(base0, baseVers, mondayISO_(date));
      const b = ((base[variant] || {})[dow + "|" + slot]);
      if(b){
        cur = {title:String(b.title || ""), subject:String(b.subject || ""), layer:"base"};
        curAt = 0; curRank = R.base;
      }
      for(const r of (rowsBy[date + "|" + slot] || [])){
        const layer = String(r["層"] || "");
        const at = unitRowAt_(r), rr = R[layer] == null ? 0 : R[layer];
        if(!cur || at > curAt || (at === curAt && rr > curRank)){
          cur = {
            title: String(r["題名"] || ""),
            subject: String(r["教科コード"] || ""),
            layer: layer
          };
          curAt = at; curRank = rr;
        }
      }
      return cur;
    }

    const out = [];
    let d = new Date(from + "T00:00:00");
    const end = new Date(to + "T00:00:00");
    for(; d.getTime() <= end.getTime(); d.setDate(d.getDate() + 1)){
      const date = ymd(d), jsDow = d.getDay();
      if(jsDow === 0) continue;                    /* 日曜の列は無い */
      const dow = (jsDow + 6) % 7;                 /* 月=0 … 土=5 */

      /* 「休み」の日は全授業を候補から外す。日の形は学校全体で入る。 */
      const day = effective_(date, DAY_SLOT_, dow);
      if(day && String(day.title || "").trim() === DAY_OFF_) continue;

      for(const slot of lessonIds){
        /* 起点の日だけは、落としたコマより前へ戻らない。 */
        if(date === from && startSlot && rank[slot] < rank[startSlot]) continue;
        const cell = effective_(date, slot, dow);
        if(cell && unitSubject_(cell, byName) === sub) out.push(date + "|" + slot);
      }
    }

    return {
      year: +year, className: c, subject: sub,
      from: from, to: to,
      term: term ? {name:term.name, start:term.start, end:term.end} : null,
      slots: out, count: out.length, readSheets: readSheets
    };
  }

  /* ── 年間行事計画表 ────────────────────────────
     **1行1日の縦長の表を読む**（docs/spec.md 6節）。
     元の表は3か月が横に並んでいるが、そのままは読ませない。
     月ブロックの開始列を1つ間違えると、別の月の行事が別の日付に静かに入る。
     落ちずに、間違った予定が週案に出る。いちばん気づきにくい壊れ方。

     **校時への割り付けはしない。** 行事は日付にしか結びついていない。
     自動でコマに入れると、外れたものを毎週打ち消す作業が生まれる。
     打ち消す作業は、最初から入れない作業より必ず多い。 */
  /* 行事表の置いてあるファイル。**本体とはかぎらない。** */
  function eventBook_(){
    const cfg = readConfig();
    const url = String(cfg["行事ファイルID"] || "").trim();
    if(!url) return {ss: Sheets.book(), outside: false};
    let ss;
    try{ ss = SpreadsheetApp.openById(fileId(url, "行事ファイルID")); }
    catch(e){
      throw new Error("年間行事計画表のファイルを開けません（" + String(e && e.message)
        + "）。URLが正しいか、このスクリプトを置いたアカウントに共有されているかを見てください");
    }
    return {ss: ss, outside: true};
  }
  function eventSheet_(){
    const b = eventBook_();
    return b.outside ? b.ss.getSheetByName(Sheets.EVENTS) : Sheets.sheet(Sheets.EVENTS);
  }

  /* 「設定」シートの1欄を書き替える。**無いキーは行を足す** ──
     古いファイルにあとから足したキーでも、ここを通せば置き場所ができる。 */
  function writeConfig_(key, value){
    const rows = Sheets.readAll("設定").rows;
    const hit = rows.find(function(r){ return String(r["キー"] || "").trim() === key; });
    if(hit) Sheets.patchRow("設定", hit.__row, {"値": value});
    else Sheets.appendObjs("設定", [{"キー":key, "値":value, "覚え書き":""}]);
  }

  /* 行事計画を貼り付ける連携シート。**サイトが作って「設定」に紐づける。**
     担当者はそのシートに行事計画の表をセルごと貼り付ける。
     紐づく先は「設定」の 行事取込シートID ── 人が URL を入れてもよい
     （行事ファイルID と同じ決まり）。シートが消えていたら作り直す。 */
  function ensureEventImportSheet(){
    const have = String(readConfig()["行事取込シートID"] || "").trim();
    if(have){
      try{
        const ss0 = SpreadsheetApp.openById(fileId(have, "行事取込シートID"));
        return {name:ss0.getName(), url:ss0.getUrl(), fresh:false};
      }catch(e){ /* 消えた・共有が外れた → 作り直す */ }
    }
    const book = SpreadsheetApp.create("週案取り込み（行事計画）");
    const sh = book.getSheets()[0];
    sh.setName("貼り付け");
    /* **貼る側の1行の説明だけ書く。** たくさん書くと、貼る場所を
       探す手間になる ── 貼る先は先頭から開けておく */
    const how = book.insertSheet("使い方");
    how.getRange("A1").setValue(
      "学校の行事計画表（月ごとの「日 曜 行事計画（児童）」や年間行事計画表）をコピーして、"
      + "「貼り付け」シートへそのまま貼ってください（左上 A1 から）。"
      + "貼り終えたら、週案の「年間行事からコマを作る」で「連携シートから読む」を押します。"
      + "このシートは担当者の人と共有して使います（右上の「共有」から）。");
    how.setColumnWidth(1, 700);
    writeConfig_("行事取込シートID", book.getId());
    return {name:book.getName(), url:book.getUrl(), fresh:true};
  }

  /* 連携シートの中身を、**セルの字のまま**返す。行ごとに配列で返し、
     行の連結は画面側がする（貼った形が学校ごとに違うので、
     区切りの決めは読む側＝行事計画パーサに合わせる） */
  function readEventImportSheet(){
    const id = String(readConfig()["行事取込シートID"] || "").trim();
    if(!id) throw new Error("まだ連携シートがありません。「連携シートを開く」を押すと作ります");
    let ss;
    try{ ss = SpreadsheetApp.openById(fileId(id, "行事取込シートID")); }
    catch(e){
      throw new Error("連携シートを開けません（" + String(e && e.message)
        + "）。「連携シートを開く」で作り直せます");
    }
    const sh = ss.getSheetByName("貼り付け") || ss.getSheets()[0];
    /* **表示どおりの字**を取る（日付が 9/1 のまま読めるように） */
    const v = sh.getDataRange().getDisplayValues();
    return {name:ss.getName(), url:ss.getUrl(),
            rows: v.map(function(r){ return r.map(function(x){ return String(x); }); })};
  }
  /* 日付。**Date でも「2026-11-16」でも「11/18」でも読む。**
     年の無い書き方は、その年度の中の日として当てる（4月〜12月はその年、
     1月〜3月は翌年）。 */
  function evDate_(v, year){
    if(Sheets.isDate(v)) return ymd(v);
    const t = String(v == null ? "" : v).normalize("NFKC").trim().replace(/[\s　]/g, "");
    let m = t.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
    if(m) return ymd(new Date(+m[1], +m[2] - 1, +m[3]));
    m = t.match(/^(\d{1,2})[\/-](\d{1,2})$/) || t.match(/^(\d{1,2})月(\d{1,2})日?$/);
    if(m){
      const mo = +m[1];
      return ymd(new Date(mo >= 4 ? +year : +year + 1, mo - 1, +m[2]));
    }
    return "";
  }

  /* 見出しの語は決まっているが、括弧や空白の揺れは通す */
  function eventCols_(head){
    const at = {};
    head.forEach(function(v, i){
      const t = String(v == null ? "" : v).normalize("NFKC").replace(/[\s　]/g, "");
      if(at.date === undefined && t.indexOf("日付") >= 0) at.date = i;
      else if(at.child === undefined && t.indexOf("児童") >= 0) at.child = i;
      else if(at.staff === undefined && t.indexOf("職員") >= 0) at.staff = i;
      else if(at.week === undefined && t === "週") at.week = i;
    });
    return at;
  }
  /* 年度（4/1 起点）のぶんだけ返す。365行を毎回まるごと返しても仕方がない */
  function readEvents(year){
    const y = +year;
    const sh = eventSheet_();
    if(!sh) return {events:{}, rows:0, warn:["「" + Sheets.EVENTS + "」シートがありません"]};
    const last = sh.getLastRow(), wide = sh.getLastColumn();
    if(last < 2 || !wide) return {events:{}, rows:0, warn:[]};
    const v = sh.getRange(1, 1, last, wide).getValues();
    const at = eventCols_(v[0]);
    if(at.date === undefined)
      return {events:{}, rows:0,
              warn:["「" + Sheets.EVENTS + "」シートに「日付」の列がありません。"
                  + "見出しは " + Sheets.EVENT_COLS.join("／") + " の4つです"]};
    const from = y + "-04-01", to = (y + 1) + "-03-31";
    const out = {}, warn = [];
    let n = 0, bad = 0;
    for(let i = 1; i < v.length; i++){
      const row = v[i];
      const d = evDate_(row[at.date], y);
      if(!d){
        if(String(row[at.date] == null ? "" : row[at.date]).trim()){ bad++;
          if(bad <= 3) warn.push((i + 1) + "行目：日付「"
            + String(row[at.date]).slice(0, 20) + "」が読めない"); }
        continue;
      }
      if(d < from || d > to) continue;                 /* ほかの年度のぶん */
      const c = at.child !== undefined ? String(row[at.child] || "").trim() : "";
      const st = at.staff !== undefined ? String(row[at.staff] || "").trim() : "";
      const w = at.week !== undefined
        ? String(row[at.week] || "").normalize("NFKC").trim().toUpperCase() : "";
      if(!c && !st && !w) continue;                    /* 何も書いていない日 */
      out[d] = {c: c, s: st, w: (w === "A" || w === "B") ? w : ""};
      n++;
    }
    if(bad > 3) warn.push("ほか " + (bad - 3) + " 行の日付が読めない");
    return {events: out, rows: n, warn: warn};
  }

  /* ── 年度の検査 ──────────────────────────────
     4月に開けたとき、**何が足りないかを1画面で言う**。
     足りないまま使い始めると、担任が「自分のクラスが無い」と探すことになる。
     直しはしない。**黙って直すと、直した中身が誰にも見えない。** */
  function checkYear(year){
    const y = +year;
    const items = [];
    const say = (level, what, detail, fix) => items.push({level, what, detail, fix});

    /* 1. クラス */
    const r = readRoster(y);
    const grades = Object.keys(r.classes).sort();
    const cls = grades.reduce((a, g) => a.concat(r.classes[g]), []);
    const own = Sheets.readAll("クラス").rows
      .filter(x => String(x["年度"] || "").trim() === String(y));
    if(!cls.length)
      say("ng", "クラス", "1つも読めない", "「新年度の準備」の「クラス・専科」で入れる");
    else if(!own.length)
      say("warn", "クラス", cls.length + "組（年度の欄が空の行を使っている）",
          y + " の行を作ると、来年度そのまま持ち越さずに済む");
    else
      say("ok", "クラス", cls.length + "組（" + grades.join("・") + "年）", "");

    /* 2. 担任のメール。**児童のアドレスが混ざっていないかも見る。** */
    const bad = [], dup = {}, dups = [], none = [];
    for(const x of (own.length ? own : Sheets.readAll("クラス").rows)){
      const c = Sheets.asClass(x["クラス"]);
      if(!c) continue;
      const m = String(x["担任メール"] || "").trim().toLowerCase();
      if(!m){ none.push(c); continue; }
      if(!Gate.judge(m).ok) bad.push(c + "（" + m + "）");
      if(dup[m]) dups.push(c + "＝" + dup[m]); else dup[m] = c;
    }
    if(bad.length)      say("ng", "担任のメール", "通らないアドレス：" + bad.join("、"),
                            "教職員は なまえ@" + Gate.STAFF_DOMAIN + "。児童のアドレスは入れない");
    else if(dups.length) say("warn", "担任のメール", "同じ人が2クラス：" + dups.join("、"), "写し間違いでないか見る");
    else if(none.length) say("warn", "担任のメール", none.length + "組が空", "空でも書けるが、上書きの知らせが届かない");
    else                 say("ok", "担任のメール", "全クラスに入っている", "");

    /* 3. 専科 */
    if(!r.specials.length) say("warn", "専科", "1つも無い", "「専科」シートに教科コードと表示名を入れる");
    /* label は画面が組み立てる（教科＋担当学年）。ここは教科と学年をそのまま並べる */
    else say("ok", "専科", r.specials.map(function(s){
      var g = (s.grades || []).join("・");
      return String(s.label || s.subject || s.code) + (g ? g + "年" : "");
    }).join("／"), "");

    /* 4. 時程 */
    const slots = readSlots();
    const lessons = slots.filter(s => s.kind === "lesson");
    /* **放課後（種別＝備考）の行。** setup は無いシートを作るだけなので、
       先にシートを作った学校にはこの行が入らず、画面に放課後の欄が出ない */
    const after = slots.filter(s => s.kind === "note");
    if(!lessons.length) say("ng", "時程", "授業の行が1つも無い", "「時程」シートの種別を「授業」にする");
    else if(!after.length) say("warn", "時程", "放課後（種別＝備考）の行が無い",
                               "エディタから setupSheets を1回走らせると足される");
    else say("ok", "時程", lessons.length + "校時＋放課後（" + slots.length + "行）", "");

    /* 5. 基本時間割。**A週が無いクラスは、開いても空のまま出る。** */
    const warn = [];
    const base = readBase(y, warn);
    const noA = cls.filter(c => !(base[c] && base[c].A && Object.keys(base[c].A).length));
    const noB = cls.filter(c => base[c] && base[c].A && !(base[c].B && Object.keys(base[c].B).length));
    if(warn.length)     say("ng", "基本時間割", "読めない行が " + warn.length + " 行", warn.slice(0, 5).join(" / "));
    else if(noA.length) say("ng", "基本時間割", "A週が空：" + noA.join("、"),
                            "画面の「基本時間割」から入れるか、表から取り込む");
    else if(noB.length) say("warn", "基本時間割", "B週が空：" + noB.join("、"),
                            "A週と同じでよければ「A週をB週へ写す」");
    else say("ok", "基本時間割", cls.length + "組ぶん入っている", "");

    /* 6. 年設定（第1週の月曜）。**ここが空だと週番号が出ない。** */
    if(!r.week1) say("warn", "年設定", "第1週の月曜が空", "「新年度の準備」の「クラス・専科」で入れる");
    else say("ok", "年設定", "第1週の月曜 " + r.week1, "");

    /* 7. たんぽぽ */
    const cfg = readConfig();
    const tpN = Object.keys(r.tanpopo).length;
    if(!String(cfg["たんぽぽファイルID"] || "").trim())
      say("warn", "たんぽぽ", "出し先のファイルが未設定", "「設定」シートの たんぽぽファイルID にURLを貼る");
    else if(!tpN) say("warn", "たんぽぽ", "交流級が1つも選ばれていない", "「クラス」シートの たんぽぽ交流級 に人数を入れる");
    else say("ok", "たんぽぽ", tpN + "組・" +
             Object.keys(r.tanpopo).reduce((a, c) => a + r.tanpopo[c].length, 0) + "人", "");

    /* 7.5 年間行事計画表 */
    let ev = null;
    try{ ev = readEvents(y); }catch(e){ ev = {events:{}, rows:0, warn:[String(e && e.message)]}; }
    if(ev.warn && ev.warn.length)
      say("warn", "年間行事", ev.warn.slice(0, 2).join(" / "),
          "1行1日の縦長の表を「" + Sheets.EVENTS + "」シートに貼る（docs/setup.md Step 9）");
    else if(!ev.rows)
      say("warn", "年間行事", "1日も読めない",
          "1行1日の縦長の表を「" + Sheets.EVENTS + "」シートに貼る（docs/setup.md Step 9）");
    else say("ok", "年間行事", ev.rows + "日ぶん読めている", "");

    /* 8. 週案シート。**担任が開く前に揃えておく。** */
    const have = Sheets.planNames();
    const want = [Sheets.planName("school", "")]
      .concat(grades.map(g => Sheets.planName("grade", g)))
      .concat(cls.map(c => Sheets.planName("home", c)));
    const miss = want.filter(n => have.indexOf(n) < 0);
    if(miss.length) say("warn", "週案シート", miss.length + "枚が未作成",
                        "「新年度の準備」の「確かめる」で作れる（書けば自動でも作られる）");
    else say("ok", "週案シート", want.length + "枚そろっている", "");

    const ng   = items.filter(x => x.level === "ng").length;
    const warn2 = items.filter(x => x.level === "warn").length;
    return {year: y, items, ng, warn: warn2, file: Sheets.bookName()};
  }

  /* ── 年度の退避 ──────────────────────────────
     **年度末に、人がドライブでファイルを丸ごと複製する。**
     こちらは「数える」「照合する」「消す」の3つだけをやる。

     複製をコードで書かないのは、**コピー漏れを原理的に起こさないため**。
     Drive への書き込み権限も要らない。複製は人の手のほうが安全で、速い。

     消すのは週案シートの、その年度の行だけ。**シートも見出しも消さない。**
     基本時間割・クラス・専科は残す（「前年度から写す」がそのまま使える）。

     本体のURLは変わらない。**新年度も教員は今までと同じURLを開く。**
     複製のほうが保管庫になる。 */

  /* ── 中身の指紋 ────────────────────────────────
     **行数とコマ数だけでは、書き換えを見つけられない。**
     複製したあとに「国語」を「校外学習」へ直しても、行数もコマ数も変わらない。
     そのまま消すと、その直しは複製にも本体にも残らない。

     コマの場所（日付・時程・層・対象）を鍵に、中身（題名・詳細・教科コード・
     担当・更新者・更新時刻）を並べて、1コマ1本の字にする。
     照合はこの字どうしで行い、違うコマを名指しする。 */
  const stamp_ = v => Sheets.isDate(v) ? String(v.getTime())
                    : String(v == null ? "" : v).trim();
  function planContent_(rows, y){
    const map = {};
    let n = 0, c = 0, from = "", to = "";
    for(const r of rows){
      if(String(r["年度"]) !== y) continue;
      n++;
      const t = String(r["題名"] || "").trim(), d = String(r["詳細"] || "").trim();
      if(t || d) c++;
      if(!from || r["日付"] < from) from = r["日付"];
      if(!to   || r["日付"] > to)   to = r["日付"];
      const key = [r["日付"], String(r["時程"]).trim(), String(r["層"]).trim(),
                   Sheets.asClass(r["対象"])].join("|");
      map[key] = [t, d, String(r["教科コード"] || "").trim(),
                  String(r["担当"] || "").trim(), String(r["更新者"] || "").trim(),
                  stamp_(r["更新時刻"])].join("\u0001");
    }
    return {n, c, from, to, map};
  }
  /* 指紋を短い字にする。**照合のときは中身どうしを比べる**ので、
     ここは「照合してから消すまでのあいだに変わっていないか」を見るためだけ。
     暗号の強さは要らない（守るのは事故であって、人ではない）。 */
  function sig_(map){
    const keys = Object.keys(map).sort();
    let h = 5381;
    for(const k of keys){
      const s = k + "\u0002" + map[k] + "\u0003";
      for(let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return keys.length + "-" + h.toString(36);
  }
  /* コマの鍵を、人が読める形にする（どのコマが違うのかを言うため） */
  function keyLabel_(k){
    const p = String(k).split("|");
    return p[0] + " " + p[1] + "（" + (p[2] || "") + (p[3] ? "・" + p[3] : "") + "）";
  }

  /* 週案シートを年度で数える。**読むだけ。** */
  function archiveCount(year){
    const y = String(year);
    const all = Sheets.planMap();
    const sheets = [];
    let rows = 0, cells = 0, from = "", to = "";
    for(const name in all){
      const g = planContent_(Sheets.readPlan(name, ymd, all), y);
      if(!g.n) continue;
      sheets.push({name, rows:g.n, cells:g.c, sig:sig_(g.map)});
      rows += g.n; cells += g.c;
      if(g.from && (!from || g.from < from)) from = g.from;
      if(g.to   && (!to   || g.to   > to))   to = g.to;
    }
    sheets.sort(function(a, b){ return a.name < b.name ? -1 : 1; });
    return {year: +year, sheets, rows, cells, from, to,
            file: Sheets.bookName(), done: archiveDone(year)};
  }
  /* 本体の、その年度ぶんの中身。照合と、消す直前の見直しで使う */
  function planMaps_(y){
    const all = Sheets.planMap(), out = {};
    for(const name in all){
      const g = planContent_(Sheets.readPlan(name, ymd, all), y);
      if(g.n) out[name] = g;
    }
    return out;
  }

  /* 退避ずみか。**この行があれば退避ずみ。** 無いシートも読める（readAllSoft） */
  function archiveDone(year){
    const y = String(year);
    let hit = null;
    for(const r of Sheets.readAllSoft("退避").rows)
      if(String(r["年度"]).trim() === y)
        hit = {year:+y, url:String(r["退避先URL"] || ""),
               at:String(r["退避日"] || ""), by:String(r["退避した人"] || ""),
               rows:+r["行数"] || 0, cells:+r["コマ数"] || 0};
    return hit;
  }
  function archivedAll(){
    const out = {};
    for(const r of Sheets.readAllSoft("退避").rows){
      const y = String(r["年度"]).trim();
      if(y) out[y] = {url:String(r["退避先URL"] || ""), at:String(r["退避日"] || ""),
                      by:String(r["退避した人"] || "")};
    }
    return out;
  }

  /* 退避先と突き合わせる。**読むだけ。合わなければ消させない。** */
  function archiveVerify(year, url){
    const y = String(year);
    const mine = archiveCount(year);
    const id = fileId(url, "退避先のURL");
    const here = Sheets.book().getId();
    if(id === here)
      return {ok:false, why:["貼られたURLが、いま開いているファイルそのものです。"
                           + "複製のほうのURLを貼ってください"], mine};

    let ss;
    try{ ss = SpreadsheetApp.openById(id); }
    catch(e){
      return {ok:false, why:["退避先を開けません（" + String(e && e.message) + "）。"
                           + "複製が管理者に共有されているか確かめてください"], mine};
    }

    /* 退避先の週案シートを、**同じ形の行にしてから**読む。
       列の位置は名前で引く（複製でも列を足した人がいるかもしれない） */
    const there = {};
    for(const sh of ss.getSheets()){
      const name = sh.getName();
      if(name.indexOf(Sheets.PLAN_PREFIX) !== 0) continue;
      const v = sh.getDataRange().getValues();
      if(v.length < 2) continue;
      const at = {};
      v[0].forEach(function(h, i){ const k = String(h).trim(); if(k) at[k] = i; });
      if(!("年度" in at) || !("日付" in at) || !("時程" in at)) continue;
      const rows = [];
      for(let i = 1; i < v.length; i++){
        const row = v[i], o = {};
        for(const k of Sheets.PLAN_COLS) o[k] = (k in at) ? row[at[k]] : "";
        o["日付"] = ymd(o["日付"]);
        o["対象"] = Sheets.asClass(o["対象"]);
        if(!o["日付"] || !String(o["時程"]).trim()) continue;
        rows.push(o);
      }
      const g = planContent_(rows, y);
      if(g.n) there[name] = g;
    }

    /* シートごとに突き合わせる。**行数とコマ数だけでは足りない。**
       複製したあとに「国語」を「校外学習」へ直しても、数は変わらない。
       コマの中身どうしを比べて、違うコマを名指しする。 */
    const why = [], mineMaps = planMaps_(y);
    for(const s of mine.sheets){
      const t = there[s.name], m = mineMaps[s.name];
      if(!t){ why.push("退避先に「" + s.name + "」の " + y + "年度の行がありません"); continue; }
      const diff = [];
      for(const k in m.map){
        if(!(k in t.map)) diff.push(keyLabel_(k) + " が退避先にありません");
        else if(t.map[k] !== m.map[k]) diff.push(keyLabel_(k) + " の中身が違います");
        if(diff.length > 6) break;
      }
      if(diff.length <= 6)
        for(const k in t.map)
          if(!(k in m.map)){
            diff.push(keyLabel_(k) + " が本体にありません（退避先にだけある）");
            if(diff.length > 6) break;
          }
      if(diff.length)
        why.push("「" + s.name + "」の中身が合いません（" + m.n + "コマ中 "
               + diff.slice(0, 5).join(" ／ ")
               + (diff.length > 5 ? " ／ ほか" : "") + "）");
    }
    if(!mine.rows) why.push(y + "年度の週案が、本体に1行もありません（退避するものがない）");
    if(why.length)
      why.push("**複製をやり直してください。** 照合したあとに本体を直すと、"
             + "その直しは複製に入っていません。");

    return {ok: why.length === 0, why, mine,
            there: {file: ss.getName(), id,
                    rows: Object.keys(there).reduce(function(a, k){ return a + there[k].n; }, 0),
                    sheets: Object.keys(there).length}};
  }

  /* 本体から、その年度の行だけを消す。**押す直前にもう一度照合する。**
     貼ってから押すまでのあいだに、誰かが書き足しているかもしれない。 */
  function archivePurge(year, url, typed){
    const y = String(year);
    if(String(typed || "").trim() !== y)
      throw new Error("消す前に、年度（" + y + "）をそのまま打ち込んでください");

    const v = archiveVerify(year, url);
    if(!v.ok) throw new Error("退避先と合っていないので、1行も消しません。\n・"
                            + v.why.join("\n・"));

    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try{
      /* **消す直前にもう一度見直す。** ここで変わっていたら、その変わったぶんは
         退避先に入っていない。消せば、書いた本人にも見えないまま消える。

         数だけでなく**中身の指紋**まで見る。行数もコマ数も変えずに
         「国語」を「校外学習」へ直すことができるので、数だけでは素通りする。 */
      const now = archiveCount(year);
      const sigOf = r => { const o = {};
        for(const s of r.sheets) o[s.name] = s.sig + "/" + s.rows + "/" + s.cells;
        return o; };
      const a = sigOf(v.mine), b = sigOf(now), moved = [];
      for(const n in a) if(a[n] !== b[n]) moved.push(n);
      for(const n in b) if(!(n in a)) moved.push(n);
      if(now.rows !== v.mine.rows || now.cells !== v.mine.cells || moved.length)
        throw new Error("確かめてから押すまでのあいだに、" + y + "年度の週案が変わりました"
                      + "（" + v.mine.rows + " 行 → " + now.rows + " 行"
                      + (moved.length ? "／変わったシート：" + moved.slice(0, 5).join("、") : "")
                      + "）。複製をやり直してください。1行も消していません。");

      const all = Sheets.planMap();
      const gone = [];
      for(const s of now.sheets){
        const keep = Sheets.readPlan(s.name, ymd, all)
                       .filter(function(r){ return String(r["年度"]) !== y; });
        Sheets.writePlan(s.name, keep);
        gone.push(s.name);
      }
      const me = (function(){ try{ return Gate.activeEmail(); }catch(e){ return ""; } })();
      const when = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm");
      Sheets.setup();                    /* 「退避」シートがまだ無い学校でも書ける */
      Sheets.appendObjs("退避", [{
        "年度": +y, "退避先URL": String(url || ""), "退避日": when,
        "退避した人": me, "行数": now.rows, "コマ数": now.cells
      }]);
      SpreadsheetApp.flush();
      return {year:+y, sheets:gone.length, rows:now.rows, cells:now.cells,
              at:when, by:me, url:String(url || "")};
    } finally {
      lock.releaseLock();
    }
  }

  /* ── 書く ────────────────────────────────────── */

  /* patches = [{date, slot, layer, target, title, note, subject, sp, remove}]
     戻り値は、いま入った更新時刻（サーバの時計）。画面はこれで手元の控えを直す。

     **追加・削除では丸ごと並べ直し、既存行の編集では変わった行だけを書く。**
     行番号だけを後日まで覚えることはしない。ロックを取って全面を読んだ、その保存の
     中だけで実際の行番号を使うため、間に行が入って別の行を直すことはない。 */
  function writeCells(year, patches){
    if(!patches || !patches.length)
      return {at:{}, count:0, asked:0, conflicts:[], invalid:[], sheets:0,
              fullWrites:0, rowWrites:0, ms:0, waitMs:0};
    /* **退避ずみの年度には書かない。** 保管庫へ移したはずの行が本体へ
       戻ると、中身の違う正本が2つできる。画面側も同じ理由で止める
       （→ src/js/compose.js whyCantWrite）が、止めの本番はここ。
       画面を通らず届いた書き込みでも、同じ場所で同じ理由で弾く */
    if(archiveDone(year))
      throw new Error(year + "年度は退避ずみです。本体には書き込めません");
    /* **保存にかかった時間を測って返す。**
       「速くする改造」は、必ず正しさを削る方向に働く。数字が基準に届く前に
       手を入れない（→ docs/spec.md 13-2）。ロック待ちと書き込みは分けて測る。
       木曜の夕方に30人が同時に押すと、伸びるのはロック待ちのほうなので、
       混ぜて測ると、どちらを直せばよいのか分からなくなる。 */
    const t0 = Date.now();
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    const t1 = Date.now();
    try{
      /* **時程シートは、この保存で1回だけ読む。** 並べ替えの順（rank）と、
         たんぽぽへ渡る6コマの並び（tpIds）の両方がこれを使う。
         前は slotRank() と readSlots() が同じシートを2回読んでいた。
         どちらもロックの中なので、木曜の夕方に重なるとその回数だけ伸びる。
         ID の空いた行は readSlots が落とすが、**残りの前後の順は変わらない**ので、
         並べ替えの結果は今までと同じ。 */
      const slots_ = readSlots();
      const rank = {};
      slots_.forEach((s, i) => { rank[s.id] = i; });
      /* **たんぽぽへ渡る文字が変わったコマだけ**が、担任の提出を覆す
         （→ gas/Domain.gs affectsTanpopo ・ 同じ規則が src/js/tanpopo.js にある）。
         渡るのは 月〜金 × 授業6コマの題名だけ。 */
      const tpIds = slots_.filter(s => s.kind === "lesson").slice(0, 6).map(s => s.id);
      const now = new Date(), at = {};
      /* **競合したコマは、黙って飛ばさない。** 数も中身も返す。
         返さないと、教師は書けたつもりで書けていないまま週を進める。 */
      const conflicts = [];
      const me = (function(){ try{ return Gate.activeEmail(); }catch(e){ return ""; } })();

      /* シートごとにまとめる。**届いたものは検査してから入れる。**
         層・対象・時程・日付が読めないパッチをそのまま書くと、誰の面にも
         出ない行が本体に残る（「週案 変な対象」というシートまで作りかねない）。
         引っかかったぶんは書かず、理由つきで返す */
      const byName = {};
      const invalid = [];
      for(const p of patches){
        const why = badPatch_(p, year, rank);
        if(why){
          invalid.push({date:String(p && p.date || ""), slot:String(p && p.slot || ""),
                        layer:String(p && p.layer || ""), target:String(p && p.target || ""),
                        why:why});
          continue;
        }
        const name = Sheets.planName(p.layer, Sheets.asClass(p.target));
        (byName[name] || (byName[name] = [])).push(p);
      }

      let fullWrites = 0, rowWrites = 0;
      const tpTouched = [];
      for(const name in byName){
        const rows = Sheets.readPlan(name, ymd);
        const index = {};
        rows.forEach((r, i) => {
          index[[String(r["年度"]), r["日付"], String(r["時程"]),
                 String(r["層"]), Sheets.asClass(r["対象"])].join("\t")] = i;
        });
        const drop = {}, changed = [];
        let structural = false;
        for(const p of byName[name]){
          const date = ymd(p.date), target = Sheets.asClass(p.target);
          const k = TimetableDomain.cellKey(year, date, p.slot, p.layer, target);
          const outKey = TimetableDomain.resultKey(date, p.slot, p.layer, target);
          const remove = TimetableDomain.isRemoval(p);
          const i = index[k];

          /* **古い画面からの保存を止める。**
             expectedAt ＝「この編集を始めたとき、自分が知っていたサーバの更新時刻」。
             いまシートに入っている時刻と違えば、そのあいだに誰かが書いている。
             そのまま書くと、書いた本人にも見えないまま消える。

             expectedAt が無いのは古い版の画面。**そこは今までどおり書く**
             （止めると、貼り替えの途中で全員が保存できなくなる）。 */
          /* 直す前にその行が持っていた題名。**競合の判定より先に読む**
             （競合で飛ばしたコマは、そもそも書いていないので覆さない） */
          const before = (i !== undefined) ? rows[i] : null;
          /* **校外行事の行だけは「詳細」で見る。** 題名は紙に出す字（行事名）、
             詳細がたんぽぽに出す字。題名で見ると、紙の字を直しただけで提出が
             覆り、たんぽぽの字を直しても覆らない（逆になる）。
             画面も同じ字で見る（→ src/js/store.js tpTitleIn_） */
          const isTrip_ = String(p.slot).indexOf(TRIP_SLOT_) === 0;
          const wasTitle = !before ? ""
            : isTrip_ ? (String(before["詳細"] || "").trim() || TRIP_TP_)
                      : String(before["題名"] || "");
          const nowTitle = remove ? ""
            : isTrip_ ? (String(p.note || "").trim() || TRIP_TP_)
                      : String(p.title || "");
          const dow = (new Date(date + "T00:00:00").getDay() + 6) % 7;  /* 月曜を 0 に */
          p.__tanpopo = TimetableDomain.affectsTanpopo(
            dow, p.slot, wasTitle, nowTitle, tpIds, DAY_SLOT_, DAY_OFF_, TRIP_SLOT_);

          if(p.expectedAt !== undefined && p.expectedAt !== null){
            /* 0 は「行がまだ無い」。**行はあるが更新時刻が無い**ときは -1。
               どちらも 0 にすると、新しいコマのつもりで 0 を送ってきた画面と
               一致してしまい、1.3.0 より前に書かれた行を見ないまま消せる。 */
            const cur = before;
            const curAt = !cur ? 0
                        : Sheets.isDate(cur["更新時刻"]) ? cur["更新時刻"].getTime() : -1;
            if(!TimetableDomain.expectedVersionMatches(p.expectedAt, curAt)){
              conflicts.push({
                date: date, slot: p.slot, layer: p.layer, target: target,
                expectedAt: +p.expectedAt || 0, currentAt: curAt,
                currentTitle: cur ? String(cur["題名"] || "") : "",
                currentNote:  cur ? String(cur["詳細"] || "") : "",
                currentBy:    cur ? String(cur["更新者"] || "") : ""
              });
              continue;                 /* **このコマは書かない。黙って飛ばさない** */
            }
          }

          if(remove){
            if(i !== undefined){ drop[i] = true; structural = true; }
            at[outKey] = 0;
            continue;
          }
          const obj = {
            "年度":year, "日付":date, "曜日":DOW_[new Date(date + "T00:00:00").getDay()],
            "時程":p.slot, "題名":String(p.title || ""), "詳細":String(p.note || ""),
            "教科コード":String(p.subject || ""), "層":p.layer, "対象":target,
            "担当":String(p.sp || ""), "更新者":me, "更新時刻":now,
            "時数名":String(p.short || ""), "単元":String(p.u || "")
          };
          if(i !== undefined){
            /* **新しい中身にも行番号を持たせる。** 持たせないと、同じコマが
               1回の保存に2つ入ったとき（2つ目は自分が書いたばかりの行を引き当てる）
               行番号が undefined になり、`getRange(NaN, …)` で**保存ごと落ちる**。
               落ちるのは1つ目を書いたあとなので、同じ保存の他のコマも道連れになる。
               いまの画面は1コマ1つに畳んでから送る（src/js/backend.js の dirty）が、
               ここで塞いでおく。 */
            obj.__row = rows[i].__row;
            changed.push({row:obj.__row, value:obj});
            rows[i] = obj;
          } else {
            structural = true;
            index[k] = rows.length; rows.push(obj);
          }
          at[outKey] = now.getTime();
        }
        /* たんぽぽへ渡る字が変わったコマ。**印を立てるのはシートを回り終えてから
           1回だけ**（シートごとに立てると、状態の2枚をシートの数だけ読み直す） */
        for(const p of byName[name])
          if(p.__tanpopo &&
             Object.prototype.hasOwnProperty.call(at, [ymd(p.date), p.slot, p.layer, Sheets.asClass(p.target)].join("|")))
            tpTouched.push(p);
        /* **並べ替えるのは、行が増えたか減ったときだけ。** 既存のコマを直しても
           年度・日付・時程は変わらないので、並びは動かない。毎回 1,200 行を
           並べ直して捨てていた（部分書き込みでは使わない） */
        if(structural){
          const keep = rows.filter((r, i) => !drop[i]);
          keep.sort(function(x, y){
            const a1 = String(x["年度"]), b1 = String(y["年度"]);
            if(a1 !== b1) return a1 < b1 ? -1 : 1;
            if(x["日付"] !== y["日付"]) return x["日付"] < y["日付"] ? -1 : 1;
            const rx = rank[String(x["時程"])], ry = rank[String(y["時程"])];
            return (rx === undefined ? 99 : rx) - (ry === undefined ? 99 : ry);
          });
          Sheets.writePlan(name, keep);
          fullWrites++;
        }
        else if(changed.length){ Sheets.writePlanRows(name, changed); rowWrites += changed.length; }
      }
      markTpChanges_(year, tpTouched);
      SpreadsheetApp.flush();
      return {at, count: patches.length - conflicts.length - invalid.length,
              asked: patches.length, conflicts: conflicts, invalid: invalid,
              sheets: Object.keys(byName).length,
              fullWrites: fullWrites, rowWrites: rowWrites,
              ms: Date.now() - t1, waitMs: t1 - t0};
    } finally {
      lock.releaseLock();
    }
  }

  /* その日付がどの年度の週に入るか。**週の年度は、その週の月曜の年度。**
     画面の locOf（src/js/backend.js）と同じ決まりにする */
  function weekFy_(date){
    const d = new Date(String(date) + "T00:00:00");
    if(isNaN(d.getTime())) return null;
    const t = new Date(mondayOf_(d));
    return t.getFullYear() - (t.getMonth() <= 2 ? 1 : 0);
  }

  /* **届いたものを書く前に検査する。** 画面は正しいものしか送らないが、
     画面を通らず叩かれたものがそのまま行になると、誰にも見えないゴミが
     本体に残る。引っかかった理由を返す（書けるなら空文字） */
  const WRITE_LAYERS_ = {school:true, grade:true, home:true, special:true};
  function badPatch_(p, year, rank){
    if(!p || typeof p !== "object") return "形が読めません";
    if(!WRITE_LAYERS_[p.layer]) return "層「" + p.layer + "」は書けません";
    const ds = String(p.date || "");
    if(!/^\d{4}-\d{2}-\d{2}$/.test(ds)
       || isNaN(new Date(ds + "T00:00:00").getTime()))
      return "日付「" + ds + "」が読めません";
    if(weekFy_(ds) !== +year) return ds + " は " + year + "年度の週ではありません";
    const s = String(p.slot || "");
    if(!s || s.length > 60) return "時程が読めません";
    /* 時程表のID・day・memo・memo:◯◯・trip:◯◯・tent:◯◯・wish:◯◯・imp:◯◯ だけが、
       本体の行として出る。あてはまらない字は誰の面にも出ない
       （imp: は取り込みの取り消しの記録 → src/js/impundo.js） */
    if(rank[s] === undefined && s !== DAY_SLOT_ && s !== "memo"
       && s.indexOf("memo:") !== 0 && s.indexOf(TRIP_SLOT_) !== 0
       && s.indexOf("tent:") !== 0 && s.indexOf("wish:") !== 0
       && s.indexOf("imp:") !== 0)
      return "時程「" + s + "」は時程表にありません";
    if(p.layer === "grade" && !/^[1-9]$/.test(String(p.target || "")))
      return "対象（学年）が読めません";
    if((p.layer === "home" || p.layer === "special")
       && !String(p.target || "").trim())
      return "対象（クラス）が読めません";
    return "";
  }

  /* ── たんぽぽ時間割へ出す ──────────────────────
     **1週ぶんを、1枚の新しいシートとして出す。** シート名は「9月1週」。

     前は「向こうのシートの形を読んで、合う行を探して書き込む」やり方だった。
     そのために「いまの形をみる」「この形で作りなおす」という操作が2つ要り、
     形が合わない日は黙って飛ばされ、飛ばされたことに気づくには
     結果の文を読むしかなかった。**出す先の形を、こちらが毎週作れば、
     読み違える余地そのものが消える。**

     形（docs/spec.md 7節）。1日ぶんが縦16行のブロックで、各校時は2行。
     上が授業名、下が担当者・場所。列は児童ごと。

       +0  日付 ／ その日の交流学級
       +1  1校時 授業名   +2  担当者・場所
       +3  2校時 授業名   +4  担当者・場所
       +5  中休み
       +6  3校時 授業名   +7  担当者・場所
       +8  4校時 授業名   +9  担当者・場所
       +10 給食
       +11 昼休み
       +12 5校時 授業名   +13 担当者・場所
       +14 6校時 授業名   +15 担当者・場所

     **同じ名前のシートがあったら、消さずに名前を変えて残す**（Sheets.stash）。
     たんぽぽ担当が担当者・場所に書き足したものを、こちらが消さないため。 */

  /* ファイルの指定。**URL をそのまま貼っても通す。**
     ID だけを抜いて貼るのは、知っていないとできない操作。
     知らずに URL を貼ると「Illegal spreadsheet id or key」とだけ出て、
     何が悪いのか分からない。 */
  /* where は「どこに書いてあるものか」。**設定シートとはかぎらない。**
     出す先は「たんぽぽ出力先」シートにも、画面が渡す値にもある。
     場所を言わずに「読めません」とだけ言うと、どこを直せばよいか分からない */
  function fileId(v, label, where){
    const at = where === undefined ? "「設定」シートの" : String(where);
    const t = String(v == null ? "" : v).trim();
    if(!t) throw new Error(at + "「" + label + "」が空です。"
                         + "スプレッドシートのURL（またはID）を入れてください");
    const m = t.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)
           || t.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
    if(m) return m[1];
    if(/^[A-Za-z0-9_-]{20,}$/.test(t)) return t;
    throw new Error(at + "「" + label + "」が読めません（" + t.slice(0, 40)
                  + "…）。スプレッドシートのURLをそのまま貼ってください");
  }

  function tpNorm(v){
    let t = String(v == null ? "" : v).normalize("NFKC").trim().replace(/[　\s]+/g, "");
    return t.replace(/[‐‑–—―ー−ｰ－]/g, "-");
  }
  /* 交流級の見出しを読む。**Date で返ってくることがある。**
     スプレッドシートは 1-2 を「1月2日」として取り込む。画面には 1-2 と
     出ているのに getValues() は Date を返すので、字として比べると
     交流級の列が1つも見つからない。Sheets.asClass が月-日から元の字へ戻す。 */
  function tpCls(v){ return tpNorm(Sheets.asClass(v)); }

  /* ── たんぽぽへの提出 ────────────────────────
     **担任が「今週ぶんは書き終えた」と言った印。**
     1コマでも書いてあれば済、にはしない。ちょっと触っただけの週と、
     出してよい週を、たんぽぽ担当が見分けられなくなる。

     週ごとに持つ。月曜が変われば、また未に戻る。
     たんぽぽ担当は「今週はだれがまだか」を見て支援員を組むので、
     前の週の印が残っていると、組んだあとで予定が変わる。 */
  function tpSubmits(year, mondayISO, pre){
    const out = {};
    const states = tpStates_(year, mondayISO, pre);
    for(const r of (pre ? pre.submit : Sheets.readAllSoft("たんぽぽ提出").rows)){
      if(String(r["年度"]).trim() !== String(year)) continue;
      if(ymd(r["月曜"]) !== String(mondayISO)) continue;
      const c = Sheets.asClass(r["クラス"]);
      if(c){
        const state = states[c] || {};
        out[c] = TimetableDomain.submissionView(r, state);
      }
    }
    return out;
  }
  function tpStates_(year, mon, pre){
    const out = {};
    for(const r of (pre ? pre.state : Sheets.readAllSoft('たんぽぽ状態').rows))
      if(String(r['年度']) === String(year) && ymd(r['月曜']) === String(mon)) out[Sheets.asClass(r['クラス'])] = r;
    return out;
  }
  /* 呼び出し元は同じScriptLockを保持する。既存の提出シートの列は変更しない。 */
  function putTpState_(year, mon, cls, state){
    if(!Sheets.sheet('たんぽぽ状態')) Sheets.setup();
    const obj = Object.assign({}, state, {'年度':year, '月曜':mon, 'クラス':cls});
    if(state.__row) Sheets.setRow('たんぽぽ状態', state.__row, obj);
    else Sheets.appendObjs('たんぽぽ状態', [obj]);
  }
  /* 出力記録だけを、何クラスぶんでも**まとめて**書く。1クラスずつ putTpState_ を呼ぶと、
     見出しの読みと5欄の書きがクラスの数だけ往復する。続いた行は1回で書く。
     まだ行の無いクラスは最後に1回で足す。呼び出し元は ScriptLock を保持する */
  function putTpExports_(year, mon, list){
    if(!list.length) return;
    if(!Sheets.sheet('たんぽぽ状態')) Sheets.setup();
    const had = list.filter(function(x){ return x.state.__row; })
      .sort(function(a, b){ return a.state.__row - b.state.__row; });
    if(had.length){
      const {sh, at} = Sheets.head('たんぽぽ状態'), col = at['出力記録'] + 1;
      for(let i = 0; i < had.length; ){
        let j = i + 1;
        while(j < had.length && had[j].state.__row === had[j - 1].state.__row + 1) j++;
        sh.getRange(had[i].state.__row, col, j - i, 1)
          .setValues(had.slice(i, j).map(function(x){ return [x.state['出力記録']]; }));
        i = j;
      }
    }
    Sheets.appendObjs('たんぽぽ状態', list.filter(function(x){ return !x.state.__row; })
      .map(function(x){ return Object.assign({}, x.state, {'年度':year, '月曜':mon, 'クラス':x.cls}); }));
  }
  function markTpChanges_(year, patches){
    if(!patches.length) return;
    const months = {};
    for(const p of patches){
      const dt = new Date(ymd(p.date) + 'T00:00:00');
      const mon = ymd(addDays_(ymd(p.date), -((dt.getDay() + 6) % 7)));
      (months[mon] || (months[mon] = [])).push(p);
    }
    /* **2枚は1回ずつだけ読む。** 週ごとに読むと、tpSubmits の中でも
       状態をもう一度読むので、ロックの中で 週数×3回 の読み直しになる。
       呼び手は保存1回につき1度だけここを呼ぶ（同じ週・組を二度書かないので、
       書いたあとに読み直さなくても行番号は食い違わない）。 */
    const pre = {state: Sheets.readAllSoft('たんぽぽ状態').rows,
                 submit: Sheets.readAllSoft('たんぽぽ提出').rows};
    for(const mon in months){
      const states = tpStates_(year, mon, pre), submits = tpSubmits(year, mon, pre);
      for(const c in submits){
        if(!months[mon].some(p => TimetableDomain.affectsClass(p, c, Sheets.asClass))) continue;
        const state = states[c] || {};
        state['変更あり'] = '1';
        putTpState_(year, mon, c, state);
      }
    }
  }
  /* 立てる／外す。**外せるようにしておく。**
     押し間違いを直せないと、押すこと自体が怖くなる。 */
  function tpSubmit(year, mondayISO, cls, on){
    const c = Sheets.asClass(cls);
    if(!c) throw new Error("クラスが分かりません");
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(mondayISO)))
      throw new Error("週の月曜が分かりません（" + mondayISO + "）");
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const me = Gate.check().email;
      let row = 0;
      for(const r of Sheets.readAllSoft("たんぽぽ提出").rows)
        if(String(r["年度"]).trim() === String(year)
           && ymd(r["月曜"]) === String(mondayISO)
           && Sheets.asClass(r["クラス"]) === c){ row = r.__row; break; }
      if(on){
        const previous = tpSubmits(year, mondayISO)[c];
        const when = TimetableDomain.nextSubmissionTimestamp(previous, Date.now());
        /* **書式は見出しの位置へ。** 「提出日時」の列を位置で決め打ちすると、
           列を入れ替えたシートで別の列に書式が掛かる */
        const {sh, at} = Sheets.head('たんぽぽ提出');
        sh.getRange(row || sh.getLastRow() + 1, at["提出日時"] + 1).setNumberFormat('@');
        const obj = {"年度": +year, "月曜": String(mondayISO), "クラス": c,
                     "提出日時": when, "提出者": me};
        if(row) Sheets.setRow("たんぽぽ提出", row, obj);
        else Sheets.appendObjs("たんぽぽ提出", [obj]);
        const state = tpStates_(year, mondayISO)[c] || {};
        state['変更あり'] = '';
        putTpState_(year, mondayISO, c, state);
      }else if(row){
        Sheets.blankRow("たんぽぽ提出", row);
      }
      SpreadsheetApp.flush();
      return tpSubmits(year, mondayISO);
    }finally{ lock.releaseLock(); }
  }

  /* ── たんぽぽの出す先 ────────────────────────
     **1本とはかぎらない。** たんぽぽ時間割が学年で分かれている学校もあるし、
     年度でファイルを作り直す学校もある。「たんぽぽ出力先」シートに行を持つ。

     行が1つも無いあいだは、今までどおり「設定」の たんぽぽファイルID を
     1本の出す先として返す。**版を上げただけの学校が、貼った瞬間に
     出せなくなるのを避ける。** 画面から1本でも足せば、そちらが正本になる。 */
  /* cfg ＝ もう読んである設定。渡せば読み直さない */
  function tpTargets(cfg){
    const rows = Sheets.readAllSoft("たんぽぽ出力先").rows;
    const out = [];
    for(const r of rows){
      const url = String(r["URL"] || "").trim();
      if(!url) continue;
      out.push({name: String(r["名前"] || "").trim() || "（名前なし）",
                url: url, def: !!r["既定"]});
    }
    if(out.length){
      /* 既定が1つも無い／2つ以上あるときは、いちばん上を既定にする。
         どれに出るか分からないまま押させない */
      if(out.filter(function(x){ return x.def; }).length !== 1){
        for(const x of out) x.def = false;
        out[0].def = true;
      }
      return out;
    }
    const legacy = String((cfg || readConfig())["たんぽぽファイルID"] || "").trim();
    return legacy ? [{name: "たんぽぽ時間割", url: legacy, def: true, legacy: true}] : [];
  }
  /* 出す先を丸ごと書き替える。**1行ずつ足さない。**
     足す・消す・直すを別々の口にすると、消えたのに残っているつもりの
     行が出る。画面が持っている並びを、そのまま正本にする。 */
  function writeTargets(list){
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const objs = [];
      for(const x of (list || [])){
        const url = String((x && x.url) || "").trim();
        if(!url) continue;
        fileId(url, "URL", "たんぽぽの出す先の");   /* 読めない URL はここで弾く */
        objs.push({"名前": String((x && x.name) || "").trim() || "たんぽぽ時間割",
                   "URL": url, "既定": false});
      }
      if(objs.length){
        let i = 0;
        for(let k = 0; k < (list || []).length; k++) if(list[k] && list[k].def) i = k;
        objs[Math.min(i, objs.length - 1)]["既定"] = true;
      }
      const sh = Sheets.sheet("たんぽぽ出力先");
      /* **見出しの幅で消す。** SPEC の列数だけ消すと、学校が足した列に
         古い値が残る */
      if(sh && sh.getLastRow() > 1)
        sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(1, sh.getLastColumn()))
          .clearContent();
      if(objs.length)
        Sheets.appendObjs("たんぽぽ出力先", objs);
      SpreadsheetApp.flush();
      return {saved: objs.length};
    }finally{ lock.releaseLock(); }
  }
  /* 開けるか試す。**貼った時点で確かめる。**
     出すときに初めて失敗すると、週案を送ったあとで止まる */
  function testTarget(url){
    const id = fileId(url, "URL", "たんぽぽの出す先の");
    try{
      const ss = SpreadsheetApp.openById(id);
      return {ok: true, file: ss.getName(),
              sheets: ss.getSheets().length};
    }catch(e){
      return {ok: false, why: "開けません。URLが正しいか、このスクリプトを置いた"
                            + "アカウントに共有されているかを見てください"};
    }
  }

  /* たんぽぽ時間割のファイルを開く。**シートは名前で作る**ので、
     「たんぽぽシート名」の設定はもう見ない（週ごとに名前が変わるため）。
     どの出す先かは画面が渡す。渡されなければ既定の1本。 */
  function tpOpen(url){
    const cfg = readConfig();
    let want = String(url || "").trim(), label = "たんぽぽ出力先のURL", where = "";
    const targets = tpTargets(cfg);
    if(!want){
      const def = targets.filter(function(x){ return x.def; })[0] || targets[0];
      if(!def) throw new Error("たんぽぽ時間割の出す先が1つもありません。"
                             + "たんぽぽの面で出す先を足してください");
      want = def.url;
      /* 出す先シートがまだ空で、設定の たんぽぽファイルID を見ているとき。
         直す場所は設定シートなので、そう言う */
      if(def.legacy){ label = "たんぽぽファイルID"; where = undefined; }
    }
    const id = fileId(want, label, where);
    /* **画面から来たURLを、そのまま開かない。** ウェブアプリは設置者として動くので、
       任意のURLを許すと、一般の教職員が「設置者が開けるどのファイルでも」
       書き替えられることになる。登録してある出す先と突き合わせる。 */
    const allowed = targets.some(function(x){
      try{ return fileId(x.url, "URL", "たんぽぽの出す先の") === id; }
      catch(e){ return false; }
    });
    if(!allowed)
      throw new Error("登録されていない出す先には書き込めません。"
                    + "たんぽぽの面で出す先を足してから、もう一度お試しください");
    let ss;
    try{ ss = SpreadsheetApp.openById(id); }
    catch(e){
      throw new Error("たんぽぽ時間割のファイルを開けません（ID " + id + "）。"
        + "URLが正しいか、このスクリプトを置いたアカウントに共有されているかを見てください");
    }
    return {ss, cfg};
  }

  /* 列の並び。**たんぽぽ1組の全員 → 2組の全員 → …**
     組の中はクラスの順（1-1〜6-4）。たんぽぽ担当は組ごとに見るので、
     クラス順に混ぜて並べると、自分の組の児童を目で拾えない。

     受けるのは2つの形。
       [{cls:"3-3", group:1}, …]   新しい形。並びも組もこちらが決める
       {"3-3":2, "1-1":1}          古い形（人数だけ）。全員を1組として扱う */
  function tpColumns_(cols){
    const clsRank = c => {
      const m = String(c).match(/^(\d+)-(\d+)$/);
      return m ? (+m[1]) * 100 + (+m[2]) : 9999;
    };
    const out = [];
    if(Array.isArray(cols)){
      for(const x of cols){
        const cls = tpNorm(x && x.cls != null ? x.cls : x);
        if(cls) out.push({cls, group: Math.max(1, +((x && x.group) || 1))});
      }
    }else{
      for(const c in (cols || {}))
        for(let i = 0; i < (+cols[c] || 0); i++) out.push({cls: tpNorm(c), group: 1});
    }
    out.sort(function(a, b){ return (a.group - b.group) || (clsRank(a.cls) - clsRank(b.cls)); });
    return out;
  }

  const TP_BUILD_ROWS = 16;
  /* 列の幅（px）。児童の列は狭く、時程の列（A）は日付が入るので広いまま */
  const TP_COL_W = 50, TP_LABEL_W = 92;
  /* 日ブロックの先頭からの相対行。授業名の行だけを持つ（担当者・場所は書かない） */
  const TP_TITLE_OFF = [1, 3, 6, 8, 12, 14];
  /* 直下の担当者を「教師わりあて」への参照にする授業名（前方一致） */
  const TP_REF_TITLES = ["国語", "算数"];

  /* シート名。**「9月1週」。** その月の何番目の月曜かで数える。
     日付をそのまま名前にすると、たんぽぽ担当が「何週目のぶんか」を
     毎回数えることになる。 */
  function weekSheetName(mondayISO){
    const p = String(mondayISO).split("-");
    return (+p[1]) + "月" + (Math.floor((+p[2] - 1) / 7) + 1) + "週";
  }
  /* 列番号をA1の字にする。**26列を超える児童・支援員ぶんまで要る。** */
  function colLetter_(n){
    let s = "";
    while(n > 0){ const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - 1 - m) / 26; }
    return s;
  }
  /* 週シートの並び順。**年度の順（4月 → 翌3月）。**
     名前は月と週しか持っていないので、4月を先頭に置き替えて数える。
     週シートでない名前（退避したもの・ほかの用途のシート）は -1 を返す。 */
  const WEEK_NAME = /^([1-9]|1[0-2])月([1-5])週$/;
  function weekOrder(name){
    const m = String(name).match(WEEK_NAME);
    if(!m) return -1;
    return (((+m[1]) + 8) % 12) * 10 + (+m[2]);     /* 4月=0 … 3月=110 */
  }
  /* 新しい週シートを、**週の順に右へ**入れる位置。
     いちばん左（0）に入れ続けると、タブが 10月 → 9月 → … と逆順に並び、
     たんぽぽ担当は毎週いちばん右ではなく左端を探すことになる。
     いまある週シートのうち、自分より前の週の**いちばん右**の次に入れる。 */
  /* names ＝ いまのシート名の並び。**名前は1枚ずつ聞くと枚数ぶん往復する**ので、
     呼ぶ側が1回だけ集めて渡す */
  function weekIndex_(names, name){
    const mine = weekOrder(name);
    if(mine < 0) return 0;
    let after = -1, before = -1;
    for(let i = 0; i < names.length; i++){
      const o = weekOrder(names[i]);
      if(o < 0 || o === mine) continue;
      if(o < mine) after = i;                       /* 自分より前の週 */
      else if(before < 0) before = i;               /* 自分より後の週の、いちばん左 */
    }
    if(after >= 0) return after + 1;                /* その次へ */
    if(before >= 0) return before;                  /* いちばん前の週なら、その手前へ */
    return names.length;                            /* 週シートが1枚も無ければ末尾 */
  }

  /* 国語・算数の直下の担当者に、「教師わりあて」の**同じ場所**を見る式を置く。
     1マスずつ置くと、児童の数 × 10コマほどの往復になる（書き出しでいちばん遅かった所）。
     「同じ場所」は R[0]C[0] と書けばどのマスでも同じ式なので、1回で置ける。
     **置けたかは、全部書き終えてから tpCheckRefs_ が見る。** 途中で読むと、
     そこまでの書きぶんを全部反映し終えるまで待つことになる */
  const TP_REF = function(a){ return '=IF(LEFT(' + a + ',1)="交","た"&MID(' + a + ',2,999),' + a + '&"")'; };
  const tpAt_ = function(rc){ return colLetter_(rc[1]) + rc[0]; };
  function tpTeacherRefs_(nw, cells){
    if(!cells.length) return;
    try{ nw.getRangeList(cells.map(tpAt_)).setFormulaR1C1(TP_REF("'教師わりあて'!R[0]C[0]")); }
    catch(e){ Logger.log("担当者の式をまとめて置けなかった: " + ((e && e.message) || e)); }
  }
  /* 1マスだけ見て、違っていれば1マスずつ置き直す。
     速くするために、担当者の欄が壊れたシートを配らない */
  function tpCheckRefs_(nw, cells){
    if(!cells.length) return;
    const bare = function(s){ return String(s).replace(/['$\s]/g, ""); };
    const last = cells[cells.length - 1];
    try{
      if(bare(nw.getRange(last[0], last[1]).getFormula()) === bare(TP_REF("'教師わりあて'!" + tpAt_(last)))) return;
    }catch(e){ Logger.log("担当者の式を確かめられなかった: " + ((e && e.message) || e)); }
    for(const rc of cells)
      nw.getRange(rc[0], rc[1], 1, 1).setFormulas([[TP_REF("'教師わりあて'!" + tpAt_(rc))]]);
  }

  /* titles = {クラス: {"0": {p1:"国語", …}, …}}（0〜4 は月〜金）
     cols   = [{cls, group}] の並び。**児童ごとに1列。** */
  function exportWeek(year, mondayISO, titles, cols, slots, name, url, submitted){
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try{ return exportWeek_(year, mondayISO, titles, cols, slots, name, url, submitted); }
    finally{ lock.releaseLock(); }
  }
  function exportWeek_(year, mondayISO, titles, cols, slots, name, url, submitted){
    const t0 = Date.now();
    const {ss, cfg} = tpOpen(url);
    /* **提出の2枚はここで1回だけ読む。** ロックを持っているあいだ、ほかの保存は
       入らないので、最後の「出した印」までこの読みを使い回せる */
    const pre = {state: Sheets.readAllSoft('たんぽぽ状態').rows,
                 submit: Sheets.readAllSoft('たんぽぽ提出').rows};
    const current = tpSubmits(year, mondayISO, pre);
    if(submitted !== undefined){
      for(const c of Object.keys(titles || {})){
        if(!TimetableDomain.submissionUnchanged(current[c], submitted[c]))
          throw new Error(c + ' の提出状態が変わりました。週を読み直し、再提出を確認してください');
      }
    }
    const plan = tpColumns_(cols);
    if(!plan.length) throw new Error("交流級を1つも選んでいません");
    const list = plan.map(function(x){ return x.cls; });
    const sheetName = String(name || "").trim() || weekSheetName(mondayISO);
    if(sheetName === "教師わりあて")
      throw new Error("出力シート名に「教師わりあて」は使えません。週の名前を指定してください");
    const staff = String(cfg["たんぽぽ支援員"] || "").split(/[,、\s]+/)
      .map(function(x){ return x.trim(); }).filter(Boolean);

    const width = 1 + list.length + staff.length;
    const ids = (slots && slots.length === 6) ? slots : ["p1","p2","p3","p4","p5","p6"];
    /* 退避・新規作成の前に読む。出力先ごとの同座標を、数式ではなく表示文字で転記する。 */
    const assignment = ss.getSheetByName("教師わりあて");
    if(!assignment)
      throw new Error("出力先に「教師わりあて」シートがありません。週時間割と同じ配置で作成してください");
    const teachers = assignment.getRange(1, 1,
      Math.min(81, assignment.getMaxRows()), Math.min(width, assignment.getMaxColumns()))
      .getDisplayValues();

    /* 中身を組む。**先に全部の値を作ってから1回で書く。**
       1コマずつ書くと、26列×5日で百回以上の往復になる。 */
    const rows = [], refCells = [];
    rows.push([sheetName].concat(new Array(width - 1).fill("")));
    let wrote = 0, empty = 0;
    for(let d = 0; d < 5; d++){
      /* **日付として置く。** 字で置くと、シートの側で日付になったりならなかったり
         して、次に読むときに見つけられないことがある */
      rows.push([addDays_(mondayISO, d)].concat(list, staff));
      const lab = ["1", "", "2", "", "中休み", "3", "", "4", "", "給食", "昼休み",
                   "5", "", "6", ""];
      const body = lab.map(function(t){
        return [t].concat(new Array(width - 1).fill(""));
      });
      /* 授業名と、その直下の担当者を別々に入れる。担当者は出力後も手で編集できる。 */
      for(let i = 0; i < TP_TITLE_OFF.length; i++){
        const r = body[TP_TITLE_OFF[i] - 1];          /* body は +1 から始まる */
        const top = rows.length;                      /* この日の見出し行（シートの行番号） */
        const source = teachers[rows.length + TP_TITLE_OFF[i]] || [];
        for(let c = 1; c < width; c++){
          const text = source[c] || "";
          // setValues が「=」から始まる表示文字を数式として再評価しないようにする。
          body[TP_TITLE_OFF[i]][c] = text.charAt(0) === "=" ? "'" + text : text;
        }
        for(let c = 0; c < list.length; c++){
          const v = ((titles[list[c]] || {})[String(d)] || {})[ids[i]];
          const t = (v === undefined || v === null) ? "" : String(v);
          r[1 + c] = t;
          if(t) wrote++; else empty++;
          if(TP_REF_TITLES.some(function(w){ return t.indexOf(w) === 0; }))
            refCells.push([top + TP_TITLE_OFF[i] + 1, 2 + c]);
        }
      }
      for(const b of body) rows.push(b);
    }

    /* **同じ名前のシートがあれば、消さずに名前を変えて残す。**
       たんぽぽ担当が担当者・場所に書き足したものを、こちらが消さない。

       **全角・半角でも同じ名前とみなす。** 「９月４週」と「9月4週」は、
       シート側では同じ名前として扱われる（挿すと「もうある」と落ちる）のに、
       getSheetByName は字どおりしか比べない ── 見つけられずに挿して止まる。
       正規化して並べて探す */
    const sameName_ = n => String(n).normalize("NFKC") === String(sheetName).normalize("NFKC");
    const t1 = Date.now();
    const sheets = ss.getSheets(), names = sheets.map(function(sh){ return sh.getName(); });
    const oldAt = names.findIndex(sameName_);
    let backup = "";
    if(oldAt >= 0){
      backup = Sheets.stash(sheets[oldAt], "前の");
      if(backup) names[oldAt] = backup;
      else{ ss.deleteSheet(sheets[oldAt]); names.splice(oldAt, 1); }   /* 空のシートだけは消す。残す値が無い */
    }
    /* **週の順に右へ並べる。** いちばん左に入れ続けるとタブが逆順になる */
    const nw = ss.insertSheet(sheetName, weekIndex_(names, sheetName));
    Sheets.grow(nw, rows.length, width);     /* 26列を超えると落ちる。先に伸ばす */
    /* **値を入れる前に、B列から右を「書式なしテキスト」にする。**
       交流級の見出し 1-2 は、そのままだと 1月2日 として取り込まれる。
       画面には 1-2 と出るのに getValues() では Date が返る。
       A列は日付を入れるところなので、ここには掛けない。 */
    if(width > 1)
      nw.getRange(1, 2, nw.getMaxRows(), width - 1).setNumberFormat("@");
    nw.getRange(1, 1, rows.length, width).setValues(rows);
    /* **見出しのクラス名は「教師わりあて」への参照で置く。** 参照元には
       「3-3田中」のように名前まで書いてある。値で写すと児童名がこの画面を
       通り（個人情報）、参照元を直しても反映されない。参照なら出す先の
       中だけで結ばれる。参照元が空なら、いままでどおりのクラス名に戻す */
    for(let d = 0; d < 5 && width > 1; d++){
      const hr = 2 + d * TP_BUILD_ROWS, refs = [];
      const names = list.concat(staff);
      for(let c = 2; c <= width; c++){
        const a1 = "'教師わりあて'!" + colLetter_(c) + hr;
        /* クラス名・支援員名に " は入らない想定だが、入っていても式を壊さない */
        const alt = String(names[c - 2] || "").replace(/"/g, '""');
        refs.push('=IF(' + a1 + '="","' + alt + '",' + a1 + ')');
      }
      nw.getRange(hr, 2, 1, width - 1).setFormulas([refs]);
    }
    /* **国語・算数の直下の担当者は「教師わりあて」への参照で置く。**
       たんぽぽの中で受けるコマなので、頭の「交」は「た」に読み替える
       （「た:山田」はそのまま、「交:山田」は「た:山田」）。
       参照元を直せば出したシートにも出る。手で書き換えれば式は消える。
       **前方一致にする。** 「外国語」は国語に入れない。 */
    tpTeacherRefs_(nw, refCells);
    nw.setFrozenColumns(1);
    nw.setFrozenRows(1);

    /* ── 列の幅 ────────────────────────────────
       **児童の列は 50px（約13mm）。** 既定の 100px のままだと、
       10人ぶんで B4 の幅を超え、たんぽぽ担当が毎週手で詰めることになる。
       幅は「設定」シートの `たんぽぽ列幅` で動かせる（正本はシート）。

       A列だけは広いまま置く。ここには日付（11/16（月））と
       「中休み」「給食」「昼休み」が入り、50px では読めない。

       **B4 1枚に入る列の数**：B4 横は 364mm、余白を引いて約 350mm
       ＝ 約 1,323px。A列 92px を引いて 1,231px なので、50px なら
       **24列**まで（児童＋支援員の合計）。これを超える年は、
       `たんぽぽ列幅` を下げるか、B4 に収めるのをあきらめて縮小印刷にする。 */
    const colW = Math.max(20, Math.min(200, +cfg["たんぽぽ列幅"] || TP_COL_W));
    nw.setColumnWidth(1, TP_LABEL_W);
    if(width > 1) nw.setColumnWidths(2, width - 1, colW);
    const tops = [0, 1, 2, 3, 4].map(function(d){ return 2 + d * TP_BUILD_ROWS; });
    nw.getRangeList(tops.map(function(r){ return "A" + r; })).setNumberFormat("m/d（ddd）");

    /* **偶数組の列に地を敷く。** 奇数組は白のまま。
       たんぽぽ担当は組ごとに見るので、どこからどこまでが自分の組かが
       ひと目で要る。色だけに頼らないよう、組の境目には太い縦罫線も引く。 */
    const F = Sheets.TANPOPO_FILL;
    /* **地の色は全部のマスぶんを組んでから、1回で塗る。** 行ごと・列ごとに塗ると、
       授業名の30行 × 偶数組の列の数だけ往復する。null は地の色なし */
    const isEven = [false].concat(plan.map(function(x){ return x.group % 2 === 0; }),
                                  staff.map(function(){ return false; }));
    const bg = rows.map(function(){ return isEven.map(function(e){ return e ? F.evenBody : null; }); });

    /* 授業名の行は灰色。**たんぽぽの中で受けるコマだけ、条件付き書式で白に戻す。**
       白にするのは次のどちらか。
         ・すぐ下の担当者・場所が「た」で始まる（担当が自分で直したコマ）
         ・授業名そのものが 国語・算数・自立 で始まる（Sheets.TANPOPO_OWN）
       2つめは、担当者・場所を直す前でも自分の持ちコマが白く出るようにするため。
       **前方一致にする。** 「含むか」で見ると「外国語」が「国語」を含む。 */
    const rules = [], right = colLetter_(width);
    /* 授業名の30行の範囲は、1回でまとめて取る */
    const rngs = nw.getRangeList([].concat.apply([], tops.map(function(top){
      return TP_TITLE_OFF.map(function(off){ return "B" + (top + off) + ":" + right + (top + off); });
    }))).getRanges();
    for(let d = 0; d < 5; d++){
      const top = 2 + d * TP_BUILD_ROWS;
      for(let i = 0; i < TP_TITLE_OFF.length; i++){
        const r = top + TP_TITLE_OFF[i];
        const rng = rngs[d * TP_TITLE_OFF.length + i];
        for(let c = 1; c < width; c++) bg[r - 1][c] = isEven[c] ? F.evenImported : F.imported;
        const own = Sheets.TANPOPO_OWN.map(function(w){
          return 'LEFT(B' + r + ',' + w.length + ')="' + w + '"';
        }).join(",");
        rules.push(SpreadsheetApp.newConditionalFormatRule()
          .whenFormulaSatisfied('=OR(LEFT(B' + (r + 1) + ',1)="た",' + own + ')')
          .setBackground(F.own).setRanges([rng]).build());
      }
      for(const off of [5, 10, 11]) bg[top + off - 1].fill("#EFEFEF");
    }
    nw.getRange(1, 1, rows.length, width).setBackgrounds(bg);
    nw.getRangeList(tops.map(function(r){ return "A" + r + ":" + right + r; })).setFontWeight("bold");

    /* 組の境目に太い縦罫線。**色に頼らない手がかり。**
       支援員の列との境にも引く（別のまとまりなので） */
    const edges = [];
    for(let i = 1; i < plan.length; i++)
      if(plan[i].group !== plan[i - 1].group) edges.push(2 + i);
    if(staff.length) edges.push(2 + plan.length);
    if(edges.length)
      nw.getRangeList(edges.map(function(c){ const L = colLetter_(c); return L + "1:" + L + rows.length; }))
        .setBorder(null, true, null, null, null, null, "#5A6773",
                   SpreadsheetApp.BorderStyle.SOLID_THICK);

    nw.setConditionalFormatRules(rules);
    tpCheckRefs_(nw, refCells);
    SpreadsheetApp.flush();
    const t2 = Date.now();
    /* **シートはもう出来ている。** ここから先（提出の記録づけ・読み直し）が
       失敗しても、出したこと自体を失敗にはしない。「出せませんでした」と
       出るともう一度押されて、前のぶんの退けシートだけ増える。理由は返す。 */
    let recordWhy = "", submits = null;
    try{
      if(submitted !== undefined){
        const states = tpStates_(year, mondayISO, pre), put = [];
        const target = ss.getId();
        for(const c of Object.keys(titles || {})){
          if(!current[c]) continue;
          const state = states[c] || {}, exports = current[c].exports || {};
          exports[target] = current[c].at;
          state['出力記録'] = JSON.stringify(exports);
          put.push({cls: c, state: state});
        }
        putTpExports_(year, mondayISO, put);
        /* 書いたものを、そのまま返す中身にも載せる（読み直さない） */
        for(const x of put) if(!x.state.__row)
          pre.state.push(Object.assign({}, x.state, {'年度':year, '月曜':mondayISO, 'クラス':x.cls}));
        SpreadsheetApp.flush();
      }
      submits = tpSubmits(year, mondayISO, pre);
    }catch(e){
      recordWhy = String((e && e.message) || e);
      Logger.log("出力記録づけに失敗（シートは出来ている）: " + recordWhy);
    }
    /* **出来たシートへの直つながりも返す。** ファイル名とシート名だけだと、
       開いているファイルと別のところに出来ていても気づけない */
    const fileUrl = ss.getUrl();
    return {file: ss.getName(), fileUrl: fileUrl, sheet: sheetName,
            sheetUrl: fileUrl + "#gid=" + nw.getSheetId(), cols: list.length,
            staff: staff.length, rows: rows.length, backup: backup, colW: colW,
            wrote: wrote, empty: empty, days: 5, list: list,
            groups: plan.map(function(x){ return x.group; }),
            submits: submits, recordWhy: recordWhy,
            /* かかった時間の内わけ。「管理・システム」に出す（→ docs/spec.md 7節） */
            ms: {open: t1 - t0, build: t2 - t1, mark: Date.now() - t2}};
  }
  /* ── 新年度の設定 ────────────────────────────
     **4月に開いたとき、何を、どの順でやるかを1画面で出す。**

     checkYear は「足りないもの」を名指しするが、**順序を持たない**。
     年度初めにやることは順序が要る（前年度を消す前に複製する、
     クラスを直す前に基本時間割を入れても意味が無い）。ここは手順の側。

     人が決めたことだけを「新年度設定」シートに記録する（下の MARKS）。 */

  /* 記録できるもの。**機械が見て分かるものは入れない。**
       roster  学級編成の窓で「この形で決める」を押した。前年と同じ形でも押す
               （行があるだけでは、確かめて決めたのか、写しただけかが分からない）
       skip.*  「今年は使わない」「このままでよい」と人が決めた。
               **未設定のものは残りに数える。外せるのは、こう決めたときだけ**
       later.* 「後で入れる」。次の一手からは外すが、**残りには数えたまま**（忘れないため） */
  const MARKS = ["roster", "skip.tanpopo", "skip.base", "skip.events", "skip.variant", "later.base"];

  function ticks(year){
    const out = {};
    for(const r of Sheets.readAllSoft("新年度設定").rows){
      if(String(r["年度"]).trim() !== String(year)) continue;
      const k = String(r["項目"] || "").trim();
      if(k) out[k] = {on: !!r["済"], by: String(r["記録した人"] || ""),
                      at: String(r["記録した日時"] || ""), row: r.__row};
    }
    return out;
  }
  /* 1行書く。**ロックは呼ぶ側が取る** */
  function mark_(year, key, on){
    if(!Sheets.sheet("新年度設定")) Sheets.setup();     /* まだ無い学校でも書ける */
    const me = Gate.check().email;
    const when = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm");
    const had = ticks(year)[key];
    const obj = {"年度": +year, "項目": key, "済": !!on,
                 "記録した人": on ? me : "", "記録した日時": on ? when : ""};
    if(had) Sheets.setRow("新年度設定", had.row, obj);
    else Sheets.appendObjs("新年度設定", [obj]);
  }
  function tickYearSetup(year, key, on, today, arcRows){
    if(MARKS.indexOf(key) < 0) throw new Error("記録できない手順です（" + key + "）");
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      mark_(year, key, on);
      SpreadsheetApp.flush();
      return yearSetup(year, today, arcRows);
    }finally{ lock.releaseLock(); }
  }

  /* A週B週が、年間行事計画表の「週」欄と合っているか。
     **起点は毎年直すものではない**（1週ごとに入れ替わるので、何年前の
     起点でも交互になる）。直すのは行事表と1週ずれているときだけ。
     ずれたまま使うと、書いた週案・たんぽぽへ出したぶん・時数が全部ずれる。 */
  function variantFit(year){
    const anchor = String(readConfig()["A週の起点の月曜"] || "").trim();
    if(!anchor) return {level:"warn", detail:"起点が空", fix:"「新年度の準備」の「行事・A/B週」から入れる"};
    const a = new Date(anchor.slice(0,4), +anchor.slice(5,7) - 1, +anchor.slice(8,10));
    if(isNaN(a.getTime()))
      return {level:"warn", detail:"起点「" + anchor + "」が読めない", fix:"2026-09-07 の形で入れる"};
    let ev = null;
    try{ ev = readEvents(year); }catch(e){ ev = {events:{}}; }
    let same = 0, diff = 0, sample = "";
    for(const d in ev.events){
      const w = ev.events[d].w;
      if(w !== "A" && w !== "B") continue;
      const p = d.split("-");
      const day = new Date(+p[0], +p[1] - 1, +p[2]);
      const mine = variantAt_(anchor, day);
      if(mine === w) same++;
      else { diff++; if(!sample) sample = d + " は行事表が" + w + "週・こちらは" + mine + "週"; }
    }
    if(!same && !diff)
      return {level:"warn", anchor, detail:"行事表に「週」の欄が無いので、照合していない",
              fix:"行事表の「週」欄を入れると、ここで照合できる"};
    if(diff > same)
      return {level:"ng", anchor, detail:"行事表と食い違う（合 " + same + "・違 " + diff + "）。" + sample,
              fix:"「新年度の準備」の「行事・A/B週」から、起点の月曜を1週動かす"};
    if(diff)
      return {level:"warn", anchor, detail:same + " 日は合い、" + diff + " 日が違う。" + sample,
              fix:"行事表の側の書き間違いでないか見る"};
    return {level:"ok", anchor, detail:same + " 日ぶん、行事表と合っている（起点 " + anchor + "）", fix:""};
  }
  function mondayOf_(d){
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x.getTime();
  }

  /* 起点の月曜を書く。**月曜でない日は受け取らない。**
     火曜を入れられると、以後の週がすべて半週ずれる */
  function writeVariantOrigin(monday){
    const t = String(monday || "").trim();
    if(!/^\d{4}-\d{2}-\d{2}$/.test(t))
      throw new Error("日付は 2026-09-07 の形で入れてください");
    const d = new Date(+t.slice(0,4), +t.slice(5,7) - 1, +t.slice(8,10));
    if(isNaN(d.getTime())) throw new Error("読めない日付です（" + t + "）");
    if(d.getDay() !== 1) throw new Error("月曜を入れてください（" + t + " は月曜ではありません）");
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const {sh, at} = Sheets.head("設定");
      const last = sh.getLastRow();
      const v = last > 1 ? sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues() : [];
      for(let i = 0; i < v.length; i++){
        if(String(v[i][at["キー"]] || "").trim() === "A週の起点の月曜"){
          /* **書式なしテキストにしてから書く。** そのまま書くと日付に化ける */
          sh.getRange(i + 2, at["値"] + 1).setNumberFormat("@").setValue(t);
          SpreadsheetApp.flush();
          return {saved: t};
        }
      }
      Sheets.appendObjs("設定",
        [{"キー":"A週の起点の月曜", "値":t, "覚え書き":"この週がA週。あとは1週ごとに入れ替わる"}]);
      SpreadsheetApp.flush();
      return {saved: t};
    }finally{ lock.releaseLock(); }
  }

  /* 年間行事計画表を貼り替える。**見出しごと、丸ごと入れ替える。**
     行を足し引きすると、消したはずの行事が残る年が出る。
     出す先は「行事ファイルID」があればそちら、無ければ本体の取り込みシート。 */
  function writeEvents(rows){
    if(!Array.isArray(rows) || rows.length < 2)
      throw new Error("見出しと、少なくとも1行が要ります");
    const at = eventCols_(rows[0]);
    if(at.date === undefined)
      throw new Error("「日付」の列が見つかりません。見出しは "
                    + Sheets.EVENT_COLS.join("／") + " の4つです");
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const bk = eventBook_();
      const sh = bk.outside ? bk.ss.getSheetByName(Sheets.EVENTS) : Sheets.sheet(Sheets.EVENTS);
      if(!sh) throw new Error("「" + Sheets.EVENTS + "」シートがありません");

      /* **貼り替える前に、いまの中身を丸ごと残す。**
         丸ごと入れ替えるので、間違った表を貼られると前年度の行事が戻せない。
         年度初めにこれをやるのは、たいてい今年から入った人。
         「消えて戻らない」を、この画面のどこにも作らない。
         残すのは同じファイルの中の別シート。名前で日時が分かる。 */
      let kept = "";
      const had = sh.getLastRow();
      if(had > 1){
        const wideOld = sh.getLastColumn();
        const old = sh.getRange(1, 1, had, wideOld).getValues();
        const stamp = Utilities.formatDate(new Date(), TZ, "MMdd-HHmm");
        kept = Sheets.EVENTS + "（前の " + stamp + "）";
        let i = 2;
        while(bk.ss.getSheetByName(kept)){
          kept = Sheets.EVENTS + "（前の " + stamp + "-" + (i++) + "）";
        }
        const ks = bk.ss.insertSheet(kept);
        Sheets.grow(ks, had, wideOld);
        ks.getRange(1, 1, had, wideOld).setValues(old);
      }

      let wide = 0;
      for(const r of rows) wide = Math.max(wide, r.length);
      const grid = rows.map(function(r){
        const out = [];
        for(let i = 0; i < wide; i++) out.push(r[i] == null ? "" : String(r[i]));
        return out;
      });
      Sheets.grow(sh, grid.length, wide);
      if(sh.getLastRow()) sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).clearContent();
      /* **日付の列を書式なしテキストにしない。** 日付として置くほうが
         readEvents は素直に読める（evDate_ は Date も字も読む） */
      sh.getRange(1, 1, grid.length, wide).setValues(grid);
      SpreadsheetApp.flush();
      /* **どこへ書いたかを返す。** 行事ファイルIDを入れてある学校では、
         本体ではなく別のファイルへ入る。入れた先が違うと気づけない */
      /* **どこへ書いたか・前の中身をどこへ残したかを返す。**
         残した先を言わないと、戻したい人がどこを見ればよいか分からない */
      return {rows: grid.length - 1, sheet: sh.getName(),
              kept: kept, outside: bk.outside};
    }finally{ lock.releaseLock(); }
  }

  /* その年度の第1週の月曜（4/1 以降で初めの月曜）。画面の firstMonday と同じ決まり */
  function firstMonday_(y){
    const d = new Date(y, 3, 1);
    d.setDate(d.getDate() + ((8 - (d.getDay() || 7)) % 7));
    return d;
  }
  const mdw_ = d => (d.getMonth() + 1) + "/" + d.getDate() + "(" + DOW_[d.getDay()] + ")";

  /* 新年度の準備。**段（stages）と、段の中の項目（items）を返す。**

     項目の level
       ok    できている
       ng    残っている（人がやることがある）
       wait  まだ始められない。state に、いつ・何が済むと始められるかを書く
       later 後で入れると決めた。先へ進めるが、入れるまで残りに数える
       skip  人が「今年は使わない」「このままでよい」と決めた

     **残り（left）は ng と wait と later の数。** 前は「見て置く」を数えていなかったので、
     行事表もたんぽぽも空のまま「全部できています」と出ていた。

     **段どうしは止め合わない。** 新しい年度の編成は前の年度の行に触らない
     （writeRoster はその年度の行だけを入れ替える）ので、前年度の保管が
     済んでいなくても先へ進める。止めるのは、本当に前が要るものだけ
     （クラスが決まらないと、たんぽぽも週案シートも作れない）。

     today   画面の今日（yyyy-MM-dd）。無ければサーバの今日
     arcRows 前に数えた前年度の行数。渡せば数え直さない（全シートを読むので遅い） */
  function yearSetup(year, today, arcRows){
    const y = +year, prev = y - 1;
    const now = String(today || Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"));
    const ck = checkYear(y), tk = ticks(y), r = readRoster(y);
    const by = {};
    for(const x of ck.items) if(!by[x.what]) by[x.what] = x;
    const cls = Object.keys(r.classes).reduce(function(a, g){ return a.concat(r.classes[g]); }, []);
    const start = firstMonday_(y);
    const names = a => a.slice(0, 6).join("・") + (a.length > 6 ? " ほか" + (a.length - 6) + "組" : "");

    /* **使い始める前の年度（off）は、済んだ扱い。** もう走っている年度に「未了」と
       出しても、やることは無いのに知らせだけが消えない。実際の状態は detail に残す。
       設定の行は、この行が出来る前に作ったファイルには無い。**無ければ 2027 と読む**
       （0 と読むと、2026年度の未了がいつまでも出る） */
    const sv = readConfig()["新年度の準備を出す年度から"];
    const since = String(sv === undefined || sv === null ? "" : sv).trim() === "" ? 2027 : (+sv || 0);
    const off = since > 0 && y < since;

    const items = [];
    /* skip ＝ 外すときのボタンの字。**外してよいものにだけ付ける** */
    const put = (key, stage, label, level, state, more) => {
      const o = Object.assign({key, stage, label, level, state,
                               detail:"", act:"", skip:"", by:"", at:""}, more || {});
      if(off && level !== "ok"){
        o.level = "ok"; o.state = "済んだ扱い"; o.skip = ""; o.canLater = false;
        o.detail = "シートでは：" + state + (o.detail ? "。" + o.detail : "");
        items.push(o);
        return o;
      }
      const t = tk["skip." + key];
      if(o.skip && level === "ng" && t && t.on){
        o.level = "skip"; o.by = t.by; o.at = t.at;
      }
      const l = tk["later." + key];
      if(o.canLater && o.level === "ng" && l && l.on){
        o.level = "later"; o.by = l.by; o.at = l.at;
      }
      items.push(o);
      return o;
    };

    /* 1 前年度の保管。**まだ使っている週があるうちは始めない**（消すと、その週に
       誰も書けなくなる）。4/1 が木曜なら、4/1・4/2 は前の年度の最後の週に入る */
    const done = archiveDone(prev);
    const early = now < ymd(start);
    const rows = done || early || off ? 0
               : (arcRows !== undefined && arcRows !== null) ? +arcRows : archiveCount(prev).rows;
    put("arc", "arc", prev + "年度の週案を保管する",
        done || off ? "ok" : early ? "wait" : rows ? "ng" : "ok",
        done ? "保管ずみ（" + done.at.slice(0, 10) + "）"
             : off ? "済んだ扱い"
             : early ? mdw_(start) + "から" : rows ? rows + "行が残っている" : "保管するものがない",
        {act:"arc", rows: rows,
         detail: early && !done ? "今週はまだ" + prev + "年度。先に次の段へ進んでよい" : ""});

    /* 2 クラス・専科 */
    const set = r.own && !!(tk.roster && tk.roster.on);
    const w1 = r.week1 ? r.week1.split("-") : null;
    put("roster", "form", "クラス・専科・第1週の月曜", set ? "ok" : "ng",
        !set ? (r.own ? "まだ確かめていない" : y + "年度はまだ決めていない")
             : cls.length + "組・専科" + r.specials.length
               + (w1 ? "・第1週 " + (+w1[1]) + "/" + (+w1[2]) : ""),
        {act:"roster", detail: set ? "" : "窓を開いて、違う所だけ直して決める"});
    const tpN = Object.keys(r.tanpopo).reduce(function(a, g){ return a + r.tanpopo[g].length; }, 0);
    const tp = put("tanpopo", "form", "たんぽぽの交流級",
        tpN ? "ok" : set ? "ng" : "wait",
        tpN ? tpN + "人" : set ? "まだ1人も入っていない" : "クラスを決めると入れられる",
        {act:"tanpopo", skip:"今年は使わない"});
    const tg = tpTargets().filter(function(x){ return x.def; })[0];
    if(tp.level !== "skip")
      put("target", "form", "たんぽぽ時間割の出す先", tg ? "ok" : "ng",
          tg ? tg.name : "まだ無い",
          {act:"target", detail: tg ? "" : "たんぽぽ時間割のファイルのURLを貼る"});

    /* 3 基本時間割 */
    const bwarn = [], base = readBase(y, bwarn);
    const has = (c, v) => !!(base[c] && base[c][v] && Object.keys(base[c][v]).length);
    const noA = cls.filter(function(c){ return !has(c, "A"); });
    const noB = cls.filter(function(c){ return has(c, "A") && !has(c, "B"); });
    put("base", "base", "基本時間割（A週・B週）",
        !cls.length ? "wait" : bwarn.length || noA.length || noB.length ? "ng" : "ok",
        !cls.length ? "クラスを決めると入れられる"
          : bwarn.length ? "読めない行が" + bwarn.length + "行"
          : noA.length ? "空のクラスが" + noA.length + "組"
          : noB.length ? "B週が空のクラスが" + noB.length + "組" : cls.length + "組ぶん",
        {act:"base",
         detail: bwarn.length ? bwarn.slice(0, 2).join(" ／ ") : names(noA.length ? noA : noB),
         skip: !bwarn.length && !noA.length && noB.length ? "B週は空のまま使う" : "",
         /* 時間割が固まる前に4月を始める年がある。**読めない行は後回しにさせない** */
         canLater: !bwarn.length});

    /* 4 行事・A週B週。**3月になるまで始めない。** この2つは年度で分かれておらず、
       12月に次の年度の行事表へ貼り替えると、今年度の残りの行事が画面から消え、
       起点を動かすと今年度の残りのA週とB週が入れ替わる */
    const shared = now < y + "-03-01";
    const sharedWhy = "今年度と同じ所を使うので、先に変えると今年度の表示が変わる";
    let ev = null;
    try{ ev = readEvents(y); }catch(e){ ev = {events:{}, rows:0, warn:[String(e && e.message)]}; }
    const evi = put("events", "events", "年間行事計画表",
        ev.rows && !ev.warn.length ? "ok" : shared ? "wait" : "ng",
        shared && !(ev.rows && !ev.warn.length) ? "3/1から"
          : ev.warn.length ? "読めない行がある（読めたのは" + ev.rows + "日）"
                       : ev.rows ? ev.rows + "日ぶん" : y + "年度はまだ入っていない",
        {act:"events", detail: shared ? sharedWhy : ev.warn.slice(0, 2).join(" ／ "),
         skip: ev.rows ? "このままでよい" : "今年は使わない"});
    const vf = variantFit(y);
    const ab = vf.anchor ? mdw_(start) + "の週は" + variantAt_(vf.anchor, start) + "週" : "起点がまだ無い";
    /* 行事表がまだなら、照合する相手がいない。**入れるか、使わないと決めてから** */
    const later = evi.level === "ng" && !ev.rows;
    put("variant", "events", "A週・B週", vf.level === "ok" ? "ok" : shared || later ? "wait" : "ng",
        vf.level === "ok" ? ab + "・行事表と合う"
          : shared ? "3/1から"
          : later ? "行事表が決まると確かめられる"
          : vf.level === "ng" ? "行事表とずれている" : ab,
        {act:"ab", detail: vf.level === "ok" ? "" : shared ? sharedWhy : later ? "" : vf.detail,
         skip: vf.level === "warn" && vf.anchor ? "これで合っている" : ""});

    /* 5 確かめる */
    const have = Sheets.planNames();
    const miss = [Sheets.planName("school", "")]
      .concat(Object.keys(r.classes).map(function(g){ return Sheets.planName("grade", g); }))
      .concat(cls.map(function(c){ return Sheets.planName("home", c); }))
      .filter(function(n){ return have.indexOf(n) < 0; });
    put("plan", "open", "クラスごとの週案シート", !set ? "wait" : miss.length ? "ng" : "ok",
        !set ? "クラスを決めると作れる" : miss.length ? miss.length + "枚がまだ無い" : "そろっている",
        {act:"plan"});

    const stages = [["arc", "前年度の保管"], ["form", "クラス・専科"], ["base", "基本時間割"],
                    ["events", "行事・A/B週"], ["open", "確かめる"]].map(function(a){
      const mine = items.filter(function(x){ return x.stage === a[0]; });
      const ng = mine.filter(function(x){ return x.level === "ng"; }).length;
      const wt = mine.filter(function(x){ return x.level === "wait"; }).length;
      const lt = mine.filter(function(x){ return x.level === "later"; }).length;
      return {key:a[0], label:a[1], left: ng + wt + lt,
              state: lt && !ng && !wt ? "後で入れる" : ng + wt ? (a[0] === "arc" && wt ? mdw_(start) + "から" : "残り " + (ng + wt + lt)) : "済み"};
    });
    const left = items.filter(function(x){ return x.level !== "ok" && x.level !== "skip"; }).length;
    const next = items.filter(function(x){ return x.level === "ng"; })[0] || null;
    return {year: y, prev: prev, stages: stages, items: items, left: left, done: left === 0,
            off: off, from: since, start: ymd(start),
            next: next ? next.key : "", file: Sheets.bookName()};
  }
  /* その日が A週か B週か。**画面と同じ数え方**（起点から1週ごとに入れ替わる） */
  function variantAt_(anchor, d){
    const a = new Date(+anchor.slice(0,4), +anchor.slice(5,7) - 1, +anchor.slice(8,10));
    const n = Math.round((mondayOf_(d) - mondayOf_(a)) / (7 * 86400000));
    return (((n % 2) + 2) % 2) === 0 ? "A" : "B";
  }

  /* 旧・週案（1枚に全クラス）を、クラスごとのシートへ移す。
     **何度走らせても同じ。** すでに移してあるコマは上書きするだけ。
     旧シートは消さない（移し損ねたときに元を見られるように）。 */
  function migratePlan(){
    const src = Sheets.sheet("週案");
    if(!src) return {moved:0, sheets:0, note:"旧・週案シートは無い"};
    const rows = Sheets.readAll("週案").rows;
    const rank = slotRank(), byName = {}, seen = {};
    for(const r of rows){
      const layer = String(r["層"] || "").trim();
      const target = Sheets.asClass(r["対象"]);
      if(!layer) continue;
      const date = ymd(r["日付"]);
      if(!date || String(date) === "NaN-aN-aN") continue;
      const name = Sheets.planName(layer, target);
      const key = [String(r["年度"]), date, String(r["時程"]), layer, target].join("\t");
      if(seen[key]) continue;            /* 同じコマが何度も積まれている（旧版の不具合） */
      seen[key] = true;
      (byName[name] || (byName[name] = [])).push({
        "年度":r["年度"], "日付":date,
        "曜日":DOW_[new Date(date + "T00:00:00").getDay()],
        "時程":r["時程"], "題名":r["題名"], "詳細":r["詳細"],
        "教科コード":r["教科コード"], "層":layer, "対象":target,
        "担当":r["担当"], "更新者":r["更新者"], "更新時刻":r["更新時刻"]
      });
    }
    let moved = 0, sheets = 0;
    for(const name in byName){
      const add = byName[name];
      const cur = Sheets.readPlan(name, ymd);
      const index = {};
      cur.forEach((r, i) => {
        index[[String(r["年度"]), r["日付"], String(r["時程"]),
               String(r["層"]), Sheets.asClass(r["対象"])].join("\t")] = i;
      });
      for(const o of add){
        const k = [String(o["年度"]), o["日付"], String(o["時程"]),
                   String(o["層"]), o["対象"]].join("\t");
        if(index[k] !== undefined) cur[index[k]] = o;
        else { index[k] = cur.length; cur.push(o); }
        moved++;
      }
      cur.sort(function(x, y){
        if(String(x["年度"]) !== String(y["年度"]))
          return String(x["年度"]) < String(y["年度"]) ? -1 : 1;
        if(x["日付"] !== y["日付"]) return x["日付"] < y["日付"] ? -1 : 1;
        const rx = rank[String(x["時程"])], ry = rank[String(y["時程"])];
        return (rx === undefined ? 99 : rx) - (ry === undefined ? 99 : ry);
      });
      Sheets.writePlan(name, cur);
      sheets++;
    }
    SpreadsheetApp.flush();
    return {moved, sheets};
  }

  /* 学級編成。**その年度の行だけ入れ替える。** 前の年度の行には触らない。 */
  function writeRoster(year, classes, specials, week1, tanpopo, confirm){
    /* **空の編成では上書きしない。** 一度でも空で書くと、その年度の
       クラスの行が全部消える。画面の不具合や通信の途中切れで空が届いても、
       シートの側で止める。消したいときは、シートを人が直す。 */
    let n = 0;
    for(const g in (classes || {})) n += (classes[g] || []).length;
    if(!n) throw new Error("学級編成が空です。シートのクラス行は消しません");

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      const tp = tpNormObj_(tanpopo);
      /* **人の手で入れた欄を消さない。** 画面が持っていないのは
         担任メールと専科のメールだけなので、いまの行から引き継ぐ。
         引き継がないと、学級編成を1回直すたびに連絡先が全部消える。 */
      const mailOf = keep_("クラス", year, r => Sheets.asClass(r["クラス"]), r => String(r["担任メール"] || ""));
      const spMail = keep_("専科", year, r => String(r["教科コード"] || "").trim(), r => String(r["メール"] || ""));
      /* 表示名も人の手の欄。**画面はもう持っていない**（教科コードから名前を作る）ので、
         画面から来た値で上書きせず、いまの行の字をそのまま残す */
      const spName = keep_("専科", year, r => String(r["教科コード"] || "").trim(), r => String(r["表示名"] || ""));
      const clsRows = [];
      for(const g of Object.keys(classes || {}).sort())
        for(const c of classes[g]) clsRows.push({
          "年度":year, "学年":g, "クラス":c, "担任メール": mailOf[c] || "",
          "たんぽぽ交流級": tp[c] ? tp[c] : ""
        });
      replaceYear_("クラス", year, clsRows);
      /* **担当学年を書き戻す。** 落とすと、学級編成をいじるたびに
         シートの「担当学年」が空になり、専科の基本時間割が全学年に広がる */
      /* **教科も書き戻す。** 落とすと、学級編成を1回直すたびに
         「図工3・4・5・6年」の枠が教科を見失い（身元の zuko_2 が教科として読まれ）、
         その枠には基本時間割のコマが1つも出なくなる */
      /* **見出しの無い古いシートにも、先に列を足す。** 教科列が無いまま
         書くと、教科を替えた枠は読み戻しで身元の教科に戻ってしまう */
      Sheets.ensureCols("専科");
      replaceYear_("専科", year, (specials || []).map(s =>
        ({"年度":year, "教科コード":s.code,
          "表示名": String(s.label || spName[s.code] || ""),
          "メール": spMail[s.code] || "",
          "担当学年": (s.grades || []).join(","),
          "教科": String(s.subject || s.code)})));
      if(week1) replaceYear_("年設定", year, [{"年度":year, "第1週の月曜":week1}]);
      /* 学級編成の窓で決めた。**たんぽぽの組分けからの保存では記録しない**
         （クラスを確かめていない人が、決めたことになってしまう） */
      if(confirm) mark_(year, "roster", true);
      SpreadsheetApp.flush();
      return readRoster(year);
    } finally {
      lock.releaseLock();
    }
  }
  /* 前は「クラス名の並び」で来ていた。人数の形に直す */
  /* 画面から来た「組ごとの並び」を、クラスごとの欄の字に直す。
     {"1":["1-3","3-2"], "2":["3-2"]} → {"1-3":"1", "3-2":"1,2"}
     古い形（並びだけ・人数だけ）も受ける。**書き直させない。** */
  function tpNormObj_(v){
    const per = {};                     /* クラス → 組番号の並び */
    const put = (g, c) => {
      const k = Sheets.asClass(c);
      if(k) (per[k] || (per[k] = [])).push(+g || 1);
    };
    if(Array.isArray(v)){ for(const c of v) put(1, c); }
    else if(v && typeof v === "object"){
      for(const k in v){
        const val = v[k];
        if(Array.isArray(val)){ for(const c of val) put(k, c); }      /* いまの形 */
        else { const n = +val || 0;                                   /* 人数だった形 */
               for(let i = 0; i < Math.min(9, n); i++) put(1, k); }
      }
    }
    const out = {};
    for(const c in per) out[c] = per[c].sort(function(a, b){ return a - b; }).join(",");
    return out;
  }

  /* いまその年度で使っている行から、画面が持たない欄を拾っておく。
     年度の行が無ければ既定（年度が空）の行から拾う。 */
  function keep_(name, year, keyOf_, valOf_){
    const out = {};
    for(const r of pickYear_(name, year)){
      const k = keyOf_(r), v = valOf_(r);
      if(k && v) out[k] = v;
    }
    return out;
  }
  function replaceYear_(name, year, objs){
    for(const r of Sheets.readAll(name).rows)
      if(String(r["年度"]).trim() === String(year)) Sheets.blankRow(name, r.__row);
    /* **見出しの位置で書く。** SPEC の並びで位置書きすると、
       学校が足した列や重なった見出しのあるシートで値が別の列に入り、
       読み戻しで見つからなくなる（専科の「教科」が読めず身元の教科に
       戻ったことがある） */
    Sheets.appendObjs(name, objs);
  }

  /* 1クラス・1週種ぶんを書く（**前の版の画面の口**）。
     年度はじめの版だけを入れ替える。**途中から使う版には触らない** ──
     版を知らない画面が保存しただけで、改めた時間割が消えないように */
  function writeBase(year, cls, variant, bank){
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try{
      Sheets.ensureCols("基本時間割");
      const c = Sheets.asClass(cls);
      const before = baseSnap_(year, c);
      for(const r of Sheets.readAll("基本時間割").rows)
        if(String(r["年度"]) === String(year) && Sheets.asClass(r["クラス"]) === c
        && String(r["週"]) === String(variant) && baseFromOf_(r["適用開始"]) === "")
          Sheets.blankRow("基本時間割", r.__row);
      Sheets.appendObjs("基本時間割", baseRows_(year, cls, variant, "", bank));
      SpreadsheetApp.flush();
      markTpBase_(year, c, before, baseSnap_(year, c));
      return true;
    } finally {
      lock.releaseLock();
    }
  }
  /* 1つの版の1週種ぶんを、シートの行にする */
  function baseRows_(year, cls, variant, from, bank){
    const adds = [];
    for(const k in (bank || {})){
      const p = k.split("|");
      /* **曜日は「月」で書く。** 人が直接書き足す場所なので、
         0〜4 で書くと、隣の行にならって書いた行が読めなくなる */
      /* **行は見出し名の対応で渡す**（appendObjs が位置へ落とす）。
         位置書きだと列の並びがずれたシートで別の列に入る */
      adds.push({
        "年度":year, "クラス":cls, "週":variant,
        "曜日":(DOW_JP[+p[0]] || p[0]), "時程":p[1],
        "教科コード":bank[k].subject || "", "表示名":bank[k].title || "",
        "適用開始":from || ""
      });
    }
    return adds;
  }
  /* そのクラスのいまの基本時間割（年度はじめの版＋途中からの版） */
  function baseSnap_(year, cls){
    const all = readBaseAll_(year);
    return {base: all.base[cls] || {}, from: all.from[cls] || []};
  }

  /* 基本時間割を**クラスごとに丸ごと**入れ替える（固定時間割の取り込み・画面の保存）。
     1クラスずつ40回に分けて送ると、途中で切れたときに半分だけ入った表が残る。
     table = {クラス: {A:{"曜日|時程":{title,subject}}, B:{…},
                       from:[{from:"2026-09-14", A:{…}, B:{…}}, …]}}
     **from を送ってきた画面だけ**、途中からの版まで入れ替える。
     送ってこない画面（前の版）は、年度はじめの版だけを入れ替える。

     **提出ずみの週で、たんぽぽへ渡る字が変わったら「未」に戻す。**
     基本時間割は担任が書いていないコマにそのまま出るので、ここを直すと
     提出ずみ・書き出しずみの週の中身も変わる。黙って「済」のままにしない */
  function writeBaseAll(year, table){
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try{
      Sheets.ensureCols("基本時間割");
      const target = {}, full = {};
      /* **前と後は1回ずつ読む。** クラスごとに読むと、20クラスの取り込みで
         基本時間割シートを40回読むことになる */
      const was = readBaseAll_(year);
      for(const cls in (table || {})){
        const c = Sheets.asClass(cls);
        target[c] = true;
        full[c] = Array.isArray((table[cls] || {}).from);
      }
      for(const r of Sheets.readAll("基本時間割").rows){
        const c = Sheets.asClass(r["クラス"]);
        if(String(r["年度"]) === String(year) && target[c]
           && (full[c] || baseFromOf_(r["適用開始"]) === ""))
          Sheets.blankRow("基本時間割", r.__row);
      }
      const adds = [];
      for(const cls in (table || {})){
        const t = table[cls] || {};
        for(const v of ["A", "B"]) adds.push.apply(adds, baseRows_(year, cls, v, "", t[v]));
        if(!Array.isArray(t.from)) continue;
        for(const ver of t.from){
          const from = baseFromOf_(ver && ver.from);
          if(!from) continue;             /* 読めない日付の版は入れない */
          for(const v of ["A", "B"]) adds.push.apply(adds, baseRows_(year, cls, v, from, ver[v]));
        }
      }
      Sheets.appendObjs("基本時間割", adds);
      SpreadsheetApp.flush();
      const now = readBaseAll_(year), marked = {}, ctx = {};
      const snap = (all, c) => ({base: all.base[c] || {}, from: all.from[c] || []});
      for(const c in target){
        const m = markTpBase_(year, c, snap(was, c), snap(now, c), ctx);
        if(m.length) marked[c] = m;
      }
      return {classes:Object.keys(table || {}).length, rows:adds.length, marked:marked};
    } finally {
      lock.releaseLock();
    }
  }
  /* 基本時間割を直したクラスの、**提出ずみの週**を見て、たんぽぽへ渡る
     月〜金×授業6コマの字が変わった週を「変更あり」にする。
     担任が上から書いたコマで隠れていても、そこまでは見ずに覆す側へ倒す
     （コマの保存の markTpChanges_ と同じ）。返すのは覆した週の月曜 */
  /* ctx はクラスをまたいで読んだものを使い回す入れ物（読むのは1回ずつ） */
  function markTpBase_(year, cls, before, after, ctx){
    ctx = ctx || {};
    const pre = ctx.pre || (ctx.pre = {state: Sheets.readAllSoft('たんぽぽ状態').rows,
                                       submit: Sheets.readAllSoft('たんぽぽ提出').rows});
    const mons = {};
    for(const r of pre.submit)
      if(String(r["年度"]).trim() === String(year) && Sheets.asClass(r["クラス"]) === cls)
        mons[ymd(r["月曜"])] = true;
    if(!Object.keys(mons).length) return [];
    if(ctx.anchor === undefined) ctx.anchor = String(readConfig()["A週の起点の月曜"] || "").trim();
    if(!ctx.lessons) ctx.lessons = readSlots().filter(s => s.kind === "lesson").slice(0, 6).map(s => s.id);
    const anchor = ctx.anchor, lessons = ctx.lessons;
    const txt = e => e ? String(e.title || "") + "\t" + String(e.subject || "") : "";
    const out = [];
    for(const mon of Object.keys(mons).sort()){
      const v = variantForDate_(mon, anchor);
      const a = baseSetAt_(before.base, before.from, mon)[v] || {};
      const b = baseSetAt_(after.base, after.from, mon)[v] || {};
      let diff = false;
      for(let d = 0; d < 5 && !diff; d++)
        for(const sl of lessons) if(txt(a[d + "|" + sl]) !== txt(b[d + "|" + sl])){ diff = true; break; }
      if(!diff) continue;
      if(!tpSubmits(year, mon, pre)[cls]) continue;
      const state = tpStates_(year, mon, pre)[cls] || {};
      state['変更あり'] = '1';
      putTpState_(year, mon, cls, state);
      out.push(mon);
    }
    return out;
  }

  /* 貼り付けたシートを、そのままの形で渡す。読み方は画面側（src/js/fixed.js）。
     **読み方を1か所にしておく。**シート用と貼り付け用で読み方が分かれると、
     片方だけ直したときに結果が食い違う。 */
  function readPaste(){
    return Sheets.readGrid(Sheets.PASTE);
  }

  /* ── 時数集計シート ────────────────────────────
     **画面が数えたものを、そのまま置くだけ。**

     *ここで数えない理由*：どのコマが何の授業になるかは、層の重ね（最後に書いた
     ものが勝つ）・休み・校外行事・特別校時・合同体育の元教科・時数に数えるか、を
     すべて見てはじめて決まる。この決まりは src/js/compose.js の1か所にあり、
     GAS には無い。ここで数え直すと**2つ目の実装**ができ、必ずずれる。
     ずれた結果は「画面の時数とシートの時数が違う」── 公簿に書く数が2つある状態。

     *列が年度で変わる*：教科は「教科」シートが正本で、学校が足したり削ったりする。
     だから見出しも中身と一緒に書く（SPEC の決め打ちにしない）。

     *まるごと入れ替える*：一部だけ直すと、消した教科の列や、無くなったクラスの行が
     残る。押すたびに、その年度ぶんを作り直す。 */
  const TALLY_NAME = "時数集計";

  function tallySheet_(){
    const ss = Sheets.book();
    return ss.getSheetByName(TALLY_NAME) || ss.insertSheet(TALLY_NAME);
  }

  /* head = 見出しの行（配列）、rows = 中身の行（配列の配列）。
     **その年度の行だけを入れ替える**（前の年度の集計は残す）。 */
  function writeTally(year, head, rows){
    if(!Array.isArray(head) || !head.length) throw new Error("見出しがありません");
    if(!Array.isArray(rows)) throw new Error("中身がありません");
    const y = String(year);
    const sh = tallySheet_();
    const old = sh.getDataRange().getValues();
    /* いまある行のうち、**ほかの年度のぶんだけ**を残す（1列目が年度） */
    const keep = [];
    for(let i = 1; i < old.length; i++){
      if(String(old[i][0]).trim() && String(old[i][0]).trim() !== y) keep.push(old[i]);
    }
    const body = keep.concat(rows.map(function(r){ return r.map(function(v){ return v; }); }));
    const cols = Math.max(head.length, body.reduce(function(a, r){
      return Math.max(a, r.length); }, 0));
    const rect = [head].concat(body).map(function(r){
      const x = r.slice();
      while(x.length < cols) x.push("");
      return x;
    });
    sh.clear();
    /* **数式として走らせない。** 教科の1文字や「=」で始まる字が来ても、
       ウェブアプリは設置者として動くので、走らせると設置者の権限で引いてしまう */
    sh.getRange(1, 1, rect.length, cols).setNumberFormat("@").setValues(rect);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, cols).setFontWeight("bold");
    return {name: TALLY_NAME, rows: rows.length, kept: keep.length};
  }

  /* その年度ぶんを読む。{head, rows}。無ければ空 */
  function readTally(year){
    const ss = Sheets.book();
    const sh = ss.getSheetByName(TALLY_NAME);
    if(!sh) return {head: [], rows: []};
    const v = sh.getDataRange().getValues();
    if(!v.length) return {head: [], rows: []};
    const y = String(year), out = [];
    for(let i = 1; i < v.length; i++)
      if(String(v[i][0]).trim() === y) out.push(v[i].map(function(x){ return String(x); }));
    return {head: v[0].map(function(x){ return String(x); }), rows: out};
  }

  /* ChatへURLを貼って共有できる週案。権限は作成者のDrive設定のままにし、
     リンク公開へ勝手に変えない。 */
  function exportPlanSheet(name, sheets){
    if(!Array.isArray(sheets) || !sheets.length) throw new Error("出す週がありません");
    const book = SpreadsheetApp.create(String(name || "週案"));
    sheets.forEach((part, i) => {
      const sh = i ? book.insertSheet() : book.getSheets()[0];
      sh.setName(String(part.name || (i + 1)).slice(0, 99));
      const values = part.values || [];
      if(values.length){
        const cols = Math.max.apply(null, values.map(r => r.length));
        const rect = values.map(r => { const x = r.slice(); while(x.length < cols) x.push(""); return x; });
        /* **週案の字を数式として走らせない。** 先に text にしてから値を置く */
        sh.getRange(1, 1, rect.length, cols).setNumberFormat("@")
          .setValues(rect).setWrap(true).setVerticalAlignment("middle");
        sh.setFrozenRows(1); sh.setFrozenColumns(1);
      }
    });
    return {name:book.getName(), url:book.getUrl()};
  }

  /* 連絡帳の画像を1枚だけ入れた Slide。新規プレゼンのページ寸法は
     Apps Script から変えられないので、画像はA4よこのまま、
     ページの中に収まる大きさで中央へ置く（はみ出して伸ばさない）。 */
  function exportSlide(name, png){
    const m = /^data:image\/png;base64,(.+)$/.exec(String(png || ""));
    if(!m) throw new Error("画像がありません");
    const blob = Utilities.newBlob(Utilities.base64Decode(m[1]), "image/png",
                                   String(name || "連絡帳") + ".png");
    const pres = SlidesApp.create(String(name || "連絡帳"));
    const W = pres.getPageWidth(), H = pres.getPageHeight();
    const k = Math.min(W / 1414, H / 1000);   /* 紙はA4よこ（1414:1000）で焼いてある */
    const w = 1414 * k, h = 1000 * k;
    pres.getSlides()[0].insertImage(blob, (W - w) / 2, (H - h) / 2, w, h);
    return {name:pres.getName(), url:pres.getUrl()};
  }

  function addDays_(isoStr, n){
    const p = String(isoStr).split("-");
    return new Date(+p[0], +p[1] - 1, +p[2] + n);
  }

  return {readWeek, readWeeks, readBase, readBaseFrom, readRoster, readConfig, readSlots, readSubjects, writeSubjects,
          readTerms, readUnits, unitManager, writeTerms, writeUnit, clearUnitStart,
          deleteUnit, unitCandidates,
          writeCells, writeRoster, writeBase, writeBaseAll, readPaste, exportPlanSheet, exportSlide,
          writeTally, readTally, TALLY_NAME,
          exportWeek, weekSheetName, weekOrder, migratePlan, checkYear, readEvents,
          ensureEventImportSheet, readEventImportSheet,
          archiveCount, archiveVerify, archivePurge, archivedAll, ymd,
          tpTargets, writeTargets, testTarget, tpSubmits, tpSubmit,
          yearSetup, tickYearSetup, writeVariantOrigin, writeEvents,
          /* 検査から呼ぶ。**画面からは呼ばない**（形を読むための道具） */
          __tpCls: tpCls, __tpColumns: tpColumns_};
})();

/* ── 画面から呼ぶ口。**すべて1行目で Gate.check()。** ───────── */

/* 立ち上がりの1回で、要るものを全部返す。
   **往復の回数がそのまま待ち時間になる。** 設定・時程・教科・その年度を
   別々に取りに行くと、入口が出るまでに3回待つことになる。 */
/* 立ち上がりで画面へ渡す設定。**「設定」シートを丸ごと渡さない。**
   あそこには関門の例外リスト・管理者メール・たんぽぽと行事のファイルIDがある。
   画面が要るのは版面と時数の当たりだけなので、その名前だけを写す。
   **ここに足し忘れると、その設定は黙って効かなくなる**（画面は空として読む）。 */
const BOOT_CONFIG = ["印刷用紙", "印刷余白mm", "印刷倍率",
                     "タイトル文字pt", "詳細文字pt",
                     "時数_貼る先", "時数_クラスの順", "時数_1日の行数", "時数_列のずれ",
                     "A週の起点の月曜", "場所を取る教科"];

function apiBoot(year){
  const me = Gate.check();
  return Sheets.withMemo(function(){
    const all = Store.readConfig(), pub = {};
    BOOT_CONFIG.forEach(function(k){ if(k in all) pub[k] = all[k]; });
    const out = {
      me:       me.email,
      isAdmin:  Gate.isAdmin(me.email),
      file:     Sheets.bookName(),        /* 管理画面に出す。どのファイルを開いているか */
      /* **退避ずみの年度。** これを渡さないと、退避した年度を開いた人に
         基本時間割だけの紙が出て、「週案が全部消えた」と言われる。 */
      archived: Store.archivedAll(),
      config:   pub,
      slots:    Store.readSlots(),
      subjects: Store.readSubjects()
    };
    if(year){
      const warn = [];
      out.year   = +year;
      out.roster = Store.readRoster(+year);
      out.base   = Store.readBase(+year, warn);
      out.baseFrom = Store.readBaseFrom(+year);
      /* **年間行事も一緒に返す。** 別に取りに行くと、その回数だけ待つ */
      try{ const ev = Store.readEvents(+year);
           out.events = ev.events; if(ev.warn) warn.push.apply(warn, ev.warn); }
      catch(e){ out.events = {}; warn.push(String(e && e.message)); }
      out.warn   = warn;
    }
    return out;
  });
}
/* 年度の検査。**4月に開けたとき、何が足りないかを1画面で言う。**
   直しはここでやらない。黙って直すと、直した中身が誰にも見えない。 */
function apiCheckYear(year){
  Gate.check();
  return Store.checkYear(year || new Date().getFullYear());
}
/* 年度の退避。**3つに分けてある。数える／照合する／消す。**
   1つのボタンにまとめない。まとめると、確かめずに消せてしまう。 */
function apiArchiveCount(year){
  const me = Gate.check().email;
  const r = Store.archiveCount(year);
  /* **複製できるのは、元のファイルを開ける人（管理者）だけ。**
     管理者には複製の画面のURLを、ほかの人には頼む相手を返す。
     シートのURLは、管理者でない人には渡さない */
  if(Gate.isAdmin(me)) r.copyUrl = "https://docs.google.com/spreadsheets/d/"
                                 + Sheets.book().getId() + "/copy";
  else r.keepers = Gate.keepers();
  /* 突き合わせは、このサイトを置いた人の権限で開く */
  const own = Gate.deployer();
  if(own && own !== me) r.owner = own;
  return r;
}
function apiArchiveVerify(year, url){
  Gate.check();
  return Store.archiveVerify(year, url);
}
function apiArchivePurge(year, url, typed){
  Gate.check();
  return Store.archivePurge(year, url, typed);
}
function apiReadYear(year){
  Gate.check();
  return Sheets.withMemo(function(){
    const warn = [];
    const base = Store.readBase(year, warn);
    const baseFrom = Store.readBaseFrom(year);
    let events = {};
    try{ const ev = Store.readEvents(year);
         events = ev.events; if(ev.warn) warn.push.apply(warn, ev.warn); }
    catch(e){ warn.push(String(e && e.message)); }
    return {roster: Store.readRoster(year), base, baseFrom, events, warn};
  });
}
function apiReadWeek(year, mondayISO, targets){
  Gate.check();
  return Sheets.withMemo(function(){ return Store.readWeek(year, mondayISO, targets); });
}
/* 週の配列を1呼び出しで読む。各シート1回だけ走査し、行を週ごとに振り分ける
   （時数集計・月の面のためのもの。週ごとの繰り返し呼び出しを止める） */
function apiReadWeeks(year, mondayISOs, targets){
  Gate.check();
  return Sheets.withMemo(function(){ return Store.readWeeks(year, mondayISOs, targets); });
}
/* 単元進捗。通常の週表示からは呼ばず、単元管理を開いた時だけ使う。
   コマへの印（週案の「単元」列）は apiWriteCells に乗るので、ここには無い。 */
function apiUnitManager(year, layer, target, subject, sp){
  Gate.check();
  return Store.unitManager(year || new Date().getFullYear(), layer, target, subject, sp);
}
function apiWriteUnit(year, input){
  Gate.check();
  return Store.writeUnit(year || new Date().getFullYear(), input);
}
function apiClearUnitStart(year, id, expectedUpdatedAt){
  Gate.check();
  return Store.clearUnitStart(year || new Date().getFullYear(), id, expectedUpdatedAt);
}
function apiDeleteUnit(year, id, expectedUpdatedAt){
  Gate.check();
  return Store.deleteUnit(year || new Date().getFullYear(), id, expectedUpdatedAt);
}
function apiWriteTerms(year, list, expectedVersion){
  Gate.check();
  return Store.writeTerms(year || new Date().getFullYear(), list, expectedVersion);
}
function apiUnitCandidates(year, cls, subject, fromDate, fromSlot, termEnd){
  Gate.check();
  return Store.unitCandidates(year || new Date().getFullYear(), cls, subject,
                              fromDate, fromSlot, termEnd);
}
function apiWriteCells(year, patches){
  Gate.check();
  return Store.writeCells(year, patches);
}
/* 週案シートを、いまの学級編成のぶんだけ先に作っておく。
   書くまで無いと、担任が「自分のシートが無い」と探すことになる。 */
function setupPlanSheets(year){
  Gate.check();
  const y = year || new Date().getFullYear();
  const r = Store.readRoster(y);
  const made = [];
  const want = [Sheets.planName("school", "")];
  for(const g in r.classes){
    want.push(Sheets.planName("grade", g));
    for(const c of r.classes[g]) want.push(Sheets.planName("home", c));
  }
  for(const n of want)
    if(!Sheets.sheet(n)){ Sheets.ensurePlan(n); made.push(n); }
  return {made};
}

/* 旧・週案（1枚に全クラス）から移す。エディタから1回だけ実行する。 */
function migratePlanSheets(){
  Gate.check();
  const r = Store.migratePlan();
  const msg = "移したコマ: " + r.moved + "／シート: " + r.sheets
            + (r.note ? "\n" + r.note : "")
            + "\n旧・週案シートはそのまま残してある。";
  try{ SpreadsheetApp.getUi().alert(msg); }catch(e){ Logger.log(msg); }
  return r;
}

function apiWriteRoster(year, classes, specials, week1, tanpopo, confirm){
  Gate.check();
  return Store.writeRoster(year, classes, specials, week1, tanpopo, !!confirm);
}
function apiWriteBase(year, cls, variant, bank){
  Gate.check();
  return Store.writeBase(year, cls, variant, bank);
}
function apiWriteBaseAll(year, table){
  Gate.check();
  return Store.writeBaseAll(year, table);
}
function apiReadPaste(){
  Gate.check();
  return Store.readPaste();
}
/* 行事計画を貼る連携シート。**無ければここで作って「設定」に紐づく。** */
function apiEnsureEventImportSheet(){
  Gate.check();
  return Store.ensureEventImportSheet();
}
/* 連携シートに貼られた行事計画を、セルの字のまま返す */
function apiReadEventImportSheet(){
  Gate.check();
  return Store.readEventImportSheet();
}
/* たんぽぽ時間割へ、**1週ぶんを1枚のシートとして出す**。シート名は「9月1週」。
   同じ名前のシートがあれば、消さずに名前を変えて残す。
   出す先の形をこちらが毎週作るので、「形をみる」「形を作りなおす」は要らない。 */
function apiExportWeek(year, mondayISO, titles, cols, slots, name, url, submitted){
  Gate.check();
  return Store.exportWeek(year, mondayISO, titles, cols, slots, name, url, submitted);
}
/* たんぽぽの出す先。**1本とはかぎらない。**
   行が1つも無いあいだは「設定」の たんぽぽファイルID を1本として返す。 */
/* たんぽぽへの提出。**担任が「今週ぶんは書き終えた」と言った印。**
   週ごとに立て直す（月曜が変われば、また未に戻る）。 */
function apiTpSubmit(year, mondayISO, cls, on){
  Gate.check();
  return Store.tpSubmit(year, mondayISO, cls, !!on);
}
function apiTpTargets(){
  Gate.check();
  return Store.tpTargets();
}
function apiWriteTpTargets(list){
  Gate.check();
  return Store.writeTargets(list);
}
function apiTestTpTarget(url){
  Gate.check();
  return Store.testTarget(url);
}
/* 新年度の準備。**段と、いまどこまで済んでいるか。** 読むだけなので、
   同じシートを1回で済ませる（窓を閉じるたびに読み直すため） */
function apiYearSetup(year, today, arcRows){
  Gate.check();
  return Sheets.withMemo(function(){ return Store.yearSetup(year, today, arcRows); });
}
function apiTickYearSetup(year, key, on, today, arcRows){
  Gate.check();
  return Store.tickYearSetup(year, key, on, today, arcRows);
}
/* 週案シートを作る。**これまではエディタからしか走らせられなかった。**
   新年度の手順の最後がエディタ頼みだと、そこで止まる。 */
function apiSetupPlanSheets(year){
  Gate.check();
  return setupPlanSheets(year);
}
/* A週の起点の月曜。**「設定」シートの1行だけを画面から直す。**
   ほかのキーは受け付けない（画面から設定を全部いじれるようにすると、
   関門の例外リストまで画面から書けることになる）。 */
function apiWriteVariantOrigin(monday){
  Gate.check();
  return Store.writeVariantOrigin(monday);
}
/* 年間行事計画表を貼り替える。**貼るのはシートではなく画面から。**
   シートのURLを教員に渡さないまま、年度初めの貼り替えが閉じる。 */
/* 教科の表し方（表示名・時数表の1文字・たんぽぽ表記）を直す */
function apiWriteSubjects(rows){
  Gate.check();
  return Store.writeSubjects(rows);
}

function apiWriteEvents(rows){
  Gate.check();
  return Store.writeEvents(rows);
}
/* 時数集計シートへ書く。**数えたのは画面のほう。**
   ここは置くだけなので、教職員なら誰でも押せる（いまの Excel への貼り付けと同じ役）。
   中身は derived なので、間違って押しても、もう一度押せば直る。 */
function apiWriteTally(year, head, rows){
  Gate.check();
  return Store.writeTally(year, head, rows);
}
function apiReadTally(year){
  Gate.check();
  return Store.readTally(year);
}

function apiExportPlanSheet(name, sheets){
  Gate.check();
  return Store.exportPlanSheet(name, sheets);
}
function apiExportSlide(name, png){
  Gate.check();
  return Store.exportSlide(name, png);
}
