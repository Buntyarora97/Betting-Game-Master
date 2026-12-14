import { Router } from "express";
import { db } from "@workspace/db";
import { transactionsTable, upiSettingsTable, usersTable, walletsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { authenticate } from "../middlewares/authenticate.js";
import { logger } from "../lib/logger.js";
import { getGameSettings } from "../lib/game-settings.js";

const router = Router();

// POST /payment/deposit-request
router.post("/payment/deposit-request", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const { amount, referenceId, screenshotUrl } = req.body;
    const parsedAmount = Number(amount);
    const amountText = String(amount);
    const { minDeposit } = await getGameSettings();

    if (
      !Number.isFinite(parsedAmount) ||
      parsedAmount < minDeposit ||
      parsedAmount > 99_999_999.99 ||
      !/^\d+(?:\.\d{1,2})?$/.test(amountText)
    ) {
      res.status(400).json({
        message: `Enter a deposit amount from ₹${minDeposit} to ₹99,999,999.99 with up to two decimal places`,
        success: false,
      });
      return;
    }

    if (
      typeof referenceId !== "string" ||
      !/^[A-Za-z0-9-]{6,30}$/.test(referenceId.trim())
    ) {
      res.status(400).json({
        message: "Enter a valid UTR/reference ID (6 to 30 letters, numbers, or hyphens)",
        success: false,
      });
      return;
    }

    const normalizedReferenceId = referenceId.trim().toUpperCase();
    const [tx] = await db.insert(transactionsTable).values({
      userId,
      type: "deposit",
      amount: parsedAmount.toFixed(2),
      status: "pending",
      referenceId: normalizedReferenceId,
      screenshotUrl,
    }).returning();

    res.status(201).json({
      id: tx.id, userId: tx.userId, type: tx.type, amount: Number(tx.amount),
      status: tx.status, referenceId: tx.referenceId, screenshotUrl: tx.screenshotUrl, createdAt: tx.createdAt,
    });
  } catch (err: any) {
    const databaseError = err?.cause ?? err;
    if (databaseError?.code === "23505") {
      res.status(409).json({
        message: "This UTR/reference has already been submitted",
        success: false,
      });
      return;
    }
    logger.error({ err }, "Deposit request error");
    res.status(500).json({ message: "Deposit request failed", success: false });
  }
});

// POST /payment/withdrawal-request
router.post("/payment/withdrawal-request", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const rawAmount = req.body?.amount;
    const amount = Number(rawAmount);
    const { minWithdrawal } = await getGameSettings();

    if (
      !Number.isFinite(amount) ||
      amount < minWithdrawal ||
      amount > 99_999_999.99 ||
      !/^\d+(?:\.\d{1,2})?$/.test(String(rawAmount))
    ) {
      res.status(400).json({
        message: `Enter a withdrawal amount from ₹${minWithdrawal} with up to two decimal places`,
        success: false,
      });
      return;
    }

    const amountPaise = Math.round(amount * 100);
    const feePaise = Math.round((amountPaise * 3) / 100);
    const walletDebit = amountPaise / 100;
    const feeAmount = feePaise / 100;
    const payoutAmount = (amountPaise - feePaise) / 100;

    const result = await db.transaction(async (transaction) => {
      const [user] = await transaction
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .for("update");

      if (!user || Number(user.walletBalance) < walletDebit) {
        return { kind: "insufficient" as const };
      }

      const [updatedUser] = await transaction
        .update(usersTable)
        .set({ walletBalance: sql`${usersTable.walletBalance} - ${walletDebit}` })
        .where(and(eq(usersTable.id, userId), sql`${usersTable.walletBalance} >= ${walletDebit}`))
        .returning({ id: usersTable.id });

      if (!updatedUser) return { kind: "insufficient" as const };

      const [wallet] = await transaction
        .select()
        .from(walletsTable)
        .where(eq(walletsTable.userId, userId))
        .for("update");

      if (wallet) {
        await transaction
          .update(walletsTable)
          .set({ balance: sql`${walletsTable.balance} - ${walletDebit}` })
          .where(eq(walletsTable.userId, userId));
      } else {
        await transaction.insert(walletsTable).values({
          userId,
          balance: (Number(user.walletBalance) - walletDebit).toFixed(2),
        });
      }

      const [tx] = await transaction.insert(transactionsTable).values({
        userId,
        type: "withdrawal",
        amount: walletDebit.toFixed(2),
        feeAmount: feeAmount.toFixed(2),
        status: "pending",
      }).returning();

      return { kind: "created" as const, tx };
    });

    if (result.kind === "insufficient") {
      res.status(400).json({ message: "Insufficient balance", success: false });
      return;
    }
    const { tx } = result;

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
    res.status(500).json({ message: "Withdrawal request failed", success: false });
  }
});

// GET /payment/upi-details
router.get("/payment/upi-details", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    // The mobile app builds its own amount-specific QR from the UPI ID. Do not
    // send the admin-uploaded base64 image in every wallet request.
    const activeUpis = await db
      .select({ upiId: upiSettingsTable.upiId })
      .from(upiSettingsTable)
      .where(eq(upiSettingsTable.isActive, true))
      .orderBy(upiSettingsTable.displayOrder);

    if (activeUpis.length === 0) {
      res.json({ upiId: null, qrImageUrl: null, displayName: "3 Batti Payments" });
      return;
    }

    const assignedUpi = activeUpis[userId % activeUpis.length];
    res.json({
      upiId: assignedUpi.upiId,
      qrImageUrl: null,
      displayName: "3 Batti Payments",
    });
  } catch (err: any) {
    logger.error({ err }, "Get UPI details error");
    res.status(500).json({ message: "UPI details are temporarily unavailable", success: false });
  }
});

router.get("/payment/limits", authenticate, async (_req, res): Promise<void> => {
  try {
    const { minDeposit, minWithdrawal } = await getGameSettings();
    res.json({ minDeposit, minWithdrawal });
  } catch (err: any) {
    logger.error({ err }, "Get wallet limits error");
    res.status(500).json({ message: "Wallet limits could not be loaded", success: false });
  }
});

export default router;
