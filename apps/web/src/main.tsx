import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import type { FledgeClient } from "./api/client.ts";
import { createHttpClient } from "./api/http.ts";
import { App } from "./app/App.tsx";
import { forgetToken, takeToken } from "./lib/auth.ts";

import "./index.css";

const root = createRoot(document.getElementById("root")!);

function render(client: FledgeClient | null, reason: "missing" | "expired" = "missing") {
  root.render(
    <StrictMode>
      <App client={client} signedOutReason={reason} />
    </StrictMode>,
  );
}

async function boot() {
  if (__FLEDGE_MOCK__) {
    const { createMockClient } = await import("./mock/mockClient.ts");
    render(createMockClient());
    return;
  }
  const token = takeToken();
  if (token === null) {
    render(null);
    return;
  }
  const onUnauthorized = () => {
    forgetToken();
    render(null, "expired");
  };
  render(createHttpClient(token, onUnauthorized));
}

void boot();
