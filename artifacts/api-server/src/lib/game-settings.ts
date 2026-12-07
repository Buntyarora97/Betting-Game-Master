import { db } from "@workspace/db";
import { gameSettingsTable } from "@workspace/db";

export const BASE_MIN_DEPOSIT = 100;
export const BASE_MIN_WITHDRAWAL = 500;

export const defaultGameSettings = {
  minBetAmount: 10,
  maxBetAmount: 10_000,
  colorMultiplier: 2,
  numberMultiplier: 9,
  bettingWindowMinutes: 5,
  minDeposit: BASE_MIN_DEPOSIT,
  minWithdrawal: BASE_MIN_WITHDRAWAL,
  signupBonus: 25,
  referrerBonus: 50,
  bettingCommission: 1,
  level2Commission: 0.5,
};

const legacyKeys: Partial<Record<keyof typeof defaultGameSettings, string>> = {
  minBetAmount: "min_bet",
  maxBetAmount: "max_bet",
  colorMultiplier: "color_multiplier",
  numberMultiplier: "number_multiplier",
  minDeposit: "min_deposit",
  minWithdrawal: "min_withdrawal",
  signupBonus: "signup_bonus",
  referrerBonus: "referrer_bonus",
  bettingCommission: "betting_commission",
  level2Commission: "level2_commission",
};

export async function getGameSettings() {
  const rows = await db.select().from(gameSettingsTable);
  const values = new Map(rows.map((row) => [row.key, row.value]));

  const resolved = Object.fromEntries(
    Object.entries(defaultGameSettings).map(([key, fallback]) => {
      const settingKey = key as keyof typeof defaultGameSettings;
      const raw = values.get(key) ?? (legacyKeys[settingKey] ? values.get(legacyKeys[settingKey]!) : undefined);
      const parsed = raw === undefined ? fallback : Number(raw);
      return [key, Number.isFinite(parsed) ? parsed : fallback];
    }),
  ) as typeof defaultGameSettings;

  return {
    ...resolved,
    minDeposit: Math.max(BASE_MIN_DEPOSIT, resolved.minDeposit),
    minWithdrawal: Math.max(BASE_MIN_WITHDRAWAL, resolved.minWithdrawal),
  };
}
