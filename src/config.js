import dotenv from "dotenv";

const rawEnv = process.env.APP_ENV || process.env.NODE_ENV || "development";
const appEnv = rawEnv === "prod" ? "production" : rawEnv;
const envFile = appEnv === "production" ? ".env.prod" : ".env.dev";

dotenv.config({ path: envFile });
dotenv.config();

const isProdEnvironment = appEnv === "production" || appEnv === "prod";

function normalizeOrigin(value) {
  try {
    return new URL(String(value || "").trim()).origin;
  } catch {
    return null;
  }
}

const defaultClientOrigins = isProdEnvironment
  ? ["https://digifacil.online", "https://www.digifacil.online"]
  : ["http://localhost:5173"];
const configuredClientOrigins = [process.env.CLIENT_URL, process.env.CLIENT_URLS]
  .filter(Boolean)
  .flatMap((value) => value.split(","))
  .map(normalizeOrigin)
  .filter(Boolean);
const clientOrigins = [...new Set([...defaultClientOrigins, ...configuredClientOrigins])];

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = isProdEnvironment
    ? process.env.DATABASE_URL_PROD
    : process.env.DATABASE_URL_DEV;
}

if (!process.env.DATABASE_URL) {
  throw new Error(
    "No se encontro DATABASE_URL. Define DATABASE_URL o usa DATABASE_URL_DEV/DATABASE_URL_PROD junto con APP_ENV/NODE_ENV."
  );
}

function withPgBouncerParams(urlString) {
  try {
    const url = new URL(urlString);
    const isSupabasePooler =
      url.hostname.includes("pooler.supabase.com") || url.port === "6543";

    if (isSupabasePooler) {
      if (!url.searchParams.has("pgbouncer")) {
        url.searchParams.set("pgbouncer", "true");
      }
      if (!url.searchParams.has("connection_limit")) {
        url.searchParams.set("connection_limit", "1");
      }
    }

    return url.toString();
  } catch {
    return urlString;
  }
}

process.env.DATABASE_URL = withPgBouncerParams(process.env.DATABASE_URL);

export const config = {
  appEnv,
  isProdEnvironment,
  databaseUrl: process.env.DATABASE_URL,
  port: Number(process.env.PORT) || 4000,
  clientUrl: clientOrigins[0],
  clientOrigins,
  jwtSecret: process.env.JWT_SECRET || "digifacil-super-secret",
  adminEmail: process.env.ADMIN_EMAIL || "admin@digifacil.lat",
  adminPassword: process.env.ADMIN_PASSWORD || "Digifacil2026!",
  supabaseUrl: process.env.SUPABASE_URL || "",
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  resendApiKey: process.env.RESEND_API_KEY || "",
  emailFrom: process.env.EMAIL_FROM || "",
  appUrl: process.env.APP_URL || "http://localhost:5173",
};
