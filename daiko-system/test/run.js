// 使い方： node daiko-system/test/run.js
// Googleスプレッドシート／LINE／Claude／Discord の代わりに「仮の部品」を使って、
// Code.gs と Bot.gs の動きを一通り確かめます。本物のサービスには一切つながりません。
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.join(__dirname, "..");
let passed = 0;
const results = [];
const ALL_LINE_TEXTS = []; // ボットがLINEに送った文章（あとで、スマホの幅に収まっているか調べる）
function test(name, fn) {
  try { fn(); passed++; results.push("  OK   " + name); }
  catch (e) { results.push("  NG   " + name + "\n         " + (e && e.message ? e.message : e)); process.exitCode = 1; }
}

// ---------------- 仮のGoogle部品 ----------------
function makeEnv(props, opts) {
  opts = opts || {};
  const logs = [];
  const fetchLog = [];
  const aiQueue = [];            // Claudeの返事（先頭から使う）
  const cacheStore = {};
  const sheets = {};
  const triggers = [];
  const docStore = {};
  const trashed = [];
  const discord = { nextId: 1000, channels: { FORUM: { id: "FORUM", type: 15, guild_id: "G1", available_tags: [] } }, threads: {}, inbox: {}, reactions: [], deleted: [], fail: 0 };
  const lineQuota = { type: "none", value: 0, used: 0, fail: 0, pushRejectToken: "", richmenus: [], imageFail: 0, uploadFail: 0, profileFail: false, pushFail: 0 };

  function colToIdx(c) { return c - 1; }
  function makeSheet(name) {
    const data = []; // data[r-1][c-1]
    const sh = {
      name, data, frozen: 0,
      getName() { return name; },
      getMaxRows() { return 1000; },
      getLastRow() { for (let i = data.length - 1; i >= 0; i--) if ((data[i] || []).some(v => v !== "" && v !== undefined)) return i + 1; return 0; },
      getLastColumn() { return Math.max(0, ...data.map(r => (r || []).length)); },
      appendRow(arr) { const r = sh.getLastRow() + 1; data[r - 1] = arr.slice(); },
      deleteRow(r) { data.splice(r - 1, 1); },
      setFrozenRows(n) { sh.frozen = n; },
      hideColumns() { return sh; },
      getRange(r, c, nr, nc) {
        nr = nr || 1; nc = nc || 1;
        const rg = {
          getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) { const v = (data[r - 1 + i] || [])[c - 1 + j]; row.push(v === undefined ? "" : v); } out.push(row); } return out; },
          getValue() { return rg.getValues()[0][0]; },
          setValue(v) { (data[r - 1] = data[r - 1] || [])[c - 1] = v; return rg; },
          setValues(vs) { vs.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); return rg; },
          clearContent() { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = ""; } return rg; },
          getRow() { return r; }, getColumn() { return c; }, getNumRows() { return nr; }, getSheet() { return sh; },
          setFontWeight() { return rg; }, setBackground() { return rg; }, setNumberFormat() { return rg; }, setDataValidation() { return rg; }
        };
        return rg;
      }
    };
    return sh;
  }
  const ss = {
    getSheetByName(n) { return sheets[n] || null; },
    insertSheet(n) { sheets[n] = makeSheet(n); return sheets[n]; }
  };

  const ctx = {
    console, Logger: { log: (m) => logs.push(String(m)) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        setProperties: (o) => { Object.keys(o).forEach((k) => { props[k] = String(o[k]); }); },
        deleteProperty: (k) => { delete props[k]; } }),
      getDocumentProperties: () => ({ getProperty: (k) => (k in docStore ? docStore[k] : null), setProperty: (k, v) => { docStore[k] = v; }, deleteProperty: (k) => { delete docStore[k]; }, getProperties: () => Object.assign({}, docStore), deleteAllProperties: () => { Object.keys(docStore).forEach(k => delete docStore[k]); } })
    },
    CacheService: { getScriptCache: () => ({
      get: (k) => (k in cacheStore ? cacheStore[k] : null),
      put: (k, v) => { cacheStore[k] = v; },
      remove: (k) => { delete cacheStore[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => { const b = { requireValueInList() { return b; }, build() { return {}; } }; return b; }
    },
    ScriptApp: {
      getService: () => ({ getUrl: () => "https://script.google.com/macros/s/TEST/exec" }),
      getProjectTriggers: () => [],
      deleteTrigger() {},
      WeekDay: { MONDAY: "MONDAY" },
      newTrigger: (fn) => { const t = { forSpreadsheet() { return t; }, onEdit() { return t; }, timeBased() { return t; }, everyMinutes() { return t; }, everyDays() { return t; }, onWeekDay() { return t; }, onMonthDay() { return t; }, atHour() { return t; }, inTimezone() { return t; }, create() { triggers.push(fn); return t; } }; return t; }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 1 }, Permission: { VIEW: 1 },
      getFoldersByName: () => ({ hasNext: () => false }),
      createFolder: () => ({ createFile: (b) => ({ setSharing() {}, getUrl: () => "https://drive.google.com/file/d/F" + Buffer.from(b.name).toString("hex") + "/view" }) }),
      getFileById: (id) => ({ setTrashed: (v) => { if (v) trashed.push(id); } })
    },
    HtmlService: {}, ContentService: { createTextOutput: (t) => ({ text: t }) },
    Utilities: {
      getUuid: () => "abcdef12-3456-7890-abcd-ef1234567890",
      sleep: () => {},
      DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
      computeDigest: (alg, str) => Array.from(require("crypto").createHash("sha256").update(String(str), "utf8").digest()).map(b => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: (s) => Buffer.from(String(s)).toString("base64"),
      base64Decode: (s) => Array.from(Buffer.from(s, "base64")),
      newBlob: (bytes, type, name) => ({ bytes, type, name }),
      formatDate: (d, tz, f) => {
        const j = new Date(d.getTime() + 9 * 3600 * 1000), p = (n) => String(n).padStart(2, "0");
        return f.replace("yyyy", j.getUTCFullYear()).replace("MM", p(j.getUTCMonth() + 1)).replace("dd", p(j.getUTCDate()))
          .replace("HH", p(j.getUTCHours())).replace("mm", p(j.getUTCMinutes())).replace("ss", p(j.getUTCSeconds()));
      }
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        opts = opts || {};
        const body = typeof opts.payload === "string" && /json/.test(opts.contentType || "") ? JSON.parse(opts.payload) : (typeof opts.payload === "string" ? (() => { try { return JSON.parse(opts.payload); } catch (e) { return opts.payload; } })() : null);
        fetchLog.push({ url, method: opts.method || "get", body, headers: opts.headers || {} });
        if (url.indexOf("api.line.me/v2/bot/message") >= 0 && body) body.messages.forEach(m => { if (m.text) ALL_LINE_TEXTS.push(m.text); });
        const res = (code, text) => ({ getResponseCode: () => code, getContentText: () => text, getBlob: () => ({ getBytes: () => [1, 2, 3] }) });
        if (url.indexOf("raw.githubusercontent.com") >= 0 || url.indexOf("img.test") >= 0) return res(lineQuota.imageFail || 200, "IMG");
        if (/\/v2\/bot\/richmenu$/.test(url)) { const id = "rm-" + (lineQuota.richmenus.length + 1); lineQuota.richmenus.push({ richMenuId: id, name: body.name }); return res(200, JSON.stringify({ richMenuId: id })); }
        if (/\/v2\/bot\/richmenu\/list$/.test(url)) return res(200, JSON.stringify({ richmenus: lineQuota.richmenus }));
        if (/\/richmenu\/[^/]+\/content$/.test(url) && lineQuota.uploadFail) return res(lineQuota.uploadFail, "bad image");
        if (/\/v2\/bot\/richmenu\/[^/]+$/.test(url) && opts.method === "delete") { lineQuota.richmenus = lineQuota.richmenus.filter(m => url.slice(-m.richMenuId.length - 1) !== "/" + m.richMenuId); return res(200, "{}"); }
        if (url.indexOf("discord.test/api/webhooks/9/tk") >= 0) { // フォーラムのウェブフック（チケットのウェブフック版）
          const D = discord, q = url.split("?")[1] || "";
          if (D.hookFail) return res(D.hookFail, "{}");
          if (!body) return res(200, JSON.stringify({ id: "9", guild_id: "G1", channel_id: "FORUM" }));
          const tid = (/thread_id=(\d+)/.exec(q) || [])[1];
          if (tid) { const th = D.threads[tid]; if (!th) return res(404, "{}"); th.archived = false; th.messages.push(body); return res(204, ""); }
          if (!body.thread_name) return res(400, JSON.stringify({ code: 220001 }));
          const id = String(D.nextId++); D.threads[id] = { id, name: body.thread_name, applied_tags: [], archived: false, locked: false, messages: [body] };
          return res(200, JSON.stringify({ id, channel_id: id }));
        }
        if (url.indexOf("discord.com/api/v10") >= 0) {
          const D = discord, p = url.split("/api/v10")[1], m = (opts.method || "get").toLowerCase();
          if (D.fail) return res(D.fail, "{}");
          if (p === "/oauth2/applications/@me") return res(200, JSON.stringify({ id: "APP1" }));
          let mm;
          if ((mm = /^\/channels\/([^/?]+)\/threads$/.exec(p)) && m === "post") {
            const id = String(D.nextId++); D.threads[id] = { id, name: body.name, applied_tags: body.applied_tags || [], archived: false, locked: false, messages: [body.message] };
            return res(201, JSON.stringify({ id }));
          }
          if ((mm = /^\/channels\/([^/?]+)\/messages\?after=(\d+)/.exec(p)) && m === "get") {
            const list = (D.inbox[mm[1]] || []).filter(x => BigInt(x.id) > BigInt(mm[2]));
            return res(200, JSON.stringify(list.slice().reverse()));
          }
          if ((mm = /^\/channels\/([^/?]+)\/messages\/([^/]+)\/reactions\//.exec(p)) && m === "put") { D.reactions.push(mm[2]); return res(204, ""); }
          if ((mm = /^\/channels\/([^/?]+)\/messages$/.exec(p)) && m === "post") {
            const th = D.threads[mm[1]]; if (!th) return res(404, "{}");
            if (th.locked || th.archived) return res(400, JSON.stringify({ code: 50083 }));
            th.messages.push(body); return res(200, JSON.stringify({ id: String(D.nextId++) }));
          }
          if ((mm = /^\/channels\/([^/?]+)$/.exec(p))) {
            const id = mm[1];
            if (m === "get") return D.channels[id] ? res(200, JSON.stringify(D.channels[id])) : res(404, "{}");
            if (m === "patch") {
              if (D.channels[id]) { D.channels[id].available_tags = body.available_tags.map(t => t.id ? t : Object.assign({ id: "TAG_" + t.name }, t)); return res(200, JSON.stringify(D.channels[id])); }
              if (D.threads[id]) { Object.assign(D.threads[id], body); return res(200, "{}"); }
              return res(404, "{}");
            }
            if (m === "delete") { delete D.threads[id]; D.deleted.push(id); return res(200, "{}"); }
          }
          return res(404, "{}");
        }
        if (url.indexOf("api.anthropic.com") >= 0) {
          const next = aiQueue.shift();
          if (!next) return res(500, "no scripted ai response");
          if (next.error) return res(next.error, next.errorBody || "error body");
          if (next.raw) return res(200, JSON.stringify(next.raw));
          return res(200, JSON.stringify({ content: [{ type: "text", text: next.text }], usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 10000 } }));
        }
        if (/\/v2\/bot\/info$/.test(url)) return lineQuota.tokenBad ? res(401, "{}") : res(200, JSON.stringify({ basicId: "@abc123" }));
        if (/\/webhook\/endpoint$/.test(url)) return res(200, JSON.stringify(lineQuota.webhook || { endpoint: "https://script.google.com/macros/s/TEST/exec?key=secretkey", active: true }));
        if (url.indexOf("/profile/") >= 0) return lineQuota.profileFail ? res(404, "{}") : res(200, JSON.stringify({ displayName: "花子" }));
        if (/\/message\/quota$/.test(url)) return res(200, JSON.stringify(lineQuota.type === "limited" ? { type: "limited", value: lineQuota.value } : { type: "none" }));
        if (/\/message\/quota\/consumption$/.test(url)) return res(200, JSON.stringify({ totalUsage: lineQuota.used }));
        if (/\/message\/push$/.test(url) && lineQuota.pushFail) return res(lineQuota.pushFail, '{"message":"You have reached your monthly limit."}');
        if (/\/message\/push$/.test(url) && lineQuota.pushRejectToken && (opts.headers || {}).Authorization === "Bearer " + lineQuota.pushRejectToken) return res(400, '{"message":"Failed to send messages"}');
        if (/\/message\/(multicast|broadcast)$/.test(url) && lineQuota.fail) return res(lineQuota.fail, '{"message":"limit"}');
        if (url.indexOf("discord.test") >= 0 && discord.busy > 0) { discord.busy--; return res(429, '{"message":"You are being rate limited.","retry_after":0.5}'); } // Discordが混み合っているとき
        if (url.indexOf("discord.test/normal") >= 0 && discord.normalFail) return res(discord.normalFail, '{"message":"Unknown Webhook","code":10015}'); // 通常依頼のウェブフックがこわれているとき
        if (url.indexOf("discord.test") >= 0 && url.indexOf("wait=true") >= 0) return res(200, JSON.stringify({ id: "MSG" + fetchLog.length }));
        return res(200, "{}");
      }
    }
  };
  vm.createContext(ctx);
  for (const f of ["Manual.gs", "FixedReplies.gs", "Code.gs", "Bot.gs", "AiStaff.gs"].filter(f => !(opts.skip || []).includes(f))) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
  }
  const run = (code) => vm.runInContext(code, ctx);
  return { ctx, run, logs, fetchLog, aiQueue, cacheStore, sheets, ss, triggers, docStore, trashed, lineQuota, discord };
}

const BASE_PROPS = {
  LINE_TOKEN: "TOKEN", CLAUDE_API_KEY: "KEY", WEBHOOK_KEY: "secretkey", ADMIN_KEY: "adminpw", WORKER_KEY: "workerpw",
  DISCORD_NORMAL: "https://discord.test/normal", DISCORD_PRIORITY: "https://discord.test/priority", LINE_BASIC_ID: "@abc123"
};
const IMG = { dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
const lineCalls = (env, kind) => env.fetchLog.filter(c => c.url.indexOf("/message/" + kind) >= 0);
const aiCalls = (env) => env.fetchLog.filter(c => c.url.indexOf("api.anthropic.com") >= 0);
const msgText = (ms) => { const t = ms.filter(m => m.text).pop(); return t ? t.text : ms.filter(m => m.type === "image").map(m => "[画像] " + m.originalContentUrl).join("\n"); };
const discordCalls = (env) => env.fetchLog.filter(c => c.url.indexOf("discord.test") >= 0);

// ---------------- 1. 文章を調べる部分 ----------------
{
  const env = makeEnv(BASE_PROPS);
  const cred = (t) => env.run("looksLikeCredentials")(t);
  const close = (t) => env.run("looksLikeClosing")(t);

  test("IDやパスワードらしき文字を見つける", () => {
    ["パスワードはabc12345です", "password: Tsumu1234", "メール taro@example.com pass1234", "taro@example.com:Pass1234",
     "ID: tsumu_user1", "ＩＤ：abc123", "Tsumu1234!!", "ログインID=abc12345",
     "パス abcd1234", "taro@example.com", "0901234567 abcd1234", "ぱすわーど tsumu2024", "パスワード：Hanako_Tsum",
     "メアド taro@example.com　パス Qwerty99", "暗証番号 1234abcd"].forEach(t => assert.ok(cred(t), "検出できない: " + t));
  });
  test("ふつうの質問は止めない", () => {
    ["パスワードは必要ですか？", "パスワード変更はできますか", "納期はどれくらいですか？", "T-20261024-001",
     "受付番号 T-20261024-001 コード a1b2c3", "ありがとうございます", "料金を教えてください", "09012345678", "メールアドレスは必要ですか",
     "パスワードはLINEで送ればいいですか？", "password reset?", "OK thanks", "パスタ食べたい", "https://example.com/abc123"]
      .forEach(t => assert.ok(!cred(t), "止めてしまう: " + t));
  });
  test("お礼・確認の言葉は「完了」と察知する", () => {
    ["ありがとう", "ありがとうございました！", "OK", "ｏｋです", "確認しました", "受け取りました", "助かりました", "大丈夫です", "了解です"]
      .forEach(t => assert.ok(close(t), "察知できない: " + t));
  });
  test("まだ問題がありそうな言葉は「完了」にしない", () => {
    ["ありがとう、でもまだ反映されてない", "ありがとう。次はいつですか？", "確認しました、おかしいです", "返金お願いします",
     "ありがとうございます！ところで別の依頼をお願いしたいのですが、料金はいくらになりますか", "token"]
      .forEach(t => assert.ok(!close(t), "完了にしてしまう: " + t));
  });
  test("受付番号とコードを取り出す", () => {
    const l = env.run("extractLink")("受付番号 T-20261024-001 コード A1B2C3");
    assert.strictEqual(l.receiptNo, "T-20261024-001"); assert.strictEqual(l.code, "a1b2c3");
    const l2 = env.run("extractLink")("Ｔ－20261024－001 code:ff00aa");
    assert.strictEqual(l2.receiptNo, "T-20261024-001"); assert.strictEqual(l2.code, "ff00aa");
  });
  test("AIの返事（JSON）を読み取る／壊れていたら null", () => {
    const p = env.run("parseAiJson");
    const ok = p('説明です {"reply":"こんにちは","need_staff":true,"closing":false,"summary":"料金の質問"} 以上');
    assert.strictEqual(ok.reply, "こんにちは"); assert.strictEqual(ok.needStaff, true); assert.strictEqual(ok.closing, false);
    assert.strictEqual(p("ただの文章"), null); assert.strictEqual(p('{"reply":""}'), null); assert.strictEqual(p("{壊れた}"), null);
  });
  test("LINEボタンのリンクが正しい形になる", () => {
    const u = env.run("buildLineUrl")("@abc123", "受付番号 T-1 コード aaaaaa");
    assert.strictEqual(u, "https://line.me/R/oaMessage/@abc123/?" + encodeURIComponent("受付番号 T-1 コード aaaaaa"));
    assert.strictEqual(env.run("buildLineUrl")("abc123", "x"), "https://line.me/R/oaMessage/@abc123/?x");
    assert.strictEqual(env.run("buildLineUrl")("", "x"), "");
  });
}

// ---------------- 2. 決まった返事 ----------------
{
  const env = makeEnv(BASE_PROPS);
  const fixed = env.run("matchFixedReply");
  test("未設定の決まった返事は送らない（AIに回す）", () => {
    assert.strictEqual(fixed("1"), null); assert.strictEqual(fixed("メニュー"), null); assert.strictEqual(fixed("納期"), null);
  });
  test("設定済みの決まった返事は、そのまま返す（全角・大文字小文字の違いも吸収）", () => {
    const price = fixed("料金");
    assert.ok(price.indexOf("・コイン指定（5万〜2億）\n　💴 300円") >= 0, price);
    assert.ok(price.indexOf("・プレミアムBOX完売\n　💴 1,500円") >= 0, price);
    assert.ok(price.indexOf("1つあたり") >= 0 && price.indexOf("300円＋300円＝600円") >= 0, "合計の考え方が書いていない");
    Object.keys(env.run("CONFIG").MENUS).forEach(n => assert.ok(price.indexOf("・" + n + "\n") >= 0, "料金表にない: " + n));
    assert.ok(fixed("【このままメッセージどうぞ】").indexOf("どうぞ") >= 0);
    assert.ok(fixed(" 流れ ").indexOf("ご注文の流れ") >= 0);
    env.run('FIXED_REPLIES["1"] = "これは1番の返事です"; FIXED_REPLIES["ギフト"] = "ギフトの返事"');
    assert.strictEqual(fixed("１"), "これは1番の返事です");
    assert.strictEqual(fixed("ギフト"), "ギフトの返事");
    assert.strictEqual(fixed("ギフトについて"), null);
  });
  test("AIに渡すマニュアルに料金表が入る", () => {
    assert.ok(env.run("buildManual")().indexOf("【料金表】") >= 0);
    assert.ok(env.run("buildManual")().indexOf("コイン指定（5万〜2億）：300円") >= 0);
    const m = env.run("buildManual")();
    ["1時間〜3日", "5分〜24時間", "商品1つあたりの値段", "自動で完了になります", "キャンセルはできません", "こちらのミスがあった場合は、返金します", "BANされることは、ほぼありません"]
      .forEach(k => assert.ok(m.indexOf(k) >= 0, "マニュアルにない: " + k));
    assert.ok(/【よくある質問】\s*Q\. /.test(m) && m.indexOf("どこで見られますか") >= 0, "よくある質問に、メールアドレスとパスワードの見方がない");
  });
  test("AIへの指示に、お店の名前・話し方・返事の例・守ること・マニュアルが入る", () => {
    const p = env.run("buildSystemStatic")();
    ["「じょーじ」", "【話し方】", "まず、聞かれたことにまっすぐ答えます", "【返事の例】", "need_staff: true",
     "うそはつかずに", "【未設定】のこと", "【マニュアル】", "1行は全角14文字"].forEach(k => assert.ok(p.indexOf(k) >= 0, "入っていない: " + k));
    // お店のことはマニュアルだけ。アプリの使い方などの一般的なことは、知っている範囲で答えてよい。トラブルは担当者へ
    ["下の【マニュアル】に書いてあることだけで答えます", "一般的なこと", "確かに知っている範囲で答えます", "作り話をせずに need_staff", "担当者につなぎます"].forEach(k => assert.ok(p.indexOf(k) >= 0, "入っていない: " + k));
  });
  test("AIの長い返事は、句読点のところで改行し直して、スマホで変に折り返さない", () => {
    const wrap = (t) => env.run("wrapForPhone")(t, 14);
    const w = env.run("displayWidth");
    const long = "ご連絡ありがとうございます。どのようなご用件でしょうか？ご注文はメニューの「注文」から注文フォームをご利用ください。";
    const out = wrap(long);
    out.split("\n").forEach(l => assert.ok(w(l) <= 15, "長すぎる行: " + l + " (" + w(l) + ")"));
    assert.strictEqual(out.replace(/\n/g, ""), long, "文字が消えたり増えたりしている");
    const long2 = "料金やご注文の流れについてのご質問も、お気軽にどうぞ。";
    wrap(long2).split("\n").forEach(l => assert.ok(w(l) <= 15, "長すぎる行: " + l));
    assert.ok(wrap("すごいですね、ありがとうございます").indexOf("す\nごい") < 0, "言葉の途中で切っている");
    const nums = wrap("プレイヤーレベルMAXは200円でスコアカンストも200円です");
    nums.split("\n").forEach(l => assert.ok(w(l) <= 15, "長すぎる行: " + l));
    assert.ok(!/[0-9]\n[0-9]/.test(nums) && !/[0-9]\n円/.test(nums), "数字の途中で切っている: " + nums);
    assert.ok(nums.indexOf("200円") >= 0);
    assert.strictEqual(wrap("短い文です😊"), "短い文です😊");
    assert.strictEqual(wrap("https://script.google.com/macros/s/AAAAAAAAAAAAAAAAAAAAAAAAAAA/exec"), "https://script.google.com/macros/s/AAAAAAAAAAAAAAAAAAAAAAAAAAA/exec", "URLは切らない");
    assert.strictEqual(w("1️⃣ フォーム"), 2 + 0.5 + 4);
  });
}

// ---------------- 3. 注文からLINE連携・納品・完了まで ----------------
{
  const env = makeEnv(BASE_PROPS);
  env.run("setup")();
  const submit = (extra) => env.run("submitOrder")(Object.assign({ selected: ["コイン指定（5万〜2億）"], requester: "花子", amount: 300, contact: "a@b.com:secretPW99", note: "お願いします", image: IMG }, extra || {}));
  const handle = (uid, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(uid, "rt-" + Math.random(), text); };
  const sheet = () => env.sheets["受付"];
  const lastReply = () => { const c = lineCalls(env, "reply"); return c.length ? msgText(c[c.length - 1].body.messages) : ""; };

  let order;
  test("注文を送ると、受付番号とLINE用のリンクが返る", () => {
    order = submit();
    assert.strictEqual(order.ok, true);
    assert.ok(/^T-\d{8}-001$/.test(order.receiptNo), order.receiptNo);
    assert.ok(/^受付番号 T-\d{8}-001 コード abcdef$/.test(order.lineText), order.lineText);
    assert.ok(order.lineUrl.indexOf("https://line.me/R/oaMessage/@abc123/?") === 0);
  });
  test("Discordの通知に、代行アカウント・パスワード・写真リンクが載らない", () => {
    const d = discordCalls(env).find(c => c.body && c.body.embeds);
    assert.ok(d, "Discord通知がない");
    const s = JSON.stringify(d.body);
    assert.ok(s.indexOf("secretPW99") < 0 && s.indexOf("a@b.com") < 0 && s.indexOf("/file/d/") < 0, "漏れている");
    assert.ok(s.indexOf(order.receiptNo) >= 0 && s.indexOf("花子") >= 0);
  });
  test("連続で同じ内容を送ると止める", () => {
    const again = submit();
    assert.strictEqual(again.ok, false);
  });
  test("商品なし・依頼者なしは受け付けない", () => {
    assert.strictEqual(submit({ selected: [], contact: "x1" }).ok, false);
    assert.strictEqual(submit({ requester: "", contact: "x2" }).ok, false);
  });

  test("コードが違うと結びつかない／正しいコードで結びつく", () => {
    handle("U1", "受付番号 " + order.receiptNo + " コード 000000");
    assert.ok(lastReply().indexOf("合いませんでした") >= 0, lastReply());
    assert.strictEqual(String(sheet().getRange(2, 14).getValue()), "");
    handle("U1", order.lineText);
    assert.ok(lastReply().indexOf("確認しました") >= 0, lastReply());
    assert.strictEqual(String(sheet().getRange(2, 14).getValue()), "U1");
  });
  test("他の人が同じ受付番号を結びつけようとすると、担当者に連絡が行く", () => {
    const before = discordCalls(env).length;
    handle("U2", order.lineText);
    assert.ok(lastReply().indexOf("担当者から連絡します") >= 0);
    assert.ok(discordCalls(env).length > before);
    assert.strictEqual(String(sheet().getRange(2, 14).getValue()), "U1");
  });
  test("番号だけでは、他人の状況は見られない／本人は見られる", () => {
    handle("U2", "受付番号 " + order.receiptNo);
    assert.ok(lastReply().indexOf("確認コードが必要") >= 0);
    handle("U1", "受付番号 " + order.receiptNo);
    assert.ok(lastReply().indexOf("順番に対応") >= 0, lastReply());
  });
  test("「進捗」で今の状況が返る（AIは使わない）", () => {
    const n = aiCalls(env).length;
    handle("U1", "進捗");
    assert.ok(lastReply().indexOf("順番に対応") >= 0);
    assert.strictEqual(aiCalls(env).length, n);
  });
  test("LINE記録シートに、お客さん名と受付番号が入る", () => {
    const sh = env.sheets["LINE記録"];
    const row = sh.getRange(2, 1, 1, 6).getValues()[0];
    assert.strictEqual(row[1], "花子"); assert.strictEqual(row[4], order.receiptNo); assert.strictEqual(row[5], "U1");
  });

  test("管理者：パスワードが違うと何もできない", () => {
    assert.strictEqual(env.run("adminList")("bad").ok, false);
    assert.strictEqual(env.run("adminSetStatus")("bad", order.receiptNo, "代行中").ok, false);
    assert.strictEqual(env.run("workerList")("adminpw").ok, false); // 管理者のパスワードでは代行者ページに入れない
  });
  test("管理者：代行中にすると、代行者ページに出る（見えるのは最低限だけ）", () => {
    assert.strictEqual(env.run("workerList")("workerpw").list.length, 0);
    assert.strictEqual(env.run("adminSetStatus")("adminpw", order.receiptNo, "代行中").ok, true);
    const w = env.run("workerList")("workerpw");
    assert.strictEqual(w.list.length, 1);
    assert.deepStrictEqual(Object.keys(w.list[0]).sort(), ["account", "call", "fixed", "menu", "no", "note", "started"]);
    assert.ok(JSON.stringify(w).indexOf("花子") < 0 && JSON.stringify(w).indexOf("/file/d/") < 0);
  });
  test("代行者が「代行を始める」→ お客さんに「終わるまでログインしないで」と届く（1回だけ）", () => {
    handle("U1", "進捗");
    assert.ok(lastReply().indexOf("順番待ち") >= 0, "始める前は順番待ちと答える: " + lastReply());
    assert.strictEqual(env.run("workerStart")("adminpw", order.receiptNo).ok, false, "代行者のパスワードが必要");
    const n = lineCalls(env, "push").length;
    assert.strictEqual(env.run("workerStart")("workerpw", order.receiptNo).ok, true);
    const p = lineCalls(env, "push")[n];
    assert.strictEqual(p.body.to, "U1");
    assert.ok(p.body.messages[0].text.indexOf("ログインしないでください") >= 0, p.body.messages[0].text);
    env.run("workerStart")("workerpw", order.receiptNo);
    assert.strictEqual(lineCalls(env, "push").length, n + 1, "2回押しても、お知らせは1回だけ");
    assert.strictEqual(env.run("workerList")("workerpw").list[0].started, true);
    handle("U1", "進捗");
    assert.ok(lastReply().indexOf("代行中") >= 0 && lastReply().indexOf("ログインしないで") >= 0, lastReply());
  });
  test("代行者が確認番号を送る → お客さんに届く（数字以外・代行中以外は送らない）", () => {
    assert.strictEqual(env.run("workerSendCode")("workerpw", order.receiptNo, "abc").ok, false);
    assert.strictEqual(env.run("workerSendCode")("workerpw", order.receiptNo, "12").ok, false);
    assert.strictEqual(env.run("workerSendCode")("adminpw", order.receiptNo, "1234").ok, false);
    const n = lineCalls(env, "push").length;
    assert.strictEqual(env.run("workerSendCode")("workerpw", order.receiptNo, "１２３４").ok, true, "全角の数字も受け付ける");
    const t = lineCalls(env, "push")[n].body.messages[0].text;
    assert.ok(t.indexOf("1234") >= 0 && t.indexOf("確認番号") >= 0, t);
  });
  const TK = "abcdef1234567890abcdef1234567890";
  const status = () => env.run("normStatus")(sheet().getRange(2, 10).getValue());
  test("代行者：「ログインできない」→ お客さんのLINEに、入力し直し用のリンクが届く", () => {
    assert.strictEqual(env.run("workerLoginFail")("adminpw", order.receiptNo).ok, false); // 代行者のパスワードが必要
    const n = lineCalls(env, "push").length;
    assert.strictEqual(env.run("workerLoginFail")("workerpw", order.receiptNo).ok, true);
    assert.strictEqual(status(), "再入力待ち");
    const p = lineCalls(env, "push")[n];
    assert.strictEqual(p.body.to, "U1");
    const txt = p.body.messages[0].text;
    assert.ok(txt.indexOf("ログインできませんでした") >= 0 && txt.indexOf(order.receiptNo) >= 0, txt);
    assert.ok(txt.indexOf("?page=fix&no=" + encodeURIComponent(order.receiptNo) + "&t=" + TK) >= 0, txt);
    assert.strictEqual(env.run("workerList")("workerpw").list.length, 0, "再入力待ちの間は、代行者の一覧から消える");
    assert.strictEqual(env.run("workerLoginFail")("workerpw", order.receiptNo).ok, false, "二重には押せない");
  });
  test("再入力待ちの間：「進捗」やLINEに書いたパスワードには、入力し直し用リンクで答える（記録には残さない）", () => {
    handle("U1", "進捗");
    assert.ok(lastReply().indexOf("ログインできなかった") >= 0 && lastReply().indexOf("page=fix") >= 0, lastReply());
    handle("U1", "a@b.com newPass123");
    assert.ok(lastReply().indexOf("page=fix") >= 0 && lastReply().indexOf("送らないでください") < 0, lastReply());
    assert.ok((JSON.stringify(env.sheets["LINE記録"]) + JSON.stringify(env.cacheStore)).indexOf("newPass123") < 0);
  });
  test("入力し直しページ：合言葉が違うと使えない／前のパスワードは見せない", () => {
    assert.strictEqual(env.run("fixInfo")(order.receiptNo, "wrong").ok, false);
    assert.strictEqual(env.run("fixInfo")(order.receiptNo, "").ok, false);
    assert.strictEqual(env.run("fixSubmit")(order.receiptNo, "wrong", "x@y.com:zz").ok, false);
    const info = env.run("fixInfo")(order.receiptNo, TK);
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.hint, "a***@b.com");
    assert.ok(JSON.stringify(info).indexOf("secretPW99") < 0);
    assert.strictEqual(env.run("fixSubmit")(order.receiptNo, TK, "  ").ok, false, "空は受け付けない");
  });
  test("入力し直すと、代行中に戻って代行者の一覧に「入力し直しました」付きで出る", () => {
    const d = discordCalls(env).length;
    assert.strictEqual(env.run("fixSubmit")(order.receiptNo, TK, "a@b.com:RightPW77").ok, true);
    assert.strictEqual(status(), "代行中");
    assert.strictEqual(sheet().getRange(2, 7).getValue(), "a@b.com:RightPW77");
    const w = env.run("workerList")("workerpw").list;
    assert.strictEqual(w.length, 1); assert.strictEqual(w[0].fixed, true); assert.strictEqual(w[0].account, "a@b.com:RightPW77");
    assert.strictEqual(w[0].started, false, "入力し直しのあとは、もう一度「代行を始める」から（お客さんに知らせ直す）");
    const note = discordCalls(env).slice(d).map(c => JSON.stringify(c.body)).join("");
    assert.ok(note.indexOf("入力し直されました") >= 0 && note.indexOf("RightPW77") < 0, "Discordにパスワードが載っている／通知がない");
    assert.strictEqual(env.run("fixSubmit")(order.receiptNo, TK, "x@y.com:again1").ok, false, "終わったリンクは使えない");
    assert.strictEqual(env.run("fixInfo")(order.receiptNo, TK).ok, false);
  });
  test("LINE未連携のお客さんの場合は、入力し直し用リンクをDiscordで管理者に渡す／管理ページにも出る", () => {
    const o2 = submit({ contact: "c@d.com:pw2", requester: "次郎" });
    env.run("adminSetStatus")("adminpw", o2.receiptNo, "代行中");
    const d = discordCalls(env).length;
    assert.strictEqual(env.run("workerLoginFail")("workerpw", o2.receiptNo).ok, true);
    const msg = discordCalls(env).slice(d).map(c => (c.body && c.body.content) || "").join("");
    assert.ok(msg.indexOf("LINE未連携") >= 0 && msg.indexOf("page=fix&no=" + encodeURIComponent(o2.receiptNo)) >= 0, msg);
    const det = env.run("adminDetail")("adminpw", o2.receiptNo);
    assert.ok(det.fixUrl.indexOf("page=fix") >= 0);
    assert.strictEqual(env.run("adminDetail")("adminpw", order.receiptNo).fixUrl, "", "再入力待ちでなければリンクは出さない");
    assert.strictEqual(env.run("adminStats")("adminpw").counts["再入力待ち"], 1);
    env.run("adminSetStatus")("adminpw", o2.receiptNo, "完了");
  });
  test("代行者：納品完了にすると、お客さんにLINEが届く", () => {
    const n = lineCalls(env, "push").length;
    assert.strictEqual(env.run("workerDeliver")("workerpw", order.receiptNo).ok, true);
    const pushes = lineCalls(env, "push");
    assert.strictEqual(pushes.length, n + 1);
    assert.strictEqual(pushes[n].body.to, "U1");
    assert.ok(pushes[n].body.messages[0].text.indexOf("納品しました") >= 0);
    assert.strictEqual(env.run("workerDeliver")("workerpw", order.receiptNo).ok, false); // 二重には押せない
  });
  test("納品後のまだ問題がありそうな返信では、完了にしない", () => {
    env.aiQueue.push({ text: JSON.stringify({ reply: "確認しますね。", need_staff: true, closing: false, summary: "反映されていない" }) });
    handle("U1", "ありがとう、でもまだ反映されてない");
    assert.strictEqual(env.run("normStatus")(sheet().getRange(2, 10).getValue()), "納品済");
  });
  test("納品後の「ありがとう」で、自動で完了＋Discordのメッセージが消える", () => {
    const before = discordCalls(env).filter(c => c.method === "delete").length;
    const n = aiCalls(env).length;
    handle("U1", "ありがとうございました！");
    assert.strictEqual(env.run("normStatus")(sheet().getRange(2, 10).getValue()), "完了");
    assert.ok(lastReply().indexOf("完了です") >= 0);
    assert.ok(lastReply().indexOf("おすすめ") >= 0 && lastReply().indexOf("https://line.me/R/oaMessage/@abc123/?" + encodeURIComponent("友だちの紹介で来ました！👋（紹介コード：")) >= 0, "お礼・紹介のお願い・紹介リンクがない: " + lastReply());
    assert.strictEqual(aiCalls(env).length, n, "ルールで察知できる場合はAIを使わない");
    assert.strictEqual(discordCalls(env).filter(c => c.method === "delete").length, before + 1);
  });
  test("「OK」と返事がなくても、納品から24時間で自動で完了になる", () => {
    const o3 = submit({ contact: "e@f.com:pw33", requester: "三郎" });
    handle("U3", o3.lineText);
    env.run("adminSetStatus")("adminpw", o3.receiptNo, "代行中");
    env.run("workerDeliver")("workerpw", o3.receiptNo);
    const row = env.run("findOrderRow")(sheet(), o3.receiptNo);
    const st = () => env.run("normStatus")(sheet().getRange(row, 10).getValue());
    assert.ok(lineCalls(env, "push").pop().body.messages[0].text.indexOf("24時間後に") >= 0, "納品のお知らせに自動完了の説明がない");
    env.run("remindUnhandled")();
    assert.strictEqual(st(), "納品済", "24時間たつ前に完了にしてしまった");
    sheet().getRange(row, 16).setValue(new Date(Date.now() - 25 * 3600000));
    const del = discordCalls(env).filter(c => c.method === "delete").length;
    env.run("remindUnhandled")();
    assert.strictEqual(st(), "完了");
    const p = lineCalls(env, "push").pop();
    assert.strictEqual(p.body.to, "U3");
    assert.ok(p.body.messages[0].text.indexOf("完了にしました") >= 0, p.body.messages[0].text);
    assert.ok(p.body.messages[0].text.indexOf("おすすめ") >= 0, "自動完了にも紹介のお願いがない");
    assert.strictEqual(discordCalls(env).filter(c => c.method === "delete").length, del + 1, "Discordの通知が消えていない");
  });
  test("自動で完了にしない場合：担当者が対応中のお客さん／納品の時刻が記録されていない古い行", () => {
    const o4 = submit({ contact: "g@h.com:pw44", requester: "四郎" });
    handle("U4", o4.lineText);
    env.run("adminSetStatus")("adminpw", o4.receiptNo, "代行中");
    env.run("workerDeliver")("workerpw", o4.receiptNo);
    const row = env.run("findOrderRow")(sheet(), o4.receiptNo);
    env.run("upsertLineRecord")("U4", "", { status: "担当者待ち" });
    sheet().getRange(row, 16).setValue(new Date(Date.now() - 48 * 3600000));
    env.run("remindUnhandled")();
    assert.strictEqual(env.run("normStatus")(sheet().getRange(row, 10).getValue()), "納品済", "担当者待ちなのに完了にした");
    sheet().getRange(row, 16).setValue("");
    env.run("upsertLineRecord")("U4", "", { status: "ボット対応" });
    env.run("remindUnhandled")();
    assert.strictEqual(env.run("normStatus")(sheet().getRange(row, 10).getValue()), "納品済", "時刻がないのに完了にした");
    assert.notStrictEqual(sheet().getRange(row, 16).getValue(), "", "時刻を記録していない");
  });
}

// ---------------- 3b. 口コミと実績 ----------------
{
  const env = makeEnv(BASE_PROPS);
  env.run("setup")();
  const handle = (uid, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(uid, "rt", text); };
  const lastReply = () => { const c = lineCalls(env, "reply"); return c.length ? msgText(c[c.length - 1].body.messages) : ""; };
  const reviews = () => env.sheets["口コミ"].getRange(2, 1, Math.max(env.sheets["口コミ"].getLastRow() - 1, 1), 5).getValues().filter(r => r[2]);
  const finish = (uid, contact) => {
    const o = env.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact, note: "", image: IMG });
    handle(uid, o.lineText);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
    env.run("workerDeliver")("workerpw", o.receiptNo);
    handle(uid, "ありがとうございました！");
    return o;
  };

  test("完了のメッセージで感想をお願いし、返してくれた感想は口コミシートに「未確認」でたまる（AIは使わない）", () => {
    finish("R1", "r1@x.com:pw");
    assert.ok(lastReply().indexOf("感想") >= 0, "完了のメッセージに感想のお願いがない");
    const a = aiCalls(env).length, d = discordCalls(env).length;
    handle("R1", "とても早くて助かりました！また頼みます");
    assert.ok(lastReply().indexOf("感想ありがとう") >= 0, lastReply());
    assert.strictEqual(aiCalls(env).length, a);
    const r = reviews();
    assert.strictEqual(r.length, 1); assert.strictEqual(r[0][2], "とても早くて助かりました！また頼みます", "書いたままの文字で残す"); assert.strictEqual(r[0][3], "未確認");
    assert.ok(discordCalls(env).length > d, "Discordに口コミのお知らせがない");
    handle("R1", "もう一回送ってみる感想です");
    assert.strictEqual(reviews().length, 1, "感想は1回だけ受け付ける");
  });
  test("完了のあとでも、質問・不満・パスワードは口コミにしない", () => {
    finish("R2", "r2@x.com:pw");
    env.aiQueue.push({ text: JSON.stringify({ reply: "確認します", need_staff: true, closing: false, summary: "未反映" }) });
    handle("R2", "まだ反映されてないみたいです");
    env.aiQueue.push({ text: JSON.stringify({ reply: "はい", need_staff: false, closing: false, summary: "質問" }) });
    handle("R2", "次はいつ頼めますか？");
    handle("R2", "パスワードは abc12345 です");
    assert.strictEqual(reviews().filter(r => r[4] === "R2").length, 0);
    assert.ok(JSON.stringify(env.sheets["口コミ"].data).indexOf("abc12345") < 0);
  });
  test("「実績」ボタン：以前の実績の件数（PAST_DONE_COUNT）と、画像のリンク（GALLERY_URL）を出せる", () => {
    const e2 = makeEnv(Object.assign({}, BASE_PROPS, { PAST_DONE_COUNT: " 1000 ", GALLERY_URL: "https://drive.example/folder" }));
    e2.run("setup")();
    const r = e2.run("matchFixedReply")("実績");
    assert.ok(r.indexOf("1,000件") >= 0 && r.indexOf("https://drive.example/folder") >= 0, r);
    const e3 = makeEnv(Object.assign({}, BASE_PROPS, { PAST_DONE_COUNT: "abc", GALLERY_URL: "javascript:alert(1)" }));
    e3.run("setup")();
    const r3 = e3.run("matchFixedReply")("実績");
    assert.ok(r3.indexOf("javascript") < 0 && r3.indexOf("NaN") < 0, r3);
    // 何も設定しなくても、以前の実績1,200件＋このシステムの完了の件数と、インスタのハイライトのリンクが出る
    const e4 = makeEnv(BASE_PROPS); e4.run("setup")();
    const r4 = e4.run("matchFixedReply")("実績");
    assert.ok(r4.indexOf("1,200件") >= 0 && r4.indexOf("https://www.instagram.com/stories/highlights/18345460123203381/") >= 0, r4);
    const o4 = e4.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact: "cnt@x.com:pw1234", note: "", image: IMG });
    e4.run("adminSetStatus")("adminpw", o4.receiptNo, "完了");
    assert.ok(e4.run("matchFixedReply")("実績").indexOf("1,201件") >= 0, "完了した分が足されていない");
  });
  test("URLや連絡先が入った口コミは、自動で「NG」（宣伝・いたずら対策）", () => {
    finish("R4", "r4@x.com:pw");
    handle("R4", "最高でした！こっちも見てね https://spam.example");
    const r = reviews().filter(x => x[4] === "R4");
    assert.strictEqual(r.length, 1); assert.strictEqual(r[0][3], "NG");
  });
  test("感想の受付は3日まで", () => {
    finish("R3", "r3@x.com:pw");
    env.docStore["review_R3"] = String(Date.now() - 4 * 86400000);
    env.aiQueue.push({ text: JSON.stringify({ reply: "どういたしまして", need_staff: false, closing: false, summary: "x" }) });
    handle("R3", "前回はありがとうございました、助かりました");
    assert.strictEqual(reviews().filter(r => r[4] === "R3").length, 0);
  });
  test("「実績」ボタン：OKにした口コミだけを新しい順に出す／件数は決めた数以上から", () => {
    const fixed = (t) => env.run("matchFixedReply")(t);
    env.run("REVIEW").PAST_DONE = 0; env.run("REVIEW").GALLERY = ""; // 以前の実績もリンクもない、まっさらなお店として確かめる
    assert.ok(fixed("実績").indexOf("集めています") >= 0, "OKがまだないのに口コミを出した");
    env.sheets["口コミ"].getRange(2, 4).setValue("OK");
    let r = fixed("実績");
    assert.ok(r.indexOf("とても早くて助かりました") >= 0 && r.indexOf("お名前は伏せています") >= 0, r);
    assert.ok(r.indexOf("花子") < 0, "名前を出している");
    assert.ok(r.indexOf("代行実績") < 0, "件数が少ないうちは出さない");
    env.run("REVIEW").MIN_COUNT_TO_SHOW = 2;
    r = fixed("口コミ");
    assert.ok(/これまでの代行実績\n　\d+件/.test(r), r);
    env.sheets["口コミ"].appendRow([new Date(), "x", "NGの口コミ", "NG", "Rx"]);
    assert.ok(fixed("実績").indexOf("NGの口コミ") < 0);
  });
}

// ---------------- 4. AI・守り ----------------
{
  const env = makeEnv(BASE_PROPS);
  env.run("setup")();
  const handle = (uid, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(uid, "rt", text); };
  const lastReply = () => { const c = lineCalls(env, "reply"); return c.length ? msgText(c[c.length - 1].body.messages) : ""; };
  const ai = (o) => env.aiQueue.push({ text: JSON.stringify(Object.assign({ reply: "OKです", need_staff: false, closing: false, summary: "要約" }, o)) });

  test("IDやパスワードは、AIに送らず・記録にも会話の記憶にも残さない", () => {
    handle("U9", "パスワードはabc12345XYZです");
    assert.strictEqual(aiCalls(env).length, 0);
    assert.ok(lastReply().indexOf("注文フォームに\n入力してください") >= 0, lastReply());
    assert.ok(lastReply().indexOf("送らないでください") < 0, "長い注意の文が残っている");
    const everything = JSON.stringify(env.sheets) + JSON.stringify(env.cacheStore) + JSON.stringify(discordCalls(env));
    assert.ok(everything.indexOf("abc12345XYZ") < 0, "どこかに残っている");
    handle("U9", "taro@example.com Pass9999zz");
    assert.ok((JSON.stringify(env.sheets) + JSON.stringify(env.cacheStore)).indexOf("Pass9999zz") < 0);
  });
  test("AIには、マニュアルとルールを渡し、会話は直近10往復までにする", () => {
    for (let i = 0; i < 14; i++) { ai({}); handle("U8", "質問その" + i); }
    const calls = aiCalls(env);
    const last = calls[calls.length - 1].body;
    assert.strictEqual(last.model, "claude-sonnet-5-5");
    assert.ok(last.system[0].text.indexOf("【マニュアル】") >= 0 && last.system[0].text.indexOf("コイン指定") >= 0);
    assert.ok(last.messages.length <= 21, "履歴が長すぎる: " + last.messages.length);
    assert.strictEqual(last.messages[0].role, "user");
    assert.strictEqual(last.messages[last.messages.length - 1].content, "質問その13");
    assert.strictEqual(calls[0].headers["x-api-key"], "KEY"); // キーは設定から読む
  });
  test("コードの中に、秘密の文字列が書かれていない", () => {
    const src = ["Code.gs", "Bot.gs", "Manual.gs", "FixedReplies.gs", "AiStaff.gs", "form.html", "admin.html", "worker.html", "fix.html"]
      .map(f => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
    assert.ok(!/discord(app)?\.com\/api\/webhooks\/\d/.test(src), "Discord URLが書かれている");
    assert.ok(!/sk-ant-/.test(src), "APIキーが書かれている");
    assert.ok(!/Bearer [A-Za-z0-9+\/=_-]{20,}/.test(src), "LINEトークンが書かれている");
  });
  const replies = () => lineCalls(env, "reply").length;
  test("マニュアルにないこと（AIが need_staff）→ すぐには返事をせず、Discordにはすぐ知らせる＋記録。15分たったら「担当者から連絡します」", () => {
    const n = discordCalls(env).length, r0 = replies();
    ai({ reply: "ご不便をおかけしてすみません🙏\n担当者から連絡します。", need_staff: true, summary: "返金希望" });
    handle("U7", "返金してください");
    assert.strictEqual(replies(), r0, "わからない質問に、すぐ返事をした");
    assert.ok(discordCalls(env).length > n);
    assert.ok(discordCalls(env).map(c => (c.body && c.body.content) || "").join("\n").indexOf("15分たっても") >= 0);
    const due = JSON.parse(env.docStore["staffdue_U7"]).due;
    assert.ok(Math.abs(due - Date.now() - 15 * 60000) < 5000, "15分後になっていない");
    const row = env.sheets["LINE記録"].getRange(2, 1, env.sheets["LINE記録"].getLastRow() - 1, 6).getValues().find(r => r[5] === "U7");
    assert.strictEqual(row[3], "担当者待ち"); assert.strictEqual(row[2], "返金希望");
  });
  test("AIがエラーのときも、すぐには返事をせず担当者に知らせる（15分後に自動で連絡）", () => {
    const n = discordCalls(env).length;
    const r0 = replies();
    env.aiQueue.push({ error: 529 });
    handle("U6", "納期はいつですか");
    assert.strictEqual(replies(), r0, "すぐ返事をした");
    assert.ok(env.docStore["staffdue_U6"], "15分後の自動メッセージが予約されていない");
    assert.ok(discordCalls(env).length > n);
  });
  test("AIがJSON以外を返しても、そのまま送らず担当者に回す", () => {
    const r0 = replies();
    env.aiQueue.push({ text: "どうぞご自由に（JSONではない文章）" });
    handle("U5", "どうなってますか");
    assert.strictEqual(replies(), r0, "AIのおかしな返事を送った");
  });
  test("AIが長い1行で返事しても、お客さんには改行し直して届く", () => {
    ai({ reply: "ご連絡ありがとうございます。どのようなご用件でしょうか？ご注文はメニューの「注文」から注文フォームをご利用ください。", summary: "用件" });
    handle("U12", "こんにちは");
    const r = lastReply();
    assert.ok(r.split("\n").length >= 4, "改行されていない: " + r);
    assert.strictEqual(r.replace(/\n/g, ""), "ご連絡ありがとうございます。どのようなご用件でしょうか？ご注文はメニューの「注文」から注文フォームをご利用ください。");
  });
  test("納品前の「ありがとう」では完了にしない（AIを使わず定型で返す）", () => {
    const n = aiCalls(env).length;
    handle("U3", "ありがとう");
    assert.strictEqual(aiCalls(env).length, n);
    assert.ok(lastReply().indexOf("こちらこそ") >= 0, lastReply());
    assert.ok(lastReply().indexOf("完了です") < 0);
  });
  test("AIは「考える分」まで入る上限とeffortで呼ぶ／使った量を数えて、毎日のまとめに円で出す", () => {
    const n = aiCalls(env).length;
    ai({ reply: "どうぞ！", summary: "質問" });
    handle("U41", "ちょっと聞きたいことがあって");
    const c = aiCalls(env)[n];
    assert.ok(c.body.max_tokens >= 4000, "上限が少なすぎて、考えている途中で切れる");
    assert.strictEqual(c.body.output_config.effort, "high");
    const e2 = makeEnv(BASE_PROPS); e2.run("setup")();
    e2.run("recordAiUsage")({ input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 10000 });
    const y = new Date(Date.now() - 86400000 + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, "/");
    e2.docStore["aiuse_" + y] = e2.docStore[Object.keys(e2.docStore).find(k => /^aiuse_\d{4}\/\d\d\/\d\d$/.test(k))];
    e2.run("dailySummary")();
    const msg = discordCalls(e2).map(x => (x.body && x.body.content) || "").join("\n");
    // 1000×$2 + 1000×$10 + 10000×$0.1 = $0.013 → 約2円
    assert.ok(/🤖 AI：昨日 1回・約2円（今月 約2円）/.test(msg), msg);
    assert.ok(!e2.docStore["aiuse_" + y], "昨日の分の記録が残っている");
  });
  test("相づち（はい・わかりました・👍）には返事をしない・AIも使わない／質問や困りごとは相づちにしない", () => {
    const yes = ["はい", "はい！", "わかりました😊", "了解です", "りょ", "おけ👍", "👍", "承知しました。", "なるほど〜", "OK"];
    const no = ["はい？", "わかりました、でもまだ届いてないです", "了解ですがいつ終わりますか", "😭", "こんにちは", "はい、注文したいです"];
    yes.forEach(t => assert.ok(env.run("looksLikeAck")(t), t + " を相づちと見ていない"));
    no.forEach(t => assert.ok(!env.run("looksLikeAck")(t), t + " を相づちにした"));
    const n = aiCalls(env).length, r0 = lineCalls(env, "reply").length, d = discordCalls(env).length;
    handle("U31", "わかりました！");
    assert.strictEqual(aiCalls(env).length, n); assert.strictEqual(lineCalls(env, "reply").length, r0); assert.strictEqual(discordCalls(env).length, d);
    // AIが「相づちなので返事なし」（reply が空）と返したときも、何も送らず担当者にも回さない
    ai({ reply: "", need_staff: false, summary: "あいさつ" });
    handle("U31", "そっかそっか");
    assert.strictEqual(lineCalls(env, "reply").length, r0, "空の返事を送った");
    assert.strictEqual(discordCalls(env).length, d, "相づちを担当者に回した");
  });
  test("担当者待ちのお客さんの「わかりました」でも、15分後の「担当者から連絡します」を送らない（あなたと話がついている）", () => {
    const U = "U" + "8".repeat(32);
    ai({ reply: "x", need_staff: true, summary: "質問" });
    handle(U, "年末も対応してますか？");
    assert.ok(env.docStore["staffdue_" + U]);
    handle(U, "わかりました！");
    assert.ok(!env.docStore["staffdue_" + U], "相づちのあとも、自動の連絡が残っている");
  });
  test("担当者待ち：お礼・相づちが来たら自動で「担当者対応済」／3時間なにも来なければ自動で戻す（「対応済」を押さなくていい）", () => {
    const st = (u) => { const sh = env.sheets["LINE記録"]; return String(sh.getRange(env.run("findLineRow")(sh, u), 4).getValue()); };
    const A = "U" + "5".repeat(32), B = "U" + "6".repeat(32), C = "U" + "4".repeat(32);
    [A, B, C].forEach(u => { ai({ reply: "x", need_staff: true, summary: "質問" }); handle(u, "年末も対応してますか？"); assert.strictEqual(st(u), "担当者待ち"); });
    handle(A, "ありがとうございました！");
    assert.strictEqual(st(A), "担当者対応済", "お礼が来たのに、担当者待ちのまま");
    const n = aiCalls(env).length;
    ai({ reply: "はい、承ります。", summary: "再開" });
    handle(A, "別の質問です");
    assert.strictEqual(aiCalls(env).length, n + 1, "対応済に戻ったのに、ボットが再開しない");
    // B：3時間以上なにも来ていない → 自動で戻す。C：まだ1時間 → そのまま
    const sh = env.sheets["LINE記録"], jst = (ms) => new Date(Date.now() - ms + 9 * 3600000).toISOString().slice(0, 16).replace(/-/g, "/").replace("T", " ");
    sh.getRange(env.run("findLineRow")(sh, B), 1).setValue(jst(3.1 * 3600000));
    sh.getRange(env.run("findLineRow")(sh, C), 1).setValue(jst(1 * 3600000));
    const p = lineCalls(env, "push").length;
    env.run("sendDueStaffNotices")();
    assert.strictEqual(st(B), "担当者対応済", "3時間たっても担当者待ちのまま");
    assert.strictEqual(st(C), "担当者待ち", "まだ1時間なのに戻した");
    assert.ok(!env.docStore["staffdue_" + B], "戻したのに、自動の連絡が残っている");
    assert.strictEqual(lineCalls(env, "push").length, p, "戻すときに、お客さんに何か送った");
    env.run("adminResolveInquiry")("adminpw", C);
  });
  test("担当者待ちのお客さんの「ありがとうございました」では、15分後の「担当者から連絡します」を送らない", () => {
    const U = "U" + "9".repeat(32);
    ai({ reply: "x", need_staff: true, summary: "質問" });
    handle(U, "土曜の夜も対応してますか？");
    assert.ok(env.docStore["staffdue_" + U], "15分後の予約がない");
    // あなたがLINEのアプリで答えた（システムからは見えない）→ お客さんがお礼
    const r0 = lineCalls(env, "reply").length, d = discordCalls(env).length;
    handle(U, "ありがとうございました！");
    assert.strictEqual(lineCalls(env, "reply").length, r0, "お礼に返事をした");
    assert.ok(!env.docStore["staffdue_" + U], "お礼のあとも、自動の連絡が残っている");
    assert.strictEqual(discordCalls(env).length, d, "お礼だけでDiscordに知らせた");
    const p = lineCalls(env, "push").length;
    env.run("sendDueStaffNotices")();
    assert.strictEqual(lineCalls(env, "push").length, p, "「担当者から連絡します」を送った");
  });
  test("担当者待ちの間は、ボットがAIで返事をせず、担当者に知らせる／対応済にすると再開する", () => {
    const n = aiCalls(env).length, d = discordCalls(env).length;
    const r0 = lineCalls(env, "reply").length;
    handle("U7", "いつ連絡もらえますか"); // U7 は上のテストで「担当者待ち」になったばかり
    assert.strictEqual(aiCalls(env).length, n, "担当者待ちなのにAIを呼んだ");
    assert.strictEqual(lineCalls(env, "reply").length, r0, "担当者待ちになってすぐなのに「確認中」を送った（チャット中に割り込む）");
    assert.ok(discordCalls(env).length > d, "担当者に知らせていない");
    assert.ok(discordCalls(env).pop().body.content.indexOf("いつ連絡もらえますか") >= 0);
    // 自動のお知らせはもう送った → そのあと何を送ってきても、返事も自動の連絡もしない（あなたがLINEのアプリで話していても割り込まない）
    delete env.docStore["staffdue_U7"];
    for (const t of ["まだですか", "おーい", "あのー"]) handle("U7", t);
    const r1 = lineCalls(env, "reply").length;
    assert.strictEqual(r1, r0, "担当者待ちなのに、すぐ返事をした");
    assert.ok(!env.docStore["staffdue_U7"], "2回目の自動の連絡を予約した");
    handle("U7", "料金"); // 決まった返事は、担当者待ちでも返る
    assert.ok(lastReply().indexOf("price.jpg") >= 0);

    const inq = env.run("adminInquiries")("adminpw");
    assert.ok(inq.ok && inq.list.some(q => q.uid === "U7" && q.summary === "返金希望"), JSON.stringify(inq));
    assert.strictEqual(env.run("adminInquiries")("bad").ok, false);
    assert.strictEqual(env.run("adminResolveInquiry")("bad", "U7").ok, false);
    const p = lineCalls(env, "push").length;
    assert.strictEqual(env.run("adminSendLineInquiry")("adminpw", "U7", "確認しました、返金します").ok, true);
    assert.strictEqual(lineCalls(env, "push")[p].body.to, "U7");
    const r2 = lineCalls(env, "reply").length;
    handle("U7", "えっと");
    assert.strictEqual(lineCalls(env, "reply").length, r2, "管理ページから返信した直後なのに「確認中」を送った");
    assert.strictEqual(env.run("adminResolveInquiry")("adminpw", "U7").ok, true);
    assert.ok(!env.run("adminInquiries")("adminpw").list.some(q => q.uid === "U7"));

    ai({ reply: "はい、承ります。", summary: "再開" });
    handle("U7", "別の質問です");
    assert.strictEqual(aiCalls(env).length, n + 1, "対応済にしたのにAIが再開しない");
    assert.ok(lastReply().indexOf("承ります") >= 0);
  });
  test("AIの使いすぎを止める（1人1時間30回まで）", () => {
    const n = aiCalls(env).length;
    for (let i = 0; i < 30; i++) { ai({}); handle("U2", "質問" + i); }
    assert.strictEqual(aiCalls(env).length, n + 30);
    handle("U2", "質問31");
    assert.strictEqual(aiCalls(env).length, n + 30, "上限を超えてもAIを呼んだ");
    assert.ok(lastReply().indexOf("混み合って") >= 0, lastReply());
    handle("U2", "料金"); // 決まった返事は使える
    assert.ok(lastReply().indexOf("price.jpg") >= 0);
  });
  test("Discordの通知に、お客さんの文章の@が入っても、全員宛メンションにならない", () => {
    env.aiQueue.push({ error: 500 });
    handle("U4", "@everyone 助けて");
    const last = discordCalls(env).filter(c => c.body && c.body.content).pop();
    assert.ok(last.body.content.indexOf("@everyone") < 0);
  });
}

// ---------------- 4a. ボタン1つで個人情報を消す ----------------
{
  const env = makeEnv(BASE_PROPS);
  env.run("setup")();
  const sheet = () => env.sheets["受付"];
  const order = (contact) => env.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact, note: "", image: IMG });
  const rowOf = (o) => env.run("findOrderRow")(sheet(), o.receiptNo);
  test("完了した注文の、メアド・パスワードと支払いの写真だけを消す（売上の記録は残る）", () => {
    const done1 = order("same@x.com:pass1"), done2 = order("other@x.com:pass2"), working = order("busy@x.com:pass3");
    env.run("adminSetStatus")("adminpw", done1.receiptNo, "完了");
    env.run("adminSetStatus")("adminpw", done2.receiptNo, "完了");
    env.run("adminSetStatus")("adminpw", working.receiptNo, "代行中");
    assert.strictEqual(env.run("adminErasePrivate")("bad").ok, false, "パスワードが必要");
    const r = env.run("adminErasePrivate")("adminpw");
    assert.strictEqual(r.count, 2);
    const row = sheet().getRange(rowOf(done1), 1, 1, 10).getValues()[0];
    assert.ok(String(row[6]).indexOf("（削除済み）") === 0, "連絡先が消えていない: " + row[6]);
    assert.ok(JSON.stringify(sheet().data).indexOf("pass1") < 0 && JSON.stringify(sheet().data).indexOf("same@x.com") < 0, "メアド・パスワードが残っている");
    assert.strictEqual(row[8], "（削除済み）");
    assert.strictEqual(env.trashed.length, 2, "写真がゴミ箱に入っていない");
    assert.strictEqual(row[1], done1.receiptNo); assert.strictEqual(row[5], 300); assert.strictEqual(row[3], "BAN保証");
    assert.strictEqual(String(sheet().getRange(rowOf(working), 7).getValue()), "busy@x.com:pass3", "代行中の注文まで消した");
    assert.strictEqual(env.run("adminErasePrivate")("adminpw").count, 0, "2回目は何も消さない");
  });
  test("すべて削除：パスワードと確認の文字が必要／進行中の注文があると消せない", () => {
    assert.strictEqual(env.run("adminWipeAll")("bad", "すべて削除").ok, false);
    assert.strictEqual(env.run("adminWipeAll")("adminpw", "すべて").ok, false, "確認の文字が違うのに消した");
    const r = env.run("adminWipeAll")("adminpw", "すべて削除");
    assert.strictEqual(r.ok, false); assert.ok(r.reason.indexOf("進行中") >= 0, r.reason);
    assert.ok(JSON.stringify(sheet().data).indexOf("busy@x.com") >= 0, "断ったのに消した");
  });
  test("消したあとも、同じゲームアカウントの再注文はリピートとして数えられる", () => {
    const again = order("same@x.com:newpass");
    // フォームの受付日時は日本時間の文字で入るので、テスト環境（日本時間ではない）とずれないよう少し先の時刻で数える
    const s = env.run("weeklyStats")(new Date(Date.now() + 10 * 3600000));
    assert.strictEqual(s.repeatCustomers, 1, JSON.stringify(s));
    assert.strictEqual(s.newCustomers, 3);
  });
}

{
  test("すべて削除：注文・LINE記録・口コミ・AI朝礼などを消して、Discordの依頼も消し、必ず知らせる", () => {
    const env = makeEnv(BASE_PROPS);
    env.run("setup")();
    const o = env.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact: "w@x.com:pw", note: "", image: IMG });
    env.run("BOT_STATE").replied = false; env.run("handleTextMessage")("UW", "rt", o.lineText);
    env.run("upsertLineRecord")("UW", "花子", { summary: "注文", status: "担当者待ち" });
    env.sheets["口コミ"].appendRow([new Date(), "花子", "よかった", "OK", "UW"]);
    env.run("notifyStaff")("花子", [], "質問", "テスト");
    env.docStore["review_UW"] = String(Date.now());
    env.run("adminSetStatus")("adminpw", o.receiptNo, "完了");
    const del = discordCalls(env).filter(c => c.method === "delete").length;
    const wrong = env.run("adminWipeAll")("adminpw", "全て削除");
    assert.strictEqual(wrong.ok, false, "確認の文字が違うのに消した");
    assert.ok(env.sheets["受付"].getLastRow() >= 2, "確認の文字が違うのに消えている");
    const r = env.run("adminWipeAll")("adminpw", " すべて削除 ");
    assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(r.orders, 1);
    ["受付", "LINE記録", "口コミ", "担当者行きログ"].forEach(n => {
      const sh = env.sheets[n];
      assert.strictEqual(sh.getLastRow(), 1, n + " が消えていない");
      assert.ok(String(sh.getRange(1, 1).getValue()), n + " の見出しまで消えた");
    });
    assert.strictEqual(Object.keys(env.docStore).length, 0);
    assert.ok(discordCalls(env).some(c => c.body && c.body.content && c.body.content.indexOf("すべての記録を削除しました") >= 0), "知らせがない");
    assert.ok(discordCalls(env).filter(c => c.method === "delete").length >= del, "Discordの依頼メッセージを消していない");
  });
}

{
  test("売上だけリセット：注文の履歴は残したまま、売上の数字を0から数え直す／元に戻せる", () => {
    const env = makeEnv(BASE_PROPS);
    env.run("setup")();
    const sub = (c) => env.run("submitOrder")({ selected: ["プレミアムBOX完売"], requester: "花子", amount: 1500, contact: c, note: "", image: IMG });
    sub("s1@x.com:p"); sub("s2@x.com:p");
    const stats = () => env.run("adminStats")("adminpw");
    assert.strictEqual(stats().monthSum, 3000);
    assert.strictEqual(env.run("adminResetSales")("bad").ok, false, "パスワードが必要");
    const r = env.run("adminResetSales")("adminpw");
    assert.ok(r.ok && /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(r.from), JSON.stringify(r));
    env.docStore["SALES_FROM"] = "9999/12/31 00:00:00"; // テストでは「リセットした時刻」を先にずらして確かめる
    assert.strictEqual(stats().monthSum, 0, "リセットしたのに売上が残っている");
    assert.strictEqual(stats().todaySum, 0);
    assert.strictEqual(env.sheets["受付"].getLastRow(), 3, "注文の履歴まで消えた");
    assert.strictEqual(env.run("weeklyStats")(new Date(Date.now() + 10 * 3600000)).revenue, 0, "AI朝礼の売上がリセットされていない");
    assert.strictEqual(env.run("weeklyStats")(new Date(Date.now() + 10 * 3600000)).orders, 2, "注文の件数まで消えた");
    env.docStore["SALES_FROM"] = "2000/01/01 00:00:00";
    assert.strictEqual(stats().monthSum, 3000, "リセットより後の注文は数える");
    assert.strictEqual(env.run("adminResetSales")("adminpw", true).ok, true);
    assert.ok(!("SALES_FROM" in env.docStore));
    assert.strictEqual(stats().salesFrom, "");
    assert.ok(discordCalls(env).some(c => c.body && c.body.content && c.body.content.indexOf("売上をリセットしました") >= 0), "知らせがない");
  });
}

// ---------------- 4b. いたずら・嫌がらせ対策 ----------------
{
  const env = makeEnv(BASE_PROPS);
  env.run("setup")();
  const submit = (extra) => env.run("submitOrder")(Object.assign({ selected: ["BAN保証"], requester: "太郎", amount: 300, contact: "x@y.com:pw" + Math.random(), note: "", image: IMG }, extra || {}));
  const handle = (uid, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(uid, "rt", text); };
  const lastReply = () => { const c = lineCalls(env, "reply"); return c.length ? msgText(c[c.length - 1].body.messages) : ""; };

  test("フォーム：長すぎる入力・大きすぎる写真・ありえない金額は受け付けない", () => {
    assert.strictEqual(submit({ requester: "あ".repeat(51) }).ok, false);
    assert.strictEqual(submit({ contact: "a".repeat(301) }).ok, false);
    assert.strictEqual(submit({ note: "あ".repeat(501) }).ok, false);
    assert.strictEqual(submit({ amount: 1000000 }).ok, false);
    assert.strictEqual(submit({ image: { dataUrl: "data:image/png;base64," + "A".repeat(7000001) } }).ok, false);
  });
  test("フォーム：金額が商品の合計より少ないと、Discordで目立たせる", () => {
    const o = submit({ selected: ["プレミアムBOX完売"], amount: 100 });
    assert.strictEqual(o.ok, true);
    const d = discordCalls(env).filter(c => c.body && c.body.embeds).pop();
    assert.ok(JSON.stringify(d.body).indexOf("合計（¥1,500）より少ない") >= 0, JSON.stringify(d.body));
    const o2 = submit({ selected: ["ツムレベルMAX 1体"], amount: 900, note: "3体" });
    const d2 = discordCalls(env).filter(c => c.body && c.body.embeds).pop();
    assert.ok(JSON.stringify(d2.body).indexOf("より少ない") < 0, "多いのは正しい（複数体）");
  });
  test("フォーム：10分に20件を超える注文は、一時的に止めて管理者に知らせる", () => {
    for (let i = 0; i < 25; i++) submit();
    const r = submit();
    assert.strictEqual(r.ok, false);
    assert.ok(r.message.indexOf("集中") >= 0);
    assert.strictEqual(discordCalls(env).filter(c => c.body && c.body.content && c.body.content.indexOf("注文が20件を超えた") >= 0).length, 1, "知らせは1回だけ");
  });
  test("管理ページ：パスワードの総当たりは、20回でロックして知らせる（ロック中は正しくても入れない）", () => {
    assert.strictEqual(env.run("adminList")("adminpw").ok, true);
    for (let i = 0; i < 20; i++) env.run("adminList")("guess" + i);
    assert.strictEqual(env.run("adminList")("adminpw").ok, false, "ロックされていない");
    assert.ok(discordCalls(env).some(c => c.body && c.body.content && c.body.content.indexOf("管理ページのパスワード間違い") >= 0));
    assert.strictEqual(env.run("workerList")("workerpw").ok, true, "代行者ページは別にロックされる");
    delete env.cacheStore["lock_ADMIN_KEY"];
    assert.strictEqual(env.run("adminList")("adminpw").ok, true, "ロックが解けたら入れる");
  });
  test("LINE：受付番号・コードの間違いが5回続いたら、1時間受け付けない（総当たり対策）", () => {
    delete env.cacheStore["orders_10m"]; // 上のテストで止まった受付を元に戻す
    const o = submit({ contact: "link@test.com:pw" });
    assert.strictEqual(o.ok, true);
    for (let i = 0; i < 5; i++) handle("Ubad", "受付番号 " + o.receiptNo + " コード 00000" + i);
    handle("Ubad", o.lineText);
    assert.ok(lastReply().indexOf("止めています") >= 0, lastReply());
    const row = env.run("findOrderRow")(env.sheets["受付"], o.receiptNo);
    assert.strictEqual(String(env.sheets["受付"].getRange(row, 14).getValue()), "", "ロック中なのに結びついた");
    handle("Ugood", o.lineText);
    assert.ok(lastReply().indexOf("受付を確認しました") >= 0, "ほかの人には影響しない");
  });
  test("担当者待ちの人が連投しても、Discordへの連絡は10分に1回まで", () => {
    env.run("upsertLineRecord")("Uspam", "", { status: "担当者待ち" });
    const n = discordCalls(env).length;
    for (let i = 0; i < 10; i++) handle("Uspam", "早くしろ" + i);
    assert.strictEqual(discordCalls(env).length, n + 1);
  });
  test("画像の連投も、Discordへの連絡は10分に1回まで", () => {
    const post = (id) => env.run("doPost")({ parameter: { key: "secretkey" }, postData: { contents: JSON.stringify({ events: [{ type: "message", replyToken: "r", webhookEventId: id, source: { type: "user", userId: "Uimg" }, message: { type: "image", id } }] }) } });
    const n = discordCalls(env).length;
    for (let i = 0; i < 5; i++) post("img" + i);
    assert.strictEqual(discordCalls(env).length, n + 1);
  });
  test("「無視する」にした人には、ボットが一切反応しない（AIも通知も使わない）", () => {
    env.run("upsertLineRecord")("Utroll", "", { status: "担当者待ち" });
    assert.strictEqual(env.run("adminIgnoreInquiry")("bad", "Utroll").ok, false);
    assert.strictEqual(env.run("adminIgnoreInquiry")("adminpw", "Utroll").ok, true);
    const r = lineCalls(env, "reply").length, d = discordCalls(env).length, a = aiCalls(env).length;
    handle("Utroll", "料金"); handle("Utroll", "ばか");
    env.run("doPost")({ parameter: { key: "secretkey" }, postData: { contents: JSON.stringify({ events: [{ type: "message", replyToken: "r", webhookEventId: "tr1", source: { type: "user", userId: "Utroll" }, message: { type: "image", id: "tr1" } }] }) } });
    assert.strictEqual(lineCalls(env, "reply").length, r);
    assert.strictEqual(discordCalls(env).length, d);
    assert.strictEqual(aiCalls(env).length, a);
    assert.ok(!env.run("adminInquiries")("adminpw").list.some(q => q.uid === "Utroll"), "担当者待ちの一覧から消える");
  });
}

// ---------------- 5. LINEからの入口 ----------------
{
  const mk = (extra) => makeEnv(Object.assign({}, BASE_PROPS, extra || {}));
  const post = (env, key, events) => env.run("doPost")({ parameter: key === null ? {} : { key }, postData: { contents: JSON.stringify({ events }) } });
  const msg = (uid, text, id) => ({ type: "message", replyToken: "rt", webhookEventId: id, source: { type: "user", userId: uid }, message: { type: "text", id, text } });

  test("合言葉（?key=）が違うと、何も処理しない", () => {
    const env = mk(); env.run("setup")();
    post(env, "wrong", [msg("U1", "料金", "e1")]); post(env, null, [msg("U1", "料金", "e2")]);
    assert.strictEqual(lineCalls(env, "reply").length, 0);
  });
  test("合言葉が合えば返信する／LINEの「検証」（空の通知）も通る／同じ通知は2回処理しない", () => {
    const env = mk(); env.run("setup")();
    assert.strictEqual(post(env, "secretkey", []).text, "OK");
    post(env, "secretkey", [msg("U1", "料金", "e3")]);
    post(env, "secretkey", [msg("U1", "料金", "e3")]);
    assert.strictEqual(lineCalls(env, "reply").length, 1);
    assert.ok(msgText(lineCalls(env, "reply")[0].body.messages).indexOf("price.jpg") >= 0);
    assert.strictEqual(lineCalls(env, "reply")[0].headers.Authorization, "Bearer TOKEN");
  });
  test("テストモード：自分以外には返事しない／「ID確認」でIDを教える", () => {
    const env = mk({ TEST_MODE: "on", TEST_USER_ID: "Umine" }); env.run("setup")();
    post(env, "secretkey", [msg("Uother", "料金", "e4")]);
    assert.strictEqual(lineCalls(env, "reply").length, 0);
    post(env, "secretkey", [msg("Uother", "ID確認", "e5")]);
    assert.ok(lineCalls(env, "reply")[0].body.messages[0].text.indexOf("Uother") >= 0);
    post(env, "secretkey", [msg("Umine", "料金", "e6")]);
    assert.strictEqual(lineCalls(env, "reply").length, 2);
  });
  test("テストモードは「ON」「オン」「 on 」など、書き方の違いがあっても効く", () => {
    ["ON", "オン", " on ", "ｏｎ"].forEach(v => {
      const env = mk({ TEST_MODE: v, TEST_USER_ID: " Umine " }); env.run("setup")();
      post(env, "secretkey", [msg("Uother", "はい", "x" + v)]);
      assert.strictEqual(lineCalls(env, "reply").length, 0, "他人に返事した: " + JSON.stringify(v));
      post(env, "secretkey", [msg("Umine", "料金", "y" + v)]);
      assert.strictEqual(lineCalls(env, "reply").length, 1, "自分に返事しない: " + JSON.stringify(v));
      env.run("checkSecrets")();
      assert.ok(env.logs.join("\n").indexOf("【テストモード】") >= 0);
    });
    const env = mk(); env.run("checkSecrets")();
    assert.ok(env.logs.join("\n").indexOf("【本番モード】") >= 0);
  });
  test("本番モードでは「ID確認」は特別扱いしない", () => {
    const env = mk(); env.run("setup")();
    env.aiQueue.push({ text: JSON.stringify({ reply: "はい", need_staff: false, closing: false, summary: "x" }) });
    post(env, "secretkey", [msg("U1", "ID確認", "e7")]);
    assert.ok(lineCalls(env, "reply")[0].body.messages[0].text.indexOf("あなたのID") < 0);
  });
  test("スタンプは無視／画像は担当者に知らせる", () => {
    const env = mk(); env.run("setup")();
    post(env, "secretkey", [{ type: "message", replyToken: "r", webhookEventId: "s1", source: { type: "user", userId: "U1" }, message: { type: "sticker", id: "s1" } }]);
    assert.strictEqual(lineCalls(env, "reply").length, 0);
    post(env, "secretkey", [{ type: "message", replyToken: "r", webhookEventId: "i1", source: { type: "user", userId: "U1" }, message: { type: "image", id: "i1" } }]);
    assert.strictEqual(lineCalls(env, "reply").length, 1);
    assert.ok(discordCalls(env).length >= 1);
  });
  test("グループなど、1対1以外のトークは無視する", () => {
    const env = mk(); env.run("setup")();
    post(env, "secretkey", [{ type: "message", replyToken: "r", webhookEventId: "g1", source: { type: "group", userId: "U1", groupId: "G" }, message: { type: "text", id: "g1", text: "料金" } }]);
    assert.strictEqual(lineCalls(env, "reply").length, 0);
  });
  test("APP_URL を設定すると、リンクにそのURLを使う", () => {
    const env = mk({ APP_URL: "https://script.google.com/macros/s/REAL/exec" });
    assert.strictEqual(env.run("appUrl")(), "https://script.google.com/macros/s/REAL/exec");
    assert.strictEqual(mk().run("appUrl")(), "https://script.google.com/macros/s/TEST/exec");
  });
  test("鍵の前後に空白や改行が入っていても、正しく使える", () => {
    const env = makeEnv(Object.assign({}, BASE_PROPS, { CLAUDE_API_KEY: "  KEY\n", LINE_TOKEN: "TOKEN \n" }));
    env.run("setup")();
    env.aiQueue.push({ text: JSON.stringify({ reply: "はい", need_staff: false, closing: false, summary: "x" }) });
    env.run("BOT_STATE").replied = false; env.run("handleTextMessage")("U1", "rt", "こんにちは");
    assert.strictEqual(aiCalls(env)[0].headers["x-api-key"], "KEY");
    assert.strictEqual(lineCalls(env, "reply")[0].headers.Authorization, "Bearer TOKEN");
  });
  test("FixedReplies.gs が読み込めなくても、ボットは止まらず、管理者に1回だけ知らせる", () => {
    const env = makeEnv(BASE_PROPS, { skip: ["FixedReplies.gs"] }); env.run("setup")(); // FixedReplies.gs を貼り忘れた状態
    assert.strictEqual(env.run("typeof FIXED_REPLIES"), "undefined");
    env.aiQueue.push({ text: JSON.stringify({ reply: "料金は200円からです", need_staff: false, closing: false, summary: "料金" }) });
    env.aiQueue.push({ text: JSON.stringify({ reply: "はい", need_staff: false, closing: false, summary: "x" }) });
    post(env, "secretkey", [msg("U1", "料金", "fr1")]);
    post(env, "secretkey", [msg("U1", "流れ", "fr2")]);
    const replies = lineCalls(env, "reply").map(c => c.body.messages[0].text);
    assert.strictEqual(replies[0], "料金は200円からです", "止まってしまった: " + replies[0]);
    const warns = discordCalls(env).filter(c => c.body && c.body.content && c.body.content.indexOf("FixedReplies.gs が読み込めていません") >= 0);
    assert.strictEqual(warns.length, 1, "知らせが1回ではない");
    assert.ok(!discordCalls(env).some(c => c.body && c.body.content && c.body.content.indexOf("エラーが起きました") >= 0), "エラーになっている");
  });
  test("checkSecrets：足りない設定を教える（中身は表示しない）", () => {
    const env = makeEnv({ LINE_TOKEN: "SECRETVALUE" });
    env.run("checkSecrets")();
    const log = env.logs.join("\n");
    assert.ok(log.indexOf("未設定 CLAUDE_API_KEY") >= 0 && log.indexOf("OK    LINE_TOKEN") >= 0);
    assert.ok(log.indexOf("未設定 LINE_BASIC_ID") >= 0, "LINE_BASIC_ID がないとボタンが出ないので必須");
    assert.ok(log.indexOf("SECRETVALUE") < 0);
  });
}

// ---------------- 5b. AI店長の週1朝礼 ----------------
{
  const DAY = 86400000;
  const mkEnv = () => { const env = makeEnv(BASE_PROPS); env.run("setup")(); return env; };
  // 受付シートに、日時を指定して注文の行を入れる
  const addRow = (env, o) => env.sheets["受付"].appendRow([o.t, "T-" + Math.random(), "客", o.menu, 1, o.amount, o.contact, "", "", o.status,
    "", "tok", "", o.line || "", "", o.delivered || ""]);
  const seed = (env) => {
    const now = Date.now();
    addRow(env, { t: new Date(now - 10 * DAY), menu: "BAN保証", amount: 300, contact: "a@x.com:pw", status: "完了", line: "U1" });
    addRow(env, { t: new Date(now - 3 * DAY), menu: "プレイヤーレベルMAX", amount: 200, contact: "c@x.com:pw", status: "代行中", line: "U1" });
    addRow(env, { t: new Date(now - 2 * DAY), menu: "コイン指定（5万〜2億）, BAN保証", amount: 500, contact: "A@x.com:pw2", status: "完了",
      delivered: new Date(now - 2 * DAY + 3 * 3600000) });
    addRow(env, { t: new Date(now - 1 * DAY), menu: "コイン指定（5万〜2億）", amount: 300, contact: "b@x.com:pw", status: "納品済", line: "U2",
      delivered: new Date(now - 1 * DAY + 5 * 3600000) });
  };

  test("setup で、毎週月曜の朝礼が予約される", () => {
    const env = mkEnv();
    assert.ok(env.triggers.indexOf("weeklyMeeting") >= 0, JSON.stringify(env.triggers));
    assert.ok(env.sheets["担当者行きログ"] && env.sheets["AI店長メモ"]);
  });
  test("分析の数字は、プログラムが正確に数える（AIは使わない）", () => {
    const env = mkEnv(); seed(env);
    const s = env.run("weeklyStats")(new Date());
    assert.strictEqual(s.orders, 3); assert.strictEqual(s.revenue, 1000);
    assert.strictEqual(s.prevOrders, 1); assert.strictEqual(s.prevRevenue, 300);
    assert.strictEqual(s.repeatCustomers, 2, "同じゲームアカウント（大文字小文字ちがい）・同じLINEはリピート");
    assert.strictEqual(s.newCustomers, 1); assert.strictEqual(s.repeatRate, 67);
    assert.strictEqual(s.avgWaitHours, 4);
    assert.strictEqual(s.topItems[0].name, "コイン指定（5万〜2億）"); assert.strictEqual(s.topItems[0].count, 2);
    assert.strictEqual(s.pendingNow, 1);
    assert.strictEqual(aiCalls(env).length, 0);
  });
  test("担当者行きは記録される（IDやパスワードらしきものは記録しない）", () => {
    const env = mkEnv();
    env.run("notifyStaff")("花子", [], "返金してほしいです", "テスト");
    env.run("notifyStaff")("太郎", [], "パスワードは Secret123x です", "テスト");
    const log = JSON.stringify(env.sheets["担当者行きログ"].data);
    assert.ok(log.indexOf("返金してほしいです") >= 0);
    assert.ok(log.indexOf("Secret123x") < 0, "パスワードが記録された");
  });
  test("朝礼：4人のAIスタッフが報告を作り、Discordには店長の1通だけ届く（くわしい報告はシートに残る）", () => {
    const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_MANAGER: "https://discord.test/mgr" })); env.run("setup")(); seed(env);
    env.run("notifyStaff")("花子", [], "PayPay以外で払えますか", "マニュアルにない内容");
    env.sheets["AI店長メモ"].getRange(2, 2).setValue("11/10 新ツム追加");
    ["✅ 注文が増えた", "❓ よくある質問：支払い方法", "🐦 Xの投稿案", "📝 今週やること\n1. 支払い方法を足す"].forEach(t => env.aiQueue.push({ text: t }));
    const d = discordCalls(env).length;
    env.run("weeklyMeeting")();
    const calls = aiCalls(env);
    assert.strictEqual(calls.length, 4);
    calls.forEach(c => { assert.strictEqual(c.body.max_tokens, 6000); assert.ok(c.body.system[0].text.indexOf("【マニュアル】") >= 0); });
    assert.ok(calls[1].body.messages[0].content.indexOf("PayPay以外で払えますか") >= 0, "改善係に担当者行きの質問が渡っていない");
    assert.ok(calls[2].body.messages[0].content.indexOf("11/10 新ツム追加") >= 0, "広報係にメモが渡っていない");
    assert.ok(calls[3].body.messages[0].content.indexOf("🐦 Xの投稿案") >= 0, "店長にスタッフの報告が渡っていない");
    const msgs = discordCalls(env).slice(d);
    assert.strictEqual(msgs.length, 1, "店長以外の報告もDiscordに送った");
    assert.strictEqual(msgs[0].url, "https://discord.test/mgr");
    const m = msgs[0].body.content;
    assert.ok(m.indexOf("今週の朝礼") >= 0 && m.indexOf("注文：3件") >= 0 && m.indexOf("今週やること") >= 0 && m.indexOf("来た場所ごとの成績") >= 0 && m.indexOf("AI朝礼") >= 0, m);
    const sheet = JSON.stringify(env.sheets["AI朝礼"].data);
    assert.ok(sheet.indexOf("今週の朝礼") >= 0 && sheet.indexOf("Xの投稿案") >= 0 && sheet.indexOf("支払い方法") >= 0, "くわしい報告がシートに残っていない");
  });
  test("朝礼：店長のチャンネルがなければ通常チャンネルへ／長い報告は分けて送る", () => {
    const env = mkEnv(); seed(env);
    env.run("notifyStaff")("花子", [], "質問です", "テスト");
    ["分析", "改善", "広報", ("やること\n").repeat(400)].forEach(t => env.aiQueue.push({ text: t }));
    const d = discordCalls(env).length;
    env.run("weeklyMeeting")();
    const msgs = discordCalls(env).slice(d).map(c => c.body.content);
    assert.ok(msgs.length >= 2, "長い報告が分かれていない");
    msgs.forEach(c => assert.ok(c.length <= 1900));
    assert.strictEqual(msgs.join("\n").split("やること").length - 1, 400, "分けたときに文章が欠けた");
  });
  test("朝礼：担当者行きがなければ、改善係はAIを使わない／AIが失敗しても数字は届く", () => {
    const env = mkEnv(); seed(env);
    env.aiQueue.push({ error: 500 }); env.aiQueue.push({ error: 500 }); env.aiQueue.push({ error: 500 });
    const d = discordCalls(env).length;
    env.run("weeklyMeeting")();
    assert.strictEqual(aiCalls(env).length, 3, "改善係がAIを呼んだ");
    const msgs = discordCalls(env).slice(d).map(c => c.body.content);
    assert.ok(msgs[0].indexOf("注文：3件") >= 0 && msgs[0].indexOf("AIが作れませんでした") >= 0, msgs[0]);
    assert.ok(JSON.stringify(env.sheets["AI朝礼"].data).indexOf("担当者行きになった質問はありませんでした") >= 0);
  });
}

// ---------------- 5c. 広報係：ツムツムの予定をネットで調べる ----------------
{
  const iso = (d) => { const j = new Date(d.getTime() + 9 * 3600000); return j.getUTCFullYear() + "-" + String(j.getUTCMonth() + 1).padStart(2, "0") + "-" + String(j.getUTCDate()).padStart(2, "0"); };
  const day = (n) => iso(new Date(Date.now() + n * 86400000));
  const mk = (extra) => { const env = makeEnv(Object.assign({}, BASE_PROPS, extra || {})); env.run("setup")(); return env; };
  const answer = (items) => ({ raw: { stop_reason: "end_turn", content: [
    { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "ツムツム 新ツム" } },
    { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://official.example/news", title: "お知らせ" }] },
    { type: "text", text: JSON.stringify(items), citations: [{ type: "web_search_result_location", url: "https://official.example/news" }] }
  ] } });

  test("setup で、毎月1日と15日の調査が予約される", () => {
    const env = mk();
    assert.strictEqual(env.triggers.filter(t => t === "monthlyTsumSchedule").length, 2);
  });
  test("予定を調べて、シートとDiscord（AI店長）に入れる／出典のないものは捨てる", () => {
    const env = mk({ DISCORD_MANAGER: "https://discord.test/pro" });
    env.aiQueue.push(answer([
      { start: day(3), end: day(20), title: "新ツム登場", detail: "〇〇ツム", source: "https://official.example/news" },
      { start: day(1), end: "", title: "セレクトBOX更新", detail: "", source: "https://site.example/a" },
      { start: day(5), end: "", title: "うわさ", detail: "出典なし", source: "" }
    ]));
    const items = env.run("monthlyTsumSchedule")();
    assert.strictEqual(items.length, 2, "出典のないものを残した");
    assert.strictEqual(items[0].title, "セレクトBOX更新", "日付の順になっていない");
    const req = aiCalls(env).pop().body;
    assert.strictEqual(req.tools[0].type, "web_search_20260209"); assert.strictEqual(req.tools[0].max_uses, 8);
    assert.strictEqual(req.tools[0].user_location.country, "JP");
    const rows = env.sheets["ツムツム予定"].getRange(2, 1, 2, 6).getValues();
    assert.strictEqual(rows[1][2], "新ツム登場"); assert.strictEqual(rows[1][4], "https://official.example/news");
    const msg = discordCalls(env).filter(c => c.url === "https://discord.test/pro").pop().body.content;
    assert.ok(msg.indexOf("新ツム登場") >= 0 && msg.indexOf("公式の告知で確認") >= 0, msg);
  });
  test("調べものが長くて一時停止したら、続きから再開する", () => {
    const env = mk();
    env.aiQueue.push({ raw: { stop_reason: "pause_turn", content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }] } });
    env.aiQueue.push(answer([{ start: day(2), end: "", title: "イベント開始", detail: "", source: "https://official.example/e" }]));
    const items = env.run("monthlyTsumSchedule")();
    const calls = aiCalls(env);
    assert.strictEqual(calls.length, 2);
    const msgs = calls[1].body.messages;
    assert.strictEqual(msgs[msgs.length - 1].role, "assistant", "一時停止した続きを送り返していない");
    assert.strictEqual(items.length, 1);
  });
  test("まとめられなかったときや、検索が止められているときは、シートを変えずに知らせる", () => {
    const env = mk();
    env.sheets["ツムツム予定"].appendRow([day(1), "", "前の予定", "", "https://x.example", ""]);
    env.aiQueue.push({ raw: { stop_reason: "end_turn", content: [{ type: "text", text: "見つかりませんでした" }] } });
    assert.strictEqual(env.run("monthlyTsumSchedule")(), null);
    env.aiQueue.push({ error: 400, errorBody: '{"error":{"message":"web search is not enabled for this organization"}}' });
    assert.strictEqual(env.run("monthlyTsumSchedule")(), null);
    assert.strictEqual(env.sheets["ツムツム予定"].getRange(2, 3).getValue(), "前の予定");
    const last = discordCalls(env).pop().body.content;
    assert.ok(last.indexOf("ネット検索") >= 0, last);
  });
  test("週1の広報係は、これから2週間の予定を使う（終わった予定・先すぎる予定は使わない）", () => {
    const env = mk();
    const sh = env.sheets["ツムツム予定"];
    [[day(-10), day(-3), "終わったイベント"], [day(-2), day(5), "開催中のガチャ"], [day(4), "", "新ツム登場"], [day(30), "", "先すぎる予定"]]
      .forEach(r => sh.appendRow([r[0].replace(/-/g, "/"), r[1].replace(/-/g, "/"), r[2], "", "https://x.example", ""]));
    const ev = env.run("upcomingTsumEvents")(14).map(x => x.title);
    assert.deepStrictEqual(ev, ["開催中のガチャ", "新ツム登場"]);
    ["分析", "改善なし"].forEach(() => {});
    env.aiQueue.push({ text: "分析" }); env.aiQueue.push({ text: "広報" }); env.aiQueue.push({ text: "店長" });
    env.run("weeklyMeeting")();
    const promo = aiCalls(env).find(c => c.body.messages[0].content.indexOf("これから2週間のツムツムの予定") >= 0);
    assert.ok(promo && promo.body.messages[0].content.indexOf("新ツム登場") >= 0 && promo.body.messages[0].content.indexOf("先すぎる予定") < 0);
  });
}

// ---------------- 5d. 公式LINEの引っ越しのお知らせ ----------------
{
  const uid = (n) => "U" + String(n).padStart(32, "0");
  const mk = (extra) => { const env = makeEnv(Object.assign({}, BASE_PROPS, { NEW_LINE_ID: "newshop" }, extra || {})); env.run("setup")(); return env; };
  const seedUsers = (env, n) => { for (let i = 1; i <= n; i++) env.run("upsertLineRecord")(uid(i), "客" + i, {}); };
  const multis = (env) => env.fetchLog.filter(c => /\/message\/multicast$/.test(c.url));

  test("下見：送る文章・人数・今月あと送れる数を出す（送らない）", () => {
    const env = mk(); seedUsers(env, 3);
    env.run("upsertLineRecord")(uid(99), "荒らし", { status: "無視" });
    env.sheets["受付"].appendRow([new Date(), "T-x", "荒らし", "BAN保証", 1, 300, "", "", "", "完了", "", "", "", uid(99)]); // 「無視」の人が注文もしていた
    env.run("upsertLineRecord")("TEST_USER", "テスト", {});
    env.lineQuota.type = "limited"; env.lineQuota.value = 200; env.lineQuota.used = 50;
    const p = env.run("moveAnnouncePreview")();
    assert.strictEqual(p.users, 3, "無視の人・テストを除いていない");
    assert.strictEqual(p.left, 150);
    assert.ok(env.logs.join("\n").indexOf("https://line.me/R/ti/p/%40newshop") >= 0, "新しいLINEのリンクがない");
    assert.strictEqual(multis(env).length, 0, "下見なのに送った");
  });
  test("古い公式LINEに届いたメッセージには、古いトークンで新しいLINEを案内するだけ（1日1回・注文やAIは動かさない）", () => {
    const env = mk({ WEBHOOK_KEY: "newkey", OLD_WEBHOOK_KEY: "oldkey", OLD_LINE_TOKEN: "OLDTOKEN" });
    const post = (key, id, uid, text) => env.run("doPost")({ parameter: { key }, postData: { contents: JSON.stringify({ events: [
      { type: "message", replyToken: "rt-" + id, webhookEventId: id, source: { type: "user", userId: uid }, message: { type: "text", id, text } }] }) } });
    post("oldkey", "o1", uid(1), "料金");
    post("oldkey", "o2", uid(1), "まだですか");
    post("oldkey", "o3", uid(2), "こんにちは");
    const replies = lineCalls(env, "reply");
    assert.strictEqual(replies.length, 2, "同じ人に2回案内した／案内していない");
    assert.strictEqual(replies[0].headers.Authorization, "Bearer OLDTOKEN", "古いトークンで返していない");
    assert.ok(replies[0].body.messages[0].text.indexOf("%40newshop") >= 0);
    assert.strictEqual(aiCalls(env).length, 0, "古いLINEでAIを動かした");
    post("wrong", "o4", uid(3), "x");
    assert.strictEqual(lineCalls(env, "reply").length, 2, "合言葉が違うのに返した");
    post("newkey", "n1", uid(4), "料金");
    assert.strictEqual(lineCalls(env, "reply").pop().headers.Authorization, "Bearer TOKEN", "新しいLINEは新しいトークンで動く");
  });
  test("古い合言葉を設定していなければ、古いLINEからの通知は今まで通り無視する", () => {
    const env = mk({ WEBHOOK_KEY: "newkey", OLD_LINE_TOKEN: "OLDTOKEN" });
    env.run("doPost")({ parameter: { key: "oldkey" }, postData: { contents: JSON.stringify({ events: [
      { type: "message", replyToken: "r", webhookEventId: "z1", source: { type: "user", userId: uid(1) }, message: { type: "text", id: "z1", text: "x" } }] }) } });
    assert.strictEqual(lineCalls(env, "reply").length, 0);
  });
  test("送る：チャットした人に500人ずつ送り、二度目は送らない", () => {
    const env = mk(); seedUsers(env, 620);
    const r = env.run("moveAnnounceSend")();
    assert.strictEqual(r.ok, true); assert.strictEqual(r.sent, 620);
    const m = multis(env);
    assert.strictEqual(m.length, 2); assert.strictEqual(m[0].body.to.length, 500); assert.strictEqual(m[1].body.to.length, 120);
    assert.ok(m[0].body.messages[0].text.indexOf("%40newshop") >= 0);
    assert.strictEqual(env.run("moveAnnounceSend")().ok, false, "二重に送った");
    assert.strictEqual(multis(env).length, 2);
    env.run("moveAnnounceAllowResend")();
    assert.strictEqual(env.run("moveAnnounceSend")().ok, true, "送り直せない");
  });
  test("送れる数が足りないときは、1通も送らない／NEW_LINE_ID がなければ送らない", () => {
    const env = mk(); seedUsers(env, 10);
    env.lineQuota.type = "limited"; env.lineQuota.value = 200; env.lineQuota.used = 195;
    assert.strictEqual(env.run("moveAnnounceSend")().reason, "quota");
    assert.strictEqual(multis(env).length, 0);
    const e2 = makeEnv(BASE_PROPS); e2.run("setup")();
    assert.strictEqual(e2.run("moveAnnounceSend")().ok, false);
  });
  test("友だち全員に送る（MOVE_TARGET=all）／失敗したら知らせて、送信済みにしない", () => {
    const env = mk({ MOVE_TARGET: "all" });
    assert.strictEqual(env.run("moveAnnounceSend")().ok, true);
    assert.strictEqual(env.fetchLog.filter(c => /\/message\/broadcast$/.test(c.url)).length, 1);
    const e2 = mk({ MOVE_TARGET: "all" }); e2.lineQuota.fail = 429;
    assert.strictEqual(e2.run("moveAnnounceSend")().ok, false);
    assert.ok(!("MOVE_SENT_AT" in e2.docStore), "失敗したのに送信済みにした");
    assert.ok(discordCalls(e2).some(c => c.body && c.body.content && c.body.content.indexOf("送れませんでした") >= 0));
  });

  // --- 新しい値を3つ入れて switchToNewLine を実行するだけで切り替わる ---
  const mkSwitch = (extra) => {
    const props = Object.assign({}, BASE_PROPS, { WEBHOOK_KEY: "oldkey", LINE_TOKEN: "OLDTOKEN", LINE_BASIC_ID: "@oldshop",
      NEW_LINE_ID: "073vyqri", NEW_LINE_TOKEN: "NEWTOKEN", NEW_WEBHOOK_KEY: "newkey" }, extra || {});
    const env = makeEnv(props); env.run("setup")(); env.props = props; return env;
  };
  const postTo = (env, key, id, u, text) => env.run("doPost")({ parameter: { key }, postData: { contents: JSON.stringify({ events: [
    { type: "message", replyToken: "rt-" + id, webhookEventId: id, source: { type: "user", userId: u }, message: { type: "text", id, text } }] }) } });

  test("切り替え：古い値は自動で OLD_ に保存され、新しい値に入れ替わる", () => {
    const env = mkSwitch();
    const r = env.run("switchToNewLine")();
    assert.strictEqual(r.ok, true);
    const p = env.props;
    assert.strictEqual(p.LINE_TOKEN, "NEWTOKEN"); assert.strictEqual(p.WEBHOOK_KEY, "newkey"); assert.strictEqual(p.LINE_BASIC_ID, "@073vyqri");
    assert.strictEqual(p.OLD_LINE_TOKEN, "OLDTOKEN"); assert.strictEqual(p.OLD_WEBHOOK_KEY, "oldkey"); assert.strictEqual(p.OLD_LINE_BASIC_ID, "@oldshop");
    assert.ok(!("NEW_LINE_TOKEN" in p) && !("NEW_WEBHOOK_KEY" in p), "新しいトークンが二重に残っている");
    assert.strictEqual(p.NEW_LINE_ID, "073vyqri", "案内に使う NEW_LINE_ID を消した");
    // 2回目は何もしない（古い値を新しい値で上書きしない）
    assert.strictEqual(env.run("switchToNewLine")().reason, "already");
    assert.strictEqual(p.OLD_LINE_TOKEN, "OLDTOKEN");
    // 新しいLINE → ふつうに動く／古いLINE → 新しいLINEを案内するだけ
    postTo(env, "newkey", "n1", uid(1), "料金");
    assert.strictEqual(lineCalls(env, "reply").pop().headers.Authorization, "Bearer NEWTOKEN");
    postTo(env, "oldkey", "o1", uid(2), "料金");
    const last = lineCalls(env, "reply").pop();
    assert.strictEqual(last.headers.Authorization, "Bearer OLDTOKEN");
    assert.ok(last.body.messages[0].text.indexOf("%40073vyqri") >= 0);
    assert.strictEqual(aiCalls(env).length, 0);
  });
  test("切り替え：足りない値があれば何も変えない／合言葉が今と同じなら止める", () => {
    const env = mkSwitch({ NEW_LINE_TOKEN: "" });
    const r = env.run("switchToNewLine")();
    assert.strictEqual(r.ok, false); assert.deepStrictEqual(Array.from(r.missing), ["NEW_LINE_TOKEN"]);
    assert.strictEqual(env.props.LINE_TOKEN, "OLDTOKEN"); assert.ok(!("OLD_LINE_TOKEN" in env.props));
    const e2 = mkSwitch({ NEW_WEBHOOK_KEY: "oldkey" });
    assert.strictEqual(e2.run("switchToNewLine")().reason, "samekey");
    assert.strictEqual(e2.props.LINE_TOKEN, "OLDTOKEN");
  });
  test("お知らせは、切り替えの前でも後でも古い公式LINEから送る", () => {
    for (const switchFirst of [false, true]) {
      const env = mkSwitch(); seedUsers(env, 3);
      if (switchFirst) env.run("switchToNewLine")();
      assert.strictEqual(env.run("moveAnnounceSend")().ok, true);
      const m = multis(env);
      assert.strictEqual(m.length, 1); assert.strictEqual(m[0].headers.Authorization, "Bearer OLDTOKEN", "新しいLINEから送ってしまった");
      assert.ok(m[0].body.messages[0].text.indexOf("%40073vyqri") >= 0);
      const q = env.fetchLog.filter(c => /\/message\/quota/.test(c.url));
      assert.ok(q.length && q.every(c => c.headers.Authorization === "Bearer OLDTOKEN"), "送れる数を新しいLINEで調べた");
    }
  });
  test("切り替え後も、古いLINEのお客さんへの連絡（納品など）は古いLINEから届く", () => {
    const env = mkSwitch(); env.run("switchToNewLine")();
    env.lineQuota.pushRejectToken = "NEWTOKEN"; // 新しいLINEの友だちではない
    assert.strictEqual(env.run("linePush")(uid(5), "納品しました"), true);
    const pushes = lineCalls(env, "push");
    assert.deepStrictEqual(pushes.map(c => c.headers.Authorization), ["Bearer NEWTOKEN", "Bearer OLDTOKEN"]);
    env.lineQuota.pushRejectToken = "";
    env.run("linePush")(uid(6), "x");
    assert.strictEqual(lineCalls(env, "push").length, 3, "新しいLINEで届いたのに古いLINEからも送った");
  });
  test("元に戻す：switchBackToOldLine で切り替え前に戻り、もう一度切り替えられる", () => {
    const env = mkSwitch(); env.run("switchToNewLine")();
    assert.strictEqual(env.run("switchBackToOldLine")().ok, true);
    const p = env.props;
    assert.strictEqual(p.LINE_TOKEN, "OLDTOKEN"); assert.strictEqual(p.WEBHOOK_KEY, "oldkey"); assert.strictEqual(p.LINE_BASIC_ID, "@oldshop");
    assert.ok(!("OLD_LINE_TOKEN" in p) && !("OLD_WEBHOOK_KEY" in p));
    assert.strictEqual(env.run("switchToNewLine")().ok, true);
    assert.strictEqual(p.LINE_TOKEN, "NEWTOKEN"); assert.strictEqual(p.OLD_LINE_TOKEN, "OLDTOKEN");
  });
}

// ---------------- 5e. リッチメニュー ----------------
{
  const mk = () => { const env = makeEnv(Object.assign({}, BASE_PROPS, { APP_URL: "https://script.test/exec" })); env.run("setup")(); return env; };
  test("リッチメニュー：6つのボタン（注文する＝フォーム、ほか＝決まった言葉）を作って全員に表示する", () => {
    const env = mk();
    const r = env.run("setupRichMenu")();
    assert.strictEqual(r.ok, true);
    const create = env.fetchLog.find(c => /\/v2\/bot\/richmenu$/.test(c.url));
    const a = create.body.areas;
    assert.strictEqual(a.length, 6);
    assert.deepStrictEqual(a[0].action, { type: "uri", label: "注文する", uri: "https://script.test/exec" });
    assert.deepStrictEqual(a.slice(1).map(x => x.action.text || x.action.uri), ["料金", "流れ", "実績", "https://script.test/exec?page=faq", "【このままメッセージどうぞ】"]);
    // ボタンの場所がすき間なく画面を埋める
    let area = 0; a.forEach(x => { area += x.bounds.width * x.bounds.height; assert.ok(x.bounds.x + x.bounds.width <= 2500 && x.bounds.y + x.bounds.height <= 1686); });
    assert.strictEqual(area, 2500 * 1686);
    const fixed = env.run("FIXED_REPLIES");
    a.slice(1).filter(x => x.action.text).forEach(x => assert.ok(fixed[x.action.text] && fixed[x.action.text].indexOf("【未設定】") < 0, "ボタンの言葉に返事がない: " + x.action.text));
    // 「よくある質問」は、ページで見せる。トークで「質問」と送った人には、短い文とリンク
    const out = { setTitle: () => out, addMetaTag: () => out, setXFrameOptionsMode: () => out };
    env.run("HtmlService").createHtmlOutput = (h) => { out.html = h; return out; };
    env.run("HtmlService").XFrameOptionsMode = { ALLOWALL: "ALLOWALL" };
    env.run("doGet")({ parameter: { page: "faq" } });
    assert.ok(out.html.indexOf("<summary>コインは何枚でも同じ値段？</summary>") >= 0 && out.html.indexOf("確認番号（PIN）") >= 0 && (out.html.match(/<details>/g) || []).length >= 15, "よくある質問のページに中身がない");
    const q = env.run("matchFixedReply")("質問");
    assert.ok(q.indexOf("https://script.test/exec?page=faq") >= 0 && q.split("\n").length <= 8, q);
    const up = env.fetchLog.find(c => /api-data\.line\.me\/v2\/bot\/richmenu\/rm-1\/content$/.test(c.url));
    assert.ok(up, "画像を送っていない");
    assert.ok(env.fetchLog.some(c => /\/user\/all\/richmenu\/rm-1$/.test(c.url)), "全員に表示していない");
  });
  test("リッチメニュー：もう一度実行すると、前に作ったメニューだけ消す", () => {
    const env = mk();
    env.lineQuota.richmenus.push({ richMenuId: "manual", name: "手作り" });
    env.run("setupRichMenu")(); const r = env.run("setupRichMenu")();
    assert.strictEqual(r.removed, 2); // ふつうのメニューと、注文後のメニュー
    assert.ok(env.lineQuota.richmenus.some(m => m.richMenuId === "manual"), "ほかの方法で作ったメニューを消した");
    assert.strictEqual(env.lineQuota.richmenus.filter(m => m.name === "じょーじ注文後メニュー").length, 1);
    assert.strictEqual(env.lineQuota.richmenus.filter(m => m.name === "じょーじメニュー").length, 1);
  });
  test("注文後のメニュー：注文とLINEがつながったら切り替える → 完了したら、ふつうのメニューに戻す", () => {
    const env = mk();
    const U = "U" + "d1".repeat(16), link = () => env.fetchLog.filter(c => c.url.indexOf("/v2/bot/user/" + U + "/richmenu") >= 0).map(c => (c.method || "") + " " + c.url.split("/richmenu")[1]);
    const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "めにゅー", amount: 300, contact: "menu@x.com:pw1234", note: "", image: IMG });
    env.run("handleTextMessage")(U, "rt", o.lineText);
    assert.strictEqual(link().length, 0, "メニューを作っていないのに、切り替えようとした");
    const r = env.run("setupRichMenu")();
    const after = env.fetchLog.filter(c => /\/v2\/bot\/richmenu$/.test(c.url))[1].body;
    assert.deepStrictEqual(after.areas.map(x => x.action.text || x.action.uri), ["進捗", "確認番号をもう一回", "【このままメッセージどうぞ】", "https://script.test/exec"]);
    assert.strictEqual(after.areas.reduce((t, x) => t + x.bounds.width * x.bounds.height, 0), 2500 * 843);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
    assert.strictEqual(link().pop(), "post /" + r.afterId, JSON.stringify(link()));
    // ボタン「確認番号をもう一回」：代行中なら代行者に知らせる
    env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", "確認番号をもう一回");
    assert.ok(msgText(lineCalls(env, "reply").pop().body.messages).indexOf("もう一度、番号を送ります") >= 0);
    env.run("workerDeliver")("workerpw", o.receiptNo);
    assert.strictEqual(link().pop(), "post /" + r.afterId, "納品しただけで、メニューを戻した");
    env.run("adminSetStatus")("adminpw", o.receiptNo, "完了");
    assert.strictEqual(link().pop(), "delete ", JSON.stringify(link()));
    // 終わったあとにボタンを押しても、担当者を呼ばない
    const n = aiCalls(env).length; env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", "確認番号をもう一回");
    assert.ok(msgText(lineCalls(env, "reply").pop().body.messages).indexOf("代行を始めるときに") >= 0); assert.strictEqual(aiCalls(env).length, n);
  });
  test("リッチメニュー：画像が読めない／アップロード失敗なら、作りかけを残さない", () => {
    const env = mk(); env.lineQuota.imageFail = 404;
    assert.strictEqual(env.run("setupRichMenu")().ok, false);
    assert.strictEqual(env.lineQuota.richmenus.length, 0);
    const e2 = mk(); e2.lineQuota.uploadFail = 400;
    assert.strictEqual(e2.run("setupRichMenu")().ok, false);
    assert.strictEqual(e2.lineQuota.richmenus.length, 0, "作りかけのメニューが残った");
    assert.ok(!e2.fetchLog.some(c => /\/user\/all\/richmenu\//.test(c.url)), "失敗したのに全員に表示した");
  });
}

// ---------------- 5f. Discordのテスト ----------------
test("Discordのテスト：入っているチャンネルにだけ送り、入っていない・おかしいURLを教える", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_MANAGER: "https://discord.test/api/webhooks/1/a",
    DISCORD_NORMAL: "https://discord.test/api/webhooks/2/b", DISCORD_PRIORITY: "https://example.com/x" }));
  const r = env.run("testDiscord")();
  const by = {}; Array.from(r).forEach(x => { by[x.key] = x; });
  assert.strictEqual(by.DISCORD_NORMAL.ok, true); assert.strictEqual(by.DISCORD_MANAGER.ok, true);
  assert.strictEqual(by.DISCORD_PRIORITY.ok, false); assert.ok(by.DISCORD_PRIORITY.why.indexOf("ウェブフックURLではない") >= 0);
  assert.deepStrictEqual(Object.keys(by).sort(), ["DISCORD_INFO", "DISCORD_MANAGER", "DISCORD_NORMAL", "DISCORD_PRIORITY", "DISCORD_STAFF"], "使わなくなった係のチャンネルまで確かめている");
  assert.strictEqual(by.DISCORD_STAFF.ok, false); assert.ok(by.DISCORD_STAFF.why.indexOf("★") < 0, "なくてもいいチャンネルを★で注意した");
  const sent = discordCalls(env);
  assert.strictEqual(sent.length, 2, "入っていない／おかしいURLに送った");
  assert.ok(sent.some(c => c.body.content.indexOf("AI店長") >= 0));
  assert.ok(!env.fetchLog.some(c => c.url.indexOf("example.com") >= 0), "Discord以外のURLに送った");
});

// ---------------- 5g. 来た場所（TikTok・インスタ・X・紹介）の記録と集計 ----------------
{
  const uid = (n) => "U" + String(n).padStart(32, "0");
  const mk = () => { const env = makeEnv(Object.assign({}, BASE_PROPS, { LINE_BASIC_ID: "@073vyqri" })); env.run("setup")(); return env; };
  const handle = (env, u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  const lastReply = (env) => { const c = lineCalls(env, "reply"); return c.length ? msgText(c[c.length - 1].body.messages) : ""; };
  const srcOf = (env, u) => { const sh = env.sheets["LINE記録"]; const row = env.run("findLineRow")(sh, u); return row ? [7, 8, 9].map(c => String(sh.getRange(row, c).getValue())) : null; };

  test("来た場所：あいさつ文を見分ける（絵文字なし・全角半角のちがい・続きの質問もOK）", () => {
    const env = mk(), d = env.run("detectSource");
    assert.strictEqual(d("TikTokを見て来ました！👋").label, "TikTok");
    assert.strictEqual(d("TikTokを見て来ました").rest, "");
    assert.strictEqual(d("ＴｉｋＴｏｋを見て来ました!").label, "TikTok");
    assert.strictEqual(d("インスタを見て来ました！👋 料金を教えて").rest, "料金を教えて");
    assert.strictEqual(d("Xを見て来ました！👋").label, "X");
    const r = d("友だちの紹介で来ました！👋（紹介コード：ab3cd）");
    assert.strictEqual(r.label, "紹介"); assert.strictEqual(r.ref, "AB3CD"); assert.strictEqual(r.rest, "");
    assert.strictEqual(d("友だちの紹介で来ました").ref, "");
    ["料金", "TikTokで見たんですけど", "こんにちは TikTokを見て来ました"].forEach(x => assert.strictEqual(d(x), null, x));
  });
  test("来た場所：TikTokのリンクから来た人を記録し、AIを使わずにあいさつを返す／あとから別のリンクで来ても変わらない", () => {
    const env = mk();
    handle(env, uid(1), "TikTokを見て来ました！👋");
    assert.ok(lastReply(env).indexOf("ありがとうございます") >= 0, lastReply(env));
    assert.ok(lastReply(env).indexOf("友だち追加") < 0, "友だちなのに友だち追加をすすめた");
    assert.strictEqual(aiCalls(env).length, 0);
    const s1 = srcOf(env, uid(1));
    assert.strictEqual(s1[0], "TikTok"); assert.ok(env.run("toDate")(env.sheets["LINE記録"].getRange(env.run("findLineRow")(env.sheets["LINE記録"], uid(1)), 9).getValue()), s1[2]);
    handle(env, uid(1), "インスタを見て来ました！👋");
    assert.strictEqual(srcOf(env, uid(1))[0], "TikTok", "あとから来た場所が変わった");
    assert.strictEqual(env.sheets["LINE記録"].getRange(1, 7).getValue(), "来た場所");
    // あいさつのあとの質問には、ふつうに答える
    handle(env, uid(2), "Xを見て来ました！👋 料金");
    assert.strictEqual(srcOf(env, uid(2))[0], "X");
    assert.ok(lastReply(env).indexOf("price.jpg") >= 0, lastReply(env));
  });
  test("来た場所：リンクの文（料金表を見たいです）を送ると、記録して料金表を返す（画像があれば画像も）／前の文でも見分ける", () => {
    const env = mk();
    handle(env, uid(50), "TikTokを見て来ました！料金表を見たいです👋");
    assert.strictEqual(srcOf(env, uid(50))[0], "TikTok");
    assert.ok(lastReply(env).indexOf("price.jpg") >= 0, lastReply(env));
    assert.strictEqual(lineCalls(env, "reply").pop().body.messages.length, 1, "料金表は画像だけ");
    assert.strictEqual(aiCalls(env).length, 0);
    env.run("PropertiesService").getScriptProperties().setProperty("PRICE_IMAGE_URL", "https://img.test/p.jpg");
    handle(env, uid(51), "インスタを見て来ました！料金表を見たいです👋");
    const m = lineCalls(env, "reply").pop().body.messages;
    assert.strictEqual(m[0].type, "image"); assert.strictEqual(m[0].originalContentUrl, "https://img.test/p.jpg"); assert.strictEqual(m.length, 1);
    assert.strictEqual(srcOf(env, uid(51))[0], "インスタ");
    handle(env, uid(52), "Xを見て来ました！👋"); // ボタンや前のリンクの文
    assert.strictEqual(srcOf(env, uid(52))[0], "X");
    assert.ok(lastReply(env).indexOf("下のボタンから") >= 0, lastReply(env));
    assert.ok(lineCalls(env, "reply").pop().body.messages[0].quickReply.items.some(i => i.action.text === "料金"), "押せるボタンが付いていない");
  });
  test("友だち追加のとき：来た場所がわからない人にだけ、ボタンで「どこで知りましたか？」と聞く", () => {
    const env = mk();
    const follow = (u, id) => env.run("doPost")({ parameter: { key: "secretkey" }, postData: { contents: JSON.stringify({ events: [
      { type: "follow", replyToken: "rf-" + id, webhookEventId: "f" + id, source: { type: "user", userId: u } }] }) } });
    follow(uid(60), 1);
    const q = lineCalls(env, "reply").pop().body.messages[0];
    assert.ok(q.text.indexOf("どこで") >= 0);
    const items = q.quickReply.items.map(i => i.action);
    assert.deepStrictEqual(items.map(a => a.label), ["TikTok", "インスタ", "X", "友だちの紹介", "その他"]);
    items.forEach(a => assert.ok(a.label.length <= 20));
    // ボタンを押す（＝その文が送られる）と、記録される
    handle(env, uid(60), items[4].text);
    assert.strictEqual(srcOf(env, uid(60))[0], "その他");
    handle(env, uid(61), items[3].text);
    assert.strictEqual(srcOf(env, uid(61))[0], "紹介");
    // もう来た場所がわかっている人・無視の人には聞かない
    const n = lineCalls(env, "reply").length;
    follow(uid(60), 2);
    env.run("upsertLineRecord")(uid(62), "", { status: "無視" }); follow(uid(62), 3);
    assert.strictEqual(lineCalls(env, "reply").length, n);
    // テストモード中は、テストの人以外には聞かない
    const e2 = makeEnv(Object.assign({}, BASE_PROPS, { TEST_MODE: "on", TEST_USER_ID: uid(70) })); e2.run("setup")();
    const f2 = (u, id) => e2.run("doPost")({ parameter: { key: "secretkey" }, postData: { contents: JSON.stringify({ events: [
      { type: "follow", replyToken: "r" + id, webhookEventId: "g" + id, source: { type: "user", userId: u } }] }) } });
    f2(uid(71), 1); assert.strictEqual(lineCalls(e2, "reply").length, 0);
    f2(uid(70), 2); assert.strictEqual(lineCalls(e2, "reply").length, 1);
  });
  test("来た場所：まだ友だちでない人には、友だち追加のリンクも返す", () => {
    const env = mk(); env.lineQuota.profileFail = true;
    handle(env, uid(3), "インスタを見て来ました！👋");
    assert.ok(lastReply(env).indexOf("https://line.me/R/ti/p/%40073vyqri") >= 0, lastReply(env));
  });
  test("紹介：一人ひとり専用の紹介リンクで来た人は、紹介した人がわかる（自分の紹介・でたらめなコードは紹介者なし）", () => {
    const env = mk();
    const promo = env.run("thanksPromo")(uid(10));
    const code = env.run("referralCode")(uid(10));
    assert.ok(/^[A-HJKMNP-Z2-9]{5}$/.test(code), code);
    assert.strictEqual(env.run("referralCode")(uid(10)), code, "同じ人なのにコードが変わった");
    assert.ok(promo.indexOf("https://line.me/R/oaMessage/@073vyqri/?" + encodeURIComponent("友だちの紹介で来ました！👋（紹介コード：" + code + "）")) >= 0, promo);
    handle(env, uid(11), "友だちの紹介で来ました！👋（紹介コード：" + code + "）");
    assert.deepStrictEqual(srcOf(env, uid(11)).slice(0, 2), ["紹介", uid(10)]);
    handle(env, uid(10), "友だちの紹介で来ました！👋（紹介コード：" + code + "）");
    assert.deepStrictEqual(srcOf(env, uid(10)).slice(0, 2), ["紹介", ""], "自分で自分を紹介できてしまう");
    handle(env, uid(12), "友だちの紹介で来ました！👋（紹介コード：ZZZZZ）");
    assert.deepStrictEqual(srcOf(env, uid(12)).slice(0, 2), ["紹介", ""]);
    assert.notStrictEqual(env.run("referralCode")(uid(13)), code, "別の人に同じコード");
  });
  test("媒体ごとのリンク：sourceLinks で、TikTok・インスタ・X用のリンクが出る", () => {
    const env = mk(); const l = env.run("sourceLinks")();
    assert.strictEqual(l["TikTok"], "https://line.me/R/oaMessage/@073vyqri/?" + encodeURIComponent("TikTokを見て来ました！料金表を見たいです👋"));
    assert.ok(l["インスタ"] && l["X"]);
    assert.ok(!("その他" in l), "その他のリンクは要らない");
    // リンクの文を送ると、ちゃんと見分けられる
    Object.keys(l).forEach(k => assert.strictEqual(env.run("detectSource")(decodeURIComponent(l[k].split("/?")[1])).label, k));
  });
  test("集計：来た場所ごとの人数・注文・売上・客単価・リピート・優先権（LINEとつながっていない注文も数える）", () => {
    const env = mk();
    handle(env, uid(21), "TikTokを見て来ました！👋");
    handle(env, uid(22), "インスタを見て来ました！👋");
    env.run("upsertLineRecord")(uid(23), "前からの客", {});
    const sh = env.sheets["受付"], now = new Date();
    const add = (menu, amount, u, minsAgo) => sh.appendRow([new Date(now.getTime() - minsAgo * 60000), "T-" + Math.random(), "客", menu, 1, amount, "c" + u, "", "", "完了", "", "", "", u]);
    add("ツムレベルMAX 1体", 300, uid(21), 300);
    add("コイン指定（5万〜2億）", 500, uid(21), 200);
    add("プレミアムBOX完売, 依頼優先権", 1800, uid(22), 100);
    add("BAN保証", 300, uid(23), 50);
    add("ツムレベルMAX 1体", 300, "", 40);
    add("ツムレベルMAX 1体", 300, uid(21), 60 * 24 * 40); // 4週間より前（数えない）
    const ss = env.run("sourceStats")(now);
    const by = {}; Array.from(ss.list).forEach(x => { by[x.label] = x; });
    assert.strictEqual(by["TikTok"].friends, 1);
    assert.strictEqual(by["TikTok"].orders, 2); assert.strictEqual(by["TikTok"].revenue, 800); assert.strictEqual(by["TikTok"].avg, 400);
    assert.strictEqual(by["TikTok"].repeatRate, 100, "前にも頼んでいる人がリピートになっていない");
    assert.strictEqual(by["インスタ"].avg, 1800); assert.strictEqual(by["インスタ"].priorityRate, 100);
    assert.strictEqual(by["リンクなし"].orders, 1);
    assert.strictEqual(by["未連携"].orders, 1);
    assert.strictEqual(ss.rows.length, 5);
    assert.ok(ss.rows.every(r => r.split(",").length === 7), JSON.stringify(ss.rows));
    assert.ok(ss.rows.join("").indexOf("c" + uid(21)) < 0 && ss.rows.join("").indexOf(uid(21)) < 0, "AIに個人の情報を渡している");
    const text = env.run("formatSourceStats")(ss);
    assert.ok(text.indexOf("TikTok：LINEに来た 1人／注文 2件（1人）／売上 ¥800／客単価 ¥400") >= 0, text);
    assert.ok(text.indexOf("LINEとつながっていない注文：1件") >= 0, text);
  });
  test("料金表・流れの画像：料金表は画像だけ・流れは画像＋短い文で返す／PRICE_IMAGE_URL・来た場所ごとの画像があればそちらを使う", () => {
    const env = mk();
    handle(env, uid(40), "料金");
    let d = lineCalls(env, "reply").pop().body.messages;
    assert.strictEqual(d[0].type, "image"); assert.ok(/^https:\/\/raw\.githubusercontent\.com\/.+\/price\.jpg$/.test(d[0].originalContentUrl), d[0].originalContentUrl);
    assert.strictEqual(d.length, 1, "料金表は画像だけのはずなのに、文も送った");
    handle(env, uid(40), "流れ");
    d = lineCalls(env, "reply").pop().body.messages;
    assert.ok(/\/flow\.jpg$/.test(d[0].originalContentUrl)); assert.ok(d[1].text.indexOf("進捗") >= 0);
    env.run("PropertiesService").getScriptProperties().setProperty("FLOW_IMAGE_URL", "http://bad.test/f.jpg");
    handle(env, uid(40), "流れ");
    assert.strictEqual(lineCalls(env, "reply").pop().body.messages.length, 1, "https でない画像を送った");
    assert.ok(lastReply(env).indexOf("ご注文の流れ") >= 0, "画像がないときは文の流れを送る");
    env.run("PropertiesService").getScriptProperties().setProperty("PRICE_IMAGE_URL", "https://img.test/all.jpg");
    env.run("PropertiesService").getScriptProperties().setProperty("PRICE_IMAGE_TIKTOK", "https://img.test/tiktok.jpg");
    handle(env, uid(40), "料金");
    let m = lineCalls(env, "reply").pop().body.messages;
    assert.strictEqual(m[0].type, "image"); assert.strictEqual(m[0].originalContentUrl, "https://img.test/all.jpg");
    assert.strictEqual(m.length, 1);
    handle(env, uid(41), "TikTokを見て来ました！👋");
    handle(env, uid(41), "料金");
    m = lineCalls(env, "reply").pop().body.messages;
    assert.strictEqual(m[0].originalContentUrl, "https://img.test/tiktok.jpg");
    handle(env, uid(41), "質問");
    assert.strictEqual(lineCalls(env, "reply").pop().body.messages.length, 1, "料金・流れ以外にも画像を付けた");
    env.run("PropertiesService").getScriptProperties().setProperty("PRICE_IMAGE_URL", "http://not-secure.test/a.jpg");
    assert.strictEqual(env.run("priceImageUrl")(uid(40)), "", "https でない画像を使った");
  });
  test("予算の相談：値引きはせず、予算の中でできるメニューを案内する（AIは使わない・あなたに知らせる）", () => {
    const env = mk(), lb = env.run("looksLikeBudgetTalk");
    ["500円しかないです", "予算が少ないんですけど", "安くしてください", "値引きできますか", "お金がたりない", "200円までで何かできますか", "お小遣いが少なくて"].forEach(x => assert.ok(lb(x), x));
    ["安くて助かりました", "料金", "300円ですか？", "高得点お願いします", "コイン5万"].forEach(x => assert.ok(!lb(x), x));
    assert.strictEqual(env.run("budgetAmount")("５００円しかない"), 500);
    assert.strictEqual(env.run("budgetAmount")("2千円まで"), 2000);
    const d = discordCalls(env).length;
    handle(env, uid(80), "250円しかないです");
    const r = lastReply(env);
    assert.ok(r.indexOf("プレイヤーレベルMAX") >= 0 && r.indexOf("200円") >= 0, r);
    assert.ok(r.indexOf("ツムレベルMAX 1体") < 0, "予算をこえるメニューをすすめた");
    assert.ok(r.indexOf("値引きは") >= 0);
    assert.strictEqual(aiCalls(env).length, 0);
    assert.ok(discordCalls(env).slice(d).some(c => c.body.content.indexOf("予算の相談") >= 0));
    handle(env, uid(81), "安くしてくれませんか");
    assert.ok(lastReply(env).indexOf("ご予算を教えて") >= 0, lastReply(env));
    // 予算の中でできるメニューがない → 担当者に回す
    handle(env, uid(82), "100円しかないです");
    assert.ok(lastReply(env).indexOf("確認しますね") >= 0, lastReply(env));
    assert.strictEqual(env.run("getLineRecord")(uid(82)).status, "担当者待ち");
  });
  test("集計：料金表を見たのに7日以内に注文しなかった人の割合（来た場所ごと）", () => {
    const env = mk(), now = new Date(), sh = env.sheets["受付"], ls = env.sheets["LINE記録"];
    const seenAgo = (u, days) => ls.getRange(env.run("findLineRow")(ls, u), 10).setValue(new Date(now.getTime() - days * 86400000));
    [90, 91, 92].forEach(n => handle(env, uid(n), "TikTokを見て来ました！料金表を見たいです👋"));
    handle(env, uid(93), "料金"); // リンクなしで料金表を見た
    assert.ok(ls.getRange(env.run("findLineRow")(ls, uid(93)), 10).getValue(), "料金表を見た日が記録されていない");
    [90, 91, 92, 93].forEach(n => seenAgo(uid(n), 10));
    sh.appendRow([new Date(now.getTime() - 8 * 86400000), "T-a", "客", "ツムレベルMAX 1体", 1, 300, "c", "", "", "完了", "", "", "", uid(90)]); // 見た2日後に注文
    sh.appendRow([new Date(now.getTime() - 1 * 86400000), "T-b", "客", "ツムレベルMAX 1体", 1, 300, "c", "", "", "完了", "", "", "", uid(91)]); // 9日後（7日をこえている）
    handle(env, uid(94), "インスタを見て来ました！料金表を見たいです👋"); // 見たばかり（まだ数えない）
    const nb = {}; Array.from(env.run("sourceStats")(now).noBuy).forEach(x => { nb[x.label] = x; });
    assert.strictEqual(nb["TikTok"].seen, 3); assert.strictEqual(nb["TikTok"].noOrder, 2); assert.strictEqual(nb["TikTok"].rate, 67);
    assert.strictEqual(nb["リンクなし"].seen, 1);
    assert.ok(!nb["インスタ"], "見たばかりの人を数えた");
    const text = env.run("formatSourceStats")(env.run("sourceStats")(now));
    assert.ok(text.indexOf("TikTok：67%（3人中2人）") >= 0, text);
    // 2回目に料金表を見ても、最初の日は変わらない
    const before = String(ls.getRange(env.run("findLineRow")(ls, uid(93)), 10).getValue());
    handle(env, uid(93), "料金");
    assert.strictEqual(String(ls.getRange(env.run("findLineRow")(ls, uid(93)), 10).getValue()), before);
  });
  test("集計：紹介してくれた人のランキング／朝礼の分析係に、来た場所の成績と注文の一覧が渡る", () => {
    const env = mk();
    env.run("upsertLineRecord")(uid(30), "紹介マン", {});
    const code = env.run("referralCode")(uid(30));
    [31, 32].forEach(n => handle(env, uid(n), "友だちの紹介で来ました！👋（紹介コード：" + code + "）"));
    const ss = env.run("sourceStats")(new Date());
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ss.referrers)), [{ name: "紹介マン", count: 2 }]);
    ["分析", "改善", "広報", "やること"].forEach(x => env.aiQueue.push({ text: x }));
    env.run("notifyStaff")("花子", [], "質問", "テスト");
    const d = discordCalls(env).length;
    env.run("weeklyMeeting")();
    const analystIn = aiCalls(env)[0].body.messages[0].content;
    assert.ok(analystIn.indexOf("【来た場所ごとの成績】") >= 0 && analystIn.indexOf("【注文の一覧") >= 0, analystIn);
    assert.ok(aiCalls(env)[0].body.system[0].text.indexOf("人によって料金を変える提案はしません") >= 0);
    const msgs = discordCalls(env).slice(d).map(c => c.body.content);
    assert.ok(msgs[0].indexOf("🎯 来た場所ごとの成績") >= 0 && msgs[0].indexOf("紹介マンさん 2人") >= 0, msgs[0]);
  });
}

// ---------------- 5h. 担当者行き：30分あなたが来なければ「担当者から連絡します」 ----------------
{
  const mk = () => { const env = makeEnv(Object.assign({}, BASE_PROPS)); env.run("setup")(); return env; };
  const handle = (env, u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  const escalate = (env, u) => { env.aiQueue.push({ text: JSON.stringify({ reply: "すみません🙏", need_staff: true, summary: "返金" }) }); handle(env, u, "返金してほしい"); };
  const pushesTo = (env, u) => lineCalls(env, "push").filter(c => c.body.to === u);
  const age = (env, u, mins) => { const p = JSON.parse(env.docStore["staffdue_" + u]); p.due = Date.now() - mins * 60000; env.docStore["staffdue_" + u] = JSON.stringify(p); };

  test("担当者行き：30分あなたが来なければ、お客さんに「担当者から連絡します」を1回だけ送り、あなたにも知らせる", () => {
    const env = mk();
    assert.ok(env.triggers.indexOf("sendDueStaffNotices") >= 0, "5分ごとのトリガーがない");
    escalate(env, "UA");
    const note = discordCalls(env).pop().body.content;
    const m = /<(https:\/\/\S+page=claim&t=([A-Z0-9]+))>/.exec(note);
    assert.ok(m, "Discordに「今から対応する」のリンクがない: " + note);
    assert.strictEqual(env.run("sendDueStaffNotices")(), 0, "30分たっていないのに送った");
    age(env, "UA", 1);
    const d = discordCalls(env).length;
    assert.strictEqual(env.run("sendDueStaffNotices")(), 1);
    assert.ok(pushesTo(env, "UA")[0].body.messages[0].text.indexOf("担当者から連絡します") >= 0);
    assert.ok(discordCalls(env).slice(d).some(c => c.body.content.indexOf("分たったので") >= 0));
    assert.strictEqual(env.run("sendDueStaffNotices")(), 0, "2回送った");
    assert.strictEqual(env.run("claimStaffNotice")(m[2]).ok, false, "送ったあとなのに止められる");
  });
  test("担当者行き：Discordの「今から対応する」・管理ページの返信／対応済のどれかで、自動のメッセージは送らない", () => {
    const env = mk();
    escalate(env, "UB");
    const tok = /page=claim&t=([A-Z0-9]+)/.exec(discordCalls(env).pop().body.content)[1];
    assert.strictEqual(env.run("claimStaffNotice")("bad").ok, false);
    assert.strictEqual(env.run("claimStaffNotice")(tok).ok, true);
    assert.ok(!env.docStore["staffdue_UB"], "止まっていない");
    assert.strictEqual(env.run("sendDueStaffNotices")(), 0);
    escalate(env, "UC");
    env.run("adminSendLineInquiry")("adminpw", "UC", "返事です");
    assert.ok(!env.docStore["staffdue_UC"], "管理ページから返信したのに止まらない");
    escalate(env, "UD");
    env.run("adminResolveInquiry")("adminpw", "UD");
    assert.ok(!env.docStore["staffdue_UD"], "対応済にしたのに止まらない");
    // 担当者待ちでなくなっていたら（シートで直接変えた場合も）、時間が来ても送らない
    escalate(env, "UE");
    const sh = env.sheets["LINE記録"]; sh.getRange(env.run("findLineRow")(sh, "UE"), 4).setValue("ボット対応");
    age(env, "UE", 1);
    assert.strictEqual(env.run("sendDueStaffNotices")(), 0);
    assert.strictEqual(pushesTo(env, "UE").length, 0);
  });
  test("担当者行き：「今から対応する」のページは、開いただけでは止めない（ボタンを押したときだけ）／おかしい合言葉は入れない", () => {
    const env = mk();
    const out = { setTitle() { return out; }, addMetaTag() { return out; }, setXFrameOptionsMode() { return out; } };
    env.run("HtmlService").createHtmlOutput = (h) => { out.html = h; return out; };
    env.run("HtmlService").XFrameOptionsMode = { ALLOWALL: "ALLOWALL" };
    escalate(env, "UG");
    const tok = /page=claim&t=([A-Z0-9]+)/.exec(discordCalls(env).pop().body.content)[1];
    env.run("doGet")({ parameter: { page: "claim", t: tok } });
    assert.ok(env.docStore["staffdue_UG"], "ページを開いただけで止まった（Discordのリンクの下見でも止まってしまう）");
    assert.ok(out.html.indexOf(".claimStaffNotice(\"" + tok + "\")") >= 0);
    env.run("claimPage")("<script>alert(1)</script>");
    assert.ok(out.html.indexOf("alert(1)") < 0, "おかしい文字がページに入った");
  });
  test("担当者行き：待っている間に送ってきても、30分は「担当者」と言わない（チャットの邪魔をしない）", () => {
    const env = mk();
    escalate(env, "UF");
    const r = lineCalls(env, "reply").length;
    handle(env, "UF", "まだですか");
    assert.strictEqual(lineCalls(env, "reply").length, r);
  });
}

// ---------------- 5i. LINEの送信数と、担当者待ちの見える化 ----------------
test("送信数：上限で届かなかったら「上限」と知らせる（未連携とまちがえない）／残りが少なくなったら知らせる（6時間に1回）", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const o = env.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact: "q@x.com:pw", note: "", image: IMG });
  const row = env.run("findOrderRow")(env.sheets["受付"], o.receiptNo);
  env.sheets["受付"].getRange(row, 14).setValue("U" + "c".repeat(32));
  env.lineQuota.pushFail = 429;
  const d = discordCalls(env).length;
  env.run("adminSetStatus")("adminpw", o.receiptNo, "納品済");
  const msgs = discordCalls(env).slice(d).map(c => (c.body && c.body.content) || "").join("\n");
  assert.ok(msgs.indexOf("送信数が上限") >= 0, msgs);
  assert.ok(msgs.indexOf("LINE未連携") < 0, "上限なのに未連携と知らせた: " + msgs);
  assert.ok(msgs.indexOf("プランを上げて") >= 0, msgs);
  // 残りが少ないときの知らせ（キャッシュで6時間に1回）
  const e2 = makeEnv(BASE_PROPS); e2.run("setup")();
  e2.lineQuota.type = "limited"; e2.lineQuota.value = 200; e2.lineQuota.used = 185;
  const d2 = discordCalls(e2).length;
  assert.strictEqual(e2.run("checkLineQuota")(), 15);
  e2.run("checkLineQuota")();
  const w = discordCalls(e2).slice(d2).filter(c => c.body && c.body.content && c.body.content.indexOf("残り 15 通") >= 0);
  assert.strictEqual(w.length, 1, "知らせていない／何度も知らせた");
  e2.lineQuota.used = 100;
  delete e2.cacheStore["quota_warned"];
  const d3 = discordCalls(e2).length; e2.run("checkLineQuota")();
  assert.strictEqual(discordCalls(e2).length, d3, "まだ余裕があるのに知らせた");
});
test("毎日のまとめ：担当者待ちの人数と、LINEの残り送信数も出す", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  env.run("upsertLineRecord")("UW1", "", { status: "担当者待ち" });
  env.lineQuota.type = "limited"; env.lineQuota.value = 200; env.lineQuota.used = 50;
  env.run("dailySummary")();
  const m = discordCalls(env).map(c => (c.body && c.body.content) || "").filter(t => t.indexOf("昨日のまとめ") >= 0).pop();
  assert.ok(m.indexOf("担当者待ちのお客さん: 1人") >= 0 && m.indexOf("残り送信数: 150通") >= 0, m);
});

// ---------------- 5j. 注文チケット（Discordのフォーラム） ----------------
{
  const U = "U" + "d".repeat(32);
  const mk = () => { const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_BOT_TOKEN: "BOTTOKEN", DISCORD_TICKET_FORUM: "FORUM" })); env.run("setup")(); assert.ok(env.run("setupTickets")().ok); return env; };
  const handle = (env, u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  let seq = 0;
  const order = (env, menu) => { const o = env.run("submitOrder")({ selected: [menu || "ツムレベルMAX 1体"], requester: "たろう", amount: 300, contact: "t" + (++seq) + "@x.com:pw1234", note: "", image: IMG }); assert.ok(o.ok, JSON.stringify(o)); return o; };
  const thread = (env) => Object.values(env.discord.threads).pop();
  const texts = (th) => th.messages.map(m => m.content || "").join("\n");
  const tagNames = (th) => th.applied_tags.map(id => id.replace("TAG_", "")).sort();

  test("チケット：準備でラベルを作り、ボットを入れるリンクも出せる", () => {
    const env = mk();
    assert.deepStrictEqual(env.discord.channels.FORUM.available_tags.map(t => t.name), ["未対応", "代行中", "再入力待ち", "納品済", "完了", "優先"]);
    assert.ok(env.discord.channels.FORUM.available_tags.every(t => t.id));
    assert.ok(env.run("setupTickets")().ok, "2回目でこわれた");
    assert.strictEqual(env.discord.channels.FORUM.available_tags.length, 6, "ラベルが二重にできた");
    assert.ok(/client_id=APP1&scope=bot&permissions=\d+/.test(env.run("ticketInviteLink")()));
    assert.ok(env.fetchLog.filter(c => c.url.indexOf("discord.com/api") >= 0).every(c => c.headers.Authorization === "Bot BOTTOKEN" && /^DiscordBot \(/.test(c.headers["User-Agent"])));
    env.discord.fail = 403;
    assert.strictEqual(env.run("ticketInviteLink")(), "");
    assert.ok(env.logs.join("\n").indexOf("権限がありません") >= 0 || env.logs.join("\n").indexOf("止めています") >= 0, env.logs.join("\n"));
    assert.ok(env.logs.join("\n").indexOf("BOTTOKEN") < 0, "トークンをログに出した");
  });
  test("チケット：注文が入るとチケットが開き、つながる→代行→納品→完了まで中に入って、完了で閉じる", () => {
    const env = mk();
    const before = discordCalls(env).length;
    const o = order(env);
    const th = thread(env);
    assert.ok(th && th.name.indexOf(o.receiptNo) >= 0 && th.name.indexOf("たろう") >= 0, JSON.stringify(th));
    assert.deepStrictEqual(tagNames(th), ["未対応"]);
    assert.ok(th.messages[0].embeds[0].fields.some(f => f.value === o.receiptNo));
    assert.strictEqual(discordCalls(env).length, before, "チケットがあるのに、通常チャンネルにも注文を送った");
    assert.strictEqual(String(env.sheets["受付"].getRange(env.run("findOrderRow")(env.sheets["受付"], o.receiptNo), 18).getValue()), th.id);
    handle(env, U, o.lineText);
    assert.ok(texts(th).indexOf("LINEとつながりました") >= 0);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
    assert.deepStrictEqual(tagNames(th), ["代行中"]);
    env.run("workerStart")("workerpw", o.receiptNo);
    env.run("workerSendCode")("workerpw", o.receiptNo, "1234");
    handle(env, U, "まだですか？");
    handle(env, U, "パスワードは Secret123x です");
    env.run("workerDeliver")("workerpw", o.receiptNo);
    assert.deepStrictEqual(tagNames(th), ["納品済"]);
    const tx = texts(th);
    ["代行中にしました", "代行を始めました", "確認番号", "💬 お客さん：まだですか", "納品しました"].forEach(w => assert.ok(tx.indexOf(w) >= 0, w + " がない:\n" + tx));
    assert.ok(tx.indexOf("Secret123x") < 0, "パスワードがチケットに入った");
    handle(env, U, "ありがとうございました！");
    assert.deepStrictEqual(tagNames(th), ["完了"]);
    assert.ok(th.locked && th.archived, "完了したのに閉じていない");
    assert.ok(texts(th).indexOf("完了しました") >= 0);
  });
  test("チケット：優先の注文はラベル「優先」／チケットが開けなければ今までどおり通常チャンネルへ", () => {
    const env = mk();
    order(env, "依頼優先権");
    assert.deepStrictEqual(tagNames(thread(env)), ["優先", "未対応"]);
    assert.ok(thread(env).name.indexOf("🔴") === 0);
    env.discord.fail = 500;
    const d = discordCalls(env).length;
    order(env);
    assert.ok(discordCalls(env).length > d, "チケットが開けないのに、どこにも知らせていない");
  });
  test("チケット：担当者行きはチケットにくわしく書き、通常チャンネルにはチケットのリンク付きで知らせる", () => {
    const env = mk();
    const o = order(env); handle(env, U, o.lineText);
    env.aiQueue.push({ text: JSON.stringify({ reply: "すみません🙏", need_staff: true, summary: "返金" }) });
    handle(env, U, "返金してほしいです");
    const th = thread(env);
    assert.ok(texts(th).indexOf("担当者の対応が必要です") >= 0 && texts(th).indexOf("page=claim") >= 0, texts(th));
    const ping = discordCalls(env).map(c => (c.body && c.body.content) || "").filter(t => t.indexOf("担当者の対応が必要です") >= 0).pop();
    assert.ok(ping.indexOf("https://discord.com/channels/G1/" + th.id) >= 0, ping);
  });
  test("チケット：チケットに書いた返事はLINEに届く（#はメモ・ボットの書き込みは送らない・二重に送らない）", () => {
    const env = mk();
    const o = order(env); handle(env, U, o.lineText);
    const th = thread(env);
    env.aiQueue.push({ text: JSON.stringify({ reply: "すみません🙏", need_staff: true, summary: "返金" }) });
    handle(env, U, "返金してほしいです");
    assert.ok(env.docStore["staffdue_" + U], "30分の自動メッセージが予約されていない");
    const id = (n) => String(BigInt(th.id) + BigInt(n));
    env.discord.inbox[th.id] = [
      { id: id(1), author: { id: "ME", bot: false }, content: "#この人は常連" },
      { id: id(2), author: { id: "BOT", bot: true }, content: "ボットの書き込み" },
      { id: id(3), author: { id: "ME", bot: false }, content: "確認しました！今から返金の手続きをします" }
    ];
    const p0 = lineCalls(env, "push").length;
    assert.strictEqual(env.run("sendDueStaffNotices")(), 0);
    const pushes = lineCalls(env, "push").slice(p0);
    assert.strictEqual(pushes.length, 1, "メモやボットの書き込みまで送った");
    assert.strictEqual(pushes[0].body.to, U);
    assert.strictEqual(pushes[0].body.messages[0].text.replace(/\n/g, ""), "確認しました！今から返金の手続きをします");
    assert.deepStrictEqual(env.discord.reactions, [id(3)], "送れた印（✅）が付いていない");
    assert.ok(!env.docStore["staffdue_" + U], "返事したのに30分の自動メッセージが止まっていない");
    env.run("pollTicketReplies")();
    assert.strictEqual(lineCalls(env, "push").length, p0 + 1, "同じ返事を二重に送った");
    // LINEとつながっていない注文には送れないと書き込む
    const o2 = order(env); const th2 = thread(env);
    env.discord.inbox[th2.id] = [{ id: String(BigInt(th2.id) + 1n), author: { id: "ME" }, content: "こんにちは" }];
    env.run("pollTicketReplies")();
    assert.ok(texts(th2).indexOf("まだLINEとつながっていない") >= 0, texts(th2));
    // 文が読み取れない（MESSAGE CONTENT INTENT がオフ）→ 1回だけ知らせる
    env.discord.inbox[th2.id].push({ id: String(BigInt(th2.id) + 2n), author: { id: "ME" }, content: "" }, { id: String(BigInt(th2.id) + 3n), author: { id: "ME" }, content: "" });
    env.run("pollTicketReplies")();
    assert.strictEqual(texts(th2).split("MESSAGE CONTENT INTENT").length - 1, 1, texts(th2));
  });
  test("チケット：すべての記録を削除すると、チケットも消える／ボットの設定がなければ何もしない", () => {
    const env = mk();
    const o = order(env); const th = thread(env);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "完了");
    assert.ok(env.run("adminWipeAll")("adminpw", "すべて削除").ok);
    assert.ok(env.discord.deleted.indexOf(th.id) >= 0, "チケットが消えていない");
    const e2 = makeEnv(BASE_PROPS); e2.run("setup")();
    e2.run("submitOrder")({ selected: ["BAN保証"], requester: "花子", amount: 300, contact: "a@b.c:pw", note: "", image: IMG });
    assert.ok(!e2.fetchLog.some(c => c.url.indexOf("discord.com/api") >= 0), "ボットの設定がないのにボットを使った");
    assert.strictEqual(e2.run("pollTicketReplies")(), 0);
  });
}

// ---------------- 5k. 注文チケット（ウェブフック版：DiscordがGoogleからのボットを止めているとき） ----------------
{
  const U = "U" + "e".repeat(32);
  const HOOK = "https://discord.test/api/webhooks/9/tk";
  const mk = (extra) => { const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_TICKET_WEBHOOK: HOOK }, extra || {})); env.run("setup")(); assert.ok(env.run("setupTickets")().ok); return env; };
  const handle = (env, u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  let seq = 0;
  const order = (env, menu) => { const o = env.run("submitOrder")({ selected: [menu || "ツムレベルMAX 1体"], requester: "じろう", amount: 300, contact: "h" + (++seq) + "@x.com:pw1234", note: "", image: IMG }); assert.ok(o.ok, JSON.stringify(o)); return o; };
  const thread = (env) => Object.values(env.discord.threads).pop();
  const texts = (th) => th.messages.map(m => m.content || "").join("\n");

  test("チケット（ウェブフック版）：準備でテストのチケットが開き、注文→代行→納品→完了まで中に入る。ボットは使わない", () => {
    const env = mk({ DISCORD_BOT_TOKEN: "BOTTOKEN", DISCORD_TICKET_FORUM: "FORUM" }); // ボットの設定が残っていても、ウェブフック版を使う
    assert.ok(thread(env).name.indexOf("テスト") >= 0);
    const o = order(env);
    const th = thread(env);
    assert.ok(th.name.indexOf(o.receiptNo) >= 0 && th.name.indexOf("じろう") >= 0, th.name);
    assert.ok(th.messages[0].embeds[0].fields.some(f => f.value === o.receiptNo));
    assert.strictEqual(String(env.sheets["受付"].getRange(env.run("findOrderRow")(env.sheets["受付"], o.receiptNo), 18).getValue()), th.id);
    assert.ok(!env.fetchLog.some(c => c.url.indexOf("discord.test/normal") >= 0 && c.body && c.body.embeds), "チケットがあるのに、通常チャンネルにも注文を送った");
    handle(env, U, o.lineText);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
    handle(env, U, "パスワードは Secret123x です");
    env.aiQueue.push({ text: JSON.stringify({ reply: "すみません🙏", need_staff: true, summary: "返金" }) });
    handle(env, U, "返金してほしいです");
    env.run("workerDeliver")("workerpw", o.receiptNo);
    handle(env, U, "ありがとうございました！");
    const tx = texts(th);
    ["LINEとつながりました", "代行中にしました", "担当者の対応が必要です", "LINE公式アカウントのチャット", "納品しました", "完了しました"].forEach(w => assert.ok(tx.indexOf(w) >= 0, w + " がない:\n" + tx));
    assert.ok(tx.indexOf("このチケットに返事を書くと") < 0, "ウェブフック版なのに、チケットに書けば届くと案内した");
    assert.ok(tx.indexOf("Secret123x") < 0, "パスワードがチケットに入った");
    const ping = discordCalls(env).map(c => (c.body && c.body.content) || "").filter(t => t.indexOf("担当者の対応が必要です") >= 0 && t.indexOf("🎫") >= 0).pop();
    assert.ok(ping && ping.indexOf("https://discord.com/channels/G1/" + th.id) >= 0, ping);
    assert.ok(!env.fetchLog.some(c => c.url.indexOf("discord.com/api") >= 0), "止められているボットの通信を使った");
    assert.strictEqual(env.run("pollTicketReplies")(), 0);
    assert.ok(env.run("adminWipeAll")("adminpw", "すべて削除").ok);
  });
  test("チケット（ウェブフック版）：URLが使えなければ準備で知らせる／チケットが開けなければ今までどおり通常チャンネルへ", () => {
    const bad = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_TICKET_WEBHOOK: HOOK })); bad.run("setup")();
    bad.discord.hookFail = 404;
    assert.ok(!bad.run("setupTickets")().ok);
    assert.ok(bad.logs.join("\n").indexOf("URLが使えません") >= 0, bad.logs.join("\n"));
    const env = mk();
    env.discord.hookFail = 500;
    const d = env.fetchLog.length;
    order(env);
    assert.ok(env.fetchLog.slice(d).some(c => c.url.indexOf("discord.test/normal") >= 0 && c.body && c.body.embeds), "チケットが開けないのに、どこにも知らせていない");
  });
}

// ---------------- 5k2. LINEにパスワードを送ってきた人には、注意ではなく入力し直しのリンクをすぐ出す ----------------
test("LINEにパスワードを送ってきた：進行中の注文があれば入力し直しのリンクを出す（状態は変えない・送られた文字は残さない）", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const U = "U" + "7".repeat(32), sh = () => env.sheets["受付"];
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const last = () => msgText(lineCalls(env, "reply").pop().body.messages);
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "しろう", amount: 300, contact: "old@x.com:", note: "", image: IMG });
  const row = () => env.run("findOrderRow")(sh(), o.receiptNo);
  const cell = (name) => String(sh().getRange(row(), env.run("col")(name)).getValue());
  const tk = String(sh().getRange(row(), env.run("TOKEN_COL")).getValue());
  handle(o.lineText);
  assert.strictEqual(env.run("fixInfo")(o.receiptNo, tk).ok, false, "何もしていないのに、入力し直しのページが開いている");
  const p0 = lineCalls(env, "push").length;
  handle("パスワードは Secret123x です");
  assert.ok(last().indexOf("page=fix&no=" + encodeURIComponent(o.receiptNo)) >= 0 && last().indexOf("送らないでください") < 0, last());
  assert.strictEqual(cell("ステータス"), "未対応", "勝手に状態を変えた");
  assert.strictEqual(lineCalls(env, "push").length, p0, "「ログインできませんでした」まで送った");
  assert.ok((JSON.stringify(env.sheets) + JSON.stringify(env.docStore) + JSON.stringify(discordCalls(env))).indexOf("Secret123x") < 0, "送られたパスワードが残っている");
  assert.strictEqual(env.run("fixInfo")(o.receiptNo, "wrong").ok, false);
  assert.strictEqual(env.run("fixInfo")(o.receiptNo, tk).ok, true);
  assert.strictEqual(env.run("fixSubmit")(o.receiptNo, tk, "new@x.com:NewPass99").ok, true);
  assert.strictEqual(cell("連絡先"), "new@x.com:NewPass99"); assert.strictEqual(cell("ステータス"), "未対応", "管理者の確認を飛ばして代行中にした");
  assert.ok(discordCalls(env).map(c => (c.body && c.body.content) || "").join("\n").indexOf("お客さんが入力し直しました") >= 0);
  assert.strictEqual(env.run("fixSubmit")(o.receiptNo, tk, "x@x.com:again").ok, false, "1回直したあとも、何回でも書き換えられる");
  // 24時間すぎたら使えない
  handle("pass: Another456y");
  env.docStore["fixopen_" + o.receiptNo] = String(Date.now() - 25 * 3600000);
  assert.strictEqual(env.run("fixInfo")(o.receiptNo, tk).ok, false, "24時間すぎても開いている");
  // 納品済のあとは、リンクは出さずにフォームを案内する
  env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中"); env.run("workerDeliver")("workerpw", o.receiptNo);
  handle("パスワードは Third789z です");
  assert.ok(last().indexOf("page=fix") < 0 && last().indexOf("注文フォーム") >= 0, last());
});

// ---------------- 5k4. メニューのボタンを見つけられず、文字で打ってくる人 ----------------
test("短い言い回し：「料金表」「値段は？」「頼み方」「メニューください」「注文したい」に、AIを使わずすぐ答える（担当者待ちでも）", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const U = "U" + "2".repeat(32), k = env.run("intentKey");
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const last = () => lineCalls(env, "reply").pop().body.messages;
  [["料金表", "料金"], ["料金表ください", "料金"], ["値段は？", "料金"], ["いくらですか", "料金"], ["注文の流れ教えて", "流れ"], ["頼み方は？", "流れ"],
   ["口コミ見たい", "実績"], ["メニューください", "メニュー"], ["注文したいです", "注文"], ["注文", "注文"]].forEach(([t, want]) => assert.strictEqual(k(t), want, t));
  // 支払いの報告・困りごと・長い質問は拾わない（AIか担当者へ）
  ["料金払いました", "料金送りました", "値段が違う", "料金安くして", "こんにちは", "料金表のBAN保証って何ですか？くわしく"].forEach(t => assert.strictEqual(k(t), "", t));
  handle("料金表");
  assert.strictEqual(last().length, 1); assert.strictEqual(last()[0].type, "image");
  handle("頼み方は？");
  assert.ok(/flow\.jpg$/.test(last()[0].originalContentUrl));
  handle("メニューください");
  assert.deepStrictEqual(Array.from(last()[0].quickReply.items).map(i => i.action.text), ["料金", "流れ", "注文したい", "質問", "実績", "注意事項"]);
  handle("注意事項");
  ["二要素認証", "メールアドレス", "2.14億", "自己責任", "BAN保証", "確認番号", "1分以内"].forEach(w => assert.ok(msgText(last()).indexOf(w) >= 0, w + " が注意事項にない"));
  assert.strictEqual(k("二要素認証って何？"), "注意事項");
  assert.ok(env.run("buildManual")().indexOf("二要素認証") >= 0 && env.run("buildManual")().indexOf("2.14億") >= 0, "AIのマニュアルに注意事項がない");
  handle("注文したい");
  assert.ok(msgText(last()).indexOf("https://script.google.com/macros/s/TEST/exec") >= 0, msgText(last()));
  assert.strictEqual(aiCalls(env).length, 0, "決まった返事で済むのに、AIを使った");
  // 担当者待ちの人にも答える（前は黙っていた）
  env.aiQueue.push({ text: JSON.stringify({ reply: "x", need_staff: true, summary: "質問" }) });
  handle("土曜の夜も対応してますか？");
  const r = lineCalls(env, "reply").length;
  handle("メニューください"); handle("料金表");
  assert.strictEqual(lineCalls(env, "reply").length, r + 2, "担当者待ちの人の「メニューください」「料金表」に答えていない");
});

// ---------------- 5k5. フォームからの送り直し（パスワードを直した）は、新しい依頼にしない ----------------
test("フォームの送り直し：同じメール・同じメニューでパスワードだけ違う → 新しい依頼を作らず、前の依頼のアカウントを入れ替える", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const sh = () => env.sheets["受付"], rows = () => sh().getLastRow() - 1;
  const sub = (contact, menu, t) => { env.cacheStore = env.cacheStore || {}; return env.run("submitOrder")({ selected: [menu || "ツムレベルMAX 1体"], requester: "ろくろう", amount: 300, contact, note: "", image: IMG }); };
  const embeds = () => discordCalls(env).filter(c => c.body && c.body.embeds).length;
  const a = sub("re@x.com:wrongpass1");
  assert.ok(a.ok); assert.strictEqual(rows(), 1); const e0 = embeds();
  const b = sub("RE@x.com:rightpass2"); // メールは大文字小文字がちがっても同じ人
  assert.ok(b.ok, JSON.stringify(b));
  assert.strictEqual(rows(), 1, "送り直しなのに、新しい依頼を作った");
  assert.strictEqual(b.receiptNo, a.receiptNo); assert.strictEqual(b.lineText, a.lineText);
  assert.strictEqual(embeds(), e0, "送り直しなのに、依頼のチャンネルにもう1回知らせた");
  const row = env.run("findOrderRow")(sh(), a.receiptNo);
  assert.strictEqual(String(sh().getRange(row, env.run("col")("連絡先")).getValue()), "RE@x.com:rightpass2");
  assert.strictEqual(String(sh().getRange(row, env.run("col")("ステータス")).getValue()), "未対応");
  assert.ok(discordCalls(env).map(c => (c.body && c.body.content) || "").join("\n").indexOf("送り直しました") >= 0);
  // 再入力待ちのときに送り直したら、代行者ページに戻る
  env.run("adminSetStatus")("adminpw", a.receiptNo, "代行中"); env.run("workerLoginFail")("workerpw", a.receiptNo);
  sub("re@x.com:thirdpass3");
  assert.strictEqual(rows(), 1); assert.strictEqual(env.run("workerList")("workerpw").list.length, 1, "送り直したのに、代行者ページに戻っていない");
  assert.strictEqual(env.run("workerList")("workerpw").list[0].fixed, true);
  // 新しい依頼になるもの：ちがうメニュー／ちがうメール／まったく同じ中身（同じ商品をもう1つ）／納品のあと
  sub("re@x.com:thirdpass3", "プレミアムBOX完売"); assert.strictEqual(rows(), 2, "ちがうメニューなのに、まとめた");
  sub("other@x.com:pw123456"); assert.strictEqual(rows(), 3, "ちがう人なのに、まとめた");
  Object.keys(env.cacheStore).forEach(k => { if (k.indexOf("sub_") === 0) delete env.cacheStore[k]; }); // 60秒の押しすぎ止めを外す
  sub("re@x.com:thirdpass3"); assert.strictEqual(rows(), 4, "まったく同じ中身（同じ商品をもう1つ）なのに、まとめた");
  env.run("workerDeliver")("workerpw", a.receiptNo);
  [1, 2, 3, 4].forEach(i => { const r = i + 1; if (String(sh().getRange(r, env.run("col")("ステータス")).getValue()) !== "納品済") sh().getRange(r, env.run("col")("ステータス")).setValue("完了"); });
  sub("re@x.com:fourthpass4"); assert.strictEqual(rows(), 5, "納品のあとの注文なのに、前の依頼にまとめた");
});

// ---------------- 5k7. 注文した人にブロックされたとき ----------------
test("ブロックされた：まだ始めていない注文は保留に移して知らせる／進んでいる注文は知らせるだけ／注文のない人は知らせない／戻ってきたら印が消える", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/staff" })); env.run("setup")();
  const U = "U" + "0".repeat(32), V = "U" + "c".repeat(32);
  const handle = (u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  const ev = (type, u, id) => env.run("handleEvent")({ type, source: { type: "user", userId: u }, webhookEventId: id, replyToken: "r" });
  const order = (c) => env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "ななこ", amount: 300, contact: c, note: "", image: IMG });
  const a = order("blk1@x.com:pw1234"), b = order("blk2@x.com:pw1234");
  handle(U, a.lineText); handle(U, b.lineText);
  env.run("adminSetStatus")("adminpw", b.receiptNo, "代行中");
  const st = (no) => env.run("adminList")("adminpw").list.find(o => o.no === no);
  const staff = () => discordCalls(env).filter(c => c.url === "https://discord.test/staff").map(c => c.body.content).join("\n");
  const p = lineCalls(env, "push").length;
  ev("unfollow", U, "u1");
  assert.strictEqual(st(a.receiptNo).status, "保留", "まだ始めていない注文が、保留に移っていない");
  assert.strictEqual(st(b.receiptNo).status, "代行中", "進んでいる注文まで動かした");
  assert.ok(st(a.receiptNo).blocked && st(b.receiptNo).blocked, "管理ページに、ブロックの印が出ない");
  assert.ok(staff().indexOf("ブロックされました") >= 0 && staff().indexOf(a.receiptNo) >= 0 && staff().indexOf(b.receiptNo + "（代行中）") >= 0, staff());
  assert.strictEqual(lineCalls(env, "push").length, p, "ブロックした人に、何か送ろうとした");
  // 注文のない人のブロックは、知らせない
  const n = discordCalls(env).length;
  ev("unfollow", V, "u2");
  assert.strictEqual(discordCalls(env).length, n, "注文のない人のブロックまで知らせた");
  // ブロックを外して戻ってきたら、印が消える
  ev("follow", U, "u3");
  assert.ok(!st(a.receiptNo).blocked, "戻ってきたのに、ブロックの印が残っている");
});

// ---------------- 5k8. 📞 呼び出し：確認番号が間に合わなかったとき ----------------
test("呼び出し：代行者が呼ぶ →「今OK」のボタン付きで届く → 押されたら代行者に知らせる／3時間返事がなければ保留 →「今OK」で戻る", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/staff" })); env.run("setup")();
  const U = "U" + "a1".repeat(16);
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const last = () => msgText(lineCalls(env, "reply").pop().body.messages);
  const staff = () => discordCalls(env).filter(c => c.url === "https://discord.test/staff").map(c => c.body.content).join("\n");
  const w = (no) => env.run("workerList")("workerpw").list.find(o => o.no === no);
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "はると", amount: 300, contact: "call@x.com:pw1234", note: "", image: IMG });
  handle(o.lineText);
  assert.strictEqual(env.run("workerCall")("workerpw", o.receiptNo).ok, false, "代行中でないのに呼べた");
  env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中"); env.run("workerStart")("workerpw", o.receiptNo);
  assert.strictEqual(env.run("workerCall")("bad", o.receiptNo).ok, false);
  // 呼ばれていないときの「OK」は、呼び出しの返事にしない
  handle("今OK"); assert.ok(last().indexOf("確認番号を送ります") < 0, "呼んでいないのに、準備OKとして受け取った");
  assert.strictEqual(w(o.receiptNo).call, "");
  // 呼ぶ
  const p = lineCalls(env, "push").length;
  assert.strictEqual(env.run("workerCall")("workerpw", o.receiptNo).ok, true);
  const m = lineCalls(env, "push")[p].body.messages[0];
  assert.ok(m.text.indexOf("確認番号") >= 0 && m.quickReply.items[0].action.text === "今OK", JSON.stringify(m));
  assert.strictEqual(w(o.receiptNo).call, "waiting");
  // 質問は、返事として受け取らない
  env.aiQueue.push({ text: JSON.stringify({ reply: "", need_staff: false, summary: "x" }) });
  handle("確認番号って何ですか？"); assert.strictEqual(w(o.receiptNo).call, "waiting");
  // お客さんが「今OK」
  handle("今OK");
  assert.ok(last().indexOf("確認番号を送ります") >= 0, last());
  assert.strictEqual(w(o.receiptNo).call, "ready");
  assert.ok(staff().indexOf("今LINEを見て待っています") >= 0 && staff().indexOf(o.receiptNo) >= 0, staff());
  // 番号を送ると、呼び出しは役目を終える
  assert.strictEqual(env.run("workerSendCode")("workerpw", o.receiptNo, "123456").ok, true);
  assert.strictEqual(w(o.receiptNo).call, "");
  // 3時間返事がない → 保留に移す →「今OK」で代行者ページに戻る
  env.run("workerCall")("workerpw", o.receiptNo);
  env.docStore["call_" + o.receiptNo] = JSON.stringify({ at: Date.now() - 3.1 * 3600000, ready: 0 });
  env.run("sendDueStaffNotices")();
  assert.strictEqual(env.run("adminList")("adminpw").list[0].status, "保留", "3時間返事がないのに、保留に移っていない");
  assert.ok(!w(o.receiptNo), "保留なのに、代行者ページに残っている");
  env.run("sendDueStaffNotices")();
  assert.strictEqual(staff().split("「保留」に移しました").length - 1, 1, "同じ知らせを何回も送った");
  handle("今OKです");
  assert.strictEqual(env.run("adminList")("adminpw").list[0].status, "代行中", "「今OK」が来たのに、戻っていない");
  assert.strictEqual(w(o.receiptNo).call, "ready");
  // 納品したら、印は片付く
  env.run("workerDeliver")("workerpw", o.receiptNo);
  assert.ok(!env.docStore["call_" + o.receiptNo], "納品したのに、呼び出しの印が残っている");
});

// ---------------- 5k3. 保留：いったん横に置く ----------------
test("保留：代行者ページから消えて、お客さんには何も届かない／「進捗」には確認中と答える／元に戻せる", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const U = "U" + "3".repeat(32);
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "ごろう", amount: 300, contact: "hold@x.com:pw1234", note: "", image: IMG });
  handle(o.lineText);
  env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
  assert.strictEqual(env.run("workerList")("workerpw").list.length, 1);
  const p = lineCalls(env, "push").length;
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o.receiptNo, "保留").ok, true);
  assert.strictEqual(env.run("adminList")("adminpw").list[0].status, "保留");
  assert.strictEqual(env.run("workerList")("workerpw").list.length, 0, "保留なのに、代行者ページに出ている");
  assert.strictEqual(lineCalls(env, "push").length, p, "保留にしただけで、お客さんに何か送った");
  assert.strictEqual(env.run("adminDetail")("adminpw", o.receiptNo).lineName, "花子", "管理ページに、お客さんのLINEの名前が出ない"); // 依頼者に書いた名前（ごろう）ではなく、本当のLINEの名前
  handle("進捗");
  assert.ok(msgText(lineCalls(env, "reply").pop().body.messages).indexOf("確認中") >= 0);
  env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
  assert.strictEqual(env.run("workerList")("workerpw").list.length, 1, "保留から戻したのに、代行者ページに出ない");
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o.receiptNo, "でたらめ").ok, false);
});

// ---------------- 5k6. アカウント販売（在庫 → 取り置き → 渡す → 受け取りページ） ----------------
test("アカウント販売：注文で在庫を取り置き、渡すと受け取りページのリンクが届く。IDとパスワードは、LINEにもDiscordにも出さない", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const out = { setTitle() { return out; }, addMetaTag() { return out; }, setXFrameOptionsMode() { return out; } };
  env.run("HtmlService").createHtmlOutput = (h) => { out.html = h; return out; };
  env.run("HtmlService").XFrameOptionsMode = { ALLOWALL: "ALLOWALL" };
  const page = (no, tk) => { env.run("itemPage")(no, tk); return out.html; };
  const U = "U" + "1".repeat(32), st = env.sheets["在庫"], od = () => env.sheets["受付"];
  assert.ok(st, "setup で「在庫」シートができていない");
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const last = () => msgText(lineCalls(env, "reply").pop().body.messages);
  const stock = (id) => { const r = st.getRange(2, 1, st.getLastRow() - 1, 11).getValues().find(x => x[0] === id); return [String(r[7]), String(r[8])]; };
  const status = (no) => String(od().getRange(env.run("findOrderRow")(od(), no), env.run("col")("ステータス")).getValue());
  const token = (no) => String(od().getRange(env.run("findOrderRow")(od(), no), env.run("TOKEN_COL")).getValue());
  const everything = () => JSON.stringify(discordCalls(env)) + JSON.stringify(env.fetchLog.filter(c => c.url.indexOf("api.line.me") >= 0)) + JSON.stringify(env.sheets["LINE記録"]) + JSON.stringify(env.cacheStore);
  // あなたが入れるのは、ゲーム・商品名・価格・ID・パスワードだけ
  st.appendRow(["", "プロスピ", "石3000個", 500, "pro1@x.com", "StockPass111", "", "", "", "", ""]);
  st.appendRow(["", "プロスピ", "石3000個", 500, "pro2@x.com", "StockPass222", "", "", "", "", ""]);
  st.appendRow(["", "ポケポケ", "初期アカウント", 300, "poke1", "StockPass333", "", "", "", "", ""]);
  st.appendRow(["", "イーフット", "", "", "", "", "", "", "", "", ""]); // 入力のとちゅうの行は売らない
  const list = env.run("shopList")();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(list)), [{ game: "プロスピ", name: "石3000個", price: 500, left: 2 }, { game: "ポケポケ", name: "初期アカウント", price: 300, left: 1 }]);
  assert.deepStrictEqual(stock("A-0001"), ["在庫あり", ""], "在庫番号と状態が自動で入っていない");
  // 注文：値段は在庫シートのもの。在庫を1つ取り置く
  const o = env.run("submitShopOrder")({ game: "プロスピ", name: "石3000個", requester: "かいと", note: "", image: IMG });
  assert.ok(o.ok, JSON.stringify(o));
  const row = env.run("findOrderRow")(od(), o.receiptNo), cell = (n) => String(od().getRange(row, env.run("col")(n)).getValue());
  assert.strictEqual(cell("希望メニュー"), "【アカウント】プロスピ｜石3000個"); assert.strictEqual(cell("金額"), "500"); assert.strictEqual(cell("連絡先"), "在庫 A-0001");
  assert.deepStrictEqual(stock("A-0001"), ["取り置き", o.receiptNo]);
  assert.strictEqual(env.run("shopList")()[0].left, 1, "取り置いたのに、残りが減っていない");
  assert.ok(discordCalls(env).some(c => c.body && c.body.embeds), "依頼のチャンネルに届いていない");
  // LINEと結びつける：代行の案内ではなく、販売の案内
  handle(o.lineText);
  assert.ok(last().indexOf("アカウントを") >= 0 && last().indexOf("代行を進めます") < 0, last());
  handle("パスワードは Abc12345x です");
  assert.ok(last().indexOf("page=fix") < 0, "販売の注文なのに、アカウントの入力し直しを案内した");
  // 渡す前：受け取りページは「準備中」。代行者ページにも出ない。「代行中」にはできない
  assert.ok(page(o.receiptNo, token(o.receiptNo)).indexOf("準備中") >= 0 && out.html.indexOf("StockPass111") < 0);
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中").ok, false);
  assert.strictEqual(env.run("workerList")("workerpw").list.length, 0);
  assert.ok(env.run("adminDetail")("adminpw", o.receiptNo).shop && env.run("adminDetail")("adminpw", o.receiptNo).stock.indexOf("A-0001") >= 0);
  // 渡す（＝納品済）
  const p0 = lineCalls(env, "push").length;
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o.receiptNo, "納品済").status, "納品済");
  const push = lineCalls(env, "push").slice(p0).map(c => c.body.messages[0].text).join("\n");
  assert.ok(push.indexOf("page=item&no=" + encodeURIComponent(o.receiptNo) + "&t=" + token(o.receiptNo)) >= 0, push);
  assert.deepStrictEqual(stock("A-0001"), ["売れた", o.receiptNo]);
  assert.ok(page(o.receiptNo, token(o.receiptNo)).indexOf("pro1@x.com") >= 0 && out.html.indexOf("StockPass111") >= 0, "受け取りページにIDとパスワードが出ない");
  assert.ok(page(o.receiptNo, "wrong").indexOf("StockPass111") < 0 && page("T-00000000-000", token(o.receiptNo)).indexOf("StockPass111") < 0, "合言葉がちがうのに見せた");
  ["StockPass111", "StockPass222", "pro1@x.com"].forEach(w => assert.ok(everything().indexOf(w) < 0, w + " が、LINEやDiscordや記録に出ている"));
  handle("ありがとうございました！");
  assert.strictEqual(status(o.receiptNo), "完了");
  // 保留にすると在庫に戻る → あとで渡すと、もう一度在庫を取って渡す
  const o2 = env.run("submitShopOrder")({ game: "プロスピ", name: "石3000個", requester: "りく", note: "", image: IMG });
  assert.deepStrictEqual(stock("A-0002"), ["取り置き", o2.receiptNo]);
  const o3 = env.run("submitShopOrder")({ game: "プロスピ", name: "石3000個", requester: "そら", note: "", image: IMG });
  assert.ok(!o3.ok && o3.message.indexOf("売り切れ") >= 0, "在庫がないのに売った: " + JSON.stringify(o3));
  env.run("adminSetStatus")("adminpw", o2.receiptNo, "保留");
  assert.deepStrictEqual(stock("A-0002"), ["在庫あり", ""], "保留にしたのに、在庫に戻っていない");
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o2.receiptNo, "納品済").status, "納品済");
  assert.deepStrictEqual(stock("A-0002"), ["売れた", o2.receiptNo]);
  // 渡せる在庫がないときは、渡さずに「未対応」に戻して知らせる
  const o4 = env.run("submitShopOrder")({ game: "ポケポケ", name: "初期アカウント", requester: "うみ", note: "", image: IMG });
  env.run("adminSetStatus")("adminpw", o4.receiptNo, "保留");
  st.getRange(4, 8).setValue("売らない");
  assert.strictEqual(env.run("adminSetStatus")("adminpw", o4.receiptNo, "納品済").status, "未対応");
  assert.ok(discordCalls(env).map(c => (c.body && c.body.content) || "").join("\n").indexOf("渡せる在庫がない") >= 0);
  // ツムツムの注文は、今までどおり
  const t = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "たろう", amount: 300, contact: "shopmix@x.com:pw1234", note: "", image: IMG });
  assert.ok(t.ok && !env.run("adminDetail")("adminpw", t.receiptNo).shop);
});

// ---------------- 5k9. 依頼のチャンネルに送れなかったとき ----------------
test("注文の通知：依頼のチャンネルに送れなかったら、だまって終わらず「お知らせ」に知らせる（注文そのものは受け付ける）", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_INFO: "https://discord.test/info" })); env.run("setup")();
  env.discord.normalFail = 404;
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "つばさ", amount: 300, contact: "nf@x.com:pw1234", note: "", image: IMG });
  assert.ok(o.ok, "通知に失敗しただけで、注文まで失敗にした");
  const info = discordCalls(env).filter(c => c.url === "https://discord.test/info").map(c => c.body.content).join("\n");
  assert.ok(info.indexOf("送れませんでした") >= 0 && info.indexOf(o.receiptNo) >= 0 && info.indexOf("404") >= 0 && info.indexOf("testDiscord") >= 0, info);
  assert.ok(info.indexOf("pw1234") < 0 && info.indexOf("nf@x.com") < 0, "お知らせに、お客さんのアカウントを出した");
  // 確認用の関数：もう一度送ってみて、Discordの返事をログに出す（アカウントは出さない）
  env.run("resendLastOrderNotice")();
  assert.ok(env.logs.join("\n").indexOf("届きませんでした。Discordの返事 404") >= 0 && env.logs.join("\n").indexOf(o.receiptNo) >= 0, env.logs.join("\n"));
  env.discord.normalFail = 0; const n = discordCalls(env).filter(c => c.body && c.body.embeds).length;
  env.run("resendLastOrderNotice")();
  assert.strictEqual(discordCalls(env).filter(c => c.body && c.body.embeds).length, n + 1);
  assert.ok(env.logs.join("\n").indexOf("✅ 届きました") >= 0 && env.logs.join("\n").indexOf("pw1234") < 0);
});

// ---------------- 5k10. 全部の確認（貼り替えたあとに実行する）----------------
test("全部の確認：そろっていれば全部OK／古いファイル・Webhookの合言葉ちがい・LINEの鍵・係の止まり・AIのエラーを見つける", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/api/webhooks/1/s", DISCORD_INFO: "https://discord.test/api/webhooks/2/i",
    DISCORD_NORMAL: "https://discord.test/api/webhooks/3/n", DISCORD_PRIORITY: "https://discord.test/api/webhooks/4/p" })); env.run("setup")();
  const files = {}; ["form", "fix", "admin", "worker"].forEach(f => files[f] = fs.readFileSync(path.join(root, f + ".html"), "utf8"));
  env.run("HtmlService").createHtmlOutputFromFile = (n) => { if (!files[n]) throw new Error("no file"); return { getContent: () => files[n] }; };
  const all = ["onStatusEdit", "remindUnhandled", "sendDueStaffNotices", "dailySummary", "weeklyMeeting", "monthlyTsumSchedule"];
  let trig = all.slice(); env.run("ScriptApp").getProjectTriggers = () => trig.map(n => ({ getHandlerFunction: () => n }));
  const run = () => { env.logs.length = 0; env.aiQueue.push({ text: "OK" }); const r = env.run("checkAll")(); env.aiQueue.length = 0; return [r.bad, env.logs.join("\n")]; };
  let [bad, log] = run();
  assert.strictEqual(bad, 0, log);
  assert.ok(log.indexOf("全部OKです") >= 0 && log.indexOf("secretkey") < 0 && log.indexOf("adminpw") < 0 && log.indexOf("workerpw") < 0 && log.indexOf("Bearer") < 0, "鍵の中身をログに出した:\n" + log);
  // 古い worker.html を貼ったまま
  const keep = files.worker; files.worker = "<html>old</html>"; [bad, log] = run();
  assert.ok(bad === 1 && log.indexOf("★ worker.html") >= 0, log); files.worker = keep;
  // LINEのWebhookの合言葉がちがう／Webhookがオフ
  env.lineQuota.webhook = { endpoint: "https://script.google.com/macros/s/TEST/exec?key=old", active: false }; [bad, log] = run();
  assert.ok(bad === 2 && log.indexOf("合言葉") >= 0 && log.indexOf("ちがいます") >= 0 && log.indexOf("オフです") >= 0, log); env.lineQuota.webhook = null;
  // LINEの鍵が使えない
  env.lineQuota.tokenBad = true; [bad, log] = run(); assert.ok(bad >= 1 && log.indexOf("LINE_TOKEN）が使えません") >= 0, log); env.lineQuota.tokenBad = false;
  // 時間で動く係が止まっている
  trig = all.filter(n => n !== "sendDueStaffNotices"); [bad, log] = run(); assert.ok(bad === 1 && log.indexOf("sendDueStaffNotices") >= 0, log); trig = all.slice();
  // AIがエラー
  env.logs.length = 0; env.aiQueue.push({ error: 401, errorBody: '{"error":{"message":"invalid x-api-key"}}' });
  const r = env.run("checkAll")(); assert.ok(r.bad === 1 && env.logs.join("\n").indexOf("AIが使えません") >= 0, env.logs.join("\n"));
});
test("AI：「考える量」の指定が受け付けられなかったら、指定なしで呼び直す（AIが全部止まらない）", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  env.aiQueue.push({ error: 400, errorBody: '{"error":{"message":"output_config: Extra inputs are not permitted"}}' }, { text: "OK" });
  assert.strictEqual(env.run("callClaude")("s", "d", [{ role: "user", content: "x" }], 100), "OK");
  const calls = env.fetchLog.filter(c => c.url.indexOf("api.anthropic.com") >= 0);
  assert.ok(calls[0].body.output_config && !calls[1].body.output_config, "2回目も同じ指定で呼んだ");
});
test("AIが止まっているとき：鍵の期限切れ・クレジット切れは、Discordに知らせる（6時間に1回）／一時的な混雑は知らせない", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_INFO: "https://discord.test/info" })); env.run("setup")();
  const info = () => discordCalls(env).filter(c => c.url === "https://discord.test/info").map(c => c.body.content).join("\n");
  const call = (q) => { env.aiQueue.push(q); try { env.run("callClaude")("s", "d", [{ role: "user", content: "x" }], 100); } catch (e) {} };
  call({ error: 529, errorBody: '{"error":{"type":"overloaded_error"}}' });
  assert.strictEqual(info(), "", "一時的な混雑まで知らせた");
  call({ error: 401, errorBody: '{"error":{"type":"authentication_error","message":"invalid x-api-key"}}' });
  assert.ok(info().indexOf("AIが止まっています") >= 0 && info().indexOf("CLAUDE_API_KEY") >= 0, info());
  call({ error: 401, errorBody: "x" });
  assert.strictEqual(info().split("AIが止まっています").length - 1, 1, "同じ知らせを何回も送った");
  delete env.cacheStore["ai_down_warned"];
  call({ error: 400, errorBody: '{"error":{"message":"Your credit balance is too low"}}' });
  assert.ok(info().indexOf("クレジットの残りがありません") >= 0, info());
});
test("用がすんだあとに「お待たせしています 担当者から連絡します」を送らない（納品・完了・感想のあと）", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/staff" })); env.run("setup")();
  const handle = (u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  const st = (u) => { const sh = env.sheets["LINE記録"]; return String(sh.getRange(env.run("findLineRow")(sh, u), 4).getValue()); };
  const late = (u) => lineCalls(env, "push").filter(c => c.body.to === u && c.body.messages[0].text.indexOf("担当者から連絡します") >= 0).length;
  const due = () => { Object.keys(env.docStore).forEach(k => { if (k.indexOf("staffdue_") === 0) { const p = JSON.parse(env.docStore[k]); p.due = Date.now() - 1000; env.docStore[k] = JSON.stringify(p); } }); env.run("sendDueStaffNotices")(); };
  let seq = 0;
  const start = (u) => { // 注文 → LINEとつなぐ → わからない質問で担当者行き（15分後の自動連絡が予約される）
    const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "はやと", amount: 300, contact: "late" + (++seq) + "@x.com:pw1234", note: "", image: IMG });
    handle(u, o.lineText);
    env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中");
    env.aiQueue.push({ text: JSON.stringify({ reply: "x", need_staff: true, summary: "質問" }) });
    handle(u, "ゲストアカウントでもいいですか？");
    assert.ok(env.docStore["staffdue_" + u], "自動の連絡が予約されていない");
    return o;
  };
  // スクショの流れ：担当者行き → 納品 →「OK」で完了 → 感想 → 15分たつ
  const A = "U" + "b1".repeat(16), a = start(A);
  env.run("workerDeliver")("workerpw", a.receiptNo);
  assert.ok(!env.docStore["staffdue_" + A], "納品したのに、自動の連絡が残っている");
  assert.strictEqual(st(A), "担当者対応済");
  handle(A, "OKです");
  handle(A, "作業が始まったらすぐでとてもスムーズでした ありがとうございました！");
  assert.strictEqual(env.sheets["口コミ"].getLastRow() - 1, 1, "感想が口コミに入っていない");
  due();
  assert.strictEqual(late(A), 0, "用がすんだあとに「担当者から連絡します」を送った");
  // 完了のあとに質問して担当者行き → 感想をくれた → 送らない
  const B = "U" + "b2".repeat(16), b = start(B);
  env.run("workerDeliver")("workerpw", b.receiptNo); handle(B, "ありがとうございます");
  env.aiQueue.push({ text: JSON.stringify({ reply: "x", need_staff: true, summary: "質問" }) });
  handle(B, "次のイベントはいつから頼めますか？");
  assert.ok(env.docStore["staffdue_" + B]);
  handle(B, "今回もとても早くて助かりました、また頼みます");
  due();
  assert.strictEqual(late(B), 0, "感想をくれたあとに「担当者から連絡します」を送った");
  // 用がすんでいない人には、今までどおり送る
  const C = "U" + "b3".repeat(16); start(C);
  due();
  assert.strictEqual(late(C), 1, "まだ返事をもらえていない人に、送らなくなった");
});
test("送り直し：保留の依頼にはまとめない（見えない場所に入って見落とすため、新しい依頼にする）", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const sub = (c) => env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "ほりゅう", amount: 300, contact: c, note: "", image: IMG });
  const a = sub("hold2@x.com:pass1111");
  env.run("adminSetStatus")("adminpw", a.receiptNo, "保留");
  const b = sub("hold2@x.com:pass2222");
  assert.ok(b.ok && b.receiptNo !== a.receiptNo, "保留の依頼にまとめた");
  assert.strictEqual(env.sheets["受付"].getLastRow() - 1, 2);
});

// ---------------- 5k11. Discordが混み合っているとき（429）----------------
test("Discordが混み合っていて断られても（429）、少し待って送り直す：注文の通知を落とさない", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_INFO: "https://discord.test/info" })); env.run("setup")();
  const embeds = () => discordCalls(env).filter(c => c.body && c.body.embeds).length;
  env.discord.busy = 2; // 2回断られて、3回目で届く
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "こんざつ", amount: 300, contact: "busy@x.com:pw1234", note: "", image: IMG });
  assert.ok(o.ok);
  assert.strictEqual(embeds(), 3, "送り直していない");
  assert.ok(String(env.sheets["受付"].getRange(2, env.run("MSG_ID_COL")).getValue()), "3回目で届いたのに、通知の番号が残っていない");
  assert.ok(discordCalls(env).every(c => !(c.body && c.body.content && c.body.content.indexOf("送れませんでした") >= 0)), "届いたのに「送れませんでした」と知らせた");
  // ふつうの知らせ（文）も送り直す
  env.discord.busy = 1; const n = discordCalls(env).length;
  env.run("notifyAdmin")("テスト");
  assert.strictEqual(discordCalls(env).length, n + 2, "文の知らせを送り直していない");
});

// ---------------- 5k12. 注文フォームのお知らせ（期間のあいだだけ）----------------
test("お知らせ：期間のあいだだけ、注文フォームとAIのマニュアルに入る／期間を過ぎたら自動で消える／保証の決まりはずっと残る", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const N = env.run("CONFIG").NOTICE, ymd = (d) => new Date(Date.now() + d * 86400000 + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, "/");
  N.UNTIL = ymd(2);
  assert.ok(env.run("formNotice")().indexOf("年末年始") >= 0 && env.run("formNotice")().indexOf("依頼優先権") >= 0);
  assert.ok(env.run("buildManual")().indexOf("【いまのお知らせ】") >= 0);
  N.UNTIL = ymd(0); // 当日になったら出ない
  assert.strictEqual(env.run("formNotice")(), "");
  assert.ok(env.run("buildManual")().indexOf("【いまのお知らせ】") < 0, "期間を過ぎたのに、AIがお知らせを伝える");
  N.UNTIL = ymd(2); N.TEXT = "";
  assert.strictEqual(env.run("formNotice")(), "");
  assert.ok(env.run("buildManual")().indexOf("保証の対象外") >= 0 && env.run("matchFixedReply")("注意事項").indexOf("保証の対象外") >= 0);
});

// ---------------- 5k13. 「担当者行きログ」を見て直したところ ----------------
test("ログからの直し：パスワードの見落とし／「進歩」「まだですか」／確認番号のやり直し／注文したいの言い回し／AIの返事の読み取り", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/staff" })); env.run("setup")();
  const cred = (t) => env.run("looksLikeCredentials")(t);
  ["Tarou0121です!", "Taro530121です", "20090101@taroでお願いします", "20090101＠taroでお願いします"].forEach(t => assert.ok(cred(t), "見落とし: " + t));
  ["iPhone15でもできますか", "PayPay300円送りました", "katou331に送ればいいですか", "9790eeです", "受付番号 T-20261226-001 コード 28faec",
   "2億でお願いします", "PINのコードはどうやって入力するの??", "https://pay.paypay.ne.jp/sqB6UPEVZQcNNioz を送りました"].forEach(t => assert.ok(!cred(t), "止めてしまう: " + t));

  const handle = (u, text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", text); };
  const last = () => msgText(lineCalls(env, "reply").pop().body.messages);
  const staff = () => discordCalls(env).map(c => c.body.content || "").join("\n");
  // 注文していない人
  const N = "U" + "c1".repeat(16);
  ["ツムツム代行お願いしたいです", "コイン2億", "2億コインお願いします", "ツムツム代行できますか?", "やりたいんですけど"].forEach(t => {
    handle(N, t); assert.ok(last().indexOf("ご注文はこちらから") >= 0, t + " → " + last());
  });
  assert.strictEqual(aiCalls(env).length, 0, "決まった返事ですむのに、AIを使った");
  // AIが考えすぎて上限で切れた → 考える量を減らして、もう1回
  env.aiQueue.push({ raw: { content: [], stop_reason: "max_tokens", usage: {} } });
  env.aiQueue.push({ text: JSON.stringify({ reply: "はい、大丈夫です", need_staff: false, summary: "x" }) });
  handle(N, "土日もやっていますか？");
  assert.strictEqual(aiCalls(env).length, 2); assert.strictEqual(aiCalls(env)[1].body.output_config.effort, "low");
  assert.ok(last().indexOf("大丈夫") >= 0, last());
  // 注文した人
  const U = "U" + "c2".repeat(16);
  const o = env.run("submitOrder")({ selected: ["コイン指定（5万〜2億）"], requester: "ふうま", amount: 300, contact: "wait@x.com:pw1234", note: "", image: IMG });
  handle(U, o.lineText);
  const n = aiCalls(env).length;
  ["進歩", "しんぽ", "まだですか", "あとどれぐらいで出来る?", "今何番目くらいですか!?", "いつ頃できますか", "早くお願いします"].forEach(t => {
    handle(U, t); assert.ok(last().indexOf(o.receiptNo) >= 0, t + " → " + last());
  });
  assert.strictEqual(aiCalls(env).length, n, "進み具合の返事ですむのに、AIを使った");
  // 注文ずみの人の「2億でお願いします」は、フォームの案内ではなく担当者へ。AIの返事が空（need_staff: true）でも「読み取れない」にしない
  const r = lineCalls(env, "reply").length;
  env.aiQueue.push({ text: JSON.stringify({ reply: "", need_staff: true, closing: false, summary: "枚数の連絡" }) });
  handle(U, "2億でお願いします");
  assert.strictEqual(lineCalls(env, "reply").length, r, "担当者行きなのに、返事をした");
  assert.ok(staff().indexOf("マニュアルにない内容") >= 0 && staff().indexOf("読み取れません") < 0, staff());
  // 代行中：確認番号でつまずいた → 入力のしかたを返して、代行者に知らせる（担当者待ちの人でも）
  env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中"); env.run("workerStart")("workerpw", o.receiptNo);
  const w = () => env.run("workerList")("workerpw").list.find(x => x.no === o.receiptNo).call;
  ["すいません間違えて閉じちゃってPINコードを打てる欄が消えちゃいました", "もう一回やってください", "PINのコードはどうやって入力するの??", "LINEアプリの本人確認番号打てませんでした", "スキップしちゃいました"].forEach(t => {
    env.run("setCallState")(o.receiptNo, null);
    handle(U, t); assert.ok(last().indexOf("もう一度、番号を送ります") >= 0, t + " → " + last());
    assert.strictEqual(w(), "ready", t);
  });
  assert.ok(staff().indexOf("確認番号でつまずいています") >= 0);
  assert.strictEqual(aiCalls(env).length, n + 1);
  // 確認番号は、1行目に書く（通知で読めるように）
  env.run("workerSendCode")("workerpw", o.receiptNo, "123456");
  assert.ok(lineCalls(env, "push").pop().body.messages[0].text.indexOf("🔢 確認番号：123456\n") === 0);
});

// ---------------- 5k14. 待っているお客さんへの、お知らせの一斉送信 ----------------
test("お知らせの一斉送信：待っている人だけに1人1通／確認は送らない／優先権つきの人には優先権の案内をしない／続けて2回は送らない", () => {
  const env = makeEnv(BASE_PROPS); env.run("setup")();
  const U = (c) => "U" + c.repeat(16);
  const order = (u, sel, mail) => { const o = env.run("submitOrder")({ selected: sel, requester: "まち", amount: 300 * sel.length, contact: mail + "@x.com:pw1234", note: "", image: IMG }); env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(u, "rt", o.lineText); return o; };
  order(U("e1"), ["ツムレベルMAX 1体"], "w1"); order(U("e1"), ["BAN保証"], "w1b");          // 2件待っている人 → 1通だけ
  order(U("e2"), ["ツムレベルMAX 1体", "依頼優先権"], "w2");                                   // もう優先権つき
  const done = order(U("e3"), ["ツムレベルMAX 1体"], "w3"); env.run("adminSetStatus")("adminpw", done.receiptNo, "完了"); // 終わった人
  const hold = order(U("e4"), ["ツムレベルMAX 1体"], "w4"); env.run("adminSetStatus")("adminpw", hold.receiptNo, "保留"); // 保留の人
  order(U("e5"), ["ツムレベルMAX 1体"], "w5"); env.docStore["blocked_" + U("e5")] = "1";       // ブロックした人
  env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "未連携", amount: 300, contact: "w6@x.com:pw1234", note: "", image: IMG }); // LINEとつながっていない
  const p0 = lineCalls(env, "push").length;
  assert.strictEqual(env.run("waitNoticePreview")().count, 2);
  assert.strictEqual(lineCalls(env, "push").length, p0, "確認なのに送った");
  const r = env.run("waitNoticeSend")();
  assert.deepStrictEqual([r.ok, r.sent, r.failed], [true, 2, 0]);
  const sent = lineCalls(env, "push").slice(p0).map(c => [c.body.to, c.body.messages[0].text]);
  assert.deepStrictEqual(sent.map(x => x[0]).sort(), [U("e1"), U("e2")]);
  const text = (u) => sent.find(x => x[0] === u)[1];
  assert.ok(text(U("e1")).indexOf("確認番号") >= 0 && text(U("e1")).indexOf("「依頼優先権」（300円）") >= 0, text(U("e1")));
  assert.ok(text(U("e2")).indexOf("確認番号") >= 0 && text(U("e2")).indexOf("依頼優先権") < 0, "優先権つきの人に、優先権を案内した");
  assert.strictEqual(env.run("waitNoticeSend")().ok, false, "続けて2回送れた");
  assert.strictEqual(lineCalls(env, "push").length, p0 + 2);
  // 残りの送信数が足りなければ、1通も送らない
  delete env.docStore.waitnotice_at; env.lineQuota.type = "limited"; env.lineQuota.value = 200; env.lineQuota.used = 199;
  assert.strictEqual(env.run("waitNoticeSend")().ok, false); assert.strictEqual(lineCalls(env, "push").length, p0 + 2);
});

// ---------------- 5k15. フォームの送り方がわからない人 ----------------
test("フォームの送り方：「注文フォームとは？」「送り方がわからない」には、4ステップとリンクをすぐ返す（AIは使わない）", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { APP_URL: "https://script.test/exec" })); env.run("setup")();
  const U = "U" + "f1".repeat(16);
  const handle = (text) => { env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt", text); };
  const last = () => msgText(lineCalls(env, "reply").pop().body.messages);
  ["注文フォームとは?", "フォームの送り方がわからない", "フォームどうやって送るの", "どうやって注文するんですか", "フォームってどこ？", "送り方教えて"].forEach(t => {
    handle(t);
    assert.ok(last().indexOf("フォームの送り方") >= 0 && last().indexOf("LINEで受付を") >= 0 && last().indexOf("https://script.test/exec") >= 0, t + " → " + last());
  });
  assert.strictEqual(aiCalls(env).length, 0);
  // 支払いの報告やトラブルは、送り方の案内にしない
  ["フォーム送りました", "フォーム送ったのに届かない"].forEach(t => assert.strictEqual(env.run("intentKey")(t), "", t));
  assert.ok(env.run("buildManual")().indexOf("お支払いだけでは、ご注文は届きません") >= 0);
});

// ---------------- 5l. Discordのチャンネル分け（依頼／お客さん対応／お知らせ） ----------------
test("Discord：通常依頼には注文だけ。返事が必要なものは「お客さん対応」に名前つきで、それ以外は「お知らせ」へ", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { DISCORD_STAFF: "https://discord.test/staff", DISCORD_INFO: "https://discord.test/info" })); env.run("setup")();
  const U = "U" + "f".repeat(32);
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体"], requester: "さぶろう", amount: 300, contact: "ch@x.com:pw1234", note: "", image: IMG });
  env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt1", o.lineText);
  env.aiQueue.push({ text: JSON.stringify({ reply: "すみません", need_staff: true, summary: "返金" }) });
  env.run("BOT_STATE").replied = false; env.run("handleTextMessage")(U, "rt2", "返金してほしいです");
  env.run("dailySummary")();
  const to = (u) => discordCalls(env).filter(c => c.url.split("?")[0] === u);
  const normal = to("https://discord.test/normal");
  assert.ok(normal.length >= 1 && normal.every(c => c.body.embeds), "通常依頼に注文以外が入った: " + JSON.stringify(normal.map(c => c.body.content)));
  const staff = to("https://discord.test/staff").map(c => c.body.content).join("\n");
  assert.ok(staff.indexOf("👤 **") >= 0 && staff.indexOf(o.receiptNo) >= 0 && staff.indexOf("担当者の対応が必要です") >= 0, staff);
  const info = to("https://discord.test/info").map(c => c.body.content).join("\n");
  assert.ok(info.indexOf("LINEとつながりました") >= 0 && info.indexOf("昨日のまとめ") >= 0, info);
  assert.ok(staff.indexOf("昨日のまとめ") < 0 && info.indexOf("担当者の対応が必要です") < 0);
});

// ---------------- 7. 通し：TikTokから来たお客さんが注文して、友だちを紹介するまで ----------------
test("通し：友だち追加→TikTokのリンク→料金・流れ→注文→代行→納品→完了→口コミ→紹介→予算の相談→担当者行き→朝礼", () => {
  const env = makeEnv(Object.assign({}, BASE_PROPS, { LINE_BASIC_ID: "@073vyqri" })); env.run("setup")();
  const U = "U" + "a".repeat(32), F = "U" + "b".repeat(32);
  const post = (ev) => env.run("doPost")({ parameter: { key: "secretkey" }, postData: { contents: JSON.stringify({ events: [ev] }) } });
  let n = 0;
  const say = (u, text) => post({ type: "message", replyToken: "r" + (++n), webhookEventId: "e" + n, source: { type: "user", userId: u }, message: { type: "text", id: "m" + n, text } });
  const last = () => { const c = lineCalls(env, "reply").pop(); return c ? c.body.messages : []; };
  const lastText = () => last().filter(m => m.text).map(m => m.text).join("\n");
  const src = (u) => { const sh = env.sheets["LINE記録"]; const r = env.run("findLineRow")(sh, u); return r ? [String(sh.getRange(r, 7).getValue()), String(sh.getRange(r, 8).getValue())] : null; };

  // 友だち追加 → どこで知りましたか？
  post({ type: "follow", replyToken: "rf", webhookEventId: "f1", source: { type: "user", userId: U } });
  assert.ok(last()[0].quickReply, "友だち追加でボタンが出ない");
  // TikTokのリンクの文を送る → 記録＋料金表（画像＋短い文）
  say(U, "TikTokを見て来ました！料金表を見たいです👋");
  assert.deepStrictEqual(src(U), ["TikTok", ""]);
  assert.strictEqual(last()[0].type, "image"); assert.strictEqual(last().length, 1, "料金表は画像だけ");
  say(U, "流れ");
  assert.strictEqual(last()[0].type, "image");
  // 注文 → LINEで受付番号を送って結びつける
  const o = env.run("submitOrder")({ selected: ["ツムレベルMAX 1体", "BAN保証"], requester: "たろう", amount: 600, contact: "t@x.com:pw1234", note: "", image: IMG });
  assert.ok(o.ok, JSON.stringify(o));
  say(U, o.lineText);
  assert.ok(lastText().indexOf("受付を確認しました") >= 0, lastText());
  // 代行 → 納品
  assert.ok(env.run("adminSetStatus")("adminpw", o.receiptNo, "代行中").ok);
  assert.ok(env.run("workerStart")("workerpw", o.receiptNo).ok);
  assert.ok(env.run("workerDeliver")("workerpw", o.receiptNo).ok);
  const pushes = lineCalls(env, "push").filter(c => c.body.to === U).map(c => c.body.messages[0].text);
  assert.ok(pushes.some(t => t.indexOf("代行を始めます") >= 0) && pushes.some(t => t.indexOf("納品しました") >= 0), JSON.stringify(pushes));
  // ありがとう → 完了＋紹介リンク
  say(U, "ありがとうございました！");
  const done = lastText();
  assert.ok(done.indexOf("完了") >= 0, done);
  const m = /%EF%BC%9A([A-Z0-9]+)%EF%BC%89/.exec(done);
  assert.ok(m, "紹介リンクがない: " + done);
  // 口コミ
  say(U, "めっちゃ早くて助かりました");
  assert.ok(lastText().indexOf("感想ありがとう") >= 0, lastText());
  assert.ok(JSON.stringify(env.sheets["口コミ"].data).indexOf("めっちゃ早くて助かりました") >= 0);
  // 紹介された友だち
  say(F, "友だちの紹介で来ました！👋（紹介コード：" + m[1] + "）");
  assert.deepStrictEqual(src(F), ["紹介", U]);
  // 予算の相談
  say(F, "300円しかないです");
  assert.ok(lastText().indexOf("300円なら") >= 0, lastText());
  // 担当者行き → 「確認しますね」だけ → 「対応する」で自動メッセージを止める
  env.aiQueue.push({ text: JSON.stringify({ reply: "ご不便をおかけしてすみません🙏", need_staff: true, summary: "返金" }) });
  say(F, "前の代行がうまくいってなかったから返金してほしい");
  assert.ok(lastText().indexOf("担当者") < 0, lastText());
  const tok = /page=claim&t=([A-Z0-9]+)/.exec(discordCalls(env).map(c => (c.body && c.body.content) || "").join("\n"));
  assert.ok(tok, "Discordに「対応する」のリンクがない");
  assert.ok(env.run("claimStaffNotice")(tok[1]).ok);
  assert.strictEqual(env.run("sendDueStaffNotices")(), 0);
  // 朝礼：TikTokの注文と紹介が数字に出る（受付日時は日本時間の文字で入るので、テストでは10時間先から数える）
  ["分析", "改善", "広報", "やること"].forEach(x => env.aiQueue.push({ text: x }));
  env.run("weeklyMeeting")();
  const rep = env.run("formatSourceStats")(env.run("sourceStats")(new Date(Date.now() + 10 * 3600000)));
  assert.ok(rep.indexOf("TikTok：LINEに来た 1人／注文 1件（1人）／売上 ¥600") >= 0, rep);
  assert.ok(rep.indexOf("紹介：LINEに来た 1人") >= 0 && rep.indexOf("さん 1人") >= 0, rep);
});

// ---------------- 6. スマホでの見え方 ----------------
test("ボットが送る文章は、どの行もスマホの吹き出しに収まる（全角14文字ぶんまで）", () => {
  const width = (line) => { // Bot.gs とは別に、ここで独立して計算する
    const cs = Array.from(line); let w = 0;
    cs.forEach((ch, i) => {
      const c = ch.codePointAt(0);
      if (c === 0xFE0F || c === 0x200D) return;
      if (c === 0x20E3) return;
      if (cs[i + 1] === "\uFE0F" || c >= 0x1F000 || (c >= 0x2300 && c <= 0x23FF) || (c >= 0x2600 && c <= 0x27BF) || (c >= 0x2B00 && c <= 0x2BFF)) { w += 2; return; }
      w += (c < 0x80 || (c >= 0xFF61 && c <= 0xFF9F)) ? 0.5 : 1;
    });
    return w;
  };
  const env = makeEnv(BASE_PROPS);
  const fixedTexts = Object.keys(env.run("FIXED_REPLIES")).map(k => env.run("matchFixedReply")(k)).filter(Boolean);
  const texts = ALL_LINE_TEXTS.concat(fixedTexts);
  assert.ok(texts.length > 30, "調べる文章が少なすぎる: " + texts.length);
  const bad = [];
  texts.forEach(t => t.split("\n").forEach(l => {
    if (/https?:/.test(l) || /^U[0-9a-z]+$/i.test(l)) return; // URLとIDは切れないので除く
    if (width(l) > 14) bad.push(l + "（" + width(l) + "）");
  }));
  assert.deepStrictEqual(Array.from(new Set(bad)), []);
});

console.log("\n" + results.join("\n"));
console.log("\n" + passed + " 件OK / " + (results.length - passed) + " 件NG");
