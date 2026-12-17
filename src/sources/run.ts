import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

interface RunOptions {
  input?: string;
  timeoutMs?: number;
  cwd?: string;

  // Added to the server's own environment.

  env?: Record<string, string>;
}

export async function run(command: string, args: string[], options: RunOptions = {}): Promise<string> {
  if (options.input !== undefined) {
    return runWithInput(command, args, options.input, options);
  }
  const { stdout } = await execFileAsync(command, args, {
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 60_000,
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : undefined,
  });
  return stdout;
}

function runWithInput(command: string, args: string[], input: string, options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const execOptions = { maxBuffer: 64 * 1024 * 1024, timeout: options.timeoutMs ?? 60_000, cwd: options.cwd };
    const child = execFile(command, args, execOptions, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${command} failed: ${stderr.trim() || error.message}`));
        return;
      }
      resolve(stdout);
    });
    child.stdin?.end(input);
  });
}

// Runs a command line through the system shell, for commands the user writes in their config.

export async function runShell(commandLine: string, timeoutMs = 30_000): Promise<string> {
  const { stdout } = await execAsync(commandLine, { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
  return stdout;
}
