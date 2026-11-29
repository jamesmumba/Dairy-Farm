import { z } from 'zod';

const Env = z.object({
  // Direct/pooler Postgres connection for the backend only. Never shipped to the app.
  DATABASE_URL: z.string().url(),
  // e.g. https://<ref>.supabase.co — used to verify access tokens via JWKS.
  SUPABASE_URL: z.string().url(),
  // Secret (service) key, server only: signs private photo upload/download URLs.
  SUPABASE_SECRET_KEY: z.string().min(20),
  // Optional: switches on Farm check and the other AI features.
  GEMINI_API_KEY: z.string().min(20).optional(),
  // Set to true only when the Google project has billing on: Google then does not use what is sent.
  GEMINI_PAID: z.enum(['true', 'false']).default('false'),
  // Free tier only: the demo farms' account ids, separated by commas. Nobody else can use the AI.
  AI_DEMO_ACCOUNTS: z.string().default(''),
  GEMINI_MODEL: z.string().min(1).optional(),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('0.0.0.0'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}
