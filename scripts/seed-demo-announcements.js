/**
 * Sample posts for the announcements board, so its design can be checked
 * locally with something on it. Local only: refuses any database that is not
 * on this machine, so it can never write to the shared Atlas cluster.
 *
 *   npm run seed:announcements
 *
 * Replaces the sample posts it made before (matched by title) and leaves every
 * other post alone. Run seed-demo-accounts.js first: the posts are written by
 * the demo admin and read and reacted to by the other local accounts.
 */
require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const User = require("../models/User");
require("../models/Company");
const Announcement = require("../models/Announcement");

const URI =
  process.env.LOCAL_MONGODB_URI ||
  "mongodb://127.0.0.1:27018/leave-management-dev";

const isLocal = (uri) => {
  try {
    const host = new URL(uri.replace(/^mongodb(\+srv)?:/, "http:")).hostname;
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  } catch {
    return false;
  }
};

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ago: how long before now it was posted. reads/reacts: how many of the other
// accounts have read it / reacted (taken in order, so the numbers vary).
const POSTS = [
  {
    title: "Office closed on Friday for the year-end shutdown",
    category: "urgent",
    pinned: true,
    ago: 3 * HOUR,
    expiresIn: 6 * DAY,
    reads: 2,
    reacts: ["👍", "👀"],
    body: "The office will be closed this Friday for the year-end shutdown.\n\nPlease make sure any pending leave requests are submitted by Thursday 5 pm so managers can approve them before the break. Remote access stays on for anyone covering support.\n\nThanks for a great year, everyone.",
  },
  {
    title: "Updated work-from-home policy starts in January",
    category: "policy",
    pinned: true,
    ago: 2 * DAY,
    reads: 3,
    reacts: ["👍", "👍", "❤️"],
    body: "From 1 January everyone can work from home up to three days a week.\n\nWhat changes:\n- Start and end your WFH session in the app so your hours are recorded.\n- Tuesdays and Thursdays are office days for every team.\n- Ask your manager first for more than three WFH days in one week.\n\nThe full policy is in the employee handbook. Reply to HR with any questions.",
  },
  {
    title: "Team dinner next Thursday",
    category: "event",
    ago: 5 * HOUR,
    reads: 1,
    reacts: ["🎉", "🎉", "❤️"],
    body: "Join us for the team dinner next Thursday at 7 pm. The venue is a 10-minute walk from the office.\n\nPlease tell HR about any dietary needs by Monday.",
  },
  {
    title: "Welcome our new engineers",
    category: "celebration",
    ago: 26 * HOUR,
    reads: 3,
    reacts: ["🎉", "👏", "❤️", "🚀"],
    body: "Please give a warm welcome to the two engineers joining the platform team this week. Say hello when you see them in the office.",
  },
  {
    title: "New leave balance view in the app",
    category: "update",
    ago: 3 * DAY,
    reads: 2,
    reacts: ["🚀", "👍"],
    body: "You can now see every leave type, what you have used and what is left, straight from your dashboard. Requests also show their approval status as they move.",
  },
  {
    title: "Payroll documents for HR review",
    category: "general",
    audience: "admins",
    ago: 4 * DAY,
    reads: 1,
    reacts: ["👀"],
    body: "December payroll documents are ready for review in Document Studio. Please sign off by the 28th so salaries go out on time.",
  },
  {
    title: "Quarterly town hall recording is up",
    category: "general",
    ago: 9 * DAY,
    reads: 3,
    reacts: ["👍"],
    body: "If you missed the town hall, the recording and the slides are in the shared drive under Company > Town halls.",
  },
  {
    title: "Fire drill on Wednesday morning",
    category: "event",
    ago: 12 * DAY,
    reads: 2,
    reacts: [],
    body: "There will be a short fire drill on Wednesday at 10:30 am. Please leave by the nearest exit and gather at the car park.",
  },
];

(async () => {
  if (!isLocal(URI)) {
    console.error("Refusing to seed: the database is not on this machine.");
    process.exit(1);
  }
  await mongoose.connect(URI);

  const admin = await User.findOne({ email: "demo.admin@example.com" });
  if (!admin) {
    console.error("Run scripts/seed-demo-accounts.js first.");
    process.exit(1);
  }
  const others = await User.find({
    company: admin.company,
    _id: { $ne: admin._id },
    status: "active",
  }).limit(4);

  await Announcement.deleteMany({
    company: admin.company,
    title: { $in: POSTS.map((p) => p.title) },
  });

  const now = Date.now();
  for (const p of POSTS) {
    const created = new Date(now - p.ago);
    const doc = new Announcement({
      company: admin.company,
      author: admin._id,
      authorName: admin.name,
      title: p.title,
      body: p.body,
      category: p.category,
      audience: p.audience || "all",
      pinned: !!p.pinned,
      expiresAt: p.expiresIn ? new Date(now + p.expiresIn) : undefined,
      reads: others.slice(0, p.reads).map((u) => u._id),
      reactions: p.reacts
        .slice(0, others.length)
        .map((emoji, i) => ({ user: others[i]._id, emoji })),
      createdAt: created,
      updatedAt: created,
    });
    await doc.save({ timestamps: false });
  }
  console.log(`posted ${POSTS.length} sample announcements`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
