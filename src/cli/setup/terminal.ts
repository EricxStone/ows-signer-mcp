import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { Interrupted } from "./errors.js";

export interface Terminal {
  print(line: string): void;
  ask(question: string): Promise<string>;
  /** Nothing typed is shown. */
  askHidden(question: string): Promise<string>;
}
export interface ProcessTerminal extends Terminal {
  close(): void;
}

/** One reader for the whole run, so lines pasted together are not lost between questions. */
export function createTerminal(
  interrupt: AbortController,
  streams: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream } = { input: process.stdin, output: process.stdout },
): ProcessTerminal {
  const screen = streams.output;
  const echo = { hidden: false };
  const output = new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      if (!echo.hidden) screen.write(chunk);
      done();
    },
  });
  const readline = createInterface({ input: streams.input, output, terminal: true, historySize: 0 });
  const early: string[] = [];
  let waiting: ((line: string) => void) | undefined;

  readline.on("line", (line) => {
    if (waiting) waiting(line);
    else early.push(line);
  });
  readline.on("SIGINT", () => interrupt.abort(new Interrupted()));
  readline.on("close", () => interrupt.abort(new Interrupted()));

  const nextLine = (question: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const { signal } = interrupt;
      const stop = () => {
        waiting = undefined;
        reject(new Interrupted());
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      waiting = (line) => {
        waiting = undefined;
        signal.removeEventListener("abort", stop);
        resolve(line);
      };
      readline.setPrompt(question);
      readline.prompt();
      const queued = early.shift();
      if (queued !== undefined) waiting(queued);
    });

  return {
    print: (line) => void screen.write(`${line}\n`),
    ask: nextLine,
    askHidden: async (question) => {
      early.length = 0; // a line typed before the question was visible, so it is no passphrase
      screen.write(question);
      echo.hidden = true;
      try {
        return await nextLine("");
      } finally {
        echo.hidden = false;
        screen.write("\n");
      }
    },
    close: () => readline.close(),
  };
}
