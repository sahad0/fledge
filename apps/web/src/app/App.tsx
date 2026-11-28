import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";

import type { FledgeClient } from "../api/client.ts";
import { ClientProvider } from "../api/context.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { MockBanner } from "./MockBanner.tsx";
import { NotFound } from "./NotFound.tsx";
import { SignedOut } from "./SignedOut.tsx";

const WorkspacePage = lazy(() => import("../features/workspace/WorkspacePage.tsx"));
const ReportPage = lazy(() => import("../features/report/ReportPage.tsx"));

export function App({ client, signedOutReason }: { client: FledgeClient | null; signedOutReason: "missing" | "expired" }) {
  if (client === null) return <SignedOut reason={signedOutReason} />;
  return (
    <ClientProvider client={client}>
      <BrowserRouter>
        <div className="flex h-full flex-col">
          {client.mode === "mock" && <MockBanner />}
          <div className="flex min-h-0 flex-1 flex-col">
            <Suspense fallback={<PageLoading />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/sessions/:id" element={<WorkspacePage />} />
                <Route path="/sessions/:id/report" element={<ReportPage />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </div>
        </div>
      </BrowserRouter>
    </ClientProvider>
  );
}

function PageLoading() {
  return (
    <div role="status" className="grid flex-1 place-items-center text-[13px] text-muted">
      Loading…
    </div>
  );
}
