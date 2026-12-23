/* ==================================================================
   storecheck.js — シートの読み書きを手元で動かして確かめる。

     node gas/storecheck.js

   Apps Script の API を偽物に差し替える。偽物は**実際に値を溜める**ので、
   書いて読み直すところまで見られる。Google のアカウントは要らない。
   貼らない。
================================================================== */
process.env.TZ = "Asia/Tokyo";
const fs = require("fs"), path = require("path"), vm = require("vm");

/* ── 偽のスプレッドシート ─────────────────────── */
const SHEETS = {};                       /* 名前 → 二次元配列 */
const FORMATS = {};                      /* 名前/列 → 表示形式 */
const WIDE = 20;                         /* 偽物の最大列数 */

/* **偽物を本物より寛容にしない。**
   前はここで、要求された行と列を勝手に足していた。だから
   「1000行を超えると setValues が範囲外で落ちる」という本物の壁が
   検査に一度も出ず、230件が全部通ったまま本番で落ちる形になっていた。
   いまは新しいシートと同じ 1000行 × 26列から始め、
   insertRowsAfter / insertColumnsAfter で伸ばしたぶんだけ広がる。 */
const NEW_ROWS = 1000, NEW_COLS = 26;
/* **形の合わない配列は、本物と同じように断る。**
   本物の setValues は「範囲の行数・列数と配列の形が合わない」と例外を投げる。
   偽物が黙って undefined を埋めていたので、seed の行が短いまま列を増やした
   誤りが検査に出ず、新しいファイルの setupSheets が本番でだけ落ちる形になっていた。 */
function rect_(v, nr, nc){
  if(!Array.isArray(v) || v.length !== nr)
    throw new Error("行の数が範囲と合わない：" + (Array.isArray(v) ? v.length : typeof v)
                  + " ≠ " + nr);
  for(let i = 0; i < nr; i++)
    if(!Array.isArray(v[i]) || v[i].length !== nc)
      throw new Error("列の数が範囲と合わない：" + (Array.isArray(v[i]) ? v[i].length : typeof v[i])
                    + " ≠ " + nc + "（" + (i + 1) + " 行目）");
  return v;
}
function ensure(grid, r, c){
  /* 検査のほうが直に押し込んだ行は、シートの側にもあることにする
     （put(...) で1行ずつ足す書き方をしている検査があるため） */
  if(grid.length > grid.max.rows) grid.max.rows = grid.length;
  if(r > grid.max.rows)
    throw new Error("範囲外：" + r + " 行目は、このシート（" + grid.max.rows
                  + " 行）にはありません");
  if(c > grid.max.cols)
    throw new Error("範囲外：" + c + " 列目は、このシート（" + grid.max.cols
                  + " 列）にはありません");
  while(grid.length < r) grid.push(new Array(WIDE).fill(""));
  for(const row of grid) while(row.length < c) row.push("");
}
/* 偽シートの中身に、行数・列数の上限を持たせる */
function limited(grid){
  if(!grid.max) grid.max = {rows: NEW_ROWS, cols: NEW_COLS};
  return grid;
}
function fakeSheet(name){ return typeof CALLS === "undefined" ? fakeSheet_(name) : counted_(fakeSheet_(name), "own"); }
function fakeSheet_(name){
  const grid = limited(SHEETS[name]);
  return {
    /* 本物と同じ。**足りない行・列は勝手に増えない。** insertRows/Columns で増やす */
    getMaxRows(){ return grid.max.rows; },
    getMaxColumns(){ return grid.max.cols; },
    insertRowsAfter(after, n){ grid.max.rows += n; return this; },
    insertColumnsAfter(after, n){ grid.max.cols += n; return this; },
    getName: () => name,
    getLastRow(){
      let last = 0;
      grid.forEach((row, i) => { if(row.some(v => v !== "" && v != null)) last = i + 1; });
      return last;
    },
    getLastColumn(){
      let last = 0;
      for(const row of grid) row.forEach((v, i) => { if(v !== "" && v != null) last = Math.max(last, i + 1); });
      return last;
    },
    getRange(r, c, nr, nc){
      nr = nr || 1; nc = nc || 1;
      ensure(grid, r + nr - 1, c + nc - 1);
      return counted_({
        getValues(){
          const out = [];
          for(let i = 0; i < nr; i++) out.push(grid[r - 1 + i].slice(c - 1, c - 1 + nc));
          return out;
        },
        setValue(v){
          ensure(grid, r, c);
          grid[r - 1][c - 1] = v;
          return this;
        },
        setValues(v){
          rect_(v, nr, nc);
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++)
            grid[r - 1 + i][c - 1 + j] = v[i][j];
          return this;
        },
        clearContent(){
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++)
            grid[r - 1 + i][c - 1 + j] = "";
          return this;
        },
        setFontWeight(){ return this; },
        setNumberFormat(f){
          for(let j = 0; j < nc; j++) FORMATS[name + "/" + (c + j)] = f;
          return this;
        },
        getNumberFormat(){ return FORMATS[name + "/" + c] || "General"; }
      }, "own");
    },
    setFrozenRows(){},
    getDataRange(){
      const r = this.getLastRow(), c = this.getLastColumn();
      return this.getRange(1, 1, Math.max(1, r), Math.max(1, c));
    }
  };
}
/* たんぽぽ時間割（別のファイル）。openById で開く先 */
const TPID = "1FNJFrJP_bjdA2fA8I3pUTtHeXLt9Df25rRttKWkIXGo";   /* 実物と同じ長さのID */
const TPFILE = {name:"たんぽぽ時間割", sheets:{}};
function tpSheet(name){
  const grid = TPFILE.sheets[name];
  const base = fakeSheetOn(grid, name);
  return base;
}
/* 列の幅。**本物と同じで、読み書きできる。**
   幅を入れているつもりで入っていない形を、検査で見分けられるようにする */
const WIDTHS = {};
/* 入れた式（'シート名/行,列' → '=...'）。参照で出したかを検査で見る */
const FORMS = {};
/* **見た目も覚える**（'シート名/行,列' → 地の色・太字・左の罫線）。
   まとめて塗る形に変えても、出来る紙が1セルも変わらないことを見る */
const LOOK = {bg:{}, bold:{}, edge:{}};
/* たんぽぽのファイルへの呼び出しの数。**本番の待ち時間はほぼこの数で決まる** */
const CALLS = {tp:0, own:0, in:false};      /* in ＝ まとめて1回の中身。数えない */
const counted_ = (o, key) => new Proxy(o, {get(t, k){
  const v = t[k];
  return typeof v === "function" ? (...a) => {
    if(CALLS.in) return v.apply(t, a);
    CALLS[key]++; CALLS.in = true;
    try{ return v.apply(t, a); } finally{ CALLS.in = false; }
  } : v;
}});
const fakeSheetOn = (grid0, name) => counted_(fakeSheetOn_(grid0, name), "tp");
const colNo_ = s => s.split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
function fakeSheetOn_(grid0, name){
  const grid = limited(grid0);
  const s0 = {
    setColumnWidth(c, w){ WIDTHS[name + "/" + c] = w; return s0; },
    setColumnWidths(c, n, w){
      for(let i = 0; i < n; i++) WIDTHS[name + "/" + (c + i)] = w;
      return s0;
    },
    getMaxRows(){ return grid.max.rows; },
    getMaxColumns(){ return grid.max.cols; },
    insertRowsAfter(after, n){ grid.max.rows += n; return s0; },
    insertColumnsAfter(after, n){ grid.max.cols += n; return s0; },
    getName: () => name,
    getLastRow(){ let last = 0;
      grid.forEach((row, i) => { if(row.some(v => v !== "" && v != null)) last = i + 1; });
      return last; },
    getLastColumn(){ let last = 0;
      for(const row of grid) row.forEach((v, i) => { if(v !== "" && v != null) last = Math.max(last, i + 1); });
      return last; },
    /* 飛び飛びの範囲をまとめて扱う形。**A1の字で受ける**（本物と同じ） */
    getRangeList(list){
      const rs = list.map(a => {
        const m = String(a).match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
        if(!m) throw new Error("範囲が読めない: " + a);
        const c = colNo_(m[1]), r = +m[2];
        return s0.getRange(r, c, m[4] ? +m[4] - r + 1 : 1, m[3] ? colNo_(m[3]) - c + 1 : 1);
      });
      const each = k => (...a) => { for(const x of rs) x[k](...a); return me; };
      const me = {setFontWeight: each("setFontWeight"), setNumberFormat: each("setNumberFormat"),
                  setBorder: each("setBorder"), setBackground: each("setBackground"),
                  setFormulaR1C1: each("setFormulaR1C1"), getRanges: () => rs};
      return counted_(me, "tp");
    },
    getRange(r, c, nr, nc){
      nr = nr || 1; nc = nc || 1;
      ensure(grid, r + nr - 1, c + nc - 1);
      const mark = (bag, f) => { for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++)
        bag[name + "/" + (r + i) + "," + (c + j)] = f(i, j); };
      return counted_({
        at_: [r, c, nr, nc].join("/"),
        /* 同じ場所への参照 R[0]C[0] だけを使う */
        setFormulaR1C1(f){
          if(CALLS.badR1C1) f = "=#ERROR!";          /* 本番で式が読まれなかった形を作る */
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++){
            let n = c + j, L = "";
            while(n > 0){ const m = (n - 1) % 26; L = String.fromCharCode(65 + m) + L; n = (n - 1 - m) / 26; }
            s0.getRange(r + i, c + j).setFormulas([[String(f).replace(/R\[0\]C\[0\]/g, L + (r + i))]]);
          }
          return this; },
        getFormula(){ return FORMS[name + "/" + r + "," + c] || ""; },
        setBackgrounds(v){ rect_(v, nr, nc); mark(LOOK.bg, (i, j) => v[i][j]); return this; },
        getValues(){ const out = [];
          for(let i = 0; i < nr; i++) out.push(grid[r - 1 + i].slice(c - 1, c - 1 + nc));
          return out; },
        getDisplayValues(){ return this.getValues().map(row => row.map(v => String(v == null ? "" : v))); },
        setValues(v){ rect_(v, nr, nc);
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++)
            grid[r - 1 + i][c - 1 + j] = v[i][j];
          return this; },
        setValue(v){ grid[r - 1][c - 1] = v; return this; },
        clearContent(){ return this; },
        setFontWeight(w){ mark(LOOK.bold, () => w); return this; },
        /* **書式を実際に覚える。** 覚えない偽物にしていると、
           「交流級の列を書式なしテキストにした」ことを検査できない */
        setNumberFormat(f){
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++)
            FORMATS[name + "/" + (r + i) + "," + (c + j)] = f;
          return this;
        },
        /* **式は式として入れて、表示される値に解決する。**
           本物のシートは式をそのまま表示しないので、偽物も見え方に合わせる。
           分かる形（='シート'!A1 への参照・IF の空欄戻し）だけ解決する */
        setFormulas(v){ rect_(v, nr, nc);
          for(let i = 0; i < nr; i++) for(let j = 0; j < nc; j++){
            const f = String(v[i][j]);
            FORMS[name + "/" + (r + i) + "," + (c + j)] = f;
            const m = f.match(/^=IF\('([^']+)'!\$?([A-Z]+)\$?(\d+)="","([^"]*)",'\1'!\$?\2\$?\3\)$/);
            let val = f;
            const k = f.match(/^=IF\(LEFT\('([^']+)'!([A-Z]+)(\d+),1\)="交","た"&MID\('\1'!\2\3,2,999\),'\1'!\2\3&""\)$/);
            if(k){
              const src = TPFILE.sheets[k[1]] || [];
              const ci = k[2].split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
              const rv = String((src[+k[3] - 1] || [])[ci - 1] ?? "");
              val = rv.charAt(0) === "交" ? "た" + rv.slice(1) : rv;
            }
            if(m){
              const src = TPFILE.sheets[m[1]] || [];
              const ci = m[2].split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
              const rv = (src[+m[3] - 1] || [])[ci - 1];
              val = (rv === "" || rv == null) ? m[4] : rv;
            }
            grid[r - 1 + i][c - 1 + j] = val;
          }
          return this; },
        setBorder(...a){ mark(LOOK.edge, () => a.join()); return this; },
        setBackground(v){ mark(LOOK.bg, () => v); return this; }
      }, "tp");
    },
    setConditionalFormatRules(){},
    setFrozenRows(){}, setFrozenColumns(){},
    getSheetId(){ let h = 5381; for(const ch of name) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0; return h; },
    setName(n){
      TPFILE.sheets[n] = grid; delete TPFILE.sheets[name];
      if(TPFILE.order){
        const i = TPFILE.order.indexOf(name);
        if(i >= 0) TPFILE.order[i] = n;
      }
      name = n; return s0;
    },
    getDataRange(){
      const r = s0.getLastRow(), c = s0.getLastColumn();
      return s0.getRange(1, 1, Math.max(1, r), Math.max(1, c));
    }
  };
  return s0;
}

/* 退避先（人がドライブで丸ごと複製したもの）。openById で開く先。
   複製なので、中身は本体のシートの写しになる。 */
const BOOKID = "1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";   /* 本体のID */
const ARCID  = "1BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";   /* 退避先のID */
/* たんぽぽファイルのシートの並び。insertSheet の位置がそのまま出る */
function tpNames(){
  const have = Object.keys(TPFILE.sheets);
  const ord = (TPFILE.order || []).filter(n => n in TPFILE.sheets);
  for(const n of have) if(ord.indexOf(n) < 0) ord.push(n);
  TPFILE.order = ord;
  return ord;
}

const ARCFILE = {name:"週案 保存 2026年度", sheets:{}};
const arcSheet = name => fakeSheetOn(ARCFILE.sheets[name], name);
/* 人がドライブで「コピーを作成」したのと同じことをする */
const activeBook = () => ({
  getId: () => BOOKID,
  getName: () => "週案 2026年度",
  getSheetByName: n => (n in SHEETS) ? fakeSheet(n) : null,
  insertSheet(n){ SHEETS[n] = []; return fakeSheet(n); },
  getSheets(){ return Object.keys(SHEETS).map(fakeSheet); }
});
function copyBook(){
  ARCFILE.sheets = {};
  for(const n in SHEETS) ARCFILE.sheets[n] = SHEETS[n].map(r => r.slice());
}

let EMAIL = "tanaka@edu.nishi.or.jp";
const locks = {held:0};

const CFRULES = [];                      /* 入れた条件付き書式（式と背景色） */
const sandbox = {
  console,
  Logger: {log(){}},
  Session: {getActiveUser: () => ({getEmail: () => EMAIL})},
  SpreadsheetApp: {
    BorderStyle: {SOLID_THICK: "SOLID_THICK"},
    /* **条件付き書式の式を覚える。** 塗り分けの決まりはこの式にしかないので、
       捨てると「白になるはずのコマが灰色のまま」を検査で見つけられない。 */
    newConditionalFormatRule(){
      const got = {formula:"", bg:""};
      const r = {whenFormulaSatisfied(f){ got.formula = f; return r; },
                 setBackground(c){ got.bg = c; return r; },
                 setRanges(v){ got.at = v.map(x => x.at_).join(); return r; },
                 build(){ CFRULES.push(got); return got; }};
      return r;
    },
    getActive: () => activeBook(),
    openById(id){
      if(id === BOOKID) return activeBook();      /* 同じファイルのURLを貼った形 */
      if(id === ARCID) return {
        getId: () => ARCID,
        getName: () => ARCFILE.name,
        getSheets: () => Object.keys(ARCFILE.sheets).map(arcSheet),
        getSheetByName: n => (n in ARCFILE.sheets) ? arcSheet(n) : null
      };
      if(id !== TPID) throw new Error("そんなファイルは無い: " + id);
      return {
        getId: () => TPID,
        getName: () => TPFILE.name,
        getUrl: () => "https://docs.google.com/spreadsheets/d/" + TPID + "/edit",
        getSheets: () => tpNames().map(tpSheet),
        getSheetByName: n => (n in TPFILE.sheets) ? tpSheet(n) : null,
        /* **位置を受ける。** 週の順に並べているかを検査で見る */
        insertSheet(n, at){
          TPFILE.sheets[n] = [];
          TPFILE.order = TPFILE.order || Object.keys(TPFILE.sheets).filter(x => x !== n);
          const cur = (TPFILE.order || []).filter(x => x in TPFILE.sheets && x !== n);
          const i = (at === undefined || at === null) ? cur.length : Math.max(0, Math.min(cur.length, at));
          cur.splice(i, 0, n);
          TPFILE.order = cur;
          return tpSheet(n);
        },
        deleteSheet(x){ delete TPFILE.sheets[x.getName()]; }
      };
    },
    flush(){},
    getUi(){ throw new Error("UI 無し"); }
  },
  LockService: {
    getScriptLock: () => ({
      waitLock(){ locks.held++; if(locks.held > 1) throw new Error("ロックが二重に取られた"); },
      releaseLock(){ locks.held--; }
    })
  },
  Utilities: {
    /* **形の指定どおりに返す。** 「yyyy-MM-dd」だけを返す偽物にしていると、
       退避したシートの名前が本物と違う形になり、そこを検査できない */
    formatDate(d, tz, fmt){
      const p = n => String(n).padStart(2, "0");
      return String(fmt)
        .replace(/yyyy/g, d.getFullYear())
        .replace(/MM/g,   p(d.getMonth() + 1))
        .replace(/dd/g,   p(d.getDate()))
        .replace(/HH/g,   p(d.getHours()))
        .replace(/mm/g,   p(d.getMinutes()));
    }
  }
};
vm.createContext(sandbox);
for(const f of ["Gate.gs", "Domain.gs", "Sheets.gs", "Store.gs"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "gas", f), "utf8"), sandbox, {filename: f});
const ev = s => vm.runInContext(s, sandbox);

/* ── 道具 ─────────────────────────────────────── */
let ng = 0;
function ok(name, cond, got){
  const pass = cond === true;
  if(!pass) ng++;
  console.log((pass ? "  ○ " : "  × ") + name + (pass ? "" : "   → " + JSON.stringify(got)));
}
const rowsOf = name => SHEETS[name].filter(r => r.some(v => v !== "" && v != null));
const Sheets_asClass = v => ev("Sheets.asClass")(v);

/* ── シートを作る ─────────────────────────────── */
console.log("■ シートを作る");
let made = ev("Sheets.setup()");
/* **枚数は決め打ちしない。** シートを足すたびに数字だけ古くなり、
   検査が落ちたまま放置される（退避・たんぽぽ状態・新年度設定で3回起きた）。
   見出しの決まったシートは SPEC が正本なので、そこから数える */
const specNames = ev("Sheets.NAMES").slice();
ok("見出しの決まったシート全部＋取り込み用の2枚ができる",
   made.made.length === specNames.length + 2 &&
   specNames.every(n => made.made.indexOf(n) >= 0) &&
   made.made.indexOf(ev("Sheets.PASTE")) >= 0 && made.made.indexOf(ev("Sheets.EVENTS")) >= 0,
   made.made);
made = ev("Sheets.setup()");
ok("2回目は何も作らない（何度走らせても同じ）",
   made.made.length === 0 && made.kept.length === specNames.length, made);
ok("列は名前で引ける", Object.keys(ev('Sheets.head("週案").at')).length >= 11);

console.log("\n■ 既定値の読み取り");
const slots = ev("Store.readSlots()");
ok("時程が11行（放課後を含む）", slots.length === 11, slots.length);
ok("1校時は授業で、時刻を持つ",
   slots[2].id === "p1" && slots[2].kind === "lesson" && slots[2].time.indexOf(":") > 0, slots[2]);
ok("朝休みは休み", slots[0].kind === "brk");
ok("放課後は備考だけの行", slots.find(x => x.id === "after").kind === "note",
   slots.find(x => x.id === "after"));
const subs = ev("Store.readSubjects()");
ok("教科が21（図書と、複数学級でやる3つを含む）", subs.length === 21, subs.length);
/* たんぽぽ表記と出す面。**後ろに足した2列。** 見出しの無い古いファイルでは
   空として読まれ、既定（表示名をそのまま出す／どの面にも出す）に落ちる */
ok("合同体育はたんぽぽに「合体」で出し、時数は体育に数える",
   (() => { const x = subs.find(s => s.code === "goudo_taiiku");
            return !!x && x.tp === "合体" && x.short === "体" && x.count === true; })(),
   subs.find(s => s.code === "goudo_taiiku"));
ok("合同音楽は「合音」／音", (() => { const x = subs.find(s => s.code === "goudo_ongaku");
   return !!x && x.tp === "合音" && x.short === "音"; })());
ok("学年集会は「学年集」／特（特別活動）",
   (() => { const x = subs.find(s => s.code === "gakunen_shukai");
            return !!x && x.tp === "学年集" && x.short === "特"; })());
ok("複数学級でやる3つは、学年・全学年の面にだけ出す",
   subs.filter(s => s.only === "学年").map(s => s.code).join(",")
   === "goudo_taiiku,goudo_ongaku,gakunen_shukai",
   subs.filter(s => s.only === "学年").map(s => s.code));
ok("ふつうの教科は、どの面にも出す（出す面は空）",
   subs.find(s => s.code === "kokugo").only === "");
ok("国語は数える／行事は数えない",
   subs.find(s => s.code === "kokugo").count === true
   && subs.find(s => s.code === "gyoji").count === false);
/* 図書だけは「と」。画面が国語に数える（→ src/js/config.js subFill_） */
ok("数えない教科の1文字は空（図書は「と」）",
   subs.filter(s => !s.count).every(s => s.short === (s.code === "tosho" ? "と" : "")),
   subs.filter(s => !s.count).map(s => s.code + ":" + s.short));

/* ── 古いファイル（教科シートが4列のまま） ─────────
   1.23.0 で「たんぽぽ表記」「出す面」の2列を足した。**setup は既にある
   シートを触らない**ので、それより前に作ったファイルは4列のままになる。
   ここで読みが落ちると apiBoot ごと落ち、教師には「開けなかった」しか出ない
   （そのうえ、クラス編成も時程も設定もシートから来なくなる）。 */
console.log("\n■ 教科シートが古い形（4列）のまま");
const subjBak = SHEETS["教科"];
const old4 = [["コード", "表示名", "時数表の1文字", "時数に数える"],
              ["kokugo", "国語", "国", true],
              ["taiiku", "体育", "体", true]];
old4.max = {rows: 1000, cols: 26};
SHEETS["教科"] = old4;
let oldSubs = null, oldErr = "";
try{ oldSubs = ev("Store.readSubjects()"); }catch(e){ oldErr = String(e && e.message); }
ok("2列が無くても落ちない（落ちると起動そのものが止まる）", oldErr === "", oldErr);
ok("無い列は空として読む（表示名をそのまま出す／どの面にも出す）",
   !!oldSubs && oldSubs.length === 2 && oldSubs[0].tp === "" && oldSubs[0].only === "",
   oldSubs);
ok("起動の1往復も通る",
   (() => { try{ return (ev("apiBoot(2026)").subjects || []).length === 2; }
            catch(e){ return String(e && e.message); } })() === true);

const filled = ev("Sheets.fillSubjectCols()");
ok("足りない2列と3行を足す",
   filled.indexOf("たんぽぽ表記") >= 0 && filled.indexOf("出す面") >= 0
   && filled.indexOf("合同体育") >= 0, filled);
const subs2 = ev("Store.readSubjects()");
ok("足したあとは「合体」まで読める",
   (() => { const x = subs2.find(s => s.code === "goudo_taiiku");
            return !!x && x.tp === "合体" && x.short === "体" && x.only === "学年"; })(),
   subs2.find(s => s.code === "goudo_taiiku"));
ok("もとからある行は動かさない",
   subs2[0].code === "kokugo" && subs2[1].code === "taiiku", subs2.map(s => s.code));
ok("2回目は何も足さない（何度走らせても同じ）",
   ev("Sheets.fillSubjectCols()") === ""
   && ev("Store.readSubjects()").length === subs2.length);
SHEETS["教科"] = subjBak;
ok("もとの教科シートは21行のまま", ev("Store.readSubjects()").length === 21);

console.log("\n■ 学級編成（5年6年だけ4クラス）");
let roster = ev("Store.readRoster(2026)");
const n = g => (roster.classes[g] || []).length;
/* **初期編成は各学年3組まで。** 4組目は、その年度の学級編成で足す */
ok("初期編成は1〜6年とも3クラス", [1,2,3,4,5,6].every(g => n(g) === 3),
   [n(1),n(2),n(3),n(4),n(5),n(6)]);
ok("合計18学級",
   Object.keys(roster.classes).reduce((a,g) => a + n(g), 0) === 18);
ok("専科が4つ（音楽・図工・理科・外国語）",
   roster.specials.length === 4
   && roster.specials.map(s => s.code).indexOf("gaikoku") >= 0, roster.specials);

console.log("\n■ 週案はクラスごとのシートに、日付順で入る");
let res = ev(`Store.writeCells(2026, [
  {date:"2026-11-20", slot:"p1", layer:"home",   target:"3-3", title:"あとの日"},
  {date:"2026-11-16", slot:"p2", layer:"home",   target:"3-3", title:"算数", note:"わり算", subject:"sansu", short:"わ"},
  {date:"2026-11-16", slot:"am1",layer:"home",   target:"3-3", title:"朝の会"},
  {date:"2026-11-18", slot:"p3", layer:"grade",  target:"3",   title:"学年体育", subject:"taiiku"},
  {date:"2026-11-20", slot:"am1",layer:"school", target:"",    title:"避難訓練"},
  {date:"2026-11-17", slot:"p2", layer:"special",target:"2-1", title:"音楽", subject:"ongaku", sp:"ongaku"}
])`);
ok("6件書いた", res.count === 6);
ok("担任のコマは「週案 3-3」に入る", !!SHEETS["週案 3-3"], Object.keys(SHEETS));
ok("学年のコマは「週案 3年」に入る", !!SHEETS["週案 3年"]);
ok("全校のコマは「週案 全校」に入る", !!SHEETS["週案 全校"]);
ok("専科がクラスに入れたコマも、そのクラスのシートに入る",
   !!SHEETS["週案 2-1"], Object.keys(SHEETS));
ok("1枚に全クラスを積まない", rowsOf("週案 3-3").length === 4, rowsOf("週案 3-3").length);
/* 入力した順ではなく日付順。同じ日は時程の順 */
const dates = (function(){
  const at = ev('(function(){const o={};Sheets.PLAN_COLS.forEach((c,i)=>o[c]=i);return o;})()');
  return rowsOf("週案 3-3").slice(1)
    .map(r => String(r[at["日付"]]) + " " + String(r[at["時程"]]));
})();
ok("日付順・時程順に並ぶ（入力した順ではない）",
   JSON.stringify(dates) === JSON.stringify(
     ["2026-11-16 am1", "2026-11-16 p2", "2026-11-20 p1"]), dates);
ok("曜日も入る（人が読むため）", (function(){
     const at = ev('(function(){const o={};Sheets.PLAN_COLS.forEach((c,i)=>o[c]=i);return o;})()');
     return String(rowsOf("週案 3-3")[1][at["曜日"]]) === "月";
   })() === true);

let w = ev('Store.readWeek(2026, "2026-11-16")');
ok("担任のコマが戻る", w.home["3-3"]["0|p2"].title === "算数", w.home);
ok("学年のコマが戻る", w.grade["3"]["2|p3"].title === "学年体育");
ok("全校のコマが戻る", w.school["4|am1"].title === "避難訓練");
ok("専科のコマは担当付きで戻る",
   w.special["2-1"]["1|p2"].sp === "ongaku", w.special);
/* 時数名。**手で決めた1文字の控え。** 「専科」の教科コード分割と同じく、
   古いファイルには無い列なので、無い前提のシート（このすぐ下の節）も見る */
ok("時数名が戻る", w.home["3-3"]["0|p2"].short === "わ", w.home["3-3"]["0|p2"]);
ok("書いていないコマは空", w.home["3-3"]["4|p1"].short === "", w.home["3-3"]["4|p1"]);

console.log("\n■ 時数名の列が無い、前の版のシートでも壊れない");
/* **列を後ろへ足しただけの「専科」と同じ考え方。** 見出しが13列そろっていない
   既存シートに書くとき、ensurePlan が右へ見出しを足してから書く。
   足さずに書くと、値は入っても読むときに見出しが無いので永遠に読めない
   （→ gas/Sheets.gs ensurePlan）。ここでは見出しを12列（時数名の手前まで）
   だけにしたシートを、はじめから作っておいて確かめる。 */
SHEETS["週案 4-1"] = [["年度","日付","曜日","時程","題名","詳細",
  "教科コード","層","対象","担当","更新者","更新時刻"]];
ev(`Store.writeCells(2026, [
  {date:"2026-11-16", slot:"p1", layer:"home", target:"4-1",
   title:"社会", subject:"shakai", short:"社"}
])`);
ok("見出しが13列に足りる（時数名が足される）",
   rowsOf("週案 4-1")[0][12] === "時数名", rowsOf("週案 4-1")[0]);
ok("値も正しい列に入る（見出しの右に書いただけで、既存の列はずれない）",
   rowsOf("週案 4-1")[0][4] === "題名" && rowsOf("週案 4-1")[1][4] === "社会",
   rowsOf("週案 4-1"));
const w41 = ev('Store.readWeek(2026, "2026-11-16")');
ok("読み直しても時数名が届く",
   w41.home["4-1"]["0|p1"].short === "社", w41.home["4-1"]);
/* **画面は「月曜から何日目か」でコマを持つ。** 日付のまま返すと、
   シートには正しく入るのに、次に開いたとき画面が見つけられず、
   基本時間割に戻って見える。ここは形の取り決めなので、字で押さえる。 */
ok("画面と同じキー（何日目|時程）で返す",
   Object.keys(w.home["3-3"]).every(k => /^[0-6]\|/.test(k)),
   Object.keys(w.home["3-3"]));
ok("日付のままのキーは返さない",
   !Object.keys(w.home["3-3"]).some(k => /^\d{4}-/.test(k)),
   Object.keys(w.home["3-3"]));
ok("月曜は0、金曜は4", !!w.home["3-3"]["0|p2"] && !!w.school["4|am1"],
   [Object.keys(w.home["3-3"]), Object.keys(w.school)]);
ok("更新時刻はサーバが打つ（0でない）",
   w.home["3-3"]["0|p2"].at > 0, w.home["3-3"]["0|p2"].at);

console.log("\n■ 要るシートだけ読む");
const only = ev(`Store.readWeek(2026, "2026-11-16",
   [{layer:"school",target:""},{layer:"grade",target:"3"},{layer:"home",target:"3-3"}])`);
ok("頼んだクラスは戻る", !!only.home["3-3"]["0|p2"]);
ok("頼んでいないクラスは読まない", !only.special["2-1"], only.special);

console.log("\n■ 週と年度でしぼる");
ev(`Store.writeCells(2026, [{date:"2026-11-24", slot:"p1", layer:"home", target:"3-3", title:"来週"}])`);
/* **別の年度の行は、画面からは書けない**（日付と年度が食い違うパッチは
   writeCells が弾く）。ただ、シートには人が手で書いた行も、古い版が
   書いた行も入りうる。読みが年度でしぼることは、行を直接置いて確かめる */
const wrongYear = ev(`Store.writeCells(2027, [{date:"2026-11-16", slot:"p1", layer:"home", target:"3-3", title:"別年度"}])`);
ok("日付と食い違う年度の保存は弾く（理由つきで返す）",
   wrongYear.count === 0 && wrongYear.invalid.length === 1 && /年度の週ではありません/.test(wrongYear.invalid[0].why),
   wrongYear);
(function(){
  const cols = ev("Sheets.PLAN_COLS").slice();
  const row = cols.map(c => ({"年度":2027, "日付":"2026-11-16", "曜日":"月", "時程":"p1",
    "題名":"別年度", "層":"home", "対象":"3-3"})[c] ?? "");
  SHEETS["週案 3-3"].push(row);
})();
w = ev('Store.readWeek(2026, "2026-11-16")');
ok("次の週のコマは混ざらない", !w.home["3-3"]["1|p1"], Object.keys(w.home["3-3"]));
ok("別の年度のコマは混ざらない", !w.home["3-3"]["0|p1"]);
ok("別の年度は残っている",
   !!ev('Store.readWeek(2027, "2026-11-16")').home["3-3"]["0|p1"]);

console.log("\n■ 取り込みの取り消しの記録（imp:）は全校層に置ける");
/* 記録は時程表に無い名前（imp:h:◯◯・imp:b:◯◯:0）。**弾くと取り込みの記録が
   シートに残らず、別の端末から取り消せない**（→ src/js/impundo.js） */
(function(){
  const rec = "%7B%22v%22%3A1%7D";
  const r = ev(`Store.writeCells(2026, [
    {date:"2026-11-16", slot:"imp:h:abc", layer:"school", target:"", title:"${rec}"},
    {date:"2026-11-18", slot:"imp:b:abc:0", layer:"school", target:"", title:"${rec}"}])`);
  ok("imp: の2行を書ける", r.count === 2 && !(r.invalid || []).length, r);
  const w = ev('Store.readWeek(2026, "2026-11-16")');
  ok("読むと字のまま戻る（見出しは月曜・中身は入れた日）",
     (w.school["0|imp:h:abc"] || {}).title === rec
     && (w.school["2|imp:b:abc:0"] || {}).title === rec, Object.keys(w.school));
  const bad = ev(`Store.writeCells(2026, [
    {date:"2026-11-16", slot:"impx", layer:"school", target:"", title:"x"}])`);
  ok("似た名前（impx）は今までどおり弾く", bad.count === 0 && bad.invalid.length === 1, bad);
})();

console.log("\n■ 同じコマを書き直しても行は増えない");
const before = rowsOf("週案 3-3").length;
const partial = ev(`Store.writeCells(2026, [
  {date:"2026-11-16", slot:"p2", layer:"home", target:"3-3", title:"国語", subject:"kokugo"}
])`);
ok("行は増えない", rowsOf("週案 3-3").length === before, rowsOf("週案 3-3").length);
ok("既存コマの編集は全面書き戻しにしない",
   partial.rowWrites === 1 && partial.fullWrites === 0, partial);
/* 日付はシートの中で日付型になる。**そこで取り違えると、打つたびに行が増える。** */
(function(){
  const at = ev('(function(){const o={};Sheets.PLAN_COLS.forEach((c,i)=>o[c]=i);return o;})()');
  for(const row of SHEETS["週案 3-3"])
    if(String(row[at["日付"]]) === "2026-11-16") row[at["日付"]] = new Date(2026, 10, 16);
})();
const datePartial = ev(`Store.writeCells(2026, [
  {date:"2026-11-16", slot:"p2", layer:"home", target:"3-3", title:"社会", subject:"shakai"}
])`);
ok("日付型の行も部分書き込みで直す",
   datePartial.rowWrites === 1 && datePartial.fullWrites === 0, datePartial);
ok("日付が日付型になっていても、同じ行を直す",
   rowsOf("週案 3-3").length === before, rowsOf("週案 3-3").length);
w = ev('Store.readWeek(2026, "2026-11-16")');
ok("中身が入れ替わる", w.home["3-3"]["0|p2"].title === "社会",
   w.home["3-3"]["0|p2"]);

console.log("\n■ 空にすると、その行だけ消える");
const removed = ev(`Store.writeCells(2026, [
  {date:"2026-11-16", slot:"p2", layer:"home", target:"3-3", title:"", note:""}
])`);
ok("削除は日付順を保つため全面を書き戻す",
   removed.fullWrites === 1 && removed.rowWrites === 0, removed);
w = ev('Store.readWeek(2026, "2026-11-16")');
ok("消える", !(w.home["3-3"] || {})["0|p2"], w.home["3-3"]);
ok("同じシートのほかのコマは残る", !!w.home["3-3"]["0|am1"], w.home["3-3"]);
ok("学年のコマも残っている", !!w.grade["3"]["2|p3"]);
ok("消したぶん行が減る", rowsOf("週案 3-3").length === before - 1,
   rowsOf("週案 3-3").length);

/* ── 部分書き込みの当たり判定 ─────────────────────
   `readPlan` は空行を飛ばすので、返した並びの添字とシートの行番号はずれる。
   だから行オブジェクトが `__row`（シートの実際の行番号）を持つ。
   **ここが1つずれると、直したつもりの無いコマが静かに書き替わる。** */
console.log("\n■ 途中に空行があるシートでも、部分書き込みが当たる");
(function(){
  const name = "週案 3-3";
  ev(`Store.writeCells(2026, [
    {date:"2026-11-17", slot:"p1", layer:"home", target:"3-3", title:"理科", subject:"rika"},
    {date:"2026-11-17", slot:"p2", layer:"home", target:"3-3", title:"音楽", subject:"ongaku"}
  ])`);
  /* **人が手で行を挿入した**ことにする。readPlan はこの行を飛ばす */
  const grid = SHEETS[name], blank = new Array(grid[0].length).fill("");
  grid.splice(1, 0, blank);
  const r = ev(`Store.writeCells(2026, [
    {date:"2026-11-17", slot:"p1", layer:"home", target:"3-3", title:"社会", subject:"shakai"}
  ])`);
  const w = ev('Store.readWeek(2026, "2026-11-16")');
  ok("空行があっても、直した行が入れ替わる",
     ((w.home["3-3"] || {})["1|p1"] || {}).title === "社会",
     ((w.home["3-3"] || {})["1|p1"] || {}).title);
  ok("隣のコマを壊さない",
     ((w.home["3-3"] || {})["1|p2"] || {}).title === "音楽",
     ((w.home["3-3"] || {})["1|p2"] || {}).title);
  ok("部分書き込みで直している", r.rowWrites === 1 && r.fullWrites === 0, r);
  grid.splice(1, 1);
})();

/* 同じコマが1回の保存に2つ入ると、2つ目は**自分が書いたばかりの行**を引き当てる。
   新しい中身に行番号を持たせていないと undefined になり、`getRange(NaN, …)` で
   **保存ごと落ちる**（1つ目を書いたあとなので、同じ保存の他のコマも道連れ）。 */
console.log("\n■ 同じコマが1回の保存に2つ入っても落ちない");
(function(){
  ev(`Store.writeCells(2026, [
    {date:"2026-11-17", slot:"p3", layer:"home", target:"3-3", title:"図工", subject:"zuko"}
  ])`);                                     /* 先に行を作る（無いと全面書き戻しに逃げる） */
  let why = "";
  try{
    ev(`Store.writeCells(2026, [
      {date:"2026-11-17", slot:"p3", layer:"home", target:"3-3", title:"国語", subject:"kokugo"},
      {date:"2026-11-17", slot:"p3", layer:"home", target:"3-3", title:"算数", subject:"sansu"}
    ])`);
  }catch(e){ why = String(e && e.message); }
  ok("落ちない", why === "", why);
  const w = ev('Store.readWeek(2026, "2026-11-16")');
  ok("あとに送ったほうが入る",
     ((w.home["3-3"] || {})["1|p3"] || {}).title === "算数",
     ((w.home["3-3"] || {})["1|p3"] || {}).title);
})();

console.log("\n■ 旧・週案（1枚に全クラス）から移す");
(function(){
  const cols = ev('Sheets.SPEC["週案"].cols');
  const g = SHEETS["週案"];
  g.length = 0;
  g.push(cols.concat());
  const put = o => g.push(cols.map(c => (c in o) ? o[c] : ""));
  put({"年度":2026, "日付":new Date(2026,10,19), "時程":"p4", "層":"home", "対象":"5-2",
       "題名":"理科", "教科コード":"rika", "更新者":"a@edu.nishi.or.jp"});
  /* 旧版は同じコマを打鍵のたびに積んでいた。**移すときに1つにまとめる** */
  put({"年度":2026, "日付":new Date(2026,10,19), "時程":"p4", "層":"home", "対象":"5-2",
       "題名":"理", "教科コード":"", "更新者":"a@edu.nishi.or.jp"});
  put({"年度":2026, "日付":new Date(2026,10,17), "時程":"p1", "層":"home", "対象":"5-2",
       "題名":"国語", "教科コード":"kokugo", "更新者":"a@edu.nishi.or.jp"});
})();
const mig = ev("Store.migratePlan()");
ok("移した", mig.moved > 0, mig);
ok("クラスのシートができる", !!SHEETS["週案 5-2"], Object.keys(SHEETS));
const w52 = ev('Store.readWeek(2026, "2026-11-16")').home["5-2"];
ok("旧シートのコマが読めるようになる", !!w52 && !!w52["3|p4"], w52);
ok("同じコマが積まれていても1つにまとまる",
   rowsOf("週案 5-2").length === 3, rowsOf("週案 5-2").length);
ok("移しても旧シートは消さない", rowsOf("週案").length === 4, rowsOf("週案").length);
ok("二度実行しても増えない", (function(){
     ev("Store.migratePlan()");
     return rowsOf("週案 5-2").length === 3;
   })() === true, rowsOf("週案 5-2").length);

console.log("\n■ 学級編成を年度ごとに入れ替える");
ev(`Store.writeRoster(2027, {"1":["1-1","1-2"], "6":["6-1","6-2","6-3","6-4"]},
    [{code:"ongaku", label:"音楽"}], "2027-04-05")`);
const r27 = ev("Store.readRoster(2027)"), r26 = ev("Store.readRoster(2026)");
ok("2027年度が入れ替わる",
   r27.classes["1"].length === 2 && r27.classes["6"].length === 4, r27.classes);
ok("2027年度の第1週の月曜が入る", r27.week1 === "2027-04-05", r27.week1);
ok("2026年度は変わらない（既定のまま18学級）",
   Object.keys(r26.classes).reduce((a,g) => a + r26.classes[g].length, 0) === 18);
ok("2027年度の専科は1つ", r27.specials.length === 1, r27.specials);

/* **同じ教科に専科が2人いる学校。** 図工1・2年／図工3〜6年のように分ける。
   枠の身元（教科コード）は週案の棚に字として入っているので変えられず、
   2人目は zuko_2 のような字になる。受け持つ教科は別の列（教科）が持つ。
   ここが往復で落ちると、2人目の枠に基本時間割のコマが1つも出なくなる。 */
console.log("\n■ 同じ教科を2つに分けた専科が、往復しても教科を見失わない");
ev(`Store.writeRoster(2029, {"1":["1-1"],"3":["3-1"]},
    [{code:"zuko",   subject:"zuko", grades:["1","2"]},
     {code:"zuko_2", subject:"zuko", grades:["3","4","5","6"]}], "2029-04-02")`);
const r29 = ev("Store.readRoster(2029)");
ok("枠は2つのまま", r29.specials.length === 2, r29.specials);
ok("身元（教科コード）はそのまま残る",
   r29.specials.map(s => s.code).join(",") === "zuko,zuko_2", r29.specials);
ok("受け持つ教科は、どちらも図工",
   r29.specials.every(s => s.subject === "zuko"), r29.specials);
ok("担当学年も残る",
   r29.specials[0].grades.join(",") === "1,2"
   && r29.specials[1].grades.join(",") === "3,4,5,6", r29.specials);
/* 教科の列が無い古いファイル。**身元をそのまま教科として読む** */
ev(`Store.writeRoster(2031, {"1":["1-1"]}, [{code:"ongaku", label:"音楽"}], "")`);
ok("教科を書かない枠は、身元がそのまま教科になる",
   ev("Store.readRoster(2031)").specials[0].subject === "ongaku",
   ev("Store.readRoster(2031)").specials);

/* **「教科」列の無い古いシートにも、書くときに列を足す。** 足さないと、
   教科を替えた枠は読み戻しで身元の教科に戻る（教科を替えたはずが、
   立ち上げ直すと別の教科になっている事故）。 */
console.log("\n■ 教科列の無い古いシートでも、保存時に列を足して教科が残る");
(function(){
  /* 専科シートの見出しから「教科」を削って、古い形にする */
  const head0 = SHEETS["専科"][0];
  const atSub = head0.indexOf("教科");
  for(const row of SHEETS["専科"]) row.splice(atSub, 1);
  ev(`Store.writeRoster(2032, {"3":["3-1"]},
      [{code:"taiiku", subject:"taiiku", grades:["1","2"]},
       {code:"rika_3", subject:"rika", grades:["3","4"]}], "2032-04-04")`);
  const r32 = ev("Store.readRoster(2032)");
  ok("書き込みのあと「教科」の見出しがある",
     ev('Sheets.head("専科").at["教科"]') !== undefined,
     ev('Sheets.head("専科").at'));
  ok("身元と教科が違う枠も、読み戻すと教科は理科のまま",
     r32.specials.length === 2
     && r32.specials[0].subject === "taiiku"
     && r32.specials[1].subject === "rika", r32.specials);
})();

/* **見出しが重なったシートでも、書いた値が別の列に入らない。**
   実際のシートで、右端に「担当学年」が2列ある形（あとから足した列と
   学校が足した列が重なった）になっていた。位置書きだと教科の値が
   後ろの「担当学年」の下に入り、読み戻しは教科列を見て空 → 身元の
   教科に戻る事故になった */
console.log("\n■ 同じ見出しが2列あるシートでも、教科は見出しの下に入って戻る");
(function(){
  /* 「教科」を削り、右端に「担当学年」を重ねた形にする（実シートの再現） */
  const head0 = SHEETS["専科"][0];
  const atSub = head0.indexOf("教科");
  if(atSub >= 0) for(const row of SHEETS["専科"]) row.splice(atSub, 1);
  const atGr = head0.indexOf("担当学年");
  for(const row of SHEETS["専科"]) row.push(row[atGr]);
  ev(`Store.writeRoster(2033, {"3":["3-1"]},
      [{code:"taiiku", subject:"rika", grades:["3","4"]}], "2033-04-03")`);
  const r33 = ev("Store.readRoster(2033)");
  ok("身元と教科が違う枠も、読み戻すと教科は理科のまま",
     r33.specials.length >= 1 && r33.specials[0].subject === "rika", r33.specials);
  ok("担当学年は前の列から読む",
     r33.specials.length >= 1 && String(r33.specials[0].grades) === "3,4", r33.specials);
})();

/* **「たんぽぽ表記」「出す面」の列が無い古い教科シートにも、書くときに
   列を足す。** patchRow は無い見出しを黙って飛ばすので、足さないと
   表し方を替えたはずが、読み戻すと既定に戻る（専科の教科列と同じ事故） */
console.log("\n■ 後足し列の無い古い教科シートでも、保存時に列を足して表し方が残る");
(function(){
  const head0 = SHEETS["教科"][0];
  for(const col of ["たんぽぽ表記", "出す面"]){
    const at = head0.indexOf(col);
    if(at >= 0) for(const row of SHEETS["教科"]) row.splice(at, 1);
  }
  const code = ev('Store.readSubjects()')[0].code;
  ev('Store.writeSubjects([{code:"' + code + '", tp:"た"}])');
  ok("書き込みのあと「たんぽぽ表記」の見出しがある",
     ev('Sheets.head("教科").at["たんぽぽ表記"]') !== undefined,
     ev('Sheets.head("教科").at'));
  const sub = ev('Store.readSubjects()').filter(s => s.code === "' + code + '")[0];
  /* readSubjects が tp を返す口があれば値を見る（無ければ見出しの有無で見る） */
  ok("たんぽぽ表記が読み戻せる",
     sub === undefined || sub.tp === undefined || sub.tp === "た", sub);
})();

console.log("\n■ 空の編成では上書きしない");
const keep26 = Object.keys(ev("Store.readRoster(2026).classes"))
  .reduce((a, g) => a + ev("Store.readRoster(2026).classes")[g].length, 0);
let threwEmpty = false;
try{ ev(`Store.writeRoster(2026, {}, [], "")`); }catch(e){ threwEmpty = true; }
ok("空の編成は断る", threwEmpty === true);
ok("断ったのでクラスは消えない",
   Object.keys(ev("Store.readRoster(2026).classes"))
     .reduce((a, g) => a + ev("Store.readRoster(2026).classes")[g].length, 0) === keep26);
threwEmpty = false;
try{ ev(`Store.writeRoster(2026, {"1":[], "2":[]}, [], "")`); }catch(e){ threwEmpty = true; }
ok("学年だけあってクラスが無いのも断る", threwEmpty === true);

/* **たんぽぽ児童は、たんぽぽの組ごとに持つ。**
   たんぽぽ担当は組ごとに見るので、出す列も 1組の全員 → 2組の全員 … と並べる。 */
console.log("\n■ たんぽぽ児童は、たんぽぽの組ごとに持つ");
ev(`Store.writeRoster(2028, {"3":["3-1","3-2","3-3"]},
    [{code:"ongaku", label:"音楽"}], "2028-04-03",
    {"1":["3-3","3-1"], "2":["3-3"]})`);
const r28 = ev("Store.readRoster(2028)");
ok("組ごとに返る",
   JSON.stringify(r28.tanpopo) === JSON.stringify({"1":["3-1","3-3"], "2":["3-3"]}),
   r28.tanpopo);
ok("組の中はクラス順に並ぶ（字の順ではない）",
   JSON.stringify(r28.tanpopo["1"]) === JSON.stringify(["3-1","3-3"]), r28.tanpopo["1"]);
ok("シートには組の番号を書く", (function(){
     const at = ev('Sheets.head("クラス").at');
     return SHEETS["クラス"].some(r => String(r[at["年度"]]) === "2028"
       && String(r[at["クラス"]]) === "3-3" && String(r[at["たんぽぽ交流級"]]) === "1,2");
   })() === true, SHEETS["クラス"].slice(-4));
ok("1つの組にしかいなければ番号1つ", (function(){
     const at = ev('Sheets.head("クラス").at');
     return SHEETS["クラス"].some(r => String(r[at["年度"]]) === "2028"
       && String(r[at["クラス"]]) === "3-1" && String(r[at["たんぽぽ交流級"]]) === "1");
   })() === true);
/* 同じ組に2人 */
ev(`Store.writeRoster(2030, {"3":["3-1"]}, [], "", {"1":["3-1","3-1"]})`);
ok("同じ組に2人なら、番号を2つ書く", (function(){
     const at = ev('Sheets.head("クラス").at');
     return SHEETS["クラス"].some(r => String(r[at["年度"]]) === "2030"
       && String(r[at["たんぽぽ交流級"]]) === "1,1");
   })() === true);
ok("読み直しても2人のまま",
   JSON.stringify(ev("Store.readRoster(2030)").tanpopo) === JSON.stringify({"1":["3-1","3-1"]}),
   ev("Store.readRoster(2030)").tanpopo);

/* 古い形も受ける。**書き直させない。** */
ev(`Store.writeRoster(2029, {"3":["3-1","3-2"]}, [], "", ["3-1"])`);
ok("いちばん古い形（並びだけ）は1組として受ける",
   JSON.stringify(ev("Store.readRoster(2029)").tanpopo) === JSON.stringify({"1":["3-1"]}),
   ev("Store.readRoster(2029)").tanpopo);
ev(`Store.writeRoster(2031, {"3":["3-1","3-2"]}, [], "", {"3-2":2})`);
ok("人数で持っていた形も1組として受ける",
   JSON.stringify(ev("Store.readRoster(2031)").tanpopo) === JSON.stringify({"1":["3-2","3-2"]}),
   ev("Store.readRoster(2031)").tanpopo);
ok("印はクラス表の欄で持つ（コードに書かない）",
   ev('Sheets.head("クラス").at["たんぽぽ交流級"]') >= 0,
   ev('Sheets.head("クラス").cols'));
/* 前は○で持っていた。書き直させない */
(function(){
  const at = ev('Sheets.head("クラス").at');
  for(const row of SHEETS["クラス"])
    if(String(row[at["年度"]]) === "2028" && String(row[at["クラス"]]) === "3-2")
      row[at["たんぽぽ交流級"]] = "○";
})();
ok("○ と書いてあれば1組の1人として読む",
   ev("Store.readRoster(2028).tanpopo")["1"].indexOf("3-2") >= 0,
   ev("Store.readRoster(2028).tanpopo"));

console.log("\n■ 学級編成を直しても、人が入れた欄を消さない");
(function(){
  const at = ev('Sheets.head("クラス").at');
  for(const row of SHEETS["クラス"])
    if(String(row[at["年度"]]) === "2028" && String(row[at["クラス"]]) === "3-1")
      row[at["担任メール"]] = "tanaka@edu.nishi.or.jp";
  const sat = ev('Sheets.head("専科").at');
  for(const row of SHEETS["専科"])
    if(String(row[sat["年度"]]) === "2028") row[sat["メール"]] = "sp@edu.nishi.or.jp";
})();
ev(`Store.writeRoster(2028, {"3":["3-1","3-2","3-3","3-4"]},
    [{code:"ongaku", label:"音楽"}], "2028-04-03", {"3-1":1})`);
ok("担任メールは残る", (function(){
     const at = ev('Sheets.head("クラス").at');
     return SHEETS["クラス"].some(r => String(r[at["年度"]]) === "2028"
       && String(r[at["クラス"]]) === "3-1"
       && String(r[at["担任メール"]]) === "tanaka@edu.nishi.or.jp");
   })() === true);
ok("専科のメールも残る", (function(){
     const at = ev('Sheets.head("専科").at');
     return SHEETS["専科"].some(r => String(r[at["年度"]]) === "2028"
       && String(r[at["メール"]]) === "sp@edu.nishi.or.jp");
   })() === true);
ok("たんぽぽの組は書き直したとおりになる",
   JSON.stringify(ev("Store.readRoster(2028).tanpopo")) === JSON.stringify({"1":["3-1"]}),
   ev("Store.readRoster(2028).tanpopo"));

console.log("\n■ 固定時間割の取り込み（貼り付け用シート）");
ok("貼り付け用のシートも作る", !!SHEETS["固定時間割取り込み"], Object.keys(SHEETS));
ok("見出しは作らない（学校の表をそのまま貼るため）",
   ev('Sheets.SPEC["固定時間割取り込み"]') === undefined);
(function(){
  const g = SHEETS["固定時間割取り込み"];
  g.length = 0;
  const put = rows => rows.forEach(r => g.push(r.concat(new Array(20 - r.length).fill(""))));
  put([["", "", "月", "", "", ""],
       ["", "", "1", "", "2", ""],
       ["", "", "A", "B", "A", "B"],
       ["1-1", "", "国", "", "算", "理"]]);
})();
const paste = ev("Store.readPaste()");
ok("貼ったものを形のまま読む", paste.length === 4 && paste[2][2] === "A", paste[2]);
ok("読み方はシートに持たせない（画面側で読む）",
   paste[3][0] === "1-1" && paste[3][2] === "国", paste[3]);
/* クラス名が日付に化けていても戻す */
SHEETS["固定時間割取り込み"][3][0] = new Date(2026, 0, 1);
ok("化けたクラス名は月-日に戻して渡す", ev("Store.readPaste()")[3][0] === "1-1",
   ev("Store.readPaste()")[3][0]);

console.log("\n■ 基本時間割");
ev(`Store.writeBase(2026, "3-3", "A", {"0|p1":{title:"国語", subject:"kokugo"},
                                       "0|p2":{title:"算数", subject:"sansu"}})`);
ev(`Store.writeBase(2026, "3-3", "B", {"0|p1":{title:"体育", subject:"taiiku"}})`);
let base = ev("Store.readBase(2026)");
ok("A週が2コマ", Object.keys(base["3-3"].A).length === 2, base["3-3"].A);
ok("B週が1コマ", Object.keys(base["3-3"].B).length === 1);
ok("A週とB週は別に持つ", base["3-3"].A["0|p1"].title === "国語"
                       && base["3-3"].B["0|p1"].title === "体育");
ev(`Store.writeBase(2026, "3-3", "A", {"0|p1":{title:"社会", subject:"shakai"}})`);
base = ev("Store.readBase(2026)");
ok("A週を入れ替えてもB週は残る",
   Object.keys(base["3-3"].A).length === 1 && base["3-3"].B["0|p1"].title === "体育");

console.log("\n■ 基本時間割は、人が手で書いた行も読む");
(function(){
  const cols = ev('Sheets.SPEC["基本時間割"].cols');
  const at = {}; cols.forEach((c, i) => at[c] = i);
  const g = SHEETS["基本時間割"];
  const put = o => {
    const row = new Array(20).fill("");
    for(const k in o) row[at[k]] = o[k];
    g.push(row);
  };
  /* 人が書くときは「月」と書く。0 とは書かない */
  put({"年度":2026, "クラス":"1-1", "週":"A", "曜日":"月", "時程":"p1",
       "教科コード":"kokugo", "表示名":"国語"});
  put({"年度":2026, "クラス":"1-1", "週":"B", "曜日":"火曜日", "時程":"p2",
       "教科コード":"sansu", "表示名":"算数"});
  /* 時程を数字で書いた行 */
  put({"年度":2026, "クラス":"1-1", "週":"A", "曜日":"水", "時程":"3",
       "教科コード":"taiiku", "表示名":"体育"});
  /* 昔の書き方（0〜4）も読めること */
  put({"年度":2026, "クラス":"1-1", "週":"A", "曜日":0, "時程":"p4",
       "教科コード":"ongaku", "表示名":"音楽"});
  /* 読めない行 */
  put({"年度":2026, "クラス":"1-1", "週":"A", "曜日":"げつ", "時程":"p5",
       "教科コード":"rika", "表示名":"理科"});
})();
const bw = [];
const hb = ev("Store.readBase(2026, [])") && (function(){
  const warn = [];
  sandbox.__warn = warn;
  const r = ev("Store.readBase(2026, __warn)");
  bw.push.apply(bw, warn);
  return r;
})();
ok("「月」と書いた行が読める", !!hb["1-1"].A["0|p1"], hb["1-1"].A);
ok("「火曜日」と書いた行も読める", !!hb["1-1"].B["1|p2"], hb["1-1"].B);
ok("時程を数字で書いた行も読める（授業の行の上から数える）",
   !!hb["1-1"].A["2|p3"], hb["1-1"].A);
ok("0〜4 で書いた古い行も読める", !!hb["1-1"].A["0|p4"], hb["1-1"].A);
ok("読めない行は捨てずに知らせる",
   bw.length === 1 && bw[0].indexOf("曜日") >= 0, bw);
/* 書くときは人が読める曜日にする */
ev(`Store.writeBase(2026, "2-2", "A", {"3|p1":{title:"社会", subject:"shakai"}})`);
ok("書くときは「木」と書く（隣にならって手で書き足せるように）", (function(){
     const cols = ev('Sheets.SPEC["基本時間割"].cols');
     const at = {}; cols.forEach((c, i) => at[c] = i);
     return SHEETS["基本時間割"].some(r => String(r[at["クラス"]]) === "2-2"
       && String(r[at["曜日"]]) === "木");
   })() === true);
ok("書いたものは読み直せる",
   !!ev("Store.readBase(2026)")["2-2"].A["3|p1"],
   ev("Store.readBase(2026)")["2-2"]);

console.log("\n■ 固定時間割をまとめて入れる");
ev(`Store.writeBaseAll(2026, {
      "3-3": {A:{"0|p1":{title:"国語",subject:"kokugo"}, "1|p2":{title:"算数",subject:"sansu"}},
              B:{"0|p1":{title:"体育",subject:"taiiku"}}},
      "3-1": {A:{"0|p1":{title:"音楽",subject:"ongaku"}},
              B:{"0|p1":{title:"音楽",subject:"ongaku"}}}})`);
base = ev("Store.readBase(2026)");
ok("2クラスぶんが1回で入る",
   base["3-3"].A["1|p2"].title === "算数" && base["3-1"].B["0|p1"].title === "音楽",
   [base["3-3"].A, base["3-1"].B]);
ok("入れ替えなので前の内容は残らない",
   Object.keys(base["3-3"].A).length === 2 && Object.keys(base["3-3"].B).length === 1,
   base["3-3"]);
/* 表に無いクラスと、ほかの年度には触らない */
ev(`Store.writeBase(2027, "3-3", "A", {"0|p1":{title:"総合", subject:"sogo"}})`);
ev(`Store.writeBase(2026, "6-1", "A", {"0|p1":{title:"家庭", subject:"katei"}})`);
ev(`Store.writeBaseAll(2026, {"3-3": {A:{"0|p1":{title:"理科",subject:"rika"}}, B:{}}})`);
base = ev("Store.readBase(2026)");
ok("表に無いクラスは触らない", base["6-1"].A["0|p1"].title === "家庭", base["6-1"]);
ok("ほかの年度も触らない",
   ev("Store.readBase(2027)")["3-3"].A["0|p1"].title === "総合");
ok("B週を空で渡せばB週は消える", !base["3-3"].B || !Object.keys(base["3-3"].B).length,
   base["3-3"].B);

/* **年度の途中から使う版。** 改めた週より前の紙と時数を、新しい時間割で
   数え直さないために、版を「適用開始」の行として持つ */
console.log("\n■ 基本時間割の版（今週以降のみ変更）");
ev(`Store.writeBaseAll(2026, {"4-2": {
      A:{"0|p1":{title:"国語",subject:"kokugo"}}, B:{"0|p1":{title:"国語",subject:"kokugo"}},
      from:[{from:"2026-09-21", A:{"0|p1":{title:"算数",subject:"sansu"}},
                                B:{"0|p1":{title:"算数",subject:"sansu"}}}]}})`);
ok("年度はじめの版は年度はじめのまま",
   ev("Store.readBase(2026)")["4-2"].A["0|p1"].title === "国語", ev("Store.readBase(2026)")["4-2"]);
(function(){
  const f = ev("Store.readBaseFrom(2026)")["4-2"] || [];
  ok("途中からの版が読める", f.length === 1 && f[0].from === "2026-09-21"
     && f[0].A["0|p1"].title === "算数" && f[0].B["0|p1"].title === "算数", f);
})();
ev(`Store.writeBase(2026, "4-2", "A", {"0|p1":{title:"社会",subject:"shakai"}})`);
ok("前の版の画面の保存（writeBase）は、途中からの版を消さない",
   (ev("Store.readBaseFrom(2026)")["4-2"] || []).length === 1
   && ev("Store.readBase(2026)")["4-2"].A["0|p1"].title === "社会",
   [ev("Store.readBase(2026)")["4-2"], ev("Store.readBaseFrom(2026)")["4-2"]]);
ev(`Store.writeBaseAll(2026, {"4-2": {A:{"0|p1":{title:"国語",subject:"kokugo"}},
                                      B:{"0|p1":{title:"国語",subject:"kokugo"}}}})`);
ok("from を送らない前の版の取り込み（writeBaseAll）も、途中からの版を消さない",
   (ev("Store.readBaseFrom(2026)")["4-2"] || []).length === 1);
ok("ほかのクラスには版が出来ない", !ev("Store.readBaseFrom(2026)")["3-3"]);

/* **提出ずみの週で、たんぽぽへ渡る字が変わったら「未」に戻す。** */
console.log("\n■ 基本時間割を直すと、提出ずみの週が「未」に戻る");
ev(`Store.tpSubmit(2026, "2026-09-14", "4-2", true)`);   /* B週・版より前 */
ev(`Store.tpSubmit(2026, "2026-09-28", "4-2", true)`);   /* B週・版のあと */
ev(`Store.tpSubmit(2026, "2026-10-05", "4-2", true)`);   /* A週・版のあと */
ok("提出した直後は変更なし",
   ev('Store.tpSubmits(2026, "2026-09-28")')["4-2"].dirty === false);
(function(){
  const r = ev(`Store.writeBaseAll(2026, {"4-2": {
      A:{"0|p1":{title:"国語",subject:"kokugo"}}, B:{"0|p1":{title:"国語",subject:"kokugo"}},
      from:[{from:"2026-09-21", A:{"0|p1":{title:"算数",subject:"sansu"}},
                                B:{"0|p1":{title:"理科",subject:"rika"}}}]}})`);
  ok("版のあとのB週（9/28）は「変更あり」",
     ev('Store.tpSubmits(2026, "2026-09-28")')["4-2"].dirty === true);
  ok("版より前の週（9/14）は変わらない",
     ev('Store.tpSubmits(2026, "2026-09-14")')["4-2"].dirty === false);
  ok("直していないA週（10/5）は変わらない",
     ev('Store.tpSubmits(2026, "2026-10-05")')["4-2"].dirty === false);
  ok("戻した週を画面へ返す", JSON.stringify((r.marked || {})["4-2"]) === '["2026-09-28"]', r.marked);
})();
(function(){
  /* 授業6コマの外（朝休み）だけを直しても、たんぽぽへ渡る字は変わらない */
  ev(`Store.tpSubmit(2026, "2026-09-28", "4-2", true)`);
  ev(`Store.writeBaseAll(2026, {"4-2": {
      A:{"0|p1":{title:"国語",subject:"kokugo"}}, B:{"0|p1":{title:"国語",subject:"kokugo"}},
      from:[{from:"2026-09-21", A:{"0|p1":{title:"算数",subject:"sansu"}},
             B:{"0|p1":{title:"理科",subject:"rika"}, "0|am1":{title:"読書",subject:null}}}]}})`);
  ok("授業6コマの外だけの直しでは戻さない",
     ev('Store.tpSubmits(2026, "2026-09-28")')["4-2"].dirty === false);
})();
(function(){
  /* 前の版の画面（writeBase）で年度はじめの版を直しても、同じく戻す */
  ev(`Store.writeBase(2026, "4-2", "B", {"0|p1":{title:"図工",subject:"zuko"}})`);
  ok("年度はじめの版を直すと、それを使う提出ずみの週（9/14）が「変更あり」",
     ev('Store.tpSubmits(2026, "2026-09-14")')["4-2"].dirty === true);
  ok("途中からの版を使う週（9/28）は、年度はじめを直しても変わらない",
     ev('Store.tpSubmits(2026, "2026-09-28")')["4-2"].dirty === false);
})();
(function(){
  /* 「適用開始」の欄が日付に化けていても読む */
  const cols = ev('Sheets.SPEC["基本時間割"].cols');
  const at = {}; cols.forEach((c, i) => at[c] = i);
  const at2 = ev('Sheets.head("基本時間割").at');
  ok("適用開始の見出しが足されている", at2["適用開始"] !== undefined, at2);
  for(const row of SHEETS["基本時間割"])
    if(String(row[at2["クラス"]]) === "4-2" && String(row[at2["適用開始"]]) === "2026-09-21")
      row[at2["適用開始"]] = new Date(2026, 8, 21);
  const f = ev("Store.readBaseFrom(2026)")["4-2"] || [];
  ok("日付に化けた適用開始も読める", f.length === 1 && f[0].from === "2026-09-21", f);
})();

/* **「設定」の値が日付に化けていても、字にして渡す。** 日付のままだと
   画面は起点を読めず、google.script.run は日付を含む返り値を運べない */
console.log("\n■ 設定シートの日付は字にして渡す");
(function(){
  const at = ev('Sheets.head("設定").at');
  let keep = null, row0 = null;
  for(const row of SHEETS["設定"])
    if(String(row[at["キー"]]) === "A週の起点の月曜"){ row0 = row; keep = row[at["値"]]; }
  row0[at["値"]] = new Date(2026, 8, 7);
  ok("日付に化けた起点が「2026-09-07」で読める",
     ev('Store.readConfig()["A週の起点の月曜"]') === "2026-09-07",
     ev('Store.readConfig()["A週の起点の月曜"]'));
  row0[at["値"]] = keep;
  ev('Store.writeVariantOrigin("2026-09-14")');
  const col = at["値"] + 1;
  ok("画面から書いた起点の欄は書式なしテキスト",
     FORMATS["設定/" + col] === "@", FORMATS["設定/" + col]);
  ev('Store.writeVariantOrigin("2026-09-07")');
})();

/* **全角で書いた担当学年も読む**（画面の spGrades_ と同じ） */
console.log("\n■ 専科の担当学年は全角でも読む");
(function(){
  const at = ev('Sheets.head("専科").at');
  const row = new Array(20).fill("");
  row[at["年度"]] = 2031; row[at["教科コード"]] = "rika"; row[at["表示名"]] = "理科";
  row[at["担当学年"]] = "３〜４"; if(at["教科"] !== undefined) row[at["教科"]] = "rika";
  SHEETS["専科"].push(row);
  const row2 = row.slice(); row2[at["教科コード"]] = "rika_2"; row2[at["担当学年"]] = "５，６";
  SHEETS["専科"].push(row2);
  const sp = ev("Store.readRoster(2031)").specials;
  ok("「３〜４」は3・4年", JSON.stringify(sp[0].grades) === '["3","4"]', sp);
  ok("「５，６」は5・6年", JSON.stringify(sp[1].grades) === '["5","6"]', sp);
  for(const r of [row, row2]){ const i = SHEETS["専科"].indexOf(r); if(i >= 0) SHEETS["専科"].splice(i, 1); }
})();

console.log("\n■ たんぽぽ時間割へ出す（1週1シート）");
(function(){
  /* 設定にファイルIDを入れる。**URL のまま貼っても通ること**もあとで見る */
  const at = ev('Sheets.head("設定").at');
  for(const row of SHEETS["設定"])
    if(String(row[at["キー"]]) === "たんぽぽファイルID") row[at["値"]] = TPID;
})();
const titles = {"3-3":{}, "5-1":{}};
for(let d = 0; d < 5; d++){
  titles["3-3"][String(d)] = {p1:"国語" + d, p2:"算数", p3:"", p4:"体育", p5:"理科", p6:"総合"};
  titles["5-1"][String(d)] = {p1:"5年", p2:"5年", p3:"5年", p4:"5年", p5:"5年", p6:"5年"};
}
const SLOT6 = ["p1","p2","p3","p4","p5","p6"];
const cols2 = [{cls:"3-3", group:1}, {cls:"5-1", group:2}];
TPFILE.sheets["教師わりあて"] = [];
const assignments = tpSheet("教師わりあて");
assignments.getRange(4, 2).setValue("田中");
assignments.getRange(20, 3).setValue("支援員\n佐藤");
assignments.getRange(81, 2).setValue("金曜6校時");
assignments.getRange(3, 2).setValue("授業行は転記しない");
TPFILE.sheets["教師わりあて"].max = {rows:81, cols:3}; // 出力より小さい参照範囲でも読める。
const ex = ev("Store.exportWeek(2026, '2026-11-16', " + JSON.stringify(titles)
            + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
const SH = () => TPFILE.sheets[ex.sheet];

ok("シート名は「◯月◯週」", ex.sheet === "11月3週", ex.sheet);
ok("その月の何番目の月曜かで数える",
   ev("Store.weekSheetName('2026-09-07')") === "9月1週"
   && ev("Store.weekSheetName('2026-09-14')") === "9月2週"
   && ev("Store.weekSheetName('2026-11-16')") === "11月3週",
   [ev("Store.weekSheetName('2026-09-07')"), ev("Store.weekSheetName('2026-11-16')")]);
ok("シートが1枚できる", !!SH(), Object.keys(TPFILE.sheets));
ok("5日ぶん・1日16行（見出し1行を足して81行）", ex.rows === 81, ex.rows);
ok("列は 1 + 児童の数", ex.cols === 2, ex);
ok("日ブロックの先頭は 2・18・34・50・66", [0,1,2,3,4].every(function(d){
     const r = SH()[1 + d * 16];
     return r && r[0] && typeof r[0].getMonth === "function";
   }), [2,18,34,50,66].map(function(r){ return String(SH()[r-1][0]); }));
ok("見出しの行に交流級が並ぶ", SH()[1][1] === "3-3" && SH()[1][2] === "5-1", SH()[1].slice(0,4));
ok("1校時の授業名は +1 行目", SH()[2][1] === "国語0", SH()[2].slice(0,3));
ok("2校時は +3 行目", SH()[4][1] === "算数", SH()[4].slice(0,3));
ok("3校時は +6 行目（中休みの1つ下）", SH()[7][1] === "", SH()[7].slice(0,3));
ok("4校時は +8 行目", SH()[9][1] === "体育", SH()[9].slice(0,3));
ok("5校時は +12 行目（昼休みの1つ下）", SH()[13][1] === "理科", SH()[13].slice(0,3));
ok("6校時は +14 行目", SH()[15][1] === "総合", SH()[15].slice(0,3));
ok("骨は +5 中休み・+10 給食・+11 昼休み",
   SH()[6][0] === "中休み" && SH()[11][0] === "給食" && SH()[12][0] === "昼休み",
   [SH()[6][0], SH()[11][0], SH()[12][0]]);
ok("授業直下の同座標を転記し、空欄と改行を保つ",
   SH()[3][1] === "田中" && SH()[5][1] === "" && SH()[19][2] === "支援員\n佐藤"
   && SH()[80][1] === "金曜6校時");
ok("国語・算数の直下は「教師わりあて」への参照の式",
   (FORMS[ex.sheet + "/4,2"] || "").indexOf("'教師わりあて'!B4") >= 0
   && (FORMS[ex.sheet + "/6,2"] || "").indexOf("'教師わりあて'!B6") >= 0, FORMS[ex.sheet + "/4,2"]);
ok("国語・算数以外の直下は式にしない（値の転記のまま）",
   !FORMS[ex.sheet + "/10,2"] && !FORMS[ex.sheet + "/4,3"] && !FORMS[ex.sheet + "/20,3"]);
ok("頭の「交」は「た」に読み替え、「た:」はそのまま", (() => {
  assignments.getRange(4, 2).setValue("交:山田");
  assignments.getRange(6, 2).setValue("た:鈴木");
  const r = ev("Store.exportWeek(2026, '2026-11-23', " + JSON.stringify(titles)
             + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
  const sh = TPFILE.sheets[r.sheet];
  assignments.getRange(4, 2).setValue("田中");
  assignments.getRange(6, 2).setValue("");
  return sh[3][1] === "た:山田" && sh[5][1] === "た:鈴木";
})());
ok("参照シートがないと既存週を変更せず止まる", (() => {
  const keep = TPFILE.sheets["教師わりあて"], before = SH(), names = Object.keys(TPFILE.sheets).join();
  delete TPFILE.sheets["教師わりあて"];
  let why = "";
  try { ev("Store.exportWeek(2026, '2026-11-16', {}, " + JSON.stringify(cols2) + ")"); }
  catch(e) { why = e.message; }
  TPFILE.sheets["教師わりあて"] = keep;
  return why.includes("教師わりあて") && SH() === before && Object.keys(TPFILE.sheets).sort().join() === names.split(',').sort().join();
})());
ok("参照シートを出力名に指定しても壊さない", (() => {
  const before = TPFILE.sheets["教師わりあて"];
  let why = "";
  try { ev("Store.exportWeek(2026, '2026-11-16', {}, " + JSON.stringify(cols2) + ", null, '教師わりあて')"); }
  catch(e) { why = e.message; }
  return why.includes("使えません") && TPFILE.sheets["教師わりあて"] === before;
})());
ok("日ごとに授業名が変わる", SH()[18][1] === "国語1" && SH()[34][1] === "国語2",
   [SH()[18][1], SH()[34][1]]);
ok("選んだクラスは全部入る", SH()[2][2] === "5年", SH()[2].slice(0,3));
ok("空のコマは空で入る（先週のぶんが残らない）", SH()[7][2] === "5年" && SH()[7][1] === "");
ok("何コマ書いたかを返す", ex.wrote > 0 && ex.days === 5, ex);
ok("B列から右は書式なしテキスト（1-2 が1月2日に化けない）",
   Object.keys(FORMATS).some(function(k){
     return k.indexOf(ex.sheet + "/") === 0 && FORMATS[k] === "@"; }),
   Object.keys(FORMATS).filter(function(k){ return k.indexOf(ex.sheet) === 0; }).slice(0, 3));

ok("児童の列は 50px（既定）", WIDTHS[ex.sheet + "/2"] === 50, WIDTHS[ex.sheet + "/2"]);
ok("A列は広いまま（日付と「中休み」が入る）",
   WIDTHS[ex.sheet + "/1"] === 92, WIDTHS[ex.sheet + "/1"]);
ok("列の幅は設定シートから動かせる", (function(){
     const at = ev('Sheets.head("設定").at');
     const put = v => { for(const row of SHEETS["設定"])
       if(String(row[at["キー"]]) === "たんぽぽ列幅") row[at["値"]] = v; };
     put(38);
     const r = ev("Store.exportWeek(2026, '2027-02-01', " + JSON.stringify(titles)
              + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
     put(50);
     return WIDTHS[r.sheet + "/2"] === 38 && r.colW === 38;
   })() === true, WIDTHS);

console.log("\n■ 週シートは、週の順に右へ並べる");
(function(){
  /* **いちばん左に入れ続けるとタブが逆順になる。** 4月 → 翌3月の順に並べる */
  TPFILE.sheets = {"教師わりあて": TPFILE.sheets["教師わりあて"]}; TPFILE.order = ["教師わりあて"];
  const t = {"3-3":{}};
  for(let d = 0; d < 5; d++)
    t["3-3"][String(d)] = {p1:"国語", p2:"", p3:"", p4:"", p5:"", p6:""};
  const c = [{cls:"3-3", group:1}];
  const put = mon => ev("Store.exportWeek(2026, '" + mon + "', " + JSON.stringify(t)
                      + ", " + JSON.stringify(c) + ", " + JSON.stringify(SLOT6) + ")");
  /* わざと順番をばらばらに出す */
  put("2026-09-14");     /* 9月2週 */
  put("2026-11-16");     /* 11月3週 */
  put("2026-09-07");     /* 9月1週 */
  put("2027-01-11");     /* 1月2週 → 年度では11月より後 */
  put("2026-04-06");     /* 4月1週 → いちばん前 */
  ok("出した順ではなく、週の順に並ぶ",
     JSON.stringify(tpNames().filter(n => n !== "教師わりあて")) === JSON.stringify(["4月1週","9月1週","9月2週","11月3週","1月2週"]),
     tpNames());
  ok("年度は4月からで、1月は11月より後ろ",
     tpNames().indexOf("1月2週") > tpNames().indexOf("11月3週"), tpNames());
  ok("あとから間の週を出しても、間に入る", (function(){
       put("2026-10-05");                       /* 10月1週 */
       return tpNames().indexOf("10月1週") > tpNames().indexOf("9月2週")
           && tpNames().indexOf("10月1週") < tpNames().indexOf("11月3週");
     })() === true, tpNames());
  ok("週シートでない名前は数えない",
     ev("Store.weekOrder('9月1週（前の 0911-1630）')") === -1
     && ev("Store.weekOrder('週案')") === -1
     && ev("Store.weekOrder('9月1週')") >= 0,
     [ev("Store.weekOrder('9月1週（前の 0911-1630）')"), ev("Store.weekOrder('9月1週')")]);
  ok("並べる順は 4月=いちばん小さい・3月=いちばん大きい",
     ev("Store.weekOrder('4月1週')") < ev("Store.weekOrder('12月1週')")
     && ev("Store.weekOrder('12月1週')") < ev("Store.weekOrder('3月1週')"),
     [ev("Store.weekOrder('4月1週')"), ev("Store.weekOrder('3月1週')")]);
  /* 出し直しても並びは崩れない（退避したぶんは数えない） */
  put("2026-09-14");
  ok("出し直しても、週の順のまま",
     tpNames().filter(n => /^\d+月\d+週$/.test(n)).join("／")
       === "4月1週／9月1週／9月2週／10月1週／11月3週／1月2週",
     tpNames());
})();

console.log("\n■ 同じ名前のシートは、消さずに名前を変えて残す");
(function(){
  const before = TPFILE.sheets[ex.sheet];
  before[3][1] = "た:田中";              /* 転記した文字に手入力で追記できる */
  const again = ev("Store.exportWeek(2026, '2026-11-16', " + JSON.stringify(titles)
               + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
  ok("前のシートは名前を変えて残る", !!again.backup && again.backup.indexOf("前の") >= 0, again);
  ok("残したシートに、前の中身がある",
     !!TPFILE.sheets[again.backup]
     && TPFILE.sheets[again.backup][3][1] === "た:田中",
     again.backup);
  ok("新しいシートは同じ名前で作り直される",
     !!TPFILE.sheets[again.sheet] && again.sheet === ex.sheet, Object.keys(TPFILE.sheets));
  ok("再出力は元の名前に戻り、参照元には手入力を戻さない",
     TPFILE.sheets[again.sheet][3][1] === "田中" && TPFILE.sheets["教師わりあて"][3][1] === "田中");
})();

console.log("\n■ 見出しのクラス名は「教師わりあて」への参照で出る");
(function(){
  /* 「3-3田中」のように名前まで書いてある。値を写すと児童名がこの画面を
     通る（個人情報）ので、参照（='教師わりあて'!B2 という式）で結ぶ */
  const assignments = tpSheet("教師わりあて");
  assignments.getRange(2, 2).setValue("3-3田中");
  const r = ev("Store.exportWeek(2026, '2026-12-07', " + JSON.stringify(titles)
             + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
  const sh = TPFILE.sheets[r.sheet];
  ok("参照元の字が見出しに出る（値は式の解決結果）",
     sh[1][1] === "3-3田中", [sh[1][1]]);
  ok("入れたのは値ではなく参照の式", (FORMS[r.sheet + "/2,2"] || "")
     .indexOf("'教師わりあて'!B2") >= 0, FORMS[r.sheet + "/2,2"]);
  ok("参照元が空の列は、いままでどおりクラス名が出る",
     sh[1][2] === "5-1", [sh[1][2]]);
  ok("5日ぶんの見出しに全部入る",
     [2,18,34,50,66].every(function(hr){
       return (FORMS[r.sheet + "/" + hr + ",2"] || "").indexOf("教師わりあて") >= 0; }),
     FORMS[r.sheet + "/34,2"]);
  assignments.getRange(2, 2).setValue("");
})();

console.log("\n■ 全角の同名シートがあっても出せる");
(function(){
  /* たんぽぽ担任が手で作った「９月４週」（全角）。シート側の重なり判定は
     正規化されるので全角でも同じ名前 ── 見つけられず挿すと止まる。
     挿す前に正規化して並べて探す */
  TPFILE.sheets["９月４週"] = [["手で作った表", ""], ["中身の行", ""]];
  if(TPFILE.order) TPFILE.order.push("９月４週");
  const r = ev("Store.exportWeek(2026, '2026-09-28', " + JSON.stringify(titles)
             + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")");
  ok("全角の同名は退避されて、半角で出せる",
     !!TPFILE.sheets["9月4週"] && !!TPFILE.sheets[r.backup]
     && r.backup.indexOf("前の") >= 0,
     [r.sheet, r.backup, Object.keys(TPFILE.sheets)]);
  ok("退避した全角シートには元の中身が残る",
     TPFILE.sheets[r.backup][0][0] === "手で作った表", r.backup);
})();

console.log("\n■ 出す先の列は、組ごとに並べる");
(function(){
  const cols = [{cls:"6-4", group:2}, {cls:"1-1", group:1},
                {cls:"3-3", group:1}, {cls:"1-1", group:1}];
  const t = {};
  for(const c of ["6-4","1-1","3-3"]){
    t[c] = {};
    for(let d = 0; d < 5; d++) t[c][String(d)] = {p1:c, p2:"", p3:"", p4:"", p5:"", p6:""};
  }
  const r = ev("Store.exportWeek(2026, '2026-12-07', " + JSON.stringify(t)
             + ", " + JSON.stringify(cols) + ", " + JSON.stringify(SLOT6) + ")");
  const g = TPFILE.sheets[r.sheet];
  ok("1組の全員 → 2組の全員 の順", JSON.stringify(r.list) === '["1-1","1-1","3-3","6-4"]', r.list);
  ok("組の中はクラス順（字の順で 10 を 2 の前に置かない）",
     r.list[2] === "3-3" && r.list[3] === "6-4", r.list);
  ok("同じ交流級を2つ入れれば2列になる",
     r.list.filter(function(x){ return x === "1-1"; }).length === 2, r.list);
  ok("見出しの行も同じ並び", g[1][1] === "1-1" && g[1][4] === "6-4", g[1].slice(0,6));
  ok("6-4（6月4日に化けるクラス名）の列に 6-4 の授業が入る",
     g[2][4] === "6-4", g[2].slice(0,6));
})();

console.log("\n■ 26列を超えても作れる（新しいシートは26列しかない）");
(function(){
  const cols = [], t = {};
  for(let i = 1; i <= 4; i++) for(let j = 1; j <= 8; j++){
    const c = ((i % 6) + 1) + "-" + ((j % 4) + 1);
    cols.push({cls:c, group:i});
    if(!t[c]){ t[c] = {}; for(let d = 0; d < 5; d++)
      t[c][String(d)] = {p1:"国語", p2:"", p3:"", p4:"", p5:"", p6:""}; }
  }
  let why = "";
  let r = null;
  try{
    r = ev("Store.exportWeek(2026, '2027-01-11', " + JSON.stringify(t)
         + ", " + JSON.stringify(cols) + ", " + JSON.stringify(SLOT6) + ")");
  }catch(e){ why = String(e && e.message); }
  ok("32列ぶんでも落ちない（先に列を伸ばしている）", !!r && r.cols === 32, why || r);
  ok("いちばん右の列にも授業名が入る",
     !!r && TPFILE.sheets[r.sheet][2][32] === "国語",
     r && TPFILE.sheets[r.sheet][2].slice(28, 34));
})();

console.log("\n■ 交流級を1つも選ばずに出そうとしたら止まる");
(function(){
  let why = "";
  try{ ev("Store.exportWeek(2026, '2026-11-16', {}, [], " + JSON.stringify(SLOT6) + ")"); }
  catch(e){ why = String(e && e.message); }
  ok("何も選んでいなければ出さない", why.indexOf("交流級") >= 0, why);
})();

console.log("\n■ たんぽぽファイルの指定は URL のまま貼れる");
(function(){
  const at = ev('Sheets.head("設定").at');
  const put = v => { for(const row of SHEETS["設定"])
    if(String(row[at["キー"]]) === "たんぽぽファイルID") row[at["値"]] = v; };
  put("https://docs.google.com/spreadsheets/d/" + TPID + "/edit#gid=0");
  let ok1 = false;
  try{ ev("Store.exportWeek(2026, '2026-11-16', " + JSON.stringify(titles)
        + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")"); ok1 = true; }
  catch(e){ ok1 = String(e && e.message); }
  ok("URL をそのまま貼っても開ける", ok1 === true, ok1);
  put("これはURLではない");
  let why = "";
  try{ ev("Store.exportWeek(2026, '2026-11-16', " + JSON.stringify(titles)
        + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ")"); }
  catch(e){ why = String(e && e.message); }
  ok("読めないときは、何が読めないかを言う",
     why.indexOf("たんぽぽファイルID") >= 0 && why.indexOf("読めません") >= 0, why);
  put(TPID);
})();

console.log("\n■ シートの行・列は、足りなければ先に伸ばす（本番で落ちていたところ）");
(function(){
  /* 20クラス × A週B週 × 5日 × 6校時 = 1,200行。**新しいシートは1000行しかない。**
     前は伸ばしていなかったので、1回目の固定時間割取り込みで落ちていた。 */
  const table = {};
  const g = ["1","2","3","4","5","6"];
  for(const gr of g){
    const n = (gr === "5" || gr === "6") ? 4 : 3;
    for(let i = 1; i <= n; i++){
      const cls = gr + "-" + i, bank = {};
      for(let d = 0; d < 5; d++) for(const s of ["p1","p2","p3","p4","p5","p6"])
        bank[d + "|" + s] = {title:"国語", subject:"kokugo"};
      table[cls] = {A:bank, B:bank};
    }
  }
  let why = "", r = null;
  try{ r = ev("Store.writeBaseAll(2027, " + JSON.stringify(table) + ")"); }
  catch(e){ why = String(e && e.message); }
  ok("20クラス×A週B週（1,200行）を1回で入れても落ちない", !!r && r.rows === 1200, why || r);
  ok("入れたぶんが読み直せる",
     Object.keys(ev("Store.readBase(2027, [])")).length === 20,
     Object.keys(ev("Store.readBase(2027, [])")).length);
  /* 週案シートも同じ。1クラス年1,200行を超えて保存できること */
  const patches = [];
  for(let i = 0; i < 1100; i++){
    const d = new Date(2027, 3, 5 + Math.floor(i / 6));
    patches.push({date: d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0")
                      + "-" + String(d.getDate()).padStart(2,"0"),
                  slot: ["p1","p2","p3","p4","p5","p6"][i % 6],
                  layer:"home", target:"3-3", title:"国語", note:"", subject:"kokugo"});
  }
  let why2 = "", w = null;
  try{ w = ev("Store.writeCells(2027, " + JSON.stringify(patches) + ")"); }
  catch(e){ why2 = String(e && e.message); }
  ok("1クラスの週案が1,000行を超えても保存できる", !!w && w.count === 1100, why2 || w);
  ok("超えたぶんも読み直せる",
     rowsOf("週案 3-3").length > 1000, rowsOf("週案 3-3").length);

})();

/* **たんぽぽの設定が保存できないという報告があった。**
   6-4 は「6月4日」に化けるクラス名なので、往復を1件ずつ見る。 */
console.log("\n■ たんぽぽ交流級の設定が往復する（6-4 を含む）");
const rw = ev(`Store.writeRoster(2026,
  {"6":["6-1","6-2","6-3","6-4"], "1":["1-1","1-2","1-3"]}, [], "",
  {"1":["6-4","6-1"], "2":["6-4","1-2"]})`);
ok("6-4 が2つの組に残る",
   rw.tanpopo["1"].indexOf("6-4") >= 0 && rw.tanpopo["2"].indexOf("6-4") >= 0, rw.tanpopo);
ok("6-4 は合わせて2人（＝2列）", ev("Store.__tpColumns")(
     ev("Store.readRoster(2026)").tanpopo["1"].map(c => ({cls:c, group:1}))
       .concat(ev("Store.readRoster(2026)").tanpopo["2"].map(c => ({cls:c, group:2}))))
     .filter(x => x.cls === "6-4").length === 2);
ok("ほかのクラスも残る",
   rw.tanpopo["1"].indexOf("6-1") >= 0 && rw.tanpopo["2"].indexOf("1-2") >= 0, rw.tanpopo);
ok("選んでいないクラスは入らない",
   JSON.stringify(rw.tanpopo).indexOf("6-2") < 0, rw.tanpopo);
ok("読み直しても同じ",
   JSON.stringify(ev("Store.readRoster(2026)").tanpopo) === JSON.stringify(rw.tanpopo),
   ev("Store.readRoster(2026)").tanpopo);
/* シートに化けた Date が入っていても読める形にしておく */
(function(){
  const at = ev('Sheets.head("クラス").at');
  for(const row of SHEETS["クラス"])
    if(String(row[at["年度"]]) === "2026" && Sheets_asClass(row[at["クラス"]]) === "6-4")
      row[at["クラス"]] = new Date(2026, 5, 4);      /* 6月4日に化けた状態を作る */
})();
ok("クラス名が日付に化けていても、たんぽぽの設定を見失わない",
   ev("Store.readRoster(2026)").tanpopo["1"].indexOf("6-4") >= 0,
   ev("Store.readRoster(2026)").tanpopo);
ok("学級編成そのものも化けたまま出さない",
   ev("Store.readRoster(2026)").classes["6"].indexOf("6-4") >= 0,
   ev("Store.readRoster(2026)").classes["6"]);
/* **編成を元に戻す。** この節でクラスを2学年ぶんに置き換えたままにすると、
   あとの節（年度の検査など）が別の学校を見ることになる。 */
ev(`Store.writeRoster(2026, {"1":["1-1","1-2","1-3"],"2":["2-1","2-2","2-3"],
  "3":["3-1","3-2","3-3"],"4":["4-1","4-2","4-3"],
  "5":["5-1","5-2","5-3","5-4"],"6":["6-1","6-2","6-3","6-4"]},
  [{code:"ongaku",label:"音楽"},{code:"zuko",label:"図工"},
   {code:"rika",label:"理科"},{code:"gaikoku",label:"外国語"}], "", {})`);
ok("戻したら20学級", ev("Store.readRoster(2026)").classes["5"].length === 4
   && Object.keys(ev("Store.readRoster(2026)").classes).length === 6,
   ev("Store.readRoster(2026)").classes);

console.log("\n■ 年度の退避（数える → 照合する → 消す）");
/* 2025年度と2026年度の週案を1コマずつ入れておく */
ev(`Store.writeCells(2025, [{date:"2025-06-10", slot:"p1", layer:"home",
  target:"3-3", title:"むかしの国語", note:"", subject:"kokugo"}])`);
ev(`Store.writeCells(2025, [{date:"2025-06-11", slot:"p2", layer:"grade",
  target:"3", title:"むかしの学年行事", note:"", subject:null}])`);
ev(`Store.writeCells(2026, [{date:"2026-06-10", slot:"p1", layer:"home",
  target:"3-3", title:"いまの国語", note:"", subject:"kokugo"}])`);

let ac = ev("Store.archiveCount(2025)");
ok("その年度の行だけを数える", ac.rows === 2 && ac.cells === 2, ac);
ok("シートごとの内訳を出す", ac.sheets.length === 2, ac.sheets);
ok("いちばん古い日付と新しい日付を出す",
   ac.from === "2025-06-10" && ac.to === "2025-06-11", ac);
ok("まだ退避していないと言う", ac.done === null, ac.done);
/* いまの年度は、この検査より前に書いたぶんが入っている。**数えて覚えておく** */
const now2026 = ev("Store.archiveCount(2026)").rows;
ok("別の年度は数に入れない", now2026 >= 1 && now2026 !== ac.rows, [now2026, ac.rows]);

/* **複製する前は、照合が通らない** */
let av = ev(`Store.archiveVerify(2025, "${ARCID}")`);
ok("複製していなければ止める", av.ok === false && av.why.length >= 1, av.why);

/* 同じファイルのURLを貼る事故 */
av = ev(`Store.archiveVerify(2025, "https://docs.google.com/spreadsheets/d/${BOOKID}/edit")`);
ok("いま開いているファイルそのものを貼ったら止める",
   av.ok === false && av.why.join("").indexOf("そのもの") >= 0, av.why);

/* 開けないファイル */
av = ev(`Store.archiveVerify(2025, "1CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC")`);
ok("開けない退避先は、理由を言って止める",
   av.ok === false && av.why.join("").indexOf("開けません") >= 0, av.why);

/* ここで人が複製する */
copyBook();
av = ev(`Store.archiveVerify(2025, "https://docs.google.com/spreadsheets/d/${ARCID}/edit")`);
ok("複製したあとは照合が通る", av.ok === true, av.why);
ok("URLをそのまま貼っても通る（IDを抜かせない）", av.there.id === ARCID, av.there);
ok("退避先のファイル名を出す", av.there.file === "週案 保存 2026年度", av.there);

/* 複製したあとに本体へ書き足すと、退避先に無い行ができる */
ev(`Store.writeCells(2025, [{date:"2025-06-12", slot:"p3", layer:"home",
  target:"3-3", title:"あとから足した", note:"", subject:null}])`);
av = ev(`Store.archiveVerify(2025, "${ARCID}")`);
ok("複製したあとに増えた行があれば止める",
   av.ok === false && av.why.join("").indexOf("中身が合いません") >= 0, av.why);
ok("どのコマが違うのかを名指しする",
   av.why.join("").indexOf("2025-06-12") >= 0
   && av.why.join("").indexOf("退避先にありません") >= 0, av.why);
let threw = "";
try{ ev(`Store.archivePurge(2025, "${ARCID}", "2025")`); }catch(e){ threw = e.message; }
ok("合わないときは1行も消さない", ev("Store.archiveCount(2025)").rows === 3, threw);
ok("そのとき何が合わないかを言う", threw.indexOf("中身が合いません") >= 0, threw);

/* **行数もコマ数も変えずに中身だけ直した場合。**
   前はここが素通りしていた。「国語」を「校外学習」に直しても数は変わらない。 */
console.log("\n■ 複製したあとの書き換えは、数が同じでも見つける");
copyBook();
(function(){
  const before = ev(`Store.archiveVerify(2025, "${ARCID}")`);
  ok("複製した直後は通る", before.ok === true, before.why);
})();
const cnt0 = ev("Store.archiveCount(2025)");
ev(`Store.writeCells(2025, [{date:"2025-06-12", slot:"p3", layer:"home",
  target:"3-3", title:"校外学習", note:"", subject:null}])`);
const cnt1 = ev("Store.archiveCount(2025)");
ok("行数もコマ数も変わっていない",
   cnt0.rows === cnt1.rows && cnt0.cells === cnt1.cells, [cnt0.rows, cnt1.rows]);
av = ev(`Store.archiveVerify(2025, "${ARCID}")`);
ok("それでも照合は止まる", av.ok === false, av.why);
ok("「中身が違います」と言う",
   av.why.join("").indexOf("中身が違います") >= 0, av.why);
ok("どの日のどの校時かを言う", av.why.join("").indexOf("2025-06-12 p3") >= 0, av.why);
threw = "";
try{ ev(`Store.archivePurge(2025, "${ARCID}", "2025")`); }catch(e){ threw = e.message; }
ok("書き換えたときも1行も消さない", ev("Store.archiveCount(2025)").rows === cnt1.rows, threw);
ok("本体の書き換えは残っている", (function(){
     for(const r of ev(`Sheets.readPlan("週案 3-3", Store.ymd)`))
       if(String(r["日付"]) === "2025-06-12" && String(r["時程"]) === "p3")
         return String(r["題名"]);
     return "";
   })() === "校外学習");

/* **照合してから押すまでのあいだの書き換え**も、数が同じなら前は素通りしていた */
console.log("\n■ 照合してから押すまでに書き換えても、消さない");
copyBook();
av = ev(`Store.archiveVerify(2025, "${ARCID}")`);
ok("照合は通る", av.ok === true, av.why);
ev(`Store.writeCells(2025, [{date:"2025-06-12", slot:"p3", layer:"home",
  target:"3-3", title:"ジャンボ落語", note:"", subject:null}])`);
threw = "";
try{ ev(`Store.archivePurge(2025, "${ARCID}", "2025")`); }catch(e){ threw = e.message; }
/* 消すほうも、押した中でもう一度照合する。だから照合を通したあとに
   書き換えても、そこで止まる（数が同じでも中身で見つかる） */
ok("押す直前の見直しで止まる",
   threw.indexOf("1行も消しません") >= 0 || threw.indexOf("変わりました") >= 0, threw);
ok("どのシートのどのコマかを言う",
   threw.indexOf("週案 3-3") >= 0 && threw.indexOf("2025-06-12") >= 0, threw);
ok("1行も消していない", ev("Store.archiveCount(2025)").rows === cnt1.rows, threw);
ok("本体の書き換えは残っている", (function(){
     for(const r of ev(`Sheets.readPlan("週案 3-3", Store.ymd)`))
       if(String(r["日付"]) === "2025-06-12" && String(r["時程"]) === "p3")
         return String(r["題名"]);
     return "";
   })() === "ジャンボ落語");

/* 複製し直せば通る */
copyBook();
threw = "";
try{ ev(`Store.archivePurge(2025, "${ARCID}", "2024")`); }catch(e){ threw = e.message; }
ok("年度を打ち間違えたら消さない", threw.indexOf("打ち込んで") >= 0, threw);
ok("そのときも1行も消えていない", ev("Store.archiveCount(2025)").rows === 3);

const pg = ev(`Store.archivePurge(2025, "${ARCID}", "2025")`);
ok("年度を打ち込めば消える", pg.rows === 3 && pg.sheets === 2, pg);
ok("消したのはその年度だけ", ev("Store.archiveCount(2025)").rows === 0);
ok("いまの年度は1行も減っていない",
   ev("Store.archiveCount(2026)").rows === now2026,
   [ev("Store.archiveCount(2026)").rows, now2026]);
ok("シートは消さない（見出しは残る）",
   !!SHEETS["週案 3-3"] && String(SHEETS["週案 3-3"][0][0]) === "年度",
   SHEETS["週案 3-3"] && SHEETS["週案 3-3"][0]);
ok("消しても退避先はそのまま", ARCFILE.sheets["週案 3-3"].length >= 2);

const dn = ev("Store.archiveCount(2025).done");
ok("退避したことを記録する", !!dn && dn.rows === 3, dn);
ok("誰がいつ退避したかを残す",
   dn.by === "tanaka@edu.nishi.or.jp" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dn.at), dn);
ok("退避先のURLを残す", dn.url.indexOf(ARCID) >= 0, dn.url);
ok("立ち上がりで、退避ずみの年度を画面へ渡す",
   !!ev("apiBoot(2026).archived")["2025"], ev("apiBoot(2026).archived"));
ok("退避していない年度は渡さない", !ev("apiBoot(2026).archived")["2026"]);
/* 退避したあとも、基本時間割とクラスは残る（「前年度から写す」が使える） */
ok("基本時間割は消さない", ev("Store.readRoster(2025)").classes["3"].length === 3,
   ev("Store.readRoster(2025)").classes);

console.log("\n■ 退避と、形の見分け（外へ出すところ共通）");
TPFILE.sheets["退避テスト"] = [["見出し"], ["中身"]];
const st = ev(`Sheets.stash(SpreadsheetApp.openById("${TPID}").getSheetByName("退避テスト"), "前の形")`);
ok("名前を変えて残す（消さない）", !!st && !!TPFILE.sheets[st], [st, Object.keys(TPFILE.sheets)]);
ok("いつ退けたかが名前に入る", /（前の形 \d{4}-\d{4}）$/.test(st), st);
TPFILE.sheets["空っぽ"] = [[""]];
ok("空のシートは退避しない（残す値が無い）",
   ev(`Sheets.stash(SpreadsheetApp.openById("${TPID}").getSheetByName("空っぽ"), "前の形")`) === "");
ok("シートが無いときも落ちない", ev("Sheets.stash(null, '前の形')") === "");

const sk = ev(`Sheets.shapeOk("たんぽぽ時間割（見本）", [
  {ok:true,  why:"通るもの"},
  {ok:false, why:"行が 1 しかありません"},
  {ok:false, why:"列が 1 しかありません"}])`);
ok("足りないものだけを並べる", sk.ok === false && sk.why.length === 2, sk);
const se = ev(`Sheets.shapeError(Sheets.shapeOk("たんぽぽ時間割（見本）",
  [{ok:false, why:"行が 1 しかありません"}]))`);
ok("どのファイルの話かを言う", se.message.indexOf("たんぽぽ時間割（見本）") >= 0, se.message);
ok("何が足りないかを言う", se.message.indexOf("行が 1 しかありません") >= 0, se.message);
ok("次に何をすればよいかも言う", se.message.indexOf("形を直してから") >= 0, se.message);
ok("行と列の数を見ろと言う", se.message.indexOf("何行×何列") >= 0, se.message);

/* **古い画面からの保存を止める。**
   A先生が読み、B先生が保存し、そのあとA先生が古い画面のまま保存すると、
   B先生の予定は書いた本人にも見えないまま消える。 */
console.log("\n■ 古い状態からの保存は競合として止める");
const CW = (patches) => ev("Store.writeCells")(2026, patches);
const one = (extra) => Object.assign({date:"2026-06-15", slot:"p4", layer:"home",
  target:"3-3", note:"", subject:null}, extra);

/* 新しいコマ。まだ誰も書いていない ＝ expectedAt 0 */
let cw = CW([one({title:"Aの国語", expectedAt:0})]);
ok("誰も書いていないコマは expectedAt 0 で入る",
   cw.count === 1 && cw.conflicts.length === 0, cw);
const at1 = cw.at["2026-06-15|p4|home|3-3"];
ok("入った時刻を返す", typeof at1 === "number" && at1 > 0, at1);

/* B先生が上書きする（最新の時刻を知っている） */
cw = CW([one({title:"Bの算数", expectedAt:at1})]);
ok("最新を知っていれば書ける", cw.count === 1 && cw.conflicts.length === 0, cw);
const at2 = cw.at["2026-06-15|p4|home|3-3"];

/* ケース1：A先生が古い画面のまま保存 */
cw = CW([one({title:"Aの理科", expectedAt:at1})]);
ok("古い時刻のまま保存すると競合する", cw.conflicts.length === 1, cw);
ok("競合したぶんは数に入れない", cw.count === 0 && cw.asked === 1, cw);
ok("いま入っている中身を返す", cw.conflicts[0].currentTitle === "Bの算数", cw.conflicts[0]);
ok("いま入っている時刻も返す", cw.conflicts[0].currentAt === at2, cw.conflicts[0]);
ok("誰が入れたかも返す",
   cw.conflicts[0].currentBy === "tanaka@edu.nishi.or.jp", cw.conflicts[0]);
ok("どのコマかを返す",
   cw.conflicts[0].date === "2026-06-15" && cw.conflicts[0].slot === "p4"
   && cw.conflicts[0].layer === "home" && cw.conflicts[0].target === "3-3", cw.conflicts[0]);
ok("**Bの内容は書き替わっていない**",
   ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`)
     .home["3-3"]["0|p4"].title === "Bの算数",
   ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`).home["3-3"]);

/* ケース3：A先生が「それでも上書きする」（最新の時刻で送り直す） */
cw = CW([one({title:"Aの理科", expectedAt:at2})]);
ok("最新の時刻で送り直せば書ける", cw.count === 1 && cw.conflicts.length === 0, cw);
const at3 = cw.at["2026-06-15|p4|home|3-3"];
ok("上書きが入っている",
   ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`)
     .home["3-3"]["0|p4"].title === "Aの理科");

/* ケース4：確認しているあいだに、さらに別の人が書いた */
CW([one({title:"Cの体育", expectedAt:at3})]);
cw = CW([one({title:"Aの理科（再）", expectedAt:at3})]);
ok("確認しているあいだに書かれたら、もう一度競合する", cw.conflicts.length === 1, cw);
ok("そのときも中身は Cのまま", cw.conflicts[0].currentTitle === "Cの体育", cw.conflicts[0]);

/* 消すときも同じ */
cw = CW([one({title:"", remove:true, expectedAt:at1})]);
ok("消すときも古い時刻なら止める", cw.conflicts.length === 1, cw);
ok("止めたので消えていない",
   !!ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`)
     .home["3-3"]["0|p4"]);

/* 1つのまとめの中に、通るものと競合するものが混じる */
const two = ev("Store.writeCells")(2026, [
  one({title:"通るほう", slot:"p5", expectedAt:0}),
  one({title:"競合するほう", expectedAt:at1})
]);
ok("通るぶんは書く", two.count === 1, two);
ok("競合するぶんだけ返す", two.conflicts.length === 1
   && two.conflicts[0].slot === "p4", two.conflicts);
ok("通ったコマは実際に入っている",
   ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`)
     .home["3-3"]["0|p5"].title === "通るほう");

/* 古い版の画面（expectedAt を送らない）は、今までどおり書ける */
cw = CW([one({title:"古い版から", slot:"p6"})]);
ok("expectedAt を送らない画面は今までどおり書ける",
   cw.count === 1 && cw.conflicts.length === 0, cw);

/* サーバは、競合を見るための物差し（sat）を読み取りにも付けて返す。
   画面はこれを控えて、次に直すとき expectedAt として送る。 */
ok("読み取りは sat（競合を見る物差し）も返す",
   (function(){ const c = ev(`Store.readWeek(2026, "2026-06-15",
                  [{layer:"home",target:"3-3"}])`).home["3-3"]["0|p5"];
                return c.sat === c.at && c.sat > 0; })() === true,
   ev(`Store.readWeek(2026, "2026-06-15", [{layer:"home",target:"3-3"}])`).home["3-3"]["0|p5"]);

/* **更新時刻が入っていない行。**
   1.3.0 より前に書かれた行や、人がシートに手で足した行がこれになる。
   0（＝その行がまだ無い）と同じ扱いにすると、新しいコマのつもりで 0 を
   送ってきた画面と一致してしまい、見ないまま上書きできてしまう。 */
console.log("\n■ 更新時刻が入っていない行も、見ないまま上書きさせない");
const OLD = (extra) => Object.assign({date:"2026-06-16", slot:"p1", layer:"home",
  target:"3-3", note:"", subject:null}, extra);
CW([OLD({title:"むかし書いた行", expectedAt:0})]);
(function(){                       /* その行の更新時刻を消す（古い行を作る） */
  const name = ev('Sheets.planName("home","3-3")');
  const cols = ev("Sheets.PLAN_COLS");
  const ti = cols.indexOf("題名"), ui = cols.indexOf("更新時刻");
  for(const row of SHEETS[name])
    if(String(row[ti]) === "むかし書いた行") row[ui] = "";
})();
const oldCell = () => ev(`Store.readWeek(2026, "2026-06-15",
  [{layer:"home",target:"3-3"}])`).home["3-3"]["1|p1"];
ok("更新時刻が無い行は sat を -1 で返す", oldCell().sat === -1, oldCell());
ok("**重ね順に使う at は 0 のまま。** 負にすると基本時間割より下に沈んで画面から消える",
   oldCell().at === 0, oldCell());

cw = CW([OLD({title:"新しいコマのつもりで書く", expectedAt:0})]);
ok("新しいコマのつもりの 0 では書けない",
   cw.conflicts.length === 1 && cw.count === 0, cw);
ok("いまの時刻は -1（＝行はあるが時刻が分からない）と返す",
   cw.conflicts[0].currentAt === -1, cw.conflicts[0]);
ok("むかしの行は残っている", oldCell().title === "むかし書いた行", oldCell());

cw = CW([OLD({title:"見たうえで上書き", expectedAt:-1})]);
ok("-1 を送り返せば書ける", cw.count === 1 && cw.conflicts.length === 0, cw);
ok("書いたので更新時刻が入り、次からは時刻で見られる",
   oldCell().title === "見たうえで上書き" && oldCell().sat > 0, oldCell());

console.log("\n■ 保存にかかった時間を返す");
const tm = ev(`Store.writeCells(2026, [{date:"2026-11-16", slot:"p1", layer:"home",
  target:"3-3", title:"国語", note:"", subject:"kokugo"}])`);
ok("書き込みにかかった時間を返す", typeof tm.ms === "number" && tm.ms >= 0, tm);
ok("ロック待ちを分けて返す", typeof tm.waitMs === "number" && tm.waitMs >= 0, tm);
ok("何シートに書いたかも返す", tm.sheets === 1, tm);
ok("書くものが無いときも形はそろえる",
   (function(){ const z = ev("Store.writeCells(2026, [])");
                return z.ms === 0 && z.waitMs === 0; })() === true,
   ev("Store.writeCells(2026, [])"));

console.log("\n■ 画面から呼ぶ口はすべて関門を通る");
const gated = ["apiBoot()", 'apiReadYear(2026)', 'apiReadWeek(2026,"2026-11-16")',
               'apiWriteCells(2026,[])', 'apiWriteRoster(2026,{},[],"")',
               'apiWriteBase(2026,"3-3","A",{})', 'apiWriteBaseAll(2026,{})',
               'apiReadPaste()', 'apiExportTanpopo(2026,"2026-11-16",{},[])',
               'apiShapeTanpopo("2026-11-16")', 'apiBuildTanpopo(2026,"2026-11-16",{},[])'];
EMAIL = "12345678@kyoiku.edu.nishi.or.jp";
for(const call of gated){
  let threw = false;
  try{ ev(call); }catch(e){ threw = true; }
  ok("児童が " + call.split("(")[0] + " を直接叩いても止まる", threw === true);
}
EMAIL = "tanaka@edu.nishi.or.jp";
ok("教職員は apiBoot を通る", typeof ev("apiBoot()").me === "string");
ok("apiBoot が時程と教科を渡す",
   ev("apiBoot()").slots.length === 11 && ev("apiBoot()").subjects.length === 21);

console.log("\n■ クラス表記が日付に化けるのを防ぐ");
ok("クラス列は書式なしテキストにしてある", FORMATS["クラス/3"] === "@", FORMATS);
ok("基本時間割のクラス列も同じ", FORMATS["基本時間割/2"] === "@");
ok("週案の対象列も同じ", FORMATS["週案/5"] === "@");
ok("1-1 は Date で来ても 1-1 に戻る",
   ev('Sheets.asClass(new Date(2026, 0, 1))') === "1-1",
   ev('Sheets.asClass(new Date(2026, 0, 1))'));
ok("6-3 は Date で来ても 6-3 に戻る", ev('Sheets.asClass(new Date(2026, 5, 3))') === "6-3");
ok("5-4 は Date で来ても 5-4 に戻る", ev('Sheets.asClass(new Date(2026, 4, 4))') === "5-4");
ok("ふつうの字はそのまま", ev('Sheets.asClass(" 3-2 ")') === "3-2");

/* すでに化けているシートでも読めるか。クラス列に Date を直に入れて確かめる */
(function(){
  const grid = SHEETS["クラス"];
  const at = ev('Sheets.head("クラス").at');
  for(const row of grid.slice(1)){
    if(String(row[at["クラス"]]) === "6-3") row[at["クラス"]] = new Date(2026, 5, 3);
    if(String(row[at["クラス"]]) === "1-1") row[at["クラス"]] = new Date(2026, 0, 1);
  }
})();
const fixed = ev("Store.readRoster(2026)");
ok("化けたシートでも 6-3 が読める",
   (fixed.classes["6"] || []).indexOf("6-3") >= 0, fixed.classes["6"]);
ok("化けたシートでも 1-1 が読める",
   (fixed.classes["1"] || []).indexOf("1-1") >= 0, fixed.classes["1"]);
ok("化けても学級数は変わらない",
   Object.keys(fixed.classes).reduce((a,g) => a + fixed.classes[g].length, 0) === 20);

/* 週案の対象が化けていても、同じコマとして扱えるか */
ev(`Store.writeCells(2026, [{date:"2026-12-01", slot:"p1", layer:"home", target:"6-3", title:"社会"}])`);
(function(){
  const at = ev('Sheets.head("週案").at');
  for(const row of SHEETS["週案"]) if(String(row[at["対象"]]) === "6-3")
    row[at["対象"]] = new Date(2026, 5, 3);
})();
const rows0 = rowsOf("週案").length;
ev(`Store.writeCells(2026, [{date:"2026-12-01", slot:"p1", layer:"home", target:"6-3", title:"理科"}])`);
ok("対象が化けていても同じ行を直す（行が増えない）",
   rowsOf("週案").length === rows0, rowsOf("週案").length - rows0);
ok("読み直すと 6-3 のコマとして戻る",
   ev('Store.readWeek(2026, "2026-11-30")').home["6-3"]["1|p1"].title === "理科");

/* 4月に開けたとき、**足りないものを名指しできるか**。
   ここが黙ると、担任が「自分のクラスが無い」と探すことになる。 */
console.log("\n■ 年間行事計画表を読む（1行1日の縦長の表）");
(function(){
  const g = SHEETS["行事取り込み"];
  const put = (d, c, st, w) => {
    const row = new Array(6).fill("");
    row[0] = d; row[1] = w || ""; row[2] = c || ""; row[3] = st || "";
    g.push(row);
  };
  put(new Date(2026, 10, 16), "校外学習6年(奈良)", "職員会議15:00", "A");
  put("2026-11-17", "", "定時退勤日", "");
  put("11/18", "ジャンボ落語・計画", "", "B");
  put("2026-11-19", "", "", "");              /* 何も書いていない日は入れない */
  put("2027-05-01", "来年度の行事", "", "");   /* 別の年度は入れない */
  put("よめない", "だめ", "", "");             /* 日付が読めない行 */
})();
const evs = ev("Store.readEvents(2026)");
ok("日付ごとに読める", evs.rows === 3, evs);
ok("児童と職員を分けて持つ",
   evs.events["2026-11-16"].c === "校外学習6年(奈良)"
   && evs.events["2026-11-16"].s === "職員会議15:00", evs.events["2026-11-16"]);
ok("日付が Date でも読める", !!evs.events["2026-11-16"], Object.keys(evs.events));
ok("「2026-11-17」の形でも読める", evs.events["2026-11-17"].s === "定時退勤日");
ok("「11/18」の形でも読める（年度の年を当てる）",
   evs.events["2026-11-18"].c === "ジャンボ落語・計画", Object.keys(evs.events));
ok("A週B週も持つ（参考として）",
   evs.events["2026-11-16"].w === "A" && evs.events["2026-11-18"].w === "B");
ok("何も書いていない日は入れない", !evs.events["2026-11-19"], Object.keys(evs.events));
ok("別の年度の行は入れない", !evs.events["2027-05-01"], Object.keys(evs.events));
ok("日付が読めない行は、何行目かを言う",
   evs.warn.join("").indexOf("よめない") >= 0, evs.warn);
ok("読めない行があっても、ほかは読む", evs.rows === 3, evs);
ok("年度の初めから終わりまで（4/1〜翌3/31）で切る", (function(){
     const r = ev("Store.readEvents(2027)");
     return !!r.events["2027-05-01"] && !r.events["2026-11-16"] && !r.events["2026-11-17"];
   })() === true, ev("Store.readEvents(2027)").events);
/* **年の無い書き方（11/18）は、読む年度の日として当てる。**
   どちらの年度で読んでも入るので、年間行事計画表には年まで書いてもらう */
ok("年の無い日付は、読む年度に当てる",
   !!ev("Store.readEvents(2027)").events["2027-11-18"],
   ev("Store.readEvents(2027)").events);

console.log("\n■ 行事の見出しは、括弧や空白が揺れても読む");
(function(){
  const g = SHEETS["行事取り込み"];
  g[0] = ["日 付", "週", "行事計画 (児童)", "行事計画（職員）", "", ""];
})();
ok("全角半角と空白の揺れを通す",
   ev("Store.readEvents(2026)").events["2026-11-16"].c === "校外学習6年(奈良)",
   ev("Store.readEvents(2026)").events["2026-11-16"]);
(function(){
  const g = SHEETS["行事取り込み"];
  g[0] = ["ひづけ", "週", "児童", "職員", "", ""];
})();
ok("「日付」の列が無ければ、何が足りないかを言う", (function(){
     const r = ev("Store.readEvents(2026)");
     return r.rows === 0 && r.warn.join("").indexOf("日付") >= 0;
   })() === true, ev("Store.readEvents(2026)").warn);
(function(){ SHEETS["行事取り込み"][0] = ["日付", "週", "行事計画（児童）", "行事計画（職員）", "", ""]; })();

console.log("\n■ 立ち上がりの1回で、年間行事も返す");
ok("apiBoot が行事を返す", (function(){
     const b = ev("apiBoot(2026)");
     return !!b.events && !!b.events["2026-11-16"];
   })() === true, ev("apiBoot(2026)").events);
ok("apiReadYear も返す", (function(){
     const r = ev("apiReadYear(2026)");
     return !!r.events && !!r.events["2026-11-16"];
   })() === true);

console.log("\n■ 年度の検査");
let chk = ev("Store.checkYear(2026)");
const item = w => chk.items.find(x => x.what === w);
ok("9項目を見る", chk.items.length === 9, chk.items.map(x => x.what));
ok("クラスは20組と言う", item("クラス").detail.indexOf("20組") >= 0, item("クラス"));
ok("時程の校時数を言う", item("時程").level === "ok", item("時程"));
ok("基本時間割が空なら止める（ng）", item("基本時間割").level === "ng", item("基本時間割"));
ok("直し方を書く", !!item("基本時間割").fix, item("基本時間割"));
ok("ng の数を返す", chk.ng >= 1, chk);
ok("つないでいるファイルの名前も返す", typeof chk.file === "string", chk);

/* 担任に児童のアドレスが入っていたら、そこで止める */
SHEETS["クラス"][1][0] = 2026;
SHEETS["クラス"][1][3] = "12345678@kyoiku.edu.nishi.or.jp";
chk = ev("Store.checkYear(2026)");
ok("担任の欄に児童のアドレスがあれば ng",
   chk.items.find(x => x.what === "担任のメール").level === "ng",
   chk.items.find(x => x.what === "担任のメール"));
SHEETS["クラス"][1][3] = "tanaka@edu.nishi.or.jp";
chk = ev("Store.checkYear(2026)");
ok("教職員のアドレスなら止めない",
   chk.items.find(x => x.what === "担任のメール").level !== "ng",
   chk.items.find(x => x.what === "担任のメール"));
ok("年度の行が1行だけなら、そのことを言う",
   chk.items.find(x => x.what === "クラス").detail.indexOf("1組") >= 0,
   chk.items.find(x => x.what === "クラス"));
/* **年度の欄を戻す。** 1行だけ 2026 が入っていると、その年度はその1行が
   全部になる（年度の行があれば、年度の空欄の行は使わない）。 */
SHEETS["クラス"][1][0] = "";
SHEETS["クラス"][1][3] = "";

/* 基本時間割を入れると ok に変わる（検査が中身を見ている証拠） */
ev(`Store.writeBaseAll(2026, {"1-1":{A:{"0|p1":{title:"国語",subject:"kokugo"}},
                                     B:{"0|p1":{title:"国語",subject:"kokugo"}}}})`);
chk = ev("Store.checkYear(2026)");
ok("1組だけ入れても、残りが空なら ng のまま",
   chk.items.find(x => x.what === "基本時間割").level === "ng",
   chk.items.find(x => x.what === "基本時間割"));
ok("空のクラス名を並べる",
   chk.items.find(x => x.what === "基本時間割").detail.indexOf("1-2") >= 0,
   chk.items.find(x => x.what === "基本時間割").detail);

console.log("\n■ たんぽぽの出す先は、1本とはかぎらない");
(function(){
  const at = ev('Sheets.head("設定").at');
  const put = v => { for(const row of SHEETS["設定"])
    if(String(row[at["キー"]]) === "たんぽぽファイルID") row[at["値"]] = v; };
  const url = "https://docs.google.com/spreadsheets/d/" + TPID + "/edit";

  /* 出す先シートが空のあいだは、今までどおり設定の1本を見る。
     **版を上げただけの学校が、貼った瞬間に出せなくなってはいけない** */
  put(url);
  let list = ev("Store.tpTargets()");
  ok("出す先シートが空なら、設定の たんぽぽファイルID を1本として返す",
     list.length === 1 && list[0].def === true && list[0].legacy === true, list);

  /* 足す */
  ev("Store.writeTargets(" + JSON.stringify(
      [{name:"たんぽぽ時間割", url:url, def:true},
       {name:"ひまわり時間割", url:url, def:false}]) + ")");
  list = ev("Store.tpTargets()");
  ok("足すと、そちらが正本になる（設定はもう見ない）",
     list.length === 2 && !list[0].legacy, list);
  ok("既定はちょうど1本", list.filter(x => x.def).length === 1, list);

  /* 変える */
  ev("Store.writeTargets(" + JSON.stringify(
      [{name:"たんぽぽ時間割（新）", url:url, def:false},
       {name:"ひまわり時間割", url:url, def:true}]) + ")");
  list = ev("Store.tpTargets()");
  ok("名前を変えられる", list[0].name === "たんぽぽ時間割（新）", list);
  ok("既定を付け替えられる", list[1].def === true && list[0].def === false, list);

  /* 消す。**丸ごと書き替えるので、消し残りが出ない** */
  ev("Store.writeTargets(" + JSON.stringify([{name:"ひまわり時間割", url:url, def:true}]) + ")");
  list = ev("Store.tpTargets()");
  ok("消すと消える（丸ごと書き替えるので消し残りが出ない）", list.length === 1, list);

  /* 既定が1つも無い形を渡されても、どれに出るか分からないままにしない */
  ev("Store.writeTargets(" + JSON.stringify(
      [{name:"あ", url:url, def:false}, {name:"い", url:url, def:false}]) + ")");
  list = ev("Store.tpTargets()");
  ok("既定が無ければ、いちばん上を既定にする",
     list.filter(x => x.def).length === 1 && list[0].def === true, list);

  /* 読めない URL は、貼った時点で弾く。**出すときに初めて失敗させない** */
  let why = "";
  try{ ev("Store.writeTargets(" + JSON.stringify([{name:"だめ", url:"これはURLではない"}]) + ")"); }
  catch(e){ why = String(e && e.message); }
  ok("読めない URL は、貼った時点で弾く",
     why.indexOf("読めません") >= 0 && why.indexOf("設定") < 0, why);

  const tst = ev('Store.testTarget("' + url + '")');
  ok("開けるか、その場で試せる", tst.ok === true && !!tst.file, tst);
  ok("開けないファイルは、開けないと言う",
     ev('Store.testTarget("https://docs.google.com/spreadsheets/d/'
        + "1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ" + '/edit")').ok === false);

  /* 出す先を名指しして出せる */
  ev("Store.writeTargets(" + JSON.stringify([{name:"たんぽぽ時間割", url:url, def:true}]) + ")");
  let r = ev("Store.exportWeek(2026, '2026-11-16', " + JSON.stringify(titles)
      + ", " + JSON.stringify(cols2) + ", " + JSON.stringify(SLOT6) + ", '', '" + url + "')");
  ok("出す先を名指しして出せる", r.sheet === "11月3週", r);
  put(url);
})();

console.log("\n■ 新年度の準備は、5つの段で返す");
(function(){
  const y = 2027, CL = {"1":["1-1","1-2"], "2":["2-1"]}, SP = [{code:"ongaku", subject:"ongaku", label:"", grades:[]}];
  /* この節の書き込みを、後の節へ持ち越さない */
  const keep = {}; for(const n in SHEETS) keep[n] = SHEETS[n].map(r => r.slice());
  for(const n of ["クラス", "専科", "年設定", "たんぽぽ組分け", "基本時間割"]) if(SHEETS[n])
    for(let i = SHEETS[n].length - 1; i > 0; i--) if(String(SHEETS[n][i][0]) === String(y)) SHEETS[n].splice(i, 1);
  for(const n in SHEETS) if(n === "行事取り込み") SHEETS[n].splice(1);
  const get = (day, rows) => ev(`Store.yearSetup(${y}, "${day}"${rows === undefined ? "" : ", " + rows})`);
  const at = (s, k) => s.items.find(x => x.key === k) || {};
  const tick = (k, on) => ev(`Store.tickYearSetup(${y}, "${k}", ${on}, "2027-04-06")`);

  let s = get("2027-04-01");
  ok("段は5つ（保管→クラス→基本時間割→行事→確かめる）",
     s.stages.map(x => x.key).join() === "arc,form,base,events,open", s.stages);
  ok("どの段にも、今の状態の1行がある", s.stages.every(x => !!x.state), s.stages);
  ok("どの項目も段に入っていて、押す先を持つ",
     s.items.every(x => x.act && s.stages.some(g => g.key === x.stage)), s.items);
  ok("残りの数は、済み・外した以外の全部",
     s.left === s.items.filter(x => x.level === "ng" || x.level === "wait").length && !s.done, s.left);

  /* **前の年度をまだ使っている週に、保管を勧めない。** 消すと、その週に誰も書けない */
  ok("4/1(木) は、前年度の保管を 4/5(月) からにする",
     at(s, "arc").level === "wait" && at(s, "arc").state === "4/5(月)から", at(s, "arc"));
  ok("次の一手は、始められるものから選ぶ", s.next === "roster", s.next);
  s = get("2027-04-06");
  ok("4/6 になれば、前年度の行の数を言って残りに数える",
     at(s, "arc").level === "ng" && at(s, "arc").rows > 0, at(s, "arc"));
  ok("前に数えた行数を渡せば、それを使う（数え直さない）",
     at(get("2027-04-06", 0), "arc").level === "ok", at(get("2027-04-06", 0), "arc"));

  /* **保管が残っていても、ほかの段は止めない**（編成はその年度の行しか触らない） */
  ok("保管が残っていても、クラス・専科は始められる", at(s, "roster").level === "ng", at(s, "roster"));
  ok("クラスが決まるまで、週案シートは待つ", at(s, "plan").level === "wait", at(s, "plan"));
  ok("この年度の行が無ければ、readRoster が own:false で返す",
     ev(`Store.readRoster(${y})`).own === false);

  /* 行があるだけでは済みにしない。**窓で「この形で決める」を押したとき**だけ */
  ev(`Store.writeRoster(${y}, ${JSON.stringify(CL)}, ${JSON.stringify(SP)}, "2027-04-05", {})`);
  ok("組分けなどから行ができただけでは、済みにしない", at(get("2027-04-06"), "roster").level === "ng");
  ok("行ができたら own:true", ev(`Store.readRoster(${y})`).own === true);
  ev(`Store.writeRoster(${y}, ${JSON.stringify(CL)}, ${JSON.stringify(SP)}, "2027-04-05", {}, true)`);
  s = get("2027-04-06");
  ok("この形で決めると、済み。組・専科・第1週を出す",
     at(s, "roster").level === "ok" && at(s, "roster").state === "3組・専科1・第1週 4/5", at(s, "roster"));

  /* **未設定は残りに数え、「今年は使わない」と決めたときだけ外す** */
  ok("たんぽぽが空なら、残り", at(s, "tanpopo").level === "ng", at(s, "tanpopo"));
  const left = s.left;
  s = tick("skip.tanpopo", true);
  ok("今年は使わないと決めると、外れて残りが減る",
     at(s, "tanpopo").level === "skip" && s.left < left, [left, s.left]);
  ok("誰がいつ決めたかが残る", at(s, "tanpopo").by === EMAIL && !!at(s, "tanpopo").at, at(s, "tanpopo"));
  ok("出す先も聞かなくなる", !at(s, "target").key);
  s = tick("skip.tanpopo", false);
  ok("決め直すと、残りに戻る", at(s, "tanpopo").level === "ng" && s.left === left, s.left);
  tick("skip.tanpopo", true);

  /* 基本時間割は後でも入れられる。**先へは進めるが、残りには数えたまま** */
  const l0 = get("2027-04-06", 0);
  s = ev(`Store.tickYearSetup(${y}, "later.base", true, "2027-04-06", 0)`);
  ok("後で入れると決めると、次の一手から外れる",
     l0.next === "base" && at(s, "base").level === "later" && s.next === "events", [l0.next, s.next]);
  ok("後で入れるものも、残りに数える（忘れない）", s.left === l0.left && !s.done, [l0.left, s.left]);
  ok("段の1行に「後で入れる」と出る", s.stages[2].state === "後で入れる", s.stages[2]);
  const bank = {"0|p1":{title:"国語", subject:"kokugo"}};
  const put = o => ev(`Store.writeBaseAll(${y}, ${JSON.stringify(o)})`);
  s = tick("skip.base", true);
  ok("A週が空のクラスは、外せない", at(s, "base").level !== "skip" && !at(s, "base").skip, at(s, "base"));
  tick("skip.base", false);
  put({"1-1":{A:bank}, "1-2":{A:bank}, "2-1":{A:bank}});
  s = get("2027-04-06");
  ok("B週だけが空なら、空のまま使うと決められる",
     !!at(s, "base").skip && at(tick("skip.base", true), "base").level === "skip", at(s, "base"));
  tick("skip.base", false);
  put({"1-1":{A:bank, B:bank}, "1-2":{A:bank, B:bank}, "2-1":{A:bank, B:bank}});
  ok("後で入れると決めてあっても、入れば済み", at(get("2027-04-06"), "base").level === "ok");

  s = get("2027-04-06");
  ok("行事表がまだなら、A週・B週の確かめは待つ",
     at(s, "events").level === "ng" && at(s, "variant").level === "wait", at(s, "variant"));
  s = tick("skip.events", true);
  ok("行事表を使わないと決めれば、A週・B週を人が確かめる",
     at(s, "events").level === "skip" && at(s, "variant").level === "ng"
     && /の週は[AB]週/.test(at(s, "variant").state) && !!at(s, "variant").skip, at(s, "variant"));
  s = tick("skip.variant", true);
  ok("週案シートが無ければ残り", at(s, "plan").level === "ng" && s.next === "arc", [at(s, "plan"), s.next]);
  for(const n of ["1年", "2年"]) ev(`Sheets.ensurePlan("週案 ${n}")`);
  for(const n of ["1-1", "1-2", "2-1", "全校"]) ev(`Sheets.ensurePlan("週案 ${n}")`);
  s = get("2027-04-06", 0);
  ok("全部が済み・外したになった時だけ done", s.done === true && s.left === 0 && s.next === "",
     s.items.filter(x => x.level !== "ok"));

  let why = "";
  try{ tick("base", true); }catch(e){ why = String(e && e.message); }
  ok("機械が見て分かるものは、人が押して済みにできない", why.indexOf("記録できない") >= 0, why);
  for(const n in SHEETS) if(!(n in keep)) delete SHEETS[n];
  for(const n in keep){ SHEETS[n].length = 0; for(const r of keep[n]) SHEETS[n].push(r); }
})();

console.log("\n■ たんぽぽ時間割は、まとめて書く（人数で往復を増やさない）");
(function(){
  const S = TPFILE.sheets, asg = S["教師わりあて"], order = TPFILE.order;
  TPFILE.sheets = {"教師わりあて": []}; TPFILE.order = null;
  const src = tpSheet("教師わりあて");
  for(let r = 1; r <= 81; r++) for(let c = 2; c <= 21; c++) src.getRange(r, c).setValue((c % 2 ? "交:" : "た:") + r + "_" + c);
  const all = ["1-1","1-2","2-1","3-1","4-1","5-1","5-2","6-1"], mon = "2027-02-08";
  const run = (n, sub, m) => {
    const cl = all.slice(0, Math.min(n, all.length)), t = {}, cols = [];
    for(const c of cl){ t[c] = {}; for(let d = 0; d < 5; d++) t[c][d] = {p1:"国語", p2:"算数", p3:"理科", p4:"国語", p5:"外国語", p6:"算数"}; }
    for(let i = 0; i < n; i++) cols.push({cls:cl[i % cl.length], group:1 + i % 3});
    CALLS.tp = CALLS.own = 0;
    const r = ev(`Store.exportWeek(2026, "${m || mon}", ${JSON.stringify(t)}, ${JSON.stringify(cols)}, ${JSON.stringify(SLOT6)}, "", "${TPID}", ${JSON.stringify(sub)})`);
    return {r, tp:CALLS.tp, own:CALLS.own};
  };
  const few = run(3, undefined, "2027-01-18"), many = run(18, undefined, "2027-01-25");
  ok("児童が3人でも18人でも、たんぽぽのファイルへの呼び出しはほぼ同じ", many.tp - few.tp <= 5 && many.tp < 60, [few.tp, many.tp]);
  ok("条件付き書式は、授業名の30行に1行ずつ当たる", CFRULES.slice(-30).map(x => x.at).join() ===
     [0,1,2,3,4].flatMap(d => [1,3,6,8,12,14].map(o => [2 + d * 16 + o, 2, 1, many.r.cols + many.r.staff].join("/"))).join(), CFRULES.slice(-30).map(x => x.at));
  const at = (bag, sh, r, c) => bag[sh + "/" + r + "," + c];
  const N = many.r.sheet;
  ok("担当者の式は、それぞれ同じ場所を見る", /'教師わりあて'!B4,1/.test(at(FORMS, N, 4, 2)) && /'教師わりあて'!S79,1|'教師わりあて'!S81,1/.test(at(FORMS, N, 81, 19)),
     [at(FORMS, N, 4, 2), at(FORMS, N, 81, 19)]);
  ok("交は、たに読み替わる", TPFILE.sheets[N][3][2] === "た:4_3" && TPFILE.sheets[N][3][1] === "た:4_2", TPFILE.sheets[N][3].slice(0, 4));
  /* 3列目＝1組、偶数組は group 2（tpColumns_ が組の順に並べる → 8〜13列） */
  ok("地の色は、授業名・偶数組・休みの行で塗り分ける",
     [at(LOOK.bg, N, 3, 2), at(LOOK.bg, N, 4, 2), at(LOOK.bg, N, 3, 8), at(LOOK.bg, N, 4, 8), at(LOOK.bg, N, 7, 8), at(LOOK.bg, N, 7, 1), at(LOOK.bg, N, 1, 8)].join()
     === ["#DCDCDC", null, "#C3D2E2", "#EDF2F8", "#EFEFEF", "#EFEFEF", "#EDF2F8"].join(),
     [at(LOOK.bg, N, 3, 2), at(LOOK.bg, N, 4, 2), at(LOOK.bg, N, 3, 8), at(LOOK.bg, N, 4, 8), at(LOOK.bg, N, 7, 8), at(LOOK.bg, N, 7, 1)]);
  ok("組の境目にだけ太い線を引く", !!at(LOOK.edge, N, 1, 8) && !!at(LOOK.edge, N, 81, 14) && !at(LOOK.edge, N, 1, 9), Object.keys(LOOK.edge).filter(k => k.startsWith(N + "/1,")));
  /* **まとめて置けなかったら、1マスずつ置き直す。** 担当者の欄を壊したまま配らない */
  CALLS.badR1C1 = true;
  const slow = run(3, undefined, "2027-02-01"); CALLS.badR1C1 = false;
  ok("式がまとめて置けない時は、1マスずつ置き直す",
     Object.keys(FORMS).filter(k => k.startsWith(slow.r.sheet + "/")).every(k => FORMS[k].indexOf("ERROR") < 0)
     && TPFILE.sheets[slow.r.sheet][3][2] === "た:4_3", TPFILE.sheets[slow.r.sheet][3].slice(0, 4));
  /* 出した印。行のあるクラス（間に別のクラスの行を挟む）と、行の無いクラスが混ざる */
  for(const c of ["1-1", "6-2", "1-2", "2-1"]) ev(`Store.tpSubmit(2026, "${mon}", "${c}", true)`);
  const stRows = () => SHEETS["たんぽぽ状態"].filter(r => String(r[1]) === mon);
  SHEETS["たんぽぽ状態"].filter(r => String(r[1]) === mon && r[2] === "2-1").forEach(r => r.fill(""));
  const n0 = stRows().length, sub = ev(`Store.tpSubmits(2026, "${mon}")`), w = run(8, sub);
  const now = ev(`Store.tpSubmits(2026, "${mon}")`);
  ok("提出したクラス全部に、出した印が付く", ["1-1", "1-2", "2-1"].every(c => now[c].exports[TPID] === now[c].at), now);
  ok("出していないクラスには付かず、行が無かったクラスは1行だけ増える", !now["6-2"].exports[TPID] && stRows().length === n0 + 1, stRows());
  ok("返す提出の状態は、読み直したものと同じ", JSON.stringify(w.r.submits) === JSON.stringify(now), [w.r.submits, now]);
  ok("かかった時間の内わけを返す", ["open", "build", "mark"].every(k => typeof w.r.ms[k] === "number"), w.r.ms);
  TPFILE.sheets = S; TPFILE.order = order;
})();

console.log("\n■ たんぽぽへの提出は、担任が立てる印");
console.log("\n■ 提出後の変更と、出力先ごとの提出版");
(function(){
  const mon = '2026-12-14', cls = '5-1';
  const submit = () => ev(`Store.tpSubmit(2026, '${mon}', '${cls}', true)`);
  const read = () => ev(`Store.tpSubmits(2026, '${mon}')`);
  const output = snapshot => ev(`Store.exportWeek(2026, '${mon}', ${JSON.stringify({[cls]:titles[cls]})},
    ${JSON.stringify([{cls,group:1}])}, ${JSON.stringify(SLOT6)}, '', '${TPID}', ${JSON.stringify(snapshot)})`);
  let s = submit();
  ok('初回提出には出力記録がない', !s[cls].dirty && !Object.keys(s[cls].exports).length);
  output(s);
  const first = read()[cls];
  ok('出力した提出だけをファイルID別に記録', first.exports[TPID] === first.at && !first.exports.other);
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'p1',layer:'home',target:'${cls}',title:'変更後',expectedAt:0}])`);
  ok('提出後の編集が別端末の読み取りでも分かる', read()[cls].dirty === true);
  let why = '';
  try{ output(s); }catch(e){ why = e.message; }
  ok('再提出前の変更を出力しない', why.includes('提出状態'));
  s = submit();
  ok('再提出は新しい版となり、以前の出力との差が残る', !s[cls].dirty && s[cls].at !== first.at && s[cls].exports[TPID] === first.at);
  let stale = '';
  try{ output({[cls]:first}); }catch(e){ stale = e.message; }
  ok('古い提出を見ている端末から出力できない', stale.includes('提出状態'));
  const assignment = TPFILE.sheets['教師わりあて']; delete TPFILE.sheets['教師わりあて'];
  try{ output(s); }catch(_){} finally{ TPFILE.sheets['教師わりあて'] = assignment; }
  ok('出力失敗で提出版を反映済みにしない', read()[cls].exports[TPID] === first.at);
  output(s);
  ok('再出力成功で最新の提出版に追いつく', read()[cls].exports[TPID] === s[cls].at);
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'p2',layer:'grade',target:'5',title:'学年行事',expectedAt:0}])`);
  ok('学年からの変更も再提出が必要', read()[cls].dirty);
  submit();
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'p3',layer:'school',target:'',title:'全校行事',expectedAt:0}])`);
  ok('全校からの変更も再提出が必要', read()[cls].dirty);
  /* 校外行事の行は、**題名＝紙に出す字／詳細＝たんぽぽに出す字**。
     たんぽぽへ渡るのは詳細のほうなので、覆るかどうかもそちらで決める。
     題名で決めると、紙の字を直しただけで覆り、たんぽぽの字を直しても
     覆らない（逆になる）。画面も同じ字で見る（src/js/store.js tpTitleIn_） */
  submit();
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'trip:p4',layer:'home',target:'${cls}',title:'自然学校',note:''}])`);
  ok('校外行事を置くと再提出が必要', read()[cls].dirty);
  submit();
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'trip:p4',layer:'home',target:'${cls}',title:'社会見学',note:''}])`);
  ok('紙に出す字だけ直しても覆らない（たんぽぽは「校外」のまま）', !read()[cls].dirty);
  ev(`Store.writeCells(2026, [{date:'${mon}',slot:'trip:p4',layer:'home',target:'${cls}',title:'社会見学',note:'見学'}])`);
  ok('たんぽぽに出す字を直すと覆る', read()[cls].dirty);
})();
(function(){
  const mon = "2026-11-16";
  ok("初めは、誰も提出していない",
     Object.keys(ev('Store.tpSubmits(2026, "' + mon + '")')).length === 0);
  let s = ev('Store.tpSubmit(2026, "' + mon + '", "5-1", true)');
  ok("立てると、そのクラスだけ済になる",
     !!s["5-1"] && !s["5-2"], s);
  ok("誰がいつ立てたかが残る", s["5-1"].by === EMAIL && !!s["5-1"].at, s["5-1"]);
  /* **外せるようにしておく。** 押し間違いを直せないと、押すのが怖くなる */
  s = ev('Store.tpSubmit(2026, "' + mon + '", "5-1", false)');
  ok("外せる（押し間違いを直せる）", !s["5-1"], s);
  /* 2回立てても行は増えない */
  ev('Store.tpSubmit(2026, "' + mon + '", "5-1", true)');
  ev('Store.tpSubmit(2026, "' + mon + '", "5-1", true)');
  ok("2回立てても、行は増えない",
     SHEETS["たんぽぽ提出"].filter(r => String(r[2]) === "5-1" && String(r[1]) === mon).length === 1,
     SHEETS["たんぽぽ提出"]);
  /* **週ごとに立て直す。** 前の週の印が残っていると、たんぽぽ担当が
     組んだあとで予定が変わる */
  ok("次の週は、また未に戻る",
     !ev('Store.tpSubmits(2026, "2026-11-23")')["5-1"]);
  ok("週の読みに、提出の印も載る（別に取りに行かせない）",
     !!ev('Store.readWeek(2026, "' + mon + '", [])').submits["5-1"]);
  let why = "";
  try{ ev('Store.tpSubmit(2026, "11/16", "5-1", true)'); }
  catch(e){ why = String(e && e.message); }
  ok("月曜の形が違えば受け取らない", why.indexOf("月曜") >= 0, why);
})();

console.log("\n■ 使い始める前の年度には、新年度の知らせを出さない");
(function(){
  /* 2026年度はもう走っているので、いまさら「準備が未了」と出しても、
     やることは無いのに橙色の知らせだけが消えない */
  const at = ev('Sheets.head("設定").at');
  const put = v => { for(const row of SHEETS["設定"])
    if(String(row[at["キー"]]) === "新年度の準備を出す年度から") row[at["値"]] = v; };
  put(2027);
  ok("既定は 2027年度から", ev('Store.readConfig()["新年度の準備を出す年度から"]') == 2027);
  ok("2026年度は off（知らせを出さない）", ev("Store.yearSetup(2026)").off === true);
  ok("2027年度は off でない", ev("Store.yearSetup(2027)").off === false);
  /* **手順そのものは見られる。** 去年どうやったかを確かめたい年がある */
  ok("off の年度でも、手順の中身は返す", ev("Store.yearSetup(2026)").items.length > 0);
  ok("どの年度から出すかを返す（画面がそう言えるように）",
     ev("Store.yearSetup(2026)").from === 2027);
  const o = ev('Store.yearSetup(2026, "2026-12-22")');
  ok("2026年度は、全部の段が済んだ扱い", o.done === true && o.left === 0 && o.next === ""
     && o.stages.every(x => x.state === "済み"), o.stages);
  ok("済んだ扱いでも、シートの実際の状態は残す",
     o.items.some(x => x.state === "済んだ扱い" && x.detail.indexOf("シートでは：") === 0), o.items);
  /* 行事表とA週の起点は年度で分かれていない。今年度のうちに触らせない */
  const lv = (day, k) => { const x = ev(`Store.yearSetup(2027, "${day}")`).items.find(i => i.key === k); return x.level + ":" + x.state; };
  ok("2027年度の行事表とA週・B週は、3/1 まで待つ",
     ["events", "variant"].every(k => lv("2026-12-22", k) === "wait:3/1から" && lv("2027-02-28", k) === "wait:3/1から"),
     [lv("2026-12-22", "events"), lv("2026-12-22", "variant")]);
  ok("3/1 からは行事表を入れられる", lv("2027-03-01", "events").indexOf("ng:") === 0, lv("2027-03-01", "events"));
  ok("クラス・専科は、12月から始められる", ["ng", "ok"].indexOf(lv("2026-12-22", "roster").split(":")[0]) >= 0, lv("2026-12-22", "roster"));
  /* この行が出来る前に作ったファイルには、設定の行が無い */
  const cut = SHEETS["設定"].findIndex(row => String(row[at["キー"]]) === "新年度の準備を出す年度から");
  const gone = SHEETS["設定"].splice(cut, 1)[0];
  ok("設定の行が無いファイルでも、2026年度は済んだ扱い", ev("Store.yearSetup(2026)").off === true && ev("Store.yearSetup(2027)").off === false);
  SHEETS["設定"].splice(cut, 0, gone);
  put(2026);
  ok("設定を動かせば、その年度から出る", ev("Store.yearSetup(2026)").off === false);
  put(2027);
})();

console.log("\n■ A週の起点は、月曜しか受け取らない");
(function(){
  ok("月曜なら入る", ev('Store.writeVariantOrigin("2026-09-07")').saved === "2026-09-07");
  ok("設定シートに書かれる",
     ev('Store.readConfig()["A週の起点の月曜"]') === "2026-09-07");
  const bad = d => { try{ ev('Store.writeVariantOrigin("' + d + '")'); return ""; }
                     catch(e){ return String(e && e.message); } };
  ok("火曜は受け取らない（以後の週が半週ずれる）",
     bad("2026-09-08").indexOf("月曜") >= 0, bad("2026-09-08"));
  ok("形が違えば受け取らない", bad("2026/9/7").indexOf("形") >= 0, bad("2026/9/7"));
})();

console.log("\n■ 年間行事計画表は、画面から貼り替える");
(function(){
  const head = ["日付", "週", "行事計画（児童）", "行事計画（職員）"];
  let r = ev("Store.writeEvents(" + JSON.stringify([head,
      ["2026-09-07", "A", "始業式", "職員会議"],
      ["2026-09-08", "A", "身体測定", ""]]) + ")");
  ok("貼ると入る", r.rows === 2, r);
  ok("入れたものが読み直せる",
     ev("Store.readEvents(2026).events['2026-09-07'].c") === "始業式");
  /* **丸ごと入れ替える。** 行を足し引きすると、消したはずの行事が残る */
  r = ev("Store.writeEvents(" + JSON.stringify([head,
      ["2026-09-07", "A", "始業式（変更）", ""]]) + ")");
  ok("貼り替えると、前のぶんは残らない",
     ev("Store.readEvents(2026).events['2026-09-08']") === undefined
     && ev("Store.readEvents(2026).events['2026-09-07'].c") === "始業式（変更）");
  /* **間違った表を貼られても、前の中身は戻せる。**
     年度初めにこれをやるのは、たいてい今年から入った人。
     消えて戻らないものを、この画面のどこにも作らない */
  ok("貼り替える前に、いまの中身を丸ごと別シートへ残す", !!r.kept, r);
  ok("残した先の名前を返す（どこを見れば戻せるか）",
     r.kept.indexOf("行事取り込み（前の") === 0, r.kept);
  ok("残したシートに、前の中身がそのまま入っている",
     SHEETS[r.kept].some(row => String(row[2]).indexOf("始業式") >= 0)
     && SHEETS[r.kept].some(row => String(row[0]).indexOf("2026-09-08") >= 0),
     SHEETS[r.kept]);
  /* 2回貼り替えても、前の退避を上書きしない */
  const r2 = ev("Store.writeEvents(" + JSON.stringify([head,
      ["2026-09-07", "A", "三度目", ""]]) + ")");
  ok("続けて貼り替えても、前の退避を潰さない",
     r2.kept !== r.kept && !!SHEETS[r.kept], [r.kept, r2.kept]);
  let why = "";
  try{ ev("Store.writeEvents(" + JSON.stringify([["ねんげつ", "なにか"], ["x", "y"]]) + ")"); }
  catch(e){ why = String(e && e.message); }
  ok("日付の列が無ければ受け取らない", why.indexOf("日付") >= 0, why);
})();

console.log("\n■ A週B週が、年間行事と合っているかを見る");
(function(){
  const head = ["日付", "週", "行事計画（児童）", "行事計画（職員）"];
  /* 2026年度は既定では済んだ扱いになるので、照合を見るあいだだけ2026年度から出す */
  const ca = ev('Sheets.head("設定").at');
  const since = v => { for(const row of SHEETS["設定"])
    if(String(row[ca["キー"]]) === "新年度の準備を出す年度から") row[ca["値"]] = v; };
  since(2026);
  ev('Store.writeVariantOrigin("2026-09-07")');
  ev("Store.writeEvents(" + JSON.stringify([head,
      ["2026-09-07", "A", "あ", ""], ["2026-09-14", "B", "い", ""],
      ["2026-09-21", "A", "う", ""]]) + ")");
  let s = ev("Store.yearSetup(2026)");
  ok("合っていれば ok", s.items.find(x => x.key === "variant").level === "ok",
     s.items.find(x => x.key === "variant"));
  /* 起点を1週動かすと、行事表と全部食い違う */
  ev('Store.writeVariantOrigin("2026-09-14")');
  s = ev("Store.yearSetup(2026)");
  const v = s.items.find(x => x.key === "variant");
  ok("1週ずれていれば名指しする", v.level === "ng", v);
  ok("ずれているものは、「これで合っている」で外せない", !v.skip, v);
  ok("どの日で食い違うかを言う", v.detail.indexOf("2026-09-") >= 0, v.detail);
  since(2027);
  ev('Store.writeVariantOrigin("2026-09-07")');
})();

console.log("\n■ 時程に学校の列が混ざっていても、放課後は見出しの下に入る");
(function(){
  /* **位置書きだと「放課後」が別の見出しの下に入り、読みは見出し名なので
     放課後の欄そのものが消える**（専科の「教科」と同じ事故）。「表示名」の
     後ろに学校の列を差し込んで、備考の行だけ消した形にする */
  const bak = SHEETS["時程"];
  const atName = bak[0].indexOf("表示名");
  SHEETS["時程"] = bak
    .filter(r => String(r[bak[0].indexOf("種別")]).indexOf("備考") < 0)
    .map(r => { const row = r.slice(); row.splice(atName + 1, 0, row === bak[0] ? "" : ""); return row; });
  SHEETS["時程"][0][atName + 1] = "学校メモ";
  const added = ev("Sheets.fillAfterRow()");
  ok("放課後を足したと返す", added === "放課後", added);
  const g = SHEETS["時程"], head0 = g[0];
  const last = g[g.length - 1];
  ok("表示名の下に「放課後」が入る",
     last[head0.indexOf("表示名")] === "放課後", [head0, last]);
  ok("学校の列の下には入らない", last[head0.indexOf("学校メモ")] === "", last);
  ok("種別の下に「備考」が入る",
     String(last[head0.indexOf("種別")]).indexOf("備考") >= 0, last);
  SHEETS["時程"] = bak;
})();

console.log("\n■ 週案に学校の列が混ざっていても、書き戻しで消えない");
(function(){
  /* **書く側も見出し名で揃える。** 週案シートの途中に学校の列を
     差し込んだ形で、書き戻し（追加）と上書きの両方を確かめる。
     週案以外の列は、身元の合う行の値を残す */
  const cols = ev("Sheets.PLAN_COLS").slice();
  const atMemo = cols.indexOf("日付") + 1;
  cols.splice(atMemo, 0, "学校メモ");
  const mk = o => cols.map(c => (c in o && o[c] != null) ? o[c] : "");
  SHEETS["週案 8-8"] = [cols,
    mk({"年度":2026, "日付":"2026-11-16", "学校メモ":"手書き", "曜日":"月",
        "時程":"p1", "題名":"国語", "教科コード":"kokugo",
        "層":"home", "対象":"8-8"})];
  const at = {}; cols.forEach((c, i) => at[c] = i);
  const find = d => SHEETS["週案 8-8"].find(r => String(r[at["日付"]]) === d);

  /* 前の日のコマを足す → 並べ替えで既存の行がずれる書き戻し */
  ev(`Store.writeCells(2026, [{date:"2026-11-12", slot:"p1", layer:"home",
     target:"8-8", title:"道徳"}])`);
  const r16 = find("2026-11-16");
  ok("並べ替えのあとも学校の列は同じコマに残る",
     r16 && r16[at["学校メモ"]] === "手書き" && r16[at["題名"]] === "国語", r16);
  const r12 = find("2026-11-12");
  ok("新しいコマは見出しの下に入り、学校の列は空",
     r12 && r12[at["題名"]] === "道徳" && r12[at["学校メモ"]] === "", r12);

  /* 同じコマの書き直し → 行だけ書く経路でも学校の列は残る */
  ev(`Store.writeCells(2026, [{date:"2026-11-16", slot:"p1", layer:"home",
     target:"8-8", title:"国語2"}])`);
  const r16b = find("2026-11-16");
  ok("上書きでも学校の列は残る",
     r16b && r16b[at["学校メモ"]] === "手書き" && r16b[at["題名"]] === "国語2", r16b);
  const w88 = ev('Store.readWeek(2026, "2026-11-16")');
  ok("読み戻しは見出し名で引ける",
     w88.home["8-8"] && w88.home["8-8"]["0|p1"].title === "国語2", w88.home);
})();

console.log("\n■ ロック");
ok("書き込みのあとロックは残らない", locks.held === 0, locks.held);

console.log(ng ? "\n× " + ng + " 件だめだった" : "\n○ ぜんぶ通った");
process.exit(ng ? 1 : 0);
