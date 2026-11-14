import { readFileSync } from "node:fs";
import { decodeSurrogateEscapedBytes, encodeEnvironmentEntry } from "./common.js";
import { stdout } from "./diagnostics.js";
import { quoteOutputName } from "./quoting.js";

export function splitEnvironmentEntries(data) {
  const entries = [];
  let start = 0;
  for (let index = 0; index < data.length; index++) {
    if (data[index] !== 0) continue;
    entries.push(Buffer.from(data.subarray(start, index)));
    start = index + 1;
  }
  return entries;
}

export function initialEnvironmentEntries() {
  try {
    // process.env cannot represent duplicate names or entries without '='.
    // Keep the original byte vector so env --env0-from can round-trip it.
    return splitEnvironmentEntries(readFileSync("/proc/self/environ"));
  } catch {
    return Object.entries(process.env).map(([name, value]) => Buffer.from(encodeEnvironmentEntry(`${name}=${value}`)));
  }
}

export function unsetEnvironmentEntry(entries, name) {
  const prefix = Buffer.from(encodeEnvironmentEntry(`${name}=`));
  return entries.filter((entry) => !entry.subarray(0, prefix.length).equals(prefix));
}

export function setEnvironmentEntry(entries, entry) {
  const equals = entry.indexOf(0x3d);
  if (equals < 0) return [...entries, entry];
  const prefix = entry.subarray(0, equals + 1);
  const first = entries.findIndex((value) => value.subarray(0, prefix.length).equals(prefix));
  if (first < 0) return [...entries, entry];
  return entries.flatMap((value, index) => index === first ? [entry]
    : value.subarray(0, prefix.length).equals(prefix) ? [] : [value]);
}

export function environmentObject(entries) {
  const env = Object.create(null);
  for (const entry of entries) {
    const equals = entry.indexOf(0x3d);
    if (equals < 0) continue;
    const name = decodeSurrogateEscapedBytes(entry.subarray(0, equals));
    if (!Object.hasOwn(env, name)) env[name] = decodeSurrogateEscapedBytes(entry.subarray(equals + 1));
  }
  return env;
}

export function writeEnvironmentEntries(entries, separator, style = "literal") {
  for (const entry of entries) {
    if (style === "literal") stdout(entry);
    else {
      const equals = entry.indexOf(0x3d);
      if (equals < 0) stdout(quoteOutputName(decodeSurrogateEscapedBytes(entry), style));
      else {
        const value = entry.subarray(equals + 1);
        stdout(`${quoteOutputName(decodeSurrogateEscapedBytes(entry.subarray(0, equals)), style)}=${value.length ? quoteOutputName(decodeSurrogateEscapedBytes(value), style) : ""}`);
      }
    }
    stdout(separator);
  }
}
