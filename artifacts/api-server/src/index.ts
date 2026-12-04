import app from "./app";
import { logger } from "./lib/logger";
import { setupDatabase } from "./lib/setup-db";

const rawPort = process.env["PORT"] ?? "3000";
const port = Number(rawPort);

if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

setupDatabase()
  .then(() => {
    app.listen(port, (err) => {
      if (err) {
        logger.error({ err }, "Error listening on port");
        process.exit(1);
      }
      logger.info({ port }, "Server listening");
    });
  })
  .catch((err) => {
    const errorText =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const safeErrorText = errorText.replace(
      /postgres(?:ql)?:\/\/[^\s"'<>]+/gi,
      "[redacted PostgreSQL URL]",
    );
    console.error(`DATABASE_SETUP_FAILURE ${safeErrorText}`);
    logger.error({ err }, "Failed to setup database, exiting");
    process.exit(1);
  });
