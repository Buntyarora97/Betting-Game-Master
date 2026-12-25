import { pgTable, serial, integer, text, timestamp } from "drizzle-orm/pg-core";

export const emailOtpChallengesTable = pgTable("email_otp_challenges", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().unique(),
  email: text("email").notNull(),
  otpHash: text("otp_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull().defaultNow(),
});
