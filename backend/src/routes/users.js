import { Router } from "express";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import Task from "../models/Task.js";
import User from "../models/User.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { recordActivity } from "../realtime.js";

const router = Router();
router.use(requireAuth, requireRole("Admin"));
const userFields = ["name", "email", "role"];

function getUserInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Request body must be a JSON object.");
    error.status = 400;
    throw error;
  }

  const input = Object.fromEntries(
    userFields.filter((field) => Object.hasOwn(body, field)).map((field) => [field, body[field]]),
  );
  if (Object.keys(input).length === 0) {
    const error = new Error("Provide at least one supported user field.");
    error.status = 400;
    throw error;
  }

  return input;
}

function validateId(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(Object.assign(new Error("Invalid user ID."), { status: 400 }));
  }
  next();
}

router.route("/")
  .get(async (req, res, next) => {
    try {
      res.json(await User.find().sort({ createdAt: -1 }));
    } catch (error) {
      next(error);
    }
  })
  .post(async (req, res, next) => {
    try {
      const input = getUserInput(req.body);
      if (typeof req.body.password !== "string"
          || req.body.password.length < 10
          || Buffer.byteLength(req.body.password, "utf8") > 72) {
        return next(Object.assign(
          new Error("Password must be at least 10 characters and no more than 72 bytes."),
          { status: 400 },
        ));
      }
      const user = await User.create({
        ...input,
        passwordHash: await bcrypt.hash(req.body.password, 12),
      });
      await recordActivity(req.user, "added a teammate", user.name);
      res.status(201).json(user);
    } catch (error) {
      next(error);
    }
  });

router.route("/:id")
  .get(validateId, async (req, res, next) => {
    try {
      const user = await User.findById(req.params.id);
      if (!user) return next(Object.assign(new Error("User not found."), { status: 404 }));
      res.json(user);
    } catch (error) {
      next(error);
    }
  })
  .patch(validateId, async (req, res, next) => {
    try {
      const user = await User.findByIdAndUpdate(req.params.id, getUserInput(req.body), {
        new: true,
        runValidators: true,
      });
      if (!user) return next(Object.assign(new Error("User not found."), { status: 404 }));
      await recordActivity(req.user, "updated teammate", user.name);
      res.json(user);
    } catch (error) {
      next(error);
    }
  })
  .delete(validateId, async (req, res, next) => {
    try {
      const user = await User.findByIdAndDelete(req.params.id);
      if (!user) return next(Object.assign(new Error("User not found."), { status: 404 }));
      await Task.updateMany({ assignedTo: user._id }, { $set: { assignedTo: null } });
      await recordActivity(req.user, "removed teammate", user.name);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

export default router;
