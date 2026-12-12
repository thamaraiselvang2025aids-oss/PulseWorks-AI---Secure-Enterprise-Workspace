import mongoose from "mongoose";

const activitySchema = new mongoose.Schema(
  {
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    actorName: { type: String, required: true, maxlength: 80 },
    action: { type: String, required: true, maxlength: 80 },
    target: { type: String, required: true, maxlength: 120 },
  },
  { timestamps: true, strict: "throw" },
);

activitySchema.index({ createdAt: -1 });

export default mongoose.model("Activity", activitySchema);
