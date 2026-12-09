import jwt from "jsonwebtoken";
import User from "../models/User.js";

export const authCookieName = "pulseworks_token";
const tokenLifetimeSeconds = 24 * 60 * 60;

function getAuthCookieOptions() {
  const configuredSameSite = process.env.COOKIE_SAME_SITE
    || (process.env.NODE_ENV === "production" ? "none" : "lax");
  const sameSite = configuredSameSite.toLowerCase();
  if (!["strict", "lax", "none"].includes(sameSite)) {
    throw new Error("COOKIE_SAME_SITE must be set to strict, lax, or none.");
  }

  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
  };
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }
  return secret;
}

export function setAuthCookie(res, user) {
  const token = jwt.sign(
    { role: user.role },
    getJwtSecret(),
    {
      algorithm: "HS256",
      subject: user.id,
      issuer: "pulseworks-api",
      audience: "pulseworks-web",
      expiresIn: tokenLifetimeSeconds,
    },
  );
  res.cookie(authCookieName, token, {
    ...getAuthCookieOptions(),
    maxAge: tokenLifetimeSeconds * 1000,
  });
}

export function clearAuthCookie(res) {
  res.clearCookie(authCookieName, getAuthCookieOptions());
}

export async function requireAuth(req, res, next) {
  const token = req.cookies?.[authCookieName];
  if (!token) {
    return next(Object.assign(new Error("Authentication is required."), { status: 401 }));
  }

  try {
    const payload = jwt.verify(token, getJwtSecret(), {
      algorithms: ["HS256"],
      issuer: "pulseworks-api",
      audience: "pulseworks-web",
    });
    if (typeof payload !== "object" || typeof payload.sub !== "string") {
      return next(Object.assign(new Error("Authentication is required."), { status: 401 }));
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      return next(Object.assign(new Error("Authentication is required."), { status: 401 }));
    }
    req.user = user;
    next();
  } catch (error) {
    if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError") {
      clearAuthCookie(res);
      return next(Object.assign(new Error("Authentication is required."), { status: 401 }));
    }
    next(error);
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(Object.assign(new Error("You do not have permission to perform this action."), { status: 403 }));
    }
    next();
  };
}
