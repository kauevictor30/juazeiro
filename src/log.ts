type Level = "info" | "warn" | "error";

const COLORS: Record<Level, string> = { info: "\x1b[36m", warn: "\x1b[33m", error: "\x1b[31m" };
const json = process.env.LOG_FORMAT === "json";

function write(level: Level, component: string, msg: string, fields?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  if (json) {
    console.log(JSON.stringify({ ts, level, component, msg, ...fields }));
    return;
  }
  const extra = fields && Object.keys(fields).length ? " " + JSON.stringify(fields) : "";
  console.log(`${ts.slice(11, 19)} ${COLORS[level]}${level.padEnd(5)}\x1b[0m [${component}] ${msg}${extra}`);
}

export function logger(component: string) {
  return {
    info: (msg: string, fields?: Record<string, unknown>) => write("info", component, msg, fields),
    warn: (msg: string, fields?: Record<string, unknown>) => write("warn", component, msg, fields),
    error: (msg: string, fields?: Record<string, unknown>) => write("error", component, msg, fields),
  };
}
