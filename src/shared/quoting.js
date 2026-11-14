import { isatty } from "node:tty";
import { lsEscapedName, lsUsesUtf8Locale, pathDisplayName, shellEscapeLsName, shellQuoteLsName } from "./common.js";
import { stderr } from "./diagnostics.js";

const styles = new Set([
  "literal", "shell", "shell-always", "shell-escape", "shell-escape-always",
  "c", "c-maybe", "escape", "locale", "clocale",
]);

export function outputQuotingStyle(program, enabled = true) {
  if (!enabled) return "literal";
  const style = process.env.QUOTING_STYLE;
  if (style == null) return "shell-escape";
  if (styles.has(style)) return style;
  stderr(`${program}: ignoring invalid value of environment variable QUOTING_STYLE: '${style}'\n`);
  return "shell-escape";
}

export function terminalQuotingStyle(program, nulTerminated = false) {
  return outputQuotingStyle(program, !nulTerminated && isatty(1));
}

export function quoteOutputName(name, style = "shell-escape") {
  const text = pathDisplayName(name);
  if (style === "literal") return text;
  if (text === "" && style.startsWith("shell")) return "''";
  if (style === "shell" || style === "shell-always") return shellQuoteLsName(text, style === "shell-always");
  if (style === "escape") return lsEscapedName(text, { escapeSpaces: true });
  if (style === "c" || style === "c-maybe") {
    if (style === "c-maybe" && !/[\s\\"\x00-\x1f\x7f]/.test(text)) return text;
    return `"${lsEscapedName(text)}"`;
  }
  if (style === "locale" || style === "clocale") {
    if (lsUsesUtf8Locale()) return `‘${lsEscapedName(text, { escapeDouble: false })}’`;
    return style === "clocale" ? `"${lsEscapedName(text)}"` : `'${lsEscapedName(text).replaceAll("'", "\\'")}'`;
  }
  const quoted = shellEscapeLsName(text, style === "shell-escape-always");
  return quoted.startsWith("$'") ? `''${quoted}` : quoted;
}
