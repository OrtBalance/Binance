/**
 * Binance spot (and USD-M futures if the key allows it).
 *   node check-binance.js
 */

const crypto = require("crypto");
const https = require("https");

const BINANCE_API_KEY = process.env.BINANCE_API_KEY || "Po1kH3VgKFcf1zdXpBRIN0zW772cLTnWZJKQi2mfWuFrJJ6ameTIXXYyCWghqCmj";
const BINANCE_SECRET_KEY = process.env.BINANCE_SECRET_KEY || "ow7FMZKrTtCaqbl1JFUnwzA4lzXjxH5QiDOwNyT8MIDprTQQ48QszPsOQwJJeXA8";
const BINANCE_SPOT = process.env.BINANCE_SPOT_URL || "https://api.binance.com";
const BINANCE_FUTURES = process.env.BINANCE_FUTURES_URL || "https://fapi.binance.com";

// BINANCE_API_KEY=Po1kH3VgKFcf1zdXpBRIN0zW772cLTnWZJKQi2mfWuFrJJ6ameTIXXYyCWghqCmj
// BINANCE_API_SECRET=ow7FMZKrTtCaqbl1JFUnwzA4lzXjxH5QiDOwNyT8MIDprTQQ48QszPsOQwJJeXA8

const STABLES = { USDT: 1, USDC: 1, FDUSD: 1, BUSD: 1, TUSD: 1, DAI: 1 };

function httpsRequest(url, options) {
  const method = (options && options.method) || "GET";
  const headers = (options && options.headers) || {};
  const body = options && options.body;
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: method, headers: headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value == null ? "" : value);
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

async function signedGet(baseUrl, path, extra) {
  const params = Object.assign(
    { recvWindow: "5000", timestamp: String(Date.now()) },
    extra || {}
  );
  const query = Object.keys(params)
    .map((key) => key + "=" + encodeURIComponent(params[key]))
    .join("&");
  const signature = crypto.createHmac("sha256", BINANCE_SECRET_KEY).update(query).digest("hex");
  const res = await httpsRequest(baseUrl + path + "?" + query + "&signature=" + signature, {
    method: "GET",
    headers: { "X-MBX-APIKEY": BINANCE_API_KEY },
  });
  const json = parseJson(res.text);
  if (res.status < 200 || res.status >= 300) {
    const detail = typeof json === "string" ? json : json.msg || JSON.stringify(json);
    throw new Error(path + " " + res.status + " " + detail);
  }
  return json;
}

async function publicGet(baseUrl, path) {
  const res = await httpsRequest(baseUrl + path, { method: "GET" });
  const json = parseJson(res.text);
  if (res.status < 200 || res.status >= 300) {
    const detail = typeof json === "string" ? json : json.msg || JSON.stringify(json);
    throw new Error(path + " " + res.status + " " + detail);
  }
  return json;
}

function priceMap(rows) {
  const map = Object.create(null);
  if (!Array.isArray(rows)) return map;
  for (const row of rows) {
    if (row.symbol) map[row.symbol] = Number(row.price);
  }
  return map;
}

function quoteUsdt(asset, amount, prices) {
  const symbol = String(asset || "").toUpperCase();
  const qty = Number(amount);
  if (!Number.isFinite(qty)) return null;
  if (STABLES[symbol]) return qty * STABLES[symbol];
  if (Number.isFinite(prices[symbol + "USDT"])) return qty * prices[symbol + "USDT"];
  if (Number.isFinite(prices[symbol + "USDC"])) return qty * prices[symbol + "USDC"];
  if (Number.isFinite(prices[symbol + "BTC"]) && Number.isFinite(prices.BTCUSDT)) {
    return qty * prices[symbol + "BTC"] * prices.BTCUSDT;
  }
  return null;
}

function printHeld(held, totalCount) {
  console.log("  non-zero assets  " + held.length + (totalCount != null ? " / " + totalCount : ""));
  if (!held.length) {
    console.log("  no balances");
    return;
  }
  let usdtSum = 0;
  let missing = 0;
  for (const row of held) {
    if (row.usdt == null) missing += 1;
    else usdtSum += row.usdt;
    console.log(
      "  " + String(row.asset).padEnd(10) +
      "  total " + money(row.total) +
      "  free " + money(row.free) +
      "  locked " + money(row.locked) +
      "  ~ " + (row.usdt == null ? "n/a" : "$" + money(row.usdt))
    );
  }
  console.log(
    "  marked USDT sum  $" + money(usdtSum) +
    (missing ? "  (" + missing + " assets without ticker)" : "")
  );
}

async function printSpot(prices) {
  console.log("\nBinance spot  " + BINANCE_SPOT);
  const account = await signedGet(BINANCE_SPOT, "/api/v3/account", { omitZeroBalances: "true" });
  const flags = [
    account.accountType,
    account.canTrade ? "trade" : "no-trade",
    account.canWithdraw ? "withdraw" : "no-withdraw",
    account.canDeposit ? "deposit" : "no-deposit",
  ];
  if (account.uid != null) flags.unshift("uid " + account.uid);
  console.log("  " + flags.join("  "));

  const balances = Array.isArray(account.balances) ? account.balances : [];
  const held = balances
    .map((row) => {
      const free = Number(row.free) || 0;
      const locked = Number(row.locked) || 0;
      return {
        asset: row.asset,
        free: free,
        locked: locked,
        total: free + locked,
        usdt: quoteUsdt(row.asset, free + locked, prices),
      };
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => (b.usdt == null ? -1 : b.usdt) - (a.usdt == null ? -1 : a.usdt));
  printHeld(held, balances.length);
}

async function printFutures(prices) {
  console.log("\nBinance USD-M futures  " + BINANCE_FUTURES);
  const rows = await signedGet(BINANCE_FUTURES, "/fapi/v2/balance");
  if (!Array.isArray(rows)) {
    console.log("  unexpected response: " + JSON.stringify(rows));
    return;
  }
  const held = rows
    .map((row) => {
      const free = Number(row.availableBalance != null ? row.availableBalance : row.balance) || 0;
      const total = Number(row.balance) || 0;
      const locked = total - free;
      return {
        asset: row.asset,
        free: free,
        locked: locked > 0 ? locked : 0,
        total: total,
        usdt: quoteUsdt(row.asset, total, prices),
      };
    })
    .filter((row) => row.total !== 0)
    .sort((a, b) => (b.usdt == null ? -1 : b.usdt) - (a.usdt == null ? -1 : a.usdt));
  printHeld(held, rows.length);
}

async function printBinance() {
  let prices = Object.create(null);
  try {
    prices = priceMap(await publicGet(BINANCE_SPOT, "/api/v3/ticker/price"));
  } catch (err) {
    console.log("ticker failed: " + err.message);
  }

  try {
    await printSpot(prices);
  } catch (err) {
    console.log("\nBinance spot failed: " + err.message);
  }

  try {
    await printFutures(prices);
  } catch (err) {
    console.log("\nBinance USD-M futures skipped: " + err.message);
  }
}

module.exports = { printBinance };

if (require.main === module) {
  printBinance().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
