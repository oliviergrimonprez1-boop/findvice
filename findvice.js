// findvice — fetches today's top financial headlines and asks Claude for
// plain-English commentary. Run with: node findvice.js

import { readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";

// ---------- 1. Load the API key from .env ----------
const env = Object.fromEntries(
  readFileSync(new URL("./.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => {
      const eq = line.indexOf("=");
      return [line.slice(0, eq).trim(), line.slice(eq + 1).trim()];
    })
);
const apiKey = env.ANTHROPIC_API_KEY;
if (!apiKey || apiKey.startsWith("paste-")) {
  console.error("No API key in .env.");
  process.exit(1);
}

// ---------- 2. Fetch today's financial headlines from Google News RSS ----------
console.log("Fetching today's financial headlines...");

const FEED_URL =
  "https://news.google.com/rss/search?q=finance+OR+markets+OR+stocks+when:1d&hl=en-US&gl=US&ceid=US:en";

const rssRes = await fetch(FEED_URL);
const rssXml = await rssRes.text();

const parser = new XMLParser();
const parsed = parser.parse(rssXml);
const items = parsed.rss?.channel?.item ?? [];

const headlines = items.slice(0, 8).map((it) => {
  // Google News titles look like "Headline text - SourceName" — trim the source
  const raw = String(it.title ?? "");
  return raw.replace(/ - [^-]+$/, "").trim();
});

if (headlines.length === 0) {
  console.error("No headlines returned from the feed.");
  process.exit(1);
}

console.log(`Got ${headlines.length} headlines. Asking Claude for commentary...\n`);

// ---------- 3. Ask Claude to write the commentary ----------
const systemPrompt = `You are a friendly financial news explainer for a curious beginner. \
You will be given today's top financial headlines. Write a briefing that:

1. Identifies the 2-3 most important THEMES across the headlines (not a list of every headline).
2. Explains those themes in plain English, assuming the reader is new to finance — no jargon without a one-line definition.
3. Ends with ONE interesting takeaway or pattern worth thinking about.

Tone: friendly, curious, like a smart friend explaining over coffee. Around 3 short paragraphs.
End with this exact line on its own: "Not financial advice. For learning and entertainment only."`;

const userPrompt = `Today's top financial headlines:\n\n${headlines
  .map((h, i) => `${i + 1}. ${h}`)
  .join("\n")}`;

const apiRes = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  },
  body: JSON.stringify({
    model: "claude-sonnet-4-6",
    max_tokens: 800,
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
  }),
});

const apiData = await apiRes.json();
if (apiData.error) {
  console.error("API error:", apiData.error.message);
  process.exit(1);
}

const commentary = apiData.content[0].text;

// ---------- 4. Print it nicely ----------
const today = new Date().toLocaleDateString("en-US", {
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
});

const line = "=".repeat(60);
console.log(line);
console.log(`  findvice  ·  ${today}`);
console.log(line);
console.log("\nTODAY'S HEADLINES");
console.log("-----------------");
headlines.forEach((h, i) => console.log(`${i + 1}. ${h}`));
console.log("\nCOMMENTARY");
console.log("----------");
console.log(commentary);
console.log("\n" + line);
