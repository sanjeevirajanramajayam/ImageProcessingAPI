import { describe, it, beforeEach, expect } from "vitest";
import app from "../src/app";
import request from "supertest";
import { prisma } from "../src/lib/prisma";

beforeEach(async () => {
  await prisma.images.deleteMany();
  await prisma.user.deleteMany();
});

describe("Test login and authentication system", () => {
  it("should login properly", async () => {
    const registerPayload = {
      username: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    };

    await request(app).post("/register").send(registerPayload);

    const loginPayload = {
      username: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    };

    var res = await request(app).post("/login").send(loginPayload);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBeDefined();

    const accessToken = res.body.accessToken;
    expect(accessToken).toBeDefined();

    const setCookieHeader = res.headers["set-cookie"]?.[0] ?? "";
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("SameSite=Lax");
  });

  it("should not leak password or refreshToken on GET /users", async () => {
    await request(app).post("/register").send({
      username: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    });

    const loginRes = await request(app).post("/login").send({
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    });

    const usersRes = await request(app)
      .get("/users")
      .set("Authorization", `Bearer ${loginRes.body.accessToken}`);

    expect(usersRes.statusCode).toBe(200);
    expect(Array.isArray(usersRes.body)).toBe(true);
    expect(usersRes.body).toHaveLength(1);
    expect(usersRes.body[0]).toMatchObject({
      name: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
    });
    expect(usersRes.body[0]).not.toHaveProperty("password");
    expect(usersRes.body[0]).not.toHaveProperty("refreshToken");
  });
});
