const path = require("path");

/**
 * Where uploaded files are kept on disk.
 *
 * A Railway container's filesystem is replaced on every deploy, so in
 * production DATA_DIR must point at a mounted volume (for example /data) or
 * every profile picture and Employee Voice attachment disappears with the next
 * release. Railway allows one volume per service, which is why everything sits
 * under this single root. Unset, it is the backend folder itself, so local
 * development keeps its existing files where they are.
 */
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "..");

const isRailway = !!(
  process.env.RAILWAY_ENVIRONMENT_NAME ||
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.RAILWAY_PROJECT_ID
);

if (isRailway && !process.env.DATA_DIR) {
  console.warn(
    "DATA_DIR is not set: uploaded files are on the container disk and will be lost on the next deploy. Mount a Railway volume and set DATA_DIR to its path."
  );
}

module.exports = {
  dataDir,
  // Public profile pictures, served at /uploads/profiles.
  profilesDir: path.join(dataDir, "uploads", "profiles"),
  // Confidential Employee Voice attachments. Never statically served.
  voiceDir: path.join(dataDir, "storage", "voice"),
  // Attachments saved before storage moved out of the public uploads folder.
  legacyVoiceDir: path.join(dataDir, "uploads", "voice"),
};
