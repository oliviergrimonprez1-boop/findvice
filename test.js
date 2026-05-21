// Quick test: send one message to Claude and print the reply.
// Run with: node test.js
import { readFileSync } from "node:fs";

// Load .env manually (so it overrides whatever is in the parent shell)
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
  console.error("No API key found in .env. Open the file and paste your key.");
  process.exit(1);
}

const response = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  },
  body: JSON.stringify({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 60,
    messages: [
      { role: "user", content: "Say hello to Olivier in exactly 8 words." },
    ],
  }),
});

const data = await response.json();

if (data.error) {
  console.error("API error:", data.error.message);
  process.exit(1);
}

console.log("Claude replied:", data.content[0].text);
