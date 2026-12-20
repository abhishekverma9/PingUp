// ========================
// 📦 Imports & Config
// ========================
import express from "express";
import "dotenv/config";
import cors from "cors";
import http from "http";
import { Server } from "socket.io";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";

import userRouter from "./routes/userRoutes.js";
import postRouter from "./routes/postRoutes.js";
import connRouter from "./routes/connectionRoutes.js";
import storyRouter from "./routes/storyRoutes.js";

import { pool, connectDB } from "./config/db.js";
import connectCloudinary from "./config/cloudinary.js";
import { cleanupExpiredStories, cleanupExpiredSessions } from "./config/utils.js";
import messageRouter from "./routes/messageRoutes.js";
import { typingIndicator } from "./controllers/chatController.js";
import commentRouter from "./routes/commentRoutes.js";
 
import Message from "./models/MessageModel.js"; 
import Chat from "./models/ChatModel.js";
import notificationRouter from "./routes/notificationRoutes.js";
import globalErrorHandler from "./middleware/errorMiddleware.js";


// ========================
// 🚀 App & Server Setup
// ========================
const app = express();
app.set("trust proxy", 1);
const port = process.env.PORT || 3000;

// Wrap express in an HTTP server (required for Socket.IO)
const server = http.createServer(app);

// ========================
// ⚡ Initialize Socket.IO
// ========================
export const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || "http://localhost:5173", 
    methods: ["GET", "POST"]
  }
});

// ========================
// 👥 Online Users Tracker
// ========================
export const onlineUsers = {};

io.use((socket, next) => {
  const authHeader = socket.handshake.headers?.authorization;
  const headerToken = authHeader?.startsWith("Bearer ") ? authHeader.split(" ")[1] : null;
  const token = socket.handshake.auth?.token || headerToken;

  if (!token) {
    return next(new Error("Authentication error: No token provided"));
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    socket.userId = decoded.id;
    next();
  } catch (err) {
    return next(new Error("Authentication error: Invalid or expired token"));
  }
});

io.on("connection", (socket) => {
  const userId = socket.userId;
  console.log("🟢 User connected:", userId);
  
  if (userId) {
    if (!onlineUsers[userId]) onlineUsers[userId] = [];
    onlineUsers[userId].push(socket.id);
    socket.join(userId);
  }

  io.emit("getOnlineUsers", Object.keys(onlineUsers));

  socket.on("joinChat", async (chatId) => {
    try {
      const chat = await Chat.findById(chatId);
      if (!chat || (chat.user1 !== userId && chat.user2 !== userId)) return;
      socket.join(chatId);
      console.log(`📥 User ${userId} joined chat room ${chatId}`);
    } catch (err) {
      console.error("Error joining chat room:", err);
    }
  });
  
  typingIndicator(socket, io);

  socket.on("sendMessage", ({ receiverId, message }) => {
    if (onlineUsers[receiverId]) {
      onlineUsers[receiverId].forEach(sockId => {
        io.to(sockId).emit("receiveMessage", message);
      });
    }
  });

  // ✅ UPDATED: Message delivered
  socket.on("messageDelivered", async ({ messageId, chatId }) => {
    try {
      const chat = await Chat.findById(chatId);
      if (!chat || (chat.user1 !== userId && chat.user2 !== userId)) return;

      // Use our new MySQL method
      await Message.updateStatus(messageId, "delivered");

      const receiverId = chat.user1 === userId ? chat.user2 : chat.user1;
      onlineUsers[receiverId]?.forEach(sockId => {
        io.to(sockId).emit("messageDelivered", { chatId, messageId });
      });
    } catch (err) {
      console.error("Error marking message as delivered:", err);
    }
  });

  // ✅ UPDATED: Message seen
  socket.on("messageSeen", async ({ chatId, messageIds }) => {
    try {
      const chat = await Chat.findById(chatId);
      if (!chat || (chat.user1 !== userId && chat.user2 !== userId)) return;

      // Use our new MySQL method to handle the read_by junction table and status
      await Message.markAsRead(messageIds, userId);

      const receiverId = chat.user1 === userId ? chat.user2 : chat.user1;
      const receiverSockets = onlineUsers[receiverId] || [];
      receiverSockets.forEach(sockId => {
        io.to(sockId).emit("messagesSeen", { chatId, messageIds, userId });
      });
    } catch (err) {
      console.error("Error marking messages as seen:", err);
    }
  });
  // ========================
  // 🎤 Audio / Video Call
  // ========================
  socket.on("callUser", ({ userToCall, signalData, callType }) => {
    const targetSockets = onlineUsers[userToCall] || [];
    targetSockets.forEach(sockId => {
      io.to(sockId).emit("incomingCall", { signalData, from: userId, callType });
    });
  });

  socket.on("answerCall", ({ to, signal }) => {
    const targetSockets = onlineUsers[to] || [];
    targetSockets.forEach(sockId => {
      io.to(sockId).emit("callAccepted", signal);
    });
  });

  socket.on("iceCandidate", ({ candidate, to }) => {
    const targetSockets = onlineUsers[to] || [];
    targetSockets.forEach(sockId => {
      io.to(sockId).emit("iceCandidate", candidate);
    });
  });

  socket.on("endCall", ({ userId: targetUserId }) => {
    const targetSockets = onlineUsers[targetUserId] || [];
    targetSockets.forEach(sockId => {
      io.to(sockId).emit("callEnded", { userId });
    });
  });

  socket.on("disconnect", () => {
    console.log("🔴 User disconnected:", userId);
    if (userId && onlineUsers[userId]) {
      onlineUsers[userId] = onlineUsers[userId].filter(id => id !== socket.id);
      if (onlineUsers[userId].length === 0) delete onlineUsers[userId];
    }
    io.emit("getOnlineUsers", Object.keys(onlineUsers));
  });
});

// ========================
// 🧰 Middleware Setup
// ========================
app.use(express.json({ limit: "5mb" }));
app.use(cookieParser());
app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173", 
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization'] 
  })
);

// ========================
// 🗄️ Connect Databases & Cloudinary
// ========================
connectDB();
connectCloudinary();

// ========================
// 🛣️ API Routes
// ========================
app.get("/", (req, res) => {
  res.send("✅ Server is running smoothly!");
});
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", db: "connected" });
  } catch (err) {
    console.error("❌ Health check DB error:", err.message);
    res.status(503).json({ status: "error", db: "disconnected" });
  }
});
app.use("/api/user", userRouter);
app.use("/api/post", postRouter);
app.use("/api/conn", connRouter);
app.use("/api/story", storyRouter);
app.use('/api/message', messageRouter);
app.use('/api/comment', commentRouter);
app.use("/api/notifications", notificationRouter);

// ========================
// 🛑 Global Error Handler
// ========================
app.use(globalErrorHandler);


// ========================
// 🕒 Background Tasks
// ========================
setInterval(cleanupExpiredStories, 60 * 1000);
cleanupExpiredSessions();
setInterval(cleanupExpiredSessions, 60 * 60 * 1000);

// ========================
// 🚀 Start Server
// ========================
server.listen(port, () => {
  console.log(`🔥 Server running on port ${port}`);
});