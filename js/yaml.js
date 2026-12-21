/**
 * Lightweight, zero-dependency YAML parser for workout config files.
 * Supports nested maps, sequences of maps/scalars, quoted strings,
 * numbers, booleans, null, and # comments.
 */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    return Number(s);
  }
  return s;
}

function splitKeyValue(text) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return {
          key: text.slice(0, i).trim().replace(/^["']|["']$/g, ''),
          value: text.slice(i + 1).trim()
        };
      }
    }
  }
  return null;
}

export function parseYAML(input) {
  const rawLines = input.replace(/\r\n/g, '\n').split('\n');
  const lines = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const cleaned = stripComment(rawLines[idx]);
    if (cleaned.trim() === '') continue;
    const indent = cleaned.match(/^ */)[0].length;
    lines.push({ indent, text: cleaned.trim(), lineNum: idx + 1 });
  }

  if (lines.length === 0) return {};

  let pos = 0;

  function parseBlock(minIndent) {
    if (pos >= lines.length) return null;
    if (lines[pos].text.startsWith('- ') || lines[pos].text === '-') {
      return parseSequence(lines[pos].indent);
    }
    return parseMapping(minIndent);
  }

  function parseSequence(seqIndent) {
    const arr = [];
    while (pos < lines.length && lines[pos].indent === seqIndent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const itemText = lines[pos].text === '-' ? '' : lines[pos].text.slice(2).trim();
      const itemIndent = seqIndent + 2;
      pos++;

      if (itemText === '') {
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseBlock(lines[pos].indent));
        } else {
          arr.push(null);
        }
      } else {
        const kv = splitKeyValue(itemText);
        if (kv) {
          const obj = {};
          if (kv.value === '') {
            if (pos < lines.length && lines[pos].indent > itemIndent - 1) {
              obj[kv.key] = parseBlock(lines[pos].indent);
            } else {
              obj[kv.key] = null;
            }
          } else {
            obj[kv.key] = parseScalar(kv.value);
          }
          // Continue reading sibling keys of this object at indent >= itemIndent
          while (pos < lines.length && lines[pos].indent >= itemIndent) {
            if (lines[pos].text.startsWith('- ')) break;
            const siblingKv = splitKeyValue(lines[pos].text);
            if (!siblingKv) {
              throw new Error(`YAML syntax error on line ${lines[pos].lineNum}: expected key: value`);
            }
            const curIndent = lines[pos].indent;
            pos++;
            if (siblingKv.value === '') {
              if (pos < lines.length && lines[pos].indent > curIndent) {
                obj[siblingKv.key] = parseBlock(lines[pos].indent);
              } else {
                obj[siblingKv.key] = null;
              }
            } else {
              obj[siblingKv.key] = parseScalar(siblingKv.value);
            }
          }
          arr.push(obj);
        } else {
          arr.push(parseScalar(itemText));
        }
      }
    }
    return arr;
  }

  function parseMapping(mapIndent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent >= mapIndent) {
      if (lines[pos].indent > mapIndent) {
        throw new Error(`Unexpected indentation on line ${lines[pos].lineNum}`);
      }
      if (lines[pos].text.startsWith('- ')) break;
      const kv = splitKeyValue(lines[pos].text);
      if (!kv) {
        throw new Error(`YAML syntax error on line ${lines[pos].lineNum}: "${lines[pos].text}"`);
      }
      const curIndent = lines[pos].indent;
      pos++;
      if (kv.value === '') {
        if (pos < lines.length && lines[pos].indent > curIndent) {
          obj[kv.key] = parseBlock(lines[pos].indent);
        } else {
          obj[kv.key] = null;
        }
      } else {
        obj[kv.key] = parseScalar(kv.value);
      }
    }
    return obj;
  }

  return parseBlock(lines[0].indent);
}
