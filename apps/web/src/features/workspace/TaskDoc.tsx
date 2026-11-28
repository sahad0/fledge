import type { Task } from "@fledge/core";

/** The brief as a readable page: the Task tab in the editor. */
export function TaskDoc({ task, title }: { task: Task | null; title: string }) {
  if (task === null) {
    return (
      <article className="mx-auto max-w-[680px] px-8 py-8">
        <h1 className="m-0 text-[20px] leading-7 font-semibold">{title}</h1>
        <p className="mt-2 mb-0 text-[14px] leading-[22px] text-fg-2">
          This workspace had no fledge.task.json when the session started, so there is no brief, checklist or test command.
        </p>
      </article>
    );
  }
  const paragraphs = task.instructions.split(/\n\s*\n/).filter((paragraph) => paragraph.trim() !== "");
  return (
    <article className="mx-auto max-w-[680px] px-8 py-8">
      <h1 className="m-0 text-[20px] leading-7 font-semibold">{task.title}</h1>
      <p className="mt-1 mb-0 font-mono text-[12px] text-fg-3">
        {task.timeLimitMinutes === null ? "no time limit" : `${task.timeLimitMinutes} min`}
        {"  ·  "}
        {task.testCommand === null ? "no test command" : task.testCommand}
      </p>
      <div className="mt-6 text-[14px] leading-[22px] text-fg">
        {paragraphs.map((paragraph, index) => (
          <p key={index} className="mt-0 mb-4 whitespace-pre-line">
            {paragraph}
          </p>
        ))}
      </div>
      {task.checklist.length > 0 && (
        <>
          <h2 className="mt-6 mb-2 text-[14px] leading-[22px] font-semibold">Done when</h2>
          <ol className="m-0 list-decimal pl-5 text-[14px] leading-[22px] marker:font-mono marker:text-fg-3">
            {task.checklist.map((item, index) => (
              <li key={index} className="pl-1">
                {item}
              </li>
            ))}
          </ol>
        </>
      )}
    </article>
  );
}
