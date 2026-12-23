/**
 * Send today's late notification to everyone who is late today, once.
 *
 * For the day the quote notifications are released. After that the server
 * sends them itself as each late punch arrives, so this is not needed again.
 *
 *   node scripts/notify-late-today.js                        list only, local database
 *   node scripts/notify-late-today.js --send                 send, local database
 *   node scripts/notify-late-today.js --production           list only, live database
 *   node scripts/notify-late-today.js --production --send    send to real employees
 *
 * Running it twice does not send anyone a second message.
 */
require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const { localDateString } = require("../utils/timezone");

const send = process.argv.includes("--send");
const production = process.argv.includes("--production");

const uri = production
  ? process.env.MONGODB_URI
  : process.env.LOCAL_MONGODB_URI ||
    "mongodb://127.0.0.1:27018/leave-management-dev";

(async () => {
  if (!uri) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });

  const { notifyEveryoneLateOn } = require("../services/lateArrivalNotifier");
  const date = localDateString(new Date());
  const results = await notifyEveryoneLateOn({ date, dryRun: !send });

  console.log(
    `${date}, ${production ? "LIVE" : "local"} database, ${send ? "sending" : "list only"}`
  );
  const counts = {};
  for (const { name, employeeId, outcome } of results) {
    counts[outcome] = (counts[outcome] || 0) + 1;
    if (outcome !== "on_time" && outcome !== "no_punch")
      console.log(`  ${employeeId}  ${name}: ${outcome}`);
  }
  console.log(counts);
  await mongoose.disconnect();
  process.exit(0);
})().catch((error) => {
  console.error("Failed:", error.message);
  process.exit(1);
});
