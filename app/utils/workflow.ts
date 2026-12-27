// Browser port of Vease's node_scripts/cloud_load.js: starts a cloud Vease instance and loads a
// Data file into it through the Vease controller.

// Third party imports
import { $fetch, FetchError } from "ofetch";
import cloud_api_schemas from "@geode/cloud-api/cloud_api_typed_schemas.js";
import vease_schemas from "vease/vease_typed_schemas.js";
import { fetchRaw } from "@ogw_shared/utils/fetch_raw";
import { fetchSchema } from "@ogw_shared/utils/fetch_schema";
import { getIsAppReady } from "@ogw_shared/scripts";
import type { ResponseOf } from "@ogw_shared/utils/types";

// Local imports
import { BRANCH, CLOUD_API_URL, DATA_URL, FRONT_URL, PROJECT } from "@demo_shared/constants";

const run_schema = cloud_api_schemas.cloud_api.cloud.run;
const load_schema = vease_schemas.api.controller.data.load;
const auth_login_schema = vease_schemas.api.controller.auth.login;
const UNAUTHORIZED = 401;
const SERVICE_UNAVAILABLE = 503;
const MINUTE_MS = 60_000;
const READY_POLL_MS = 1000;

interface LoginTokens {
  idToken: string;
  customToken: string;
}

function login(password: string): Promise<LoginTokens> {
  return $fetch<LoginTokens>("/api/login", {
    method: "POST",
    body: { password },
  });
}

function downloadData(): Promise<Blob> {
  return $fetch(DATA_URL, { responseType: "blob" });
}

type RunningInstance = ResponseOf<typeof run_schema>;

// Blocks until Cloud Run reports the instance ready and returns its bare host (url) and the token
// Its server, Back and Viewer require.
async function runInstance(idToken: string): Promise<RunningInstance> {
  const instance = (await fetchSchema({
    schema: run_schema,
    params: { project: PROJECT, branch: BRANCH },
    baseURL: CLOUD_API_URL,
    headers: { Authorization: `Bearer ${idToken}` },
    timeout: 5 * MINUTE_MS,
  })) as RunningInstance;
  return instance;
}

// The token goes in the fragment, which browsers never send to servers: Vease takes it out of the
// Address bar on load
function frontUrl({ url, token }: RunningInstance): string {
  const link = new URL(FRONT_URL);
  link.searchParams.set("cloud_url", url);
  link.hash = new URLSearchParams({ cloud_token: token }).toString();
  return link.href;
}

function appUrl(host: string): string {
  return `https://${host}/server`;
}

function tokenHeaders({ token }: RunningInstance): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

// One readiness check: false while the instance does not answer. A refused token never becomes
// Valid, so it throws.
async function checkAppReady(instance: RunningInstance): Promise<boolean> {
  try {
    const { isReady } = ((await getIsAppReady(appUrl(instance.url), tokenHeaders(instance))) ??
      {}) as { isReady?: boolean };
    return isReady === true;
  } catch (error) {
    if (error instanceof FetchError && error.statusCode === UNAUTHORIZED) {
      throw error;
    }
    return false;
  }
}

// The Vease tab marks the app ready once its back and viewer are connected.
async function waitForAppReady(instance: RunningInstance): Promise<void> {
  const deadline = Date.now() + 2 * MINUTE_MS;
  while (Date.now() < deadline) {
    if (await checkAppReady(instance)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  throw new Error("Vease did not connect within 2 min");
}

// One sign-in try: the email, or undefined while the tab has not subscribed to its command stream
async function trySignInTab(
  instance: RunningInstance,
  customToken: string,
): Promise<string | undefined> {
  try {
    const { response } = (await fetchSchema({
      schema: auth_login_schema,
      params: { customToken },
      baseURL: appUrl(instance.url),
      headers: tokenHeaders(instance),
    })) as ResponseOf<typeof auth_login_schema>;
    return response.email;
  } catch (error) {
    if (error instanceof FetchError && error.statusCode === SERVICE_UNAVAILABLE) {
      return undefined;
    }
    throw error;
  }
}

// Signs the Vease tab in as the demo account and returns its email. The controller refuses when
// Another user is signed in to the tab.
async function signInTab(instance: RunningInstance, customToken: string): Promise<string> {
  const deadline = Date.now() + 2 * MINUTE_MS;
  while (Date.now() < deadline) {
    const email = await trySignInTab(instance, customToken);
    if (email !== undefined) {
      return email;
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  throw new Error("Vease did not subscribe to its controller within 2 min");
}

// Multipart upload: fetchSchema would reject the FormData (Ajv sees its enumerable prototype
// Methods as additional properties), so only the route and method come from the schema.
async function loadData(instance: RunningInstance, file: Blob, filename: string): Promise<string> {
  const form = new FormData();
  form.append("file", file, filename);
  const { response } = (await fetchRaw({
    route: load_schema.$id,
    method: load_schema.methods[0],
    params: form,
    baseURL: appUrl(instance.url),
    headers: tokenHeaders(instance),
  })) as ResponseOf<typeof load_schema>;
  const items = response.data ?? [];
  if (items.length === 0) {
    throw new Error(`Vease loaded nothing from ${filename}`);
  }
  return items.map(({ name, geodeObjectType }) => `${name} (${geodeObjectType})`).join(", ");
}

export { downloadData, frontUrl, loadData, login, runInstance, signInTab, waitForAppReady };
