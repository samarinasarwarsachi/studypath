const transactionCommands = new Set([
  'BEGIN',
  'START',
  'COMMIT',
  'END',
  'ROLLBACK',
  'ABORT',
  'SAVEPOINT',
  'RELEASE',
]);

function isSupportedBoundary(tokens: string[]): boolean {
  if (tokens.length === 1) {
    return ['BEGIN', 'COMMIT', 'END'].includes(tokens[0]);
  }
  return tokens.length === 2
    && ['BEGIN', 'COMMIT', 'END'].includes(tokens[0])
    && ['WORK', 'TRANSACTION'].includes(tokens[1])
    || tokens.length === 2 && tokens[0] === 'START' && tokens[1] === 'TRANSACTION';
}

export function normalizeMigrationSql(source: string): string {
  const output: string[] = [];
  let state: 'normal' | 'single' | 'escape-single' | 'double' | 'line-comment' | 'block-comment' | 'dollar' = 'normal';
  let blockDepth = 0;
  let dollarDelimiter = '';
  let statementStart = 0;
  let statementTokens: string[] = [];

  const finishStatement = (end: number) => {
    const statement = source.slice(statementStart, end);
    const first = statementTokens[0];
    if (first && transactionCommands.has(first)) {
      if (!isSupportedBoundary(statementTokens)) {
        throw new Error(`Unsupported transaction-control statement in migration: ${statementTokens.join(' ')}`);
      }
    } else if (first === 'PREPARE' && statementTokens[1] === 'TRANSACTION') {
      throw new Error('PREPARE TRANSACTION is not allowed in a migration script.');
    } else {
      output.push(statement);
    }

    statementStart = end;
    statementTokens = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (state === 'line-comment') {
      if (char === '\n' || char === '\r') state = 'normal';
      continue;
    }
    if (state === 'block-comment') {
      if (char === '/' && next === '*') {
        blockDepth += 1;
        index += 1;
      } else if (char === '*' && next === '/') {
        blockDepth -= 1;
        index += 1;
        if (blockDepth === 0) state = 'normal';
      }
      continue;
    }
    if (state === 'single' || state === 'escape-single') {
      if (state === 'escape-single' && char === '\\') {
        index += 1;
      } else if (char === "'" && next === "'") {
        index += 1;
      } else if (char === "'") {
        state = 'normal';
      }
      continue;
    }
    if (state === 'double') {
      if (char === '"' && next === '"') {
        index += 1;
      } else if (char === '"') {
        state = 'normal';
      }
      continue;
    }
    if (state === 'dollar') {
      if (source.startsWith(dollarDelimiter, index)) {
        index += dollarDelimiter.length - 1;
        state = 'normal';
      }
      continue;
    }

    if (char === '-' && next === '-') {
      state = 'line-comment';
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      state = 'block-comment';
      blockDepth = 1;
      index += 1;
      continue;
    }
    if (char === "'") {
      const escapedPrefix = source[index - 1];
      const beforePrefix = source[index - 2];
      const isEscapeString = (escapedPrefix === 'e' || escapedPrefix === 'E')
        && (beforePrefix === undefined || !/[A-Za-z0-9_$]/.test(beforePrefix));
      statementTokens.push('QUOTED');
      state = isEscapeString ? 'escape-single' : 'single';
      continue;
    }
    if (char === '"') {
      statementTokens.push('QUOTED');
      state = 'double';
      continue;
    }
    if (char === '$') {
      const delimiter = source.slice(index).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
      if (delimiter) {
        statementTokens.push('QUOTED');
        dollarDelimiter = delimiter;
        state = 'dollar';
        index += delimiter.length - 1;
        continue;
      }
    }
    if (char === ';') {
      finishStatement(index + 1);
      continue;
    }
    if (/\s/.test(char)) continue;

    const word = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_$]*/)?.[0];
    if (word) {
      statementTokens.push(word.toUpperCase());
      index += word.length - 1;
    } else {
      statementTokens.push(`PUNCTUATION:${char}`);
    }
  }

  finishStatement(source.length);
  return output.join('');
}
