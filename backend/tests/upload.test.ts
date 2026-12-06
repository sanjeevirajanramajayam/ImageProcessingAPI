import sharp from "sharp";
import { describe, it, beforeEach, expect } from "vitest";
import request from "supertest";
import { prisma } from "../src/lib/prisma";
import app from "../src/app";

beforeEach(async () => {
  await prisma.images.deleteMany();
  await prisma.user.deleteMany();
});

describe("Test the file upload functionality", () => {
  it("should upload file properly", async () => {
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

    const imageBuffer = await sharp({
      create: {
        width: 10,
        height: 10,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .jpeg()
      .toBuffer();

    var res = await request(app)
      .post("/image/upload/")
      .attach("file", imageBuffer, "image.jpg")
      .set("Authorization", `Bearer ${accessToken}`);
    // console.log(res.body);
    expect(res.statusCode).toBe(200);
    // expect(res.body).toMatchObject()
  });

  it("should reject non-image file uploads", async () => {
    const registerPayload = {
      username: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    };

    await request(app).post("/register").send(registerPayload);
    const loginRes = await request(app).post("/login").send({
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    });

    const res = await request(app)
      .post("/image/upload/")
      .attach("file", Buffer.from("not an image"), {
        filename: "payload.html",
        contentType: "text/html",
      })
      .set("Authorization", `Bearer ${loginRes.body.accessToken}`);

    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe("INVALID_FILE_TYPE");
  });

  it("should reject spoofed image content", async () => {
    const registerPayload = {
      username: "Sanjeevi Rajan Ramajayam",
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    };

    await request(app).post("/register").send(registerPayload);
    const loginRes = await request(app).post("/login").send({
      email: "sanjeevi@gmail.com",
      password: "testA1234!",
    });

    const res = await request(app)
      .post("/image/upload/")
      .attach("file", Buffer.from("not really a jpeg"), {
        filename: "spoofed.jpg",
        contentType: "image/jpeg",
      })
      .set("Authorization", `Bearer ${loginRes.body.accessToken}`);

    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe("INVALID_IMAGE");
  });
});
