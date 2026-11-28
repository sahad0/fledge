import { createContext, useContext, type ReactNode } from "react";

import type { FledgeClient } from "./client.ts";

const ClientContext = createContext<FledgeClient | null>(null);

export function ClientProvider({ client, children }: { client: FledgeClient; children: ReactNode }) {
  return <ClientContext value={client}>{children}</ClientContext>;
}

export function useClient(): FledgeClient {
  const client = useContext(ClientContext);
  if (client === null) throw new Error("useClient needs a ClientProvider.");
  return client;
}
