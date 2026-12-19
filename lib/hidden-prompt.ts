/** Reads a line in a terminal without echoing it (passwords, keys). Node scripts only. */
import readline from "node:readline";

export function askHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal: the secret is typed at a hidden prompt.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const writer = rl as unknown as { _writeToOutput: (s: string) => void };
  let muted = false;
  writer._writeToOutput = (s: string) => {
    if (!muted) process.stdout.write(s);
  };
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}
