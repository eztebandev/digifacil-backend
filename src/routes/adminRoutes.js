import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { config } from "../config.js";
import { authenticateAdmin } from "../middleware/authMiddleware.js";
import { prisma } from "../lib/prisma.js";
import { parseValidPhone } from "../lib/phone.js";
import { lockGroupAndAssertSeat } from "../lib/groupCapacity.js";

const router = Router();

function buildToken() {
  return jwt.sign({ role: "ADMIN", email: config.adminEmail }, config.jwtSecret, { expiresIn: "8h" });
}

function normalizeOptionalUrl(value) {
  if (value == null) return null;
  const parsed = String(value).trim();
  return parsed || null;
}

function normalizeCourseStatus(value) {
  const raw = String(value || "PUBLIC").trim().toUpperCase();
  if (raw === "PUBLIC" || raw === "PRIVATE" || raw === "DISABLED") return raw;
  return null;
}

const courseAdminInclude = {
  categories: { include: { category: true } },
  detail: true,
  syllabusItems: { orderBy: { session: "asc" } },
  faqs: { orderBy: { order: "asc" } },
  testimonials: { orderBy: { order: "asc" } },
};

function normalizeOptionalText(value) {
  if (value == null) return null;
  const parsed = String(value).trim();
  return parsed || null;
}

function normalizeStudentPhone(value, countryCode) {
  const rawPhone = typeof value === "string" ? value.trim() : "";
  if (!rawPhone) return { phone: null, countryCode: null, normalizedPhone: null };
  const region = typeof countryCode === "string" ? countryCode.trim().toUpperCase() : "";
  if (region && !/^[A-Z]{2}$/.test(region)) {
    return { error: "Selecciona un país válido para el teléfono del alumno." };
  }
  const parsed = parseValidPhone(rawPhone, region || null);
  if (!parsed) return { error: "Escribe un teléfono válido para el país seleccionado." };
  return {
    phone: parsed.formatInternational(),
    countryCode: parsed.country || region || null,
    normalizedPhone: parsed.number,
  };
}

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function normalizeCapacity(value) {
  const capacity = Number(value ?? 15);
  return Number.isInteger(capacity) && capacity > 0 && capacity <= 1000 ? capacity : null;
}

function withGroupCapacity(group) {
  const occupiedSeats = group.enrollments.filter((enrollment) => enrollment.status === "ACTIVE").length;
  const reservedSeats = group.enrollmentOrders.length;
  const firstSession = group.sessions[0] || null;
  const lastSession = group.sessions[group.sessions.length - 1] || null;
  const startDate = firstSession?.startAt || null;
  const endDate = lastSession?.endAt || null;
  const finished = endDate ? new Date(endDate).getTime() < Date.now() : false;
  const status = finished ? "FINISHED" : occupiedSeats + reservedSeats >= group.capacity ? "FULL" : "OPEN";
  return {
    ...group,
    occupiedSeats,
    reservedSeats,
    availableSeats: Math.max(0, group.capacity - occupiedSeats - reservedSeats),
    startDate,
    endDate,
    capacityStatus: status,
    waitlistEntries: group.waitlistEntries.map((entry, index) => ({
      ...entry,
      position: entry.status === "WAITING" || entry.status === "OFFERED"
        ? group.waitlistEntries.filter((item) => ["WAITING", "OFFERED"].includes(item.status)).findIndex((item) => item.id === entry.id) + 1
        : null,
    })),
  };
}

function hasAnyValue(row) {
  return Object.values(row).some((value) => value != null && String(value).trim() !== "");
}

function normalizeCourseDetailsPayload(body) {
  const rawDetail = body.detail || {};
  const detail = {
    studentProfile: normalizeOptionalText(rawDetail.studentProfile ?? body.studentProfile),
    outcomes: normalizeOptionalText(rawDetail.outcomes ?? body.outcomes),
    methodology: normalizeOptionalText(rawDetail.methodology ?? body.methodology),
    instructorName: normalizeOptionalText(rawDetail.instructorName ?? body.instructorName),
    instructorBio: normalizeOptionalText(rawDetail.instructorBio ?? body.instructorBio),
    instructorPhotoUrl: normalizeOptionalUrl(rawDetail.instructorPhotoUrl ?? body.instructorPhotoUrl),
  };

  const syllabusItems = Array.isArray(body.syllabusItems)
    ? body.syllabusItems
        .map((item) => ({
          title: normalizeOptionalText(item?.title),
          description: normalizeOptionalText(item?.description),
        }))
        .filter((item) => item.title || item.description)
        .map((item, index) => ({
          session: index + 1,
          title: item.title || `Sesion ${index + 1}`,
          description: item.description,
        }))
    : [];

  const faqs = Array.isArray(body.faqs)
    ? body.faqs
        .map((item) => ({
          question: normalizeOptionalText(item?.question),
          answer: normalizeOptionalText(item?.answer),
        }))
        .filter((item) => item.question && item.answer)
        .map((item, index) => ({ ...item, order: index + 1 }))
    : [];

  const testimonials = Array.isArray(body.testimonials)
    ? body.testimonials
        .map((item) => ({
          studentName: normalizeOptionalText(item?.studentName),
          content: normalizeOptionalText(item?.content),
          imageUrl: normalizeOptionalUrl(item?.imageUrl),
          workUrl: normalizeOptionalUrl(item?.workUrl),
        }))
        .filter((item) => item.studentName && item.content)
        .map((item, index) => ({ ...item, order: index + 1 }))
    : [];

  return {
    detail: hasAnyValue(detail) ? detail : null,
    syllabusItems,
    faqs,
    testimonials,
  };
}

async function ensureFolderMarkers(courseId, groupId, studentId) {
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) return;
  const markers = [
    `course-${courseId}/.keep`,
    `course-${courseId}/group-${groupId}/.keep`,
    `course-${courseId}/group-${groupId}/student-${studentId}/.keep`,
  ];
  for (const marker of markers) {
    await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/${marker}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        apikey: config.supabaseServiceRoleKey,
        "Content-Type": "text/plain",
        "x-upsert": "true",
      },
      body: "",
    });
  }
}

router.post("/login", (req, res) => {
  const { email, password } = req.body;
  if (email !== config.adminEmail || password !== config.adminPassword) {
    return res.status(401).json({ message: "Credenciales invalidas." });
  }
  return res.json({ token: buildToken(), user: { email: config.adminEmail, role: "ADMIN" } });
});

router.get("/courses", authenticateAdmin, async (_req, res, next) => {
  try {
    res.json(await prisma.course.findMany({
      include: courseAdminInclude,
      orderBy: { createdAt: "desc" },
    }));
  } catch (error) { next(error); }
});

router.get("/dashboard/metrics", authenticateAdmin, async (req, res, next) => {
  try {
    const period = ["30d", "90d", "all"].includes(req.query.period) ? req.query.period : "30d";
    const periodStart = period === "all"
      ? null
      : new Date(Date.now() - (period === "90d" ? 90 : 30) * 24 * 60 * 60 * 1000);
    const leadWhere = periodStart ? { createdAt: { gte: periodStart } } : {};
    const paidOrderWhere = {
      status: "CONFIRMED",
      ...(periodStart ? { paidAt: { gte: periodStart } } : {}),
    };

    const [leadCount, cohortLeads, revenueGroups, requestedCourseGroups, groups] = await Promise.all([
      prisma.lead.count({ where: leadWhere }),
      prisma.lead.findMany({ where: leadWhere, select: { id: true } }),
      prisma.enrollmentOrder.groupBy({
        by: ["currency"],
        where: paidOrderWhere,
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { currency: "asc" },
      }),
      prisma.lead.groupBy({
        by: ["courseId"],
        where: { ...leadWhere, courseId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { courseId: "desc" } },
        take: 5,
      }),
      prisma.courseGroup.findMany({
        include: {
          course: { select: { id: true, title: true } },
          sessions: { select: { startAt: true, endAt: true }, orderBy: { startAt: "asc" } },
          enrollments: { where: { status: "ACTIVE" }, select: { id: true } },
          enrollmentOrders: { where: { status: "PAYMENT_REPORTED" }, select: { id: true } },
        },
      }),
    ]);

    const cohortLeadIds = cohortLeads.map((lead) => lead.id);
    const paidCohortLeadIds = cohortLeadIds.length
      ? await prisma.enrollmentOrder.findMany({
        where: { status: "CONFIRMED", leadId: { in: cohortLeadIds } },
        distinct: ["leadId"],
        select: { leadId: true },
      })
      : [];
    const requestedCourseIds = requestedCourseGroups.map((row) => row.courseId).filter(Boolean);
    const requestedCourses = requestedCourseIds.length
      ? await prisma.course.findMany({ where: { id: { in: requestedCourseIds } }, select: { id: true, title: true } })
      : [];
    const courseTitleById = new Map(requestedCourses.map((course) => [course.id, course.title]));

    const groupOccupancy = groups.map((group) => {
      const occupiedSeats = group.enrollments.length;
      const reservedSeats = group.enrollmentOrders.length;
      const startDate = group.sessions[0]?.startAt || null;
      const endDate = group.sessions[group.sessions.length - 1]?.endAt || null;
      const finished = endDate ? new Date(endDate).getTime() < Date.now() : false;
      return {
        id: group.id,
        name: group.name,
        courseTitle: group.course.title,
        capacity: group.capacity,
        occupiedSeats,
        reservedSeats,
        availableSeats: Math.max(0, group.capacity - occupiedSeats - reservedSeats),
        occupancyPercent: group.capacity > 0 ? Math.min(100, Math.round(((occupiedSeats + reservedSeats) / group.capacity) * 100)) : 0,
        startDate,
        status: finished ? "FINISHED" : occupiedSeats + reservedSeats >= group.capacity ? "FULL" : "OPEN",
      };
    }).sort((a, b) => {
      if (a.status === "FINISHED" && b.status !== "FINISHED") return 1;
      if (b.status === "FINISHED" && a.status !== "FINISHED") return -1;
      return new Date(a.startDate || "9999-12-31") - new Date(b.startDate || "9999-12-31");
    });

    res.json({
      period,
      periodStart,
      leads: {
        total: leadCount,
        paidConversions: paidCohortLeadIds.length,
        conversionRate: leadCount ? Math.round((paidCohortLeadIds.length / leadCount) * 1000) / 10 : 0,
      },
      revenue: revenueGroups.map((row) => ({
        currency: row.currency,
        amount: Number(row._sum.amount || 0),
        confirmedPayments: row._count._all,
      })),
      mostRequestedCourses: requestedCourseGroups.map((row) => ({
        courseId: row.courseId,
        title: courseTitleById.get(row.courseId) || "Curso eliminado",
        inquiries: row._count._all,
      })),
      groupOccupancy,
    });
  } catch (error) { next(error); }
});

router.get("/leads", authenticateAdmin, async (_req, res, next) => {
  try {
    const leads = await prisma.lead.findMany({
      include: { course: { select: { id: true, title: true } } },
      orderBy: [{ createdAt: "desc" }],
    });
    const contactIndex = new Map();
    const relatedByLeadId = new Map(leads.map((lead) => [lead.id, new Map()]));

    for (const lead of leads) {
      const keys = [
        lead.normalizedEmail ? [`email:${lead.normalizedEmail}`, "correo"] : null,
        lead.normalizedPhone ? [`phone:${lead.normalizedPhone}`, "teléfono"] : null,
      ].filter(Boolean);

      for (const [key, matchedBy] of keys) {
        const matches = contactIndex.get(key) || [];
        for (const match of matches) {
          relatedByLeadId.get(lead.id).set(match.id, {
            lead: match,
            matchingFields: [...(relatedByLeadId.get(lead.id).get(match.id)?.matchingFields || []), matchedBy],
          });
          relatedByLeadId.get(match.id).set(lead.id, {
            lead,
            matchingFields: [...(relatedByLeadId.get(match.id).get(lead.id)?.matchingFields || []), matchedBy],
          });
        }
        contactIndex.set(key, [...matches, lead]);
      }
    }

    res.json(leads.map((lead) => {
      const { normalizedEmail, ...publicLead } = lead;
      const relatedInquiries = [...relatedByLeadId.get(lead.id).values()]
        .map(({ lead: match, matchingFields }) => ({
          id: match.id,
          course: match.course,
          createdAt: match.createdAt,
          status: match.status,
          source: match.source,
          campaign: match.campaign,
          matchingFields,
        }))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return { ...publicLead, relatedInquiries };
    }));
  } catch (error) { next(error); }
});

router.patch("/leads/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const data = {};
    if (Object.hasOwn(req.body || {}, "status")) {
      const validStatuses = ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED", "LOST"];
      if (!validStatuses.includes(req.body.status)) {
        return res.status(400).json({ message: "Estado de seguimiento no válido." });
      }
      data.status = req.body.status;
    }
    if (Object.hasOwn(req.body || {}, "notes")) {
      if (typeof req.body.notes !== "string" || req.body.notes.length > 5000) {
        return res.status(400).json({ message: "Las notas no pueden superar los 5000 caracteres." });
      }
      data.notes = req.body.notes.trim() || null;
    }
    if (Object.hasOwn(req.body || {}, "followUpAt")) {
      if (req.body.followUpAt == null || req.body.followUpAt === "") {
        data.followUpAt = null;
      } else {
        const followUpAt = new Date(req.body.followUpAt);
        if (Number.isNaN(followUpAt.getTime())) {
          return res.status(400).json({ message: "La fecha de seguimiento no es válida." });
        }
        data.followUpAt = followUpAt;
      }
    }
    if (!Object.keys(data).length) return res.status(400).json({ message: "No hay cambios para guardar." });

    const lead = await prisma.lead.update({
      where: { id: req.params.id },
      data,
      include: { course: { select: { id: true, title: true } } },
    });
    res.json(lead);
  } catch (error) {
    if (error?.code === "P2025") return res.status(404).json({ message: "Interesado no encontrado." });
    next(error);
  }
});

router.get("/categories", authenticateAdmin, async (_req, res, next) => {
  try {
    const categories = await prisma.category.findMany({ orderBy: { name: "asc" } });
    res.json(categories);
  } catch (error) { next(error); }
});

router.post("/categories", authenticateAdmin, async (req, res, next) => {
  try {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ message: "El nombre de la categoria es obligatorio." });
    const created = await prisma.category.create({ data: { name } });
    res.status(201).json(created);
  } catch (error) {
    if (error?.code === "P2002") return res.status(409).json({ message: "La categoria ya existe." });
    next(error);
  }
});

router.post("/courses", authenticateAdmin, async (req, res, next) => {
  try {
    const { title, description, level, highlight } = req.body;
    const status = normalizeCourseStatus(req.body.status);
    const modality = req.body.modality || req.body.modalidad;
    const currency = req.body.currency || req.body.moneda;
    const sessionCount = Number(req.body.sessionCount);
    const hoursPerSession = Number(req.body.hoursPerSession);
    const missing = [];
    if (!title) missing.push("title");
    if (!description) missing.push("description");
    if (!level) missing.push("level");
    if (!modality) missing.push("modality");
    if (!currency) missing.push("currency");
    if (!status) missing.push("status");
    if (!Number.isFinite(sessionCount) || sessionCount < 1) missing.push("sessionCount");
    if (!Number.isFinite(hoursPerSession) || hoursPerSession < 1) missing.push("hoursPerSession");
    const categoryIds = Array.isArray(req.body.categoryIds) ? req.body.categoryIds.filter(Boolean) : [];
    if (categoryIds.length < 1 || categoryIds.length > 3) missing.push("categoryIds(1-3)");
    if (missing.length) return res.status(400).json({ message: `Completa todos los campos del curso. Faltan: ${missing.join(", ")}` });
    const numericPrice = Number(req.body.priceAmount ?? req.body.price ?? 0);
    if (!Number.isFinite(numericPrice) || numericPrice < 0) return res.status(400).json({ message: "El precio debe ser un numero valido." });
    const imageUrlSquare = normalizeOptionalUrl(req.body.imageUrlSquare ?? req.body.imageUrl1x1);
    const imageUrlHorizontal = normalizeOptionalUrl(req.body.imageUrlHorizontal ?? req.body.imageUrl16x9);
    const courseDetails = normalizeCourseDetailsPayload(req.body);
    const course = await prisma.course.create({
      data: {
        title: String(title).trim(),
        description: String(description).trim(),
        level: String(level).trim(),
        modality: String(modality).trim(),
        sessionCount,
        hoursPerSession,
        duration: `${sessionCount} sesiones x ${hoursPerSession} horas`,
        currency: String(currency).trim(),
        priceAmount: numericPrice,
        price: `${String(currency).trim()} ${numericPrice}`,
        imageUrlSquare,
        imageUrlHorizontal,
        highlight: Boolean(highlight),
        status,
        categories: {
          create: categoryIds.map((categoryId) => ({ categoryId })),
        },
        ...(courseDetails.detail ? { detail: { create: courseDetails.detail } } : {}),
        ...(courseDetails.syllabusItems.length ? { syllabusItems: { create: courseDetails.syllabusItems } } : {}),
        ...(courseDetails.faqs.length ? { faqs: { create: courseDetails.faqs } } : {}),
        ...(courseDetails.testimonials.length ? { testimonials: { create: courseDetails.testimonials } } : {}),
      },
      include: courseAdminInclude,
    });
    res.status(201).json(course);
  } catch (error) { next(error); }
});

router.put("/courses/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const { title, description, level, highlight } = req.body;
    const status = normalizeCourseStatus(req.body.status);
    const modality = req.body.modality || req.body.modalidad;
    const currency = req.body.currency || req.body.moneda;
    const sessionCount = Number(req.body.sessionCount);
    const hoursPerSession = Number(req.body.hoursPerSession);
    const missing = [];
    if (!title) missing.push("title");
    if (!description) missing.push("description");
    if (!level) missing.push("level");
    if (!modality) missing.push("modality");
    if (!currency) missing.push("currency");
    if (!status) missing.push("status");
    if (!Number.isFinite(sessionCount) || sessionCount < 1) missing.push("sessionCount");
    if (!Number.isFinite(hoursPerSession) || hoursPerSession < 1) missing.push("hoursPerSession");
    const categoryIds = Array.isArray(req.body.categoryIds) ? req.body.categoryIds.filter(Boolean) : [];
    if (categoryIds.length < 1 || categoryIds.length > 3) missing.push("categoryIds(1-3)");
    if (missing.length) return res.status(400).json({ message: `Completa todos los campos del curso. Faltan: ${missing.join(", ")}` });
    const numericPrice = Number(req.body.priceAmount ?? req.body.price ?? 0);
    if (!Number.isFinite(numericPrice) || numericPrice < 0) return res.status(400).json({ message: "El precio debe ser un numero valido." });
    const imageUrlSquare = normalizeOptionalUrl(req.body.imageUrlSquare ?? req.body.imageUrl1x1);
    const imageUrlHorizontal = normalizeOptionalUrl(req.body.imageUrlHorizontal ?? req.body.imageUrl16x9);
    const courseDetails = normalizeCourseDetailsPayload(req.body);
    const course = await prisma.$transaction(async (tx) => {
      const prev = await tx.course.findUnique({ where: { id: req.params.id } });
      if (!prev) {
        const err = new Error("Curso no encontrado.");
        err.code = "P2025";
        throw err;
      }
      const updated = await tx.course.update({
        where: { id: req.params.id },
        data: {
          title: String(title).trim(),
          description: String(description).trim(),
          level: String(level).trim(),
          modality: String(modality).trim(),
          sessionCount,
          hoursPerSession,
          duration: `${sessionCount} sesiones x ${hoursPerSession} horas`,
          currency: String(currency).trim(),
          priceAmount: numericPrice,
          price: `${String(currency).trim()} ${numericPrice}`,
          imageUrlSquare,
          imageUrlHorizontal,
          highlight: Boolean(highlight),
          status,
          categories: {
            deleteMany: {},
            create: categoryIds.map((categoryId) => ({ categoryId })),
          },
        },
        include: courseAdminInclude,
      });

      if (courseDetails.detail) {
        await tx.courseDetail.upsert({
          where: { courseId: req.params.id },
          create: {
            courseId: req.params.id,
            ...courseDetails.detail,
          },
          update: courseDetails.detail,
        });
      } else {
        await tx.courseDetail.deleteMany({ where: { courseId: req.params.id } });
      }

      await tx.courseSyllabusItem.deleteMany({ where: { courseId: req.params.id } });
      if (courseDetails.syllabusItems.length) {
        await tx.courseSyllabusItem.createMany({
          data: courseDetails.syllabusItems.map((item) => ({ ...item, courseId: req.params.id })),
        });
      }

      await tx.courseFaq.deleteMany({ where: { courseId: req.params.id } });
      if (courseDetails.faqs.length) {
        await tx.courseFaq.createMany({
          data: courseDetails.faqs.map((item) => ({ ...item, courseId: req.params.id })),
        });
      }

      await tx.courseTestimonial.deleteMany({ where: { courseId: req.params.id } });
      if (courseDetails.testimonials.length) {
        await tx.courseTestimonial.createMany({
          data: courseDetails.testimonials.map((item) => ({ ...item, courseId: req.params.id })),
        });
      }

      const groups = await tx.courseGroup.findMany({
        where: { courseId: req.params.id },
        include: { sessions: { orderBy: { startAt: "asc" } } },
      });

      for (const group of groups) {
        const currentSessions = group.sessions || [];
        if (currentSessions.length < sessionCount) {
          const toCreate = sessionCount - currentSessions.length;
          const base =
            currentSessions[currentSessions.length - 1] ||
            {
              startAt: new Date(),
              endAt: new Date(Date.now() + hoursPerSession * 60 * 60 * 1000),
            };
          const startBase = new Date(base.startAt);
          const endBase = new Date(base.endAt);
          for (let i = 0; i < toCreate; i += 1) {
            const startAt = new Date(startBase);
            startAt.setDate(startAt.getDate() + i + 1);
            const endAt = new Date(endBase);
            endAt.setDate(endAt.getDate() + i + 1);
            await tx.courseSession.create({
              data: {
                groupId: group.id,
                title: `Sesion ${currentSessions.length + i + 1}`,
                description: null,
                startAt,
                endAt,
              },
            });
          }
        } else if (currentSessions.length > sessionCount) {
          const extra = currentSessions.slice(sessionCount);
          await tx.courseSession.deleteMany({ where: { id: { in: extra.map((s) => s.id) } } });
        }
      }
      return tx.course.findUnique({
        where: { id: updated.id },
        include: courseAdminInclude,
      });
    }, { maxWait: 10000, timeout: 30000 });
    res.json(course);
  } catch (error) {
    if (error?.code === "P2025") return res.status(404).json({ message: "Curso no encontrado." });
    if (error?.code === "P2002") return res.status(409).json({ message: "Ya existe un curso con esos datos unicos." });
    next(error);
  }
});

router.delete("/courses/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const course = await prisma.course.findUnique({ where: { id: req.params.id } });
    if (!course) return res.status(404).json({ message: "Curso no encontrado." });
    if (course.status !== "DISABLED") {
      return res.status(409).json({ message: "Solo puedes eliminar cursos inhabilitados." });
    }
    const certCount = await prisma.certificate.count({ where: { courseId: req.params.id } });
    if (certCount > 0) {
      return res.status(409).json({ message: "No se puede eliminar el curso porque tiene certificados vinculados." });
    }
    await prisma.course.delete({ where: { id: req.params.id } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.get("/users/students", authenticateAdmin, async (_req, res, next) => {
  try {
    const rows = await prisma.studentProfile.findMany({ include: { user: true }, orderBy: { createdAt: "desc" } });
    res.json(rows.map((s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName, phone: s.phone, countryCode: s.countryCode, normalizedPhone: s.normalizedPhone, email: s.user.email, username: s.user.username, userId: s.userId })));
  } catch (error) { next(error); }
});

router.post("/users/students", authenticateAdmin, async (req, res, next) => {
  try {
    const { firstName, lastName, phone, countryCode, email, username, password } = req.body;
    const normalizedPhone = normalizeStudentPhone(phone, countryCode);
    if (normalizedPhone.error) return res.status(400).json({ message: normalizedPhone.error });
    const passwordHash = await bcrypt.hash(String(password), 10);
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: String(email).toLowerCase(), username: String(username).toLowerCase(), passwordHash, role: "STUDENT" } });
      return tx.studentProfile.create({ data: { userId: user.id, firstName: String(firstName), lastName: String(lastName), ...normalizedPhone }, include: { user: true } });
    });
    res.status(201).json({ id: created.id, firstName: created.firstName, lastName: created.lastName, phone: created.phone, countryCode: created.countryCode, normalizedPhone: created.normalizedPhone, email: created.user.email, username: created.user.username, userId: created.userId });
  } catch (error) { next(error); }
});
router.put("/users/students/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const { firstName, lastName, phone, countryCode, email, username, password } = req.body;
    const normalizedPhone = normalizeStudentPhone(phone, countryCode);
    if (normalizedPhone.error) return res.status(400).json({ message: normalizedPhone.error });
    const updated = await prisma.$transaction(async (tx) => {
      const profile = await tx.studentProfile.update({
        where: { id: req.params.id },
        data: { firstName: String(firstName), lastName: String(lastName), ...normalizedPhone },
      });
      const data = { email: String(email).toLowerCase(), username: String(username).toLowerCase() };
      if (password) data.passwordHash = await bcrypt.hash(String(password), 10);
      const user = await tx.user.update({ where: { id: profile.userId }, data });
      return { profile, user };
    });
    res.json({ id: updated.profile.id, firstName: updated.profile.firstName, lastName: updated.profile.lastName, phone: updated.profile.phone, countryCode: updated.profile.countryCode, normalizedPhone: updated.profile.normalizedPhone, email: updated.user.email, username: updated.user.username, userId: updated.profile.userId });
  } catch (error) { next(error); }
});
router.delete("/users/students/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const profile = await prisma.studentProfile.findUnique({ where: { id: req.params.id } });
    if (!profile) return res.status(404).json({ message: "Alumno no encontrado." });
    const certCount = await prisma.certificate.count({ where: { studentId: req.params.id } });
    if (certCount > 0) {
      return res.status(409).json({ message: "No se puede eliminar el alumno porque tiene certificados vinculados." });
    }
    await prisma.user.delete({ where: { id: profile.userId } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.get("/users/teachers", authenticateAdmin, async (_req, res, next) => {
  try {
    const rows = await prisma.teacherProfile.findMany({ include: { user: true }, orderBy: { createdAt: "desc" } });
    res.json(rows.map((t) => ({ id: t.id, firstName: t.firstName, lastName: t.lastName, bio: t.bio, email: t.user.email, username: t.user.username, userId: t.userId })));
  } catch (error) { next(error); }
});

router.post("/users/teachers", authenticateAdmin, async (req, res, next) => {
  try {
    const { firstName, lastName, bio, email, username, password } = req.body;
    const passwordHash = await bcrypt.hash(String(password), 10);
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: String(email).toLowerCase(), username: String(username).toLowerCase(), passwordHash, role: "TEACHER" } });
      return tx.teacherProfile.create({ data: { userId: user.id, firstName: String(firstName), lastName: String(lastName), bio: bio || null }, include: { user: true } });
    });
    res.status(201).json({ id: created.id, firstName: created.firstName, lastName: created.lastName, bio: created.bio, email: created.user.email, username: created.user.username, userId: created.userId });
  } catch (error) { next(error); }
});
router.put("/users/teachers/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const { firstName, lastName, bio, email, username, password } = req.body;
    const updated = await prisma.$transaction(async (tx) => {
      const profile = await tx.teacherProfile.update({
        where: { id: req.params.id },
        data: { firstName: String(firstName), lastName: String(lastName), bio: bio || null },
      });
      const data = { email: String(email).toLowerCase(), username: String(username).toLowerCase() };
      if (password) data.passwordHash = await bcrypt.hash(String(password), 10);
      const user = await tx.user.update({ where: { id: profile.userId }, data });
      return { profile, user };
    });
    res.json({ id: updated.profile.id, firstName: updated.profile.firstName, lastName: updated.profile.lastName, bio: updated.profile.bio, email: updated.user.email, username: updated.user.username, userId: updated.profile.userId });
  } catch (error) { next(error); }
});
router.delete("/users/teachers/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const profile = await prisma.teacherProfile.findUnique({ where: { id: req.params.id } });
    if (!profile) return res.status(404).json({ message: "Docente no encontrado." });
    await prisma.user.delete({ where: { id: profile.userId } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.get("/groups", authenticateAdmin, async (_req, res, next) => {
  try {
    const groups = await prisma.courseGroup.findMany({
      include: {
        course: true,
        teachers: { include: { teacher: true } },
        enrollments: { include: { student: { include: { user: true } }, certificates: true } },
        sessions: { include: { materials: true }, orderBy: { startAt: "asc" } },
        waitlistEntries: { include: { lead: true, student: { include: { user: true } } }, orderBy: { createdAt: "asc" } },
        enrollmentOrders: { where: { status: "PAYMENT_REPORTED" }, select: { id: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(groups.map(withGroupCapacity));
  } catch (error) { next(error); }
});

router.post("/groups/:groupId/waitlist", authenticateAdmin, async (req, res, next) => {
  try {
    const groupId = req.params.groupId;
    const studentId = normalizeOptionalText(req.body?.studentId);
    const leadId = normalizeOptionalText(req.body?.leadId);
    const [group, student, lead] = await Promise.all([
      prisma.courseGroup.findUnique({ where: { id: groupId }, select: { id: true } }),
      studentId ? prisma.studentProfile.findUnique({ where: { id: studentId }, include: { user: true } }) : Promise.resolve(null),
      leadId ? prisma.lead.findUnique({ where: { id: leadId } }) : Promise.resolve(null),
    ]);
    if (!group) return res.status(404).json({ message: "Grupo no encontrado." });
    if (studentId && !student) return res.status(404).json({ message: "Alumno no encontrado." });
    if (leadId && !lead) return res.status(404).json({ message: "Interesado no encontrado." });

    if (studentId) {
      const enrollment = await prisma.groupEnrollment.findUnique({ where: { studentId_groupId: { studentId, groupId } } });
      if (enrollment?.status === "ACTIVE") return res.status(409).json({ message: "El alumno ya está matriculado en este grupo." });
    }

    const name = normalizeOptionalText(req.body?.name)
      || (student ? `${student.firstName} ${student.lastName}` : null)
      || lead?.name
      || "";
    if (!name) return res.status(400).json({ message: "Escribe un nombre o selecciona un alumno/interesado." });
    const email = normalizeEmail(req.body?.email || student?.user?.email || lead?.email);
    if ((req.body?.email || student?.user?.email || lead?.email) && !email) {
      return res.status(400).json({ message: "El correo no tiene un formato válido." });
    }
    const countryCode = normalizeOptionalText(req.body?.countryCode)?.toUpperCase()
      || student?.countryCode || lead?.countryCode || null;
    const phoneValue = normalizeOptionalText(req.body?.phone) || student?.phone || lead?.phone || "";
    const normalizedPhone = normalizeStudentPhone(phoneValue, countryCode);
    if (normalizedPhone.error) return res.status(400).json({ message: normalizedPhone.error });
    const normalizedEmail = email?.toLowerCase() || null;

    const matching = [
      studentId ? { studentId } : null,
      leadId ? { leadId } : null,
      normalizedEmail ? { normalizedEmail } : null,
      normalizedPhone.normalizedPhone ? { normalizedPhone: normalizedPhone.normalizedPhone } : null,
    ].filter(Boolean);
    if (matching.length) {
      const duplicate = await prisma.groupWaitlistEntry.findFirst({
        where: { groupId, status: { in: ["WAITING", "OFFERED"] }, OR: matching },
        select: { id: true },
      });
      if (duplicate) return res.status(409).json({ message: "Este contacto ya está en la lista de espera del grupo." });
    }

    const entry = await prisma.groupWaitlistEntry.create({
      data: {
        groupId,
        studentId,
        leadId,
        name,
        email,
        normalizedEmail,
        phone: normalizedPhone.phone,
        countryCode: normalizedPhone.countryCode,
        normalizedPhone: normalizedPhone.normalizedPhone,
        notes: normalizeOptionalText(req.body?.notes),
      },
      include: { lead: true, student: { include: { user: true } } },
    });
    res.status(201).json(entry);
  } catch (error) { next(error); }
});

router.patch("/groups/:groupId/waitlist/:entryId", authenticateAdmin, async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (!["WAITING", "REMOVED"].includes(status)) {
      return res.status(400).json({ message: "Solo se puede reactivar o retirar una entrada de la lista." });
    }
    const entry = await prisma.groupWaitlistEntry.findFirst({ where: { id: req.params.entryId, groupId: req.params.groupId } });
    if (!entry) return res.status(404).json({ message: "Entrada de lista de espera no encontrada." });
    if (entry.status === "ENROLLED") return res.status(409).json({ message: "La persona ya fue matriculada desde la lista de espera." });
    const updated = await prisma.groupWaitlistEntry.update({
      where: { id: entry.id },
      data: { status, ...(status === "WAITING" ? { offeredAt: null } : {}) },
      include: { lead: true, student: { include: { user: true } } },
    });
    res.json(updated);
  } catch (error) { next(error); }
});

router.post("/groups/:groupId/students/:studentId/certificate", authenticateAdmin, async (req, res, next) => {
  try {
    const { fileName, mimeType, fileBase64 } = req.body || {};
    const allowedMime = new Set(["image/png", "image/jpeg", "image/jpg"]);
    if (!fileBase64 || !mimeType || !allowedMime.has(String(mimeType).toLowerCase())) {
      return res.status(400).json({ message: "Archivo invalido. Solo PNG o JPG." });
    }
    if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
      return res.status(500).json({ message: "Falta configurar SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY." });
    }
    const enrollment = await prisma.groupEnrollment.findUnique({
      where: { studentId_groupId: { studentId: req.params.studentId, groupId: req.params.groupId } },
      include: { group: true },
    });
    if (!enrollment) return res.status(404).json({ message: "El alumno no esta asignado a este grupo." });
    const buffer = Buffer.from(String(fileBase64), "base64");
    const ext = String(mimeType).toLowerCase().includes("png") ? "png" : "jpg";
    const safeName = `${Date.now()}-${crypto.randomUUID()}.${ext}`;
    const objectPath = `course-${enrollment.group.courseId}/group-${req.params.groupId}/student-${req.params.studentId}/${safeName}`;
    await ensureFolderMarkers(enrollment.group.courseId, req.params.groupId, req.params.studentId);
    const uploadResp = await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/${objectPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        apikey: config.supabaseServiceRoleKey,
        "Content-Type": mimeType,
        "x-upsert": "true",
      },
      body: buffer,
    });
    if (!uploadResp.ok) {
      const errText = await uploadResp.text();
      return res.status(502).json({ message: `No se pudo subir el certificado: ${errText}` });
    }
    const publicUrl = `${config.supabaseUrl}/storage/v1/object/public/digifacil-certificates/${objectPath}`;
    const certificate = await prisma.certificate.upsert({
      where: { enrollmentId: enrollment.id },
      update: { certificateUrl: publicUrl, issuedAt: new Date() },
      create: {
        enrollmentId: enrollment.id,
        studentId: req.params.studentId,
        groupId: req.params.groupId,
        courseId: enrollment.group.courseId,
        certificateUrl: publicUrl,
      },
    });
    res.status(201).json(certificate);
  } catch (error) { next(error); }
});

router.delete("/groups/:groupId/students/:studentId/certificate", authenticateAdmin, async (req, res, next) => {
  try {
    const enrollment = await prisma.groupEnrollment.findUnique({
      where: { studentId_groupId: { studentId: req.params.studentId, groupId: req.params.groupId } },
      include: { group: true },
    });
    if (!enrollment) return res.status(404).json({ message: "El alumno no esta asignado a este grupo." });
    const certificates = await prisma.certificate.findMany({ where: { enrollmentId: enrollment.id } });
    for (const cert of certificates) {
      const marker = "/storage/v1/object/public/digifacil-certificates/";
      const idx = String(cert.certificateUrl || "").indexOf(marker);
      if (idx >= 0 && config.supabaseUrl && config.supabaseServiceRoleKey) {
        const objectPath = decodeURIComponent(String(cert.certificateUrl).slice(idx + marker.length));
        await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/${objectPath}`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
            apikey: config.supabaseServiceRoleKey,
          },
        });
      }
    }
    await prisma.certificate.deleteMany({ where: { enrollmentId: enrollment.id } });
    if (config.supabaseUrl && config.supabaseServiceRoleKey) {
      const studentCertCount = await prisma.certificate.count({
        where: { studentId: req.params.studentId, groupId: req.params.groupId },
      });
      if (studentCertCount === 0) {
        await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/course-${enrollment.group.courseId}/group-${req.params.groupId}/student-${req.params.studentId}/.keep`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
            apikey: config.supabaseServiceRoleKey,
          },
        }).catch(() => {});
      }

      const groupCertCount = await prisma.certificate.count({
        where: { groupId: req.params.groupId },
      });
      if (groupCertCount === 0) {
        await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/course-${enrollment.group.courseId}/group-${req.params.groupId}/.keep`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
            apikey: config.supabaseServiceRoleKey,
          },
        }).catch(() => {});
      }

      const courseCertCount = await prisma.certificate.count({
        where: { courseId: enrollment.group.courseId },
      });
      if (courseCertCount === 0) {
        await fetch(`${config.supabaseUrl}/storage/v1/object/digifacil-certificates/course-${enrollment.group.courseId}/.keep`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
            apikey: config.supabaseServiceRoleKey,
          },
        }).catch(() => {});
      }
    }
    res.status(204).send();
  } catch (error) { next(error); }
});

router.post("/groups", authenticateAdmin, async (req, res, next) => {
  try {
    const { courseId, name, sessions } = req.body;
    const capacity = normalizeCapacity(req.body?.capacity);
    if (!capacity) return res.status(400).json({ message: "El cupo debe ser un número entero entre 1 y 1000." });
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ message: "Curso no encontrado." });
    if (!Array.isArray(sessions) || sessions.length < 1) {
      return res.status(400).json({ message: "Debes registrar al menos 1 sesion para el grupo." });
    }
    if (sessions.length !== Number(course.sessionCount)) {
      return res.status(400).json({ message: `Debes registrar exactamente ${course.sessionCount} sesiones.` });
    }
    const result = await prisma.$transaction(async (tx) => {
      const group = await tx.courseGroup.create({ data: { courseId, name, schedule: "", capacity } });
      await tx.courseSession.createMany({
        data: sessions.map((s, i) => ({
          groupId: group.id,
          title: s.title || `Sesion ${i + 1}`,
          startAt: new Date(s.startAt),
          endAt: new Date(s.endAt),
          description: s.description || null,
          meetLink: s.meetLink || null,
          youtubeUrl: s.youtubeUrl || null,
          embedUrl: s.embedUrl || null,
        })),
      });
      return group;
    });
    res.status(201).json(result);
  } catch (error) { next(error); }
});

router.put("/groups/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const { courseId, name, sessions } = req.body;
    const capacity = normalizeCapacity(req.body?.capacity);
    if (!capacity) return res.status(400).json({ message: "El cupo debe ser un número entero entre 1 y 1000." });
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) return res.status(404).json({ message: "Curso no encontrado." });
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CourseGroup" WHERE "id" = ${req.params.id} FOR UPDATE`;
      const occupiedSeats = await tx.groupEnrollment.count({ where: { groupId: req.params.id, status: "ACTIVE" } });
      const reservedSeats = await tx.enrollmentOrder.count({ where: { groupId: req.params.id, status: "PAYMENT_REPORTED" } });
      if (capacity < occupiedSeats + reservedSeats) {
        throw Object.assign(new Error(`El cupo no puede ser menor que los ${occupiedSeats} alumnos matriculados y ${reservedSeats} pagos por verificar.`), { statusCode: 409 });
      }
      const group = await tx.courseGroup.update({ where: { id: req.params.id }, data: { courseId, name, schedule: "", capacity } });
      if (Array.isArray(sessions) && sessions.length) {
        await tx.courseSession.deleteMany({ where: { groupId: req.params.id } });
        await tx.courseSession.createMany({
          data: sessions.map((s, i) => ({
            groupId: req.params.id,
            title: s.title || `Sesion ${i + 1}`,
            startAt: new Date(s.startAt),
            endAt: new Date(s.endAt),
            description: s.description || null,
            meetLink: s.meetLink || null,
            youtubeUrl: s.youtubeUrl || null,
            embedUrl: s.embedUrl || null,
          })),
        });
      }
      return group;
    });
    res.json(result);
  } catch (error) {
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.delete("/groups/:id", authenticateAdmin, async (req, res, next) => {
  try {
    const certCount = await prisma.certificate.count({ where: { groupId: req.params.id } });
    if (certCount > 0) {
      return res.status(409).json({ message: "No se puede eliminar el grupo porque tiene certificados vinculados." });
    }
    await prisma.courseGroup.delete({ where: { id: req.params.id } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.post("/groups/:groupId/assign-teacher", authenticateAdmin, async (req, res, next) => {
  try {
    const { teacherId } = req.body;
    if (!teacherId) return res.status(400).json({ message: "teacherId es requerido." });
    const row = await prisma.teacherGroup.create({ data: { groupId: req.params.groupId, teacherId } });
    res.status(201).json(row);
  } catch (error) {
    if (error?.code === "P2002") return res.status(409).json({ message: "El docente ya esta asignado a este grupo." });
    next(error);
  }
});

router.post("/groups/:groupId/assign-student", authenticateAdmin, async (req, res, next) => {
  try {
    const { studentId } = req.body;
    if (!studentId) return res.status(400).json({ message: "studentId es requerido." });
    const row = await prisma.$transaction(async (tx) => {
      await lockGroupAndAssertSeat(tx, req.params.groupId, studentId);
      return tx.groupEnrollment.upsert({
        where: { studentId_groupId: { studentId, groupId: req.params.groupId } },
        create: { groupId: req.params.groupId, studentId },
        update: { status: "ACTIVE" },
      });
    });
    res.status(201).json(row);
  } catch (error) {
    if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error?.code === "P2002") return res.status(409).json({ message: "El alumno ya esta asignado a este grupo." });
    next(error);
  }
});

router.delete("/groups/:groupId/students/:studentId", authenticateAdmin, async (req, res, next) => {
  try {
    const enrollment = await prisma.groupEnrollment.findUnique({
      where: { studentId_groupId: { studentId: req.params.studentId, groupId: req.params.groupId } },
      include: { certificates: true },
    });
    if (!enrollment) return res.status(404).json({ message: "Alumno no encontrado en este grupo." });
    if ((enrollment.certificates || []).length > 0) {
      return res.status(409).json({ message: "No se puede eliminar al alumno porque tiene certificado registrado en este grupo." });
    }
    await prisma.groupEnrollment.delete({ where: { studentId_groupId: { studentId: req.params.studentId, groupId: req.params.groupId } } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.delete("/groups/:groupId/sessions/:sessionId", authenticateAdmin, async (req, res, next) => {
  try {
    await prisma.courseSession.delete({ where: { id: req.params.sessionId } });
    res.status(204).send();
  } catch (error) { next(error); }
});

export default router;
