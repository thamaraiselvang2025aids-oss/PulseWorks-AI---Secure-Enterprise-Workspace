import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      unique: true,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ["Admin", "Member"],
      default: "Member",
      required: true,
    },
  },
  {
    timestamps: true,
    strict: "throw",
    toJSON: {
      transform(document, result) {
        delete result.passwordHash;
        delete result.__v;
        return result;
      },
    },
  },
);

export default mongoose.model("User", userSchema);
