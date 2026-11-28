import { Card, CardHeader } from "../../components/ui/Card.tsx";

const STEPS = [
  {
    title: "Open a task folder",
    body: "Any folder inside a git repository. If it has a fledge.task.json file, its title, instructions, tests and time limit are used.",
  },
  {
    title: "Work the way you normally would",
    body: "Launch Claude Code or another agent in the built-in terminals, and edit files by hand when you want to. Run the tests whenever you like.",
  },
  {
    title: "Finish and read the report",
    body: "Fledge scores six skills from the recorded log and shows the moments that mattered, with every event behind them.",
  },
];

export function FirstRun() {
  return (
    <Card aria-labelledby="how-heading">
      <CardHeader id="how-heading" title="How it works" />
      <ol className="m-0 grid list-none grid-cols-3 gap-0 p-0">
        {STEPS.map((step, index) => (
          <li key={step.title} className="border-line px-5 py-4 [&:not(:first-child)]:border-l">
            <div className="mb-2 grid size-6 place-items-center rounded-full bg-accent-soft text-[12px] font-bold text-accent-ink" aria-hidden="true">
              {index + 1}
            </div>
            <p className="m-0 font-semibold">{step.title}</p>
            <p className="mt-1 mb-0 text-[13px] text-muted">{step.body}</p>
          </li>
        ))}
      </ol>
      <p className="m-0 border-t border-line px-5 py-3 text-[12.5px] text-muted">
        Prompts, agent actions, edits, commands and tests are recorded into a tamper-evident log on this computer. Nothing leaves it.
      </p>
    </Card>
  );
}
