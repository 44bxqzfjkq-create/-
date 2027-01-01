/**
 * ツムツム代行：受付システム本体
 *
 * お客さん … 注文フォーム → LINEで受付完了 → 納品のお知らせ → 「ありがとう」で完了
 * 管理者   … 管理ページ（?page=admin）
 * 代行者   … 代行者ページ（?page=worker）※必要な情報だけ見える
 * ボット   … Bot.gs（LINEの自動返信）
 *
 * 秘密の文字（パスワード・APIキー・Webhook URL）は、このファイルには書きません。
 * 「プロジェクトの設定 → スクリプト プロパティ」に保存します（README.md 参照）。
 */

// ===== 設定（商品と金額・列の並びなど。秘密ではないものだけ）=====
var CONFIG = {
  MENUS: {
    "コイン指定（5万〜2億）": 300,
    "プレイヤーレベルMAX": 200,
    "ツムレベルMAX 1体": 300,
    "スコアカンスト（指定可能）": 200,
    "プレミアムBOX完売": 1500,
    "セレクトBOX完売": 1000,
    "依頼優先権": 300,
    "BAN保証": 300
  },
  SHEET_NAME: "受付",
  HEADER: ["受付日時", "受付番号", "依頼者", "希望メニュー", "数量", "金額", "連絡先", "備考", "支払い写真", "ステータス"],
  // 注文フォームのいちばん上に出す「お知らせ」。UNTIL の日になったら、自動で出なくなる（古いお知らせが残らないように）。
  // 文を変えるときは TEXT を、出す期間を変えるときは UNTIL（yyyy/MM/dd）を書き換える。出したくないときは TEXT を "" にする
  NOTICE: {
    UNTIL: "2027/01/04",
    TEXT: "🎍 年末年始は、ご注文が集中しています。\n納品まで、いつもより時間がかかることがあります。\n\n⚡ お急ぎの方は「依頼優先権（＋300円）」を付けると、先に対応します。\n🛡 「BAN保証（＋300円）」は、注意事項を守っていただいた場合に限ります。"
  },
  STATUSES: ["未対応", "代行中", "再入力待ち", "納品済", "完了", "保留"], // 保留：いったん横に置く（管理ページの「要対応」と代行者ページから消える。お客さんには何も届かない）
  DEFAULT_STATUS: "未対応",
  RECEIPT_PREFIX: "T",
  TIMEZONE: "Asia/Tokyo",
  APP_TITLE: "受付フォーム",
  PHOTO_FOLDER_NAME: "受付_支払い写真",
  REQUIRE_PHOTO: true,
  PRIORITY_KEYWORD: "依頼優先権",
  REMIND_MINUTES: 30,
  AUTO_COMPLETE_HOURS: 24,   // 納品済のまま返事がないとき、何時間で自動で完了にするか
  // いたずら・嫌がらせ対策
  LIMITS: {
    REQUESTER: 50, CONTACT: 300, NOTE: 500,   // 入力できる文字数
    PHOTO_CHARS: 7000000,                      // 写真の大きさ（約5MB）
    MAX_AMOUNT: 100000,                        // 金額の上限
    ORDERS_PER_10MIN: 20,                      // 10分間に受け付ける注文の数（全体）
    LOGIN_FAILS: 20                            // パスワード間違いが10分にこの回数を超えたら、10分ロック
  }
};

// 見出しの右側にある「内部用の列」（自動で隠します）
var MSG_ID_COL = CONFIG.HEADER.length + 1; // Discordのメッセージ番号（完了で消すため）
var TOKEN_COL = CONFIG.HEADER.length + 2;  // 確認コードの元（LINE連携用）
var REMIND_COL = CONFIG.HEADER.length + 3; // リマインド済みの印
var LINE_COL = CONFIG.HEADER.length + 4;   // お客さんのLINE（連携後に入る）
var FIX_COL = CONFIG.HEADER.length + 5;    // お客さんがアカウントを入力し直した回数
var DELIVERED_COL = CONFIG.HEADER.length + 6; // 納品済にした日時（自動で完了にするため）
var STARTED_COL = CONFIG.HEADER.length + 7;   // 代行者が「代行を始める」を押した日時
var TICKET_COL = CONFIG.HEADER.length + 8;    // Discordの注文チケット（フォーラムの投稿）の番号

// ===== 小さな道具 =====
function prop(name) {
  // 貼り付けたときに入りがちな、前後の空白・改行は取りのぞく
  return String(PropertiesService.getScriptProperties().getProperty(name) || "").trim();
}
function col(name) { return CONFIG.HEADER.indexOf(name) + 1; }
/** このアプリのURL（スクリプト プロパティに APP_URL があれば、それを使う）*/
function appUrl() { return prop("APP_URL") || ScriptApp.getService().getUrl(); }
function makeToken() { return Utilities.getUuid().replace(/-/g, ""); }
function ordersSheet() { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_NAME); }

function lockRun(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/** シートの日時セルは、文字でも日付でも入っていることがあるので、同じ形の文字にそろえる */
function fmtCell(v) {
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, "yyyy/MM/dd HH:mm:ss");
  return String(v === null || v === undefined ? "" : v);
}
function toDate(v) {
  if (v instanceof Date) return v;
  var d = new Date(String(v).replace(/-/g, "/"));
  return isNaN(d.getTime()) ? null : d;
}
function normStatus(s) {
  s = String(s || "").trim();
  if (!s) return "未対応";
  if (s.indexOf("対応中") >= 0) return "代行中"; // 以前の呼び名
  return s;
}
function isPriorityMenu(menuText) {
  return String(menuText || "").indexOf(CONFIG.PRIORITY_KEYWORD) >= 0;
}
function isAdmin(key) { return checkKey("ADMIN_KEY", key, "管理ページ"); }
function isWorker(key) { return checkKey("WORKER_KEY", key, "代行者ページ"); }

/**
 * パスワードの確認。間違いが続いたら（総当たりで当てようとされたら）、しばらくロックして管理者に知らせる。
 * ※ロック中は、正しいパスワードでも10分間入れません。
 */
function checkKey(propName, key, label) {
  var k = prop(propName);
  if (!k) return false;
  var cache = CacheService.getScriptCache();
  if (cache.get("lock_" + propName)) return false;
  if (String(key) === k) return true;
  var n = Number(cache.get("fail_" + propName) || 0) + 1;
  cache.put("fail_" + propName, String(n), 600);
  if (n >= CONFIG.LIMITS.LOGIN_FAILS) {
    cache.put("lock_" + propName, "1", 600);
    cache.remove("fail_" + propName);
    notifyAdmin("🚨 " + label + "のパスワード間違いが続いたため、10分間ロックしました。心当たりがなければ、パスワードを変えてください。");
  }
  try { Utilities.sleep(500); } catch (e) {} // 総当たりを遅くする
  return false;
}

/** LINEで「受付番号 ○○ コード ○○」と送ってもらうためのリンク */
function buildLineUrl(basicId, text) {
  var id = String(basicId || "").trim();
  if (!id) return "";
  if (id.charAt(0) !== "@") id = "@" + id;
  return "https://line.me/R/oaMessage/@" + encodeURIComponent(id.slice(1)) + "/?" + encodeURIComponent(text);
}

// ===== 画面を開く =====
function doGet(e) {
  var page = (e && e.parameter && e.parameter.page) ? e.parameter.page : "form";
  if (page === "admin" || page === "worker") {
    return HtmlService.createHtmlOutputFromFile(page)
      .setTitle(page === "admin" ? "管理ページ" : "代行者ページ")
      .addMetaTag("viewport", "width=device-width, initial-scale=1")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  if (page === "faq") return faqPage(); // お客さん：よくある質問
  if (page === "claim") return claimPage(e.parameter.t); // Discordの「💬 今から対応する」
  if (page === "item") return itemPage(e.parameter.no, e.parameter.t); // アカウント販売：受け取りページ
  if (page === "fix") { // お客さん：アカウントの入力し直し
    var f = HtmlService.createTemplateFromFile("fix");
    f.no = String(e.parameter.no || "");
    f.tk = String(e.parameter.t || "");
    return f.evaluate()
      .setTitle("アカウントの再入力")
      .addMetaTag("viewport", "width=device-width, initial-scale=1")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  var t = HtmlService.createTemplateFromFile("form");
  t.menusJson = JSON.stringify(CONFIG.MENUS);
  // アカウント販売のページは、同じフォームを「販売の形」で出す（ゲームごとに分けて見せるので、ゲームの一覧も渡す）
  t.shopJson = page === "shop" ? JSON.stringify({ games: SHOP.GAMES, items: shopList() }) : "null";
  t.appTitle = page === "shop" ? "アカウント販売" : CONFIG.APP_TITLE;
  t.requirePhoto = CONFIG.REQUIRE_PHOTO ? "true" : "false";
  t.noticeJson = JSON.stringify(page === "shop" ? "" : formNotice()); // 年末年始の混雑などのお知らせ（ツムツムの注文フォームだけ）
  return t.evaluate()
    .setTitle(CONFIG.APP_TITLE)
    .addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** よくある質問のページ（FixedReplies.gs の FAQ_LIST から作る。質問を押すと、答えが開く）*/
function faqPage() {
  var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };
  var body = (typeof FAQ_LIST === "undefined" ? [] : FAQ_LIST).map(function (g) {
    return "<h2>" + esc(g.title) + "</h2>" + g.items.map(function (f) {
      return "<details><summary>" + esc(f.q) + "</summary><p>" + esc(f.a).replace(/\n/g, "<br>") + "</p></details>";
    }).join("");
  }).join("");
  var html = '<!doctype html><html><head><meta charset="utf-8"><style>' +
    '*{box-sizing:border-box}body{margin:0;padding:20px 14px 40px;background:#f3f5f9;color:#1f2733;font-family:-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;line-height:1.7}' +
    'main{max-width:560px;margin:0 auto}h1{font-size:22px;color:#0b2350;margin:4px 4px 2px}.lead{font-size:14px;color:#5b6677;margin:0 4px 6px}' +
    'h2{font-size:16px;color:#0b2350;margin:22px 4px 8px;padding-left:10px;border-left:5px solid #c9a14a}' +
    'details{background:#fff;border:1px solid #dfe4ed;border-radius:12px;margin:8px 0;overflow:hidden}' +
    'summary{list-style:none;cursor:pointer;padding:14px 44px 14px 16px;font-weight:700;font-size:16px;position:relative}summary::-webkit-details-marker{display:none}' +
    'summary::before{content:"Q. ";color:#c9a14a}summary::after{content:"＋";position:absolute;right:16px;top:12px;font-size:20px;color:#0b2350}details[open] summary::after{content:"－"}' +
    'details[open] summary{background:#f7f9fc}p{margin:0;padding:12px 16px 16px;font-size:15px;border-top:1px solid #eef1f6}' +
    '.end{margin-top:26px;padding:16px;background:#0b2350;color:#fff;border-radius:12px;font-size:15px;text-align:center}' +
    '</style></head><body><main><h1>❓ よくある質問</h1><div class="lead">質問を押すと、答えが開きます。</div>' + body +
    '<div class="end">💬 見つからないときは<br>この画面を閉じて、LINEのトークで<br>そのまま質問を送ってください</div></main></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle("よくある質問").addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** 注文フォームのいちばん上に出すお知らせ（期間を過ぎていたら、空）*/
function formNotice() {
  var n = CONFIG.NOTICE || {};
  if (!n.TEXT) return "";
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy/MM/dd") < String(n.UNTIL || "") ? String(n.TEXT) : "";
}

// ===== お客さん：注文を受け取る =====
function submitOrder(input) {
  var sheet = ordersSheet();
  if (!sheet) return { ok: false, message: "受付シートがありません。setup を実行してください。" };

  var selected = input.selected || [];
  var requester = String(input.requester || "").trim();
  var account = String(input.contact || "").trim();
  var note = String(input.note || "").trim();
  var amount = Number(input.amount);

  var chosen = [];
  for (var i = 0; i < selected.length; i++) {
    var nm = String(selected[i] || "").trim();
    if (CONFIG.MENUS.hasOwnProperty(nm) && chosen.indexOf(nm) < 0) chosen.push(nm);
  }
  if (!chosen.length) return { ok: false, message: "商品を1つ以上選んでください。" };
  if (!requester) return { ok: false, message: "ご依頼者（LINEの表示名）を入力してください。" };
  if (!account) return { ok: false, message: "代行するアカウントを入力してください。" };
  if (!(amount >= 0) || isNaN(amount) || amount > CONFIG.LIMITS.MAX_AMOUNT) return { ok: false, message: "金額を正しく入力してください。" };
  if (requester.length > CONFIG.LIMITS.REQUESTER) return { ok: false, message: "ご依頼者の名前が長すぎます。" };
  if (account.length > CONFIG.LIMITS.CONTACT) return { ok: false, message: "代行するアカウントの入力が長すぎます。" };
  if (note.length > CONFIG.LIMITS.NOTE) return { ok: false, message: "備考は" + CONFIG.LIMITS.NOTE + "文字以内でお願いします。" };

  var hasImage = !!(input.image && input.image.dataUrl);
  if (CONFIG.REQUIRE_PHOTO && !hasImage) return { ok: false, message: "支払いの写真を添付してください。" };
  if (hasImage && String(input.image.dataUrl).length > CONFIG.LIMITS.PHOTO_CHARS) return { ok: false, message: "写真が大きすぎます。スクリーンショットを添付してください。" };

  // 同じ内容の連続送信（押しすぎ）を60秒止める
  var cache = CacheService.getScriptCache();
  var sig = "sub_" + Utilities.base64EncodeWebSafe(account + "|" + amount + "|" + chosen.join(",")).slice(0, 200);
  if (cache.get(sig)) return { ok: false, message: "同じ内容が連続で送信されています。少し待ってからお試しください。" };
  // いたずらで大量に送られたときの歯止め（全体で10分に20件まで）
  var burst = Number(cache.get("orders_10m") || 0);
  if (burst >= CONFIG.LIMITS.ORDERS_PER_10MIN) {
    if (!cache.get("orders_10m_notified")) {
      cache.put("orders_10m_notified", "1", 600);
      notifyAdmin("🚨 10分間に注文が" + CONFIG.LIMITS.ORDERS_PER_10MIN + "件を超えたので、受付を一時的に止めています（いたずらの可能性）。本当の注文なら、Code.gs の ORDERS_PER_10MIN を増やしてください。");
    }
    return { ok: false, message: "ただいま注文が集中しています。少し時間をおいてお試しください。" };
  }

  var result;
  try {
    result = lockRun(function () {
      var now = new Date();
      // 同じ人がパスワードなどを直してフォームから送り直したとき：新しい依頼は作らず、前の依頼のアカウントだけ入れ替える
      var dup = findResubmitRow(sheet, account, chosen.join(", "));
      if (dup) {
        var was = normStatus(sheet.getRange(dup, col("ステータス")).getValue());
        sheet.getRange(dup, col("連絡先")).setValue(account);
        sheet.getRange(dup, FIX_COL).setValue((Number(sheet.getRange(dup, FIX_COL).getValue()) || 0) + 1);
        if (was === "再入力待ち") sheet.getRange(dup, col("ステータス")).setValue("代行中");
        return { row: dup, resubmit: true, was: was, token: String(sheet.getRange(dup, TOKEN_COL).getValue()),
          record: { "受付番号": String(sheet.getRange(dup, col("受付番号")).getValue()) } };
      }
      var receiptNo = generateReceiptNo(sheet, now);
      var photoUrl = hasImage ? savePhotoToDrive(input.image, receiptNo) : "";
      var record = {
        "受付日時": Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy/MM/dd HH:mm:ss"),
        "受付番号": receiptNo, "依頼者": requester, "希望メニュー": chosen.join(", "),
        "数量": chosen.length, "金額": amount, "連絡先": account, "備考": note,
        "支払い写真": photoUrl, "ステータス": CONFIG.DEFAULT_STATUS
      };
      sheet.appendRow(CONFIG.HEADER.map(function (c) { return record[c] !== undefined ? record[c] : ""; }));
      var row = sheet.getLastRow();
      var token = makeToken();
      sheet.getRange(row, TOKEN_COL).setValue(token);
      if (isPriorityMenu(record["希望メニュー"])) {
        sheet.getRange(row, 1, 1, CONFIG.HEADER.length).setBackground("#fff2cc");
      }
      return { row: row, record: record, token: token };
    });
  } catch (e) {
    return { ok: false, message: "受付に失敗しました。もう一度お試しください。（" + (e && e.message ? e.message : e) + "）" };
  }
  cache.put(sig, "1", 60);
  cache.put("orders_10m", String(burst + 1), 600);

  if (result.resubmit) {
    try {
      orderNotice(sheet, result.row, "🔁 " + result.record["受付番号"] + " のお客さんが、フォームからアカウントを送り直しました。新しい依頼は作らず、前の依頼のアカウントを入れ替えました" +
        (result.was === "再入力待ち" ? "（代行者ページに戻っています）" : "（状態は「" + result.was + "」のまま）"), false);
      if (result.was === "再入力待ち") ticketOnStatus(sheet, result.row, "代行中");
    } catch (e) { Logger.log("送り直しの通知に失敗: " + e); }
  } else {
    try { notifyDiscord(result.record, result.row); }
    catch (e) { Logger.log("Discord通知に失敗: " + e); }
  }

  var receiptNo2 = result.record["受付番号"];
  var lineText = "受付番号 " + receiptNo2 + " コード " + result.token.substring(0, 6);
  return {
    ok: true,
    receiptNo: receiptNo2,
    lineText: lineText,
    lineUrl: buildLineUrl(prop("LINE_BASIC_ID"), lineText)
  };
}

function generateReceiptNo(sheet, now) {
  var prefix = CONFIG.RECEIPT_PREFIX + "-" + Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyyMMdd") + "-";
  var last = sheet.getLastRow();
  var count = 0;
  if (last >= 2) {
    var v = sheet.getRange(2, col("受付番号"), last - 1, 1).getValues();
    for (var i = 0; i < v.length; i++) { if (String(v[i][0]).indexOf(prefix) === 0) count++; }
  }
  return prefix + ("00" + (count + 1)).slice(-3);
}

function savePhotoToDrive(image, receiptNo) {
  var m = /^data:([^;]+);base64,(.+)$/.exec(image.dataUrl || "");
  if (!m) throw new Error("画像データの形式が不正です。");
  var ext = m[1].indexOf("png") >= 0 ? "png" : "jpg";
  var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], receiptNo + "_payment." + ext);
  var it = DriveApp.getFoldersByName(CONFIG.PHOTO_FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(CONFIG.PHOTO_FOLDER_NAME);
  var file = folder.createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  return file.getUrl();
}

/**
 * フォームからの「送り直し」の相手を探す：同じメールアドレス・同じメニューで、進んでいる（未対応・代行中・再入力待ち）24時間以内の依頼のうち、
 * アカウントの中身（パスワードなど）が違うもの。なければ 0。
 * まったく同じ中身のときは、同じ商品をもう1つ頼んだのかもしれないので、今までどおり新しい依頼にする
 */
function findResubmitRow(sheet, account, menu) {
  var last = sheet.getLastRow();
  if (last < 2 || typeof accountKey !== "function") return 0;
  var key = accountKey(account);
  if (!key) return 0;
  var since = Utilities.formatDate(new Date(Date.now() - 24 * 3600000), CONFIG.TIMEZONE, "yyyy/MM/dd HH:mm:ss"); // 文字のまま比べる（時差でずれないように）
  var v = sheet.getRange(2, 1, last - 1, CONFIG.HEADER.length).getValues();
  for (var i = v.length - 1; i >= 0; i--) {
    var st = normStatus(v[i][col("ステータス") - 1]), old = String(v[i][col("連絡先") - 1]);
    // まとめる相手は、今まさに進んでいる依頼だけ。保留の依頼にまとめると、「要対応」にも代行者ページにも出ないまま、見落としてしまう
    if ((st !== "未対応" && st !== "代行中" && st !== "再入力待ち") || String(v[i][col("希望メニュー") - 1]) !== menu) continue;
    if (fmtCell(v[i][col("受付日時") - 1]) < since || old === account || accountKey(old) !== key) continue;
    return i + 2;
  }
  return 0;
}

// ===================================================================
// 🎮 アカウント販売（ツムツム代行とは別のもの）
// ===================================================================
// 【在庫の置き場所】スプレッドシートの「在庫」シート。1行＝1つのアカウント。IDとパスワードは、ここにだけ入れる。
//   あなたが入れるのは「ゲーム・商品名・価格・ID・パスワード・メモ」。在庫番号・状態・登録日は自動で入る。
// 【流れ】
//   1. お客さんが販売ページ（?page=shop）で商品を1つ選び、PayPayで払って送信
//      →「受付」シートに注文が1行できる（受付番号・LINEとの結びつけ・Discordの通知・売上・管理ページは、ツムツムの注文と同じ）
//      → その時点で、在庫を1つ「取り置き」にする（同じアカウントを2人に売らないため）
//   2. あなたが管理ページで支払いを確かめて「アカウントを渡す」（＝納品済）
//      → お客さんのLINEに、受け取りページ（?page=item）のリンクが届く。在庫は「売れた」になる
//      → IDとパスワードは、LINEのトークやDiscordには書かない。受け取りページでだけ見せる
//   3. お客さんの「OK」か24時間で、自動で完了
// 【ツムツム代行とのちがい】代行者ページには出ない。「代行中」「再入力待ち」は使わない。お客さんのIDやパスワードは預からない。
//   注文を「保留」にすると、取り置きを外して在庫に戻す（キャンセルのとき用）
var SHOP = {
  SHEET: "在庫",
  HEADER: ["在庫番号", "ゲーム", "商品名", "価格", "ID", "パスワード", "メモ", "状態", "受付番号", "登録日", "売れた日"],
  GAMES: ["プロスピ", "ドラゴンボールレジェンズ", "ポケポケ", "イーフット"],
  STATES: ["在庫あり", "取り置き", "売れた", "売らない"],
  MENU_PREFIX: "【アカウント】", SEP: "｜"
};
function isShopMenu(menu) { return String(menu || "").indexOf(SHOP.MENU_PREFIX) === 0; }
function shopMenuName(game, name) { return SHOP.MENU_PREFIX + game + SHOP.SEP + name; }

/** 「在庫」シート（なければ作る）*/
function shopSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHOP.SHEET);
  if (!sh) {
    sh = ss.insertSheet(SHOP.SHEET);
    sh.getRange(1, 1, 1, SHOP.HEADER.length).setValues([SHOP.HEADER]).setFontWeight("bold").setBackground("#f1f3f4");
    sh.setFrozenRows(1);
    var n = Math.max(sh.getMaxRows() - 1, 1);
    sh.getRange(2, 2, n, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(SHOP.GAMES, true).build());
    sh.getRange(2, 8, n, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(SHOP.STATES, true).build());
  }
  return sh;
}

/** 在庫を読む。入力されたばかりの行には、在庫番号・状態・登録日を自動で入れる */
function shopRows() {
  var sh = shopSheet(), last = sh.getLastRow(), out = [];
  if (last < 2) return out;
  var v = sh.getRange(2, 1, last - 1, SHOP.HEADER.length).getValues(), max = 0;
  v.forEach(function (r) { var m = /^A-(\d+)$/.exec(String(r[0])); if (m) max = Math.max(max, Number(m[1])); });
  for (var i = 0; i < v.length; i++) {
    var r = v[i], game = String(r[1]).trim(), name = String(r[2]).trim(), price = Number(r[3]);
    if (!game || !name || !(price > 0) || !String(r[4]).trim()) continue; // 入力のとちゅうの行は、まだ売らない
    if (!String(r[0])) { r[0] = "A-" + ("000" + (++max)).slice(-4); sh.getRange(i + 2, 1).setValue(r[0]); }
    if (!String(r[7])) { r[7] = "在庫あり"; sh.getRange(i + 2, 8).setValue(r[7]); }
    if (!r[9]) sh.getRange(i + 2, 10).setValue(new Date());
    out.push({ row: i + 2, id: String(r[0]), game: game, name: name, price: price, loginId: String(r[4]), pass: String(r[5]),
      state: String(r[7]), receiptNo: String(r[8]) });
  }
  return out;
}

/** 販売ページに出す商品の一覧（ゲーム・商品名・価格ごとにまとめて、残りの数を付ける。IDやパスワードは渡さない）*/
function shopList() {
  var map = {}, out = [];
  shopRows().forEach(function (s) {
    if (s.state !== "在庫あり") return;
    var k = s.game + SHOP.SEP + s.name + SHOP.SEP + s.price;
    if (!map[k]) { map[k] = { game: s.game, name: s.name, price: s.price, left: 0 }; out.push(map[k]); }
    map[k].left++;
  });
  var order = function (g) { var i = SHOP.GAMES.indexOf(g); return i < 0 ? 99 : i; };
  return out.sort(function (a, b) { return order(a.game) - order(b.game) || a.price - b.price; });
}

/** 販売ページからの注文 */
function submitShopOrder(input) {
  var sheet = ordersSheet();
  if (!sheet) return { ok: false, message: "受付シートがありません。setup を実行してください。" };
  input = input || {};
  var requester = String(input.requester || "").trim(), note = String(input.note || "").trim();
  var game = String(input.game || "").trim(), name = String(input.name || "").trim();
  if (!game || !name) return { ok: false, message: "商品を1つ選んでください。" };
  if (!requester) return { ok: false, message: "ご購入者（LINEの表示名）を入力してください。" };
  if (requester.length > CONFIG.LIMITS.REQUESTER) return { ok: false, message: "お名前が長すぎます。" };
  if (note.length > CONFIG.LIMITS.NOTE) return { ok: false, message: "備考は" + CONFIG.LIMITS.NOTE + "文字以内でお願いします。" };
  var hasImage = !!(input.image && input.image.dataUrl);
  if (CONFIG.REQUIRE_PHOTO && !hasImage) return { ok: false, message: "支払いの写真を添付してください。" };
  if (hasImage && String(input.image.dataUrl).length > CONFIG.LIMITS.PHOTO_CHARS) return { ok: false, message: "写真が大きすぎます。スクリーンショットを添付してください。" };
  var cache = CacheService.getScriptCache(), burst = Number(cache.get("orders_10m") || 0);
  if (burst >= CONFIG.LIMITS.ORDERS_PER_10MIN) return { ok: false, message: "ただいま注文が集中しています。少し時間をおいてお試しください。" };

  var result;
  try {
    result = lockRun(function () {
      var stock = shopRows().filter(function (s) { return s.state === "在庫あり" && s.game === game && s.name === name; })[0];
      if (!stock) return null;
      var now = new Date(), receiptNo = generateReceiptNo(sheet, now);
      var record = {
        "受付日時": Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy/MM/dd HH:mm:ss"),
        "受付番号": receiptNo, "依頼者": requester, "希望メニュー": shopMenuName(game, name),
        "数量": 1, "金額": stock.price, "連絡先": "在庫 " + stock.id, "備考": note,
        "支払い写真": hasImage ? savePhotoToDrive(input.image, receiptNo) : "", "ステータス": CONFIG.DEFAULT_STATUS
      };
      sheet.appendRow(CONFIG.HEADER.map(function (c) { return record[c] !== undefined ? record[c] : ""; }));
      var row = sheet.getLastRow(), token = makeToken();
      sheet.getRange(row, TOKEN_COL).setValue(token);
      shopSheet().getRange(stock.row, 8, 1, 2).setValues([["取り置き", receiptNo]]); // 同じアカウントを2人に売らない
      return { row: row, record: record, token: token };
    });
  } catch (e) {
    return { ok: false, message: "受付に失敗しました。もう一度お試しください。（" + (e && e.message ? e.message : e) + "）" };
  }
  if (!result) return { ok: false, message: "すみません、この商品はちょうど売り切れました。ほかの商品をお選びください。" };
  cache.put("orders_10m", String(burst + 1), 600);
  try { notifyDiscord(result.record, result.row); } catch (e) { Logger.log("Discord通知に失敗: " + e); }
  var no = result.record["受付番号"], lineText = "受付番号 " + no + " コード " + result.token.substring(0, 6);
  return { ok: true, receiptNo: no, lineText: lineText, lineUrl: buildLineUrl(prop("LINE_BASIC_ID"), lineText) };
}

/** この注文のために取り置いてある（または渡した）在庫 */
function shopStockOf(receiptNo) {
  return shopRows().filter(function (s) { return s.receiptNo === String(receiptNo) && s.state !== "在庫あり"; })[0] || null;
}
function itemUrl(sheet, row) {
  return appUrl() + "?page=item&no=" + encodeURIComponent(String(sheet.getRange(row, col("受付番号")).getValue())) +
    "&t=" + encodeURIComponent(String(sheet.getRange(row, TOKEN_COL).getValue()));
}

/** 「アカウントを渡す」（＝納品済）にしたとき：在庫を「売れた」にして、受け取りページのリンクをLINEで送る。渡せなければ false */
function shopDeliver(sheet, row, receiptNo, userId) {
  var stock = lockRun(function () {
    var s = shopStockOf(receiptNo);
    if (!s) { // 保留で在庫に戻したあとなど：同じ商品の在庫を、もう一度取る
      var parts = String(sheet.getRange(row, col("希望メニュー")).getValue()).slice(SHOP.MENU_PREFIX.length).split(SHOP.SEP);
      s = shopRows().filter(function (x) { return x.state === "在庫あり" && x.game === parts[0] && x.name === parts.slice(1).join(SHOP.SEP); })[0];
      if (!s) return null;
    }
    shopSheet().getRange(s.row, 8, 1, 4).setValues([["売れた", receiptNo, shopSheet().getRange(s.row, 10).getValue(), new Date()]]);
    sheet.getRange(row, col("連絡先")).setValue("在庫 " + s.id);
    return s;
  });
  if (!stock) {
    sheet.getRange(row, col("ステータス")).setValue("未対応");
    orderNotice(sheet, row, "⚠️ " + receiptNo + " は、渡せる在庫がないので渡せませんでした（状態を「未対応」に戻しました）。「在庫」シートに在庫を足してから、もう一度お試しください。", true);
    return false;
  }
  var url = itemUrl(sheet, row);
  var msg = "🎁 お待たせしました！\nアカウントをお渡しします\n\n👇 こちらを開いて\nIDとパスワードを\nご確認ください\n" + url +
    "\n\n✅ 受け取れたら\n「OK」と返信してください";
  if (!(userId && linePush(userId, msg))) {
    orderNotice(sheet, row, "⚠️ " + receiptNo + " のアカウント（在庫 " + stock.id + "）を渡す準備はできましたが、LINEでお知らせできませんでした（" + pushFailReason(userId) + "）。\n次のリンクを、お客さんに手動で送ってください。\n" + url, true);
  } else {
    orderNotice(sheet, row, "🎁 " + receiptNo + " のお客さんに、アカウント（在庫 " + stock.id + "）の受け取りページを送りました", false);
  }
  return true;
}

/** 注文を「保留」にしたとき：取り置きを外して、在庫に戻す（もう渡したものは戻さない）*/
function shopRelease(receiptNo) {
  lockRun(function () {
    var s = shopStockOf(receiptNo);
    if (s && s.state === "取り置き") shopSheet().getRange(s.row, 8, 1, 2).setValues([["在庫あり", ""]]);
  });
}

/** お客さんの受け取りページ：リンクの合言葉が合っていて、もう渡した注文のときだけ、IDとパスワードを見せる */
function itemPage(no, tk) {
  var sheet = ordersSheet(), row = sheet ? findFixRow(sheet, no, tk) : 0, body;
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var st = row ? normStatus(sheet.getRange(row, col("ステータス")).getValue()) : "";
  var stock = row && (st === "納品済" || st === "完了") ? shopStockOf(String(no)) : null;
  if (!row) body = "<p>リンクが正しくありません。<br>LINEに届いたリンクを、もう一度開いてください。</p>";
  else if (!stock || stock.state !== "売れた") body = "<p>まだお渡しの準備中です🙏<br>お支払いの確認が終わると、LINEでお知らせします。</p>";
  else {
    var line = function (l, v) { return '<div class="cp"><div><b>' + l + '</b><span class="v">' + esc(v) + '</span></div><button data-copy="' + esc(v) + '">コピー</button></div>'; };
    body = "<p>🎁 ご購入ありがとうございます！</p><div class='card'><div class='g'>" + esc(stock.game) + "｜" + esc(stock.name) + "</div>" +
      line("ID", stock.loginId) + line("パスワード", stock.pass) + "</div>" +
      "<p class='hint'>⚠️ 受け取ったら、すぐにパスワードを変更してください。<br>このページは、人に見せないでください。</p>";
  }
  var html = '<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:sans-serif;margin:0;padding:24px 16px;background:#f3f5f9;color:#0b2350;font-size:16px;line-height:1.6}' +
    '.card{background:#fff;border:1px solid #e3e8f0;border-radius:12px;padding:14px;margin:12px 0}.g{font-weight:800;margin-bottom:8px}' +
    '.cp{display:flex;align-items:center;gap:8px;margin:10px 0}.cp>div{flex:1;min-width:0;word-break:break-all}.cp b{display:block;font-size:12px;color:#66727f}' +
    '.v{font-size:18px;user-select:all;-webkit-user-select:all}button{flex:none;font-size:15px;padding:10px 14px;border:0;border-radius:8px;background:#0b2350;color:#fff}.hint{font-size:13px;color:#66727f}</style></head><body>' +
    "<h2 style='margin:0 0 8px'>アカウントの受け取り</h2>" + body +
    '<script>document.addEventListener("click",function(e){var b=e.target,t=b&&b.getAttribute&&b.getAttribute("data-copy");if(t===null||t===undefined)return;' +
    'function done(ok){b.textContent=ok?"✓ コピーした":"長押しでコピー";setTimeout(function(){b.textContent="コピー"},1500)}' +
    'function fb(){var a=document.createElement("textarea");a.value=t;a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.focus();a.select();a.setSelectionRange(0,99999);var ok=false;try{ok=document.execCommand("copy")}catch(x){}document.body.removeChild(a);done(ok)}' +
    'if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(function(){done(true)},fb);else fb()});</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle("アカウントの受け取り").addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ===== Discord（「知らせる」専用）=====
function discordUrl(isPriority) {
  return prop(isPriority ? "DISCORD_PRIORITY" : "DISCORD_NORMAL");
}

/**
 * Discordに送る。Discordが混み合っていて断られたとき（429）は、少し待ってから、あと2回まで送り直す。
 * Apps Scriptは、ほかの人と同じ通り道（Googleのサーバー）からDiscordに送るので、たまに「送りすぎ」として一時的に断られることがある。
 * 送り直さないと、注文の通知がそのまま消えてしまう
 */
function discordFetch(url, options) {
  var res = null;
  for (var i = 0; i < 3; i++) {
    res = UrlFetchApp.fetch(url, options);
    if (res.getResponseCode() !== 429) return res;
    var wait = 1;
    try { wait = Number(JSON.parse(res.getContentText()).retry_after) || 1; } catch (e) {}
    try { Utilities.sleep(Math.min(Math.max(wait, 0.3), 4) * 1000 + 200); } catch (e) {}
  }
  return res;
}

/** 指定のWebhookに送る（長い文章は、行の切れ目で1900文字ずつに分けて送る）*/
function discordSend(url, text) {
  if (!url) return;
  var lines = String(text).split("\n"), chunks = [], cur = "";
  lines.forEach(function (l) {
    while (l.length > 1900) { if (cur) { chunks.push(cur); cur = ""; } chunks.push(l.slice(0, 1900)); l = l.slice(1900); }
    if (cur && (cur + "\n" + l).length > 1900) { chunks.push(cur); cur = l; }
    else cur = cur ? cur + "\n" + l : l;
  });
  if (cur) chunks.push(cur);
  chunks.forEach(function (c) {
    try {
      discordFetch(url, { method: "post", contentType: "application/json",
        payload: JSON.stringify({ content: c }), muteHttpExceptions: true });
    } catch (e) { Logger.log("Discord送信失敗: " + e); }
  });
}
/** 管理者への連絡（Discordの「お知らせ」。なければ通常依頼）。通常・優先依頼のチャンネルには、新しい注文だけを送る */
function notifyAdmin(text) { discordSend(prop("DISCORD_INFO") || discordUrl(false), text); }
/** あなたの返事が必要なもの（Discordの「お客さん対応」。なければお知らせ → 通常依頼）*/
function notifyStaffChannel(text) { discordSend(prop("DISCORD_STAFF") || prop("DISCORD_INFO") || discordUrl(false), text); }
/** 「お客さん対応」で、誰のことかがひと目でわかる見出し */
function staffHeader(name, receiptNo) { return "━━━━━━━━━━━━\n👤 **" + noMention(name || "お客さん") + "**" + (receiptNo ? "｜" + receiptNo : ""); }

function notifyDiscord(record, row) {
  if (ticketEnabled() && openTicket(record, row)) return; // 注文チケットが使えるときは、チケットを開く
  var priority = isPriorityMenu(record["希望メニュー"]);
  var url = discordUrl(priority), code = 0, res = null;
  if (url) {
    res = discordFetch(url + "?wait=true", { method: "post", contentType: "application/json",
      payload: JSON.stringify({ embeds: [orderEmbed(record, priority)] }), muteHttpExceptions: true });
    code = res.getResponseCode();
  }
  if (code < 200 || code >= 300) {
    // 依頼のチャンネルに送れなかった：注文を見落とさないように、「お知らせ」に文で知らせる（だまって終わらない）
    Logger.log("注文のDiscord通知に失敗 " + code + (res ? "：" + String(res.getContentText()).slice(0, 200) : "（URLがありません）"));
    notifyAdmin("⚠️ 新しい注文を「" + (priority ? "優先依頼" : "通常依頼") + "」のチャンネルに送れませんでした（" +
      (url ? "Discordの返事 " + code : "ウェブフックのURLが入っていません") + "）\n受付番号: " + record["受付番号"] + "\n依頼者: " + record["依頼者"] +
      "\nメニュー: " + record["希望メニュー"] + "\n金額: ¥" + Number(record["金額"]).toLocaleString("ja-JP") +
      "\n" + appUrl() + "?page=admin&no=" + encodeURIComponent(record["受付番号"]) +
      "\n※ Apps Scriptで関数 testDiscord を実行すると、どのチャンネルが届いていないか分かります");
    return;
  }
  var msgId = String((JSON.parse(res.getContentText()) || {}).id || "");
  if (msgId) ordersSheet().getRange(row, MSG_ID_COL).setValue(msgId);
}

/**
 * 確認用：いちばん新しい注文の通知を、もう一度Discordに送ってみて、Discordの返事を実行ログに出す。
 * 「注文は入っているのに、依頼のチャンネルに届かない」ときに、Apps Scriptで ▷実行する
 */
function resendLastOrderNotice() {
  var sheet = ordersSheet(), row = sheet ? sheet.getLastRow() : 0;
  if (row < 2) { Logger.log("注文がまだありません。"); return; }
  var v = sheet.getRange(row, 1, 1, CONFIG.HEADER.length).getValues()[0], rec = {};
  CONFIG.HEADER.forEach(function (h, i) { rec[h] = i === 0 ? fmtCell(v[i]) : v[i]; });
  var priority = isPriorityMenu(rec["希望メニュー"]), url = discordUrl(priority);
  Logger.log("いちばん新しい注文：" + rec["受付番号"] + "（" + rec["受付日時"] + "）状態：" + rec["ステータス"] + " → 「" + (priority ? "優先依頼" : "通常依頼") + "」のチャンネルに送ります");
  if (ticketEnabled()) Logger.log("※ 注文チケットの設定が入っています（チケットに送る設定のときは、依頼のチャンネルには届きません）");
  if (!url) { Logger.log("★ ウェブフックのURLが入っていません。"); return; }
  var res = discordFetch(url + "?wait=true", { method: "post", contentType: "application/json",
    payload: JSON.stringify({ embeds: [orderEmbed(rec, priority)] }), muteHttpExceptions: true });
  var code = res.getResponseCode();
  Logger.log(code >= 200 && code < 300 ? "✅ 届きました（Discordの返事 " + code + "）。依頼のチャンネルを見てください。"
    : "★ 届きませんでした。Discordの返事 " + code + "：" + String(res.getContentText()).slice(0, 400));
}

/** 注文の通知・チケットの中身（代行アカウントの情報と支払い写真は、Discordには載せません。管理ページでだけ見られます）*/
function orderEmbed(record, priority) {
  return {
    title: priority ? "🔴 優先依頼" : "🆕 新しい依頼",
    url: appUrl() + "?page=admin&no=" + encodeURIComponent(record["受付番号"]), // 通知のタイトルを押すと、管理ページでその依頼がすぐ開く
    color: priority ? 15158332 : 3066993,
    fields: [
      { name: "依頼者(LINE名)", value: String(record["依頼者"] || "-"), inline: true },
      { name: "受付番号", value: String(record["受付番号"]), inline: true },
      { name: "希望メニュー", value: String(record["希望メニュー"]), inline: false },
      { name: "金額", value: "¥" + Number(record["金額"]).toLocaleString("ja-JP") + amountWarning(record), inline: true },
      { name: "備考", value: String(record["備考"] || "（なし）").slice(0, 300), inline: false }
    ],
    footer: { text: "タイトルを押すと管理ページが開きます" }
  };
}

/** 入力された金額が、選んだ商品の合計より少ないときの注意書き（ツムを複数頼んだときは多くなるのが正しい）*/
function amountWarning(record) {
  var sum = String(record["希望メニュー"] || "").split(", ").reduce(function (t, n) { return t + (Number(CONFIG.MENUS[n]) || 0); }, 0);
  return Number(record["金額"]) < sum ? "\n⚠️ 商品の合計（¥" + sum.toLocaleString("ja-JP") + "）より少ないです" : "";
}

function deleteDiscordMessage(sheet, row) {
  var msgId = String(sheet.getRange(row, MSG_ID_COL).getValue());
  if (!msgId) return;
  var url = discordUrl(isPriorityMenu(sheet.getRange(row, col("希望メニュー")).getValue()));
  if (url) { try { UrlFetchApp.fetch(url + "/messages/" + msgId, { method: "delete", muteHttpExceptions: true }); } catch (e) {} }
  sheet.getRange(row, MSG_ID_COL).clearContent();
}

// ===== ステータスを進める（管理ページ・代行者ページ・シート直接 すべてここを通る）=====
function setOrderStatus(sheet, row, status, opts) {
  sheet.getRange(row, col("ステータス")).setValue(status);
  applyStatusEffects(sheet, row, status, opts || {});
}

function applyStatusEffects(sheet, row, status, opts) {
  var receiptNo = String(sheet.getRange(row, col("受付番号")).getValue());
  var userId = String(sheet.getRange(row, LINE_COL).getValue());
  syncRichMenu(userId); // 注文が進んでいるあいだだけ、注文後のメニューにする（終わったら、ふつうのメニューに戻す）

  if (status === "未対応" || status === "再入力待ち") {
    sheet.getRange(row, STARTED_COL).clearContent(); // 次に始めるとき、もう一度お客さんに知らせる
  }
  if (status === "納品済" || status === "完了") {
    setCallState(receiptNo, null); // 呼び出しの印を片付ける
    settleStaffWait(userId);       // 納品・完了した＝お客さんの用はすんだ。まだ送っていない「担当者から連絡します」は止める
  }
  var shop = isShopMenu(sheet.getRange(row, col("希望メニュー")).getValue()); // アカウント販売の注文
  if (shop && status === "保留") shopRelease(receiptNo);
  if (shop && status === "納品済") {
    if (shopDeliver(sheet, row, receiptNo, userId)) sheet.getRange(row, DELIVERED_COL).setValue(new Date());
  } else if (status === "納品済") {
    sheet.getRange(row, DELIVERED_COL).setValue(new Date());
    var msg = "🎉 代行が完了して\n商品を納品しました！\n\n✅ 内容をご確認ください\n\n👍 問題なければ\n「OK」「ありがとう」と\n返信してください\n\n💬 気になる点があれば\nそのままご連絡ください\n\n⏰ ご返信がなくても\n" + CONFIG.AUTO_COMPLETE_HOURS + "時間後に\n自動で完了になります";
    if (!(userId && linePush(userId, msg))) {
      orderNotice(sheet, row, "⚠️ " + receiptNo + " は納品済にしましたが、LINEでお知らせできませんでした（" + pushFailReason(userId) + "）。手動でご連絡ください。", true);
    }
  }
  if (status === "再入力待ち") {
    var url = fixUrl(sheet, row);
    if (!(userId && linePush(userId, refillMessage(receiptNo, url)))) {
      orderNotice(sheet, row, "⚠️ " + receiptNo + " は「再入力待ち」にしましたが、LINEでお知らせできませんでした（" + pushFailReason(userId) + "）。\n次のリンクを、お客さんに手動で送ってください。\n" + url, true);
    }
  }
  if (status === "完了") {
    deleteDiscordMessage(sheet, row);
    if (userId) {
      if (opts.notifyCustomer !== false) linePush(userId, "🙏 ご利用ありがとう\nございました！" + thanksPromo(userId));
      markLineRecordDone(userId);
    }
  }
  try { ticketOnStatus(sheet, row, status); } catch (e) { Logger.log("チケットの更新に失敗: " + e); }
}

/** シートで直接ステータスを変えたときも、同じ動きにする */
function onStatusEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_NAME) return;
  if (e.range.getRow() < 2 || e.range.getNumRows() !== 1 || e.range.getColumn() !== col("ステータス")) return;
  var status = normStatus(e.range.getValue());
  if (e.oldValue !== undefined && normStatus(e.oldValue) === status) return;
  applyStatusEffects(sheet, e.range.getRow(), status, {});
}

// ===== アカウントの入力し直し（メアド・パスワードが違ったとき）=====
/** お客さん専用の、入力し直し用リンク */
function fixUrl(sheet, row) {
  return appUrl() + "?page=fix&no=" + encodeURIComponent(String(sheet.getRange(row, col("受付番号")).getValue())) +
    "&t=" + encodeURIComponent(String(sheet.getRange(row, TOKEN_COL).getValue()));
}
function refillMessage(receiptNo, url) {
  return "🔑 受付番号\n" + receiptNo + "\n\nご入力のアカウントで\nログインできませんでした🙏\n\n" +
    "👇 お手数ですが\n下のリンクから\n入力し直してください\n" + url +
    "\n\n⚠️ IDやパスワードは\nトークには送らないでください\n\n✅ 入力が終わると\n自動で代行を再開します";
}
/** リンクの受付番号と合言葉が正しく、いま「再入力待ち」の行を探す（なければ 0）*/
function findFixRow(sheet, receiptNo, tk) {
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return 0;
  var token = String(sheet.getRange(row, TOKEN_COL).getValue());
  if (!token || String(tk || "") !== token) return 0;
  return row;
}
/** お客さんがLINEにパスワードを送ってきたとき：注文の状態は変えずに、入力し直しのページを24時間だけ開ける */
function openFix(receiptNo) { PropertiesService.getDocumentProperties().setProperty("fixopen_" + receiptNo, String(Date.now())); }
/** いま入力し直せるか（「再入力待ち」か、上の openFix で開けてある「未対応・代行中」）*/
function fixAllowed(status, receiptNo) {
  if (status === "再入力待ち") return true;
  if (status !== "未対応" && status !== "代行中") return false;
  var t = Number(PropertiesService.getDocumentProperties().getProperty("fixopen_" + receiptNo) || 0);
  return !!t && Date.now() - t < 24 * 3600000;
}
/** 前に入力されたメールアドレスを、一部だけ見せる（パスワードは見せない）*/
function maskAccount(v) {
  var m = /([\w.+-]+)@([\w-]+(?:\.[\w-]+)+)/.exec(String(v || ""));
  if (!m) return "";
  return m[1].slice(0, 2) + "***@" + m[2];
}
function fixInfo(receiptNo, tk) {
  var sheet = ordersSheet();
  var row = findFixRow(sheet, receiptNo, tk);
  if (!row) return { ok: false, message: "リンクが正しくありません。LINEに届いたリンクを、もう一度開いてください。" };
  if (!fixAllowed(normStatus(sheet.getRange(row, col("ステータス")).getValue()), String(receiptNo))) {
    return { ok: false, message: "この受付は、いまは入力し直しの必要がありません。ご不明な点は公式LINEにご連絡ください。" };
  }
  return { ok: true, receiptNo: String(receiptNo), menu: String(sheet.getRange(row, col("希望メニュー")).getValue()),
    hint: maskAccount(sheet.getRange(row, col("連絡先")).getValue()) };
}
function fixSubmit(receiptNo, tk, account) {
  account = String(account || "").trim();
  if (!account) return { ok: false, message: "メールアドレスとパスワードを入力してください。" };
  if (account.length > 300) return { ok: false, message: "入力が長すぎます。" };
  var sheet = ordersSheet();
  var was = "";
  var done = lockRun(function () {
    var row = findFixRow(sheet, receiptNo, tk);
    if (!row) return 0;
    was = normStatus(sheet.getRange(row, col("ステータス")).getValue());
    if (!fixAllowed(was, String(receiptNo))) return 0;
    sheet.getRange(row, col("連絡先")).setValue(account);
    sheet.getRange(row, FIX_COL).setValue((Number(sheet.getRange(row, FIX_COL).getValue()) || 0) + 1);
    if (was === "再入力待ち") sheet.getRange(row, col("ステータス")).setValue("代行中"); // お客さんが自分から直したときは、状態はそのまま
    PropertiesService.getDocumentProperties().deleteProperty("fixopen_" + receiptNo);
    return row;
  });
  if (!done) return { ok: false, message: "この受付は、いまは入力し直しの必要がありません。" };
  if (was === "再入力待ち") {
    orderNotice(sheet, done, "🔁 " + receiptNo + " のアカウントが入力し直されました。代行者ページに戻っています。", true);
    try { ticketOnStatus(sheet, done, "代行中"); } catch (e) {}
  } else {
    orderNotice(sheet, done, "🔁 " + receiptNo + " のアカウントを、お客さんが入力し直しました（状態は「" + was + "」のまま。新しい内容で代行してください）", false);
  }
  return { ok: true };
}

// ===== LINEと注文を結びつける道具（Bot.gs から使います）=====
function findOrderRow(sheet, receiptNo) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var v = sheet.getRange(2, col("受付番号"), last - 1, 1).getValues();
  for (var i = 0; i < v.length; i++) { if (String(v[i][0]) === receiptNo) return i + 2; }
  return 0;
}
function ordersOfUser(sheet, userId) {
  var out = [];
  var last = sheet.getLastRow();
  if (last < 2 || !userId) return out;
  var vals = sheet.getRange(2, 1, last - 1, STARTED_COL).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][LINE_COL - 1]) === userId) {
      out.push({ row: i + 2, receiptNo: String(vals[i][col("受付番号") - 1]),
        status: normStatus(vals[i][col("ステータス") - 1]), menu: String(vals[i][col("希望メニュー") - 1]),
        started: !!vals[i][STARTED_COL - 1] });
    }
  }
  return out; // 古い順
}

// ===== 管理ページ用 =====
function adminList(key) {
  if (!isAdmin(key)) return { ok: false };
  var sheet = ordersSheet(), out = [], last = sheet.getLastRow();
  if (last >= 2) {
    var v = sheet.getRange(2, 1, last - 1, LINE_COL).getValues();
    var props = PropertiesService.getDocumentProperties().getProperties(); // ブロックされた人の印（blocked_◯◯）を見る
    for (var i = 0; i < v.length; i++) {
      out.push({ no: String(v[i][col("受付番号") - 1]), requester: String(v[i][col("依頼者") - 1]),
        status: normStatus(v[i][col("ステータス") - 1]), menu: String(v[i][col("希望メニュー") - 1]),
        line: !!String(v[i][LINE_COL - 1]), blocked: !!props["blocked_" + String(v[i][LINE_COL - 1])] });
    }
  }
  out.reverse();
  return { ok: true, list: out };
}

function adminDetail(key, receiptNo) {
  if (!isAdmin(key)) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false };
  var v = sheet.getRange(row, 1, 1, LINE_COL).getValues()[0];
  var rec = {};
  for (var j = 0; j < CONFIG.HEADER.length; j++) rec[CONFIG.HEADER[j]] = (j === 0) ? fmtCell(v[j]) : String(v[j]);
  rec["ステータス"] = normStatus(rec["ステータス"]);
  var shop = isShopMenu(rec["希望メニュー"]), stock = shop ? shopStockOf(rec["受付番号"]) : null;
  var uid = String(v[LINE_COL - 1]), lineName = "";
  try { if (uid) lineName = getLineRecord(uid).name; } catch (e) {} // LINEのチャットでさがすための、お客さんのLINEの名前
  return { ok: true, record: rec, line: !!uid, lineName: lineName,
    shop: shop, stock: stock ? stock.id + "（" + stock.state + "）" : (shop ? "なし（在庫に戻してあります）" : ""),
    fixUrl: rec["ステータス"] === "再入力待ち" ? fixUrl(sheet, row) : "" };
}

function adminSetStatus(key, receiptNo, status) {
  if (!isAdmin(key)) return { ok: false };
  status = String(status || "").trim();
  if (CONFIG.STATUSES.indexOf(status) < 0) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false };
  if (normStatus(sheet.getRange(row, col("ステータス")).getValue()) === status) return { ok: true, status: status };
  if (isShopMenu(sheet.getRange(row, col("希望メニュー")).getValue()) && (status === "代行中" || status === "再入力待ち")) return { ok: false }; // 販売の注文には使わない
  setOrderStatus(sheet, row, status, {});
  return { ok: true, status: normStatus(sheet.getRange(row, col("ステータス")).getValue()) };
}

// ===== ボタン1つで、完了した注文の個人情報を消す =====
// 消す：代行アカウント（メアド・パスワード）と支払いの写真
// 残す：受付日時・受付番号・依頼者・メニュー・金額など（売上の記録は、税金の申告のために残す必要があるため）
// メアドは、元に戻せない記号（ハッシュ）にして残す → リピートの集計だけは今まで通りできる
var ERASED = "（削除済み）";

function accountHash(key) {
  if (!key) return "";
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, "daiko:" + key, Utilities.Charset.UTF_8);
  return bytes.slice(0, 8).map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
}

function erasePrivateData(sheet) {
  var last = sheet.getLastRow(), n = 0;
  if (last < 2) return 0;
  var v = sheet.getRange(2, 1, last - 1, CONFIG.HEADER.length).getValues();
  for (var i = 0; i < v.length; i++) {
    if (normStatus(v[i][col("ステータス") - 1]) !== "完了") continue;
    var contact = String(v[i][col("連絡先") - 1] || "");
    var photo = String(v[i][col("支払い写真") - 1] || "");
    if (contact.indexOf(ERASED) === 0 && (!photo || photo === ERASED)) continue; // 消し済み
    var row = i + 2;
    if (contact.indexOf(ERASED) !== 0) {
      var h = accountHash(accountKey(contact));
      sheet.getRange(row, col("連絡先")).setValue(ERASED + (h ? "#" + h : ""));
    }
    if (photo && photo !== ERASED) {
      var m = /\/d\/([\w-]+)/.exec(photo) || /[?&]id=([\w-]+)/.exec(photo);
      if (m) { try { DriveApp.getFileById(m[1]).setTrashed(true); } catch (e) { Logger.log("写真をゴミ箱に入れられませんでした: " + e); } }
      sheet.getRange(row, col("支払い写真")).setValue(ERASED);
    }
    n++;
  }
  return n;
}

/** 管理ページの「🧹 完了した注文の個人情報を消す」ボタン */
function adminErasePrivate(key) {
  if (!isAdmin(key)) return { ok: false };
  var sheet = ordersSheet();
  var n = lockRun(function () { return erasePrivateData(sheet); });
  return { ok: true, count: n };
}

// ===== すべての記録を消す（取り返しがつかないので、何重にも確認する）=====
var WIPE_PHRASE = "すべて削除";

/** 管理ページの「⚠️ すべての記録を削除」ボタン */
function adminWipeAll(key, phrase) {
  if (!isAdmin(key)) return { ok: false, reason: "パスワードが違います。" };
  if (String(phrase || "").trim() !== WIPE_PHRASE) return { ok: false, reason: "確認の文字が違います。「" + WIPE_PHRASE + "」と入力してください。" };
  var sheet = ordersSheet();
  var last = sheet.getLastRow();
  var v = last >= 2 ? sheet.getRange(2, 1, last - 1, TICKET_COL).getValues() : [];
  var busy = v.filter(function (r) { return r[col("受付番号") - 1] && normStatus(r[col("ステータス") - 1]) !== "完了"; }).length;
  if (busy) return { ok: false, reason: "進行中の注文が" + busy + "件あります。お客さんに迷惑がかからないよう、全部「完了」にしてから消してください。" };

  var counts = lockRun(function () {
    var c = { orders: 0, photos: 0 };
    // 注文：Discordの依頼メッセージと支払いの写真も一緒に消す
    for (var i = 0; i < v.length; i++) {
      if (!v[i][col("受付番号") - 1]) continue;
      c.orders++;
      var msgId = String(v[i][MSG_ID_COL - 1] || "");
      if (msgId) {
        var url = discordUrl(isPriorityMenu(v[i][col("希望メニュー") - 1]));
        if (url) { try { UrlFetchApp.fetch(url + "/messages/" + msgId, { method: "delete", muteHttpExceptions: true }); } catch (e) {} }
      }
      var ticket = String(v[i][TICKET_COL - 1] || ""); // 注文チケットも消す
      if (ticket && ticketBot()) { try { discordApi("/channels/" + ticket, "delete"); } catch (e) {} }
    }
    try {
      var it = DriveApp.getFoldersByName(CONFIG.PHOTO_FOLDER_NAME);
      while (it.hasNext()) { var files = it.next().getFiles(); while (files.hasNext()) { files.next().setTrashed(true); c.photos++; } }
    } catch (e) { Logger.log("写真をゴミ箱に入れられませんでした: " + e); }
    clearSheetBody(sheet);
    // そのほかの記録のシート
    ["LINE記録", "担当者行きログ", "口コミ", "AI朝礼", "ツムツム予定"].forEach(function (name) {
      var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
      if (sh) clearSheetBody(sh);
    });
    try { PropertiesService.getDocumentProperties().deleteAllProperties(); } catch (e) {} // 口コミ待ちなどの印
    return c;
  });
  notifyAdmin("🗑 管理ページから、すべての記録を削除しました（注文 " + counts.orders + "件・写真 " + counts.photos + "枚）。\n心当たりがなければ、すぐに ADMIN_KEY を変えてください。");
  return { ok: true, orders: counts.orders, photos: counts.photos };
}

/** 見出し（1行目）を残して、中身と色を消す */
function clearSheetBody(sh) {
  var last = sh.getLastRow(), lastCol = Math.max(sh.getLastColumn(), 1);
  if (last < 2) return;
  var r = sh.getRange(2, 1, last - 1, lastCol);
  r.clearContent();
  try { r.setBackground(null); } catch (e) {}
}

function adminSendLine(key, receiptNo, text) {
  if (!isAdmin(key)) return { ok: false };
  text = String(text || "").trim();
  if (!text) return { ok: false, reason: "メッセージが空です。" };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false, reason: "受付番号が見つかりません。" };
  var userId = String(sheet.getRange(row, LINE_COL).getValue());
  if (!userId) return { ok: false, reason: "このお客様はまだLINEと結びついていません。" };
  if (!linePush(userId, text)) return { ok: false, reason: "LINEへの送信に失敗しました。" };
  orderNotice(sheet, row, "📤 管理ページからLINEを送りました：\n" + clip(text, 500), false);
  return { ok: true };
}

// ===== 売上だけリセット（注文の履歴は消さない）=====
// 「売上をリセット」を押した時刻を覚えておき、それより前の注文は売上に数えない
function salesFrom() {
  try { return PropertiesService.getDocumentProperties().getProperty("SALES_FROM") || ""; } catch (e) { return ""; }
}
/** この受付日時の注文を、売上に数えるか */
function countsForSales(receivedAt) {
  var from = salesFrom();
  return !from || fmtCell(receivedAt) >= from;
}
/** 管理ページの「💴 売上をリセット」（undo=true で元に戻す）*/
function adminResetSales(key, undo) {
  if (!isAdmin(key)) return { ok: false };
  var store = PropertiesService.getDocumentProperties();
  if (undo) {
    store.deleteProperty("SALES_FROM");
    notifyAdmin("💴 売上のリセットを元に戻しました（すべての注文を売上に数えます）。");
    return { ok: true, from: "" };
  }
  var from = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy/MM/dd HH:mm:ss");
  store.setProperty("SALES_FROM", from);
  notifyAdmin("💴 売上をリセットしました（" + from + " から数え直します）。注文の履歴は残っています。");
  return { ok: true, from: from };
}

function adminStats(key) {
  if (!isAdmin(key)) return { ok: false };
  var sheet = ordersSheet(), now = new Date();
  var today = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy/MM/dd");
  var month = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy/MM");
  var s = { todayCnt: 0, todaySum: 0, monthCnt: 0, monthSum: 0, counts: { "未対応": 0, "代行中": 0, "再入力待ち": 0, "納品済": 0, "完了": 0 } };
  var last = sheet.getLastRow();
  if (last >= 2) {
    var v = sheet.getRange(2, 1, last - 1, CONFIG.HEADER.length).getValues();
    for (var i = 0; i < v.length; i++) {
      var ts = fmtCell(v[i][col("受付日時") - 1]);
      var amt = Number(v[i][col("金額") - 1]) || 0;
      var st = normStatus(v[i][col("ステータス") - 1]);
      if (s.counts.hasOwnProperty(st)) s.counts[st]++;
      if (!countsForSales(ts)) continue; // 売上をリセットする前の注文は、売上に数えない
      if (ts.indexOf(today) === 0) { s.todayCnt++; s.todaySum += amt; }
      if (ts.indexOf(month) === 0) { s.monthCnt++; s.monthSum += amt; }
    }
  }
  s.salesFrom = salesFrom();
  s.ok = true;
  return s;
}

// ===== 代行者ページ用（見せるのは、作業に必要な最低限だけ）=====
function workerList(key) {
  if (!isWorker(key)) return { ok: false };
  var sheet = ordersSheet(), out = [], last = sheet.getLastRow();
  if (last >= 2) {
    var v = sheet.getRange(2, 1, last - 1, STARTED_COL).getValues();
    for (var i = 0; i < v.length; i++) {
      if (normStatus(v[i][col("ステータス") - 1]) !== "代行中") continue;
      out.push({ no: String(v[i][col("受付番号") - 1]), menu: String(v[i][col("希望メニュー") - 1]),
        account: String(v[i][col("連絡先") - 1]), note: String(v[i][col("備考") - 1]),
        fixed: (Number(v[i][FIX_COL - 1]) || 0) > 0, started: !!v[i][STARTED_COL - 1],
        call: callLabel(String(v[i][col("受付番号") - 1])) });
    }
  }
  return { ok: true, list: out };
}

function workerDeliver(key, receiptNo) {
  if (!isWorker(key)) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false };
  if (normStatus(sheet.getRange(row, col("ステータス")).getValue()) !== "代行中") return { ok: false };
  setOrderStatus(sheet, row, "納品済", {});
  return { ok: true };
}

/** 代行者：これから代行を始める → お客さんに「終わるまでログインしないで」と知らせる */
function workerStart(key, receiptNo) {
  if (!isWorker(key)) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false };
  if (normStatus(sheet.getRange(row, col("ステータス")).getValue()) !== "代行中") return { ok: false };
  if (sheet.getRange(row, STARTED_COL).getValue()) return { ok: true, line: true }; // 二重に知らせない
  sheet.getRange(row, STARTED_COL).setValue(new Date());
  var userId = String(sheet.getRange(row, LINE_COL).getValue());
  var msg = "🎮 順番が来たので\n代行を始めます！\n\n⚠️ 終わるまでゲームに\nログインしないでください🙏\n\n📩 作業が終わり次第\nご連絡いたします\n\n🔢 ログインの確認番号を\nお送りすることがあります。\n届いたら入力をお願いします";
  var sent = !!userId && linePush(userId, msg);
  if (!sent) orderNotice(sheet, row, "⚠️ " + receiptNo + " の代行を始めましたが、" + pushFailReason(userId) + "のため、お客さんに「ログインしないで」と伝えられていません。", true);
  else orderNotice(sheet, row, "🎮 代行を始めました（お客さんに「終わるまでログインしないで」と送りました）", false);
  return { ok: true, line: sent };
}

/** 代行者ページに出す、呼び出しの状態（"ready"＝お客さんが待っている／"waiting"＝返事待ち／""＝呼んでいない）*/
function callLabel(receiptNo) {
  var st = callState(receiptNo);
  return !st ? "" : (st.ready ? "ready" : "waiting");
}
/** 代行者：確認番号が間に合わなかったので、お客さんを呼ぶ（「今OK」のボタン付きで届く）*/
function workerCall(key, receiptNo) {
  if (!isWorker(key)) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row || normStatus(sheet.getRange(row, col("ステータス")).getValue()) !== "代行中") return { ok: false, reason: "代行中の依頼ではありません。" };
  var userId = String(sheet.getRange(row, LINE_COL).getValue());
  if (!userId) return { ok: false, reason: "お客さんがLINE未連携です。管理者に連絡してください。" };
  if (!linePush(userId, CALL.TEXT, CALL.BUTTONS)) return { ok: false, reason: "LINEへの送信に失敗しました（" + pushFailReason(userId) + "）。" };
  setCallState(String(receiptNo).trim(), { at: Date.now(), ready: 0 });
  orderNotice(sheet, row, "📞 確認番号のために、お客さんを呼びました（「今OK」の返事を待っています）", false);
  return { ok: true };
}

/** 代行者：LINEのログインで出た確認番号を、お客さんに送る */
function workerSendCode(key, receiptNo, code) {
  if (!isWorker(key)) return { ok: false };
  code = String(code || "").normalize("NFKC").replace(/\s/g, "");
  if (!/^[0-9]{4,8}$/.test(code)) return { ok: false, reason: "番号は4〜8けたの数字で入力してください。" };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row || normStatus(sheet.getRange(row, col("ステータス")).getValue()) !== "代行中") return { ok: false, reason: "代行中の依頼ではありません。" };
  var userId = String(sheet.getRange(row, LINE_COL).getValue());
  if (!userId) return { ok: false, reason: "お客さんがLINE未連携です。管理者に連絡してください。" };
  // 1行目に番号を書く：「本人確認」の画面でトークを開けなくても、LINEの通知で番号が読めるように
  var msg = "🔢 確認番号：" + code + "\n\n📱 LINEアプリに出ている\n「本人確認」の画面に\nこの番号を\n入力してください🙏\n\n画面を閉じてしまったら\n「もう一回」と\n送ってください\n\n⏱️ 1分ほどで無効になるので\nお早めにお願いします";
  if (!linePush(userId, msg)) return { ok: false, reason: "LINEへの送信に失敗しました。" };
  orderNotice(sheet, row, "🔢 ログインの確認番号を、お客さんに送りました", false);
  setCallState(String(receiptNo).trim(), null); // 呼び出しは、ここで役目を終える（また間に合わなければ、もう一度呼べる）
  return { ok: true };
}

/** 代行者：ログインできなかった → お客さんに入力し直しを頼む */
function workerLoginFail(key, receiptNo) {
  if (!isWorker(key)) return { ok: false };
  var sheet = ordersSheet();
  var row = findOrderRow(sheet, String(receiptNo || "").trim());
  if (!row) return { ok: false };
  if (normStatus(sheet.getRange(row, col("ステータス")).getValue()) !== "代行中") return { ok: false };
  setOrderStatus(sheet, row, "再入力待ち", {});
  return { ok: true };
}

// ===== 自動のお知らせ =====
/** 30分以上「未対応」のままの依頼を、Discordに1回だけ知らせる */
function remindUnhandled() {
  var sheet = ordersSheet();
  if (!sheet) return;
  try { checkLineQuota(); } catch (e) { Logger.log("送信数の確認に失敗: " + e); }
  autoCompleteDelivered(sheet);
  var last = sheet.getLastRow();
  if (last < 2) return;
  var v = sheet.getRange(2, 1, last - 1, REMIND_COL).getValues();
  var now = new Date();
  for (var i = 0; i < v.length; i++) {
    if (normStatus(v[i][col("ステータス") - 1]) !== "未対応") continue;
    if (String(v[i][REMIND_COL - 1]) === "done") continue;
    var t = toDate(v[i][col("受付日時") - 1]);
    if (!t) continue;
    if ((now - t) / 60000 >= CONFIG.REMIND_MINUTES) {
      notifyAdmin("⏰ まだ未対応の依頼があります\n受付番号: " + v[i][col("受付番号") - 1] + "\n依頼者: " + v[i][col("依頼者") - 1] + "\n" + appUrl() + "?page=admin");
      sheet.getRange(i + 2, REMIND_COL).setValue("done");
    }
  }
}

/**
 * 納品済のまま、お客さんから返事がない依頼を、決めた時間（24時間）で自動で完了にする
 * （remindUnhandled と一緒に、30分ごとに動きます。担当者が対応中のお客さんは除きます）
 */
function autoCompleteDelivered(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return;
  var v = sheet.getRange(2, 1, last - 1, DELIVERED_COL).getValues();
  var now = new Date();
  for (var i = 0; i < v.length; i++) {
    if (normStatus(v[i][col("ステータス") - 1]) !== "納品済") continue;
    var row = i + 2;
    var t = toDate(v[i][DELIVERED_COL - 1]);
    if (!v[i][DELIVERED_COL - 1] || !t) { sheet.getRange(row, DELIVERED_COL).setValue(now); continue; } // 時刻がない古い行は、今から数える
    if ((now - t) / 3600000 < CONFIG.AUTO_COMPLETE_HOURS) continue;
    var userId = String(v[i][LINE_COL - 1]);
    if (userId && getLineRecord(userId).status === "担当者待ち") continue; // 問題が起きているかもしれないので、残す
    setOrderStatus(sheet, row, "完了", { notifyCustomer: false });
    if (userId) {
      linePush(userId, "✅ 受付番号\n" + v[i][col("受付番号") - 1] + "\n\n納品から" + CONFIG.AUTO_COMPLETE_HOURS + "時間たったので\n完了にしました。\nご利用ありがとう\nございました🙏\n\n💬 気になる点があれば\nいつでもご連絡ください" + thanksPromo(userId));
    }
  }
}

/** 毎朝、昨日のまとめをDiscordへ */
function dailySummary() {
  var sheet = ordersSheet();
  if (!sheet) return;
  var y = new Date(); y.setDate(y.getDate() - 1);
  var ymd = Utilities.formatDate(y, CONFIG.TIMEZONE, "yyyy/MM/dd");
  var cnt = 0, sum = 0, pending = 0, last = sheet.getLastRow();
  if (last >= 2) {
    var v = sheet.getRange(2, 1, last - 1, CONFIG.HEADER.length).getValues();
    for (var i = 0; i < v.length; i++) {
      var st = normStatus(v[i][col("ステータス") - 1]);
      if (st === "未対応" || st === "代行中" || st === "再入力待ち") pending++;
      if (fmtCell(v[i][col("受付日時") - 1]).indexOf(ymd) === 0) {
        cnt++;
        if (countsForSales(v[i][col("受付日時") - 1])) sum += Number(v[i][col("金額") - 1]) || 0;
      }
    }
  }
  var waiting = 0, left = null;
  try { waiting = waitingStaffCount(); } catch (e) {}
  try { left = checkLineQuota(); } catch (e) {}
  var ai = "";
  try { ai = "\n" + aiUsageText(ymd); } catch (e) {}
  notifyAdmin("📊 昨日のまとめ(" + ymd + ")\n件数: " + cnt + "件\n売上: ¥" + sum.toLocaleString("ja-JP") + "\n対応待ち(未対応・代行中・再入力待ち): " + pending + "件" +
    "\n担当者待ちのお客さん: " + waiting + "人" + (waiting ? "（LINEで返事をしてください。3時間たつと自動で戻ります）" : "") +
    (left === null ? "" : "\nLINEの今月の残り送信数: " + (left === Infinity ? "上限なし" : left + "通")) + ai);
}

// ===== 初期設定（最初に1回実行）=====
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.insertSheet(CONFIG.SHEET_NAME);
  sheet.getRange(1, 1, 1, CONFIG.HEADER.length).setValues([CONFIG.HEADER]).setFontWeight("bold").setBackground("#f1f3f4");
  sheet.setFrozenRows(1);
  sheet.getRange(2, col("金額"), Math.max(sheet.getMaxRows() - 1, 1), 1).setNumberFormat("#,##0");
  sheet.getRange(1, MSG_ID_COL).setValue("_msgId");
  sheet.getRange(1, TOKEN_COL).setValue("_code");
  sheet.getRange(1, REMIND_COL).setValue("_reminded");
  sheet.getRange(1, LINE_COL).setValue("_lineUser");
  sheet.getRange(1, FIX_COL).setValue("_fix");
  sheet.getRange(1, DELIVERED_COL).setValue("_delivered");
  sheet.getRange(1, STARTED_COL).setValue("_started");
  sheet.getRange(1, TICKET_COL).setValue("_ticket");
  sheet.hideColumns(MSG_ID_COL, 8);
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(CONFIG.STATUSES, true).build();
  sheet.getRange(2, col("ステータス"), Math.max(sheet.getMaxRows() - 1, 1), 1).setDataValidation(rule);

  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === "onStatusEdit" || fn === "remindUnhandled" || fn === "dailySummary" || fn === "weeklyMeeting" || fn === "monthlyTsumSchedule" || fn === "sendDueStaffNotices") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("onStatusEdit").forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger("remindUnhandled").timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger("sendDueStaffNotices").timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger("dailySummary").timeBased().everyDays(1).atHour(9).inTimezone(CONFIG.TIMEZONE).create();
  ScriptApp.newTrigger("weeklyMeeting").timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(9).inTimezone(CONFIG.TIMEZONE).create();
  ScriptApp.newTrigger("monthlyTsumSchedule").timeBased().onMonthDay(1).atHour(8).inTimezone(CONFIG.TIMEZONE).create();
  ScriptApp.newTrigger("monthlyTsumSchedule").timeBased().onMonthDay(15).atHour(8).inTimezone(CONFIG.TIMEZONE).create();
  escalationSheet(); memoSheet(); // AI店長が使うシートも作る
  reviewSheet(); // 口コミのシートも作る
  scheduleSheet(); // ツムツムの予定のシートも作る

  shopSheet(); // アカウント販売の「在庫」シートも作る
  var ls = lineSheet(); // LINE記録シートも作る
  ls.getRange(2, 4, Math.max(ls.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(LINE_STATUSES, true).build());
  Logger.log("セットアップ完了。次は checkSecrets を実行してください。");
}

/**
 * 全部の確認：ファイルを貼り替えたあとに、これを1回 ▷実行して、実行ログを見る（鍵の中身は出しません）。
 * 「ファイルが新しい中身か → 設定 → シート → 時間で動く係 → LINE → Discord → AI」の順に確かめる。
 * ★ が付いた行が、直すところ。AIの確認で、1〜数円かかります。Discordの各チャンネルには、テストの文が1通ずつ届きます。
 */
function checkAll() {
  var bad = 0;
  function say(ok, msg) { if (!ok) bad++; Logger.log((ok ? "✅ " : "★ ") + msg); }
  function fn(name) { try { return typeof eval(name) === "function"; } catch (e) { return false; } } // 名前は下に書いた決まったものだけ

  Logger.log("━━ 1. ファイル（新しい中身が、正しい場所に貼られているか）━━");
  say(fn("submitShopOrder") && fn("resendLastOrderNotice") && fn("workerCall"), "コード.gs");
  say(fn("handleCallReply") && fn("intentKey") && fn("handleBlocked") && fn("doPost"), "Bot.gs" + (fn("doPost") ? "" : "（doPost がありません：LINEに返事ができません）"));
  say(fn("weeklyMeeting") && fn("accountKey"), "AiStaff.gs");
  var manual = ""; try { manual = buildManual(); } catch (e) {}
  say(manual.indexOf("【注意事項】") >= 0 && manual.indexOf("確認番号は、1分ほど") >= 0, "Manual.gs");
  var fixedOk = false; try { fixedOk = String(FIXED_REPLIES["注意事項"]).indexOf("確認番号") >= 0 && !!matchFixedReply("料金"); } catch (e) {}
  say(fixedOk, "FixedReplies.gs");
  [["form", ["shopData", "確認番号の入力", "acPass"]], ["fix", ["acPass"]], ["admin", ["openFromLink", "LINEの名前", "保留"]], ["worker", ["data-call", "data-copy"]]].forEach(function (f) {
    var html = null; try { html = HtmlService.createHtmlOutputFromFile(f[0]).getContent(); } catch (e) {}
    if (html === null) { say(false, f[0] + ".html が見つかりません（ファイルの名前を確かめてください）"); return; }
    var miss = f[1].filter(function (w) { return html.indexOf(w) < 0; });
    say(!miss.length, f[0] + ".html" + (miss.length ? "（古い中身か、別のファイルの中身です）" : ""));
  });

  Logger.log("━━ 2. 設定（スクリプト プロパティ）━━");
  var missing = ["LINE_TOKEN", "CLAUDE_API_KEY", "WEBHOOK_KEY", "ADMIN_KEY", "WORKER_KEY", "DISCORD_NORMAL", "DISCORD_PRIORITY", "LINE_BASIC_ID"].filter(function (n) { return !prop(n); });
  say(!missing.length, missing.length ? "入っていない設定：" + missing.join("、") : "必須の設定は、全部入っています");
  say(!isTestMode(), isTestMode() ? "テストモードになっています（TEST_USER_ID の人にしか返事をしません）" : "本番モードです");

  Logger.log("━━ 3. シート ━━");
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [CONFIG.SHEET_NAME, BOT.SHEET_LINE, SHOP.SHEET].forEach(function (n) { say(!!ss.getSheetByName(n), "「" + n + "」シート" + (ss.getSheetByName(n) ? "" : " がありません（関数 setup を実行してください）")); });
  var ignored = [], ls = ss.getSheetByName(BOT.SHEET_LINE);
  if (ls && ls.getLastRow() >= 2) ls.getRange(2, 2, ls.getLastRow() - 1, 3).getValues().forEach(function (r) { if (String(r[2]) === "無視") ignored.push(String(r[0]) || "（名前なし）"); });
  if (ignored.length) Logger.log("⚠️ ボットが返事をしない「無視」の人が " + ignored.length + "人います：" + ignored.slice(0, 10).join("、") + "（まちがいなら、LINE記録シートのD列を「ボット対応」に）");

  Logger.log("━━ 4. 時間で動く係（トリガー）━━");
  var have = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  var lack = ["onStatusEdit", "remindUnhandled", "sendDueStaffNotices", "dailySummary", "weeklyMeeting", "monthlyTsumSchedule"].filter(function (n) { return have.indexOf(n) < 0; });
  say(!lack.length, lack.length ? "動いていない係：" + lack.join("、") + "（関数 setup を実行してください）" : "全部動いています");

  Logger.log("━━ 5. LINE ━━");
  var get = function (path) {
    try { var r = UrlFetchApp.fetch("https://api.line.me" + path, { headers: { Authorization: "Bearer " + prop("LINE_TOKEN") }, muteHttpExceptions: true });
      return { code: r.getResponseCode(), data: JSON.parse(r.getContentText() || "{}") }; } catch (e) { return { code: 0, data: {} }; }
  };
  var info = get("/v2/bot/info");
  say(info.code === 200, info.code === 200 ? "LINEの鍵（LINE_TOKEN）は使えます" : "LINEの鍵（LINE_TOKEN）が使えません（LINEの返事 " + info.code + "）");
  if (info.code === 200) say(String(info.data.basicId || "").replace("@", "") === String(prop("LINE_BASIC_ID")).replace("@", ""), "LINE_BASIC_ID は、この公式LINEのIDと" + (String(info.data.basicId || "").replace("@", "") === String(prop("LINE_BASIC_ID")).replace("@", "") ? "合っています" : "ちがいます"));
  var hook = get("/v2/bot/channel/webhook/endpoint");
  if (hook.code === 200) {
    var ep = String(hook.data.endpoint || "");
    say(hook.data.active === true, hook.data.active === true ? "LINEの「Webhookの利用」はオンです" : "LINEの「Webhookの利用」がオフです（LINE Developersでオンにしてください）");
    say(ep.split("?")[0] === appUrl().split("?")[0], ep.split("?")[0] === appUrl().split("?")[0] ? "LINEのWebhookのURLは、このシステムのURLです" : "LINEのWebhookのURLが、このシステムのURLとちがいます");
    say(ep.indexOf("key=" + prop("WEBHOOK_KEY")) >= 0 || ep.indexOf("key=" + encodeURIComponent(prop("WEBHOOK_KEY"))) >= 0, "LINEのWebhookのURLの合言葉（key=）は、WEBHOOK_KEY と" + (ep.indexOf("key=" + prop("WEBHOOK_KEY")) >= 0 || ep.indexOf("key=" + encodeURIComponent(prop("WEBHOOK_KEY"))) >= 0 ? "合っています" : "ちがいます（ボットが全部の連絡を無視します）"));
  } else say(false, "LINEのWebhookの設定を読めませんでした（LINEの返事 " + hook.code + "）");

  Logger.log("━━ 6. Discord（各チャンネルに、テストの文が届きます）━━");
  var d = testDiscord();
  d.forEach(function (r) { if (!r.ok && prop(r.key)) bad++; });
  if (ticketEnabled()) Logger.log("⚠️ 注文チケットの設定が入っています（注文は、依頼のチャンネルではなくチケットに届きます）");

  Logger.log("━━ 7. AI ━━");
  try {
    var a = callClaude("「OK」とだけ答えてください。", "これは動作の確認です。", [{ role: "user", content: "テスト" }], 2000);
    say(!!String(a).trim(), "AIが返事をしました");
  } catch (e) { say(false, "AIが使えません：" + clip(String(e && e.message ? e.message : e), 200)); }

  Logger.log(bad ? "━━ ★ 直すところが " + bad + " 個あります。上の ★ の行を見てください ━━" : "━━ ✅ 全部OKです。最後に「デプロイを管理 → ✏️ → 新バージョン → デプロイ」を忘れずに ━━");
  return { bad: bad };
}

/** 秘密の設定がそろっているか確認します（中身は表示しません）*/
function checkSecrets() {
  var need = ["LINE_TOKEN", "CLAUDE_API_KEY", "WEBHOOK_KEY", "ADMIN_KEY", "WORKER_KEY", "DISCORD_NORMAL", "DISCORD_PRIORITY", "LINE_BASIC_ID"];
  var optional = ["APP_URL", "TEST_MODE", "TEST_USER_ID", "DISCORD_STAFF", "DISCORD_INFO", "DISCORD_MANAGER", "DISCORD_TICKET_WEBHOOK", "DISCORD_BOT_TOKEN", "DISCORD_TICKET_FORUM", "PAST_DONE_COUNT", "GALLERY_URL"];
  var missing = 0;
  need.forEach(function (n) { var ok = !!prop(n); if (!ok) missing++; Logger.log((ok ? "OK    " : "未設定 ") + n); });
  optional.forEach(function (n) { Logger.log((prop(n) ? "設定あり " : "（なし）  ") + n + "  ※必要なときだけ"); });
  Logger.log(missing ? "★ 未設定が " + missing + " 個あります。README の手順で追加してください。" : "必須の設定はすべてそろっています。");
  Logger.log(isTestMode()
    ? "いまは【テストモード】です。ボットは TEST_USER_ID の人（" + (prop("TEST_USER_ID") ? "設定あり" : "まだ未設定") + "）にだけ返事をします。"
    : "いまは【本番モード】です。ボットは全員に返事をします。");
}

function authorizeDrive() {
  var f = DriveApp.createFolder("__権限テスト__"); f.setTrashed(true);
  Logger.log("ドライブの書き込み権限OK");
}
