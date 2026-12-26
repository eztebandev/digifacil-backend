import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { parseValidPhone } from "../lib/phone.js";

const router = Router();
const rateWindowMs = 15 * 60 * 1000;
const maxRequestsPerWindow = 8;
const requestsByIp = new Map();
let lastRateCleanupAt = 0;

function cleanText(value, maxLength) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : null;
}

function rateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const current = requestsByIp.get(key);
  if (!current || now - current.startedAt >= rateWindowMs) {
    requestsByIp.set(key, { startedAt: now, count: 1 });
  } else if (current.count >= maxRequestsPerWindow) {
    return res.status(429).json({ message: "Recibimos varias solicitudes desde tu conexión. Inténtalo más tarde." });
  } else {
    current.count += 1;
  }

  if (now - lastRateCleanupAt >= rateWindowMs) {
    for (const [ip, entry] of requestsByIp) {
      if (now - entry.startedAt >= rateWindowMs) requestsByIp.delete(ip);
    }
    lastRateCleanupAt = now;
  }
  next();
}

router.post("/", rateLimit, async (req, res, next) => {
  try {
    // Honeypot: accept silently so basic bots do not learn that they were caught.
    if (cleanText(req.body?.website, 200)) return res.status(201).json({ received: true });

    const name = cleanText(req.body?.name, 120);
    const rawPhone = cleanText(req.body?.phone, 40);
    const countryCode = cleanText(req.body?.countryCode, 2)?.toUpperCase() || null;
    const email = cleanText(req.body?.email, 254);
    const preferredSchedule = cleanText(req.body?.preferredSchedule, 500);
    const courseId = cleanText(req.body?.courseId, 80);
    if (!name || name.length < 2) return res.status(400).json({ message: "Escribe tu nombre para poder contactarte." });
    if (!rawPhone) return res.status(400).json({ message: "Escribe un teléfono o WhatsApp válido." });
    if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) {
      return res.status(400).json({ message: "Selecciona un país válido para el teléfono." });
    }
    const parsedPhone = parseValidPhone(rawPhone, countryCode);
    if (!parsedPhone) {
      return res.status(400).json({ message: "Escribe un teléfono válido para el país seleccionado." });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: "Escribe un correo válido o deja el campo vacío." });
    }
    if (req.body?.consent !== true) {
      return res.status(400).json({ message: "Debes aceptar que DigiFácil te contacte sobre esta consulta." });
    }

    if (courseId) {
      const course = await prisma.course.findFirst({ where: { id: courseId, status: "PUBLIC" }, select: { id: true } });
      if (!course) return res.status(400).json({ message: "El curso seleccionado ya no está disponible." });
    }

    const lead = await prisma.lead.create({
      data: {
        name,
        phone: parsedPhone.formatInternational(),
        countryCode: parsedPhone.country || countryCode,
        normalizedPhone: parsedPhone.number,
        email,
        normalizedEmail: email?.toLowerCase() || null,
        preferredSchedule,
        courseId,
        source: cleanText(req.body?.source, 120) || "website",
        medium: cleanText(req.body?.medium, 120),
        campaign: cleanText(req.body?.campaign, 160),
        referrer: cleanText(req.body?.referrer, 500),
        landingPath: cleanText(req.body?.landingPath, 500),
        capturePoint: cleanText(req.body?.capturePoint, 120),
        consentedAt: new Date(),
      },
      select: { id: true },
    });
    return res.status(201).json({ received: true, id: lead.id });
  } catch (error) {
    next(error);
  }
});

export default router;
