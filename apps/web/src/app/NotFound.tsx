import { Link } from "react-router";

import { TopBar } from "../components/ui/TopBar.tsx";
import { EmptyState } from "../components/ui/States.tsx";

export function NotFound() {
  return (
    <>
      <TopBar />
      <main className="grid flex-1 place-items-center">
        <EmptyState title="There is nothing at this address">
          <Link to="/" className="font-semibold text-accent-ink underline">
            Go to your sessions
          </Link>
        </EmptyState>
      </main>
    </>
  );
}
