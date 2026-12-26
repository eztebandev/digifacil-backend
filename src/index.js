import express from "express";
import cors from "cors";
import { config } from "./config.js";
import coursesRoutes from "./routes/coursesRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import intranetRoutes from "./routes/intranetRoutes.js";
import leadsRoutes from "./routes/leadsRoutes.js";
import enrollmentRoutes from "./routes/enrollmentRoutes.js";

const app = express();
app.set("trust proxy", 1);

app.use(
  cors({
    origin: config.clientOrigins,
  })
);
app.use(express.json({ limit: "12mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api/courses", coursesRoutes);
app.use("/api/admin/enrollments", enrollmentRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/intranet", intranetRoutes);
app.use("/api/leads", leadsRoutes);

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ message: "Ocurrio un error interno en el servidor." });
});

app.listen(config.port, () => {
  console.log(`DigiFacil API ejecutandose en http://localhost:${config.port}`);
});
