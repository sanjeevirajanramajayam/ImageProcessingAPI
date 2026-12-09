import { z } from "zod";
import { LoginRequestDto, RegisterRequestDto } from "../dtos";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Attaches an application error code to a custom Zod validation issue so middleware can pass
 * domain-specific `code` values (`INVALID_EMAIL`, `WEAK_PASSWORD`, etc.) to `sendError`.
 */
function addCodedIssue(
  ctx: z.RefinementCtx,
  errorCode: string,
  message: string,
): void {
  ctx.addIssue({
    code: "custom",
    message,
    params: { errorCode },
  });
}

function validatePasswordStrength(password: string): string | null {
  if (password.length < 6) {
    return "Password must be at least 6 characters";
  }
  if (!/[a-z]/.test(password)) {
    return "Password must contain lowercase letters";
  }
  if (!/[A-Z]/.test(password)) {
    return "Password must contain uppercase letters";
  }
  if (!/[0-9]/.test(password)) {
    return "Password must contain numbers";
  }
  return null;
}

const nonNullString = (requiredMessage: string, typeMessage: string) =>
  z.preprocess(
    (val) => (val === undefined || val === null ? "" : val),
    z.string({ error: typeMessage }).superRefine((val, ctx) => {
      if (val.trim().length === 0) {
        addCodedIssue(ctx, "VALIDATION_ERROR", requiredMessage);
      }
    }),
  );

const normalizedEmailSchema = nonNullString(
  "Email is required",
  "Email must be a string",
)
  .transform((val) => val.trim().toLowerCase())
  .superRefine((val, ctx) => {
    if (val.length > 0 && !EMAIL_REGEX.test(val)) {
      addCodedIssue(
        ctx,
        "INVALID_EMAIL",
        "Please provide a valid email address",
      );
    }
  });

/**
 * Zod schema validating and normalizing `POST /register` request payloads into `RegisterRequestDto`.
 */
export const registerSchema: z.ZodType<RegisterRequestDto> = z.object({
  username: nonNullString(
    "Username, email, and password are required",
    "Username must be a string",
  )
    .transform((val) => val.trim().slice(0, 255))
    .superRefine((val, ctx) => {
      if (val.length > 0 && val.length < 2) {
        addCodedIssue(
          ctx,
          "VALIDATION_ERROR",
          "Username must be at least 2 characters",
        );
      }
    }),
  email: normalizedEmailSchema,
  password: nonNullString(
    "Username, email, and password are required",
    "Password must be a string",
  ).superRefine((val, ctx) => {
    if (val.length === 0) return;
    const passwordError = validatePasswordStrength(val);
    if (passwordError) {
      addCodedIssue(ctx, "WEAK_PASSWORD", passwordError);
    }
  }),
});

/**
 * Zod schema validating and normalizing `POST /login` request payloads into `LoginRequestDto`.
 */
export const loginSchema: z.ZodType<LoginRequestDto> = z.object({
  email: normalizedEmailSchema,
  password: nonNullString(
    "Email and password are required",
    "Password must be a string",
  ),
});
