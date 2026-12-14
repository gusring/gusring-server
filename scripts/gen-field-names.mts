// 작성 도우미(gusring-web-v2)의 칸 id → 한국어 칸 이름 표를 관리자 화면용으로 뽑는다.
// 관리자 화면의 「안내를 많이 연 칸」과 피드백 목록이 childNameKo 대신 「① 출생자 성명 (한글)」로 보이게 한다.
// 사용: npx tsx scripts/gen-field-names.mts ../gusring-web-v2
//   결과: public/admin/field-names.json  { "서식 번호": { "칸 id": "원본 서식의 칸 이름" } }
//         public/admin/form-keys.json    { "formKey": 서식 번호 }
// v2에 서식이나 칸이 늘면 다시 돌린다 (tests/app.test.ts가 v2 서식 번호가 다 있는지 본다).
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface Field { id: string; koLabel?: string; label: { ko: string } }
interface Item { formNo: number; key?: string; form: { id: string; fields: Field[] } }

const v2 = resolve(process.argv[2] ?? '../gusring-web-v2');
const { catalog } = (await import(pathToFileURL(`${v2}/src/forms/catalog.ts`).href)) as { catalog: Item[] };

const names: Record<string, Record<string, string>> = {};
// formKey만 있고 번호가 없는 기록(번호를 보내기 전 v2)을 번호로 찾기 위한 표. 목록 항목 key가 서식 id보다 우선
const keys: Record<string, number> = {};
for (const item of catalog) keys[item.key ?? item.form.id] = item.formNo;
for (const item of catalog) keys[item.form.id] ??= item.formNo;
for (const item of catalog) {
  const fields = (names[item.formNo] ??= {});
  for (const f of item.form.fields) fields[f.id] = (f.koLabel || f.label.ko).replace(/\s+/g, ' ').trim();
}
const forms = Object.keys(names).length;
const fields = Object.values(names).reduce((s, x) => s + Object.keys(x).length, 0);
if (forms === 0) throw new Error('서식을 하나도 찾지 못했습니다');
writeFileSync(new URL('../public/admin/field-names.json', import.meta.url), JSON.stringify(names, null, 1) + '\n');
writeFileSync(new URL('../public/admin/form-keys.json', import.meta.url), JSON.stringify(keys, null, 1) + '\n');
console.log(`${forms}개 서식, ${fields}개 칸, formKey ${Object.keys(keys).length}개`);
