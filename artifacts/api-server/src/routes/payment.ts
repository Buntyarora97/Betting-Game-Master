import { Router } from "express";
import { db } from "@workspace/db";
import { transactionsTable, upiSettingsTable, usersTable, walletsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { authenticate } from "../middlewares/authenticate.js";
import { logger } from "../lib/logger.js";

const router = Router();

// POST /payment/deposit-request
router.post("/payment/deposit-request", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const { amount, referenceId, screenshotUrl } = req.body;
    const parsedAmount = Number(amount);
    const amountText = String(amount);

    if (
      !Number.isFinite(parsedAmount) ||
      parsedAmount < 1 ||
      parsedAmount > 99_999_999.99 ||
      !/^\d+(?:\.\d{1,2})?$/.test(amountText)
    ) {
      res.status(400).json({
        message: "Enter a deposit amount from ₹1 to ₹99,999,999.99 with up to two decimal places",
        success: false,
      });
      return;
    }

    if (typeof referenceId !== "string" || !referenceId.trim()) {
      res.status(400).json({ message: "UTR/Reference ID is required", success: false });
      return;
    }

    const [tx] = await db.insert(transactionsTable).values({
      userId,
      type: "deposit",
      amount: parsedAmount.toFixed(2),
      status: "pending",
      referenceId: referenceId.trim(),
      screenshotUrl,
    }).returning();

    res.status(201).json({
      id: tx.id, userId: tx.userId, type: tx.type, amount: Number(tx.amount),
      status: tx.status, referenceId: tx.referenceId, screenshotUrl: tx.screenshotUrl, createdAt: tx.createdAt,
    });
  } catch (err: any) {
    logger.error({ err }, "Deposit request error");
    res.status(500).json({ message: err?.message || "Deposit failed", success: false });
  }
});

// POST /payment/withdrawal-request
router.post("/payment/withdrawal-request", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const rawAmount = req.body?.amount;
    const amount = Number(rawAmount);

    if (
      !Number.isFinite(amount) ||
      amount < 100 ||
      amount > 99_999_999.99 ||
      !/^\d+(?:\.\d{1,2})?$/.test(String(rawAmount))
    ) {
      res.status(400).json({
        message: "Enter a withdrawal amount from ₹100 with up to two decimal places",
        success: false,
      });
      return;
    }

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    if (!user || Number(user.walletBalance) < amount) {
      res.status(400).json({ message: "Insufficient balance", success: false });
      return;
    }

    const amountPaise = Math.round(amount * 100);
    const feePaise = Math.round((amountPaise * 3) / 100);
    const walletDebit = amountPaise / 100;
    const feeAmount = feePaise / 100;
    const payoutAmount = (amountPaise - feePaise) / 100;

    await db.update(usersTable).set({ walletBalance: sql`${usersTable.walletBalance} - ${walletDebit}` }).where(eq(usersTable.id, userId));
    await db.update(walletsTable).set({ balance: sql`${walletsTable.balance} - ${walletDebit}` }).where(eq(walletsTable.userId, userId));

    const [tx] = await db.insert(transactionsTable).values({
      userId,
      type: "withdrawal",
      amount: walletDebit.toFixed(2),
      feeAmount: feeAmount.toFixed(2),
      status: "pending",
    }).returning();

    res.status(201).json({
      id: tx.id,
      userId: tx.userId,
      type: tx.type,
      amount: Number(tx.amount),
      feeAmount: Number(tx.feeAmount),
      payoutAmount,
      status: tx.status,
      createdAt: tx.createdAt,
    });
  } catch (err: any) {
    logger.error({ err }, "Withdrawal request error");
    res.status(500).json({ message: err?.message || "Withdrawal failed", success: false });
  }
});

// GET /payment/upi-details
router.get("/payment/upi-details", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const activeUpis = await db.select().from(upiSettingsTable).where(eq(upiSettingsTable.isActive, true)).orderBy(upiSettingsTable.displayOrder);

    if (activeUpis.length === 0) {
      res.json({ upiId: null, qrImageUrl: null, displayName: "3 Batti Payments" });
      return;
    }

    const assignedUpi = activeUpis[userId % activeUpis.length];
    res.json({
      upiId: assignedUpi.upiId,
      qrImageUrl: assignedUpi.qrImageUrl,
      displayName: "3 Batti Payments",
    });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed", success: false });
  }
});

export default router;
