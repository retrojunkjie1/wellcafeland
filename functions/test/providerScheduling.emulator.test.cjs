const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");

process.env.GCLOUD_PROJECT = "demo-wellnesscafe-scheduling";
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: process.env.GCLOUD_PROJECT });

const admin = require("../src/firebaseAdminCompat.cjs");
if (!admin.apps.length) admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = admin.firestore();
const scheduling = require("../src/providerScheduling");
const listMyAppointmentRequests = scheduling.listMyAppointmentRequests.run;
const requestProviderAppointment = scheduling.requestProviderAppointment.run;
const listProviderAppointmentRequests = scheduling.listProviderAppointmentRequests.run;
const respondToProviderAppointmentRequest = scheduling.respondToProviderAppointmentRequest.run;
const listMyUpcomingAppointments = scheduling.listMyUpcomingAppointments.run;
const respondToMyAppointment = scheduling.respondToMyAppointment.run;
const cancelMyAppointment = scheduling.cancelMyAppointment.run;
const cancelProviderAppointment = scheduling.cancelProviderAppointment.run;
const listProviderAppointments = scheduling.listProviderAppointments.run;
const requestAppointmentChange = scheduling.requestAppointmentChange.run;
const updateProviderAppointment = scheduling.updateProviderAppointment.run;

const clientId = "schedule-client";
const providerId = "schedule-provider";
const assignmentId = `${clientId}-${providerId}`;

function clientRequest(data = {}, uid = clientId) {
  return { auth: { uid, token: { email_verified: true, firebase: { sign_in_provider: "password" } } }, data };
}

function providerRequest(data = {}, uid = providerId) {
  return { auth: { uid, token: { email_verified: true, role: "provider", firebase: { sign_in_provider: "password" } } }, data };
}

function futureStart(hoursAhead = 48) {
  const date = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  date.setUTCHours(12, 0, 0, 0);
  if (date.getTime() < Date.now() + 60 * 60 * 1000) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

async function clean() {
  for (const name of ["clientProviderAssignments", "provider_availability", "realHelpProviders", "appointment_requests", "appointments", "users", "support_activity_events"]) {
    const snapshot = await db.collection(name).get();
    if (!snapshot.empty) {
      const batch = db.batch();
      snapshot.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  }
}

async function seed() {
  const days = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, enabled: true, start: "00:00", end: "23:59" }));
  await Promise.all([
    db.collection("clientProviderAssignments").doc(assignmentId).set({ clientId, providerId, status: "active" }),
    db.collection("provider_availability").doc(providerId).set({ providerId, timezone: "UTC", weeklyHours: days }),
    db.collection("realHelpProviders").doc(providerId).set({ name: "Jordan Lee" }),
    db.collection("users").doc(providerId).set({ uid: providerId, role: "provider", roles: ["provider"], practitionerWorkspaceActive: true }),
  ]);
}

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Run this suite through the Firestore emulator");
  await clean();
});
beforeEach(async () => { await clean(); await seed(); });
after(async () => { await clean(); await admin.app().delete(); });

test("client request, practitioner acceptance, and client confirmation stay in sync", async () => {
  const startAt = futureStart();
  const endAt = new Date(startAt.getTime() + 45 * 60_000);
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: endAt }));
  assert.equal(submitted.status, "pending");
  assert.equal((await listMyAppointmentRequests(clientRequest())).requests[0].status, "pending");

  const [pending] = (await listProviderAppointmentRequests(providerRequest())).requests;
  assert.equal(pending.id, submitted.requestId);
  assert.equal(pending.clientId, clientId);
  await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept", sessionFormat: "video", meetingLink: "https://meet.example.org/private-room" }));

  const clientActivity = await db.collection("support_activity_events").where("uid", "==", clientId).get();
  const providerActivity = await db.collection("support_activity_events").where("uid", "==", providerId).get();
  assert.deepEqual(clientActivity.docs.map((doc) => doc.get("eventCode")).sort(), ["session_request_accepted", "session_request_sent"]);
  assert.deepEqual(providerActivity.docs.map((doc) => doc.get("eventCode")).sort(), ["session_request_accepted", "session_request_received"]);
  assert.ok(clientActivity.docs.every((doc) => doc.get("source") === "server"));
  assert.ok(providerActivity.docs.every((doc) => doc.get("source") === "server"));
  assert.ok(clientActivity.docs.every((doc) => !doc.data().meetingLink && !doc.data().note));

  const [accepted] = (await listMyAppointmentRequests(clientRequest())).requests;
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.practitionerName, "Jordan Lee");
  const [scheduled] = (await listMyUpcomingAppointments(clientRequest())).appointments;
  assert.equal(scheduled.status, "scheduled");
  assert.equal(scheduled.sessionFormat, "video");
  assert.equal(scheduled.meetingLink, "https://meet.example.org/private-room");
  assert.equal((await listProviderAppointmentRequests(providerRequest())).requests.length, 0);

  await respondToMyAppointment(clientRequest({ appointmentId: scheduled.id }));
  assert.equal((await listMyUpcomingAppointments(clientRequest())).appointments[0].status, "confirmed");
  assert.equal((await listProviderAppointments(providerRequest({ from: new Date(), to: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) }))).appointments[0].status, "confirmed");
});

test("client cancellation is owner-scoped, idempotent, audited, and visible to the practitioner", async () => {
  const startAt = futureStart();
  const appointmentRef = db.collection("appointments").doc("client-cancel-lifecycle");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "confirmed",
    sessionFormat: "wellnesscafe-video",
    note: "private appointment note",
  });

  await assert.rejects(
    cancelMyAppointment(clientRequest({ appointmentId: appointmentRef.id }, "unrelated-client")),
    (error) => error.code === "not-found",
  );
  await assert.rejects(
    cancelMyAppointment({ data: { appointmentId: appointmentRef.id } }),
    (error) => error.code === "unauthenticated",
  );
  const cancelled = await cancelMyAppointment(clientRequest({ appointmentId: appointmentRef.id }));
  const retry = await cancelMyAppointment(clientRequest({ appointmentId: appointmentRef.id }));
  assert.deepEqual(cancelled, { ok: true, status: "cancelled", alreadyCancelled: false });
  assert.deepEqual(retry, { ok: true, status: "cancelled", alreadyCancelled: true });
  const stored = await appointmentRef.get();
  assert.equal(stored.get("status"), "cancelled");
  assert.equal(stored.get("cancelledBy"), "client");
  assert.deepEqual((await listMyUpcomingAppointments(clientRequest())).appointments, []);
  const providerAppointments = await listProviderAppointments(providerRequest({ from: new Date(), to: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) }));
  assert.equal(providerAppointments.appointments[0].status, "cancelled");
  const [clientEvents, providerEvents] = await Promise.all([
    db.collection("support_activity_events").where("uid", "==", clientId).get(),
    db.collection("support_activity_events").where("uid", "==", providerId).get(),
  ]);
  assert.deepEqual(clientEvents.docs.map((doc) => doc.get("eventCode")), ["appointment_cancelled"]);
  assert.deepEqual(providerEvents.docs.map((doc) => doc.get("eventCode")), ["appointment_cancelled"]);
  assert.ok([...clientEvents.docs, ...providerEvents.docs].every((doc) => !doc.data().note && !doc.data().meetingLink));
});

test("a client cannot cancel a past appointment", async () => {
  const appointmentRef = db.collection("appointments").doc("client-cancel-past");
  const startAt = new Date(Date.now() - 60 * 60_000);
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "confirmed",
  });
  await assert.rejects(
    cancelMyAppointment(clientRequest({ appointmentId: appointmentRef.id })),
    (error) => error.code === "failed-precondition",
  );
  assert.equal((await appointmentRef.get()).get("status"), "confirmed");
});

test("practitioner cancellation is owner-scoped, durable, audited, and visible to both participants", async () => {
  const startAt = futureStart();
  const appointmentRef = db.collection("appointments").doc("provider-cancel-lifecycle");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "confirmed",
    sessionFormat: "wellnesscafe-video",
    meetingLink: "https://meet.example.org/private-room",
  });

  await assert.rejects(
    cancelProviderAppointment(providerRequest({ appointmentId: appointmentRef.id }, "unrelated-provider")),
    (error) => error.code === "permission-denied",
  );
  await assert.rejects(
    cancelProviderAppointment({ data: { appointmentId: appointmentRef.id } }),
    (error) => error.code === "unauthenticated",
  );
  const cancelled = await cancelProviderAppointment(providerRequest({ appointmentId: appointmentRef.id }));
  const retry = await cancelProviderAppointment(providerRequest({ appointmentId: appointmentRef.id }));
  assert.deepEqual(cancelled, { ok: true, status: "cancelled", cancelledBy: "provider", alreadyCancelled: false });
  assert.deepEqual(retry, { ok: true, status: "cancelled", cancelledBy: "provider", alreadyCancelled: true });

  const stored = await appointmentRef.get();
  assert.equal(stored.get("status"), "cancelled");
  assert.equal(stored.get("cancelledBy"), "provider");
  assert.ok(stored.get("cancelledAt") instanceof admin.firestore.Timestamp);
  const [clientAppointment] = (await listMyUpcomingAppointments(clientRequest())).appointments;
  assert.equal(clientAppointment.id, appointmentRef.id);
  assert.equal(clientAppointment.status, "cancelled");
  assert.equal(clientAppointment.cancelledBy, "provider");
  assert.equal(clientAppointment.cancelledAt, stored.get("cancelledAt").toDate().toISOString());
  assert.equal(clientAppointment.meetingLink, "");
  const providerAppointments = await listProviderAppointments(providerRequest({ from: new Date(), to: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) }));
  assert.equal(providerAppointments.appointments[0].status, "cancelled");
  assert.equal(providerAppointments.appointments[0].cancelledBy, "provider");
  const [clientEvents, providerEvents] = await Promise.all([
    db.collection("support_activity_events").where("uid", "==", clientId).get(),
    db.collection("support_activity_events").where("uid", "==", providerId).get(),
  ]);
  assert.deepEqual(clientEvents.docs.map((doc) => doc.get("eventCode")), ["appointment_cancelled"]);
  assert.deepEqual(providerEvents.docs.map((doc) => doc.get("eventCode")), ["appointment_cancelled"]);
  assert.ok([...clientEvents.docs, ...providerEvents.docs].every((doc) => !doc.data().meetingLink && !doc.data().note));
});

test("a practitioner cannot cancel a past appointment", async () => {
  const appointmentRef = db.collection("appointments").doc("provider-cancel-past");
  const startAt = new Date(Date.now() - 60 * 60_000);
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "confirmed",
  });
  await assert.rejects(
    cancelProviderAppointment(providerRequest({ appointmentId: appointmentRef.id })),
    (error) => error.code === "failed-precondition",
  );
  assert.equal((await appointmentRef.get()).get("status"), "confirmed");
});

test("generic appointment updates cannot bypass the audited cancellation action", async () => {
  const startAt = futureStart();
  const appointmentRef = db.collection("appointments").doc("provider-cancel-generic-update");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "confirmed",
  });
  await assert.rejects(
    updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, status: "cancelled" })),
    (error) => error.code === "invalid-argument" && /appointment cancellation action/.test(error.message),
  );
  assert.equal((await appointmentRef.get()).get("status"), "confirmed");
});

test("a practitioner cannot mark a future or in-progress appointment completed", async () => {
  const now = Date.now();
  for (const [id, startOffset, status] of [
    ["complete-future-scheduled", 60 * 60_000, "scheduled"],
    ["complete-future-confirmed", 60 * 60_000, "confirmed"],
    ["complete-in-progress", -15 * 60_000, "confirmed"],
  ]) {
    const appointmentRef = db.collection("appointments").doc(id);
    const startAt = new Date(now + startOffset);
    await appointmentRef.set({
      clientId, providerId,
      startAt: admin.firestore.Timestamp.fromDate(startAt),
      endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
      status,
    });

    await assert.rejects(
      updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, status: "completed" })),
      (error) => error.code === "failed-precondition" && /after its scheduled end time/.test(error.message),
    );
    assert.equal((await appointmentRef.get()).get("status"), status);
  }
});

test("a practitioner may mark an ended scheduled appointment completed", async () => {
  const endedAt = new Date(Date.now() - 5 * 60_000);
  const appointmentRef = db.collection("appointments").doc("complete-ended-appointment");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(new Date(endedAt.getTime() - 45 * 60_000)),
    endAt: admin.firestore.Timestamp.fromDate(endedAt),
    status: "scheduled",
  });

  const result = await updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, status: "completed" }));
  assert.equal(result.status, "completed");
  assert.equal((await appointmentRef.get()).get("status"), "completed");
});

test("a practitioner cannot complete an appointment without a scheduled end time", async () => {
  const appointmentRef = db.collection("appointments").doc("complete-missing-end");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() - 60 * 60_000)),
    status: "confirmed",
  });

  await assert.rejects(
    updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, status: "completed" })),
    (error) => error.code === "failed-precondition" && /after its scheduled end time/.test(error.message),
  );
  assert.equal((await appointmentRef.get()).get("status"), "confirmed");
});

test("retrying a completed practitioner response is idempotent", async () => {
  const startAt = futureStart();
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: new Date(startAt.getTime() + 45 * 60_000) }));
  const first = await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept" }));
  const retry = await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept" }));

  assert.equal(first.status, "accepted");
  assert.equal(retry.status, "accepted");
  assert.equal(retry.appointmentId, first.appointmentId);
  assert.equal((await db.collection("appointments").where("providerId", "==", providerId).get()).size, 1);
  await assert.rejects(
    respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "decline" })),
    (error) => error.code === "failed-precondition",
  );
});

test("retrying a completed decline returns the original outcome", async () => {
  const otherClientId = "schedule-decline-client";
  await db.collection("clientProviderAssignments").doc(`${otherClientId}-${providerId}`).set({ clientId: otherClientId, providerId, status: "active" });
  const startAt = futureStart();
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: new Date(startAt.getTime() + 45 * 60_000) }, otherClientId));
  const first = await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "decline" }));
  const retry = await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "decline" }));

  assert.equal(first.status, "declined");
  assert.equal(retry.status, "declined");
  assert.deepEqual((await listMyUpcomingAppointments(clientRequest({}, otherClientId))).appointments, []);
  await assert.rejects(
    respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept" })),
    (error) => error.code === "failed-precondition",
  );
});

test("video appointment links must use HTTPS without embedded credentials", async () => {
  const startAt = futureStart();
  const appointmentRef = db.collection("appointments").doc("invalid-video-link");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(startAt),
    endAt: admin.firestore.Timestamp.fromDate(new Date(startAt.getTime() + 45 * 60_000)),
    status: "scheduled",
  });

  await assert.rejects(
    updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, sessionFormat: "video", meetingLink: "http://meet.example.org/room" })),
    (error) => error.code === "invalid-argument",
  );
  await assert.rejects(
    updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, sessionFormat: "video", meetingLink: "https://user:secret@meet.example.org/room" })),
    (error) => error.code === "invalid-argument",
  );
  assert.equal((await appointmentRef.get()).get("meetingLink"), undefined);
});

test("a WellnessCafe room can be selected only when the native video release is enabled", async () => {
  const startAt = futureStart();
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: new Date(startAt.getTime() + 45 * 60_000) }));
  await assert.rejects(
    respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept", sessionFormat: "wellnesscafe-video" })),
    (error) => error.code === "failed-precondition",
  );

  process.env.WELLNESSCAFE_VIDEO_ENABLED = "true";
  try {
    await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept", sessionFormat: "wellnesscafe-video" }));
    const [scheduled] = (await listMyUpcomingAppointments(clientRequest())).appointments;
    assert.equal(scheduled.sessionFormat, "wellnesscafe-video");
    assert.equal(scheduled.meetingLink, "");
    await respondToMyAppointment(clientRequest({ appointmentId: scheduled.id }));
    assert.equal((await listProviderAppointments(providerRequest({ from: new Date(), to: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) }))).appointments[0].status, "confirmed");
  } finally {
    delete process.env.WELLNESSCAFE_VIDEO_ENABLED;
  }
});

test("only the assigned practitioner can respond to a session request", async () => {
  await db.collection("users").doc("other-provider").set({ uid: "other-provider", role: "provider", roles: ["provider"], practitionerWorkspaceActive: true });
  const startAt = futureStart();
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: new Date(startAt.getTime() + 45 * 60_000) }));
  await assert.rejects(
    respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "accept" }, "other-provider")),
    (error) => error.code === "not-found",
  );
  assert.equal((await listMyAppointmentRequests(clientRequest())).requests[0].status, "pending");
});

test("declining a request gives the client a clear outcome without creating an appointment", async () => {
  const startAt = futureStart();
  const submitted = await requestProviderAppointment(clientRequest({ providerId, requestedStartAt: startAt, requestedEndAt: new Date(startAt.getTime() + 45 * 60_000) }));
  await respondToProviderAppointmentRequest(providerRequest({ requestId: submitted.requestId, decision: "decline" }));
  const [declined] = (await listMyAppointmentRequests(clientRequest())).requests;
  assert.equal(declined.status, "declined");
  assert.match(declined.responseMessage, /can’t meet at the requested time/i);
  assert.deepEqual((await listMyUpcomingAppointments(clientRequest())).appointments, []);
});

test("a client who requested a time change must reconfirm a newly offered time", async () => {
  const oldStart = futureStart();
  const appointmentRef = db.collection("appointments").doc("reschedule-confirmed");
  await appointmentRef.set({
    clientId, providerId,
    startAt: admin.firestore.Timestamp.fromDate(oldStart),
    endAt: admin.firestore.Timestamp.fromDate(new Date(oldStart.getTime() + 45 * 60_000)),
    status: "confirmed",
    note: "",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await requestAppointmentChange(clientRequest({ appointmentId: appointmentRef.id, message: "Could we meet later?" }));
  const newStart = new Date(oldStart.getTime() + 2 * 60 * 60 * 1000);
  await updateProviderAppointment(providerRequest({ appointmentId: appointmentRef.id, startAt: newStart, endAt: new Date(newStart.getTime() + 45 * 60_000) }));

  const [clientView] = (await listMyUpcomingAppointments(clientRequest())).appointments;
  const [providerView] = (await listProviderAppointments(providerRequest({ from: new Date(), to: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) }))).appointments;
  assert.equal(clientView.status, "scheduled");
  assert.equal(providerView.status, "scheduled");
  assert.equal(clientView.changeRequest.status, "accepted");
  await respondToMyAppointment(clientRequest({ appointmentId: appointmentRef.id }));
  assert.equal((await listMyUpcomingAppointments(clientRequest())).appointments[0].status, "confirmed");
});
