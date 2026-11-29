import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";

import type { FledgeClient } from "../api/client.ts";
import { ClientProvider } from "../api/context.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { RoomProvider } from "../features/room/RoomContext.tsx";
import { MockBanner } from "./MockBanner.tsx";
import { NotFound } from "./NotFound.tsx";
import { SignedOut } from "./SignedOut.tsx";

const WorkspacePage = lazy(() => import("../features/workspace/WorkspacePage.tsx"));
const ReportPage = lazy(() => import("../features/report/ReportPage.tsx"));
const SharedReportPage = lazy(() => import("../features/report/SharedReportPage.tsx"));
const InterviewPage = lazy(() => import("../features/room/InterviewPage.tsx"));

export function App({ client, signedOutReason }: { client: FledgeClient | null; signedOutReason: "missing" | "expired" }) {
  if (client === null) return <SignedOut reason={signedOutReason} />;
  return (
    <ClientProvider client={client}>
      <RoomProvider>
        <BrowserRouter>
          <div className="flex h-full flex-col">
            {client.mode === "mock" && <MockBanner client={client} />}
            <div className="flex min-h-0 flex-1 flex-col">
              <Suspense fallback={<PageLoading />}>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/sessions/:id" element={<WorkspacePage />} />
                  <Route path="/sessions/:id/report" element={<ReportPage />} />
                  <Route path="/shared/:key" element={<SharedReportPage />} />
                  <Route path="/interview" element={<InterviewPage />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
            </div>
          </div>
        </BrowserRouter>
      </RoomProvider>
    </ClientProvider>
  );
}

function PageLoading() {
  return (
    <p role="status" className="m-0 px-4 py-3 text-fg-3">
      Loading…
    </p>
  );
}
