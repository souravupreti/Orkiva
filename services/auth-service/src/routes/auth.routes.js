import crypto from "node:crypto";
import express from "express";
import argon2 from "argon2";
import { z } from "zod";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { prisma } from "@orkiva/database";
import { authenticate } from "../middleware/auth.middleware.js";

const router = express.Router();

const REFRESH_COOKIE_NAME = "orkiva_refresh_token";
const REFRESH_TOKEN_MAX_AGE_MS =
  env.refreshTokenExpiresInDays * 24 * 60 * 60 * 1000;

// Precomputed dummy hash so unknown-email logins still run Argon2 verify (reduces timing leak)
const DUMMY_PASSWORD_HASH = await argon2.hash(
  crypto.randomBytes(32).toString("hex"),
  { type: argon2.argon2id }
);

const generateOpaqueToken = () => crypto.randomBytes(48).toString("base64url");

const hashToken = (rawToken) =>
  crypto.createHash("sha256").update(rawToken).digest("hex");

const signAccessToken = (userId) =>
  jwt.sign({ sub: userId }, env.jwtSecret, {
    algorithm: "HS256",
    expiresIn: env.jwtExpiresIn,
    issuer: "orkiva-auth"
  });

const getCookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax",
  secure: env.nodeEnv === "production",
  path: "/"
});

const setRefreshCookie = (res, rawToken) => {
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    ...getCookieOptions(),
    maxAge: REFRESH_TOKEN_MAX_AGE_MS
  });
};

const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, getCookieOptions());
};

const readCookie = (cookieHeader, name) => {
  if (typeof cookieHeader !== "string" || !cookieHeader) {
    return null;
  }

  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }

  return null;
};

const extractRefreshToken = (req) => {
  const fromBody =
    typeof req.body?.refreshToken === "string"
      ? req.body.refreshToken.trim()
      : "";
  if (fromBody) {
    return fromBody;
  }

  return readCookie(req.headers.cookie, REFRESH_COOKIE_NAME);
};

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128)
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128)
});

router.get("/me", authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: {
        id: req.user.id
      },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true
      }
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "User account not found"
      });
    }

    return res.status(200).json({
      success: true,
      user
    });
  } catch (error) {
    next(error);
  }
});

router.post("/register", async (req, res, next) => {
  try {
    const result = registerSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid registration data",
        errors: result.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message
        }))
      });
    }

    const { name, password } = result.data;
    const email = result.data.email.toLowerCase();

    const existingUser = await prisma.user.findUnique({
      where: { email }
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "Email is already registered"
      });
    }

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id
    });

    const user = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash
      },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true
      }
    });

    const accessToken = signAccessToken(user.id);
    const refreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS);

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(refreshToken),
        familyId: crypto.randomUUID(),
        expiresAt
      }
    });

    setRefreshCookie(res, refreshToken);

    return res.status(201).json({
      success: true,
      message: "Account created successfully",
      accessToken,
      user
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Email is already registered"
      });
    }

    next(error);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const result = loginSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid login data"
      });
    }

    const email = result.data.email.toLowerCase();
    const { password } = result.data;

    const user = await prisma.user.findUnique({
      where: { email }
    });

    if (!user) {
      await argon2.verify(DUMMY_PASSWORD_HASH, password).catch(() => {});
      return res.status(401).json({
        success: false,
        message: "Invalid email or password"
      });
    }

    const isPasswordValid = await argon2.verify(user.passwordHash, password);

    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password"
      });
    }

    const accessToken = signAccessToken(user.id);
    const refreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS);

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(refreshToken),
        familyId: crypto.randomUUID(),
        expiresAt
      }
    });

    setRefreshCookie(res, refreshToken);

    return res.status(200).json({
      success: true,
      message: "Login successful",
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post("/refresh", async (req, res, next) => {
  try {
    const rawToken = extractRefreshToken(req);

    if (!rawToken) {
      return res.status(401).json({
        success: false,
        message: "Refresh token is required"
      });
    }

    const incomingHash = hashToken(rawToken);
    const now = new Date();
    const newRawToken = generateOpaqueToken();
    const newExpiresAt = new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS);

    const outcome = await prisma.$transaction(async (tx) => {
      const existing = await tx.refreshToken.findUnique({
        where: { tokenHash: incomingHash }
      });

      if (!existing) {
        return {
          status: 401,
          message: "Invalid refresh token"
        };
      }

      // Reuse detection: revoked token presented again -> revoke entire family
      if (existing.revokedAt !== null) {
        await tx.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: now }
        });

        return {
          status: 401,
          reuseDetected: true,
          familyId: existing.familyId,
          userId: existing.userId,
          message: "Refresh token reuse detected; session revoked"
        };
      }

      if (existing.expiresAt <= now) {
        await tx.refreshToken.updateMany({
          where: { id: existing.id, revokedAt: null },
          data: { revokedAt: now }
        });

        return {
          status: 401,
          message: "Refresh token has expired"
        };
      }

      // Conditional update prevents two concurrent requests from rotating the same token
      const revoked = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: now }
      });

      if (revoked.count !== 1) {
        await tx.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: now }
        });

        return {
          status: 401,
          reuseDetected: true,
          familyId: existing.familyId,
          userId: existing.userId,
          message: "Refresh token reuse detected; session revoked"
        };
      }

      const nextToken = await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          tokenHash: hashToken(newRawToken),
          familyId: existing.familyId,
          expiresAt: newExpiresAt
        },
        select: { id: true }
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { replacedByTokenId: nextToken.id }
      });

      return {
        status: 200,
        userId: existing.userId
      };
    });

    if (outcome.status !== 200) {
      if (outcome.reuseDetected) {
        req.log?.warn(
          { userId: outcome.userId, familyId: outcome.familyId },
          "Refresh token reuse detected; revoked token family"
        );
      }

      clearRefreshCookie(res);
      return res.status(outcome.status).json({
        success: false,
        message: outcome.message
      });
    }

    const accessToken = signAccessToken(outcome.userId);
    setRefreshCookie(res, newRawToken);

    return res.status(200).json({
      success: true,
      message: "Token refreshed successfully",
      accessToken,
      refreshToken: newRawToken
    });
  } catch (error) {
    next(error);
  }
});

router.post("/logout", async (req, res, next) => {
  try {
    const rawToken = extractRefreshToken(req);

    if (rawToken) {
      await prisma.refreshToken.updateMany({
        where: {
          tokenHash: hashToken(rawToken),
          revokedAt: null
        },
        data: {
          revokedAt: new Date()
        }
      });
    }

    clearRefreshCookie(res);

    return res.status(200).json({
      success: true,
      message: "Logged out successfully"
    });
  } catch (error) {
    next(error);
  }
});

router.post("/logout-all", authenticate, async (req, res, next) => {
  try {
    const result = await prisma.refreshToken.updateMany({
      where: {
        userId: req.user.id,
        revokedAt: null
      },
      data: {
        revokedAt: new Date()
      }
    });

    clearRefreshCookie(res);

    return res.status(200).json({
      success: true,
      message: "Logged out from all sessions",
      revokedCount: result.count
    });
  } catch (error) {
    next(error);
  }
});

export default router;
