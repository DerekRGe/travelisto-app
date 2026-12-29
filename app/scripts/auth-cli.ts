// Only read by `npm run auth:generate` (Node, in-memory SQLite): it tells the Better Auth CLI which plugins' tables to write.
// Keep the plugin list in step with worker/auth-instance.ts; worker/auth-schema.test.ts fails when the migration drifts.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins/email-otp";

export const auth = betterAuth({
  secret: "throwaway-schema-generation-secret-0123456789",
  database: new DatabaseSync(":memory:"),
  rateLimit: { enabled: true, storage: "database" },
  plugins: [emailOTP({ async sendVerificationOTP() {} })],
});
