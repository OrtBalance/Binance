/**
 * Polymarket cash, positions, CLOB collateral, and CoinDCX balances.
 *   node check-balance.js
 */

const crypto = require("crypto");
const https = require("https");

const COINDCX_BASE_URL = "https://api.coindcx.com";
const COINDCX_API_KEY = "6abb003b5b65cfbf74390df7a7fad1cf267f39ed31eaec7f";
const COINDCX_API_SECRET = "059253ebc629aec2be2709734482e0e47d1dc6af8658a45a9c94563888962fb7";

const PM_API_KEY = "019c2e94-4d1c-7180-9d60-27477530440b";
const PM_API_SECRET = "nFkvcD2cX1z-UI5SyRIKNUBS6wglh6kh73TtYbA1GqU=";
const PM_API_PASSPHRASE = "0dfd6a545d4e834597a6e856656bf5b79a25cf12c9d1dd0d247f98610cd00c4c";

const PM_PROXY_ADDRESS = "0xA2D69C1C854609E6e38C3092ED6d6e2155EF0e2c";
const PM_ACCOUNT_ADDRESS = "0x8cc14f9569e6D7453E20DDC4aa20fB3CDaFb1594";
const PM_DEPOSIT_ADDRESS = "0xB3C21501F46B719630293b53b99cB70826031d4A";
const PM_EXTRA_ADDRESSES = "0x49EcfB5dE6fdEF42b77d94537F267c9c18fc17AE";

const ARB_DEPOSIT = "0xF5d187E218552886C3a781a25dd4766AdCb29308";
const ARB_LENDER = "0x0D008f3272a64B6f8c3Ef60E81860f53Ae6f962A";
const PM_ARB_DEPOSIT = "0x80828248b1294Df71feC24BF1d647d2A1F5e520B";
const HL_VAULT = "0xfF1Bd4Aa698544F3a26D1d36320b2845fFE00a80";
const LENDING_POOL = "0xda52De50Ff79A873684422672177854B482ae54C";

const DATA_API = "https://data-api.polymarket.com/v2";
const CLOB = "https://clob.polymarket.com";
const HL_INFO = "https://api.hyperliquid.xyz/info";
const RPC = "https://polygon-bor-rpc.publicnode.com";
const ARB_RPC = "https://arbitrum-one-rpc.publicnode.com";
const HL_EVM_RPC = "https://rpc.hyperliquid.xyz/evm";

const TOKENS = [
  ["pUSD", "0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB"],
  ["USDC.e", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"],
  ["USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"],
];

const SIGNATURE_TYPES = [
  [0, "EOA"],
  [1, "POLY_PROXY"],
  [2, "POLY_GNOSIS_SAFE"],
  [3, "POLY_1271"],
];

const WALLETS = [
  ["proxy", PM_PROXY_ADDRESS],
  ["signer", PM_ACCOUNT_ADDRESS],
  ["deposit", PM_DEPOSIT_ADDRESS],
  ["previous-proxy", PM_EXTRA_ADDRESSES],
];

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

async function getJson(url, options) {
  const res = await httpsRequest(url, options);
  let body;
  try {
    body = res.text ? JSON.parse(res.text) : null;
  } catch (err) {
    body = res.text;
  }
  if (res.status < 200 || res.status >= 300) {
    const detail = typeof body === "string" ? body : JSON.stringify(body);
    throw new Error(res.status + " " + detail);
  }
  return body;
}

async function rpc(rpcUrl, method, params) {
  const res = await httpsRequest(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }),
  });
  const json = JSON.parse(res.text);
  if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
  return json.result;
}

function encodeBalanceOf(holder) {
  const addr = holder.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  return "0x70a08231" + addr;
}

function formatUnits(raw, decimals) {
  const value = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? whole + "." + frac : whole.toString();
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value == null ? "" : value);
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

async function chainBalances(rpcUrl, address, tokens, nativeSymbol) {
  const calls = tokens.map(async (token) => {
    const raw = await rpc(rpcUrl, "eth_call", [{ to: token[1], data: encodeBalanceOf(address) }, "latest"]);
    return [token[0], formatUnits(raw, token[2])];
  });
  const nativeRaw = rpc(rpcUrl, "eth_getBalance", [address, "latest"]);
  const entries = await Promise.all(calls.concat([nativeRaw.then((raw) => [nativeSymbol, formatUnits(raw, 18)])]));
  return Object.fromEntries(entries);
}

async function onChainBalances(address) {
  return chainBalances(RPC, address, TOKENS.map((token) => [token[0], token[1], 6]), "POL");
}

async function portfolioValue(address) {
  const body = await getJson(DATA_API + "/value?user=" + address);
  if (body && body.data && body.data.value != null) return body.data.value;
  if (body && body.value != null) return body.value;
  return null;
}

async function positions(address) {
  const rows = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const url = new URL(DATA_API + "/positions");
    url.searchParams.set("user", address);
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const body = await getJson(url);
    const data = Array.isArray(body) ? body : (body && body.data) || [];
    rows.push.apply(rows, data);
    cursor = (body && body.pagination && body.pagination.next_cursor) || "";
    if (!cursor || (body && body.pagination && body.pagination.has_more === false)) break;
  }
  return rows;
}

function clobSignature(timestamp, method, requestPath) {
  const standard = PM_API_SECRET.replace(/-/g, "+").replace(/_/g, "/");
  const key = Buffer.from(standard, "base64");
  const sig = crypto.createHmac("sha256", key).update(String(timestamp) + method + requestPath).digest("base64");
  return sig.replace(/\+/g, "-").replace(/\//g, "_");
}

async function clobCollateral(signatureType, address) {
  const timestamp = Math.floor(Date.now() / 1000);
  const requestPath = "/balance-allowance";
  const url = new URL(CLOB + requestPath);
  url.searchParams.set("asset_type", "COLLATERAL");
  url.searchParams.set("signature_type", String(signatureType));
  const res = await httpsRequest(url, {
    headers: {
      POLY_ADDRESS: address,
      POLY_SIGNATURE: clobSignature(timestamp, "GET", requestPath),
      POLY_TIMESTAMP: String(timestamp),
      POLY_API_KEY: PM_API_KEY,
      POLY_PASSPHRASE: PM_API_PASSPHRASE,
    },
  });
  let body;
  try {
    body = JSON.parse(res.text);
  } catch {
    body = { error: res.text };
  }
  if (res.status < 200 || res.status >= 300) throw new Error(body.error || res.text || String(res.status));
  return body;
}

function printPositions(rows) {
  if (!rows.length) {
    console.log("  no open positions");
    return;
  }
  let marked = 0;
  for (const row of rows) {
    const title = row.title || row.slug || row.condition_id || "position";
    const outcome = row.outcome || "";
    const size = row.current_size != null ? row.current_size : row.size;
    const value = Number(row.current_value != null ? row.current_value : 0);
    const pnl = row.unrealized_pnl != null ? row.unrealized_pnl : row.cash_pnl;
    if (Number.isFinite(value)) marked += value;
    console.log(
      "  " + title + " [" + outcome + "]  size " + size +
      "  value $" + money(value) + "  unrealized $" + money(pnl) + "  " + (row.status || "")
    );
  }
  console.log("  marked position sum $" + money(marked));
}

async function coindcxSignedPost(path, extra) {
  const body = Object.assign({ timestamp: Date.now() }, extra || {});
  const payload = JSON.stringify(body);
  const signature = crypto.createHmac("sha256", COINDCX_API_SECRET).update(payload).digest("hex");
  const res = await httpsRequest(COINDCX_BASE_URL + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-AUTH-APIKEY": COINDCX_API_KEY,
      "X-AUTH-SIGNATURE": signature,
    },
    body: payload,
  });
  let json;
  try {
    json = JSON.parse(res.text);
  } catch {
    json = res.text;
  }
  if (res.status < 200 || res.status >= 300) {
    const detail = typeof json === "string" ? json : JSON.stringify(json);
    throw new Error(res.status + " " + detail);
  }
  return json;
}

function coindcxQuoteInr(currency, total, tickers) {
  const symbol = String(currency || "").toUpperCase();
  if (symbol === "INR") return Number(total);
  const direct = tickers[symbol + "INR"];
  if (Number.isFinite(direct)) return Number(total) * direct;
  const usdtInr = tickers.USDTINR;
  const usdt = tickers[symbol + "USDT"];
  if (Number.isFinite(usdt) && Number.isFinite(usdtInr)) return Number(total) * usdt * usdtInr;
  return null;
}

async function printCoinDcx() {
  console.log("\nCoinDCX  " + COINDCX_BASE_URL);
  try {
    const info = await coindcxSignedPost("/exchange/v1/users/info");
    const name = info && (info.coindcx_id || info.id || info.email);
    const status = info && (info.status || info.kyc_status);
    if (name || status) console.log("  account  " + [name, status].filter(Boolean).join("  "));
  } catch (err) {
    console.log("  user info failed: " + err.message);
  }

  let balances;
  try {
    balances = await coindcxSignedPost("/exchange/v1/users/balances");
  } catch (err) {
    console.log("  balances failed: " + err.message);
    return;
  }
  if (!Array.isArray(balances)) {
    console.log("  unexpected balances response: " + JSON.stringify(balances));
    return;
  }

  const tickers = Object.create(null);
  try {
    const rows = await getJson(COINDCX_BASE_URL + "/exchange/ticker");
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const market = String(row.market || "").toUpperCase();
        if (market) tickers[market] = Number(row.last_price);
      }
    }
  } catch (err) {
    console.log("  ticker failed: " + err.message);
  }

  const held = balances
    .map((row) => {
      const free = Number(row.balance) || 0;
      const locked = Number(row.locked_balance) || 0;
      return {
        currency: row.currency,
        free: free,
        locked: locked,
        total: free + locked,
        inr: coindcxQuoteInr(row.currency, free + locked, tickers),
      };
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => (b.inr == null ? -1 : b.inr) - (a.inr == null ? -1 : a.inr));

  console.log("  non-zero assets  " + held.length + " / " + balances.length);
  if (!held.length) {
    console.log("  no balances");
    return;
  }

  let inrSum = 0;
  let missing = 0;
  for (const row of held) {
    if (row.inr == null) missing += 1;
    else inrSum += row.inr;
    console.log(
      "  " + String(row.currency).padEnd(10) +
      "  total " + money(row.total) +
      "  free " + money(row.free) +
      "  locked " + money(row.locked) +
      "  ~ " + (row.inr == null ? "n/a" : "₹" + money(row.inr))
    );
  }
  console.log(
    "  marked INR sum  ₹" + money(inrSum) +
    (missing ? "  (" + missing + " assets without ticker)" : "")
  );
}

function printCash(cash) {
  const parts = [];
  for (const symbol of Object.keys(cash)) parts.push(symbol + " " + cash[symbol]);
  console.log("  " + parts.join("   "));
}

async function printChain(title, rpcUrl, wallets, tokens, nativeSymbol) {
  console.log("\n" + title);
  for (const pair of wallets) {
    console.log("  " + pair[0] + "  " + pair[1]);
    try {
      printCash(await chainBalances(rpcUrl, pair[1], tokens, nativeSymbol));
    } catch (err) {
      console.log("    failed: " + err.message);
    }
  }
}

async function printHyperliquid(address) {
  console.log("\nHyperliquid  " + address);
  try {
    const perp = await getJson(HL_INFO, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "clearinghouseState", user: address }),
    });
    const margin = perp && perp.marginSummary ? perp.marginSummary : {};
    console.log(
      "  perp account $" + money(margin.accountValue) +
      "   margin $" + money(margin.totalMarginUsed) +
      "   withdrawable $" + money(perp && perp.withdrawable)
    );
    const positions = perp && perp.assetPositions ? perp.assetPositions : [];
    if (!positions.length) console.log("  no perp positions");
    for (const row of positions) {
      const pos = row.position || {};
      console.log("  " + pos.coin + "  size " + pos.szi + "  value $" + money(pos.positionValue) + "  pnl $" + money(pos.unrealizedPnl));
    }
  } catch (err) {
    console.log("  perp failed: " + err.message);
  }
  try {
    const spot = await getJson(HL_INFO, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "spotClearinghouseState", user: address }),
    });
    const balances = spot && spot.balances ? spot.balances : [];
    if (!balances.length) console.log("  no spot balances");
    for (const row of balances) {
      console.log("  spot " + row.coin + "  total " + row.total + "  hold " + row.hold);
    }
  } catch (err) {
    console.log("  spot failed: " + err.message);
  }
}

async function main() {
  const arbUsdc = [["USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6]];
  const hlUsdc = [["USDC", "0xb88339CB7199b77E23DB6E890353E22632Ba630f", 6]];
  const arbWallets = [
    ["deposit", ARB_DEPOSIT],
    ["lender", ARB_LENDER],
    ["pm-arbitrum-deposit", PM_ARB_DEPOSIT],
    ["pm-deposit", PM_DEPOSIT_ADDRESS],
    ["signer", PM_ACCOUNT_ADDRESS],
  ];
  const hlWallets = [
    ["deposit", ARB_DEPOSIT],
    ["vault", HL_VAULT],
    ["signer", PM_ACCOUNT_ADDRESS],
  ];

  await printCoinDcx();

  await printChain("Arbitrum", ARB_RPC, arbWallets, arbUsdc, "ETH");
  await printChain("HyperEVM", HL_EVM_RPC, hlWallets, hlUsdc, "HYPE");
  await printHyperliquid(HL_VAULT);

  console.log("\nPolygon / Polymarket");
  for (const pair of WALLETS.concat([["lending-pool", LENDING_POOL]])) {
    const label = pair[0];
    const address = pair[1];
    console.log("\n" + label + "  " + address);
    try {
      const cash = await onChainBalances(address);
      const value = await portfolioValue(address);
      const rows = await positions(address);
      console.log(
        "  wallet cash   pUSD " + cash.pUSD +
        "   USDC.e " + cash["USDC.e"] +
        "   USDC " + cash.USDC +
        "   POL " + cash.POL
      );
      console.log("  data-api mark $" + money(value));
      printPositions(rows);
    } catch (err) {
      console.log("  failed: " + err.message);
    }
  }

  console.log("\nCLOB collateral for " + PM_ACCOUNT_ADDRESS);
  for (const pair of SIGNATURE_TYPES) {
    const id = pair[0];
    const name = pair[1];
    try {
      const body = await clobCollateral(id, PM_ACCOUNT_ADDRESS);
      console.log("  " + id + " " + name + "  balance " + formatUnits(body.balance || "0", 6) + " pUSD");
    } catch (err) {
      console.log("  " + id + " " + name + "  " + err.message);
    }
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
