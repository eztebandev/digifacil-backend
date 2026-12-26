export async function lockGroupAndAssertSeat(tx, groupId, studentId, excludeOrderId = null) {
  await tx.$queryRaw`SELECT "id" FROM "CourseGroup" WHERE "id" = ${groupId} FOR UPDATE`;
  const group = await tx.courseGroup.findUnique({ where: { id: groupId }, select: { id: true, capacity: true } });
  if (!group) throw Object.assign(new Error("El grupo no existe."), { statusCode: 404 });
  const latestSession = await tx.courseSession.aggregate({ where: { groupId }, _max: { endAt: true } });
  if (latestSession._max.endAt && latestSession._max.endAt.getTime() < Date.now()) {
    throw Object.assign(new Error("El grupo ya finalizó y no admite nuevas matrículas."), { statusCode: 409 });
  }

  if (studentId) {
    const existing = await tx.groupEnrollment.findUnique({
      where: { studentId_groupId: { studentId, groupId } },
      select: { status: true },
    });
    if (existing?.status === "ACTIVE") return group;
  }

  const occupiedSeats = await tx.groupEnrollment.count({ where: { groupId, status: "ACTIVE" } });
  const reportedReservations = await tx.enrollmentOrder.count({
    where: {
      groupId,
      status: "PAYMENT_REPORTED",
      ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}),
    },
  });
  if (occupiedSeats + reportedReservations >= group.capacity) {
    throw Object.assign(new Error("El grupo ya alcanzó su cupo. El alumno puede quedar en lista de espera."), { statusCode: 409 });
  }
  return group;
}
