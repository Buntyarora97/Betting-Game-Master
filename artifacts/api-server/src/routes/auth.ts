import { Router } from "express";
import { db } from "@workspace/db";
import {
  usersTable,
  walletsTable,
  adminUsersTable,
  emailOtpChallengesTable,
} from "@workspace/db";
import { and, eq, lte, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  hashPassword,
  comparePassword,
  generateAccessToken,
  generateRefreshToken,
  generateReferralCode,
  generateOtp,
  verifyRefreshToken,
} from "../lib/auth.js";
import { EmailConfigurationError, sendMpinResetEmail } from "../lib/email.js";
import { logger } from "../lib/logger.js";

const router = Router();
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

function hashMpinOtp(userId: number, otp: string): string {
  return createHmac("sha256", process.env.SESSION_SECRET!)
    .update(`${userId}:${otp}`)
    .digest("hex");
}

function otpMatches(userId: number, otp: string, expectedHash: string): boolean {
  const submittedHash = Buffer.from(hashMpinOtp(userId, otp), "hex");
  const storedHash = Buffer.from(expectedHash, "hex");
  return submittedHash.length === storedHash.length && timingSafeEqual(submittedHash, storedHash);
}

const genericOtpMessage = "If the mobile number and email match an account, a reset code has been sent.";

// POST /auth/register
router.post("/auth/register", async (req, res): Promise<void> => {
  try {
    const { mobile, name, mpin, referralCode } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!mobile || !name || !mpin || !email) {
      res.status(400).json({ message: "name, 10-digit mobile, email, and 6-digit MPIN are required", success: false });
      return;
    }

    if (typeof mpin !== "string" || !/^\d{6}$/.test(mpin)) {
      res.status(400).json({ message: "MPIN must be 6 digits", success: false });
      return;
    }

    if (mobile.length !== 10 || !/^\d+$/.test(mobile)) {
      res.status(400).json({ message: "Mobile must be 10 digits", success: false });
      return;
    }

    const existing = await db.select().from(usersTable).where(eq(usersTable.mobile, mobile));
    if (existing.length > 0) {
      res.status(409).json({ message: "Mobile already registered", success: false });
      return;
    }

    const newReferralCode = generateReferralCode();
    const mpinHash = hashPassword(mpin);

    let referredById: number | undefined;
    if (referralCode) {
      const [referrer] = await db.select().from(usersTable).where(eq(usersTable.referralCode, referralCode));
      if (referrer) referredById = referrer.id;
    }

    const [user] = await db.insert(usersTable).values({
      mobile,
      name,
      email,
      mpinHash,
      referralCode: newReferralCode,
      referredBy: referredById,
      isVerified: true,
      walletBalance: referredById ? "25" : "0",
    }).returning();

    await db.insert(walletsTable).values({
      userId: user.id,
      balance: referredById ? "25" : "0",
    });

    const accessToken = generateAccessToken({ id: user.id });
    const refreshToken = generateRefreshToken({ id: user.id });
    await db.update(usersTable).set({ refreshToken }).where(eq(usersTable.id, user.id));

    res.status(201).json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        mobile: user.mobile,
        referralCode: user.referralCode,
        kycStatus: user.kycStatus,
        isBlocked: user.isBlocked,
        walletBalance: Number(user.walletBalance),
        createdAt: user.createdAt,
      },
    });
  } catch (err: any) {
    logger.error({ err }, "Register error");
    res.status(500).json({ message: err?.message || "Registration failed", success: false });
  }
});

// POST /auth/login
router.post("/auth/login", async (req, res): Promise<void> => {
  try {
    const { mobile, mpin } = req.body;
    if (!mobile || !mpin) {
      res.status(400).json({ message: "mobile and mpin required", success: false });
      return;
    }
    if (typeof mobile !== "string" || !/^\d{10}$/.test(mobile) || typeof mpin !== "string" || !/^\d{6}$/.test(mpin)) {
      res.status(400).json({ message: "Enter a 10-digit mobile number and 6-digit MPIN", success: false });
      return;
    }

    const [user] = await db.select().from(usersTable).where(eq(usersTable.mobile, mobile));
    if (!user) {
      res.status(401).json({ message: "Invalid credentials", success: false });
      return;
    }

    if (user.isBlocked) {
      res.status(403).json({ message: "Account is blocked", success: false });
      return;
    }

    if (!comparePassword(mpin, user.mpinHash)) {
      res.status(401).json({ message: "Invalid MPIN", success: false });
      return;
    }

    const accessToken = generateAccessToken({ id: user.id });
    const refreshToken = generateRefreshToken({ id: user.id });
    await db.update(usersTable).set({ refreshToken }).where(eq(usersTable.id, user.id));

    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        mobile: user.mobile,
        referralCode: user.referralCode,
        kycStatus: user.kycStatus,
        isBlocked: user.isBlocked,
        walletBalance: Number(user.walletBalance),
        createdAt: user.createdAt,
      },
    });
  } catch (err: any) {
    logger.error({ err }, "Login error");
    res.status(500).json({ message: err?.message || "Login failed", success: false });
  }
});

// POST /auth/request-mpin-reset
router.post("/auth/request-mpin-reset", async (req, res): Promise<void> => {
  try {
    const { mobile } = req.body;
    const email = normalizeEmail(req.body.email);
    if (typeof mobile !== "string" || !/^\d{10}$/.test(mobile) || !email) {
      res.status(400).json({ message: "Enter the registered 10-digit mobile number and a valid email.", success: false });
      return;
    }

    const [user] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(eq(usersTable.mobile, mobile), sql`LOWER(${usersTable.email}) = ${email}`))
      .limit(1);
    if (!user) {
      res.json({ message: genericOtpMessage, success: true });
      return;
    }

    const now = new Date();
    const otp = generateOtp();
    const otpHash = hashMpinOtp(user.id, otp);
    const [challenge] = await db
      .insert(emailOtpChallengesTable)
      .values({
        userId: user.id,
        email,
        otpHash,
        expiresAt: new Date(now.getTime() + 10 * 60_000),
        attempts: 0,
        lastSentAt: now,
      })
      .onConflictDoUpdate({
        target: emailOtpChallengesTable.userId,
        set: {
          email,
          otpHash,
          expiresAt: new Date(now.getTime() + 10 * 60_000),
          attempts: 0,
          lastSentAt: now,
        },
        setWhere: lte(emailOtpChallengesTable.lastSentAt, new Date(now.getTime() - 60_000)),
      })
      .returning({ userId: emailOtpChallengesTable.userId });

    if (!challenge) {
      res.json({ message: genericOtpMessage, success: true });
      return;
    }

    try {
      await sendMpinResetEmail(email, otp);
    } catch (error: any) {
      await db
        .update(emailOtpChallengesTable)
        .set({ otpHash: "0".repeat(64), attempts: 5 })
        .where(and(
          eq(emailOtpChallengesTable.userId, user.id),
          eq(emailOtpChallengesTable.otpHash, otpHash),
        ));
      if (error instanceof EmailConfigurationError) {
        logger.error("MPIN recovery email sender is not configured");
        res.status(503).json({
          message: "Email recovery is not configured. Contact an administrator.",
          success: false,
        });
        return;
      }
      logger.error({ errorName: error?.name || "UnknownError" }, "MPIN recovery email delivery failed");
      res.status(502).json({
        message: "Could not send the reset email. Try again later or contact an administrator.",
        success: false,
      });
      return;
    }

    res.json({ message: genericOtpMessage, success: true });
  } catch (err: any) {
    logger.error({ err }, "MPIN recovery request failed");
    res.status(500).json({ message: "Could not request a reset code.", success: false });
  }
});

// POST /auth/reset-mpin — confirm the email OTP and set a new MPIN atomically.
router.post("/auth/reset-mpin", async (req, res): Promise<void> => {
  try {
    const { mobile, otp, newMpin } = req.body;
    const email = normalizeEmail(req.body.email);
    if (
      typeof mobile !== "string" ||
      !/^\d{10}$/.test(mobile) ||
      !email ||
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp) ||
      typeof newMpin !== "string" ||
      !/^\d{6}$/.test(newMpin)
    ) {
      res.status(400).json({ message: "Enter a valid mobile, email, 6-digit code, and new 6-digit MPIN.", success: false });
      return;
    }

    const [user] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(eq(usersTable.mobile, mobile), sql`LOWER(${usersTable.email}) = ${email}`))
      .limit(1);
    if (!user) {
      res.status(400).json({ message: "Invalid or expired reset code.", success: false });
      return;
    }

    const resetResult = await db.transaction(async (tx) => {
      const [challenge] = await tx
        .select()
        .from(emailOtpChallengesTable)
        .where(eq(emailOtpChallengesTable.userId, user.id))
        .for("update");

      if (!challenge || challenge.email !== email) return "invalid" as const;
      if (challenge.expiresAt.getTime() <= Date.now() || challenge.attempts >= 5) {
        await tx.delete(emailOtpChallengesTable).where(eq(emailOtpChallengesTable.userId, user.id));
        return "invalid" as const;
      }

      if (!otpMatches(user.id, otp, challenge.otpHash)) {
        const attempts = challenge.attempts + 1;
        if (attempts >= 5) {
          await tx.delete(emailOtpChallengesTable).where(eq(emailOtpChallengesTable.userId, user.id));
        } else {
          await tx
            .update(emailOtpChallengesTable)
            .set({ attempts })
            .where(eq(emailOtpChallengesTable.userId, user.id));
        }
        return "invalid" as const;
      }

      const [currentUser] = await tx
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(and(
          eq(usersTable.id, user.id),
          eq(usersTable.mobile, mobile),
          sql`LOWER(${usersTable.email}) = ${email}`,
        ))
        .for("update");
      if (!currentUser) {
        await tx.delete(emailOtpChallengesTable).where(eq(emailOtpChallengesTable.userId, user.id));
        return "invalid" as const;
      }

      await tx
        .update(usersTable)
        .set({ mpinHash: hashPassword(newMpin), refreshToken: null })
        .where(eq(usersTable.id, user.id));
      await tx.delete(emailOtpChallengesTable).where(eq(emailOtpChallengesTable.userId, user.id));
      return "ok" as const;
    });

    if (resetResult !== "ok") {
      res.status(400).json({ message: "Invalid or expired reset code.", success: false });
      return;
    }

    res.json({ message: "MPIN reset successfully. Sign in with your new MPIN.", success: true });
  } catch (err: any) {
    logger.error({ err }, "MPIN recovery confirmation failed");
    res.status(500).json({ message: "Could not reset the MPIN.", success: false });
  }
});

// Keep old clients from treating an OTP as verified without a reset.
router.post("/auth/verify-otp", async (_req, res): Promise<void> => {
  res.status(410).json({
    message: "Use the email OTP reset flow to verify the code and set a new MPIN.",
    success: false,
  });
});

// POST /auth/refresh-token
router.post("/auth/refresh-token", async (req, res): Promise<void> => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      res.status(400).json({ message: "refreshToken required", success: false });
      return;
    }
    const decoded = verifyRefreshToken(refreshToken);
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, decoded.id));
    if (!user || user.refreshToken !== refreshToken) {
      res.status(401).json({ message: "Refresh session is no longer valid", success: false });
      return;
    }
    const newAccessToken = generateAccessToken({ id: user.id });
    const nextRefreshToken = generateRefreshToken({ id: user.id });
    await db.update(usersTable).set({ refreshToken: nextRefreshToken }).where(eq(usersTable.id, user.id));
    res.json({
      accessToken: newAccessToken,
      refreshToken: nextRefreshToken,
      user: {
        id: user.id,
        name: user.name,
        mobile: user.mobile,
        referralCode: user.referralCode,
        kycStatus: user.kycStatus,
        isBlocked: user.isBlocked,
        walletBalance: Number(user.walletBalance),
        createdAt: user.createdAt,
      },
    });
  } catch {
    res.status(401).json({ message: "Invalid refresh token", success: false });
  }
});

// POST /auth/admin/login
router.post("/auth/admin/login", async (req, res): Promise<void> => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      res.status(400).json({ message: "username and password required", success: false });
      return;
    }

    const [admin] = await db.select().from(adminUsersTable).where(eq(adminUsersTable.username, username));
    if (!admin || !admin.isActive) {
      res.status(401).json({ message: "Invalid credentials", success: false });
      return;
    }

    if (!comparePassword(password, admin.passwordHash)) {
      res.status(401).json({ message: "Invalid credentials", success: false });
      return;
    }

    await db.update(adminUsersTable).set({ lastLogin: new Date() }).where(eq(adminUsersTable.id, admin.id));

    const accessToken = generateAccessToken({ id: admin.id, role: admin.role });

    res.json({
      accessToken,
      refreshToken: accessToken,
      user: {
        id: admin.id,
        name: admin.username,
        mobile: "",
        referralCode: "",
        kycStatus: "verified",
        isBlocked: false,
        walletBalance: 0,
        createdAt: admin.createdAt,
      },
    });
  } catch (err: any) {
    logger.error({ err }, "Admin login error");
    res.status(500).json({ message: err?.message || "Login failed. Check server logs.", success: false });
  }
});

export default router;
