// Better Auth's browser client. Load only from lazy chunks and the You page: never in Explore or trail-page first-load JS.
import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({ basePath: "/api/auth", plugins: [emailOTPClient(), passkeyClient()] });
