import mongoose from "mongoose";

const taskSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 80,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 240,
      default: "",
    },
    priority: {
      type: String,
      enum: ["Low", "Medium", "High"],
      default: "Medium",
    },
    dueDate: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["To do", "In progress", "Done"],
      default: "To do",
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    attachments: {
      type: [{
        url: {
          type: String,
          required: true,
          validate: {
            validator: (value) => value.startsWith("https://"),
            message: "Attachment URLs must use HTTPS.",
          },
        },
        publicId: { type: String, required: true },
        originalName: { type: String, required: true },
        contentType: { type: String, required: true },
        size: { type: Number, required: true, min: 1, max: 5 * 1024 * 1024 },
      }],
      default: [],
    },
  },
  { timestamps: true, strict: "throw" },
);

export default mongoose.model("Task", taskSchema);
