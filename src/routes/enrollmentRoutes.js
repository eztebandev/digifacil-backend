import { Router } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { authenticateAdmin } from "../middleware/authMiddleware.js";
import { prisma } from "../lib/prisma.js";
import { config } from "../config.js";
import { createActivationToken, sendActivationEmail } from "../lib/accountActivation.js";
import { parseValidPhone } from "../lib/phone.js";
import { lockGroupAndAssertSeat } from "../lib/groupCapacity.js";

const router = Router();
const proofBucket = "digifacil-payment-proofs";
const allowedProofTypes = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);
const maxProofSize = 8 * 1024 * 1024;

const enrollmentInclude = {
  group: { include: { course: { select: { id: true, title: true, currency: true, priceAmount: true } } } },
  waitlistEntry: true,
  student: { include: { user: { select: { email: true, username: true, isActive: true } } } },
  lead: { select: { id: true, name: true, email: true, phone: true } },
};

function cleanText(value, maxLength) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : null;
}

function normalizeCustomerPhone(phone, countryCode) {
  if (!phone) return { phone: null, countryCode: null, normalizedPhone: null };
  const parsed = parseValidPhone(phone, countryCode || null);
  if (!parsed) return null;
  return {
    phone: parsed.formatInternational(),
    countryCode: parsed.country || countryCode || null,
    normalizedPhone: parsed.number,
  };
}

function fullName(firstName, lastName) {
  return `${firstName} ${lastName}`.trim();
}

function safeStoragePath(path) {
  return String(path || "").split("/").map(encodeURIComponent).join("/");
}

function storageHeaders() {
  return {
    Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
    apikey: config.supabaseServiceRoleKey,
  };
}

async function ensureProofBucket() {
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    throw new Error("Falta configurar el almacenamiento privado de Supabase.");
  }
  const baseUrl = config.supabaseUrl.replace(/\/$/, "");
  const existing = await fetch(`${baseUrl}/storage/v1/bucket/${proofBucket}`, { headers: storageHeaders() });
  if (existing.ok) return;
  const existingBody = await existing.json().catch(() => ({}));
  const bucketMissing = existing.status === 404
    || existingBody.code === "NoSuchBucket"
    || String(existingBody.statusCode) === "404";
  if (!bucketMissing) {
    throw new Error(`No se pudo comprobar el bucket privado de comprobantes (${existing.status}).`);
  }

  const created = await fetch(`${baseUrl}/storage/v1/bucket`, {
    method: "POST",
    headers: { ...storageHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      id: proofBucket,
      name: proofBucket,
      public: false,
      file_size_limit: maxProofSize,
      allowed_mime_types: [...allowedProofTypes],
    }),
  });
  if (!created.ok && created.status !== 409) {
    const errorText = await created.text().catch(() => "");
    throw new Error(`No se pudo crear el almacenamiento de comprobantes (${created.status}): ${errorText.slice(0, 250)}`);
  }
}

async function createUsername(tx, email) {
  const base = (email.split("@")[0] || "alumno")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 24) || "alumno";
  let username = base;
  while (await tx.user.findUnique({ where: { username }, select: { id: true } })) {
    username = `${base.slice(0, 19)}${crypto.randomInt(10000, 99999)}`;
  }
  return username;
}

router.get("/", authenticateAdmin, async (_req, res, next) => {
  try {
    const orders = await prisma.enrollmentOrder.findMany({ include: enrollmentInclude, orderBy: { createdAt: "desc" } });
    res.json(orders);
  } catch (error) { next(error); }
});

router.post("/", authenticateAdmin, async (req, res, next) => {
  try {
    const groupId = cleanText(req.body?.groupId, 80);
    const leadId = cleanText(req.body?.leadId, 80);
    const studentId = cleanText(req.body?.studentId, 80);
    const waitlistEntryId = cleanText(req.body?.waitlistEntryId, 80);
    const paymentMethod = req.body?.paymentMethod;
    const amount = Number(req.body?.amount);
    const currency = cleanText(req.body?.currency, 3)?.toUpperCase();
    if (!groupId) return res.status(400).json({ message: "Selecciona el grupo de la inscripción." });
    if (!["YAPE", "BANK_TRANSFER"].includes(paymentMethod)) {
      return res.status(400).json({ message: "Selecciona Yape o transferencia bancaria." });
    }
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: "El monto debe ser mayor que cero." });
    if (!currency || !/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ message: "Selecciona una moneda válida." });

    const group = await prisma.courseGroup.findUnique({ where: { id: groupId }, include: { course: true } });
    if (!group || !group.course || group.course.status === "DISABLED") {
      return res.status(404).json({ message: "El grupo o curso no está disponible." });
    }

    let lead = null;
    if (leadId) {
      lead = await prisma.lead.findUnique({ where: { id: leadId } });
      if (!lead) return res.status(404).json({ message: "El interesado relacionado no existe." });
    }

    let student = null;
    if (studentId) {
      student = await prisma.studentProfile.findUnique({ where: { id: studentId }, include: { user: true } });
      if (!student) return res.status(404).json({ message: "El alumno seleccionado no existe." });
    }

    const waitlistEntry = waitlistEntryId
      ? await prisma.groupWaitlistEntry.findUnique({ where: { id: waitlistEntryId } })
      : null;
    if (waitlistEntryId && !waitlistEntry) return res.status(404).json({ message: "Entrada de lista de espera no encontrada." });
    if (waitlistEntry && (waitlistEntry.groupId !== groupId || !["WAITING", "OFFERED"].includes(waitlistEntry.status))) {
      return res.status(409).json({ message: "La entrada de lista de espera no corresponde a este grupo o ya fue procesada." });
    }
    if (waitlistEntry) {
      const existingWaitlistOrder = await prisma.enrollmentOrder.findFirst({
        where: { waitlistEntryId, status: { in: ["PENDING_PAYMENT", "PAYMENT_REPORTED", "CONFIRMED"] } },
        select: { id: true },
      });
      if (existingWaitlistOrder) return res.status(409).json({ message: "Esta persona ya tiene una inscripción en proceso desde la lista de espera." });
    }
    if (waitlistEntry?.studentId && studentId && waitlistEntry.studentId !== studentId) {
      return res.status(409).json({ message: "El alumno no coincide con la entrada de lista de espera." });
    }

    const existingMembership = studentId
      ? await prisma.groupEnrollment.findUnique({ where: { studentId_groupId: { studentId, groupId } }, select: { status: true } })
      : null;
    if (existingMembership?.status !== "ACTIVE") {
      const occupiedSeats = await prisma.groupEnrollment.count({ where: { groupId, status: "ACTIVE" } });
      if (occupiedSeats >= group.capacity) return res.status(409).json({ message: "El grupo está completo. Registra a la persona en su lista de espera." });
    }

    const firstName = cleanText(req.body?.customerFirstName, 100) || (student ? student.firstName : null) || (lead?.name ? lead.name.split(/\s+/)[0] : null);
    const lastName = cleanText(req.body?.customerLastName, 120) || (student ? student.lastName : null) || (lead?.name ? lead.name.split(/\s+/).slice(1).join(" ") || "Pendiente" : null);
    const email = (cleanText(req.body?.customerEmail, 254) || student?.user?.email || lead?.email || "").toLowerCase();
    if (!firstName || !lastName) return res.status(400).json({ message: "Completa los nombres y apellidos del alumno." });
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: "Se requiere un correo válido para crear o vincular la cuenta del alumno." });
    }

    const rawPhone = cleanText(req.body?.customerPhone, 40) || student?.phone || lead?.phone || null;
    const countryCode = cleanText(req.body?.customerCountryCode, 2)?.toUpperCase() || student?.countryCode || lead?.countryCode || null;
    const normalizedPhone = normalizeCustomerPhone(rawPhone, countryCode);
    if (!normalizedPhone) return res.status(400).json({ message: "Escribe un teléfono válido para el país seleccionado." });

    const paidAt = req.body?.paidAt ? new Date(req.body.paidAt) : null;
    if (paidAt && Number.isNaN(paidAt.getTime())) return res.status(400).json({ message: "La fecha de pago no es válida." });
    const order = await prisma.$transaction(async (tx) => {
      await lockGroupAndAssertSeat(tx, groupId, studentId || null);
      const createdOrder = await tx.enrollmentOrder.create({
        data: {
        leadId,
        studentId,
        groupId,
        waitlistEntryId,
        customerFirstName: firstName,
        customerLastName: lastName,
        customerEmail: email,
        ...{
          customerPhone: normalizedPhone.phone,
          customerCountryCode: normalizedPhone.countryCode,
          customerNormalizedPhone: normalizedPhone.normalizedPhone,
        },
        amount,
        currency,
        paymentMethod,
        paymentReference: cleanText(req.body?.paymentReference, 160),
        paidAt,
        notes: cleanText(req.body?.notes, 5000),
        },
        include: enrollmentInclude,
      });
      if (waitlistEntry) {
        await tx.groupWaitlistEntry.update({ where: { id: waitlistEntry.id }, data: { status: "OFFERED", offeredAt: new Date() } });
      }
      return createdOrder;
    });
    res.status(201).json(order);
  } catch (error) {
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.patch("/:id/payment", authenticateAdmin, async (req, res, next) => {
  try {
    const current = await prisma.enrollmentOrder.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ message: "Inscripción no encontrada." });
    if (["CONFIRMED", "CANCELLED"].includes(current.status)) {
      return res.status(409).json({ message: "No se puede editar un pago confirmado o cancelado." });
    }
    const data = {};
    if (Object.hasOwn(req.body || {}, "paymentMethod")) {
      if (!["YAPE", "BANK_TRANSFER"].includes(req.body.paymentMethod)) return res.status(400).json({ message: "Método de pago no válido." });
      data.paymentMethod = req.body.paymentMethod;
    }
    if (Object.hasOwn(req.body || {}, "paymentReference")) data.paymentReference = cleanText(req.body.paymentReference, 160);
    if (Object.hasOwn(req.body || {}, "notes")) data.notes = cleanText(req.body.notes, 5000);
    if (Object.hasOwn(req.body || {}, "paidAt")) {
      if (!req.body.paidAt) data.paidAt = null;
      else {
        const paidAt = new Date(req.body.paidAt);
        if (Number.isNaN(paidAt.getTime())) return res.status(400).json({ message: "La fecha de pago no es válida." });
        data.paidAt = paidAt;
      }
    }
    if (Object.hasOwn(req.body || {}, "amount")) {
      const amount = Number(req.body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: "El monto debe ser mayor que cero." });
      data.amount = amount;
    }
    if (!Object.keys(data).length) return res.status(400).json({ message: "No hay cambios para guardar." });
    const updated = await prisma.enrollmentOrder.update({ where: { id: current.id }, data, include: enrollmentInclude });
    res.json(updated);
  } catch (error) { next(error); }
});

router.post("/:id/payment-proof", authenticateAdmin, async (req, res, next) => {
  try {
    const order = await prisma.enrollmentOrder.findUnique({ where: { id: req.params.id } });
    if (!order) return res.status(404).json({ message: "Inscripción no encontrada." });
    if (["CONFIRMED", "CANCELLED"].includes(order.status)) {
      return res.status(409).json({ message: "No se puede cambiar el comprobante de una inscripción confirmada o cancelada." });
    }
    const fileName = cleanText(req.body?.fileName, 180);
    const mimeType = cleanText(req.body?.mimeType, 100)?.toLowerCase();
    const encoded = typeof req.body?.fileBase64 === "string" ? req.body.fileBase64 : "";
    if (!fileName || !allowedProofTypes.has(mimeType) || !encoded) {
      return res.status(400).json({ message: "Adjunta una imagen PNG, JPG, WebP o un PDF válido." });
    }
    const fileBuffer = Buffer.from(encoded, "base64");
    if (!fileBuffer.length || fileBuffer.length > maxProofSize) {
      return res.status(400).json({ message: "El comprobante no debe superar los 8 MB." });
    }
    await ensureProofBucket();

    const cleanFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, "-").slice(-120) || "comprobante";
    const objectPath = `enrollment-${order.id}/${crypto.randomUUID()}-${cleanFileName}`;
    const baseUrl = config.supabaseUrl.replace(/\/$/, "");
    const upload = await fetch(`${baseUrl}/storage/v1/object/${proofBucket}/${safeStoragePath(objectPath)}`, {
      method: "POST",
      headers: {
        ...storageHeaders(),
        "Content-Type": mimeType,
        "x-upsert": "false",
      },
      body: fileBuffer,
    });
    if (!upload.ok) {
      const errorText = await upload.text().catch(() => "");
      return res.status(502).json({ message: `No se pudo guardar el comprobante: ${errorText.slice(0, 250)}` });
    }

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        if (order.status === "PENDING_PAYMENT") {
          await lockGroupAndAssertSeat(tx, order.groupId, order.studentId);
        }
        return tx.enrollmentOrder.update({
          where: { id: order.id },
          data: {
            paymentProofPath: objectPath,
            paymentProofFileName: cleanFileName,
            paymentProofMimeType: mimeType,
            paymentProofUploadedAt: new Date(),
            ...(order.status === "PENDING_PAYMENT" ? { status: "PAYMENT_REPORTED" } : {}),
          },
          include: enrollmentInclude,
        });
      });
    } catch (error) {
      await fetch(`${baseUrl}/storage/v1/object/${proofBucket}/${safeStoragePath(objectPath)}`, {
        method: "DELETE",
        headers: storageHeaders(),
      }).catch(() => {});
      throw error;
    }
    res.json(updated);
  } catch (error) {
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.get("/:id/payment-proof", authenticateAdmin, async (req, res, next) => {
  try {
    const order = await prisma.enrollmentOrder.findUnique({ where: { id: req.params.id }, select: { paymentProofPath: true } });
    if (!order?.paymentProofPath) return res.status(404).json({ message: "No hay comprobante adjunto." });
    await ensureProofBucket();
    const baseUrl = config.supabaseUrl.replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/storage/v1/object/sign/${proofBucket}/${safeStoragePath(order.paymentProofPath)}`, {
      method: "POST",
      headers: { ...storageHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: 300 }),
    });
    if (!response.ok) return res.status(502).json({ message: "No se pudo generar el enlace privado del comprobante." });
    const result = await response.json();
    const signedPath = result.signedURL || result.signedUrl;
    if (!signedPath) return res.status(502).json({ message: "Supabase no devolvió el enlace del comprobante." });
    const url = signedPath.startsWith("http")
      ? signedPath
      : `${baseUrl}${signedPath.startsWith("/storage/v1/") ? "" : "/storage/v1"}${signedPath.startsWith("/") ? signedPath : `/${signedPath}`}`;
    res.json({ url, expiresIn: 300 });
  } catch (error) { next(error); }
});

router.post("/:id/confirm", authenticateAdmin, async (req, res, next) => {
  try {
    const order = await prisma.enrollmentOrder.findUnique({
      where: { id: req.params.id },
      include: { group: { include: { course: true } }, lead: true },
    });
    if (!order) return res.status(404).json({ message: "Inscripción no encontrada." });
    if (order.status === "CONFIRMED") return res.status(409).json({ message: "La inscripción ya está confirmada." });
    if (["REJECTED", "CANCELLED"].includes(order.status)) return res.status(409).json({ message: "No se puede confirmar una inscripción rechazada o cancelada." });
    const paidAt = req.body?.paidAt ? new Date(req.body.paidAt) : order.paidAt;
    if (!paidAt || Number.isNaN(paidAt.getTime())) return res.status(400).json({ message: "Registra la fecha del pago antes de confirmar." });

    let activation = null;
    let confirmed = await prisma.$transaction(async (tx) => {
      let studentId = order.studentId;
      let studentUser = studentId
        ? await tx.studentProfile.findUnique({ where: { id: studentId }, include: { user: true } })
        : null;

      if (!studentUser) {
        let user = await tx.user.findUnique({ where: { email: order.customerEmail } });
        if (user && user.role !== "STUDENT") {
          throw Object.assign(new Error("El correo ya pertenece a una cuenta que no es de alumno."), { statusCode: 409 });
        }
        if (user) {
          studentUser = await tx.studentProfile.findUnique({ where: { userId: user.id }, include: { user: true } });
          if (!studentUser) {
            studentUser = await tx.studentProfile.create({
              data: {
                userId: user.id,
                firstName: order.customerFirstName,
                lastName: order.customerLastName,
                phone: order.customerPhone,
                countryCode: order.customerCountryCode,
                normalizedPhone: order.customerNormalizedPhone,
              },
              include: { user: true },
            });
          }
        } else {
          const username = await createUsername(tx, order.customerEmail);
          const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(36).toString("base64url"), 12);
          user = await tx.user.create({
            data: {
              email: order.customerEmail,
              username,
              passwordHash: randomPasswordHash,
              role: "STUDENT",
              isActive: false,
            },
          });
          studentUser = await tx.studentProfile.create({
            data: {
              userId: user.id,
              firstName: order.customerFirstName,
              lastName: order.customerLastName,
              phone: order.customerPhone,
              countryCode: order.customerCountryCode,
              normalizedPhone: order.customerNormalizedPhone,
            },
            include: { user: true },
          });
        }
        studentId = studentUser.id;
      }

      await lockGroupAndAssertSeat(tx, order.groupId, studentId, order.id);

      await tx.groupEnrollment.upsert({
        where: { studentId_groupId: { studentId, groupId: order.groupId } },
        create: { studentId, groupId: order.groupId, status: "ACTIVE" },
        update: { status: "ACTIVE" },
      });

      if (!studentUser.user.isActive) {
        const token = await createActivationToken(tx, studentUser.userId);
        activation = { token, userId: studentUser.userId };
      }

      const updatedOrder = await tx.enrollmentOrder.update({
        where: { id: order.id },
        data: {
          studentId,
          paidAt,
          status: "CONFIRMED",
          confirmedAt: new Date(),
          accessEmailStatus: activation ? "PENDING" : "NOT_REQUIRED",
          accessEmailError: null,
        },
        include: enrollmentInclude,
      });
      if (order.leadId) {
        await tx.lead.update({ where: { id: order.leadId }, data: { status: "CONVERTED" } });
      }
      if (order.waitlistEntryId) {
        await tx.groupWaitlistEntry.update({ where: { id: order.waitlistEntryId }, data: { status: "ENROLLED" } });
      }
      return updatedOrder;
    });

    if (activation && confirmed.student) {
      const emailResult = await sendActivationEmail({
        email: confirmed.student.user.email,
        firstName: confirmed.student.firstName,
        courseTitle: confirmed.group.course.title,
        groupName: confirmed.group.name,
        token: activation.token,
      });
      confirmed = await prisma.enrollmentOrder.update({
        where: { id: confirmed.id },
        data: {
          accessEmailStatus: emailResult.status,
          accessEmailError: emailResult.error,
          accessEmailSentAt: emailResult.status === "SENT" ? new Date() : null,
        },
        include: enrollmentInclude,
      });
    }
    res.json(confirmed);
  } catch (error) {
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.post("/:id/resend-access", authenticateAdmin, async (req, res, next) => {
  try {
    const order = await prisma.enrollmentOrder.findUnique({
      where: { id: req.params.id },
      include: enrollmentInclude,
    });
    if (!order || order.status !== "CONFIRMED" || !order.student) {
      return res.status(404).json({ message: "No se encontró una inscripción confirmada con alumno." });
    }
    if (order.student.user.isActive) return res.status(409).json({ message: "El alumno ya activó su cuenta." });

    const token = await prisma.$transaction((tx) => createActivationToken(tx, order.student.userId));
    const emailResult = await sendActivationEmail({
      email: order.student.user.email,
      firstName: order.student.firstName,
      courseTitle: order.group.course.title,
      groupName: order.group.name,
      token,
    });
    const updated = await prisma.enrollmentOrder.update({
      where: { id: order.id },
      data: {
        accessEmailStatus: emailResult.status,
        accessEmailError: emailResult.error,
        accessEmailSentAt: emailResult.status === "SENT" ? new Date() : null,
      },
      include: enrollmentInclude,
    });
    res.json(updated);
  } catch (error) { next(error); }
});

router.post("/:id/reject", authenticateAdmin, async (req, res, next) => {
  try {
    const order = await prisma.enrollmentOrder.findUnique({ where: { id: req.params.id } });
    if (!order) return res.status(404).json({ message: "Inscripción no encontrada." });
    if (["CONFIRMED", "CANCELLED"].includes(order.status)) return res.status(409).json({ message: "No se puede rechazar esta inscripción." });
    const reason = cleanText(req.body?.reason, 1000);
    const updated = await prisma.enrollmentOrder.update({
      where: { id: order.id },
      data: { status: "REJECTED", ...(reason ? { notes: reason } : {}) },
      include: enrollmentInclude,
    });
    if (order.waitlistEntryId) {
      await prisma.groupWaitlistEntry.updateMany({
        where: { id: order.waitlistEntryId, status: "OFFERED" },
        data: { status: "WAITING", offeredAt: null },
      });
    }
    res.json(updated);
  } catch (error) { next(error); }
});

export default router;
