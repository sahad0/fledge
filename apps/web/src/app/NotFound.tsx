import { Link } from "react-router";

import { TopBar } from "../components/ui/TopBar.tsx";

export function NotFound() {
  return (
    <>
      <TopBar />
      <main className="mx-auto w-full max-w-[760px] px-4 pt-10">
        <h1 className="m-0 text-[20px] leading-7 font-semibold">Nothing at this address</h1>
        <Link to="/" className="mt-2 inline-block text-fg-2 underline hover:text-fg">
          All sessions
        </Link>
      </main>
    </>
  );
}
