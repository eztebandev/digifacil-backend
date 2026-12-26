import crypto from "crypto";
import { config } from "../config.js";

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export async function createActivationToken(tx, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const now = new Date();
  await tx.accountActivation.updateMany({
    where: { userId, usedAt: null },
    data: { usedAt: now },
  });
  await tx.accountActivation.create({
    data: {
      userId,
      tokenHash,
      expiresAt: new Date(now.getTime() + 48 * 60 * 60 * 1000),
    },
  });
  return token;
}

export async function sendActivationEmail({ email, firstName, courseTitle, groupName, token }) {
  if (!config.resendApiKey || !config.emailFrom) {
    return { status: "NOT_CONFIGURED", error: "Falta configurar RESEND_API_KEY o EMAIL_FROM." };
  }

  const activationUrl = `${config.appUrl.replace(/\/$/, "")}/activar-cuenta?token=${encodeURIComponent(token)}`;
  const safeName = escapeHtml(firstName);
  const safeCourse = escapeHtml(courseTitle);
  const safeGroup = escapeHtml(groupName);
  const courseLine = safeCourse
    ? `<p>Inscripción: <strong>${safeCourse}</strong>${safeGroup ? ` · ${safeGroup}` : ""}</p>`
    : "";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: config.emailFrom,
      to: [email],
      subject: "Activa tu acceso a DigiFácil",
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f172a"><h1 style="font-size:24px">¡Bienvenido a DigiFácil, ${safeName}!</h1><p>Tu inscripción fue confirmada. Configura una contraseña personal para entrar a tu aula.</p>${courseLine}<p style="margin:28px 0"><a href="${activationUrl}" style="background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600">Crear mi contraseña</a></p><p>Este enlace vence en 48 horas y solo se puede usar una vez. Si no esperabas este mensaje, puedes ignorarlo.</p><p style="font-size:12px;color:#64748b">Si el botón no funciona, copia este enlace:<br>${activationUrl}</p></div>`,
      text: `¡Bienvenido a DigiFácil, ${firstName}! Tu inscripción fue confirmada. Configura tu contraseña en este enlace (vence en 48 horas): ${activationUrl}`,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    return { status: "FAILED", error: `Resend devolvió ${response.status}: ${body.slice(0, 300)}` };
  }
  return { status: "SENT", error: null };
}
