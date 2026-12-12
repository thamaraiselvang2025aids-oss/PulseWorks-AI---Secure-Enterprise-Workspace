import { Router } from "express";
import { v2 as cloudinary } from "cloudinary";
import { fileTypeFromBuffer } from "file-type";
import mongoose from "mongoose";
import multer from "multer";
import Task from "../models/Task.js";
import { requireAuth } from "../middleware/auth.js";
import { recordActivity } from "../realtime.js";

const router = Router();
router.use(requireAuth);
const taskFields = ["title", "description", "priority", "dueDate", "status", "assignedTo"];
const maxAttachmentSize = 5 * 1024 * 1024;
const uploadAttachment = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxAttachmentSize, files: 1, fields: 0, parts: 1 },
  fileFilter(req, file, callback) {
    if (!file.mimetype.startsWith("image/")) {
      return callback(Object.assign(new Error("Only image attachments are allowed."), { status: 400 }));
    }
    callback(null, true);
  },
});

function uploadToCloudinary(file) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: "pulseworks/tasks", resource_type: "image", secure: true },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      },
    );
    stream.end(file.buffer);
  });
}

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
      await recordActivity(req.user, "created task", task.title);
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
      await recordActivity(req.user, "updated task", task.title);
      res.json(task);
    } catch (error) {
      next(error);
    }
  })
  .delete(validateId, async (req, res, next) => {
    try {
      const task = await Task.findByIdAndDelete(req.params.id);
      if (!task) return next(Object.assign(new Error("Task not found."), { status: 404 }));
      await recordActivity(req.user, "deleted task", task.title);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

router.post("/:id/attachments", validateId, uploadAttachment.single("attachment"), async (req, res, next) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) return next(Object.assign(new Error("Task not found."), { status: 404 }));
    if (!req.file) {
      return next(Object.assign(new Error("Choose an image attachment to upload."), { status: 400 }));
    }

    const detectedType = await fileTypeFromBuffer(req.file.buffer);
    if (!detectedType?.mime.startsWith("image/")) {
      return next(Object.assign(new Error("The uploaded file is not a supported image."), { status: 400 }));
    }

    const cloudinaryConfigured = process.env.CLOUDINARY_CLOUD_NAME
      && process.env.CLOUDINARY_API_KEY
      && process.env.CLOUDINARY_API_SECRET;
    if (!cloudinaryConfigured) {
      return next(Object.assign(new Error("Image uploads are not configured."), { status: 503 }));
    }

    const uploaded = await uploadToCloudinary(req.file);
    if (!uploaded?.secure_url?.startsWith("https://") || !uploaded.public_id) {
      return next(Object.assign(new Error("Image storage returned an invalid secure URL."), { status: 502 }));
    }

    task.attachments.push({
      url: uploaded.secure_url,
      publicId: uploaded.public_id,
      originalName: req.file.originalname,
      contentType: detectedType.mime,
      size: req.file.size,
    });
    try {
      await task.save();
    } catch (error) {
      try {
        await cloudinary.uploader.destroy(uploaded.public_id, { resource_type: "image" });
      } catch (cleanupError) {
        console.error("Failed to remove an unlinked Cloudinary image:", cleanupError);
      }
      throw error;
    }
    await task.populate("assignedTo", "name email");
    await recordActivity(req.user, "added an attachment to", task.title);
    res.status(201).json(task);
  } catch (error) {
    next(error);
  }
});

export default router;
