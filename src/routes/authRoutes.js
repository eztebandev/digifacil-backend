import { Router } from "express";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";

const router = Router();

function buildToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, email: user.email, username: user.username },
    config.jwtSecret,
    { expiresIn: "8h" }
  );
}

router.post("/login", async (req, res, next) => {
  try {
    const { identifier, password } = req.body;
    if (typeof identifier !== "string" || typeof password !== "string") {
      return res.status(400).json({ message: "Credenciales invalidas." });
    }

    const normalized = identifier.trim().toLowerCase();
    const user = await prisma.user.findFirst({
      where: {
        OR: [{ email: normalized }, { username: normalized }],
        isActive: true,
      },
    });

    if (!user) {
      return res.status(401).json({ message: "Credenciales invalidas." });
    }

    const validPassword = await bcrypt.compare(password, user.passwordHash);
    if (!validPassword) {
      return res.status(401).json({ message: "Credenciales invalidas." });
    }

    return res.json({
      token: buildToken(user),
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/activate", async (req, res, next) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!token || password.length < 10) {
      return res.status(400).json({ message: "El enlace o la contraseña no son válidos. Usa al menos 10 caracteres." });
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const activation = await prisma.accountActivation.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!activation || activation.usedAt || activation.expiresAt <= new Date() || activation.user.isActive) {
      return res.status(400).json({ message: "El enlace venció o ya fue utilizado. Solicita un nuevo acceso al administrador." });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const now = new Date();
    await prisma.$transaction([
      prisma.user.update({ where: { id: activation.userId }, data: { passwordHash, isActive: true } }),
      prisma.accountActivation.update({ where: { id: activation.id }, data: { usedAt: now } }),
      prisma.accountActivation.updateMany({
        where: { userId: activation.userId, id: { not: activation.id }, usedAt: null },
        data: { usedAt: now },
      }),
    ]);
    res.json({ message: "Contraseña creada. Ya puedes iniciar sesión." });
  } catch (error) {
    next(error);
  }
});

export default router;
