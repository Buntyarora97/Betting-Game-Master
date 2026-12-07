import { Router } from "express";
import { db } from "@workspace/db";
import { gamesTable, betsTable, usersTable, walletsTable, transactionsTable } from "@workspace/db";
import { and, eq, desc, sql } from "drizzle-orm";
import { authenticate } from "../middlewares/authenticate.js";
import { logger } from "../lib/logger.js";
import { getGameSettings } from "../lib/game-settings.js";

const router = Router();

const GAME_HOURS_IST = [9, 13, 17, 21];

function getNextGameTime(): Date {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffset);
  const istHour = istNow.getUTCHours();
  const istMinute = istNow.getUTCMinutes();

  for (const hour of GAME_HOURS_IST) {
    if (hour > istHour || (hour === istHour && istMinute < 55)) {
      const next = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), hour, 0, 0) - istOffset);
      return next;
    }
  }
  const tomorrow = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1, 9, 0, 0) - istOffset);
  return tomorrow;
}

// GET /game/current
router.get("/game/current", async (_req, res): Promise<void> => {
  try {
    const nextGameAt = getNextGameTime();
    const secondsUntilNext = Math.max(0, Math.floor((nextGameAt.getTime() - Date.now()) / 1000));

    const [lastGame] = await db.select().from(gamesTable).where(eq(gamesTable.status, "closed")).orderBy(desc(gamesTable.scheduledAt)).limit(1);
    const [liveGame] = await db.select().from(gamesTable).where(eq(gamesTable.status, "live")).limit(1);

    res.json({
      currentGame: liveGame || null,
      nextGameAt: nextGameAt.toISOString(),
      secondsUntilNext,
      lastResult: lastGame || null,
      schedule: GAME_HOURS_IST.map((h) => `${h}:00`),
    });
  } catch (err: any) {
    logger.error({ err }, "Get current game error");
    res.status(500).json({ message: err?.message || "Failed to get game", success: false });
  }
});

// GET /game/results
router.get("/game/results", async (req, res): Promise<void> => {
  try {
    const { page = "1" } = req.query as any;
    const pageNum = parseInt(page, 10);
    const limit = 50;
    const offset = (pageNum - 1) * limit;

    const results = await db.select().from(gamesTable).where(eq(gamesTable.status, "closed")).orderBy(desc(gamesTable.scheduledAt)).limit(limit).offset(offset);

    res.json({
      results: results.map((g) => ({
        id: g.id,
        scheduledAt: g.scheduledAt,
        status: g.status,
        winningColor: g.winningColor,
        winningNumber: g.winningNumber,
        totalCollection: Number(g.totalCollection),
        totalPayout: Number(g.totalPayout),
        createdAt: g.createdAt,
      })),
      total: results.length,
    });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to get results", success: false });
  }
});

// POST /game/place-bet
router.post("/game/place-bet", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const { gameId, betType, selection, amount } = req.body;
    const parsedGameId = Number(gameId);
    const parsedAmount = Number(amount);
    const amountText = String(amount);
    const normalizedSelection = String(selection ?? "").trim().toLowerCase();
    const settings = await getGameSettings();

    if (
      !Number.isInteger(parsedGameId) ||
      parsedGameId <= 0 ||
      (betType !== "color" && betType !== "number") ||
      !/^\d+(?:\.\d{1,2})?$/.test(amountText) ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount < settings.minBetAmount ||
      parsedAmount > settings.maxBetAmount ||
      (betType === "color" && !["red", "yellow", "green"].includes(normalizedSelection)) ||
      (betType === "number" && !/^[0-9]$/.test(normalizedSelection))
    ) {
      res.status(400).json({
        message: `Enter a valid bet between ₹${settings.minBetAmount} and ₹${settings.maxBetAmount} with a valid selection`,
        success: false,
      });
      return;
    }

    const amountPaise = Math.round(parsedAmount * 100);
    const amountValue = amountPaise / 100;
    const multiplier = betType === "color" ? settings.colorMultiplier : settings.numberMultiplier;
    const potentialWin = Number((amountValue * multiplier).toFixed(2));
    const result = await db.transaction(async (transaction) => {
      const [game] = await transaction
        .select()
        .from(gamesTable)
        .where(eq(gamesTable.id, parsedGameId))
        .for("update");
      if (!game || game.status === "closed") return { kind: "game-unavailable" as const };

      const [user] = await transaction
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .for("update");
      if (!user || user.isBlocked || Number(user.walletBalance) < amountValue) {
        return { kind: "insufficient" as const };
      }

      const newBalance = Number((Number(user.walletBalance) - amountValue).toFixed(2));
      const [updatedUser] = await transaction
        .update(usersTable)
        .set({ walletBalance: newBalance.toFixed(2) })
        .where(and(eq(usersTable.id, userId), sql`${usersTable.walletBalance} >= ${amountValue}`))
        .returning({ id: usersTable.id });
      if (!updatedUser) return { kind: "insufficient" as const };

      const [wallet] = await transaction
        .select()
        .from(walletsTable)
        .where(eq(walletsTable.userId, userId))
        .for("update");
      if (wallet) {
        await transaction.update(walletsTable)
          .set({ balance: newBalance.toFixed(2) })
          .where(eq(walletsTable.userId, userId));
      } else {
        await transaction.insert(walletsTable).values({ userId, balance: newBalance.toFixed(2) });
      }

      await transaction.update(gamesTable)
        .set({ totalCollection: sql`${gamesTable.totalCollection} + ${amountValue}` })
        .where(eq(gamesTable.id, parsedGameId));
      await transaction.insert(transactionsTable).values({
        userId,
        type: "bet",
        amount: amountValue.toFixed(2),
        status: "completed",
      });
      const [bet] = await transaction.insert(betsTable).values({
        userId,
        gameId: parsedGameId,
        betType,
        selection: normalizedSelection,
        amount: amountValue.toFixed(2),
        potentialWin: potentialWin.toFixed(2),
        status: "pending",
      }).returning();
      return { kind: "created" as const, bet };
    });

    if (result.kind === "game-unavailable") {
      res.status(400).json({ message: "Game is not available for betting", success: false });
      return;
    }
    if (result.kind === "insufficient") {
      res.status(400).json({ message: "Insufficient wallet balance or account is blocked", success: false });
      return;
    }
    const { bet } = result;

    res.status(201).json({
      id: bet.id, userId: bet.userId, gameId: bet.gameId, betType: bet.betType,
      selection: bet.selection, amount: Number(bet.amount), potentialWin: Number(bet.potentialWin),
      status: bet.status, createdAt: bet.createdAt,
    });
  } catch (err: any) {
    logger.error({ err }, "Place bet error");
    res.status(500).json({ message: err?.message || "Bet failed", success: false });
  }
});

// GET /user/bets
router.get("/user/bets", authenticate, async (req, res): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const { page = "1", limit: requestedLimit = "20" } = req.query as any;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(requestedLimit, 10) || 20));
    const offset = (pageNum - 1) * limit;

    const bets = await db.select().from(betsTable).where(eq(betsTable.userId, userId)).orderBy(desc(betsTable.createdAt)).limit(limit).offset(offset);
    const [totalResult] = await db
      .select({ count: sql<number>`count(*)` })
      .from(betsTable)
      .where(eq(betsTable.userId, userId));

    res.json({
      bets: bets.map((b) => ({
        id: b.id, userId: b.userId, gameId: b.gameId, betType: b.betType,
        selection: b.selection, amount: Number(b.amount), potentialWin: Number(b.potentialWin),
        status: b.status, createdAt: b.createdAt,
      })),
      total: Number(totalResult?.count || 0),
      page: pageNum,
      limit,
    });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to get bets", success: false });
  }
});

export default router;
