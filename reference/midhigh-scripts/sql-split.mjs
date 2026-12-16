// 정적 SQL 테스트용: 주석·문자열·달러 인용을 분리해 실제 코드와 리터럴을 따로 검사합니다.
export function splitSql(src) {
  let code = "";
  const strings = [];
  const dollars = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "-" && src[i + 1] === "-") {
      const j = src.indexOf("\n", i);
      i = j < 0 ? src.length : j;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "'" && src[j + 1] === "'") { j += 2; continue; }
        if (src[j] === "'") break;
        j++;
      }
      strings.push(src.slice(i + 1, j));
      code += "''";
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_]*)\$/.exec(src.slice(i));
      if (m) {
        const j = src.indexOf(m[0], i + m[0].length);
        if (j < 0) throw new Error("닫히지 않은 달러 인용");
        dollars.push(src.slice(i + m[0].length, j));
        code += "$$";
        i = j + m[0].length;
        continue;
      }
    }
    code += ch;
    i++;
  }
  return { code, strings, dollars };
}

export const WRITE_OR_DDL =
  /\b(insert|update|delete|merge|upsert|create|alter|drop|grant|revoke|truncate|copy|call|do|set|reset|begin|commit|rollback|savepoint|lock|vacuum|analyze|cluster|reindex|refresh|notify|listen|comment|security|execute|prepare)\b/i;
