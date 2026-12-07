import { Request, Response, NextFunction } from "express";
import { verifyAccessToken } from "../lib/auth.js";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ message: "Unauthorized", success: false });
    return;
  }

  const token = authHeader.split(" ")[1];
  let decoded: ReturnType<typeof verifyAccessToken>;
  try {
    decoded = verifyAccessToken(token);
  } catch {
    res.status(401).json({ message: "Invalid or expired token", success: false });
    return;
  }

  try {
    const [user] = await db
      .select({ id: usersTable.id, isBlocked: usersTable.isBlocked })
      .from(usersTable)
      .where(eq(usersTable.id, decoded.id));
    if (!user) {
      res.status(401).json({ message: "Account not found", success: false });
      return;
    }
    if (user.isBlocked) {
      res.status(403).json({ message: "Account is blocked", success: false });
      return;
    }
    (req as any).user = decoded;
    next();
  } catch (error) {
    next(error);
  }
}

export function authenticateAdmin(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ message: "Unauthorized", success: false });
    return;
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = verifyAccessToken(token);
    if (decoded.role !== "admin" && decoded.role !== "super_admin") {
      res.status(403).json({ message: "Forbidden", success: false });
      return;
    }
    (req as any).admin = decoded;
    next();
  } catch {
    res.status(401).json({ message: "Invalid or expired token", success: false });
  }
}
