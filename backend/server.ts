import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import cookieParser from "cookie-parser";

import { verifyJWT } from "./jwt";
import loginRoutes from "./routes/loginRoutes";
import userRoutes from "./routes/userRoutes";
import transactionRoutes from "./routes/transactionRoutes";
import dashboardRoutes from "./routes/dashboardRoutes";
import recurringTransactionRoutes from "./routes/recurringTransactionRoutes";
import friendRoutes from "./routes/friendRoutes";
import goalRoutes from "./routes/goalRoutes";
import goalParticipantRoutes from "./routes/goalParticipantRoutes";
import { initSchema } from "./db/schema";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5100;

const rawBasePath = process.env.APP_BASE_PATH ?? "";
if (rawBasePath && !/^\/[a-z][a-z0-9-]{2,30}$/.test(rawBasePath)) {
  throw new Error(`Invalid APP_BASE_PATH: ${rawBasePath}`);
}
const appName =
  process.env.APP_NAME ||
  (rawBasePath ? rawBasePath.slice(1) : "fireflow");

const allowedOrigin = process.env.CORS_ORIGIN || process.env.APP_PUBLIC_ORIGIN;
app.use(
  cors({
    origin: allowedOrigin ? allowedOrigin : false,
    credentials: Boolean(allowedOrigin),
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token"],
  })
);

app.use(cookieParser());
app.use(express.json());

const apiRouter = express.Router();

apiRouter.get("/api/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    app: appName,
    basePath: rawBasePath || `/${appName}`,
  });
});

apiRouter.use("/login", loginRoutes);
apiRouter.use("/api", verifyJWT);
apiRouter.use("/api/users", userRoutes);
apiRouter.use("/api/transactions", transactionRoutes);
apiRouter.use("/api/dashboard", dashboardRoutes);
apiRouter.use("/api/recurring-transactions", recurringTransactionRoutes);
apiRouter.use("/api/friends", friendRoutes);
apiRouter.use("/api/goals", goalRoutes);
apiRouter.use("/api/goal-participants", goalParticipantRoutes);

// Mount both at root (for internal BFF container calls) and beneath APP_BASE_PATH when configured
app.use("/", apiRouter);
if (rawBasePath) {
  app.use(rawBasePath, apiRouter);
}

initSchema()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
