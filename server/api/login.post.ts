// Third party imports
import { createError, defineEventHandler, readBody } from "h3";
import { consola } from "consola";
import { FetchError } from "ofetch";
import { useRuntimeConfig } from "#imports";
import cloud_api_schemas from "@geode/cloud-api/cloud_api_typed_schemas.js";
import { fetchSchema } from "@ogw_shared/utils/fetch_schema";
import type { ResponseOf } from "@ogw_shared/utils/types";

// Local imports
import { CLOUD_API_URL } from "@demo_shared/constants";

const login_schema = cloud_api_schemas.cloud_api.auth.login;
const custom_token_schema = cloud_api_schemas.cloud_api.auth.custom_token;

interface LoginTokens {
  idToken: string;
  customToken: string;
}

// The status of a failed call, never the error itself: its request options carry the password or
// The ID token
function failureSummary(error: unknown): string {
  if (error instanceof FetchError) {
    return `${error.statusCode ?? "no answer"} ${error.statusText ?? ""}`.trim();
  }
  return error instanceof Error ? error.name : "unknown error";
}

async function cloudLogin(email: string, password: string): Promise<string> {
  try {
    const { idToken } = (await fetchSchema({
      schema: login_schema,
      params: { email, password },
      baseURL: CLOUD_API_URL,
    })) as ResponseOf<typeof login_schema>;
    return idToken;
  } catch (error) {
    consola.error(`Cloud login failed: ${failureSummary(error)}`);
    throw createError({ statusCode: 502, statusMessage: "Cloud login failed" });
  }
}

// The Cloud-API signs a custom token only for an ID token of a sign-in less than 5 minutes old:
// Called right after the login. The custom token stays valid long enough for the instance to start
async function cloudCustomToken(idToken: string): Promise<string> {
  try {
    const { customToken } = (await fetchSchema({
      schema: custom_token_schema,
      baseURL: CLOUD_API_URL,
      headers: { Authorization: `Bearer ${idToken}` },
    })) as ResponseOf<typeof custom_token_schema>;
    return customToken;
  } catch (error) {
    consola.error(`Cloud custom token failed: ${failureSummary(error)}`);
    throw createError({ statusCode: 502, statusMessage: "Cloud custom token failed" });
  }
}

// Checks the demo password, then logs in to the Cloud API with the server-side Geode account.
// Only tokens reach the browser, never the account password: the ID token starts the instance (the
// Run call lasts minutes, longer than a Netlify function may), the custom token signs the Vease tab in.
export default defineEventHandler(async (event): Promise<LoginTokens> => {
  const { demoPassword, geodeUserEmail, geodeUserPassword } = useRuntimeConfig(event);
  const { password } = (await readBody<{ password?: string } | undefined>(event)) ?? {};
  if (demoPassword === "" || password !== String(demoPassword)) {
    throw createError({ statusCode: 401, statusMessage: "Wrong password" });
  }
  if (geodeUserEmail === "" || geodeUserPassword === "") {
    throw createError({ statusCode: 500, statusMessage: "Geode account is not configured" });
  }
  // Nuxt parses env overrides, so an all-digit password would arrive as a number
  const idToken = await cloudLogin(String(geodeUserEmail), String(geodeUserPassword));
  const customToken = await cloudCustomToken(idToken);
  return { idToken, customToken };
});
