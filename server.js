// findvice server — fetches news + market data per category, calls Claude.
// Start with: node server.js — then open http://localhost:3000

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";

const PORT = process.env.PORT || 3000;

// ---------- Load .env (only when running locally) ----------
let envFromFile = {};
const envPath = new URL("./.env", import.meta.url);
if (existsSync(envPath)) {
  envFromFile = Object.fromEntries(
    readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.startsWith("#"))
      .map((line) => {
        const eq = line.indexOf("=");
        return [line.slice(0, eq).trim(), line.slice(eq + 1).trim()];
      })
  );
}
// In production, the API key comes from process.env (set in Render dashboard).
// Locally, it comes from .env. Prefer process.env if it's a real value.
const apiKey =
  (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.length > 10)
    ? process.env.ANTHROPIC_API_KEY
    : envFromFile.ANTHROPIC_API_KEY;
if (!apiKey || apiKey.startsWith("paste-")) {
  console.error("No API key in .env.");
  process.exit(1);
}

// ---------- Categories: news query + which market data to show ----------
const CATEGORIES = {
  markets: {
    label: "Markets",
    query: "stock market OR S&P 500 OR Nasdaq OR Dow Jones",
    market: {
      type: "yahoo",
      symbols: [
        { symbol: "^GSPC", name: "S&P 500", desc: "500 largest US companies — main barometer of the US market" },
        { symbol: "^IXIC", name: "Nasdaq", desc: "Tech-heavy index of ~3,000 stocks" },
        { symbol: "^DJI", name: "Dow Jones", desc: "30 blue-chip US giants" },
      ],
    },
  },
  crypto: {
    label: "Crypto",
    query: "bitcoin OR ethereum OR cryptocurrency",
    market: {
      type: "coingecko",
      coins: [
        { id: "bitcoin", name: "Bitcoin (BTC)", desc: "The original cryptocurrency — often called digital gold" },
        { id: "ethereum", name: "Ethereum (ETH)", desc: "Programmable blockchain — powers smart contracts and DeFi" },
        { id: "solana", name: "Solana (SOL)", desc: "Fast, cheap-transaction blockchain — Ethereum alternative" },
      ],
    },
  },
  funds: {
    label: "Funds & ETFs",
    query: "ETF OR mutual fund OR index fund OR hedge fund",
    market: {
      type: "yahoo",
      symbols: [
        { symbol: "SPY", name: "SPY", desc: "ETF tracking the S&P 500 — buy 'the whole market' in one share" },
        { symbol: "QQQ", name: "QQQ", desc: "ETF tracking the Nasdaq-100 — concentrated tech bet" },
        { symbol: "VOO", name: "VOO", desc: "Vanguard's S&P 500 ETF — same idea as SPY, lower fees" },
      ],
    },
  },
  tech: {
    label: "Tech Stocks",
    query: "tech stocks OR AI stocks OR semiconductor OR Nvidia OR Apple",
    market: {
      type: "yahoo",
      symbols: [
        { symbol: "NVDA", name: "Nvidia", desc: "Makes GPUs that power AI — the AI-boom poster child" },
        { symbol: "AAPL", name: "Apple", desc: "iPhone maker; world's most valuable company" },
        { symbol: "MSFT", name: "Microsoft", desc: "Windows, Office, Azure cloud, OpenAI investor" },
        { symbol: "GOOGL", name: "Alphabet", desc: "Google's parent: Search, YouTube, Android, Gemini AI" },
      ],
    },
  },
  energy: {
    label: "Energy",
    query: "oil prices OR energy stocks OR OPEC OR natural gas",
    market: {
      type: "yahoo",
      symbols: [
        { symbol: "CL=F", name: "Crude Oil (WTI)", desc: "Price per barrel — drives gas prices and inflation" },
        { symbol: "XLE", name: "XLE", desc: "ETF of major US energy stocks (Exxon, Chevron, etc.)" },
        { symbol: "XOM", name: "ExxonMobil", desc: "Largest US oil & gas company" },
      ],
    },
  },
  realestate: {
    label: "Real Estate",
    query: "housing market OR mortgage rates OR real estate",
    market: {
      type: "yahoo",
      symbols: [
        { symbol: "VNQ", name: "VNQ", desc: "ETF of US Real Estate Investment Trusts (REITs)" },
        { symbol: "^TNX", name: "10Y Treasury Yield", desc: "Bond yield that drives US mortgage rates" },
      ],
    },
  },
};

const xmlParser = new XMLParser();

// ---------- Fetch headlines + sources from Google News RSS ----------
async function fetchNews(category) {
  const cat = CATEGORIES[category];
  const q = encodeURIComponent(cat.query + " when:1d");
  const url = `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`;

  const res = await fetch(url);
  const xml = await res.text();
  const parsed = xmlParser.parse(xml);
  const items = parsed.rss?.channel?.item ?? [];

  const cleaned = items
    .map((it) => ({
      title: String(it.title ?? "").replace(/ - [^-]+$/, "").trim(),
      source: String(it.source ?? "").trim(),
    }))
    .filter((x) => {
      if (x.title.length < 15) return false;
      if (/^[A-Z_]+$/.test(x.title)) return false;
      return true;
    })
    .slice(0, 10);

  const headlines = cleaned.map((x) => x.title);
  const sources = [...new Set(cleaned.map((x) => x.source).filter(Boolean))];
  return { headlines, sources };
}

// ---------- Market data: Yahoo Finance chart endpoint ----------
async function fetchYahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?interval=1d&range=5d`;
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  if (!res.ok) throw new Error(`Yahoo ${symbol} HTTP ${res.status}`);
  const data = await res.json();
  const meta = data.chart?.result?.[0]?.meta;
  if (!meta) throw new Error(`No data for ${symbol}`);
  const price = meta.regularMarketPrice;
  const prev = meta.chartPreviousClose ?? meta.previousClose;
  const change = price - prev;
  const changePct = (change / prev) * 100;
  return { price, change, changePct };
}

// ---------- Market data: CoinGecko ----------
async function fetchCoinGecko(ids) {
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(
    ","
  )}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
  return await res.json();
}

async function fetchMarketData(category) {
  const cfg = CATEGORIES[category].market;
  if (!cfg) return [];

  if (cfg.type === "yahoo") {
    const results = await Promise.all(
      cfg.symbols.map(async (sym) => {
        try {
          const q = await fetchYahooQuote(sym.symbol);
          return { name: sym.name, desc: sym.desc, ...q };
        } catch (e) {
          console.error("Yahoo fetch failed:", sym.symbol, e.message);
          return null;
        }
      })
    );
    return results.filter(Boolean);
  }

  if (cfg.type === "coingecko") {
    try {
      const ids = cfg.coins.map((c) => c.id);
      const data = await fetchCoinGecko(ids);
      return cfg.coins
        .filter((c) => data[c.id])
        .map((c) => ({
          name: c.name,
          desc: c.desc,
          price: data[c.id].usd,
          change: null,
          changePct: data[c.id].usd_24h_change ?? 0,
        }));
    } catch (e) {
      console.error("CoinGecko fetch failed:", e.message);
      return [];
    }
  }
  return [];
}

// ---------- Ask Claude for commentary ----------
async function getCommentary(categoryLabel, headlines, marketData) {
  const marketSection =
    marketData.length > 0
      ? "\n\nCurrent market snapshot:\n" +
        marketData
          .map(
            (m) =>
              `- ${m.name}: ${m.price.toFixed(2)} (${
                m.changePct >= 0 ? "+" : ""
              }${m.changePct.toFixed(2)}%)`
          )
          .join("\n")
      : "";

  const systemPrompt = `You are a friendly financial news explainer for a curious beginner investor. \
You will be given today's top headlines for a category (${categoryLabel}), and possibly a current market snapshot. Write a briefing that:

1. Identifies the 2-3 most important THEMES across the headlines (not a list of every headline).
2. Explains them in plain English — no jargon without a one-line definition.
3. If a market snapshot is provided, weave the actual numbers into your explanation where it adds value (e.g., "with the S&P 500 down 1.2% today, ...").
4. Ends with ONE interesting takeaway or pattern worth thinking about.

Use markdown formatting. Tone: friendly, curious, like a smart friend explaining over coffee. \
Around 3 short paragraphs total.
End with this exact line on its own: "*Not financial advice. For learning and entertainment only.*"`;

  const userPrompt = `Category: ${categoryLabel}\n\nToday's top headlines:\n\n${headlines
    .map((h, i) => `${i + 1}. ${h}`)
    .join("\n")}${marketSection}`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 900,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.content[0].text;
}

// ---------- Build the briefing ----------
async function buildBriefing(category) {
  const cat = CATEGORIES[category];
  const [newsResult, marketData] = await Promise.all([
    fetchNews(category),
    fetchMarketData(category),
  ]);
  const { headlines, sources } = newsResult;

  if (headlines.length === 0) {
    return {
      category: cat.label,
      sources: [],
      commentary: "No headlines found for this category today. Try another one.",
      marketData,
    };
  }
  const commentary = await getCommentary(cat.label, headlines, marketData);
  return { category: cat.label, sources, commentary, marketData };
}

// ---------- HTTP server ----------
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/") {
      const html = readFileSync(new URL("./index.html", import.meta.url));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    // PWA: manifest, service worker, icons
    const STATIC_FILES = {
      "/manifest.json": "application/manifest+json",
      "/service-worker.js": "application/javascript",
      "/icon-192.png": "image/png",
      "/icon-512.png": "image/png",
      "/icon-180.png": "image/png",
    };
    if (req.method === "GET" && STATIC_FILES[url.pathname]) {
      const filePath = new URL("." + url.pathname, import.meta.url);
      if (existsSync(filePath)) {
        const body = readFileSync(filePath);
        res.writeHead(200, { "content-type": STATIC_FILES[url.pathname] });
        res.end(body);
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/api/categories") {
      const list = Object.entries(CATEGORIES).map(([id, c]) => ({
        id,
        label: c.label,
      }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(list));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/briefing") {
      const category = url.searchParams.get("category");
      if (!CATEGORIES[category]) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unknown category" }));
        return;
      }
      console.log(`[${new Date().toISOString()}] Briefing: ${category}`);
      const briefing = await buildBriefing(category);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(briefing));
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  } catch (err) {
    console.error("Server error:", err);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
  }
});

server.listen(PORT, () => {
  console.log(`\nfindvice running at http://localhost:${PORT}`);
  console.log("Press Ctrl+C to stop.\n");
});
