import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import {
  toLoginResponseDto,
  toPaginatedImagesResponseDto,
  toRegisterResponseDto,
  toUserSummaryDto,
} from "../src/dtos";
import {
  imageIdParamSchema,
  loginSchema,
  paginationQuerySchema,
  registerSchema,
  transformQuerySchema,
} from "../src/schemas";
import { validateRequest } from "../src/middleware/validateRequest";

describe("DTO mappers", () => {
  it("strips sensitive fields when mapping user entities to DTOs", () => {
    const userWithSecrets = {
      id: 7,
      name: "Alice",
      email: "alice@example.com",
      password: "hashed-password",
      refreshToken: "secret-refresh-jwt",
    };

    const summary = toUserSummaryDto(userWithSecrets);
    expect(summary).toEqual({ id: 7, name: "Alice", email: "alice@example.com" });
    expect(summary).not.toHaveProperty("password");
    expect(summary).not.toHaveProperty("refreshToken");

    const reg = toRegisterResponseDto(userWithSecrets);
    expect(reg).toEqual({
      id: 7,
      name: "Alice",
      email: "alice@example.com",
      message: "Registration successful",
    });

    const login = toLoginResponseDto(userWithSecrets, "access-123");
    expect(login.accessToken).toBe("access-123");
    expect(login.user).not.toHaveProperty("password");
    expect(login.user).not.toHaveProperty("refreshToken");
  });

  it("builds paginated image response metadata accurately", () => {
    const page = toPaginatedImagesResponseDto(
      [{ id: 1, image_id: "image/abc", user_id: 7, url: "https://example.com/1" }],
      2,
      10,
      25,
    );

    expect(page.pagination).toEqual({
      page: 2,
      limit: 10,
      totalImages: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
  });
});

describe("Zod validation schemas & Express middleware", () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.post("/register", validateRequest({ body: registerSchema }), (_req, res) =>
    res.status(200).json(res.locals.validated.body),
  );
  testApp.post("/login", validateRequest({ body: loginSchema }), (_req, res) =>
    res.status(200).json(res.locals.validated.body),
  );
  testApp.get(
    "/images",
    validateRequest({ query: paginationQuerySchema }),
    (_req, res) => res.status(200).json(res.locals.validated.query),
  );
  testApp.get(
    "/image/:id/transform",
    validateRequest({ params: imageIdParamSchema, query: transformQuerySchema }),
    (_req, res) => res.status(200).json(res.locals.validated),
  );

  it("normalizes registration email/username and rejects weak passwords or bad emails", async () => {
    const okRes = await request(testApp).post("/register").send({
      username: "  Bob Builder  ",
      email: "  BOB@Example.COM ",
      password: "Password1",
    });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      username: "Bob Builder",
      email: "bob@example.com",
      password: "Password1",
    });

    const badEmailRes = await request(testApp).post("/register").send({
      username: "Bob",
      email: "not-an-email",
      password: "Password1",
    });
    expect(badEmailRes.status).toBe(400);
    expect(badEmailRes.body.code).toBe("INVALID_EMAIL");

    const weakPwRes = await request(testApp).post("/register").send({
      username: "Bob",
      email: "bob@example.com",
      password: "weak",
    });
    expect(weakPwRes.status).toBe(400);
    expect(weakPwRes.body.code).toBe("WEAK_PASSWORD");
  });

  it("validates transform params, dimensions, crop bounds, and image ID", async () => {
    const okRes = await request(testApp).get(
      "/image/12/transform?w=800&crop_w=400&crop_h=300&rotate=90&format=WEBP&gray=true",
    );
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      params: { id: 12 },
      query: {
        w: 800,
        crop_w: 400,
        crop_h: 300,
        crop_x: 0,
        crop_y: 0,
        rotate: 90,
        format: "webp",
        gray: true,
        sepia: false,
        remove_bg: false,
      },
    });

    const badIdRes = await request(testApp).get("/image/abc/transform?w=400");
    expect(badIdRes.status).toBe(400);
    expect(badIdRes.body.code).toBe("INVALID_IMAGE_ID");

    const oversizedRes = await request(testApp).get("/image/12/transform?w=99999");
    expect(oversizedRes.status).toBe(400);
    expect(oversizedRes.body.code).toBe("INVALID_DIMENSIONS");

    const partialCropRes = await request(testApp).get("/image/12/transform?crop_w=100");
    expect(partialCropRes.status).toBe(400);
    expect(partialCropRes.body.code).toBe("INVALID_CROP_DIMENSIONS");

    const badFormatRes = await request(testApp).get("/image/12/transform?format=bmp");
    expect(badFormatRes.status).toBe(400);
    expect(badFormatRes.body.code).toBe("INVALID_FORMAT");
  });

  it("normalizes pagination query params with defaults and max cap", async () => {
    const defaultRes = await request(testApp).get("/images");
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body).toEqual({ page: 1, limit: 12 });

    const cappedRes = await request(testApp).get("/images?page=3&limit=999");
    expect(cappedRes.status).toBe(200);
    expect(cappedRes.body).toEqual({ page: 3, limit: 48 });
  });
});
