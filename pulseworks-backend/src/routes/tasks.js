import { Router } from "express";
import mongoose from "mongoose";
import Task from "../models/Task.js";

const router = Router();
const taskFields = ["title", "description", "priority", "dueDate", "status", "assignedTo"];

function getTaskInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Request body must be a JSON object.");
    error.status = 400;
    throw error;
  }

  const input = Object.fromEntries(
    taskFields.filter((field) => Object.hasOwn(body, field)).map((field) => [field, body[field]]),
  );
  if (Object.keys(input).length === 0) {
    const error = new Error("Provide at least one supported task field.");
    error.status = 400;
    throw error;
  }

  if (input.dueDate === "") {
    input.dueDate = null;
  } else if (input.dueDate !== undefined && input.dueDate !== null) {
    const dateOnly = typeof input.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate);
    const parsedDate = new Date(input.dueDate);
    if (!dateOnly || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== input.dueDate) {
      const error = new Error("dueDate must be a valid YYYY-MM-DD date or null.");
      error.status = 400;
      throw error;
    }
    input.dueDate = parsedDate;
  }

  if (input.assignedTo !== undefined && input.assignedTo !== null
      && !mongoose.isObjectIdOrHexString(input.assignedTo)) {
    const error = new Error("assignedTo must be a valid user ID or null.");
    error.status = 400;
    throw error;
  }

  return input;
}

function validateId(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(Object.assign(new Error("Invalid task ID."), { status: 400 }));
  }
  next();
}

router.route("/")
  .get(async (req, res, next) => {
    try {
      res.json(await Task.find().sort({ createdAt: -1 }).populate("assignedTo", "name email"));
    } catch (error) {
      next(error);
    }
  })
  .post(async (req, res, next) => {
    try {
      const task = await Task.create(getTaskInput(req.body));
      res.status(201).json(task);
    } catch (error) {
      next(error);
    }
  });

router.route("/:id")
  .get(validateId, async (req, res, next) => {
    try {
      const task = await Task.findById(req.params.id).populate("assignedTo", "name email");
      if (!task) return next(Object.assign(new Error("Task not found."), { status: 404 }));
      res.json(task);
    } catch (error) {
      next(error);
    }
  })
  .patch(validateId, async (req, res, next) => {
    try {
      const task = await Task.findByIdAndUpdate(req.params.id, getTaskInput(req.body), {
        new: true,
        runValidators: true,
      }).populate("assignedTo", "name email");
      if (!task) return next(Object.assign(new Error("Task not found."), { status: 404 }));
      res.json(task);
    } catch (error) {
      next(error);
    }
  })
  .delete(validateId, async (req, res, next) => {
    try {
      const task = await Task.findByIdAndDelete(req.params.id);
      if (!task) return next(Object.assign(new Error("Task not found."), { status: 404 }));
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

export default router;
