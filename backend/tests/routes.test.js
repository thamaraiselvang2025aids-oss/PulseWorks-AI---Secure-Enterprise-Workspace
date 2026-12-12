import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import jwt from "jsonwebtoken";
import request from "supertest";

process.env.JWT_SECRET = "test-jwt-secret-with-at-least-thirty-two-characters";

const jwtSecret = process.env.JWT_SECRET;
const memberId = "64b000000000000000000001";
const adminId = "64b000000000000000000002";
const taskId = "64b000000000000000000003";
const userId = "64b000000000000000000004";
const userRecords = new Map();
const taskRecords = new Map();

function createQuery(result) {
  const chain = {
    sort: jest.fn(() => chain),
    populate: jest.fn(() => chain),
    select: jest.fn(() => chain),
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return chain;
}

function createUser(fields) {
  const user = { _id: fields.id, id: fields.id, ...fields };
  delete user.id;
  user.id = fields.id;
  user.toJSON = () => ({
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
  });
  return user;
}

const User = {
  create: jest.fn(),
  findOne: jest.fn(),
  findById: jest.fn(),
  find: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  findByIdAndDelete: jest.fn(),
};

const Task = {
  create: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  findByIdAndDelete: jest.fn(),
  updateMany: jest.fn(),
};

jest.unstable_mockModule("../src/models/User.js", () => ({ default: User }));
jest.unstable_mockModule("../src/models/Task.js", () => ({ default: Task }));
jest.unstable_mockModule("../src/realtime.js", () => ({
  initializeRealtime: jest.fn(),
  recordActivity: jest.fn().mockResolvedValue(null),
  loadRecentActivity: jest.fn().mockResolvedValue([]),
  loadRecentChatMessages: jest.fn().mockResolvedValue([]),
}));

const { default: app } = await import("../src/app.js");
const { default: actualBcrypt } = await import("bcryptjs");
const memberPasswordHash = await actualBcrypt.hash("correct horse battery", 4);

function authCookie(id) {
  const token = jwt.sign(
    {},
    jwtSecret,
    {
      algorithm: "HS256",
      subject: id,
      issuer: "pulseworks-api",
      audience: "pulseworks-web",
      expiresIn: "1h",
    },
  );
  return `pulseworks_token=${token}`;
}

function taskDocument(fields = {}) {
  return {
    _id: taskId,
    title: "Test task",
    description: "",
    priority: "Medium",
    dueDate: null,
    status: "To do",
    assignedTo: null,
    attachments: [],
    ...fields,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  userRecords.clear();
  taskRecords.clear();

  const member = createUser({
    id: memberId,
    name: "Test Member",
    email: "member@example.com",
    role: "Member",
    passwordHash: memberPasswordHash,
  });
  const admin = createUser({
    id: adminId,
    name: "Test Admin",
    email: "admin@example.com",
    role: "Admin",
    passwordHash: memberPasswordHash,
  });
  userRecords.set(memberId, member);
  userRecords.set(adminId, admin);

  User.findById.mockImplementation(async (id) => userRecords.get(String(id)) ?? null);
  User.findOne.mockImplementation(({ email }) =>
    createQuery([...userRecords.values()].find((user) => user.email === email) ?? null));
  User.find.mockImplementation(() => createQuery([...userRecords.values()]));
  User.create.mockImplementation(async (fields) => {
    const user = createUser({ ...fields, id: userId });
    userRecords.set(userId, user);
    return user;
  });
  User.findByIdAndUpdate.mockImplementation(async (id, fields) => {
    const user = userRecords.get(String(id));
    if (user) Object.assign(user, fields);
    return user ?? null;
  });
  User.findByIdAndDelete.mockImplementation(async (id) => {
    const user = userRecords.get(String(id)) ?? null;
    userRecords.delete(String(id));
    return user;
  });

  Task.find.mockImplementation(() => createQuery([...taskRecords.values()]));
  Task.findById.mockImplementation((id) => createQuery(taskRecords.get(String(id)) ?? null));
  Task.create.mockImplementation(async (fields) => {
    const task = taskDocument(fields);
    taskRecords.set(taskId, task);
    return task;
  });
  Task.findByIdAndUpdate.mockImplementation((id, fields) => {
    const task = taskRecords.get(String(id));
    if (task) Object.assign(task, fields);
    return createQuery(task ?? null);
  });
  Task.findByIdAndDelete.mockImplementation(async (id) => {
    const task = taskRecords.get(String(id)) ?? null;
    taskRecords.delete(String(id));
    return task;
  });
});

describe("authentication routes", () => {
  test("registers members, normalizes email, and returns a safe user", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send({
        name: "  New Member  ",
        email: " New.Member@Example.com ",
        password: "a secure password",
        role: "Admin",
      });

    expect(response.status).toBe(201);
    expect(response.body.user).toEqual({
      _id: userId,
      name: "New Member",
      email: "new.member@example.com",
      role: "Member",
    });
    expect(response.body.user.passwordHash).toBeUndefined();
    expect(response.headers["set-cookie"][0]).toMatch(/HttpOnly/i);
    expect(User.create).toHaveBeenCalledWith(expect.objectContaining({
      name: "New Member",
      email: "new.member@example.com",
      role: "Member",
    }));
    expect(User.create.mock.calls[0][0].passwordHash).not.toBe("a secure password");
  });

  test("rejects invalid registration credentials", async () => {
    const response = await request(app)
      .post("/api/auth/register")
      .send({ name: "New Member", email: "member@example.com", password: "short" });

    expect(response.status).toBe(400);
    expect(response.body.error.message).toMatch(/Password must be/);
    expect(User.create).not.toHaveBeenCalled();
  });

  test("authenticates valid credentials and rejects an incorrect password", async () => {
    const success = await request(app)
      .post("/api/auth/login")
      .send({ email: " MEMBER@example.com ", password: "correct horse battery" });
    const failure = await request(app)
      .post("/api/auth/login")
      .send({ email: "member@example.com", password: "incorrect password" });

    expect(success.status).toBe(200);
    expect(success.body.user.email).toBe("member@example.com");
    expect(success.headers["set-cookie"][0]).toMatch(/HttpOnly/i);
    expect(failure.status).toBe(401);
    expect(failure.body.error.message).toMatch(/incorrect/i);
  });

  test("sets secure cross-site cookies for production deployments", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousSameSite = process.env.COOKIE_SAME_SITE;
    process.env.NODE_ENV = "production";
    delete process.env.COOKIE_SAME_SITE;

    try {
      const response = await request(app)
        .post("/api/auth/login")
        .send({ email: "member@example.com", password: "correct horse battery" });

      expect(response.status).toBe(200);
      expect(response.headers["set-cookie"][0]).toMatch(/SameSite=None/i);
      expect(response.headers["set-cookie"][0]).toMatch(/Secure/i);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousSameSite === undefined) delete process.env.COOKIE_SAME_SITE;
      else process.env.COOKIE_SAME_SITE = previousSameSite;
    }
  });

  test("protects the current-user route and clears the cookie on logout", async () => {
    const unauthorized = await request(app).get("/api/auth/me");
    const currentUser = await request(app)
      .get("/api/auth/me")
      .set("Cookie", authCookie(memberId));
    const logout = await request(app).post("/api/auth/logout");

    expect(unauthorized.status).toBe(401);
    expect(currentUser.status).toBe(200);
    expect(currentUser.body.user).toMatchObject({ _id: memberId, role: "Member" });
    expect(currentUser.body.user.passwordHash).toBeUndefined();
    expect(logout.status).toBe(204);
    expect(logout.headers["set-cookie"][0]).toMatch(/Expires=Thu, 01 Jan 1970/i);
  });
});

describe("task CRUD routes", () => {
  test("creates, lists, reads, updates, and deletes tasks for an authenticated member", async () => {
    const cookie = authCookie(memberId);
    const created = await request(app)
      .post("/api/tasks")
      .set("Cookie", cookie)
      .send({ title: "  Ship the release  ", status: "To do", unsupported: "discard me" });
    const listed = await request(app).get("/api/tasks").set("Cookie", cookie);
    const read = await request(app).get(`/api/tasks/${taskId}`).set("Cookie", cookie);
    const updated = await request(app)
      .patch(`/api/tasks/${taskId}`)
      .set("Cookie", cookie)
      .send({ status: "Done", unsupported: "discard me" });
    const removed = await request(app).delete(`/api/tasks/${taskId}`).set("Cookie", cookie);

    expect(created.status).toBe(201);
    expect(created.body.title).toBe("  Ship the release  ");
    expect(Task.create).toHaveBeenCalledWith({ title: "  Ship the release  ", status: "To do" });
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(1);
    expect(read.status).toBe(200);
    expect(read.body._id).toBe(taskId);
    expect(updated.status).toBe(200);
    expect(updated.body.status).toBe("Done");
    expect(Task.findByIdAndUpdate).toHaveBeenCalledWith(taskId, { status: "Done" }, {
      new: true,
      runValidators: true,
    });
    expect(removed.status).toBe(204);
    expect(taskRecords.size).toBe(0);
  });

  test("rejects unauthenticated, invalid-ID, and invalid-date requests", async () => {
    const unauthorized = await request(app).get("/api/tasks");
    const invalidId = await request(app)
      .get("/api/tasks/not-an-id")
      .set("Cookie", authCookie(memberId));
    const invalidDate = await request(app)
      .post("/api/tasks")
      .set("Cookie", authCookie(memberId))
      .send({ title: "Bad date", dueDate: "2025-02-30" });

    expect(unauthorized.status).toBe(401);
    expect(invalidId.status).toBe(400);
    expect(invalidDate.status).toBe(400);
    expect(Task.create).not.toHaveBeenCalled();
  });
});

describe("admin user CRUD routes", () => {
  test("denies members access to the user directory", async () => {
    const response = await request(app)
      .get("/api/users")
      .set("Cookie", authCookie(memberId));

    expect(response.status).toBe(403);
    expect(User.find).not.toHaveBeenCalled();
  });

  test("allows admins to create, list, read, update, and delete users", async () => {
    const cookie = authCookie(adminId);
    const created = await request(app)
      .post("/api/users")
      .set("Cookie", cookie)
      .send({
        name: "New Teammate",
        email: "new@example.com",
        role: "Member",
        password: "a secure password",
      });
    const listed = await request(app).get("/api/users").set("Cookie", cookie);
    const read = await request(app).get(`/api/users/${userId}`).set("Cookie", cookie);
    const updated = await request(app)
      .patch(`/api/users/${userId}`)
      .set("Cookie", cookie)
      .send({ role: "Admin", unsupported: "discard me" });
    const removed = await request(app).delete(`/api/users/${userId}`).set("Cookie", cookie);

    expect(created.status).toBe(201);
    expect(created.body.passwordHash).toBeUndefined();
    expect(User.create.mock.calls[0][0]).toEqual(expect.objectContaining({
      name: "New Teammate",
      email: "new@example.com",
      role: "Member",
    }));
    expect(User.create.mock.calls[0][0].passwordHash).not.toBe("a secure password");
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(3);
    expect(read.status).toBe(200);
    expect(read.body._id).toBe(userId);
    expect(updated.status).toBe(200);
    expect(updated.body.role).toBe("Admin");
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith(userId, { role: "Admin" }, {
      new: true,
      runValidators: true,
    });
    expect(removed.status).toBe(204);
    expect(Task.updateMany).toHaveBeenCalledWith(
      { assignedTo: userId },
      { $set: { assignedTo: null } },
    );
  });
});
