import { Router } from "express";
import { db } from "@workspace/db";
import {
  usersTable,
  walletsTable,
  adminUsersTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  hashPassword,
  comparePassword,
  generateAccessToken,
  generateRefreshToken,
  generateReferralCode,
  verifyRefreshToken,
} from "../lib/auth.js";
import { logger } from "../lib/logger.js";

const router = Router();

// POST /auth/register
router.post("/auth/register", async (req, res): Promise<void> => {
  try {
    const { mobile, name, mpin, referralCode } = req.body;

    if (!mobile || !name || !mpin) {
      res.status(400).json({ message: "mobile, name, mpin are required", success: false });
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

// OTP recovery is unavailable until a real verification provider is configured.
router.post("/auth/verify-otp", async (_req, res): Promise<void> => {
  res.status(410).json({
    message: "OTP recovery is not configured. Contact an administrator.",
    success: false,
  });
});

// Keep the legacy public route closed; MPIN changes are admin-verified only.
router.post("/auth/reset-mpin", async (_req, res): Promise<void> => {
  res.status(410).json({
    message: "Public MPIN reset is disabled. Contact an administrator for verified recovery.",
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
