/**
 * disciplineQuotes.js
 * -------------------
 * Quotes on discipline, time and habit for the late-arrival notification.
 *
 * They are read from public quote collections on the web and kept in memory
 * for a day. Those collections cover every subject, so only quotes that are
 * actually about discipline or time are kept, and anything on death, religion,
 * politics or insults is dropped: this text reaches an employee under the
 * company's name.
 *
 * The list below is always part of the pool, so a notification has a quote
 * even when the web is unreachable. Nothing here throws, and nothing about an
 * employee is ever sent out: the requests are plain downloads.
 */

const axios = require("axios");

const SOURCES = [
  "https://raw.githubusercontent.com/quotable-io/data/master/data/quotes.json",
  "https://raw.githubusercontent.com/dwyl/quotes/main/quotes.json",
];

const REFRESH_MS = 24 * 60 * 60 * 1000;
/** After a failed download, how long before the web is tried again. */
const RETRY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 8000;
const MAX_LENGTH = 150;

const BUILT_IN = [
  { text: "Discipline is the bridge between goals and accomplishment.", author: "Jim Rohn" },
  { text: "Lost time is never found again.", author: "Benjamin Franklin" },
  { text: "Better three hours too soon than a minute too late.", author: "William Shakespeare" },
  { text: "Punctuality is the politeness of kings.", author: "Louis XVIII" },
  { text: "You may delay, but time will not.", author: "Benjamin Franklin" },
  { text: "Time is what we want most, but what we use worst.", author: "William Penn" },
  { text: "The key is in not spending time, but in investing it.", author: "Stephen R. Covey" },
];

const ON_TOPIC =
  /\b(disciplined?|punctual(ity)?|habits?|perseverance|persistence|diligen(ce|t)|procrastinat\w*|wast(e|ing) time|lost time)\b/i;
const OFF_TOPIC =
  /\b(die|dying|death|dead|kill\w*|war|god|religio\w*|sin|damn|hell|fools?|stupid\w*|losers?|sex\w*|drunk|politic\w*|democracy|arboreal|thinking a thing wrong|critical about|buddha|augustine)\b/i;

const keyOf = (text) => text.toLowerCase().replace(/[^a-z]/g, "");

/** Keep the usable quotes out of one downloaded collection. */
function selectQuotes(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => ({
      text: String(row?.content || row?.text || "").trim(),
      author: String(row?.author || "").trim(),
    }))
    .filter(
      ({ text, author }) =>
        text &&
        author &&
        text.length <= MAX_LENGTH &&
        ON_TOPIC.test(text) &&
        !OFF_TOPIC.test(`${text} ${author}`)
    );
}

function dedupe(quotes) {
  const seen = new Map();
  for (const quote of quotes) {
    const key = keyOf(quote.text);
    if (!seen.has(key)) seen.set(key, quote);
  }
  return [...seen.values()];
}

let pool = BUILT_IN;
let nextRefresh = 0;
let inFlight = null;

async function refresh() {
  const results = await Promise.allSettled(
    SOURCES.map((url) =>
      axios.get(url, { timeout: TIMEOUT_MS, maxContentLength: 5 * 1024 * 1024 })
    )
  );
  const fromWeb = results.flatMap((r) =>
    r.status === "fulfilled" ? selectQuotes(r.value.data) : []
  );

  if (fromWeb.length) {
    pool = dedupe([...BUILT_IN, ...fromWeb]);
    nextRefresh = Date.now() + REFRESH_MS;
  } else {
    // Keep whatever was loaded before; yesterday's quotes are still quotes.
    nextRefresh = Date.now() + RETRY_MS;
    console.warn("Discipline quotes: web sources unavailable, using the saved list");
  }
}

/** Every quote available right now, refreshed from the web once a day. */
async function getQuotes() {
  if (Date.now() >= nextRefresh) {
    inFlight = inFlight || refresh().finally(() => (inFlight = null));
    await inFlight;
  }
  return pool;
}

/**
 * The quote for one person's nth late day in a row.
 *
 * Stepping through the pool by streak day means consecutive days never repeat
 * a quote, and starting each person elsewhere means two late colleagues do not
 * usually read the same one.
 */
async function quoteFor(userId, streakDays) {
  const quotes = await getQuotes();
  let seed = 0;
  for (const char of String(userId)) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  return quotes[(seed + streakDays) % quotes.length];
}

module.exports = { getQuotes, quoteFor, selectQuotes, BUILT_IN };
