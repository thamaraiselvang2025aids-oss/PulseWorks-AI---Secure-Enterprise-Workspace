import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import Activity from "./models/Activity.js";
import ChatMessage from "./models/ChatMessage.js";
import User from "./models/User.js";
import { authCookieName } from "./middleware/auth.js";

let io;
const workspaceRoom = "workspace";

function getCookieValue(header, name) {
  for (const part of (header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }
  return secret;
}

export function initializeRealtime(server, allowedOrigins) {
  io = new Server(server, {
    maxHttpBufferSize: 16_384,
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    allowRequest(request, callback) {
      const origin = request.headers.origin;
      callback(null, !origin || allowedOrigins.includes(origin));
    },
  });

  io.use(async (socket, next) => {
    try {
      const token = getCookieValue(socket.handshake.headers.cookie, authCookieName);
      if (!token) return next(new Error("Authentication is required."));

      const payload = jwt.verify(token, getJwtSecret(), {
        algorithms: ["HS256"],
        issuer: "pulseworks-api",
        audience: "pulseworks-web",
      });
      if (typeof payload !== "object" || typeof payload.sub !== "string" || typeof payload.exp !== "number") {
        return next(new Error("Authentication is required."));
      }

      const user = await User.findById(payload.sub);
      if (!user) return next(new Error("Authentication is required."));
      socket.data.user = { id: user.id, name: user.name };
      socket.data.authExpiresAt = payload.exp * 1000;
      next();
    } catch (error) {
      if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError") {
        return next(new Error("Authentication is required."));
      }
      next(error);
    }
  });

  io.on("connection", (socket) => {
    socket.join(workspaceRoom);
    const expiryTimer = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, socket.data.authExpiresAt - Date.now()),
    );
    let messageWindowStartedAt = Date.now();
    let messagesInWindow = 0;

    socket.on("chat:send", async (input, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      const text = typeof input?.text === "string" ? input.text.trim() : "";
      if (!text || text.length > 1000) {
        return reply({ error: "Messages must contain 1 to 1000 characters." });
      }

      const now = Date.now();
      if (now - messageWindowStartedAt >= 60_000) {
        messageWindowStartedAt = now;
        messagesInWindow = 0;
      }
      messagesInWindow += 1;
      if (messagesInWindow > 20) {
        return reply({ error: "Please wait before sending more messages." });
      }

      try {
        const message = await ChatMessage.create({
          author: socket.data.user.id,
          authorName: socket.data.user.name,
          text,
        });
        const result = {
          _id: message.id,
          author: message.author,
          authorName: message.authorName,
          text: message.text,
          createdAt: message.createdAt,
        };
        io.to(workspaceRoom).emit("chat:message", result);
        reply({ message: result });
      } catch (error) {
        console.error("Failed to save a workspace chat message:", error);
        reply({ error: "Unable to send your message. Please try again." });
      }
    });
    socket.on("disconnect", () => clearTimeout(expiryTimer));
  });

  return io;
}

export async function recordActivity(actor, action, target) {
  try {
    const activity = await Activity.create({
      actor: actor.id,
      actorName: actor.name,
      action,
      target,
    });
    const result = {
      _id: activity.id,
      actorName: activity.actorName,
      action: activity.action,
      target: activity.target,
      createdAt: activity.createdAt,
    };
    io?.to(workspaceRoom).emit("activity:new", result);
    return result;
  } catch (error) {
    console.error("Failed to save workspace activity:", error);
    return null;
  }
}

export async function loadRecentChatMessages() {
  return ChatMessage.find().sort({ createdAt: -1 }).limit(50).lean().then((messages) => messages.reverse());
}

export async function loadRecentActivity() {
  return Activity.find().sort({ createdAt: -1 }).limit(50).lean();
}

