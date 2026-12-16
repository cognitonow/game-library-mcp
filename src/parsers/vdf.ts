export type VdfValue = string | VdfObject;
export interface VdfObject {
  [key: string]: VdfValue;
}

/**
 * Parses Valve KeyValues (VDF / ACF) text into a nested JS object.
 * Handles quoted strings, backslash escapes, nested braces, and // comments.
 */
export function parseVdf(input: string): VdfObject {
  let pos = 0;
  const len = input.length;

  function skipWhitespaceAndComments(): void {
    while (pos < len) {
      const ch = input[pos];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\ufeff") {
        pos++;
        continue;
      }
      if (ch === "/" && input[pos + 1] === "/") {
        pos += 2;
        while (pos < len && input[pos] !== "\n") {
          pos++;
        }
        continue;
      }
      break;
    }
  }

  function readToken(): string | null {
    skipWhitespaceAndComments();
    if (pos >= len) return null;

    const ch = input[pos];
    if (ch === "{" || ch === "}") {
      pos++;
      return ch;
    }

    if (ch === '"') {
      pos++; // skip opening quote
      let out = "";
      while (pos < len) {
        const c = input[pos];
        if (c === "\\") {
          const next = input[pos + 1];
          if (next === '"' || next === "\\") {
            out += next;
            pos += 2;
            continue;
          }
          if (next === "n") {
            out += "\n";
            pos += 2;
            continue;
          }
          if (next === "t") {
            out += "\t";
            pos += 2;
            continue;
          }
          out += c;
          pos++;
          continue;
        }
        if (c === '"') {
          pos++; // skip closing quote
          return out;
        }
        out += c;
        pos++;
      }
      return out;
    }

    // Unquoted token
    let out = "";
    while (pos < len) {
      const c = input[pos];
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === "{" ||
        c === "}" ||
        c === '"'
      ) {
        break;
      }
      out += c;
      pos++;
    }
    return out;
  }

  function parseObject(expectClosingBrace: boolean): VdfObject {
    const obj: VdfObject = {};
    while (true) {
      const key = readToken();
      if (key === null) break;
      if (key === "}") {
        if (expectClosingBrace) break;
        continue;
      }
      if (key === "{") {
        // Unexpected brace without key; skip block safely
        parseObject(true);
        continue;
      }

      const next = readToken();
      if (next === null) break;

      if (next === "{") {
        const nested = parseObject(true);
        obj[key] = nested;
      } else if (next === "}") {
        if (expectClosingBrace) break;
      } else {
        obj[key] = next;
      }
    }
    return obj;
  }

  return parseObject(false);
}

export function isVdfObject(val: VdfValue | undefined): val is VdfObject {
  return typeof val === "object" && val !== null;
}

/**
 * Case-insensitive key lookup helper on a VdfObject.
 */
export function getVdfKey(obj: VdfObject | undefined, key: string): VdfValue | undefined {
  if (!obj) return undefined;
  if (key in obj) return obj[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}
