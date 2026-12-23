import { Router } from "express";
import { db } from "@workspace/db";
import {
  usersTable,
  walletsTable,
  transactionsTable,
  gamesTable,
  betsTable,
  upiSettingsTable,
  adminUsersTable,
  auditLogsTable,
  referralEarningsTable,
  gameSettingsTable,
} from "@workspace/db";
import { eq, desc, sql, like, and, gte, lt, or, inArray, isNotNull } from "drizzle-orm";
import { authenticateAdmin } from "../middlewares/authenticate.js";
import {
  BASE_MIN_DEPOSIT,
  BASE_MIN_WITHDRAWAL,
  defaultGameSettings,
  getGameSettings,
} from "../lib/game-settings.js";
import { hashPassword } from "../lib/auth.js";

const router = Router();
const IST_OFFSET_MS = 330 * 60 * 1000;

function getIstDayStart(date: Date): Date {
  const istDate = new Date(date.getTime() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate()) - IST_OFFSET_MS,
  );
}

function isValidUpiId(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= 128 &&
    /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(value.trim());
}

function isValidQrImage(value: unknown): value is string | null | undefined {
  if (value === undefined || value === null || value === "") return true;
  return typeof value === "string" &&
    value.length <= 7_000_000 &&
    (/^https?:\/\//i.test(value) || /^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(value));
}

async function logAudit(adminId: number, action: string, details?: string, ip?: string) {
  await db.insert(auditLogsTable).values({ adminId, action, details, ipAddress: ip });
}

// GET /admin/dashboard
router.get("/admin/dashboard", authenticateAdmin, async (req, res): Promise<void> => {
  const [totalUsersResult] = await db.select({ count: sql<number>`count(*)` }).from(usersTable);
  const [walletResult] = await db.select({ total: sql<number>`sum(wallet_balance)` }).from(usersTable);

  // Today's stats
  const today = getIstDayStart(new Date());
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);

  const todayTxs = await db
    .select()
    .from(transactionsTable)
    .where(and(gte(transactionsTable.createdAt, today), lt(transactionsTable.createdAt, tomorrow)));

  const todayCollection = todayTxs.filter((t) => t.type === "bet").reduce((s, t) => s + Number(t.amount), 0);

  const [pendingDepositsResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(transactionsTable)
    .where(and(eq(transactionsTable.type, "deposit"), eq(transactionsTable.status, "pending")));

  const [pendingWithdrawalsResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(transactionsTable)
    .where(and(
      eq(transactionsTable.type, "withdrawal"),
      or(eq(transactionsTable.status, "pending"), eq(transactionsTable.status, "processing")),
    ));

  const [todayUsersResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(usersTable)
    .where(and(gte(usersTable.createdAt, today), lt(usersTable.createdAt, tomorrow)));

  // Weekly stats
  const weeklyStats = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(today.getTime() - i * 24 * 60 * 60 * 1000);
    const nextDay = new Date(day.getTime() + 24 * 60 * 60 * 1000);

    const dayTxs = await db
      .select()
      .from(transactionsTable)
      .where(and(gte(transactionsTable.createdAt, day), lt(transactionsTable.createdAt, nextDay)));

    const dayCollection = dayTxs.filter((t) => t.type === "bet").reduce((s, t) => s + Number(t.amount), 0);
    const dayPayout = dayTxs.filter((t) => t.type === "win").reduce((s, t) => s + Number(t.amount), 0);

    const [dayUsers] = await db
      .select({ count: sql<number>`count(*)` })
      .from(usersTable)
      .where(and(gte(usersTable.createdAt, day), lt(usersTable.createdAt, nextDay)));

    weeklyStats.push({
      date: new Date(day.getTime() + IST_OFFSET_MS).toISOString().split("T")[0],
      collection: dayCollection,
      payout: dayPayout,
      users: Number(dayUsers?.count || 0),
    });
  }

  // Upcoming game
  const istOffset = 5.5 * 60 * 60 * 1000;
  const now = new Date();
  const istNow = new Date(now.getTime() + istOffset);
  const GAME_HOURS = [9, 13, 17, 21];
  let nextGameIST = null;
  for (const h of GAME_HOURS) {
    if (h > istNow.getUTCHours()) {
      nextGameIST = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), h, 0, 0) - istOffset);
      break;
    }
  }
  if (!nextGameIST) {
    nextGameIST = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 1, 9, 0, 0) - istOffset);
  }

  const todayPayout = todayTxs.filter((t) => t.type === "win").reduce((s, t) => s + Number(t.amount), 0);

  res.json({
    totalUsers: Number(totalUsersResult?.count || 0),
    todayNewUsers: Number(todayUsersResult?.count || 0),
    totalWalletBalance: Number(walletResult?.total || 0),
    todayCollection,
    todayPayout,
    todayProfit: todayCollection - todayPayout,
    pendingDeposits: Number(pendingDepositsResult?.count || 0),
    pendingWithdrawals: Number(pendingWithdrawalsResult?.count || 0),
    upcomingGameAt: nextGameIST.toISOString(),
    weeklyStats,
  });
});

// GET /admin/users
router.get("/admin/users", authenticateAdmin, async (req, res): Promise<void> => {
  const { search, page = "1", limit = "20" } = req.query as any;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;
  const searchTerm = typeof search === "string" ? search.trim() : "";
  const escapedSearch = searchTerm.replace(/[\\%_]/g, "\\$&");
  const searchFilter = searchTerm
    ? or(
        like(usersTable.name, `%${escapedSearch}%`),
        like(usersTable.mobile, `%${escapedSearch}%`),
      )
    : undefined;
  const users = await db
    .select()
    .from(usersTable)
    .where(searchFilter)
    .orderBy(desc(usersTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  const [totalResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(usersTable)
    .where(searchFilter);

  res.json({
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      mobile: u.mobile,
      email: u.email,
      referralCode: u.referralCode,
      kycStatus: u.kycStatus,
      isBlocked: u.isBlocked,
      walletBalance: Number(u.walletBalance),
      createdAt: u.createdAt,
    })),
    total: Number(totalResult?.count || 0),
    page: pageNum,
  });
});

// GET /admin/users/:userId
router.get("/admin/users/:userId", authenticateAdmin, async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  const userId = parseInt(raw, 10);

  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ message: "A valid user ID is required", success: false });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ message: "User not found", success: false });
    return;
  }

  const [wallet] = await db.select().from(walletsTable).where(eq(walletsTable.userId, userId));
  const recentBets = await db.select().from(betsTable).where(eq(betsTable.userId, userId)).orderBy(desc(betsTable.createdAt)).limit(10);
  const recentTxs = await db.select().from(transactionsTable).where(eq(transactionsTable.userId, userId)).orderBy(desc(transactionsTable.createdAt)).limit(10);

  res.json({
    user: {
      id: user.id,
      name: user.name,
      mobile: user.mobile,
      email: user.email,
      referralCode: user.referralCode,
      kycStatus: user.kycStatus,
      isBlocked: user.isBlocked,
      walletBalance: Number(user.walletBalance),
      createdAt: user.createdAt,
    },
    wallet: wallet ? {
      balance: Number(wallet.balance),
      totalDeposited: Number(wallet.totalDeposited),
      totalWithdrawn: Number(wallet.totalWithdrawn),
      totalWon: Number(wallet.totalWon),
      totalLost: Number(wallet.totalLost),
    } : { balance: 0, totalDeposited: 0, totalWithdrawn: 0, totalWon: 0, totalLost: 0 },
    recentBets: recentBets.map((b) => ({
      id: b.id, userId: b.userId, gameId: b.gameId, betType: b.betType,
      selection: b.selection, amount: Number(b.amount), potentialWin: Number(b.potentialWin),
      status: b.status, createdAt: b.createdAt,
    })),
    recentTransactions: recentTxs.map((t) => ({
      id: t.id, userId: t.userId, type: t.type, amount: Number(t.amount),
      status: t.status, referenceId: t.referenceId, screenshotUrl: t.screenshotUrl,
      reason: t.reason, createdAt: t.createdAt,
    })),
  });
});

// PUT /admin/users/:userId
router.put("/admin/users/:userId", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  const userId = parseInt(raw, 10);
  const { isBlocked, kycStatus } = req.body ?? {};

  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ message: "A valid user ID is required", success: false });
    return;
  }
  if (
    (isBlocked !== undefined && typeof isBlocked !== "boolean") ||
    (kycStatus !== undefined && !["pending", "verified", "rejected"].includes(kycStatus)) ||
    (isBlocked === undefined && kycStatus === undefined)
  ) {
    res.status(400).json({ message: "Provide a valid block status or KYC status", success: false });
    return;
  }

  const updates: { isBlocked?: boolean; kycStatus?: string } = {};
  if (isBlocked !== undefined) updates.isBlocked = isBlocked;
  if (kycStatus !== undefined) updates.kycStatus = kycStatus;

  const updated = await db.transaction(async (transaction) => {
    const [user] = await transaction
      .update(usersTable)
      .set(updates)
      .where(eq(usersTable.id, userId))
      .returning({ id: usersTable.id });
    if (!user) return false;
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "update_user",
      details: `User ${userId} updated: ${JSON.stringify(updates)}`,
      ipAddress: req.ip,
    });
    return true;
  });

  if (!updated) {
    res.status(404).json({ message: "User not found", success: false });
    return;
  }
  res.json({ message: "User updated", success: true });
});

// POST /admin/users/:userId/reset-mpin
router.post("/admin/users/:userId/reset-mpin", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  const userId = parseInt(raw, 10);
  const { newMpin, identityVerified } = req.body ?? {};

  if (
    !Number.isInteger(userId) ||
    userId <= 0 ||
    typeof newMpin !== "string" ||
    !/^\d{6}$/.test(newMpin) ||
    identityVerified !== true
  ) {
    res.status(400).json({
      message: "Provide a valid six-digit MPIN and confirm identity verification",
      success: false,
    });
    return;
  }

  const reset = await db.transaction(async (transaction) => {
    const [user] = await transaction
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .for("update");
    if (!user) return false;

    await transaction
      .update(usersTable)
      .set({ mpinHash: hashPassword(newMpin), refreshToken: null })
      .where(eq(usersTable.id, userId));
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "reset_user_mpin",
      details: `MPIN reset for user ${userId}; identity verified by admin`,
      ipAddress: req.ip,
    });
    return true;
  });

  if (!reset) {
    res.status(404).json({ message: "User not found", success: false });
    return;
  }
  res.json({ message: "MPIN reset. Share it only with the verified account holder.", success: true });
});

// PUT /admin/users/:userId/wallet
router.put("/admin/users/:userId/wallet", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  const userId = parseInt(raw, 10);
  const { type, amount: rawAmount, reason: rawReason } = req.body ?? {};
  const amount = Number(rawAmount);
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";

  if (
    !Number.isInteger(userId) ||
    userId <= 0 ||
    !["credit", "debit"].includes(type) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 99_999_999.99 ||
    !/^\d+(?:\.\d{1,2})?$/.test(String(rawAmount)) ||
    !reason ||
    reason.length > 500
  ) {
    res.status(400).json({ message: "Enter a valid user, adjustment, amount, and reason", success: false });
    return;
  }

  const result = await db.transaction(async (transaction) => {
    const [user] = await transaction
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .for("update");
    if (!user) return { kind: "not-found" as const };

    const currentBalance = Number(user.walletBalance);
    if (type === "debit" && currentBalance < amount) {
      return { kind: "insufficient" as const };
    }
    const newBalance = Number((currentBalance + (type === "credit" ? amount : -amount)).toFixed(2));
    await transaction
      .update(usersTable)
      .set({ walletBalance: newBalance.toFixed(2) })
      .where(eq(usersTable.id, userId));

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

    await transaction.insert(transactionsTable).values({
      userId,
      type: "wallet_adjustment",
      amount: amount.toFixed(2),
      status: "completed",
      reason,
    });
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "wallet_adjust",
      details: `User ${userId} wallet ${type} ₹${amount.toFixed(2)}: ${reason}`,
      ipAddress: req.ip,
    });
    return { kind: "updated" as const, balance: newBalance };
  });

  if (result.kind === "not-found") {
    res.status(404).json({ message: "User not found", success: false });
    return;
  }
  if (result.kind === "insufficient") {
    res.status(400).json({ message: "Insufficient wallet balance", success: false });
    return;
  }
  res.json({ message: "Wallet adjusted", success: true, balance: result.balance });
});

// GET /admin/games
router.get("/admin/games", authenticateAdmin, async (req, res): Promise<void> => {
  const { page = "1", limit = "20" } = req.query as any;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const games = await db
    .select()
    .from(gamesTable)
    .orderBy(desc(gamesTable.scheduledAt))
    .limit(limitNum)
    .offset(offset);

  const [totalResult] = await db.select({ count: sql<number>`count(*)` }).from(gamesTable);

  res.json({
    games: games.map((g) => ({
      id: g.id,
      scheduledAt: g.scheduledAt,
      status: g.status,
      winningColor: g.winningColor,
      winningNumber: g.winningNumber,
      totalCollection: Number(g.totalCollection),
      totalPayout: Number(g.totalPayout),
      createdAt: g.createdAt,
    })),
    total: Number(totalResult?.count || 0),
    page: pageNum,
  });
});

// GET /admin/games/live-bets
router.get("/admin/games/live-bets", authenticateAdmin, async (req, res): Promise<void> => {
  // Get most recent live or upcoming game
  const [currentGame] = await db
    .select()
    .from(gamesTable)
    .where(sql`${gamesTable.status} IN ('live', 'upcoming')`)
    .orderBy(desc(gamesTable.scheduledAt))
    .limit(1);

  if (!currentGame) {
    res.json({
      totalBets: 0,
      totalAmount: 0,
      colorBets: { red: { count: 0, amount: 0, potentialPayout: 0 }, yellow: { count: 0, amount: 0, potentialPayout: 0 }, green: { count: 0, amount: 0, potentialPayout: 0 } },
      numberBets: Array.from({ length: 10 }, (_, i) => ({ number: i, count: 0, amount: 0, potentialPayout: 0 })),
    });
    return;
  }

  const allBets = await db.select().from(betsTable).where(eq(betsTable.gameId, currentGame.id));

  const colorBets: Record<string, { count: number; amount: number; potentialPayout: number }> = {
    red: { count: 0, amount: 0, potentialPayout: 0 },
    yellow: { count: 0, amount: 0, potentialPayout: 0 },
    green: { count: 0, amount: 0, potentialPayout: 0 },
  };

  const numberBets: Record<number, { count: number; amount: number; potentialPayout: number }> = {};
  for (let i = 0; i <= 9; i++) {
    numberBets[i] = { count: 0, amount: 0, potentialPayout: 0 };
  }

  for (const bet of allBets) {
    const amount = Number(bet.amount);
    const payout = Number(bet.potentialWin);
    if (bet.betType === "color" && colorBets[bet.selection]) {
      colorBets[bet.selection].count++;
      colorBets[bet.selection].amount += amount;
      colorBets[bet.selection].potentialPayout += payout;
    } else if (bet.betType === "number") {
      const num = parseInt(bet.selection, 10);
      if (!isNaN(num) && numberBets[num] !== undefined) {
        numberBets[num].count++;
        numberBets[num].amount += amount;
        numberBets[num].potentialPayout += payout;
      }
    }
  }

  const totalAmount = allBets.reduce((s, b) => s + Number(b.amount), 0);

  res.json({
    gameId: currentGame.id,
    totalBets: allBets.length,
    totalAmount,
    colorBets,
    numberBets: Object.entries(numberBets).map(([num, stats]) => ({ number: parseInt(num, 10), ...stats })),
  });
});

// GET /admin/games/preset-result
router.get("/admin/games/preset-result", authenticateAdmin, async (_req, res): Promise<void> => {
  const settings = await db.select().from(gameSettingsTable).where(
    sql`${gameSettingsTable.key} IN ('preset_color', 'preset_number')`
  );
  const preset: Record<string, string> = {};
  for (const s of settings) preset[s.key] = s.value;

  const [currentGame] = await db
    .select()
    .from(gamesTable)
    .where(sql`${gamesTable.status} IN ('live', 'upcoming')`)
    .orderBy(desc(gamesTable.scheduledAt))
    .limit(1);

  res.json({
    presetColor: preset.preset_color || null,
    presetNumber: preset.preset_number !== undefined ? parseInt(preset.preset_number, 10) : null,
    currentGameId: currentGame?.id || null,
  });
});

// POST /admin/games/preset-result
router.post("/admin/games/preset-result", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const { presetColor, presetNumber } = req.body;
  const parsedPresetNumber = Number(presetNumber);

  if (
    !["red", "yellow", "green"].includes(presetColor) ||
    !Number.isInteger(parsedPresetNumber) ||
    parsedPresetNumber < 0 ||
    parsedPresetNumber > 9
  ) {
    res.status(400).json({ message: "Choose a valid winning color and number from 0 to 9", success: false });
    return;
  }

  await db.transaction(async (transaction) => {
    await transaction.insert(gameSettingsTable)
      .values({ key: "preset_color", value: presetColor })
      .onConflictDoUpdate({ target: gameSettingsTable.key, set: { value: presetColor, updatedAt: new Date() } });
    await transaction.insert(gameSettingsTable)
      .values({ key: "preset_number", value: String(parsedPresetNumber) })
      .onConflictDoUpdate({ target: gameSettingsTable.key, set: { value: String(parsedPresetNumber), updatedAt: new Date() } });
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "preset_result",
      details: `Preset: ${presetColor} #${parsedPresetNumber}`,
      ipAddress: req.ip,
    });
  });
  res.json({ message: "Preset saved", success: true });
});

// POST /admin/games/open — create a new live game for the current/next slot
router.post("/admin/games/open", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  try {
    const scheduledAt = new Date();
    const result = await db.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT pg_advisory_xact_lock(305251)`);
      const [activeGame] = await transaction
        .select({ id: gamesTable.id, status: gamesTable.status })
        .from(gamesTable)
        .where(sql`${gamesTable.status} IN ('live', 'upcoming')`)
        .orderBy(desc(gamesTable.scheduledAt))
        .limit(1);
      if (activeGame) return { kind: "already-active" as const, activeGame };

      const [game] = await transaction.insert(gamesTable).values({
        scheduledAt,
        status: "live",
        totalCollection: "0",
        totalPayout: "0",
      }).returning();
      await transaction.insert(auditLogsTable).values({
        adminId,
        action: "open_game",
        details: `Game #${game.id} opened at ${scheduledAt.toISOString()}`,
        ipAddress: req.ip,
      });
      return { kind: "opened" as const, game };
    });
    if (result.kind === "already-active") {
      res.status(409).json({
        message: `Game #${result.activeGame.id} is already ${result.activeGame.status}; finish it before opening another.`,
        success: false,
        activeGameId: result.activeGame.id,
      });
      return;
    }
    const { game } = result;
    res.status(201).json({ id: game.id, scheduledAt: game.scheduledAt, status: game.status });
  } catch (err: any) {
    res.status(500).json({ message: err?.message || "Failed to open game", success: false });
  }
});

// POST /admin/games/declare-result
router.post("/admin/games/declare-result", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const { gameId, winningColor, winningNumber, isAuto } = req.body;
  const parsedGameId = Number(gameId);
  const parsedWinningNumber = Number(winningNumber);
  if (
    !Number.isInteger(parsedGameId) ||
    parsedGameId <= 0 ||
    !["red", "yellow", "green"].includes(winningColor) ||
    !Number.isInteger(parsedWinningNumber) ||
    parsedWinningNumber < 0 ||
    parsedWinningNumber > 9
  ) {
    res.status(400).json({ message: "Enter a valid game, color, and winning number", success: false });
    return;
  }

  const result = await db.transaction(async (transaction) => {
    const [game] = await transaction
      .select()
      .from(gamesTable)
      .where(eq(gamesTable.id, parsedGameId))
      .for("update");
    if (!game) return { kind: "not-found" as const };
    if (game.status === "closed") return { kind: "already-processed" as const };

    const pendingBets = await transaction
      .select()
      .from(betsTable)
      .where(and(eq(betsTable.gameId, parsedGameId), eq(betsTable.status, "pending")))
      .for("update");
    const outcomes = pendingBets.map((bet) => {
      const won = (bet.betType === "color" && bet.selection === winningColor) ||
        (bet.betType === "number" && Number(bet.selection) === parsedWinningNumber);
      return { bet, won, amount: Number(bet.amount), winAmount: won ? Number(bet.potentialWin) : 0 };
    });

    const userTotals = new Map<number, { won: number; lost: number }>();
    for (const outcome of outcomes) {
      const totals = userTotals.get(outcome.bet.userId) ?? { won: 0, lost: 0 };
      if (outcome.won) totals.won += outcome.winAmount;
      else totals.lost += outcome.amount;
      userTotals.set(outcome.bet.userId, totals);
    }

    const sortedUserTotals = [...userTotals.entries()].sort(([left], [right]) => left - right);
    const lockedUsers = new Map<number, typeof usersTable.$inferSelect>();
    for (const [userId] of sortedUserTotals) {
      const [user] = await transaction
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .for("update");
      if (!user) return { kind: "user-not-found" as const, userId };
      lockedUsers.set(userId, user);
    }

    for (const [userId, totals] of sortedUserTotals) {
      const user = lockedUsers.get(userId)!;
      const newBalance = Number((Number(user.walletBalance) + totals.won).toFixed(2));
      await transaction.update(usersTable)
        .set({ walletBalance: newBalance.toFixed(2) })
        .where(eq(usersTable.id, userId));

      const [wallet] = await transaction
        .select()
        .from(walletsTable)
        .where(eq(walletsTable.userId, userId))
        .for("update");
      if (wallet) {
        await transaction.update(walletsTable)
          .set({
            balance: newBalance.toFixed(2),
            totalWon: sql`${walletsTable.totalWon} + ${totals.won}`,
            totalLost: sql`${walletsTable.totalLost} + ${totals.lost}`,
          })
          .where(eq(walletsTable.userId, userId));
      } else {
        await transaction.insert(walletsTable).values({
          userId,
          balance: newBalance.toFixed(2),
          totalWon: totals.won.toFixed(2),
          totalLost: totals.lost.toFixed(2),
        });
      }
    }

    let totalPayout = 0;
    for (const outcome of outcomes) {
      await transaction.update(betsTable)
        .set({ status: outcome.won ? "won" : "lost" })
        .where(eq(betsTable.id, outcome.bet.id));
      if (outcome.won) {
        totalPayout += outcome.winAmount;
        await transaction.insert(transactionsTable).values({
          userId: outcome.bet.userId,
          type: "win",
          amount: outcome.winAmount.toFixed(2),
          status: "completed",
        });
      }
    }

    await transaction.update(gamesTable).set({
      winningColor,
      winningNumber: parsedWinningNumber,
      status: "closed",
      declaredBy: isAuto === true ? "auto" : String(adminId),
      totalPayout: totalPayout.toFixed(2),
    }).where(eq(gamesTable.id, parsedGameId));
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "declare_result",
      details: `Game ${parsedGameId}: ${winningColor} #${parsedWinningNumber}, payout ₹${totalPayout.toFixed(2)}`,
      ipAddress: req.ip,
    });
    return { kind: "processed" as const, totalPayout };
  });

  if (result.kind === "not-found") {
    res.status(404).json({ message: "Game not found", success: false });
    return;
  }
  if (result.kind === "already-processed") {
    res.status(409).json({ message: "This game result has already been processed", success: false });
    return;
  }
  if (result.kind === "user-not-found") {
    res.status(409).json({ message: `Cannot settle a bet for missing user ${result.userId}`, success: false });
    return;
  }
  res.json({ message: "Result declared and winnings distributed", success: true, totalPayout: result.totalPayout });
});

// GET /admin/deposits
router.get("/admin/deposits", authenticateAdmin, async (req, res): Promise<void> => {
  const { status, page = "1", limit = "20" } = req.query as any;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const txs = await db
    .select({
      id: transactionsTable.id,
      userId: transactionsTable.userId,
      type: transactionsTable.type,
      amount: transactionsTable.amount,
      status: transactionsTable.status,
      referenceId: transactionsTable.referenceId,
      screenshotUrl: transactionsTable.screenshotUrl,
      reason: transactionsTable.reason,
      createdAt: transactionsTable.createdAt,
      userName: usersTable.name,
      userMobile: usersTable.mobile,
    })
    .from(transactionsTable)
    .leftJoin(usersTable, eq(transactionsTable.userId, usersTable.id))
    .where(and(
      eq(transactionsTable.type, "deposit"),
      ...(status ? [eq(transactionsTable.status, status)] : [])
    ))
    .orderBy(desc(transactionsTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  const [totalResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(transactionsTable)
    .where(and(
      eq(transactionsTable.type, "deposit"),
      ...(status ? [eq(transactionsTable.status, status)] : [])
    ));

  res.json({
    transactions: txs.map((t) => ({
      id: t.id,
      userId: t.userId,
      type: t.type,
      amount: Number(t.amount),
      status: t.status,
      referenceId: t.referenceId,
      screenshotUrl: t.screenshotUrl,
      reason: t.reason,
      createdAt: t.createdAt,
      userName: t.userName,
      userMobile: t.userMobile,
    })),
    total: Number(totalResult?.count || 0),
    page: pageNum,
    limit,
  });
});

// PUT /admin/deposits/:txId/approve
router.put("/admin/deposits/:txId/approve", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.txId) ? req.params.txId[0] : req.params.txId;
  const txId = parseInt(raw, 10);
  const { action, reason } = req.body;

  if (!Number.isInteger(txId) || txId <= 0 || (action !== "approve" && action !== "reject")) {
    res.status(400).json({ message: "A valid transaction and action are required", success: false });
    return;
  }

  const outcome = await db.transaction(async (transaction) => {
    const [tx] = await transaction
      .select()
      .from(transactionsTable)
      .where(eq(transactionsTable.id, txId))
      .for("update");
    if (!tx) return "not-found" as const;
    if (tx.type !== "deposit") return "wrong-type" as const;
    if (tx.status !== "pending") return "already-processed" as const;

    await transaction
      .update(transactionsTable)
      .set({
        status: action === "approve" ? "approved" : "rejected",
        ...(action === "reject" ? { reason: typeof reason === "string" ? reason.trim().slice(0, 500) : null } : {}),
      })
      .where(and(eq(transactionsTable.id, txId), eq(transactionsTable.status, "pending")));

    if (action === "approve") {
      const amount = Number(tx.amount);
      const [updatedUser] = await transaction
        .update(usersTable)
        .set({ walletBalance: sql`${usersTable.walletBalance} + ${amount}` })
        .where(eq(usersTable.id, tx.userId))
        .returning({ id: usersTable.id });

      if (!updatedUser) throw new Error("Deposit user no longer exists");

      const [updatedWallet] = await transaction
        .update(walletsTable)
        .set({
          balance: sql`${walletsTable.balance} + ${amount}`,
          totalDeposited: sql`${walletsTable.totalDeposited} + ${amount}`,
        })
        .where(eq(walletsTable.userId, tx.userId))
        .returning({ id: walletsTable.id });

      if (!updatedWallet) {
        await transaction.insert(walletsTable).values({
          userId: tx.userId,
          balance: amount.toFixed(2),
          totalDeposited: amount.toFixed(2),
        });
      }

      await transaction.insert(auditLogsTable).values({
        adminId,
        action: "approve_deposit",
        details: `Deposit ${txId} approved ₹${amount}`,
        ipAddress: req.ip,
      });
    } else {
      await transaction.insert(auditLogsTable).values({
        adminId,
        action: "reject_deposit",
        details: `Deposit ${txId} rejected`,
        ipAddress: req.ip,
      });
    }

    return "processed" as const;
  });

  if (outcome === "not-found") {
    res.status(404).json({ message: "Transaction not found", success: false });
    return;
  }
  if (outcome === "wrong-type") {
    res.status(400).json({ message: "This transaction is not a deposit", success: false });
    return;
  }
  if (outcome === "already-processed") {
    res.status(409).json({ message: "This deposit has already been processed", success: false });
    return;
  }

  res.json({ message: `Deposit ${action}d successfully`, success: true });
});

// GET /admin/withdrawals
router.get("/admin/withdrawals", authenticateAdmin, async (req, res): Promise<void> => {
  const { status, page = "1", limit = "20" } = req.query as any;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const txs = await db
    .select({
      id: transactionsTable.id,
      userId: transactionsTable.userId,
      type: transactionsTable.type,
      amount: transactionsTable.amount,
      feeAmount: transactionsTable.feeAmount,
      status: transactionsTable.status,
      referenceId: transactionsTable.referenceId,
      screenshotUrl: transactionsTable.screenshotUrl,
      reason: transactionsTable.reason,
      createdAt: transactionsTable.createdAt,
      userName: usersTable.name,
      userMobile: usersTable.mobile,
    })
    .from(transactionsTable)
    .leftJoin(usersTable, eq(transactionsTable.userId, usersTable.id))
    .where(and(
      eq(transactionsTable.type, "withdrawal"),
      ...(status ? [eq(transactionsTable.status, status)] : [])
    ))
    .orderBy(desc(transactionsTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  const [totalResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(transactionsTable)
    .where(and(
      eq(transactionsTable.type, "withdrawal"),
      ...(status ? [eq(transactionsTable.status, status)] : []),
    ));

  res.json({
    transactions: txs.map((t) => ({
      id: t.id,
      userId: t.userId,
      type: t.type,
      amount: Number(t.amount),
      feeAmount: Number(t.feeAmount),
      payoutAmount: Number(t.amount) - Number(t.feeAmount),
      status: t.status,
      referenceId: t.referenceId,
      screenshotUrl: t.screenshotUrl,
      reason: t.reason,
      createdAt: t.createdAt,
      userName: t.userName,
      userMobile: t.userMobile,
    })),
    total: Number(totalResult?.count || 0),
    page: pageNum,
    limit,
  });
});

// PUT /admin/withdrawals/:txId/approve
router.put("/admin/withdrawals/:txId/approve", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.txId) ? req.params.txId[0] : req.params.txId;
  const txId = parseInt(raw, 10);
  const { action, reason } = req.body;

  if (!Number.isInteger(txId) || txId <= 0 || (action !== "approve" && action !== "reject")) {
    res.status(400).json({ message: "A valid transaction and action are required", success: false });
    return;
  }

  const outcome = await db.transaction(async (transaction) => {
    const [tx] = await transaction
      .select()
      .from(transactionsTable)
      .where(eq(transactionsTable.id, txId))
      .for("update");
    if (!tx) return "not-found" as const;
    if (tx.type !== "withdrawal") return "wrong-type" as const;
    if (tx.status !== "pending" && tx.status !== "processing") return "already-processed" as const;

    const [user] = await transaction
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, tx.userId))
      .for("update");
    if (!user) return "user-not-found" as const;
    const [wallet] = await transaction
      .select()
      .from(walletsTable)
      .where(eq(walletsTable.userId, tx.userId))
      .for("update");

    const grossAmount = Number(tx.amount);
    const feeAmount = Number(tx.feeAmount);
    const payoutAmount = grossAmount - feeAmount;

    if (action === "approve") {
      if (wallet) {
        await transaction.update(walletsTable)
          .set({ totalWithdrawn: sql`${walletsTable.totalWithdrawn} + ${payoutAmount}` })
          .where(eq(walletsTable.userId, tx.userId));
      } else {
        await transaction.insert(walletsTable).values({
          userId: tx.userId,
          balance: user.walletBalance,
          totalWithdrawn: payoutAmount.toFixed(2),
        });
      }
      await transaction.insert(auditLogsTable).values({
        adminId,
        action: "approve_withdrawal",
        details: `Withdrawal ${txId} approved: wallet debit ₹${grossAmount}, deduction ₹${feeAmount}, payout ₹${payoutAmount}`,
        ipAddress: req.ip,
      });
    } else {
      const refundedBalance = Number((Number(user.walletBalance) + grossAmount).toFixed(2));
      await transaction
        .update(usersTable)
        .set({ walletBalance: refundedBalance.toFixed(2) })
        .where(eq(usersTable.id, tx.userId));
      if (wallet) {
        await transaction.update(walletsTable)
          .set({ balance: refundedBalance.toFixed(2) })
          .where(eq(walletsTable.userId, tx.userId));
      } else {
        await transaction.insert(walletsTable).values({
          userId: tx.userId,
          balance: refundedBalance.toFixed(2),
        });
      }
      await transaction.insert(auditLogsTable).values({
        adminId,
        action: "reject_withdrawal",
        details: `Withdrawal ${txId} rejected and ₹${grossAmount} refunded`,
        ipAddress: req.ip,
      });
    }

    await transaction
      .update(transactionsTable)
      .set({
        status: action === "approve" ? "completed" : "rejected",
        ...(action === "reject" ? { reason: typeof reason === "string" ? reason.trim().slice(0, 500) : null } : {}),
      })
      .where(and(eq(transactionsTable.id, txId), eq(transactionsTable.type, "withdrawal")));

    return "processed" as const;
  });

  if (outcome === "not-found") {
    res.status(404).json({ message: "Transaction not found", success: false });
    return;
  }
  if (outcome === "wrong-type") {
    res.status(400).json({ message: "This transaction is not a withdrawal", success: false });
    return;
  }
  if (outcome === "already-processed") {
    res.status(409).json({ message: "This withdrawal has already been processed", success: false });
    return;
  }
  if (outcome === "user-not-found") {
    res.status(409).json({ message: "The withdrawal owner could not be found", success: false });
    return;
  }

  res.json({ message: `Withdrawal ${action}d`, success: true });
});

// GET /admin/upi-settings
router.get("/admin/upi-settings", authenticateAdmin, async (req, res): Promise<void> => {
  const settings = await db.select().from(upiSettingsTable).orderBy(upiSettingsTable.displayOrder);
  res.json({ settings });
});

// POST /admin/upi-settings
router.post("/admin/upi-settings", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const { upiId, qrImageUrl, isActive = true, displayOrder = 0, userRangeStart, userRangeEnd } = req.body ?? {};
  if (
    !isValidUpiId(upiId) ||
    !isValidQrImage(qrImageUrl) ||
    typeof isActive !== "boolean" ||
    !Number.isInteger(Number(displayOrder)) ||
    Number(displayOrder) < 0 ||
    Number(displayOrder) > 10_000
  ) {
    res.status(400).json({ message: "Enter a valid UPI ID, image, active state, and display order", success: false });
    return;
  }

  const [setting] = await db.transaction(async (transaction) => {
    const [created] = await transaction.insert(upiSettingsTable).values({
      upiId: upiId.trim(),
      qrImageUrl: qrImageUrl || null,
      isActive,
      displayOrder: Number(displayOrder),
      userRangeStart,
      userRangeEnd,
    }).returning();
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "add_upi",
      details: `Added UPI setting #${created.id}`,
      ipAddress: req.ip,
    });
    return [created];
  });
  res.status(201).json(setting);
});

// PUT /admin/upi-settings/:settingId
router.put("/admin/upi-settings/:settingId", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.settingId) ? req.params.settingId[0] : req.params.settingId;
  const settingId = parseInt(raw, 10);
  const { upiId, qrImageUrl, isActive, displayOrder, userRangeStart, userRangeEnd } = req.body ?? {};
  if (
    !Number.isInteger(settingId) ||
    settingId <= 0 ||
    !isValidUpiId(upiId) ||
    !isValidQrImage(qrImageUrl) ||
    typeof isActive !== "boolean" ||
    !Number.isInteger(Number(displayOrder)) ||
    Number(displayOrder) < 0 ||
    Number(displayOrder) > 10_000
  ) {
    res.status(400).json({ message: "Enter a valid setting ID, UPI ID, image, active state, and display order", success: false });
    return;
  }

  const [setting] = await db.transaction(async (transaction) => {
    const [updated] = await transaction.update(upiSettingsTable)
      .set({
        upiId: upiId.trim(),
        qrImageUrl: qrImageUrl || null,
        isActive,
        displayOrder: Number(displayOrder),
        userRangeStart,
        userRangeEnd,
      })
      .where(eq(upiSettingsTable.id, settingId))
      .returning();
    if (!updated) return [undefined];
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "update_upi",
      details: `Updated UPI setting #${settingId}`,
      ipAddress: req.ip,
    });
    return [updated];
  });
  if (!setting) {
    res.status(404).json({ message: "UPI setting not found", success: false });
    return;
  }
  res.json(setting);
});

// DELETE /admin/upi-settings/:settingId
router.delete("/admin/upi-settings/:settingId", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const raw = Array.isArray(req.params.settingId) ? req.params.settingId[0] : req.params.settingId;
  const settingId = parseInt(raw, 10);
  if (!Number.isInteger(settingId) || settingId <= 0) {
    res.status(400).json({ message: "A valid setting ID is required", success: false });
    return;
  }
  const [deleted] = await db.transaction(async (transaction) => {
    const [setting] = await transaction.delete(upiSettingsTable)
      .where(eq(upiSettingsTable.id, settingId))
      .returning({ id: upiSettingsTable.id });
    if (!setting) return [undefined];
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "delete_upi",
      details: `Deleted UPI setting ${settingId}`,
      ipAddress: req.ip,
    });
    return [setting];
  });
  if (!deleted) {
    res.status(404).json({ message: "UPI setting not found", success: false });
    return;
  }
  res.json({ message: "UPI setting deleted", success: true });
});

// GET /admin/referrals
router.get("/admin/referrals", authenticateAdmin, async (req, res): Promise<void> => {
  const [totalResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(usersTable)
    .where(isNotNull(usersTable.referredBy));
  const [commissionResult] = await db
    .select({ total: sql<number>`coalesce(sum(${referralEarningsTable.amount}), 0)` })
    .from(referralEarningsTable)
    .where(eq(referralEarningsTable.status, "paid"));
  const referralCounts = await db
    .select({
      referrerId: usersTable.referredBy,
      count: sql<number>`count(*)`,
    })
    .from(usersTable)
    .where(isNotNull(usersTable.referredBy))
    .groupBy(usersTable.referredBy);
  const topIds = referralCounts
    .filter((row): row is typeof row & { referrerId: number } => row.referrerId !== null)
    .sort((left, right) => Number(right.count) - Number(left.count))
    .slice(0, 10)
    .map((row) => row.referrerId);

  const topReferrers = topIds.length > 0
    ? await db.select().from(usersTable).where(inArray(usersTable.id, topIds))
    : [];
  const referrerById = new Map(topReferrers.map((user) => [user.id, user]));
  const commissionByReferrer = topIds.length > 0
    ? await db
        .select({
          referrerId: referralEarningsTable.referrerId,
          total: sql<number>`coalesce(sum(${referralEarningsTable.amount}), 0)`,
        })
        .from(referralEarningsTable)
        .where(and(inArray(referralEarningsTable.referrerId, topIds), eq(referralEarningsTable.status, "paid")))
        .groupBy(referralEarningsTable.referrerId)
    : [];
  const betsByReferrer = topIds.length > 0
    ? await db
        .select({
          referrerId: usersTable.referredBy,
          total: sql<number>`coalesce(sum(${betsTable.amount}), 0)`,
        })
        .from(usersTable)
        .innerJoin(betsTable, eq(betsTable.userId, usersTable.id))
        .where(inArray(usersTable.referredBy, topIds))
        .groupBy(usersTable.referredBy)
    : [];
  const countByReferrer = new Map(
    referralCounts.map((row) => [Number(row.referrerId), Number(row.count)]),
  );
  const commissionMap = new Map(commissionByReferrer.map((row) => [row.referrerId, Number(row.total)]));
  const betsMap = new Map(betsByReferrer.map((row) => [Number(row.referrerId), Number(row.total)]));

  res.json({
    totalReferrals: Number(totalResult?.count || 0),
    totalCommissionPaid: Number(commissionResult?.total || 0),
    topReferrers: topIds.flatMap((id) => {
      const user = referrerById.get(id);
      return user ? [{
        id: user.id,
        name: user.name,
        mobile: user.mobile,
        joinedAt: user.createdAt,
        referralCount: countByReferrer.get(user.id) || 0,
        totalBets: betsMap.get(user.id) || 0,
        commissionEarned: commissionMap.get(user.id) || 0,
      }] : [];
    }),
  });
});

// GET /admin/analytics
router.get("/admin/analytics", authenticateAdmin, async (req, res): Promise<void> => {
  const requestedPeriod = String((req.query as any).period || "today");
  if (!["today", "week", "month"].includes(requestedPeriod)) {
    res.status(400).json({ message: "Period must be today, week, or month", success: false });
    return;
  }

  const period = requestedPeriod;
  const now = new Date();
  const dayCount = period === "week" ? 7 : period === "month" ? 30 : 1;
  const todayStart = getIstDayStart(now);
  const startDate = new Date(todayStart.getTime() - (dayCount - 1) * 24 * 60 * 60 * 1000);
  const transactionDateSql = sql`to_char(${transactionsTable.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
  const userDateSql = sql`to_char(${usersTable.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;

  const dailyTransactions = await db
    .select({
      date: sql<string>`${transactionDateSql}`,
      collection: sql<number>`coalesce(sum(case when ${transactionsTable.type} = 'bet' then ${transactionsTable.amount} else 0 end), 0)`,
      payout: sql<number>`coalesce(sum(case when ${transactionsTable.type} = 'win' then ${transactionsTable.amount} else 0 end), 0)`,
    })
    .from(transactionsTable)
    .where(and(gte(transactionsTable.createdAt, startDate), lt(transactionsTable.createdAt, now)))
    .groupBy(transactionDateSql);
  const dailyUsers = await db
    .select({
      date: sql<string>`${userDateSql}`,
      users: sql<number>`count(*)`,
    })
    .from(usersTable)
    .where(and(gte(usersTable.createdAt, startDate), lt(usersTable.createdAt, now)))
    .groupBy(userDateSql);

  const colorTotals = await db
    .select({
      selection: betsTable.selection,
      total: sql<number>`coalesce(sum(${betsTable.amount}), 0)`,
    })
    .from(betsTable)
    .where(and(
      gte(betsTable.createdAt, startDate),
      lt(betsTable.createdAt, now),
      eq(betsTable.betType, "color"),
    ))
    .groupBy(betsTable.selection);
  const colorCounts = { red: 0, yellow: 0, green: 0 };
  for (const row of colorTotals) {
    if (row.selection in colorCounts) {
      colorCounts[row.selection as keyof typeof colorCounts] = Number(row.total);
    }
  }

  const topBettorTotals = await db
    .select({
      userId: betsTable.userId,
      totalBetAmount: sql<number>`coalesce(sum(${betsTable.amount}), 0)`,
      betCount: sql<number>`count(*)`,
    })
    .from(betsTable)
    .where(and(gte(betsTable.createdAt, startDate), lt(betsTable.createdAt, now)))
    .groupBy(betsTable.userId)
    .orderBy(desc(sql`sum(${betsTable.amount})`))
    .limit(5);
  const bettorIds = topBettorTotals.map((row) => row.userId);
  const bettorUsers = bettorIds.length > 0
    ? await db.select().from(usersTable).where(inArray(usersTable.id, bettorIds))
    : [];
  const usersById = new Map(bettorUsers.map((user) => [user.id, user]));
  const dailyStats = Array.from({ length: dayCount }, (_, index) => {
    const date = new Date(startDate.getTime() + index * 24 * 60 * 60 * 1000 + IST_OFFSET_MS)
      .toISOString()
      .slice(0, 10);
    const transactionRow = dailyTransactions.find((row) => row.date === date);
    const userRow = dailyUsers.find((row) => row.date === date);
    return {
      date,
      collection: Number(transactionRow?.collection || 0),
      payout: Number(transactionRow?.payout || 0),
      users: Number(userRow?.users || 0),
    };
  });
  const collection = dailyStats.reduce((sum, item) => sum + item.collection, 0);
  const payout = dailyStats.reduce((sum, item) => sum + item.payout, 0);

  res.json({
    period,
    totalCollection: collection,
    totalPayout: payout,
    totalProfit: collection - payout,
    colorPopularity: colorCounts,
    dailyStats,
    topBettors: topBettorTotals.flatMap((row) => {
      const user = usersById.get(row.userId);
      return user ? [{
        id: user.id,
        name: user.name,
        mobile: user.mobile,
        totalBetAmount: Number(row.totalBetAmount),
        betCount: Number(row.betCount),
      }] : [];
    }),
  });
});

// GET /admin/game-settings
router.get("/admin/game-settings", authenticateAdmin, async (req, res): Promise<void> => {
  res.json(await getGameSettings());
});

// PUT /admin/game-settings
router.put("/admin/game-settings", authenticateAdmin, async (req, res): Promise<void> => {
  const adminId = (req as any).admin.id;
  const body = req.body;
  const validKeys = Object.keys(defaultGameSettings);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({ message: "Settings must be an object", success: false });
    return;
  }

  const unknownKeys = Object.keys(body).filter((key) => !validKeys.includes(key));
  if (unknownKeys.length > 0) {
    res.status(400).json({ message: `Unknown setting: ${unknownKeys[0]}`, success: false });
    return;
  }

  const current = await getGameSettings();
  const parsedEntries = Object.entries(body).map(([key, value]) => [key, Number(value)] as const);
  if (parsedEntries.some(([, value]) => !Number.isFinite(value))) {
    res.status(400).json({ message: "Every setting must be a valid number", success: false });
    return;
  }
  const inactiveSettings = new Set([
    "bettingWindowMinutes",
    "signupBonus",
    "referrerBonus",
    "bettingCommission",
    "level2Commission",
  ]);
  const inactiveChange = parsedEntries.find(([key, value]) =>
    inactiveSettings.has(key) && current[key as keyof typeof current] !== value,
  );
  if (inactiveChange) {
    res.status(400).json({
      message: "Betting-window and referral payout settings are not active yet; their rules must be confirmed before changing them.",
      success: false,
    });
    return;
  }
  const settings = { ...current, ...Object.fromEntries(parsedEntries) } as typeof defaultGameSettings;

  if (
    settings.minBetAmount < 1 ||
    settings.maxBetAmount < settings.minBetAmount ||
    settings.colorMultiplier <= 0 ||
    settings.numberMultiplier <= 0 ||
    !Number.isInteger(settings.bettingWindowMinutes) ||
    settings.bettingWindowMinutes < 1 ||
    settings.minDeposit < BASE_MIN_DEPOSIT ||
    settings.minWithdrawal < BASE_MIN_WITHDRAWAL ||
    settings.signupBonus < 0 ||
    settings.referrerBonus < 0 ||
    settings.bettingCommission < 0 ||
    settings.bettingCommission > 100 ||
    settings.level2Commission < 0 ||
    settings.level2Commission > 100
  ) {
    res.status(400).json({
      message: `Check the limits: deposits must be at least ₹${BASE_MIN_DEPOSIT}, withdrawals at least ₹${BASE_MIN_WITHDRAWAL}, and all values must be in range.`,
      success: false,
    });
    return;
  }

  await db.transaction(async (transaction) => {
    for (const [key, value] of parsedEntries) {
      await transaction.insert(gameSettingsTable)
        .values({ key, value: String(value) })
        .onConflictDoUpdate({
          target: gameSettingsTable.key,
          set: { value: String(value), updatedAt: new Date() },
        });
    }
    await transaction.insert(auditLogsTable).values({
      adminId,
      action: "update_game_settings",
      details: `Game settings updated: ${JSON.stringify(Object.fromEntries(parsedEntries))}`,
      ipAddress: req.ip,
    });
  });

  res.json(settings);
});

// GET /admin/audit-logs
router.get("/admin/audit-logs", authenticateAdmin, async (req, res): Promise<void> => {
  const { page = "1", limit = "50" } = req.query as any;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 50));
  const offset = (pageNum - 1) * limitNum;

  const logs = await db
    .select({
      id: auditLogsTable.id,
      adminId: auditLogsTable.adminId,
      action: auditLogsTable.action,
      details: auditLogsTable.details,
      ipAddress: auditLogsTable.ipAddress,
      createdAt: auditLogsTable.createdAt,
      adminName: adminUsersTable.username,
    })
    .from(auditLogsTable)
    .leftJoin(adminUsersTable, eq(auditLogsTable.adminId, adminUsersTable.id))
    .orderBy(desc(auditLogsTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  const [totalResult] = await db.select({ count: sql<number>`count(*)` }).from(auditLogsTable);

  res.json({
    logs: logs.map((l) => ({
      id: l.id,
      adminId: l.adminId,
      adminName: l.adminName || "Admin",
      action: l.action,
      details: l.details,
      ipAddress: l.ipAddress,
      createdAt: l.createdAt,
    })),
    total: Number(totalResult?.count || 0),
    page: pageNum,
  });
});

export default router;
