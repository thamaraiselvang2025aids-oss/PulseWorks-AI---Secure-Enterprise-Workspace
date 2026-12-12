import { Router } from "express";
import bcrypt from "bcryptjs";
import User from "../models/User.js";
import { clearAuthCookie, requireAuth, setAuthCookie } from "../middleware/auth.js";

const router = Router();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const bcryptMaximumBytes = 72;

function validateCredentials(body, includeName = false) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 });
  }

  const { name, email, password } = body;
  if (includeName && (typeof name !== "string" || !name.trim() || name.trim().length > 80)) {
    throw Object.assign(new Error("Name must contain 1 to 80 characters."), { status: 400 });
  }
  if (typeof email !== "string" || email.trim().length > 254 || !emailPattern.test(email.trim())) {
    throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  }
  if (typeof password !== "string"
      || password.length < 10
      || Buffer.byteLength(password, "utf8") > bcryptMaximumBytes) {
    throw Object.assign(new Error("Password must be at least 10 characters and no more than 72 bytes."), { status: 400 });
  }
  return { name: name?.trim(), email: email.trim().toLowerCase(), password };
}

function getSafeUser(user) {
  return { _id: user.id, name: user.name, email: user.email, role: user.role };
}

router.post("/register", async (req, res, next) => {
  try {
    const { name, email, password } = validateCredentials(req.body, true);
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, passwordHash, role: "Member" });
    setAuthCookie(res, user);
    res.status(201).json({ user: getSafeUser(user) });
  } catch (error) {
    next(error);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = validateCredentials(req.body);
    const user = await User.findOne({ email }).select("+passwordHash");
    const passwordMatches = typeof user?.passwordHash === "string"
      && await bcrypt.compare(password, user.passwordHash);
    if (!passwordMatches) {
      return next(Object.assign(new Error("Email or password is incorrect."), { status: 401 }));
    }
    setAuthCookie(res, user);
    res.json({ user: getSafeUser(user) });
  } catch (error) {
    next(error);
  }
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: getSafeUser(req.user) });
});

router.post("/logout", (req, res) => {
  clearAuthCookie(res);
  res.status(204).end();
});

export default router;
