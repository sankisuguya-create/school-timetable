/* ── 処理中の全面表示 ──────────────────────────
   **シートへ書いているあいだは、次の操作を受け付けない。**

   止めるのは書き込みだけ ── 保存・たんぽぽ出力・年度の検査・年度の退避。
   週を開く読み込みは今までどおり止めない（サイドバーの細い印のまま）。
   控えで描いた紙を読みながら週を繰れる手ざわりを、ここで殺さない。

   書き込みの途中に別の操作が挟まると、送った内容と画面が食い違う。
   食い違ったことに誰も気づかないまま刷られるのが、いちばん高くつく。

   出し方は <dialog>.showModal()。ふつうの div を重ねると、たんぽぽの窓が
   開いているあいだはその窓の下に潜る（開いている窓は最前面の層にいる）。
   showModal なら窓の上に乗り、まわり全部が触れなくなる。
   遮断はブラウザ側の仕組みなので、Tab でも Enter でも抜けられない。

   ・200ms 待ってから出す。すぐ終わる処理でちらつかせない
   ・**遮断は押した瞬間から効く。** 出ていない 200ms のあいだは guard() が受ける
   ・20秒返らなければ自分で解いて知らせる。掴んだまま固まらせない

   **処理中の文は、この窓だけが持つ。**（→ - の principles/operation-feel.md 3.2）
   押したボタンの横の欄に「検査しています…」と書くと、200ms 後に窓が出たとき
   同じことを言う文が窓の後ろに透けて、2か所に出る。だから呼ぶ側は文を書かない。

   その代わり、押したボタン（from）を渡せば、**押した瞬間に**そのボタンへ
   回る点（.ldots）を付け、終わったら外す。答える問いが違う2つを分けて置く：
     ボタンの点  ＝ 受付「押せた」。0.1秒以内に、押した部品そのものに出す
     全面の窓    ＝ 何をしているか・閉じると届かないこと。待ちが続くときだけ出す
   窓が出る前の 200ms も、窓が番犬で解かれたあとも、点がボタンに残るので
   「押したのに何も起きない」時間を作らない（番犬が解くときは点も外す）。

   例外：保存ボタンは、ボタンの字そのものが保存の状態（保存ずみ・保存（3））の
   置き場なので、送るあいだは字を「保存中」にする（→ main.js paintSave）。 */
const Wait = (() => {
  let DELAY = 200;            /* これより短い処理では出さない */
  let DOG   = 20000;          /* 返らない処理を、いつまでも掴ませない */
  const live  = new Map();    /* id -> {text, shown, show, dog, sending, from} */
  let seq = 0, wired = false;

  /* 送っている最中か。**1つでもシートへ送っているなら小見出しに警告を出す。**
     週を開く読み込み（閉じても何も失わない）と区別するための印 */
  const sending = () => {
    for(const w of live.values()) if(w.sending) return true;
    return false;
  };

  /* Esc で閉じられると、書いている途中に画面が開いてしまう。
     閉じ方をこちらだけが持つ */
  function wire(d){
    if(wired || !d) return;
    wired = true;
    d.addEventListener("cancel", ev => ev.preventDefault());
  }

  function first(){
    for(const w of live.values()) if(w.shown) return w;
    return null;
  }
  function paint(){
    const d = $("wait");
    if(!d) return;
    wire(d);
    const w = first();
    if(w){
      const t = $("waitTxt"), s = $("waitSub");
      if(t) t.textContent = w.text;
      /* **シートへ送っているあいだは、閉じると届かない。** 送る系の表示にだけ
         この1行を足す。読み込み中に出ても意味が無いので出さない */
      if(s) s.textContent = sending()
        ? "終わるまで、他の操作はできません　途中で閉じると送信されません"
        : "終わるまで、他の操作はできません";
      if(!d.open) d.showModal();
    } else if(d.open){
      d.close();
    }
  }

  /* 押したボタンの受付の印。**同じボタンで2つ待っていれば、最後の1つが
     終わるまで外さない** */
  const MARK = "wmark";
  function mark(el){
    if(!el || !el.isConnected) return;
    el.setAttribute("aria-busy", "true");
    if(!el.querySelector(":scope > ." + MARK))
      el.insertAdjacentHTML("beforeend",
        "<span class='ldots " + MARK + "' aria-hidden='true'></span>");
  }
  function unmark(el){
    if(!el) return;
    for(const w of live.values()) if(w.from === el) return;
    el.removeAttribute("aria-busy");
    for(const x of el.querySelectorAll(":scope > ." + MARK)) x.remove();
  }

  /* 始める。**返ってきた札を必ず end() に渡す。**
     シートへ送る処理は sending=true を渡す ── 小見出しに
     「途中で閉じると送信されません」が出る（読むだけの処理は出さない）。
     from ＝ 押したボタン。渡すと、押した瞬間からそのボタンに点が回る */
  function begin(text, send, from){
    const id = ++seq;
    const w = {text:text || "処理しています", shown:false, show:0, dog:0,
               sending:!!send, from: from || null};
    mark(w.from);
    w.show = setTimeout(() => { w.shown = true; paint(); }, DELAY);
    w.dog  = setTimeout(() => {
      live.delete(id); clearTimeout(w.show); unmark(w.from); paint();
      toast("<b>返事がありません</b>　" + escText(w.text)
          + "が20秒たっても終わらなかった。回線を確かめて、もう一度押す");
    }, DOG);
    live.set(id, w);
    return id;
  }
  /* 終える。2回渡しても、番犬が先に解いていても、何も起きない */
  function end(id){
    const w = live.get(id);
    if(!w) return;
    clearTimeout(w.show); clearTimeout(w.dog);
    live.delete(id);
    unmark(w.from);
    paint();
  }

  const busy = () => live.size > 0;

  /* 押した瞬間の関門。**出る前の 200ms も、ここが受ける。**
     窓が出てしまえばブラウザが止めるが、出るまでの隙に2回目が通ると
     同じものを2回シートへ送ることになる */
  function guard(){
    const w = live.values().next().value;
    if(!w) return true;
    toast("<b>" + escText(w.text) + "</b>　終わるまで待つ");
    return false;
  }

  /* 間合いを縮める口。**検査からだけ呼ぶ。**
     20秒を待つ検査は書けないので、番犬が本当に解くかをここで短くして見る。
     画面のどこからも呼んでいない（呼んでも出る間合いが変わるだけ） */
  function tune(delay, dog){ DELAY = delay; DOG = dog; }

  return {begin, end, busy, guard, tune};
})();
