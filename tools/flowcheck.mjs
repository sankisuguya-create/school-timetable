/* 「年間行事からコマを作る」の段階（src/js/impflow.js）を、順に進めて確かめる。
     node tools/flowcheck.mjs [撮った画面を置く場所]
   見るもの：入口の状態の1行・強い塗りのボタンの数・位置が動かないこと・
   上書きする行の見せ方・入れた後に戻せること・1〜3月の年。 */
import { chromium } from "playwright";
import { fileURLToPath } from "url";
import path from "path";
import {schoolWeek} from "./test-clock.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PAGE = "file://" + path.join(ROOT, "dist", "index.html");
const exe = process.env.PLAYWRIGHT_CHROMIUM || undefined;
const SHOT = process.argv[2] || "";
let ng = 0;
const ok = (name, cond, got) => {
  if(cond !== true) ng++;
  console.log((cond === true ? "  ○ " : "  × ") + name + (cond === true ? "" : "   → " + JSON.stringify(got)));
};
const b = await chromium.launch(exe ? {executablePath: exe} : {});

async function run(width, height){
  console.log("■ " + width + "×" + height);
  const p = await b.newPage({viewport:{width, height}, deviceScaleFactor: SHOT ? 2 : 1});
  await schoolWeek(p);
  const errs = [];
  p.on("pageerror", e => errs.push(e.message));
  await p.goto(PAGE); await p.waitForTimeout(400);
  const shot = n => SHOT ? p.screenshot({path: path.join(SHOT, width + "-" + n + ".png")}) : null;

  /* 入口（まだ週案を開いていない）では、面を切り替えるものを押せない形にする */
  const nav = () => p.evaluate(() => { const t = document.querySelector(".toast"); if(t) t.textContent = "";
    const b = [...document.querySelectorAll(".nav[data-center]")];
    b.forEach(e => { if(e.getAttribute("aria-disabled") === "true") e.click(); });
    return {n: b.length, off: b.filter(e => e.getAttribute("aria-disabled") === "true").length,
            why: !document.getElementById("outWhen").hidden,
            said: [...document.querySelectorAll(".toast")].map(e => e.textContent).join("")}; });
  const g0 = await nav();
  ok("入口では4つとも押せない形で、開く条件が出ている（押しても叱らない）",
     g0.n === 4 && g0.off === 4 && g0.why && !g0.said, g0);
  await shot("gate");
  const card = () => p.evaluate(() => { openSettings(); const r = [document.getElementById("setImpTally").disabled,
    document.getElementById("setImpTallyNow").textContent]; document.getElementById("settingsDlg").close(); return r.join(); });
  ok("設定の時数表の札も、クラスを開くまで押せない", await card() === "true,クラスの週案を開くと押せる", await card());

  /* 連携シートの代わり。window.__sheet が null なら「まだ無い」 */
  await p.evaluate(() => {
    window.__sheet = null; window.__opened = 0;
    window.open = () => { window.__opened++; return null; };
    Backend.eventSheetRead = (y, n) => setTimeout(() => window.__sheet
      ? y({rows: window.__sheet}) : n("Error: まだ連携シートがありません。"), 0);
    Backend.eventSheetEnsure = y => setTimeout(() => {
      const fresh = !window.__sheet; if(fresh) window.__sheet = [[""]];
      y({url:"about:blank", fresh}); }, 0);
    openView({kind:"school"});
  });
  await p.waitForTimeout(400);
  const g1 = await nav();
  ok("週案を開くと押せる", g1.off === 0 && !g1.why, g1);
  const look = () => p.evaluate(() => {
    const vis = e => e.getClientRects().length > 0;
    const at = id => { const r = document.getElementById(id).getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top)].join(","); };
    const q = s => [...document.querySelectorAll("#impPlanDlg " + s)];
    return {
      st: [1, 2, 3].map(i => document.getElementById("ipStep" + i + "St").textContent),
      off: [1, 2, 3].map(i => document.getElementById("ipStep" + i).disabled),
      cur: q(".ipstep").findIndex(e => e.hasAttribute("aria-current")) + 1,
      go: q(".btn.go").filter(vis).map(e => e.textContent + (e.disabled ? "（押せない）" : "")),
      pos: ["ipStep1", "ipStep2", "ipStep3"].map(at).join(" ")
         + " 下 " + Math.round(document.querySelector("#impPlanDlg .end").getBoundingClientRect().bottom),
      cut: q(".ipstep span,.ipstep b").filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent),
      over: q(".end,.ipsteps").filter(e => e.scrollWidth > e.clientWidth + 1).length
    };
  });
  const seen = [];
  const at = async (name, want) => {
    await p.waitForTimeout(250);
    const v = await look(); seen.push([name, v]);
    ok(name + "：段" + want.cur + "・次の一手「" + want.go + "」",
       v.cur === want.cur && v.go.join("|") === want.go, v);
    if(want.st) ok(name + "：状態「" + want.st.join("／") + "」", v.st.join("／") === want.st.join("／"), v.st);
    if(want.off) ok(name + "：進めない入口は押せない", v.off.join() === want.off.join(), v.off);
    await shot(seen.length);
    return v;
  };

  await p.evaluate(() => openImpPlan("events"));
  await at("初めて開く", {cur:1, go:"連携シートを開く",
    st:["シートはまだ無い", "貼ると開く", "まだ入れていない"], off:[false, true, true]});
  ok("シートが無い間は、読むを押せない", await p.isDisabled("#ipSheetRead"));
  await p.click("#ipSheetOpen");
  await at("シートを作った", {cur:1, go:"連携シートを開く", st:["まだ貼っていない", "貼ると開く", "まだ入れていない"]});
  ok("シートができたら、読むを押せる", await p.isEnabled("#ipSheetRead"));
  ok("シートを別のタブで開いた", await p.evaluate(() => window.__opened) === 1);

  /* 入れられる予定が1件も無い表 → 貼る段に残り、理由が出る */
  await p.evaluate(() => { window.__sheet = [["11月"], ["2 月 始業式"]]; });
  await p.click("#ipSheetRead");
  await at("校時の無い表を読む", {cur:1, go:"読んで確かめる"});
  ok("0件の理由がその場に出る（読んだ書き方の理由だけ）", /校時が読めた予定がありません/.test(await p.innerText("#ipWarn"))
     && !/見出しではありません/.test(await p.innerText("#ipWarn")),
     await p.innerText("#ipWarn"));

  /* 今の予定が1つ入っているところへ、3件（1件は上書き、1件は同じ） */
  await p.evaluate(() => {
    const L = SLOTS.filter(s => s.kind === "lesson").map(s => s.id), sc = week().school;
    sc[ck(1, L[2])] = {title:"音楽会の練習", note:"", subject:null};
    sc[ck(2, L[2])] = {title:"避難訓練", note:"", subject:null};
    const day = i => iso(addDays(monday, i));
    window.__sheet = [["日付","校時","対象","行事名","備考"],
      [day(0), "3", "全校", "読書集会", ""], [day(1), "3", "全校", "交通教室", ""],
      [day(2), "3", "全校", "避難訓練", ""], [day(2), "9", "全校", "読めない行", ""]];
  });
  await p.evaluate(() => dispatchEvent(new Event("focus")));
  await at("貼って戻る", {cur:1, go:"読んで確かめる", off:[false, false, true]});
  ok("戻っただけで行数が出る", (await look()).st[0] === "貼ってある 5行", (await look()).st);
  await p.click("#ipSheetRead");
  await at("読んだ", {cur:2, go:"3件を入れる", st:["貼ってある 5行", "入れる 3件・上書き 1", "まだ入れていない"]});
  const rows = await p.evaluate(() => [...document.querySelectorAll("#ipGrid tr")].map(r => r.innerText.replace(/\s+/g, " ").trim()));
  ok("上書きする行が先頭で、今の予定が見える",
     /上書きする 1件/.test(rows[1]) && /交通教室 ⚠ 音楽会の練習/.test(rows[2]), rows);
  ok("同じ予定は上書きに数えない", rows.some(r => /避難訓練 同じ/.test(r)), rows);
  ok("入れない行の理由が見える", /5行目：校時が読めない/.test(await p.innerText("#ipWarn")));
  await p.locator("#ipGrid tr.over input").uncheck();
  await at("上書きの行を外す", {cur:2, go:"2件を入れる", st:["貼ってある 5行", "入れる 2件", "まだ入れていない"]});
  await p.click("#ipStep1");
  await at("貼る段へ戻る", {cur:1, go:"読んで確かめる"});
  await p.click("#ipStep2");
  await at("確かめる段へ戻る（外した行は外れたまま）", {cur:2, go:"2件を入れる"});
  await p.locator("#ipGrid tr.over input").check();
  await p.click("#ipGo"); await p.waitForTimeout(150);
  const ask = await p.innerText("#okBody");
  ok("入れる前に、上書きする予定を名指しする", /上書きするのは 1件/.test(ask) && /音楽会の練習 → 交通教室/.test(ask), ask);
  await p.click("#okYes");
  await at("入れた", {cur:3, go:"閉じる", off:[false, false, false]});
  ok("取り消せる件数は、中身の変わったコマだけ", (await look()).st[2] === "取り消せる 2件", (await look()).st);
  ok("まだ保存していないことを言う", /まだ全員には届いていない/.test(await p.innerText("#ipJust")));
  await p.click("#ipStep2");
  await at("入れた後に確かめる段を見る（二重に入れられない）", {cur:2, go:"入れた（押せない）"});
  await p.click("#ipStep3");
  await p.locator("#ipHist button[data-imp]").first().click(); await p.waitForTimeout(150);
  await p.click("#okYes");
  await at("取り消した", {cur:3, go:""});
  ok("上書きした予定が戻る", await p.evaluate(() => {
    const L = SLOTS.filter(s => s.kind === "lesson").map(s => s.id);
    return week().school[ck(1, L[2])].title === "音楽会の練習" && !week().school[ck(0, L[2])];
  }));
  await p.click("#ipClose");
  await p.evaluate(() => { setLock(true); openImpPlan("events"); });
  await p.waitForTimeout(250); await p.click("#ipSheetRead");
  await at("ロック中", {cur:2, go:"3件を入れる（押せない）"});
  ok("ロック中の理由が見える", await p.isVisible("#ipLock"));
  await p.click("#ipClose"); await p.evaluate(() => setLock(false));

  /* 行事名が同じでも、備考が書き替わるなら上書き。同じ備考・備考なしの行は「同じ」 */
  await p.evaluate(() => {
    const L = SLOTS.filter(s => s.kind === "lesson").map(s => s.id), sc = week().school;
    for(const d of [0, 1, 2]) sc[ck(d, L[3])] = {title:"避難訓練", note:"校庭 & 体育館".replace("&", "&amp;"), subject:null};
    const day = i => iso(addDays(monday, i));
    window.__sheet = [["日付","校時","対象","行事名","備考"],
      [day(0), "4", "全校", "避難訓練", "教室で待機"], [day(1), "4", "全校", "避難訓練", "校庭 & 体育館"],
      [day(2), "4", "全校", "避難訓練", ""]];
    openImpPlan("events");
  });
  await p.waitForTimeout(250); await p.click("#ipSheetRead"); await p.waitForTimeout(250);
  const memo = await p.evaluate(() => [...document.querySelectorAll("#ipGrid tr")].map(r => r.innerText.replace(/\s+/g, " ").trim()));
  ok("備考だけが変わる行も、上書きとして見せる",
     /上書きする 1件/.test(memo[1]) && /避難訓練（備考：教室で待機） ⚠ 避難訓練（備考：校庭 & 体育館）/.test(memo[2]), memo);
  ok("備考が同じ・備考なしの行は「同じ」", memo.filter(r => /避難訓練 同じ$/.test(r)).length === 2, memo);
  await p.click("#ipGo"); await p.waitForTimeout(150);
  const memoAsk = await p.innerText("#okBody");
  ok("入れる前の確認にも、備考の書き替えが出る",
     /上書きするのは 1件/.test(memoAsk) && /（備考：校庭 & 体育館） → 避難訓練（備考：教室で待機）/.test(memoAsk), memoAsk);
  await p.keyboard.press("Escape"); await p.waitForTimeout(100);
  await p.click("#ipClose");

  ok("入口と下の段は、どの状態でも動かない", new Set(seen.map(x => x[1].pos)).size === 1, seen.map(x => x[0] + " " + x[1].pos));
  ok("入口の字が切れない・はみ出さない", seen.every(x => !x[1].cut.length && !x[1].over), seen.map(x => [x[0], x[1].cut, x[1].over]));

  /* 時数表の窓は、これまでの形のまま */
  await p.evaluate(() => openView({kind:"class", cls:"5-1"})); await p.waitForTimeout(300);
  ok("クラスを開くと、設定の時数表の札が押せる", await card() === "false,雛形を出して、貼り戻す", await card());
  const tally = await p.evaluate(() => { openImpPlan("tally");
    const v = id => document.getElementById(id).getClientRects().length > 0;
    return {steps:v("ipSteps"), sheet:v("ipSheetRead"), read:v("ipRead"), go:document.getElementById("ipGo").textContent,
            table:v("ipTable"), close:document.getElementById("ipClose").textContent}; });
  ok("時数表の窓には段階を出さない", !tally.steps && !tally.sheet && tally.read && tally.table
     && tally.go === "学年の各クラスに入れる" && tally.close === "やめる", tally);

  /* 1〜3月は、年度の翌年 */
  const y = await p.evaluate(() => {
    const d = t => impDocRead(t).rows.map(x => iso(x.dt)).join(), day = "\n14 木 避難訓練 3h\n";
    return {fy: fy(), 字なし: d("1月" + day), 年度: d(fy() + "年度 年間行事計画\n11月\n12 木 音楽会 3h\n1月" + day),
            暦: d((fy() + 1) + "年 1月行事計画（児童）" + day)};
  });
  const jan = (y.fy + 1) + "-01-14";
  ok("1〜3月の予定は、年度の翌年に入る", y.字なし === jan && y.年度 === y.fy + "-11-12," + jan && y.暦 === jan, y);
  ok("画面のエラーなし", !errs.length, errs);
  await p.close();
}
/* 児童・教師用端末の表示域と、画面を半分にした幅 */
await Promise.all([run(1366, 650), run(683, 650)]);
await b.close();
console.log(ng ? "\n× " + ng + "件" : "\n○ ぜんぶ通った");
process.exit(ng ? 1 : 0);
