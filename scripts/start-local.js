/**
 * Starts the API against the local dev database instead of the one in .env,
 * so local testing (and the schedulers that run with the server) never write
 * to the shared Atlas cluster. dotenv never overrides a variable that is
 * already set, so setting it here wins over .env.
 *
 *   npm run start:local
 */
process.env.MONGODB_URI =
  process.env.LOCAL_MONGODB_URI ||
  "mongodb://127.0.0.1:27018/leave-management-dev";
console.log("Using the local database:", process.env.MONGODB_URI);
require("../server.js");
